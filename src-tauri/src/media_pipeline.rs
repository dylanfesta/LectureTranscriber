//! Media acquisition, `ffprobe` inspection, `yt-dlp` YouTube downloading,
//! 16 kHz mono audio trace extraction, multi-chunk splitting for long lectures,
//! and lossless PNG video frame extraction.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime};
use tokio::process::Command;

pub const DEFAULT_AUDIO_CHUNK_MAX_SECS: f64 = 600.0; // 10 minutes (~4.8 MB at 64 kbps mono MP3)

#[derive(Debug, Clone)]
pub struct MediaBinaries {
    pub ffmpeg: String,
    pub ffprobe: String,
    pub yt_dlp: String,
}

fn resolve_default_media_tool(env_var: &str, tool_name: &str) -> String {
    if let Ok(explicit) = std::env::var(env_var) {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if find_in_system_path(&[tool_name]).is_some() {
        return tool_name.to_string();
    }
    if let Some(found) = find_in_common_user_bin_dirs(tool_name) {
        return found.to_string_lossy().to_string();
    }
    tool_name.to_string()
}

impl Default for MediaBinaries {
    fn default() -> Self {
        Self {
            ffmpeg: resolve_default_media_tool("LECTURE_TRANSCRIBER_FFMPEG", "ffmpeg"),
            ffprobe: resolve_default_media_tool("LECTURE_TRANSCRIBER_FFPROBE", "ffprobe"),
            yt_dlp: std::env::var("LECTURE_TRANSCRIBER_YTDLP")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "yt-dlp".to_string()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemRequirementsStatus {
    pub ffmpeg_ok: bool,
    pub ffprobe_ok: bool,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    pub platform: String,
}

fn resolve_executable_binary(configured: &str, default_tool_name: &str) -> Option<PathBuf> {
    let trimmed = configured.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        let p = PathBuf::from(trimmed);
        return is_executable_file(&p).then_some(p);
    }
    if let Some(found) = find_in_system_path(&[trimmed]) {
        return Some(found);
    }
    if trimmed.eq_ignore_ascii_case(default_tool_name) {
        if let Some(found) = find_in_common_user_bin_dirs(default_tool_name) {
            return Some(found);
        }
    }
    None
}

/// Checks whether required external media binaries (`ffmpeg` and `ffprobe`) are
/// currently available on the system without spawning subprocesses or hitting the network.
pub fn check_system_requirements(bins: &MediaBinaries) -> SystemRequirementsStatus {
    let ffmpeg_resolved = resolve_executable_binary(&bins.ffmpeg, "ffmpeg");
    let ffprobe_resolved = resolve_executable_binary(&bins.ffprobe, "ffprobe");
    let platform = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    };
    SystemRequirementsStatus {
        ffmpeg_ok: ffmpeg_resolved.is_some(),
        ffprobe_ok: ffprobe_resolved.is_some(),
        ffmpeg_path: ffmpeg_resolved.map(|p| p.to_string_lossy().to_string()),
        ffprobe_path: ffprobe_resolved.map(|p| p.to_string_lossy().to_string()),
        platform: platform.to_string(),
    }
}

impl MediaBinaries {
    /// Returns a copy with `ffmpeg`/`ffprobe` refreshed dynamically from `PATH` or
    /// common user bin directories if they were installed after app launch.
    pub fn resolved_for_runtime(&self) -> Self {
        let ffmpeg = resolve_executable_binary(&self.ffmpeg, "ffmpeg")
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| self.ffmpeg.clone());
        let ffprobe = resolve_executable_binary(&self.ffprobe, "ffprobe")
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| self.ffprobe.clone());
        Self {
            ffmpeg,
            ffprobe,
            yt_dlp: self.yt_dlp.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaProbeInfo {
    pub has_video: bool,
    pub has_audio: bool,
    pub video_codec: String,
    pub audio_codec: String,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioChunkSpec {
    pub index: usize,
    pub path: PathBuf,
    pub start_offset_sec: f64,
    pub duration_sec: f64,
}

#[derive(Debug, Clone)]
pub struct YoutubeDownloadResult {
    pub media_path: PathBuf,
    pub detected_title: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct YoutubeDownloadOptions {
    /// Directory where LectureTranscriber can cache/auto-update a standalone `yt-dlp` binary (`<data_dir>/bin`).
    pub managed_bin_dir: Option<PathBuf>,
    /// User preference for browser cookies: `"auto"` (default), `"none"`, `"cookies_txt"`,
    /// `"firefox"`, `"chrome"`, `"chromium"`, `"brave"`, `"edge"`, `"vivaldi"`, or `"safari"`.
    pub cookies_browser: String,
    /// Optional Netscape-format `cookies.txt` path (`<data_dir>/cookies.txt`) for lock-free cookies.
    pub cookies_file: Option<PathBuf>,
    /// Optional override for GitHub Releases base URL (used in deterministic loopback tests).
    pub release_base_url: Option<String>,
}

pub const DEFAULT_YTDLP_RELEASE_BASE_URL: &str =
    "https://github.com/yt-dlp/yt-dlp/releases/latest/download";
pub const MIN_EJS_YTDLP_VERSION: (u32, u32, u32) = (2025, 11, 1);
pub const MIN_MODERN_YTDLP_VERSION: (u32, u32, u32) = (2026, 11, 1);

static YTDLP_UPDATE_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

pub fn normalize_youtube_cookies_browser(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "none" | "off" | "false" | "disabled" => "none",
        "cookies_txt" | "cookies.txt" | "file" => "cookies_txt",
        "firefox" => "firefox",
        "chrome" | "google-chrome" => "chrome",
        "chromium" => "chromium",
        "brave" => "brave",
        "edge" | "msedge" => "edge",
        "vivaldi" => "vivaldi",
        "safari" => "safari",
        _ => "auto",
    }
}

/// Strips playlist/radio/tracking query parameters (`list`, `index`, `start_radio`, `pp`, `si`, `feature`)
/// from a validated YouTube video URL so `yt-dlp` extracts the target video directly via `YoutubeIE`
/// instead of detouring through `YoutubeTabIE`.
pub fn canonicalize_youtube_download_url(validated_url: &str) -> String {
    let Ok(mut parsed) = url::Url::parse(validated_url) else {
        return validated_url.to_string();
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let path = parsed.path().trim_matches('/').to_string();
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();

    if host == "youtu.be" {
        if let Some(vid) = segments.first().copied().filter(|s| !s.is_empty()) {
            if let Ok(mut clean) = url::Url::parse("https://www.youtube.com/watch") {
                clean.query_pairs_mut().append_pair("v", vid);
                clean.set_fragment(None);
                return clean.to_string();
            }
        }
    }

    if path.is_empty() || path.eq_ignore_ascii_case("watch") {
        let vid_opt = parsed
            .query_pairs()
            .find(|(k, v)| k == "v" && !v.trim().is_empty())
            .map(|(_, v)| v.into_owned());
        if let Some(vid) = vid_opt {
            if let Ok(mut clean) = url::Url::parse("https://www.youtube.com/watch") {
                clean.query_pairs_mut().append_pair("v", vid.trim());
                clean.set_fragment(None);
                return clean.to_string();
            }
        }
    }

    // For `/shorts/<id>`, `/live/<id>`, `/embed/<id>`, `/v/<id>`, drop playlist & tracking query params
    let kept_pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .filter(|(k, _)| {
            !matches!(
                k.as_ref(),
                "list" | "index" | "start_radio" | "pp" | "si" | "feature" | "t"
            )
        })
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    parsed.set_fragment(None);
    if kept_pairs.is_empty() {
        parsed.set_query(None);
    } else {
        let mut qp = parsed.query_pairs_mut();
        qp.clear();
        for (k, v) in kept_pairs {
            qp.append_pair(&k, &v);
        }
    }
    parsed.to_string()
}

pub fn parse_ytdlp_version(raw: &str) -> Option<(u32, u32, u32)> {
    for token in raw.split(|c: char| c.is_whitespace() || c == '@' || c == '[' || c == ']') {
        let trimmed = token.trim();
        let parts: Vec<&str> = trimmed.split('.').collect();
        if parts.len() >= 3 {
            let Ok(year) = parts[0].parse::<u32>() else {
                continue;
            };
            let Ok(month) = parts[1].parse::<u32>() else {
                continue;
            };
            let day_digits: String = parts[2].chars().take_while(|c| c.is_ascii_digit()).collect();
            let Ok(day) = day_digits.parse::<u32>() else {
                continue;
            };
            if (2020..=2100).contains(&year) && (1..=12).contains(&month) && (1..=31).contains(&day)
            {
                return Some((year, month, day));
            }
        }
    }
    None
}

pub fn validate_youtube_url(raw_url: &str) -> Result<String, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("YouTube URL cannot be empty.".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("Invalid YouTube URL.".to_string());
    }

    let allowed_hosts = [
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
        "youtube-nocookie.com",
        "www.youtube-nocookie.com",
    ];

    let lower_trimmed = trimmed.to_lowercase();
    let candidate = if !lower_trimmed.contains("://")
        && allowed_hosts.iter().any(|h| {
            lower_trimmed.starts_with(&format!("{h}/"))
                || lower_trimmed.starts_with(&format!("{h}?"))
        })
    {
        format!("https://{trimmed}")
    } else {
        trimmed.to_string()
    };

    let parsed = url::Url::parse(&candidate)
        .map_err(|_| "Please enter a valid http:// or https:// YouTube URL.".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("YouTube URL must start with http:// or https://.".to_string());
    }
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    if !allowed_hosts.contains(&host.as_str()) {
        return Err(format!(
            "URL host '{}' is not a recognized YouTube domain (expected youtube.com or youtu.be).",
            host
        ));
    }

    let path = parsed.path().trim_matches('/');
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    let has_watch_v = parsed
        .query_pairs()
        .any(|(k, v)| k == "v" && !v.trim().is_empty());

    if host == "youtu.be" {
        let vid = segments.first().copied().unwrap_or("");
        if vid.is_empty() || matches!(vid.to_lowercase().as_str(), "watch" | "playlist" | "channel" | "results" | "feed") || vid.starts_with('@') {
            return Err("YouTube short URL does not include a valid video ID.".to_string());
        }
        return Ok(parsed.to_string());
    }

    let is_valid_single_video = (has_watch_v
        && (path.is_empty() || path.eq_ignore_ascii_case("watch")))
        || (segments.len() >= 2
            && matches!(
                segments[0].to_lowercase().as_str(),
                "live" | "shorts" | "embed" | "v"
            )
            && !segments[1].trim().is_empty());

    if !is_valid_single_video {
        if path.eq_ignore_ascii_case("watch") {
            return Err("YouTube watch URL is missing the `?v=` video ID parameter.".to_string());
        }
        return Err(
            "Please enter a direct YouTube video or live-stream URL (not a channel or playlist page)."
                .to_string(),
        );
    }

    Ok(parsed.to_string())
}

async fn run_cancellable_command(
    mut cmd: Command,
    tool_label: &str,
    cancel_flag: &AtomicBool,
) -> Result<(String, String), String> {
    if cancel_flag.load(Ordering::Acquire) {
        return Err("CANCELLED".to_string());
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!(
                "Required media tool '{tool_label}' was not found in PATH. Please install '{tool_label}' and try again."
            )
        } else {
            format!("Failed to launch '{tool_label}': {e}")
        }
    })?;

    let output_fut = child.wait_with_output();
    tokio::pin!(output_fut);

    loop {
        tokio::select! {
            res = &mut output_fut => {
                let out = res.map_err(|e| format!("Error waiting for '{tool_label}': {e}"))?;
                let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
                let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
                if !out.status.success() {
                    let tail: String = stderr
                        .lines()
                        .rev()
                        .take(8)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect::<Vec<_>>()
                        .join(" | ");
                    let detail = if tail.trim().is_empty() {
                        stdout.trim().to_string()
                    } else {
                        tail
                    };
                    return Err(format!(
                        "{tool_label} failed (exit {:?}): {}",
                        out.status.code(),
                        detail
                    ));
                }
                return Ok((stdout, stderr));
            }
            _ = tokio::time::sleep(Duration::from_millis(180)) => {
                if cancel_flag.load(Ordering::Acquire) {
                    return Err("CANCELLED".to_string());
                }
            }
        }
    }
}

fn is_unmerged_ytdlp_stream_fragment(fname: &str) -> bool {
    // Matches intermediate split stream files like `yt_source.f137.mp4` or `yt_source.f251.webm`
    let Some(rest) = fname.strip_prefix("yt_source.f") else {
        return false;
    };
    let Some((digits, _ext)) = rest.split_once('.') else {
        return false;
    };
    !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit())
}

fn clean_stale_yt_source_files(project_dir: &Path) {
    if let Ok(existing) = std::fs::read_dir(project_dir) {
        for entry in existing.flatten() {
            let p = entry.path();
            if p.is_file()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.starts_with("yt_source."))
                    .unwrap_or(false)
            {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn find_in_system_path(bin_names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in bin_names {
            #[cfg(windows)]
            if !name.ends_with(".exe") && !name.ends_with(".cmd") && !name.ends_with(".bat") {
                for ext in [".exe", ".cmd", ".bat"] {
                    let exe_cand = dir.join(format!("{name}{ext}"));
                    if is_executable_file(&exe_cand) {
                        return Some(exe_cand);
                    }
                }
            }
            let cand = dir.join(name);
            if is_executable_file(&cand) {
                return Some(cand);
            }
        }
    }
    None
}

fn find_in_common_user_bin_dirs(tool_name: &str) -> Option<PathBuf> {
    let bin_file = if cfg!(windows) && !tool_name.ends_with(".exe") {
        format!("{tool_name}.exe")
    } else {
        tool_name.to_string()
    };
    let mut dirs_to_check: Vec<PathBuf> = Vec::new();
    if let Some(home) = dirs::home_dir() {
        dirs_to_check.push(home.join(".local").join("bin"));
        dirs_to_check.push(home.join("bin"));
        dirs_to_check.push(home.join(".nix-profile").join("bin"));
    }
    #[cfg(unix)]
    {
        dirs_to_check.push(PathBuf::from("/opt/homebrew/bin"));
        dirs_to_check.push(PathBuf::from("/usr/local/bin"));
        dirs_to_check.push(PathBuf::from("/nix/var/nix/profiles/default/bin"));
        dirs_to_check.push(PathBuf::from("/home/linuxbrew/.linuxbrew/bin"));
        dirs_to_check.push(PathBuf::from("/snap/bin"));
    }
    dirs_to_check
        .into_iter()
        .map(|d| d.join(&bin_file))
        .find(|p| is_executable_file(p))
}

fn parse_semver_dir_name(name: &str) -> (u32, u32, u32) {
    let clean = name.trim_start_matches('v').trim_start_matches('V');
    let mut nums = clean
        .split('.')
        .map(|p| p.parse::<u32>().unwrap_or(0));
    (
        nums.next().unwrap_or(0),
        nums.next().unwrap_or(0),
        nums.next().unwrap_or(0),
    )
}

fn find_latest_nvm_node(home: &Path) -> Option<((u32, u32, u32), PathBuf)> {
    let nvm_versions = home.join(".nvm").join("versions").join("node");
    let entries = std::fs::read_dir(nvm_versions).ok()?;
    let mut candidates: Vec<((u32, u32, u32), PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let dir_path = entry.path();
        if !dir_path.is_dir() {
            continue;
        }
        let ver_str = entry.file_name().to_string_lossy().into_owned();
        let node_bin = if cfg!(windows) {
            dir_path.join("node.exe")
        } else {
            dir_path.join("bin").join("node")
        };
        if is_executable_file(&node_bin) {
            candidates.push((parse_semver_dir_name(&ver_str), node_bin));
        }
    }
    candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
    candidates.into_iter().next()
}

/// Discovers External JavaScript (EJS) runtimes (`deno`, `node`, `quickjs`, `bun`) for `yt-dlp`,
/// checking both `PATH` and common user runtime managers (`~/.nvm`, `~/.deno`, `~/.volta`, `~/.fnm`,
/// `~/.asdf`, `~/.bun`, Homebrew) that are frequently absent from GUI desktop `.desktop`/Finder `PATH`s.
pub fn discover_js_runtimes() -> Vec<String> {
    let mut specs: Vec<String> = Vec::new();
    let home_opt = dirs::home_dir();

    // 1. Deno
    if let Some(p) = find_in_system_path(&["deno"]) {
        specs.push(format!("deno:{}", p.display()));
    } else {
        let mut deno_fallbacks: Vec<PathBuf> = Vec::new();
        if let Some(ref h) = home_opt {
            deno_fallbacks.push(h.join(".deno").join("bin").join(if cfg!(windows) {
                "deno.exe"
            } else {
                "deno"
            }));
        }
        #[cfg(unix)]
        {
            deno_fallbacks.push(PathBuf::from("/opt/homebrew/bin/deno"));
            deno_fallbacks.push(PathBuf::from("/usr/local/bin/deno"));
        }
        if let Some(p) = deno_fallbacks.into_iter().find(|p| is_executable_file(p)) {
            specs.push(format!("deno:{}", p.display()));
        }
    }

    // 2. Node.js (NOT enabled by default in yt-dlp unless explicitly passed via `--js-runtimes`)
    let nvm_modern = home_opt
        .as_deref()
        .and_then(find_latest_nvm_node)
        .filter(|((maj, _, _), _)| *maj >= 20)
        .map(|(_, p)| p);
    let path_node = find_in_system_path(&["node"]);
    if let Some(p) = match (&path_node, &nvm_modern) {
        // Prefer modern ~/.nvm Node (v20+) over a distro `/usr/bin/node` (which may be old Node 16/18)
        (Some(pn), Some(nvm_p)) if pn == Path::new("/usr/bin/node") => Some(nvm_p.clone()),
        (Some(pn), _) => Some(pn.clone()),
        (None, Some(nvm_p)) => Some(nvm_p.clone()),
        (None, None) => None,
    } {
        specs.push(format!("node:{}", p.display()));
    } else {
        let mut node_fallbacks: Vec<PathBuf> = Vec::new();
        if let Some(ref h) = home_opt {
            let bin_name = if cfg!(windows) { "node.exe" } else { "node" };
            node_fallbacks.push(h.join(".volta").join("bin").join(bin_name));
            node_fallbacks.push(h.join(".asdf").join("shims").join(bin_name));
            node_fallbacks.push(
                h.join(".local")
                    .join("share")
                    .join("mise")
                    .join("shims")
                    .join(bin_name),
            );
            node_fallbacks.push(
                h.join(".fnm")
                    .join("aliases")
                    .join("default")
                    .join("bin")
                    .join(bin_name),
            );
            node_fallbacks.push(
                h.join(".local")
                    .join("share")
                    .join("fnm")
                    .join("aliases")
                    .join("default")
                    .join("bin")
                    .join(bin_name),
            );
        }
        #[cfg(unix)]
        {
            node_fallbacks.push(PathBuf::from("/opt/homebrew/bin/node"));
            node_fallbacks.push(PathBuf::from("/usr/local/bin/node"));
            node_fallbacks.push(PathBuf::from("/usr/bin/node"));
        }
        #[cfg(windows)]
        {
            node_fallbacks.push(PathBuf::from(r"C:\Program Files\nodejs\node.exe"));
        }
        if let Some(p) = node_fallbacks.into_iter().find(|p| is_executable_file(p)) {
            specs.push(format!("node:{}", p.display()));
        }
    }

    // 3. QuickJS (pass explicit executable path so `qjs` binaries are located directly)
    if let Some(qjs_path) = find_in_system_path(&["qjs", "quickjs"]) {
        specs.push(format!("quickjs:{}", qjs_path.display()));
    }

    // 4. Bun (fallback if neither Deno, Node, nor QuickJS is installed)
    if specs.is_empty() {
        if let Some(bun_path) = find_in_system_path(&["bun"]) {
            specs.push(format!("bun:{}", bun_path.display()));
        } else if let Some(ref h) = home_opt {
            let bun_bin = h
                .join(".bun")
                .join("bin")
                .join(if cfg!(windows) { "bun.exe" } else { "bun" });
            if is_executable_file(&bun_bin) {
                specs.push(format!("bun:{}", bun_bin.display()));
            }
        }
    }

    specs
}

/// Detects installed desktop browser profile directories for automatic `--cookies-from-browser`
/// fallback when YouTube rejects anonymous requests (`"The page needs to be reloaded"` / anti-bot).
/// On macOS, only Firefox is auto-probed in `"auto"` mode to avoid unsolicited macOS Keychain prompts.
fn detect_installed_cookie_browsers() -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let Some(home) = dirs::home_dir() else {
        return found;
    };

    // Firefox first (uses standard SQLite cookies.sqlite with no OS keyring prompt or Windows file lock)
    #[cfg(target_os = "linux")]
    {
        let std_ff = home.join(".mozilla").join("firefox");
        let xdg_ff = home.join(".config").join("mozilla").join("firefox");
        let flatpak_ff = home.join(".var/app/org.mozilla.firefox/.mozilla/firefox");
        let snap_ff = home.join("snap/firefox/common/.mozilla/firefox");
        if std_ff.is_dir() {
            found.push("firefox".to_string());
        } else if xdg_ff.is_dir() {
            found.push(format!("firefox:{}", xdg_ff.display()));
        } else if flatpak_ff.is_dir() {
            found.push(format!("firefox:{}", flatpak_ff.display()));
        } else if snap_ff.is_dir() {
            found.push(format!("firefox:{}", snap_ff.display()));
        }
    }
    #[cfg(target_os = "macos")]
    {
        let mac_ff = home.join("Library/Application Support/Firefox");
        if mac_ff.is_dir() {
            found.push("firefox".to_string());
        }
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(roaming) = dirs::config_dir() {
            if roaming.join("Mozilla").join("Firefox").is_dir() {
                found.push("firefox".to_string());
            }
        }
    }

    // Prioritize Chrome & Brave ahead of Chromium (since empty ~/.config/chromium folders are
    // often created by Electron/headless tools) and check Linux Flatpak/Snap profiles too.
    #[cfg(target_os = "linux")]
    {
        let linux_browser_families: &[(&str, PathBuf, Vec<PathBuf>)] = &[
            (
                "chrome",
                home.join(".config/google-chrome"),
                vec![home.join(".var/app/com.google.Chrome/config/google-chrome")],
            ),
            (
                "brave",
                home.join(".config/BraveSoftware/Brave-Browser"),
                vec![home.join(".var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser")],
            ),
            (
                "edge",
                home.join(".config/microsoft-edge"),
                vec![home.join(".var/app/com.microsoft.Edge/config/microsoft-edge")],
            ),
            ("vivaldi", home.join(".config/vivaldi"), Vec::new()),
            (
                "chromium",
                home.join(".config/chromium"),
                vec![
                    home.join(".var/app/org.chromium.Chromium/config/chromium"),
                    home.join("snap/chromium/common/chromium"),
                ],
            ),
        ];
        for (name, std_dir, alt_dirs) in linux_browser_families {
            if std_dir.is_dir() {
                found.push((*name).to_string());
            } else if let Some(alt) = alt_dirs.iter().find(|d| d.is_dir()) {
                found.push(format!("{name}:{}", alt.display()));
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(local) = dirs::data_local_dir() {
            let win_candidates = [
                ("chrome", local.join(r"Google\Chrome\User Data")),
                ("edge", local.join(r"Microsoft\Edge\User Data")),
                ("brave", local.join(r"BraveSoftware\Brave-Browser\User Data")),
                ("vivaldi", local.join(r"Vivaldi\User Data")),
                ("chromium", local.join(r"Chromium\User Data")),
            ];
            for (name, dir) in win_candidates {
                if dir.is_dir() {
                    found.push(name.to_string());
                }
            }
        }
    }

    found.truncate(3);
    found
}

fn ytdlp_release_asset_candidates() -> &'static [&'static str] {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => &["yt-dlp_linux", "yt-dlp_musllinux", "yt-dlp"],
        ("linux", "aarch64") => &[
            "yt-dlp_linux_aarch64",
            "yt-dlp_musllinux_aarch64",
            "yt-dlp",
        ],
        ("macos", _) => &["yt-dlp_macos", "yt-dlp"],
        ("windows", "aarch64") => &["yt-dlp_arm64.exe", "yt-dlp.exe"],
        ("windows", _) => &["yt-dlp.exe"],
        _ => &["yt-dlp"],
    }
}

pub fn parse_sha256sums_manifest(manifest: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in manifest.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(raw_name) = parts.next() else {
            continue;
        };
        let fname = raw_name.trim_start_matches('*');
        if hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()) && !fname.is_empty() {
            map.insert(fname.to_string(), hash.to_ascii_lowercase());
        }
    }
    map
}

