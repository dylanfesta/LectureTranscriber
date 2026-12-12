//! Lightweight cross-platform OS file open & save dialogs (`zenity`/`kdialog`/`yad` on Linux,
//! `osascript` on macOS, PowerShell WinForms on Windows).

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DialogOutcome {
    Selected(PathBuf),
    Cancelled,
    Unavailable(String),
}

#[cfg(all(unix, not(target_os = "macos")))]
fn find_in_path(bin: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let cand = dir.join(bin);
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

pub fn pick_open_media_file(media_filter: &str) -> DialogOutcome {
    let is_audio = media_filter.eq_ignore_ascii_case("audio");
    let title = if is_audio {
        "Select Lecture Audio File"
    } else if media_filter.eq_ignore_ascii_case("video") {
        "Select Lecture Video File"
    } else {
        "Select Lecture Media File"
    };

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let pattern = if is_audio {
            "*.mp3 *.wav *.m4a *.flac *.ogg *.opus *.aac *.wma"
        } else if media_filter.eq_ignore_ascii_case("video") {
            "*.mp4 *.mkv *.webm *.mov *.avi *.m4v *.ts"
        } else {
            "*.mp4 *.mkv *.webm *.mov *.avi *.m4v *.mp3 *.wav *.m4a *.flac *.ogg *.opus *.aac"
        };

        if let Some(zenity) = find_in_path("zenity") {
            let filter_arg = format!("Media files | {pattern}");
            if let Ok(out) = Command::new(zenity)
                .args([
                    "--file-selection",
                    "--title",
                    title,
                    "--file-filter",
                    &filter_arg,
                    "--file-filter",
                    "All files | *",
                ])
                .stdin(Stdio::null())
                .output()
            {
                if out.status.success() {
                    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !s.is_empty() {
                        return DialogOutcome::Selected(PathBuf::from(s));
                    }
                } else if out.status.code() == Some(1) {
                    let stderr = String::from_utf8_lossy(&out.stderr).to_lowercase();
                    if !stderr.contains("display") {
                        return DialogOutcome::Cancelled;
                    }
                }
            }
        }

        if let Some(kdialog) = find_in_path("kdialog") {
            let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
            if let Ok(out) = Command::new(kdialog)
                .args(["--title", title, "--getopenfilename"])
                .arg(home)
                .arg(pattern)
                .stdin(Stdio::null())
                .output()
            {
                if out.status.success() {
                    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !s.is_empty() {
                        return DialogOutcome::Selected(PathBuf::from(s));
                    }
                } else if out.status.code() == Some(1) {
                    let stderr = String::from_utf8_lossy(&out.stderr).to_lowercase();
                    if !stderr.contains("display") && !stderr.contains("cannot connect to x server") {
                        return DialogOutcome::Cancelled;
                    }
                }
            }
        }

        DialogOutcome::Unavailable(
            "Native Linux file picker (zenity/kdialog) unavailable; use drag-and-drop, file upload, or direct path.".to_string(),
        )
    }

    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "POSIX path of (choose file with prompt \"{}\")",
            title.replace('"', "\\\"")
        );
        match Command::new("osascript").args(["-e", &script]).output() {
            Ok(out) if out.status.success() => {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if s.is_empty() {
                    DialogOutcome::Cancelled
                } else {
                    DialogOutcome::Selected(PathBuf::from(s))
                }
            }
            Ok(out) => {
                let err = String::from_utf8_lossy(&out.stderr).to_lowercase();
                if err.contains("(-128)") || err.contains("canceled") {
                    DialogOutcome::Cancelled
                } else {
                    DialogOutcome::Unavailable(err)
                }
            }
            Err(e) => DialogOutcome::Unavailable(e.to_string()),
        }
    }

    #[cfg(target_os = "windows")]
    {
        let filter = if is_audio {
            "Audio Files|*.mp3;*.wav;*.m4a;*.flac;*.ogg;*.opus;*.aac|All Files|*.*"
        } else {
            "Video Files|*.mp4;*.mkv;*.webm;*.mov;*.avi;*.m4v|All Files|*.*"
        };
        let ps = format!(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $d = New-Object System.Windows.Forms.OpenFileDialog; \
             $d.Title = '{}'; $d.Filter = '{}'; \
             if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{ Write-Output $d.FileName }} else {{ exit 2 }}",
            title.replace('\'', "''"),
            filter
        );
        match Command::new("powershell")
            .args(["-NoProfile", "-STA", "-Command", &ps])
            .output()
        {
            Ok(out) if out.status.success() => {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if s.is_empty() {
                    DialogOutcome::Cancelled
                } else {
                    DialogOutcome::Selected(PathBuf::from(s))
                }
            }
            Ok(out) if out.status.code() == Some(2) => DialogOutcome::Cancelled,
            Ok(out) => DialogOutcome::Unavailable(String::from_utf8_lossy(&out.stderr).to_string()),
            Err(e) => DialogOutcome::Unavailable(e.to_string()),
        }
    }
}