async fn probe_ytdlp_version(
    exe: &str,
    cancel_flag: &AtomicBool,
) -> Result<Option<(u32, u32, u32)>, String> {
    let mut cmd = Command::new(exe);
    cmd.arg("--version");
    match run_cancellable_command(cmd, "yt-dlp", cancel_flag).await {
        Ok((stdout, stderr)) => Ok(parse_ytdlp_version(&stdout).or_else(|| parse_ytdlp_version(&stderr))),
        Err(e) if e == "CANCELLED" => Err(e),
        Err(_) => Ok(None),
    }
}

#[derive(Debug, Clone)]
struct ResolvedYtDlpBinary {
    exe_path: String,
    version: Option<(u32, u32, u32)>,
    is_managed_standalone: bool,
    download_attempted: bool,
    update_note: Option<String>,
}

fn managed_ytdlp_binary_path(bin_dir: &Path) -> PathBuf {
    bin_dir.join(if cfg!(windows) {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    })
}

fn file_modified_within(path: &Path, max_age: Duration) -> bool {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|mtime| SystemTime::now().duration_since(mtime).ok())
        .map(|age| age < max_age)
        .unwrap_or(false)
}

async fn download_verified_standalone_ytdlp(
    bin_dir: &Path,
    release_base_url: &str,
    cancel_flag: &AtomicBool,
) -> Result<(PathBuf, (u32, u32, u32)), String> {
    if cancel_flag.load(Ordering::Acquire) {
        return Err("CANCELLED".to_string());
    }
    std::fs::create_dir_all(bin_dir).map_err(|e| {
        format!(
            "Failed to create managed bin directory '{}': {e}",
            bin_dir.display()
        )
    })?;

    let client = crate::http_client::build_api_http_client(180)?;
    let base = release_base_url.trim().trim_end_matches('/');
    let sums_url = format!("{base}/SHA2-256SUMS");

    let sums_fut = async {
        let resp = client
            .get(&sums_url)
            .send()
            .await
            .map_err(|e| format!("Could not reach yt-dlp releases ({sums_url}): {e}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "SHA2-256SUMS download returned HTTP {}",
                resp.status().as_u16()
            ));
        }
        resp.text()
            .await
            .map_err(|e| format!("Failed reading SHA2-256SUMS: {e}"))
    };
    tokio::pin!(sums_fut);
    let sums_text = loop {
        tokio::select! {
            res = &mut sums_fut => break res?,
            _ = tokio::time::sleep(Duration::from_millis(180)) => {
                if cancel_flag.load(Ordering::Acquire) {
                    return Err("CANCELLED".to_string());
                }
            }
        }
    };

    let checksums = parse_sha256sums_manifest(&sums_text);
    if checksums.is_empty() {
        return Err("SHA2-256SUMS manifest did not contain any valid SHA-256 entries.".to_string());
    }

    let managed_dest = managed_ytdlp_binary_path(bin_dir);
    let mut last_asset_err = String::new();

    for &asset_name in ytdlp_release_asset_candidates() {
        let Some(expected_sha) = checksums.get(asset_name) else {
            last_asset_err = format!("Asset '{asset_name}' not listed in SHA2-256SUMS.");
            continue;
        };
        let asset_url = format!("{base}/{asset_name}");
        let dl_fut = async {
            let resp = client
                .get(&asset_url)
                .send()
                .await
                .map_err(|e| format!("Failed downloading '{asset_url}': {e}"))?;
            if !resp.status().is_success() {
                return Err(format!(
                    "Asset '{asset_name}' returned HTTP {}",
                    resp.status().as_u16()
                ));
            }
            resp.bytes()
                .await
                .map_err(|e| format!("Failed reading '{asset_name}' bytes: {e}"))
        };
        tokio::pin!(dl_fut);
        let bytes = loop {
            tokio::select! {
                res = &mut dl_fut => {
                    match res {
                        Ok(b) => break b,
                        Err(e) => {
                            last_asset_err = e;
                            break axum::body::Bytes::new();
                        }
                    }
                }
                _ = tokio::time::sleep(Duration::from_millis(180)) => {
                    if cancel_flag.load(Ordering::Acquire) {
                        return Err("CANCELLED".to_string());
                    }
                }
            }
        };
        if bytes.len() < 128 {
            if last_asset_err.is_empty() {
                last_asset_err = format!("Downloaded '{asset_name}' was unexpectedly small.");
            }
            continue;
        }

        let actual_sha = hex::encode(Sha256::digest(&bytes));
        if actual_sha != *expected_sha {
            last_asset_err = format!(
                "SHA-256 mismatch for '{asset_name}' (expected {expected_sha}, got {actual_sha})."
            );
            continue;
        }

        let nonce: u64 = rand::random();
        let tmp_path = bin_dir.join(format!(
            ".yt-dlp.tmp.{}.{:016x}{}",
            std::process::id(),
            nonce,
            if cfg!(windows) { ".exe" } else { "" }
        ));

        // Write, flush, and drop file handle before chmod/exec to avoid Linux ETXTBSY
        let write_res = (|| -> Result<(), String> {
            let mut f = std::fs::File::create(&tmp_path)
                .map_err(|e| format!("Failed creating '{}': {e}", tmp_path.display()))?;
            f.write_all(&bytes)
                .map_err(|e| format!("Failed writing '{}': {e}", tmp_path.display()))?;
            f.sync_all()
                .map_err(|e| format!("Failed syncing '{}': {e}", tmp_path.display()))?;
            Ok(())
        })();
        if let Err(e) = write_res {
            let _ = std::fs::remove_file(&tmp_path);
            last_asset_err = e;
            continue;
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o755));
        }

        let tmp_str = tmp_path.to_string_lossy().to_string();
        match probe_ytdlp_version(&tmp_str, cancel_flag).await {
            Ok(Some(ver)) => {
                #[cfg(windows)]
                if managed_dest.exists() {
                    let _ = std::fs::remove_file(&managed_dest);
                }
                if let Err(e) = std::fs::rename(&tmp_path, &managed_dest) {
                    let _ = std::fs::remove_file(&tmp_path);
                    last_asset_err = format!("Failed installing managed yt-dlp binary: {e}");
                    continue;
                }
                return Ok((managed_dest, ver));
            }
            Ok(None) => {
                let _ = std::fs::remove_file(&tmp_path);
                last_asset_err =
                    format!("Downloaded '{asset_name}' failed `--version` self-check on this OS.");
            }
            Err(e) => {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(e);
            }
        }
    }

    Err(if last_asset_err.is_empty() {
        "No compatible yt-dlp release asset could be installed.".to_string()
    } else {
        last_asset_err
    })
}

async fn resolve_ytdlp_binary(
    bins: &MediaBinaries,
    options: &YoutubeDownloadOptions,
    force_refresh: bool,
    cancel_flag: &AtomicBool,
) -> Result<ResolvedYtDlpBinary, String> {
    // Respect explicit binary overrides (`LECTURE_TRANSCRIBER_YTDLP` or test mock binaries) untouched
    if bins.yt_dlp != "yt-dlp" {
        let ver = probe_ytdlp_version(&bins.yt_dlp, cancel_flag).await?;
        return Ok(ResolvedYtDlpBinary {
            exe_path: bins.yt_dlp.clone(),
            version: ver,
            is_managed_standalone: false,
            download_attempted: false,
            update_note: None,
        });
    }

    let lock = YTDLP_UPDATE_LOCK.get_or_init(|| tokio::sync::Mutex::new(()));
    let _guard = lock.lock().await;

    let mut system_exe = "yt-dlp".to_string();
    let mut system_ver = probe_ytdlp_version("yt-dlp", cancel_flag).await?;
    if system_ver.is_none() {
        if let Some(alt_sys) = find_in_common_user_bin_dirs("yt-dlp") {
            let alt_str = alt_sys.to_string_lossy().to_string();
            if let Some(v) = probe_ytdlp_version(&alt_str, cancel_flag).await? {
                system_exe = alt_str;
                system_ver = Some(v);
            }
        }
    }

    let mut managed_info: Option<(PathBuf, (u32, u32, u32))> = None;
    if let Some(ref bin_dir) = options.managed_bin_dir {
        let mpath = managed_ytdlp_binary_path(bin_dir);
        if mpath.is_file() {
            let mstr = mpath.to_string_lossy().to_string();
            if let Some(mver) = probe_ytdlp_version(&mstr, cancel_flag).await? {
                managed_info = Some((mpath, mver));
            }
        }
    }

    let best_existing: Option<(String, (u32, u32, u32), bool)> = match (&managed_info, system_ver) {
        (Some((mp, mv)), Some(sv)) => {
            if *mv >= sv {
                Some((mp.to_string_lossy().to_string(), *mv, true))
            } else {
                Some((system_exe.clone(), sv, false))
            }
        }
        (Some((mp, mv)), None) => Some((mp.to_string_lossy().to_string(), *mv, true)),
        (None, Some(sv)) => Some((system_exe.clone(), sv, false)),
        (None, None) => None,
    };

    let auto_update_disabled = std::env::var("LECTURE_TRANSCRIBER_DISABLE_YTDLP_AUTO_UPDATE")
        .ok()
        .map(|v| v.trim() == "1" || v.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false);

    let needs_upgrade = match &best_existing {
        None => true,
        Some((_, ver, _)) if *ver < MIN_MODERN_YTDLP_VERSION => true,
        _ if force_refresh => options
            .managed_bin_dir
            .as_ref()
            .map(|d| !file_modified_within(&managed_ytdlp_binary_path(d), Duration::from_secs(12 * 3600)))
            .unwrap_or(false),
        _ => false,
    };

    let mut update_note: Option<String> = None;
    let mut download_attempted = false;
    if needs_upgrade && !auto_update_disabled {
        if let Some(ref bin_dir) = options.managed_bin_dir {
            download_attempted = true;
            let release_url = options
                .release_base_url
                .as_deref()
                .unwrap_or(DEFAULT_YTDLP_RELEASE_BASE_URL);
            match download_verified_standalone_ytdlp(bin_dir, release_url, cancel_flag).await {
                Ok((mpath, mver)) => {
                    return Ok(ResolvedYtDlpBinary {
                        exe_path: mpath.to_string_lossy().to_string(),
                        version: Some(mver),
                        is_managed_standalone: true,
                        download_attempted: true,
                        update_note: None,
                    });
                }
                Err(e) if e == "CANCELLED" => return Err(e),
                Err(e) => {
                    update_note = Some(format!("Auto-update of yt-dlp skipped ({e})"));
                }
            }
        }
    }

    if let Some((exe, ver, is_managed)) = best_existing {
        return Ok(ResolvedYtDlpBinary {
            exe_path: exe,
            version: Some(ver),
            is_managed_standalone: is_managed,
            download_attempted,
            update_note,
        });
    }

    Ok(ResolvedYtDlpBinary {
        exe_path: system_exe,
        version: None,
        is_managed_standalone: false,
        download_attempted,
        update_note,
    })
}