pub fn pick_save_file(default_path: &Path, title: &str) -> DialogOutcome {
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(zenity) = find_in_path("zenity") {
            if let Ok(out) = Command::new(zenity)
                .args(["--file-selection", "--save", "--confirm-overwrite", "--title", title, "--filename"])
                .arg(default_path)
                .stdin(Stdio::null())
                .output()
            {
                if out.status.success() {
                    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !s.is_empty() {
                        return DialogOutcome::Selected(PathBuf::from(s));
                    }
                } else if out.status.code() == Some(1) {
                    let stderr = String::from_utf8_lossy(&out.stderr).to_lowercase();
                    if !stderr.contains("display") {
                        return DialogOutcome::Cancelled;
                    }
                }
            }
        }
        if let Some(kdialog) = find_in_path("kdialog") {
            if let Ok(out) = Command::new(kdialog)
                .args(["--title", title, "--getsavefilename"])
                .arg(default_path)
                .stdin(Stdio::null())
                .output()
            {
                if out.status.success() {
                    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !s.is_empty() {
                        return DialogOutcome::Selected(PathBuf::from(s));
                    }
                } else if out.status.code() == Some(1) {
                    let stderr = String::from_utf8_lossy(&out.stderr).to_lowercase();
                    if !stderr.contains("display") && !stderr.contains("cannot connect to x server") {
                        return DialogOutcome::Cancelled;
                    }
                }
            }
        }
        DialogOutcome::Unavailable("Native save dialog unavailable".to_string())
    }

    #[cfg(target_os = "macos")]
    {
        let def_name = default_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("export.md");
        let script = format!(
            "POSIX path of (choose file name with prompt \"{}\" default name \"{}\")",
            title.replace('"', "\\\""),
            def_name.replace('"', "\\\"")
        );
        match Command::new("osascript").args(["-e", &script]).output() {
            Ok(out) if out.status.success() => {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if s.is_empty() {
                    DialogOutcome::Cancelled
                } else {
                    DialogOutcome::Selected(PathBuf::from(s))
                }
            }
            Ok(out) => {
                let err = String::from_utf8_lossy(&out.stderr).to_lowercase();
                if err.contains("(-128)") || err.contains("canceled") {
                    DialogOutcome::Cancelled
                } else {
                    DialogOutcome::Unavailable(err)
                }
            }
            Err(e) => DialogOutcome::Unavailable(e.to_string()),
        }
    }

    #[cfg(target_os = "windows")]
    {
        let def_str = default_path.to_string_lossy().replace('\'', "''");
        let ps = format!(
            "Add-Type -AssemblyName System.Windows.Forms; \
             $d = New-Object System.Windows.Forms.SaveFileDialog; \
             $d.Title = '{}'; $d.FileName = '{}'; \
             if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{ Write-Output $d.FileName }} else {{ exit 2 }}",
            title.replace('\'', "''"),
            def_str
        );
        match Command::new("powershell")
            .args(["-NoProfile", "-STA", "-Command", &ps])
            .output()
        {
            Ok(out) if out.status.success() => {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if s.is_empty() {
                    DialogOutcome::Cancelled
                } else {
                    DialogOutcome::Selected(PathBuf::from(s))
                }
            }
            Ok(out) if out.status.code() == Some(2) => DialogOutcome::Cancelled,
            _ => DialogOutcome::Unavailable("Save dialog unavailable".to_string()),
        }
    }
}