#[derive(Debug, Clone)]
struct YtDlpAttemptPlan {
    ignore_config: bool,
    player_client: Option<&'static str>,
    cookies_browser: Option<String>,
    cookies_file: Option<PathBuf>,
    remote_ejs_github: bool,
}

fn is_retriable_youtube_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("[youtube")
        || lower.contains("page needs to be reloaded")
        || lower.contains("unplayable")
        || lower.contains("sign in to confirm")
        || lower.contains("failed to extract any player response")
        || lower.contains("http error 403")
        || lower.contains("requested format is not available")
        || lower.contains("nsig extraction failed")
        || lower.contains("signature extraction failed")
        || lower.contains("unable to download api page")
}

fn is_cookie_store_access_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    let mentions_cookie_store = lower.contains("cookie")
        || lower.contains("profile")
        || lower.contains("keyring")
        || lower.contains("kwallet")
        || lower.contains("secretstorage")
        || lower.contains("libsecret")
        || lower.contains("dpapi")
        || lower.contains("app-bound")
        || lower.contains("org.freedesktop.dbus");
    let mentions_access_failure = lower.contains("could not find")
        || lower.contains("could not copy")
        || lower.contains("failed to decrypt")
        || lower.contains("failed to load")
        || lower.contains("database is locked")
        || lower.contains("permission denied")
        || lower.contains("operation not permitted")
        || lower.contains("being used by another process")
        || lower.contains("errno 13")
        || lower.contains("secretstorage")
        || lower.contains("dpapi");
    mentions_cookie_store && mentions_access_failure
}

fn has_nonempty_cookies_file(path_opt: Option<&Path>) -> Option<PathBuf> {
    let p = path_opt?;
    let meta = std::fs::metadata(p).ok()?;
    if meta.is_file() && meta.len() > 0 {
        Some(p.to_path_buf())
    } else {
        None
    }
}

fn build_ytdlp_attempt_plans(
    resolved: &ResolvedYtDlpBinary,
    cookies_pref: &str,
    cookies_file_opt: Option<&Path>,
) -> Result<Vec<YtDlpAttemptPlan>, String> {
    let norm_pref = normalize_youtube_cookies_browser(cookies_pref);
    let existing_cookies_file = has_nonempty_cookies_file(cookies_file_opt);

    if norm_pref == "cookies_txt" && existing_cookies_file.is_none() {
        let expected_path = cookies_file_opt
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| "~/LectureTranscriber/cookies.txt".to_string());
        return Err(format!(
            "cookies.txt file not found (or empty) at '{expected_path}'. Export your logged-in YouTube cookies in Netscape format to '{expected_path}', or switch 'YouTube Browser Session' to 'Auto' or your browser."
        ));
    }

    // Custom/mock binaries that don't report a standard `YYYY.MM.DD` yt-dlp version
    if resolved.version.is_none() {
        let (explicit_cookie, explicit_file) = match norm_pref {
            "auto" | "none" => (None, None),
            "cookies_txt" => (None, existing_cookies_file),
            other => (Some(other.to_string()), None),
        };
        return Ok(vec![YtDlpAttemptPlan {
            ignore_config: false,
            player_client: None,
            cookies_browser: explicit_cookie,
            cookies_file: explicit_file,
            remote_ejs_github: false,
        }]);
    }

    let supports_ejs = resolved.version >= Some(MIN_EJS_YTDLP_VERSION);
    let remote_ejs = supports_ejs && !resolved.is_managed_standalone;

    let plans = match norm_pref {
        "none" => vec![
            YtDlpAttemptPlan {
                ignore_config: false,
                player_client: None,
                cookies_browser: None,
                cookies_file: None,
                remote_ejs_github: remote_ejs,
            },
            YtDlpAttemptPlan {
                ignore_config: true,
                player_client: Some("web_safari,web,mweb"),
                cookies_browser: None,
                cookies_file: None,
                remote_ejs_github: remote_ejs,
            },
        ],
        "cookies_txt" => {
            let cf = existing_cookies_file;
            vec![
                YtDlpAttemptPlan {
                    ignore_config: false,
                    player_client: None,
                    cookies_browser: None,
                    cookies_file: cf.clone(),
                    remote_ejs_github: remote_ejs,
                },
                YtDlpAttemptPlan {
                    ignore_config: true,
                    player_client: Some("web_safari,web,mweb"),
                    cookies_browser: None,
                    cookies_file: cf,
                    remote_ejs_github: remote_ejs,
                },
            ]
        }
        "auto" => {
            let mut plans = vec![
                YtDlpAttemptPlan {
                    ignore_config: false,
                    player_client: None,
                    cookies_browser: None,
                    cookies_file: None,
                    remote_ejs_github: remote_ejs,
                },
                YtDlpAttemptPlan {
                    ignore_config: true,
                    player_client: Some("web_safari,web,mweb"),
                    cookies_browser: None,
                    cookies_file: None,
                    remote_ejs_github: remote_ejs,
                },
            ];
            if let Some(cf) = existing_cookies_file {
                plans.push(YtDlpAttemptPlan {
                    ignore_config: true,
                    player_client: None,
                    cookies_browser: None,
                    cookies_file: Some(cf.clone()),
                    remote_ejs_github: remote_ejs,
                });
                plans.push(YtDlpAttemptPlan {
                    ignore_config: true,
                    player_client: Some("web_safari,web,mweb"),
                    cookies_browser: None,
                    cookies_file: Some(cf),
                    remote_ejs_github: remote_ejs,
                });
            }
            for browser in detect_installed_cookie_browsers() {
                // Try modern yt-dlp's default authenticated player clients FIRST, then fallback clients
                plans.push(YtDlpAttemptPlan {
                    ignore_config: true,
                    player_client: None,
                    cookies_browser: Some(browser.clone()),
                    cookies_file: None,
                    remote_ejs_github: remote_ejs,
                });
                plans.push(YtDlpAttemptPlan {
                    ignore_config: true,
                    player_client: Some("web_safari,web,mweb"),
                    cookies_browser: Some(browser),
                    cookies_file: None,
                    remote_ejs_github: remote_ejs,
                });
            }
            plans
        }
        explicit_browser => {
            let resolved_browser = resolve_explicit_browser_cookie_spec(explicit_browser);
            vec![
                YtDlpAttemptPlan {
                    ignore_config: false,
                    player_client: None,
                    cookies_browser: Some(resolved_browser.clone()),
                    cookies_file: None,
                    remote_ejs_github: remote_ejs,
                },
                YtDlpAttemptPlan {
                    ignore_config: true,
                    player_client: Some("web_safari,web,mweb"),
                    cookies_browser: Some(resolved_browser),
                    cookies_file: None,
                    remote_ejs_github: remote_ejs,
                },
                YtDlpAttemptPlan {
                    ignore_config: true,
                    player_client: Some("web_safari,web,mweb"),
                    cookies_browser: None,
                    cookies_file: None,
                    remote_ejs_github: remote_ejs,
                },
            ]
        }
    };
    Ok(plans)
}

fn resolve_explicit_browser_cookie_spec(norm_browser: &str) -> String {
    #[cfg(target_os = "linux")]
    if let Some(home) = dirs::home_dir() {
        let candidates: Option<(PathBuf, Vec<PathBuf>)> = match norm_browser {
            "firefox" => Some((
                home.join(".mozilla").join("firefox"),
                vec![
                    home.join(".config").join("mozilla").join("firefox"),
                    home.join(".var/app/org.mozilla.firefox/.mozilla/firefox"),
                    home.join("snap/firefox/common/.mozilla/firefox"),
                ],
            )),
            "chrome" => Some((
                home.join(".config/google-chrome"),
                vec![home.join(".var/app/com.google.Chrome/config/google-chrome")],
            )),
            "brave" => Some((
                home.join(".config/BraveSoftware/Brave-Browser"),
                vec![home.join(".var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser")],
            )),
            "edge" => Some((
                home.join(".config/microsoft-edge"),
                vec![home.join(".var/app/com.microsoft.Edge/config/microsoft-edge")],
            )),
            "chromium" => Some((
                home.join(".config/chromium"),
                vec![
                    home.join(".var/app/org.chromium.Chromium/config/chromium"),
                    home.join("snap/chromium/common/chromium"),
                ],
            )),
            _ => None,
        };
        if let Some((std_dir, alts)) = candidates {
            if !std_dir.is_dir() {
                for alt in alts {
                    if alt.is_dir() {
                        return format!("{norm_browser}:{}", alt.display());
                    }
                }
            }
        }
    }
    norm_browser.to_string()
}

pub async fn download_youtube_media(
    bins: &MediaBinaries,
    youtube_url: &str,
    project_dir: &Path,
    cancel_flag: &AtomicBool,
) -> Result<YoutubeDownloadResult, String> {
    download_youtube_media_with_options(
        bins,
        youtube_url,
        project_dir,
        &YoutubeDownloadOptions::default(),
        cancel_flag,
    )
    .await
}

pub async fn download_youtube_media_with_options(
    bins: &MediaBinaries,
    youtube_url: &str,
    project_dir: &Path,
    options: &YoutubeDownloadOptions,
    cancel_flag: &AtomicBool,
) -> Result<YoutubeDownloadResult, String> {
    let valid_url = validate_youtube_url(youtube_url)?;
    let target_url = canonicalize_youtube_download_url(&valid_url);
    std::fs::create_dir_all(project_dir).map_err(|e| {
        format!(
            "Failed to create project media directory '{}': {}",
            project_dir.display(),
            e
        )
    })?;

    let mut resolved = resolve_ytdlp_binary(bins, options, false, cancel_flag).await?;
    let mut refreshed_on_error = resolved.download_attempted;
    let mut plans = build_ytdlp_attempt_plans(
        &resolved,
        &options.cookies_browser,
        options.cookies_file.as_deref(),
    )?;
    let mut failed_cookie_browsers: HashSet<String> = HashSet::new();
    let mut primary_err: Option<String> = None;
    let mut last_err = String::new();
    let mut idx = 0usize;

    let output_template = project_dir.join("yt_source.%(ext)s");
    let explicit_ffmpeg_path = Path::new(&bins.ffmpeg)
        .is_file()
        .then(|| bins.ffmpeg.clone());

    while idx < plans.len() {
        let plan = plans[idx].clone();
        idx += 1;

        if let Some(ref bspec) = plan.cookies_browser {
            if failed_cookie_browsers.contains(bspec) {
                continue;
            }
        }

        clean_stale_yt_source_files(project_dir);

        let supports_ejs = resolved.version >= Some(MIN_EJS_YTDLP_VERSION);
        let js_runtimes = if supports_ejs {
            discover_js_runtimes()
        } else {
            Vec::new()
        };

        let mut cmd = Command::new(&resolved.exe_path);
        if plan.ignore_config {
            cmd.arg("--ignore-config");
        }
        cmd.args([
            "--no-playlist",
            "--no-progress",
            "--write-info-json",
            "-S",
            "vcodec:h264,res:1080,acodec:m4a",
            "--merge-output-format",
            "mp4",
        ]);
        if let Some(ref ff_loc) = explicit_ffmpeg_path {
            cmd.args(["--ffmpeg-location", ff_loc]);
        }
        for rt in &js_runtimes {
            cmd.args(["--js-runtimes", rt]);
        }
        if plan.remote_ejs_github {
            cmd.args(["--remote-components", "ejs:github"]);
        }
        if let Some(pc) = plan.player_client {
            cmd.args(["--extractor-args", &format!("youtube:player_client={pc}")]);
        }
        if let Some(ref cfile) = plan.cookies_file {
            cmd.arg("--cookies").arg(cfile);
        } else if let Some(ref browser_spec) = plan.cookies_browser {
            cmd.args(["--cookies-from-browser", browser_spec]);
        }
        cmd.arg("-o")
            .arg(&output_template)
            .arg("--")
            .arg(&target_url);

        match run_cancellable_command(cmd, "yt-dlp", cancel_flag).await {
            Ok(_) => {
                last_err.clear();
                break;
            }
            Err(e) if e == "CANCELLED" => return Err(e),
            Err(e) => {
                let cookie_err = is_cookie_store_access_error(&e);
                if cookie_err {
                    if let Some(ref bspec) = plan.cookies_browser {
                        failed_cookie_browsers.insert(bspec.clone());
                    }
                }
                if primary_err.is_none() || (!cookie_err && e.contains("[youtube")) {
                    primary_err = Some(e.clone());
                }
                last_err = e.clone();

                let can_retry = is_retriable_youtube_error(&e)
                    || ((plan.cookies_browser.is_some() || plan.cookies_file.is_some()) && cookie_err);
                if !can_retry {
                    break;
                }

                // If the first attempt failed with a YouTube extractor error and our managed binary is
                // older than 12 hours (and we did not already try downloading during this call),
                // refresh to the latest yt-dlp release once before fallbacks.
                if !refreshed_on_error && bins.yt_dlp == "yt-dlp" && options.managed_bin_dir.is_some() {
                    refreshed_on_error = true;
                    let prev_ver = resolved.version;
                    if let Ok(updated) = resolve_ytdlp_binary(bins, options, true, cancel_flag).await {
                        if updated.version > prev_ver {
                            resolved = updated;
                            plans = build_ytdlp_attempt_plans(
                                &resolved,
                                &options.cookies_browser,
                                options.cookies_file.as_deref(),
                            )?;
                            idx = 0;
                        }
                    }
                }
            }
        }
    }

    if !last_err.is_empty() {
        let mut msg = primary_err.unwrap_or(last_err);
        if let Some((y, m, d)) = resolved.version {
            if (y, m, d) < MIN_MODERN_YTDLP_VERSION {
                msg.push_str(&format!(
                    " (Detected outdated yt-dlp {y:04}.{m:02}.{d:02}; please update via `yt-dlp -U` or `pip install -U \"yt-dlp[default]\"`)"
                ));
                if let Some(ref note) = resolved.update_note {
                    msg.push_str(&format!(" [{note}]"));
                }
            }
        }
        if msg.to_ascii_lowercase().contains("page needs to be reloaded")
            || msg.to_ascii_lowercase().contains("sign in to confirm")
        {
            msg.push_str(
                " — Tip: Select your logged-in browser (e.g. Firefox or Chrome) or 'cookies.txt in Data Folder' under 'YouTube Browser Session', then click Retry.",
            );
        }
        return Err(msg);
    }

    let mut detected_title: Option<String> = None;
    let mut merged_candidates: Vec<PathBuf> = Vec::new();
    let mut fragment_candidates: Vec<PathBuf> = Vec::new();

    let entries = std::fs::read_dir(project_dir)
        .map_err(|e| format!("Failed to inspect downloaded YouTube files: {e}"))?;
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let fname = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("");
        if !fname.starts_with("yt_source.") {
            continue;
        }
        if fname.ends_with(".info.json") {
            if let Ok(raw) = std::fs::read_to_string(&p) {
                if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                    if let Some(t) = v.get("title").and_then(|t| t.as_str()) {
                        let clean_t = t.trim();
                        if !clean_t.is_empty() {
                            detected_title = Some(clean_t.to_string());
                        }
                    }
                }
            }
        } else if !fname.ends_with(".part")
            && !fname.ends_with(".ytdl")
            && !fname.ends_with(".json")
            && !fname.ends_with(".vtt")
            && !fname.ends_with(".srt")
            && !fname.ends_with(".jpg")
            && !fname.ends_with(".webp")
            && !fname.ends_with(".png")
        {
            if is_unmerged_ytdlp_stream_fragment(fname) {
                fragment_candidates.push(p);
            } else {
                merged_candidates.push(p);
            }
        }
    }

    merged_candidates.sort();
    fragment_candidates.sort();
    let media_path = merged_candidates
        .into_iter()
        .next()
        .or_else(|| fragment_candidates.into_iter().next())
        .ok_or_else(|| {
            "yt-dlp completed without producing a playable media file.".to_string()
        })?;

    Ok(YoutubeDownloadResult {
        media_path,
        detected_title,
    })
}

pub async fn probe_media_file(
    bins: &MediaBinaries,
    media_path: &Path,
    cancel_flag: &AtomicBool,
) -> Result<MediaProbeInfo, String> {
    let meta = std::fs::metadata(media_path).map_err(|e| {
        format!(
            "Cannot access media file '{}': {}",
            media_path.display(),
            e
        )
    })?;
    if !meta.is_file() {
        return Err(format!(
            "Path '{}' is not a regular file.",
            media_path.display()
        ));
    }
    if meta.len() == 0 {
        return Err(format!(
            "Media file '{}' is empty (0 bytes).",
            media_path.display()
        ));
    }

    let mut cmd = Command::new(&bins.ffprobe);
    cmd.args([
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
    ])
    .arg(media_path);

    let (stdout, _) = run_cancellable_command(cmd, "ffprobe", cancel_flag).await?;
    let val: Value = serde_json::from_str(&stdout)
        .map_err(|e| format!("Failed to parse ffprobe JSON output: {e}"))?;

    let mut has_video = false;
    let mut has_audio = false;
    let mut video_codec = String::new();
    let mut audio_codec = String::new();
    let mut max_stream_dur = 0.0_f64;

    if let Some(streams) = val.get("streams").and_then(|s| s.as_array()) {
        for st in streams {
            let codec_type = st.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
            let codec_name = st
                .get("codec_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            let attached_pic = st
                .get("disposition")
                .and_then(|d| d.get("attached_pic"))
                .and_then(|a| a.as_i64())
                .unwrap_or(0);

            if let Some(d_str) = st.get("duration").and_then(|d| d.as_str()) {
                if let Ok(d) = d_str.parse::<f64>() {
                    if d.is_finite() && d > max_stream_dur {
                        max_stream_dur = d;
                    }
                }
            }

            if codec_type == "audio" {
                has_audio = true;
                if audio_codec.is_empty() {
                    audio_codec = codec_name;
                }
            } else if codec_type == "video" {
                // Exclude static album-art images embedded in MP3/FLAC/M4A audio files
                let is_static_cover = attached_pic == 1
                    || matches!(codec_name.as_str(), "mjpeg" | "png" | "bmp" | "webp" | "gif");
                if !is_static_cover {
                    has_video = true;
                    if video_codec.is_empty() {
                        video_codec = codec_name;
                    }
                }
            }
        }
    }

    let format_dur = val
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|d| d.is_finite() && *d > 0.0)
        .unwrap_or(max_stream_dur);

    if !has_audio {
        return Err(
            "This media file does not contain an audio stream to transcribe.".to_string(),
        );
    }

    Ok(MediaProbeInfo {
        has_video,
        has_audio,
        video_codec,
        audio_codec,
        duration_sec: format_dur.max(0.0),
    })
}

pub async fn ensure_browser_playable_media(
    bins: &MediaBinaries,
    source_path: &Path,
    probe: &MediaProbeInfo,
    project_dir: &Path,
    cancel_flag: &AtomicBool,
) -> Result<PathBuf, String> {
    let ext = source_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    if !probe.has_video {
        let browser_audio_exts = ["mp3", "wav", "ogg", "opus", "m4a", "aac", "flac", "webm"];
        if browser_audio_exts.contains(&ext.as_str()) {
            return Ok(source_path.to_path_buf());
        }
        std::fs::create_dir_all(project_dir).map_err(|e| e.to_string())?;
        let out_wav = project_dir.join("playable_audio.wav");
        let mut cmd = Command::new(&bins.ffmpeg);
        cmd.args(["-y", "-i"])
            .arg(source_path)
            .args(["-vn", "-c:a", "pcm_s16le", "-ar", "44100"])
            .arg(&out_wav);
        run_cancellable_command(cmd, "ffmpeg", cancel_flag).await?;
        return Ok(out_wav);
    }

    // Video file: `.mp4`, `.m4v`, `.webm` with common browser codecs stream directly via HTTP 206
    let direct_video = (matches!(ext.as_str(), "mp4" | "m4v")
        && matches!(probe.video_codec.as_str(), "h264" | "avc1" | "mpeg4" | "hevc" | "av1"))
        || (ext == "webm" && matches!(probe.video_codec.as_str(), "vp8" | "vp9" | "av1"));
    if direct_video {
        return Ok(source_path.to_path_buf());
    }

    std::fs::create_dir_all(project_dir).map_err(|e| e.to_string())?;
    let playable_mp4 = project_dir.join("playable_video.mp4");

    // Fast path: if video stream is already H.264 inside MKV/MOV/TS, remux video without re-encoding!
    if probe.video_codec == "h264" {
        let mut remux_cmd = Command::new(&bins.ffmpeg);
        remux_cmd
            .args(["-y", "-i"])
            .arg(source_path)
            .args([
                "-c:v",
                "copy",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-movflags",
                "+faststart",
            ])
            .arg(&playable_mp4);
        if run_cancellable_command(remux_cmd, "ffmpeg", cancel_flag)
            .await
            .is_ok()
            && playable_mp4.is_file()
        {
            return Ok(playable_mp4);
        }
    }

    // Universal H.264 + AAC transcode fallback
    let mut trans_cmd = Command::new(&bins.ffmpeg);
    trans_cmd
        .args(["-y", "-i"])
        .arg(source_path)
        .args([
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
        ])
        .arg(&playable_mp4);

    if run_cancellable_command(trans_cmd, "ffmpeg", cancel_flag)
        .await
        .is_ok()
        && playable_mp4.is_file()
    {
        return Ok(playable_mp4);
    }

    // Last resort: serve original source path directly
    Ok(source_path.to_path_buf())
}

async fn find_natural_silence_split_sec(
    bins: &MediaBinaries,
    audio_path: &Path,
    cursor: f64,
    target_end: f64,
    total_dur: f64,
    cancel_flag: &AtomicBool,
) -> f64 {
    let max_chunk = (target_end - cursor).max(10.0);
    let lookback = (max_chunk * 0.15).clamp(2.0, 45.0);
    let lookahead = (max_chunk * 0.05).clamp(1.0, 15.0);
    let win_start = (target_end - lookback).max(cursor + max_chunk * 0.5);
    let win_end = (target_end + lookahead).min(total_dur - 0.5);
    if win_end <= win_start + 0.5 {
        return target_end;
    }

    let win_dur = win_end - win_start;
    let mut cmd = Command::new(&bins.ffmpeg);
    cmd.args([
        "-hide_banner",
        "-nostats",
        "-ss",
        &format!("{win_start:.3}"),
        "-t",
        &format!("{win_dur:.3}"),
        "-i",
    ])
    .arg(audio_path)
    .args(["-af", "silencedetect=noise=-32dB:d=0.28", "-f", "null", "-"]);

    let Ok((_, stderr)) = run_cancellable_command(cmd, "ffmpeg", cancel_flag).await else {
        return target_end;
    };

    let mut current_start: Option<f64> = None;
    let mut best_mid: Option<f64> = None;
    let mut best_dist = f64::INFINITY;

    for line in stderr.lines() {
        if let Some(idx) = line.find("silence_start:") {
            let num_str = line[idx + "silence_start:".len()..].trim();
            let tok = num_str.split_whitespace().next().unwrap_or("");
            if let Ok(rel_s) = tok.parse::<f64>() {
                current_start = Some(win_start + rel_s.max(0.0));
            }
        } else if let Some(idx) = line.find("silence_end:") {
            let after = line[idx + "silence_end:".len()..].trim();
            let tok = after
                .split(['|', ' '])
                .find(|s| !s.is_empty())
                .unwrap_or("");
            if let Ok(rel_e) = tok.parse::<f64>() {
                let abs_e = win_start + rel_e.max(0.0);
                let abs_s = current_start.take().unwrap_or((abs_e - 0.3).max(win_start));
                let mid = 0.5 * (abs_s + abs_e);
                if mid > cursor + 2.0 && mid < total_dur - 0.3 {
                    let dist = (mid - target_end).abs();
                    if dist < best_dist {
                        best_dist = dist;
                        best_mid = Some(mid);
                    }
                }
            }
        }
    }

    // If speech was still silent right up to `win_end` without a `silence_end` line yet
    if best_mid.is_none() {
        if let Some(abs_s) = current_start {
            let mid = 0.5 * (abs_s + win_end);
            if mid > cursor + 2.0 && mid < total_dur - 0.3 {
                best_mid = Some(mid);
            }
        }
    }

    best_mid.unwrap_or(target_end)
}

pub async fn extract_speech_audio_and_chunks(
    bins: &MediaBinaries,
    source_path: &Path,
    total_duration_sec: f64,
    project_dir: &Path,
    chunk_max_secs: f64,
    cancel_flag: &AtomicBool,
) -> Result<(PathBuf, Vec<AudioChunkSpec>), String> {
    std::fs::create_dir_all(project_dir).map_err(|e| {
        format!(
            "Failed to create project directory '{}': {}",
            project_dir.display(),
            e
        )
    })?;

    // Prefer compact 16 kHz mono 64 kbps MP3; fall back to 16 kHz mono WAV if libmp3lame is absent
    let mp3_path = project_dir.join("extracted_speech.mp3");
    let mut mp3_cmd = Command::new(&bins.ffmpeg);
    mp3_cmd
        .args(["-y", "-i"])
        .arg(source_path)
        .args([
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "64k",
        ])
        .arg(&mp3_path);

    let (extracted_path, is_mp3) = match run_cancellable_command(mp3_cmd, "ffmpeg", cancel_flag).await {
        Ok(_) if mp3_path.is_file() && mp3_path.metadata().map(|m| m.len() > 0).unwrap_or(false) => {
            (mp3_path, true)
        }
        Err(e) if e == "CANCELLED" => return Err(e),
        _ => {
            let wav_path = project_dir.join("extracted_speech.wav");
            let mut wav_cmd = Command::new(&bins.ffmpeg);
            wav_cmd
                .args(["-y", "-i"])
                .arg(source_path)
                .args(["-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le"])
                .arg(&wav_path);
            run_cancellable_command(wav_cmd, "ffmpeg", cancel_flag).await?;
            (wav_path, false)
        }
    };

    let ext = extracted_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp3");

    let max_chunk = chunk_max_secs.max(10.0);
    // Always probe the actual extracted speech audio file so container/video padding past audio EOF
    // never generates streamless trailing chunks!
    let fallback_dur = if total_duration_sec > 0.0 {
        total_duration_sec
    } else {
        60.0
    };
    let dur = probe_media_file(bins, &extracted_path, cancel_flag)
        .await
        .ok()
        .map(|p| p.duration_sec)
        .filter(|d| *d > 0.05)
        .unwrap_or(fallback_dur);

    // Single-chunk fast path for normal-size audio
    if dur <= max_chunk + 5.0 {
        return Ok((
            extracted_path.clone(),
            vec![AudioChunkSpec {
                index: 0,
                path: extracted_path,
                start_offset_sec: 0.0,
                duration_sec: dur.max(0.5),
            }],
        ));
    }

    // Multi-chunk split for long lectures with silence-aware boundaries & clean frame encoding
    let chunks_dir = project_dir.join("chunks");
    if chunks_dir.exists() {
        let _ = std::fs::remove_dir_all(&chunks_dir);
    }
    std::fs::create_dir_all(&chunks_dir).map_err(|e| e.to_string())?;
    let mut chunks = Vec::new();
    let mut cursor = 0.0_f64;
    let mut idx = 0usize;

    while cursor < dur - 0.25 {
        let remaining = dur - cursor;
        let seg_end = if remaining <= max_chunk + 3.0 {
            dur
        } else {
            find_natural_silence_split_sec(
                bins,
                &extracted_path,
                cursor,
                cursor + max_chunk,
                dur,
                cancel_flag,
            )
            .await
        };
        let seg_dur = (seg_end - cursor).max(0.25);
        let chunk_path = chunks_dir.join(format!("chunk_{idx:03}.{ext}"));
        let mut split_cmd = Command::new(&bins.ffmpeg);
        split_cmd
            .args([
                "-y",
                "-ss",
                &format!("{cursor:.3}"),
                "-t",
                &format!("{seg_dur:.3}"),
                "-i",
            ])
            .arg(&extracted_path);
        if is_mp3 {
            split_cmd.args(["-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "64k"]);
        } else {
            split_cmd.args(["-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le"]);
        }
        split_cmd.arg(&chunk_path);

        run_cancellable_command(split_cmd, "ffmpeg", cancel_flag).await?;

        // Verify the split chunk genuinely contains a valid audio stream (> 0.08s)
        match probe_media_file(bins, &chunk_path, cancel_flag).await {
            Ok(chunk_probe) if chunk_probe.has_audio && chunk_probe.duration_sec > 0.08 => {
                chunks.push(AudioChunkSpec {
                    index: idx,
                    path: chunk_path,
                    start_offset_sec: cursor,
                    duration_sec: chunk_probe.duration_sec,
                });
            }
            Err(e) if e == "CANCELLED" => return Err(e),
            _ if !chunks.is_empty() => {
                let _ = std::fs::remove_file(&chunk_path);
                break;
            }
            Err(e) => return Err(e),
            _ => {
                let _ = std::fs::remove_file(&chunk_path);
                return Err("Extracted audio chunk did not contain playable audio.".to_string());
            }
        }

        cursor = seg_end;
        idx += 1;
    }

    Ok((extracted_path, chunks))
}

pub async fn export_video_frame_png(
    bins: &MediaBinaries,
    video_path: &Path,
    timestamp_sec: f64,
    total_duration_sec: f64,
    output_png_path: &Path,
) -> Result<PathBuf, String> {
    if !video_path.is_file() {
        return Err(format!(
            "Video file '{}' could not be found on disk.",
            video_path.display()
        ));
    }
    if let Some(parent) = output_png_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create export folder '{}': {e}", parent.display()))?;
        }
    }

    let safe_max = if total_duration_sec > 0.12 {
        (total_duration_sec - 0.08).max(0.0)
    } else {
        timestamp_sec.max(0.0)
    };
    let clamped_ts = if timestamp_sec.is_finite() {
        timestamp_sec.max(0.0).min(safe_max)
    } else {
        0.0
    };

    let candidate_timestamps = [clamped_ts, (clamped_ts - 0.35).max(0.0)];
    let never_cancel = AtomicBool::new(false);

    for ts in candidate_timestamps {
        let _ = std::fs::remove_file(output_png_path);
        let mut cmd = Command::new(&bins.ffmpeg);
        cmd.args(["-y", "-ss", &format!("{ts:.3}"), "-i"])
            .arg(video_path)
            .args(["-frames:v", "1", "-c:v", "png"])
            .arg(output_png_path);

        if run_cancellable_command(cmd, "ffmpeg", &never_cancel)
            .await
            .is_ok()
        {
            if let Ok(bytes) = std::fs::read(output_png_path) {
                if bytes.len() > 24 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                    return Ok(output_png_path.to_path_buf());
                }
            }
        }
    }

    // If `timestamp_sec` was near/past the end of the video stream (e.g. audio track outlasts video),
    // seek to the final video frame (`-sseof -0.15`) before falling back to frame 0.0!
    if clamped_ts > 0.2 {
        let _ = std::fs::remove_file(output_png_path);
        let mut eof_cmd = Command::new(&bins.ffmpeg);
        eof_cmd
            .args(["-y", "-sseof", "-0.15", "-i"])
            .arg(video_path)
            .args(["-frames:v", "1", "-c:v", "png"])
            .arg(output_png_path);
        if run_cancellable_command(eof_cmd, "ffmpeg", &never_cancel)
            .await
            .is_ok()
        {
            if let Ok(bytes) = std::fs::read(output_png_path) {
                if bytes.len() > 24 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                    return Ok(output_png_path.to_path_buf());
                }
            }
        }
    }

    let _ = std::fs::remove_file(output_png_path);
    let mut zero_cmd = Command::new(&bins.ffmpeg);
    zero_cmd
        .args(["-y", "-ss", "0.000", "-i"])
        .arg(video_path)
        .args(["-frames:v", "1", "-c:v", "png"])
        .arg(output_png_path);
    if run_cancellable_command(zero_cmd, "ffmpeg", &never_cancel)
        .await
        .is_ok()
    {
        if let Ok(bytes) = std::fs::read(output_png_path) {
            if bytes.len() > 24 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Ok(output_png_path.to_path_buf());
            }
        }
    }

    Err("ffmpeg could not extract a valid PNG video frame at the requested timestamp.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_youtube_url_accepts_valid_and_rejects_injection_or_non_yt() {
        assert!(validate_youtube_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ").is_ok());
        assert!(validate_youtube_url("https://youtu.be/dQw4w9WgXcQ?t=42").is_ok());
        assert!(validate_youtube_url("https://www.youtube.com/live/abc123XYZ").is_ok());
        assert!(validate_youtube_url("https://www.youtube.com/shorts/abc123XYZ").is_ok());
        // Auto-normalizes bare YouTube links pasted without https://
        assert_eq!(
            validate_youtube_url("www.youtube.com/watch?v=dQw4w9WgXcQ").unwrap(),
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
        );
        assert_eq!(
            validate_youtube_url("youtu.be/dQw4w9WgXcQ").unwrap(),
            "https://youtu.be/dQw4w9WgXcQ"
        );

        // Reject option injection, empty, non-YouTube domains, missing video ID, pure playlists, or channel URLs
        assert!(validate_youtube_url("--exec=rm").is_err());
        assert!(validate_youtube_url("file:///etc/passwd").is_err());
        assert!(validate_youtube_url("https://vimeo.com/123456").is_err());
        assert!(validate_youtube_url("https://www.youtube.com/").is_err());
        assert!(validate_youtube_url("https://www.youtube.com/watch").is_err());
        assert!(validate_youtube_url("https://www.youtube.com/playlist?list=PL123456789").is_err());
        assert!(validate_youtube_url("https://www.youtube.com/@MITOpenCourseWare").is_err());
        assert!(validate_youtube_url("https://www.youtube.com/channel/UCEBb1b_L6zDS3xTUrIALZOw").is_err());
    }

    #[tokio::test]
    async fn test_video_longer_than_audio_and_silence_aware_chunking() {
        use std::process::Command as StdCommand;
        let dir = std::env::temp_dir().join(format!(
            "lt_media_chunk_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // 1. Video stream is 16.5s while audio stream ends at 9.2s (without `-shortest`!).
        // With `chunk_max_secs = 10.0`, container duration (16.5s > 15.0s) used to produce a streamless 620-byte chunk_001.mp3!
        let padded_video = dir.join("padded_outro.mp4");
        let st = StdCommand::new("ffmpeg")
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x90:rate=10:duration=16.5",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=400:duration=9.2",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
            ])
            .arg(&padded_video)
            .status()
            .unwrap();
        assert!(st.success());

        let bins = MediaBinaries::default();
        let cancel = AtomicBool::new(false);
        let probe = probe_media_file(&bins, &padded_video, &cancel).await.unwrap();
        assert!(probe.duration_sec >= 16.0);

        let (_extracted, chunks) = extract_speech_audio_and_chunks(
            &bins,
            &padded_video,
            probe.duration_sec,
            &dir.join("p1"),
            10.0,
            &cancel,
        )
        .await
        .unwrap();
        assert_eq!(
            chunks.len(),
            1,
            "9.2s extracted audio inside 16.5s video must NOT produce a corrupt trailing 2nd chunk"
        );
        // Also verify PNG frame export at t=16.2s (near video end, past audio end) succeeds cleanly
        let out_png = dir.join("p1").join("end_frame.png");
        let saved = export_video_frame_png(&bins, &padded_video, 16.2, probe.duration_sec, &out_png)
            .await
            .unwrap();
        assert!(std::fs::read(&saved).unwrap().starts_with(b"\x89PNG\r\n\x1a\n"));

        // 2. Silence-aware chunk splitting: 9.0s tone + 1.2s silence [9.0..10.2] + 9.0s tone = 19.2s total.
        // With `chunk_max_secs = 10.8`, target split is 10.8s, and `silencedetect` must snap into the [9.0..10.2] pause!
        let speech_with_pause = dir.join("pause_lecture.wav");
        let st2 = StdCommand::new("ffmpeg")
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=9.0",
                "-f",
                "lavfi",
                "-i",
                "anullsrc=r=16000:cl=mono:d=1.2",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=520:duration=9.0",
                "-filter_complex",
                "[0:a][1:a][2:a]concat=n=3:v=0:a=1",
                "-ac",
                "1",
                "-ar",
                "16000",
            ])
            .arg(&speech_with_pause)
            .status()
            .unwrap();
        assert!(st2.success());

        let (_ext2, pause_chunks) = extract_speech_audio_and_chunks(
            &bins,
            &speech_with_pause,
            19.2,
            &dir.join("p2"),
            10.8,
            &cancel,
        )
        .await
        .unwrap();
        assert_eq!(pause_chunks.len(), 2);
        assert!(
            pause_chunks[1].start_offset_sec >= 9.0 && pause_chunks[1].start_offset_sec <= 10.3,
            "Expected split inside [9.0..10.2s] silence pause, got {}",
            pause_chunks[1].start_offset_sec
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_canonicalize_youtube_url_version_parser_and_cookie_allowlist() {
        // Exact playlist-embedded URL reported by the user:
        let user_url = "https://www.youtube.com/watch?v=bImyc4XkaOc&list=PLhGRN911Z5EgRYNCa-cxNAf7ZlLjVRK9a&index=2";
        let validated = validate_youtube_url(user_url).expect("Should accept watch URL with list & index");
        assert_eq!(
            canonicalize_youtube_download_url(&validated),
            "https://www.youtube.com/watch?v=bImyc4XkaOc"
        );
        assert_eq!(
            canonicalize_youtube_download_url(
                "https://youtu.be/bImyc4XkaOc?list=PLhGRN911Z5EgRYNCa-cxNAf7ZlLjVRK9a&si=abc123&t=45"
            ),
            "https://www.youtube.com/watch?v=bImyc4XkaOc"
        );
        assert_eq!(
            canonicalize_youtube_download_url(
                "https://www.youtube.com/live/bImyc4XkaOc?si=xyz&feature=share"
            ),
            "https://www.youtube.com/live/bImyc4XkaOc"
        );

        assert_eq!(parse_ytdlp_version("2025.01.26\n"), Some((2025, 1, 26)));
        assert_eq!(
            parse_ytdlp_version("stable@2026.11.05 from yt-dlp/yt-dlp"),
            Some((2026, 11, 5))
        );
        assert_eq!(parse_ytdlp_version("not-a-version"), None);

        assert_eq!(normalize_youtube_cookies_browser("firefox"), "firefox");
        assert_eq!(normalize_youtube_cookies_browser("Google-Chrome"), "chrome");
        assert_eq!(normalize_youtube_cookies_browser("cookies.txt"), "cookies_txt");
        assert_eq!(normalize_youtube_cookies_browser("cookies_txt"), "cookies_txt");
        assert_eq!(normalize_youtube_cookies_browser("none"), "none");
        // Arbitrary / injection strings strictly fall back to "auto"
        assert_eq!(
            normalize_youtube_cookies_browser("firefox --exec rm"),
            "auto"
        );

        // Cross-platform browser cookie lock/permission error detection
        assert!(is_cookie_store_access_error(
            "ERROR: Could not copy Chrome cookie database."
        ));
        assert!(is_cookie_store_access_error(
            "PermissionError: [Errno 13] Permission denied: 'Cookies'"
        ));
        assert!(is_cookie_store_access_error(
            "Operation not permitted: '/Users/u/Library/Cookies/Cookies.binarycookies'"
        ));
        assert!(is_cookie_store_access_error(
            "ERROR: Failed to decrypt with DPAPI"
        ));
        assert!(!is_cookie_store_access_error(
            "ERROR: [youtube] bImyc4XkaOc: The page needs to be reloaded."
        ));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_youtube_page_needs_to_be_reloaded_retry_and_sha256_managed_ytdlp_upgrade() {
        use axum::{routing::get, Router};
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!(
            "lt_ytdlp_reload_recovery_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let seed_mp4 = dir.join("seed.mp4");
        let st = std::process::Command::new("ffmpeg")
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc=size=160x90:rate=10:duration=2.0",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=2.0",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-shortest",
            ])
            .arg(&seed_mp4)
            .status()
            .unwrap();
        assert!(st.success());

        // 1. Test SHA-256 verified standalone yt-dlp download into `<data_dir>/bin/yt-dlp`
        //    AND rejection of tampered binary bytes!
        let primary_asset = ytdlp_release_asset_candidates()[0].to_string();
        let invocations_log = dir.join("invocations.log");
        let managed_script = format!(
            "#!/usr/bin/env bash\n\
             set -e\n\
             if [[ \"$1\" == \"--version\" ]]; then\n\
               echo \"2026.11.15\"\n\
               exit 0\n\
             fi\n\
             echo \"$*\" >> \"{}\"\n\
             HAS_CLIENT=0\n\
             HAS_COOKIES=0\n\
             OUT_TPL=\"\"\n\
             LAST_ARG=\"\"\n\
             while [[ $# -gt 0 ]]; do\n\
               LAST_ARG=\"$1\"\n\
               if [[ \"$1\" == \"--extractor-args\" && \"$2\" == *\"player_client=web_safari,web,mweb\"* ]]; then\n\
                 HAS_CLIENT=1; shift 2;\n\
               elif [[ \"$1\" == \"--cookies-from-browser\" ]]; then\n\
                 HAS_COOKIES=1; shift 2;\n\
               elif [[ \"$1\" == \"-o\" ]]; then\n\
                 OUT_TPL=\"$2\"; shift 2;\n\
               else\n\
                 shift;\n\
               fi\n\
             done\n\
             # Simulate YouTube throwing 'The page needs to be reloaded.' until fallback client + browser cookies are used!\n\
             if [[ \"$HAS_CLIENT\" -eq 0 || \"$HAS_COOKIES\" -eq 0 ]]; then\n\
               echo \"ERROR: [youtube] bImyc4XkaOc: The page needs to be reloaded.\" >&2\n\
               exit 1\n\
             fi\n\
             DEST_MP4=\"${{OUT_TPL//%(ext)s/mp4}}\"\n\
             DEST_INFO=\"${{OUT_TPL//%(ext)s/info.json}}\"\n\
             cp \"{}\" \"$DEST_MP4\"\n\
             printf '{{\"title\": \"Lecture 02 — Quantum Statistical Mechanics\", \"url\": \"%s\"}}' \"$LAST_ARG\" > \"$DEST_INFO\"\n",
            invocations_log.display(),
            seed_mp4.display(),
        );
        let script_bytes = managed_script.into_bytes();
        let valid_sha = hex::encode(Sha256::digest(&script_bytes));
        let bad_sums = format!(
            "0000000000000000000000000000000000000000000000000000000000000000  {primary_asset}\n"
        );
        let good_sums = format!("{valid_sha}  {primary_asset}\n");

        // Server A: Tampered SHA-256 -> MUST reject installation!
        let bad_bytes = script_bytes.clone();
        let asset_route = format!("/{primary_asset}");
        let bad_app = Router::new()
            .route("/SHA2-256SUMS", get(move || { let s = bad_sums.clone(); async move { s } }))
            .route(&asset_route, get(move || { let b = bad_bytes.clone(); async move { b } }));
        let bad_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let bad_addr = bad_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(bad_listener, bad_app).await;
        });

        let cancel = AtomicBool::new(false);
        let bad_bin_dir = dir.join("bad_bin");
        let tampered_res = download_verified_standalone_ytdlp(
            &bad_bin_dir,
            &format!("http://{bad_addr}"),
            &cancel,
        )
        .await;
        assert!(
            tampered_res.is_err(),
            "Tampered SHA-256 binary must be rejected"
        );
        assert!(!managed_ytdlp_binary_path(&bad_bin_dir).exists());

        // Server B: Valid SHA-256 -> installs atomically into `<data_dir>/bin/yt-dlp` and upgrades outdated 2025.01.26!
        let good_bytes = script_bytes.clone();
        let good_app = Router::new()
            .route("/SHA2-256SUMS", get(move || { let s = good_sums.clone(); async move { s } }))
            .route(&asset_route, get(move || { let b = good_bytes.clone(); async move { b } }));
        let good_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let good_addr = good_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(good_listener, good_app).await;
        });

        let good_bin_dir = dir.join("good_bin");
        // Seed an outdated 2025.01.26 binary in `good_bin_dir` first to prove auto-upgrade replaces it!
        std::fs::create_dir_all(&good_bin_dir).unwrap();
        let old_managed = managed_ytdlp_binary_path(&good_bin_dir);
        std::fs::write(
            &old_managed,
            b"#!/usr/bin/env bash\nif [[ \"$1\" == \"--version\" ]]; then echo \"2025.01.26\"; exit 0; fi\nexit 1\n",
        )
        .unwrap();
        std::fs::set_permissions(&old_managed, std::fs::Permissions::from_mode(0o755)).unwrap();

        let bins = MediaBinaries {
            ffmpeg: "ffmpeg".into(),
            ffprobe: "ffprobe".into(),
            yt_dlp: "yt-dlp".into(),
        };
        let dl_opts = YoutubeDownloadOptions {
            managed_bin_dir: Some(good_bin_dir.clone()),
            cookies_browser: "firefox".into(),
            cookies_file: None,
            release_base_url: Some(format!("http://{good_addr}")),
        };

        let yt_res = download_youtube_media_with_options(
            &bins,
            "https://www.youtube.com/watch?v=bImyc4XkaOc&list=PLhGRN911Z5EgRYNCa-cxNAf7ZlLjVRK9a&index=2",
            &dir.join("proj_media"),
            &dl_opts,
            &cancel,
        )
        .await
        .expect("Should auto-upgrade yt-dlp and recover from 'The page needs to be reloaded.'");

        assert_eq!(
            yt_res.detected_title.as_deref(),
            Some("Lecture 02 — Quantum Statistical Mechanics")
        );
        assert!(yt_res.media_path.is_file());

        let log_content = std::fs::read_to_string(&invocations_log).unwrap();
        let lines: Vec<&str> = log_content.lines().collect();
        assert_eq!(
            lines.len(),
            2,
            "Attempt 1 should fail with reload error and Attempt 2 should succeed with web_safari,web,mweb + cookies; got: {log_content}"
        );
        // Playlist `&list=...&index=2` was stripped to clean single-video watch URL on every invocation
        assert!(lines.iter().all(|l| l.ends_with("-- https://www.youtube.com/watch?v=bImyc4XkaOc")));
        assert!(lines.iter().all(|l| !l.contains("list=PL")));

        // 2. Test `"auto"` mode with `<data_dir>/cookies.txt` fallback (tries default player_client FIRST)
        //    AND locked Chrome cookie DB (`Could not copy Chrome cookie database.`) skipping duplicate
        //    broken browser attempts instead of aborting early!
        let auto_log = dir.join("auto_invocations.log");
        let auto_script = format!(
            "#!/usr/bin/env bash\n\
             set -e\n\
             if [[ \"$1\" == \"--version\" ]]; then echo \"2026.12.06\"; exit 0; fi\n\
             echo \"$*\" >> \"{}\"\n\
             HAS_CLIENT=0\n\
             HAS_COOKIE_FILE=0\n\
             COOKIE_BROWSER=\"\"\n\
             OUT_TPL=\"\"\n\
             while [[ $# -gt 0 ]]; do\n\
               if [[ \"$1\" == \"--extractor-args\" ]]; then HAS_CLIENT=1; shift 2;\n\
               elif [[ \"$1\" == \"--cookies\" ]]; then HAS_COOKIE_FILE=1; shift 2;\n\
               elif [[ \"$1\" == \"--cookies-from-browser\" ]]; then COOKIE_BROWSER=\"$2\"; shift 2;\n\
               elif [[ \"$1\" == \"-o\" ]]; then OUT_TPL=\"$2\"; shift 2;\n\
               else shift; fi\n\
             done\n\
             if [[ \"$COOKIE_BROWSER\" == \"chrome\"* ]]; then\n\
               echo \"ERROR: Could not copy Chrome cookie database.\" >&2\n\
               exit 1\n\
             fi\n\
             if [[ \"$HAS_COOKIE_FILE\" -eq 1 && \"$HAS_CLIENT\" -eq 0 ]]; then\n\
               DEST_MP4=\"${{OUT_TPL//%(ext)s/mp4}}\"\n\
               DEST_INFO=\"${{OUT_TPL//%(ext)s/info.json}}\"\n\
               cp \"{}\" \"$DEST_MP4\"\n\
               printf '{{\"title\": \"Cookies File Default Client OK\"}}' > \"$DEST_INFO\"\n\
               exit 0\n\
             fi\n\
             if [[ -z \"$COOKIE_BROWSER\" && \"$HAS_CLIENT\" -eq 1 ]]; then\n\
               # Succeed on anonymous fallback when testing locked-Chrome recovery\n\
               if [[ -f \"{}\" ]]; then\n\
                 DEST_MP4=\"${{OUT_TPL//%(ext)s/mp4}}\"\n\
                 DEST_INFO=\"${{OUT_TPL//%(ext)s/info.json}}\"\n\
                 cp \"{}\" \"$DEST_MP4\"\n\
                 printf '{{\"title\": \"Recovered After Locked Chrome\"}}' > \"$DEST_INFO\"\n\
                 exit 0\n\
               fi\n\
             fi\n\
             echo \"ERROR: [youtube] bImyc4XkaOc: The page needs to be reloaded.\" >&2\n\
             exit 1\n",
            auto_log.display(),
            seed_mp4.display(),
            dir.join("allow_anon_after_chrome_lock").display(),
            seed_mp4.display(),
        );
        let auto_bin_path = managed_ytdlp_binary_path(&good_bin_dir);
        std::fs::write(&auto_bin_path, auto_script.as_bytes()).unwrap();
        std::fs::set_permissions(&auto_bin_path, std::fs::Permissions::from_mode(0o755)).unwrap();

        // Case 2a: Explicit `chrome` hits Windows-style `Could not copy Chrome cookie database.` on attempt 1,
        // skips attempt 2 (also `chrome`), and recovers on attempt 3 (anonymous fallback)!
        std::fs::write(dir.join("allow_anon_after_chrome_lock"), b"1").unwrap();
        let chrome_lock_opts = YoutubeDownloadOptions {
            managed_bin_dir: Some(good_bin_dir.clone()),
            cookies_browser: "chrome".into(),
            cookies_file: None,
            release_base_url: Some(format!("http://{good_addr}")),
        };
        let lock_res = download_youtube_media_with_options(
            &bins,
            "https://www.youtube.com/watch?v=bImyc4XkaOc",
            &dir.join("proj_chrome_lock"),
            &chrome_lock_opts,
            &cancel,
        )
        .await
        .expect("Should skip locked Chrome cookie DB and recover on fallback");
        assert_eq!(
            lock_res.detected_title.as_deref(),
            Some("Recovered After Locked Chrome")
        );
        let lock_lines: Vec<String> = std::fs::read_to_string(&auto_log)
            .unwrap()
            .lines()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(
            lock_lines.len(),
            2,
            "Should only try locked Chrome once before skipping to anonymous fallback; got: {lock_lines:?}"
        );

        // Case 2b: `"auto"` mode with non-empty `<data_dir>/cookies.txt` tries `--cookies` with default
        // player_client (NO forced `player_client=web_safari,web,mweb`) right after anonymous attempts fail!
        let _ = std::fs::remove_file(dir.join("allow_anon_after_chrome_lock"));
        let _ = std::fs::remove_file(&auto_log);
        let cookies_txt = dir.join("cookies.txt");
        std::fs::write(&cookies_txt, b"# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tPREF\tf1=50000000\n").unwrap();
        let auto_cookie_opts = YoutubeDownloadOptions {
            managed_bin_dir: Some(good_bin_dir.clone()),
            cookies_browser: "auto".into(),
            cookies_file: Some(cookies_txt),
            release_base_url: Some(format!("http://{good_addr}")),
        };
        let auto_res = download_youtube_media_with_options(
            &bins,
            "https://www.youtube.com/watch?v=bImyc4XkaOc&list=PLhGRN911Z5EgRYNCa-cxNAf7ZlLjVRK9a&index=2",
            &dir.join("proj_auto_cookies_txt"),
            &auto_cookie_opts,
            &cancel,
        )
        .await
        .expect("Auto mode should use cookies.txt with default player_client when anonymous attempts fail");
        assert_eq!(
            auto_res.detected_title.as_deref(),
            Some("Cookies File Default Client OK")
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
