pub mod crypto_store;
pub mod database;
pub mod exporters;
pub mod http_client;
pub mod llm_processor;
pub mod media_pipeline;
pub mod os_dialogs;
pub mod sqlite_conn;
pub mod stt_client;
pub mod transcript_aligner;

use crate::crypto_store::{CryptoError, CryptoStore};
use crate::database::{Database, NewProjectParams};
use crate::exporters::{
    format_summary_export, format_transcript_export, sanitize_filename_slug,
    suggested_frame_png_filename,
};
use crate::http_client::{build_api_http_client, expand_tilde};
use crate::llm_processor::{
    clean_transcript_sentences, summarize_lecture_sections, LlmRequestConfig,
};
use crate::media_pipeline::{
    check_system_requirements, download_youtube_media_with_options, ensure_browser_playable_media,
    export_video_frame_png, extract_speech_audio_and_chunks, normalize_youtube_cookies_browser,
    probe_media_file, validate_youtube_url, MediaBinaries, YoutubeDownloadOptions,
    DEFAULT_AUDIO_CHUNK_MAX_SECS,
};
use crate::os_dialogs::{pick_open_media_file, pick_save_file, DialogOutcome};
use crate::stt_client::{
    get_provider_preset, normalize_spoken_language, transcribe_audio_chunk, SttRequestConfig,
    LLM_MODELS, SPOKEN_LANGUAGES, STT_MODELS, STT_PROVIDERS,
};
use crate::transcript_aligner::{align_chunk_output, AlignedSentence};

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path as AxumPath, Query, Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{any, get, post},
    Router,
};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
#[cfg(all(feature = "desktop", not(test)))]
use tauri::Emitter;
use tokio::io::AsyncWriteExt;
use tower::ServiceExt;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeFile;

pub type UiEventCallback = Arc<dyn Fn(&str, Value) + Send + Sync>;

const EMBEDDED_INDEX_HTML: &str = include_str!("../../src/index.html");
const EMBEDDED_STYLES_CSS: &str = include_str!("../../src/styles.css");
const EMBEDDED_I18N_JS: &str = include_str!("../../src/i18n.js");
const EMBEDDED_APP_JS: &str = include_str!("../../src/app.js");

pub const DEFAULT_LOOPBACK_PORT: u16 = 8788;

#[derive(Clone)]
pub struct AppState {
    pub data_dir: PathBuf,
    pub db: Database,
    pub crypto: CryptoStore,
    pub media_bins: MediaBinaries,
    pub audio_chunk_max_secs: f64,
    pub active_jobs: Arc<Mutex<HashMap<i64, Arc<AtomicBool>>>>,
    pub loopback_url: Arc<RwLock<String>>,
    pub ui_event_emitter: Arc<RwLock<Option<UiEventCallback>>>,
}

pub fn resolve_data_dir(cli_data_dir: Option<PathBuf>) -> PathBuf {
    if let Some(d) = cli_data_dir.filter(|p| !p.as_os_str().is_empty()) {
        return expand_tilde(&d.to_string_lossy());
    }
    if let Ok(env_d) = std::env::var("LECTURE_TRANSCRIBER_DATA_DIR") {
        let trimmed = env_d.trim();
        if !trimmed.is_empty() {
            return expand_tilde(trimmed);
        }
    }
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LectureTranscriber")
}

impl AppState {
    pub fn new(cli_data_dir: Option<PathBuf>) -> Result<Self, String> {
        let data_dir = resolve_data_dir(cli_data_dir);
        std::fs::create_dir_all(&data_dir).map_err(|e| {
            format!(
                "Failed to create LectureTranscriber data directory '{}': {}",
                data_dir.display(),
                e
            )
        })?;
        std::fs::create_dir_all(data_dir.join("media")).map_err(|e| e.to_string())?;
        std::fs::create_dir_all(data_dir.join("exports")).map_err(|e| e.to_string())?;

        let db = Database::new(&data_dir.join("lectures.db"))?;
        let crypto = CryptoStore::new(data_dir.join("secrets.enc"));

        Ok(Self {
            data_dir,
            db,
            crypto,
            media_bins: MediaBinaries::default(),
            audio_chunk_max_secs: DEFAULT_AUDIO_CHUNK_MAX_SECS,
            active_jobs: Arc::new(Mutex::new(HashMap::new())),
            loopback_url: Arc::new(RwLock::new(format!(
                "http://127.0.0.1:{DEFAULT_LOOPBACK_PORT}"
            ))),
            ui_event_emitter: Arc::new(RwLock::new(None)),
        })
    }

    pub fn media_dir_for_project(&self, project_uid: &str) -> PathBuf {
        self.data_dir.join("media").join(project_uid)
    }

    pub fn exports_dir(&self) -> PathBuf {
        let d = self.data_dir.join("exports");
        let _ = std::fs::create_dir_all(&d);
        d
    }

    pub fn set_loopback_url(&self, url: String) {
        if let Ok(mut g) = self.loopback_url.write() {
            *g = url;
        }
    }

    pub fn get_loopback_url(&self) -> String {
        self.loopback_url
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| format!("http://127.0.0.1:{DEFAULT_LOOPBACK_PORT}"))
    }

    pub fn set_ui_event_emitter<F>(&self, callback: F)
    where
        F: Fn(&str, Value) + Send + Sync + 'static,
    {
        if let Ok(mut g) = self.ui_event_emitter.write() {
            *g = Some(Arc::new(callback));
        }
    }

    pub fn emit_ui_event(&self, event_name: &str, payload: Value) {
        if let Ok(g) = self.ui_event_emitter.read() {
            if let Some(cb) = g.as_ref() {
                cb(event_name, payload);
            }
        }
    }

    pub fn register_job_cancel_flag(&self, project_id: i64) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.active_jobs.lock() {
            if let Some(old) = map.insert(project_id, flag.clone()) {
                old.store(true, Ordering::Release);
            }
        }
        flag
    }

    pub fn cancel_project_job(&self, project_id: i64) -> bool {
        if let Ok(mut map) = self.active_jobs.lock() {
            if let Some(flag) = map.remove(&project_id) {
                flag.store(true, Ordering::Release);
                return true;
            }
        }
        false
    }

    pub fn clear_job_cancel_flag(&self, project_id: i64, expected: &Arc<AtomicBool>) -> bool {
        if let Ok(mut map) = self.active_jobs.lock() {
            if let Some(curr) = map.get(&project_id) {
                if Arc::ptr_eq(curr, expected) {
                    map.remove(&project_id);
                    return true;
                }
            }
        }
        false
    }

    pub fn auth_status_json(&self) -> Result<Value, String> {
        let settings = self.db.get_all_settings()?;
        let active_provider_id = settings
            .get("stt_provider")
            .cloned()
            .unwrap_or_else(|| "openrouter".to_string());
        let preset = get_provider_preset(&active_provider_id);
        let is_unlocked = self.crypto.is_unlocked_for_provider(&active_provider_id);
        let masked = self.crypto.get_masked_key_for_provider(&active_provider_id);
        let unlocked_keys: Vec<Value> = self
            .crypto
            .list_unlocked_key_entries()
            .into_iter()
            .map(|(pid, mask, storage)| {
                let p = get_provider_preset(&pid);
                json!({
                    "provider_id": pid,
                    "provider_name": p.name,
                    "masked_key": mask,
                    "storage": storage,
                })
            })
            .collect();

        Ok(json!({
            "has_saved_key": self.crypto.has_saved_key(),
            "is_unlocked": is_unlocked,
            "any_unlocked": self.crypto.is_any_unlocked(),
            "disk_unlocked": self.crypto.is_disk_unlocked(),
            "masked_key": masked,
            "active_provider_id": active_provider_id,
            "active_provider_name": preset.name,
            "portal_url": preset.portal_url,
            "unlocked_providers": self.crypto.list_unlocked_providers(),
            "session_providers": self.crypto.list_session_providers(),
            "unlocked_keys": unlocked_keys,
            "stored_providers": self.crypto.stored_providers_on_disk(),
        }))
    }
}

fn emit_progress_helper(
    state: &AppState,
    project_id: i64,
    status: &str,
    stage: &str,
    pct: f64,
    msg: &str,
    err: &str,
) {
    let _ = state
        .db
        .update_project_progress(project_id, status, stage, pct, msg, err);
    state.emit_ui_event(
        "project-progress",
        json!({
            "project_id": project_id,
            "status": status,
            "stage": stage,
            "progress_pct": pct,
            "status_message": msg,
            "error_message": err,
        }),
    );
}

pub fn spawn_project_pipeline(state: AppState, project_id: i64) {
    let cancel_flag = state.register_job_cancel_flag(project_id);
    let known_uid = state
        .db
        .get_project(project_id)
        .ok()
        .flatten()
        .map(|p| p.project_uid);
    tokio::spawn(async move {
        let res = execute_project_pipeline(&state, project_id, &cancel_flag).await;
        let is_current_job = state.clear_job_cancel_flag(project_id, &cancel_flag);
        let still_exists = state.db.get_project(project_id).ok().flatten().is_some();

        if !still_exists {
            if let Some(uid) = known_uid.as_deref().filter(|u| !u.is_empty()) {
                let media_dir = state.media_dir_for_project(uid);
                if media_dir.exists() {
                    let _ = std::fs::remove_dir_all(&media_dir);
                }
            }
            return;
        }
        if !is_current_job {
            // Superseded by explicit cancel, delete, or immediate retry job
            return;
        }

        match res {
            Ok(warning_note) => {
                let final_msg = warning_note.unwrap_or_else(|| "Ready".to_string());
                emit_progress_helper(
                    &state,
                    project_id,
                    "ready",
                    "completed",
                    100.0,
                    &final_msg,
                    "",
                );
            }
            Err(err_msg) => {
                if err_msg == "CANCELLED" || cancel_flag.load(Ordering::Acquire) {
                    emit_progress_helper(
                        &state,
                        project_id,
                        "cancelled",
                        "cancelled",
                        0.0,
                        "Cancelled by user",
                        "Transcription cancelled.",
                    );
                } else {
                    emit_progress_helper(
                        &state,
                        project_id,
                        "error",
                        "failed",
                        0.0,
                        "Failed",
                        &err_msg,
                    );
                }
            }
        }
        state.emit_ui_event("project-updated", json!({ "project_id": project_id }));
    });
}

pub fn resolve_provider_base_urls(
    settings: &HashMap<String, String>,
    provider_id: &str,
) -> (String, String) {
    let preset = get_provider_preset(provider_id);
    let stt_url = settings
        .get(&format!("stt_base_url_{}", preset.id))
        .or_else(|| settings.get("stt_base_url_global_override"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| preset.default_stt_base_url.to_string());

    let llm_url = settings
        .get(&format!("llm_base_url_{}", preset.id))
        .or_else(|| settings.get("llm_base_url_global_override"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| preset.default_llm_base_url.to_string());

    (stt_url, llm_url)
}

pub async fn execute_project_pipeline(
    state: &AppState,
    project_id: i64,
    cancel_flag: &AtomicBool,
) -> Result<Option<String>, String> {
    let project = state
        .db
        .get_project(project_id)?
        .ok_or_else(|| format!("Project {project_id} not found"))?;
    let settings = state.db.get_all_settings()?;

    let api_key = state
        .crypto
        .get_api_key_for_provider(&project.stt_provider)
        .ok_or_else(|| {
            format!(
                "API key for '{}' is locked or not configured. Please unlock or enter your API key first.",
                project.stt_provider
            )
        })?;

    let (stt_base_url, llm_base_url) =
        resolve_provider_base_urls(&settings, &project.stt_provider);

    let project_dir = state.media_dir_for_project(&project.project_uid);
    std::fs::create_dir_all(&project_dir)
        .map_err(|e| format!("Failed to create project directory: {e}"))?;

    // Stage 1: Acquire Source Media (YouTube download or local file verification)
    let runtime_bins = state.media_bins.resolved_for_runtime();
    let mut detected_title: Option<String> = None;
    let raw_media_path: PathBuf = if project.source_type == "youtube" {
        emit_progress_helper(
            state,
            project_id,
            "processing",
            "downloading",
            8.0,
            "Downloading YouTube lecture video & audio via yt-dlp...",
            "",
        );
        let yt_opts = YoutubeDownloadOptions {
            managed_bin_dir: Some(state.data_dir.join("bin")),
            cookies_browser: settings
                .get("youtube_cookies_browser")
                .map(|s| normalize_youtube_cookies_browser(s).to_string())
                .unwrap_or_else(|| "auto".to_string()),
            cookies_file: Some(state.data_dir.join("cookies.txt")),
            release_base_url: None,
        };
        let yt_res = download_youtube_media_with_options(
            &runtime_bins,
            &project.source_input,
            &project_dir,
            &yt_opts,
            cancel_flag,
        )
        .await?;
        if project.title.trim().is_empty()
            || project.title.starts_with("YouTube Lecture")
            || project.title.starts_with("Lezione YouTube")
            || project.title == project.source_input
        {
            detected_title = yt_res.detected_title;
        }
        yt_res.media_path
    } else {
        let p = expand_tilde(&project.source_input);
        if !p.is_file() {
            return Err(format!(
                "Local media file '{}' does not exist.",
                p.display()
            ));
        }
        p
    };

    if cancel_flag.load(Ordering::Acquire) {
        return Err("CANCELLED".to_string());
    }

    // Stage 2: Probe streams, prepare browser-playable stream & extract 16 kHz mono audio trace
    emit_progress_helper(
        state,
        project_id,
        "processing",
        "extracting_audio",
        26.0,
        "Inspecting media streams & extracting 16 kHz speech audio trace...",
        "",
    );
    let probe = probe_media_file(&runtime_bins, &raw_media_path, cancel_flag).await?;
    let media_kind = if probe.has_video { "video" } else { "audio" };

    let playable_path = ensure_browser_playable_media(
        &runtime_bins,
        &raw_media_path,
        &probe,
        &project_dir,
        cancel_flag,
    )
    .await?;

    let (extracted_audio_path, chunks) = extract_speech_audio_and_chunks(
        &runtime_bins,
        &raw_media_path,
        probe.duration_sec,
        &project_dir,
        state.audio_chunk_max_secs,
        cancel_flag,
    )
    .await?;

    state.db.update_project_media_info(
        project_id,
        detected_title.as_deref(),
        media_kind,
        &playable_path.to_string_lossy(),
        &extracted_audio_path.to_string_lossy(),
        probe.duration_sec,
    )?;

    // Stage 3: Transcribe each audio chunk via OpenRouter / selected STT gateway
    let http_client = build_api_http_client(600)?;
    let stt_cfg = SttRequestConfig {
        provider_id: project.stt_provider.clone(),
        base_url: stt_base_url,
        api_key: api_key.clone(),
        model_id: project.stt_model.clone(),
        spoken_language: normalize_spoken_language(&project.spoken_language),
    };

    let total_chunks = chunks.len().max(1);
    let mut all_sentences: Vec<AlignedSentence> = Vec::new();

    for (idx, chunk) in chunks.iter().enumerate() {
        if cancel_flag.load(Ordering::Acquire) {
            return Err("CANCELLED".to_string());
        }
        let pct = 38.0 + 40.0 * (idx as f64 / total_chunks as f64);
        let chunk_msg = if total_chunks > 1 {
            format!(
                "Transcribing audio chunk {}/{} with {} ({})...",
                idx + 1,
                total_chunks,
                project.stt_model,
                stt_cfg.spoken_language
            )
        } else {
            format!(
                "Transcribing lecture audio with {} ({})...",
                project.stt_model, stt_cfg.spoken_language
            )
        };
        emit_progress_helper(
            state,
            project_id,
            "processing",
            "transcribing",
            pct,
            &chunk_msg,
            "",
        );

        let stt_fut = transcribe_audio_chunk(&http_client, &stt_cfg, &chunk.path);
        tokio::pin!(stt_fut);
        let raw_chunk_out = loop {
            tokio::select! {
                res = &mut stt_fut => break res?,
                _ = tokio::time::sleep(std::time::Duration::from_millis(200)) => {
                    if cancel_flag.load(Ordering::Acquire) {
                        return Err("CANCELLED".to_string());
                    }
                }
            }
        };

        let mut chunk_sentences = align_chunk_output(
            &raw_chunk_out,
            chunk.start_offset_sec,
            chunk.duration_sec,
        );
        all_sentences.append(&mut chunk_sentences);
    }

    // Persist raw & initial aligned sentences immediately so transcription is never lost
    let sentence_tuples: Vec<(f64, f64, String, String)> = all_sentences
        .iter()
        .map(|s| (s.start_sec, s.end_sec, s.text.clone(), s.text.clone()))
        .collect();
    state.db.replace_sentences(project_id, &sentence_tuples)?;

    if all_sentences.is_empty() {
        return Ok(Some(
            "No speech detected in the audio track.".to_string(),
        ));
    }

    // Stages 4 & 5: Optional LLM Transcript Cleaning & Lecture Section Summarization
    let mut non_fatal_warnings: Vec<String> = Vec::new();
    if project.clean_transcript || project.summarize_sections {
        let llm_key = if llm_base_url.contains("openrouter.ai") {
            state
                .crypto
                .get_api_key_for_provider("openrouter")
                .unwrap_or_else(|| api_key.clone())
        } else {
            api_key.clone()
        };
        let llm_cfg = LlmRequestConfig {
            base_url: llm_base_url,
            api_key: llm_key,
            model_id: project.llm_model.clone(),
            spoken_language: stt_cfg.spoken_language.clone(),
        };

        if project.clean_transcript {
            if cancel_flag.load(Ordering::Acquire) {
                return Err("CANCELLED".to_string());
            }
            emit_progress_helper(
                state,
                project_id,
                "processing",
                "cleaning",
                80.0,
                &format!("Cleaning transcript punctuation & terms via {}...", project.llm_model),
                "",
            );
            let stored_sentences = state.db.list_sentences(project_id)?;
            match clean_transcript_sentences(&http_client, &llm_cfg, &stored_sentences, cancel_flag).await {
                Ok(cleaned_map) => {
                    if cancel_flag.load(Ordering::Acquire) {
                        return Err("CANCELLED".to_string());
                    }
                    let _ = state
                        .db
                        .apply_cleaned_sentences_preserving_edits(project_id, &cleaned_map);
                }
                Err(clean_err) => {
                    if clean_err == "CANCELLED" || cancel_flag.load(Ordering::Acquire) {
                        return Err("CANCELLED".to_string());
                    }
                    non_fatal_warnings.push(format!("Cleanup skipped ({clean_err})"));
                }
            }
        }

        if project.summarize_sections {
            if cancel_flag.load(Ordering::Acquire) {
                return Err("CANCELLED".to_string());
            }
            emit_progress_helper(
                state,
                project_id,
                "processing",
                "summarizing",
                90.0,
                &format!(
                    "Summarizing lecture into {:.1}+ min slide sections via {}...",
                    project.min_section_seconds as f64 / 60.0,
                    project.llm_model
                ),
                "",
            );
            let fresh_project = state.db.get_project(project_id)?.unwrap_or(project);
            let current_sentences = state.db.list_sentences(project_id)?;
            match summarize_lecture_sections(
                &http_client,
                &llm_cfg,
                &fresh_project.title,
                &current_sentences,
                probe.duration_sec,
                fresh_project.min_section_seconds,
                cancel_flag,
            )
            .await
            {
                Ok(sections) => {
                    if cancel_flag.load(Ordering::Acquire) {
                        return Err("CANCELLED".to_string());
                    }
                    let tuples: Vec<(f64, f64, String, String)> = sections
                        .into_iter()
                        .map(|s| (s.start_sec, s.end_sec, s.title, s.markdown_text))
                        .collect();
                    state.db.replace_sections(project_id, &tuples)?;
                }
                Err(sum_err) => {
                    if sum_err == "CANCELLED" || cancel_flag.load(Ordering::Acquire) {
                        return Err("CANCELLED".to_string());
                    }
                    non_fatal_warnings.push(format!("Summary skipped ({sum_err})"));
                }
            }
        }
    }

    if non_fatal_warnings.is_empty() {
        Ok(None)
    } else {
        Ok(Some(non_fatal_warnings.join(" · ")))
    }
}

/// Runs on-demand transcript cleaning and/or section summarization on an already-transcribed project.
pub async fn run_on_demand_clean_and_summarize(
    state: &AppState,
    project_id: i64,
    do_clean: bool,
    do_summarize: bool,
    min_section_seconds: Option<i64>,
    llm_model_override: Option<&str>,
) -> Result<Value, String> {
    let mut project = state
        .db
        .get_project(project_id)?
        .ok_or_else(|| format!("Project {project_id} not found"))?;
    let job_running = state
        .active_jobs
        .lock()
        .map(|m| m.contains_key(&project_id))
        .unwrap_or(false);
    if project.status == "processing" || job_running {
        return Err(
            "Project is currently processing; wait for transcription to finish before running on-demand summarization."
                .to_string(),
        );
    }
    if min_section_seconds.is_some() || llm_model_override.is_some() {
        project = state.db.update_project_retry_options(
            project_id,
            None,
            None,
            None,
            llm_model_override,
            if do_clean { Some(true) } else { None },
            if do_summarize { Some(true) } else { None },
            min_section_seconds,
        )?;
    }
    if let Some(m_ov) = llm_model_override.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let mut pref = HashMap::new();
        pref.insert("llm_model".to_string(), m_ov.to_string());
        let _ = state.db.set_settings_bulk(&pref);
    }

    let sentences = state.db.list_sentences(project_id)?;
    if sentences.is_empty() {
        return Err("This project has no transcript sentences to clean or summarize.".to_string());
    }

    let settings = state.db.get_all_settings()?;
    let (_stt_base_url, llm_base_url) =
        resolve_provider_base_urls(&settings, &project.stt_provider);

    let api_key = if llm_base_url.contains("openrouter.ai") {
        state
            .crypto
            .get_api_key_for_provider("openrouter")
            .or_else(|| state.crypto.get_api_key_for_provider(&project.stt_provider))
    } else {
        state.crypto.get_api_key_for_provider(&project.stt_provider)
    }
    .ok_or_else(|| "API key is locked or missing. Please unlock your API key first.".to_string())?;

    let http_client = build_api_http_client(600)?;
    let llm_cfg = LlmRequestConfig {
        base_url: llm_base_url,
        api_key,
        model_id: project.llm_model.clone(),
        spoken_language: normalize_spoken_language(&project.spoken_language),
    };
    let cancel_flag = state.register_job_cancel_flag(project_id);

    let run_res = async {
        if do_clean {
            let cleaned =
                clean_transcript_sentences(&http_client, &llm_cfg, &sentences, &cancel_flag)
                    .await?;
            state
                .db
                .apply_cleaned_sentences_preserving_edits(project_id, &cleaned)?;
        }

        if do_summarize {
            let refreshed_sentences = state.db.list_sentences(project_id)?;
            let sections = summarize_lecture_sections(
                &http_client,
                &llm_cfg,
                &project.title,
                &refreshed_sentences,
                project.duration_sec,
                project.min_section_seconds,
                &cancel_flag,
            )
            .await?;
            let tuples: Vec<(f64, f64, String, String)> = sections
                .into_iter()
                .map(|s| (s.start_sec, s.end_sec, s.title, s.markdown_text))
                .collect();
            state.db.replace_sections(project_id, &tuples)?;
        }
        Ok::<(), String>(())
    }
    .await;

    state.clear_job_cancel_flag(project_id, &cancel_flag);
    run_res?;

    state.emit_ui_event("project-updated", json!({ "project_id": project_id }));
    state.db.get_full_project_bundle(project_id)
}

fn json_val_as_i64(v: &Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| {
            v.as_f64()
                .filter(|f| f.is_finite())
                .map(|f| f.round() as i64)
        })
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
}

fn parse_optional_integer_sec(body_obj: &Value, field: &str) -> Result<Option<i64>, (u16, String)> {
    let Some(val) = body_obj.get(field) else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    if let Some(i) = val.as_i64() {
        if i < 0 {
            return Err((400, format!("`{field}` cannot be negative.")));
        }
        return Ok(Some(i));
    }
    if let Some(f) = val.as_f64() {
        if !f.is_finite() || f < 0.0 || (f - f.round()).abs() > 1e-9 {
            return Err((
                400,
                format!("`{field}` must be a non-negative integer number of seconds."),
            ));
        }
        return Ok(Some(f.round() as i64));
    }
    if let Some(s) = val.as_str() {
        let parsed = s.trim().parse::<i64>().map_err(|_| {
            (
                400,
                format!("`{field}` must be a non-negative integer number of seconds."),
            )
        })?;
        if parsed < 0 {
            return Err((400, format!("`{field}` cannot be negative.")));
        }
        return Ok(Some(parsed));
    }
    Err((
        400,
        format!("`{field}` must be a non-negative integer number of seconds."),
    ))
}

fn parse_query_params(query: Option<&str>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if let Some(q) = query {
        for pair in url::form_urlencoded::parse(q.as_bytes()) {
            map.insert(pair.0.into_owned(), pair.1.into_owned());
        }
    }
    map
}

pub async fn dispatch_api_request(
    state: &AppState,
    method: &str,
    raw_path_and_query: &str,
    body: Option<Value>,
) -> Result<Value, (u16, String)> {
    let method_upper = method.trim().to_uppercase();
    let (path, query_opt) = match raw_path_and_query.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (raw_path_and_query, None),
    };
    let qparams = parse_query_params(query_opt);
    let body_obj = body.unwrap_or_else(|| json!({}));

    // 1. Server Info & Catalog (Models, Providers, Spoken Languages, Data Folder)
    if path == "/api/bootstrap" && method_upper == "GET" {
        let settings = state.db.get_all_settings().map_err(|e| (500, e))?;
        let auth = state.auth_status_json().map_err(|e| (500, e))?;
        let open_projects = state.db.list_projects(true).map_err(|e| (500, e))?;
        let all_projects = state.db.list_projects(false).map_err(|e| (500, e))?;
        let requirements = check_system_requirements(&state.media_bins);
        let llm_models: Vec<Value> = LLM_MODELS
            .iter()
            .map(|(id, label)| json!({ "id": id, "label": label }))
            .collect();

        return Ok(json!({
            "app_version": env!("CARGO_PKG_VERSION"),
            "loopback_url": state.get_loopback_url(),
            "data_dir": state.data_dir.to_string_lossy(),
            "exports_dir": state.exports_dir().to_string_lossy(),
            "settings": settings,
            "auth": auth,
            "requirements": requirements,
            "providers": STT_PROVIDERS,
            "stt_models": STT_MODELS,
            "llm_models": llm_models,
            "spoken_languages": SPOKEN_LANGUAGES,
            "open_projects": open_projects,
            "all_projects": all_projects,
        }));
    }

    if path == "/api/requirements" && method_upper == "GET" {
        let requirements = check_system_requirements(&state.media_bins);
        return Ok(json!({ "requirements": requirements }));
    }

    // 2. Settings Endpoints
    if path == "/api/settings" && method_upper == "GET" {
        let settings = state.db.get_all_settings().map_err(|e| (500, e))?;
        return Ok(json!({ "settings": settings }));
    }

    if path == "/api/settings" && (method_upper == "PUT" || method_upper == "POST") {
        let mut updates = HashMap::new();
        if let Some(obj) = body_obj.as_object() {
            for (k, v) in obj {
                if let Some(s) = v.as_str() {
                    updates.insert(k.clone(), s.to_string());
                } else if let Some(b) = v.as_bool() {
                    updates.insert(k.clone(), if b { "true" } else { "false" }.to_string());
                } else if let Some(n) = v.as_i64() {
                    updates.insert(k.clone(), n.to_string());
                }
            }
        }
        if let Some(explicit_prov) = updates.get("stt_provider").cloned() {
            let preset = get_provider_preset(&explicit_prov);
            if let Some(stt_u) = updates.get("stt_base_url").cloned() {
                updates.insert(format!("stt_base_url_{}", preset.id), stt_u);
                updates.insert("stt_base_url_global_override".to_string(), String::new());
            }
            if let Some(llm_u) = updates.get("llm_base_url").cloned() {
                updates.insert(format!("llm_base_url_{}", preset.id), llm_u);
                updates.insert("llm_base_url_global_override".to_string(), String::new());
            }
        } else {
            if let Some(stt_u) = updates.get("stt_base_url").cloned() {
                updates.insert("stt_base_url_global_override".to_string(), stt_u);
            }
            if let Some(llm_u) = updates.get("llm_base_url").cloned() {
                updates.insert("llm_base_url_global_override".to_string(), llm_u);
            }
        }
        if let Some(raw_cb) = updates.get("youtube_cookies_browser").cloned() {
            updates.insert(
                "youtube_cookies_browser".to_string(),
                normalize_youtube_cookies_browser(&raw_cb).to_string(),
            );
        }
        state.db.set_settings_bulk(&updates).map_err(|e| (400, e))?;
        return Ok(json!({
            "settings": state.db.get_all_settings().map_err(|e| (500, e))?,
            "auth": state.auth_status_json().map_err(|e| (500, e))?,
        }));
    }

    // 3. Auth / Encrypted & Session API Key Endpoints
    if path == "/api/auth/status" && method_upper == "GET" {
        return state.auth_status_json().map_err(|e| (500, e));
    }

    if path == "/api/auth/save" && method_upper == "POST" {
        let api_key = body_obj
            .get("api_key")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let password = body_obj
            .get("password")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let provider_id = body_obj
            .get("provider_id")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let session_only = body_obj
            .get("session_only")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let overwrite = body_obj
            .get("overwrite")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        if session_only {
            state
                .crypto
                .set_session_key_for_provider(provider_id.as_deref(), &api_key)
                .map_err(|e| (400, e.to_string()))?;
        } else {
            let crypto = state.crypto.clone();
            tokio::task::spawn_blocking(move || {
                crypto.save_api_key_with_options(
                    provider_id.as_deref(),
                    &api_key,
                    &password,
                    overwrite,
                    CryptoStore::KDF_ITERATIONS,
                )
            })
            .await
            .map_err(|e| (500, e.to_string()))?
            .map_err(|e| match e {
                CryptoError::DecryptionError(msg) => (401, msg),
                other => (400, other.to_string()),
            })?;
        }
        return state.auth_status_json().map_err(|e| (500, e));
    }

    if path == "/api/auth/change-password" && method_upper == "POST" {
        let current_password = body_obj
            .get("current_password")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let new_password = body_obj
            .get("new_password")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let crypto = state.crypto.clone();
        tokio::task::spawn_blocking(move || {
            crypto.change_password(current_password.as_deref(), &new_password)
        })
        .await
        .map_err(|e| (500, e.to_string()))?
        .map_err(|e| match e {
            CryptoError::DecryptionError(msg) => (401, msg),
            other => (400, other.to_string()),
        })?;
        return state.auth_status_json().map_err(|e| (500, e));
    }

    if path == "/api/auth/unlock" && method_upper == "POST" {
        let password = body_obj
            .get("password")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let crypto = state.crypto.clone();
        tokio::task::spawn_blocking(move || crypto.unlock_api_key(&password))
            .await
            .map_err(|e| (500, e.to_string()))?
            .map_err(|e| (401, e.to_string()))?;
        return state.auth_status_json().map_err(|e| (500, e));
    }

    if path == "/api/auth/lock" && method_upper == "POST" {
        state.crypto.lock();
        return state.auth_status_json().map_err(|e| (500, e));
    }

    if path == "/api/auth/delete" && method_upper == "POST" {
        let target_provider = body_obj
            .get("provider_id")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let crypto = state.crypto.clone();
        tokio::task::spawn_blocking(move || -> Result<(), CryptoError> {
            if let Some(pid) = target_provider {
                crypto.remove_provider_key(&pid)
            } else {
                crypto.delete_saved_key();
                Ok(())
            }
        })
        .await
        .map_err(|e| (500, e.to_string()))?
        .map_err(|e| match e {
            CryptoError::DecryptionError(msg) => (401, msg),
            other => (400, other.to_string()),
        })?;
        return state.auth_status_json().map_err(|e| (500, e));
    }

    // 4. Native OS File Picker & Folder Openers
    if path == "/api/dialogs/pick-media" && method_upper == "POST" {
        let filter = body_obj
            .get("media_type")
            .and_then(|v| v.as_str())
            .unwrap_or("any")
            .to_string();
        let outcome = tokio::task::spawn_blocking(move || pick_open_media_file(&filter))
            .await
            .map_err(|e| (500, e.to_string()))?;
        return match outcome {
            DialogOutcome::Selected(p) => Ok(json!({
                "selected": true,
                "cancelled": false,
                "path": p.to_string_lossy(),
                "filename": p.file_name().and_then(|n| n.to_str()).unwrap_or(""),
            })),
            DialogOutcome::Cancelled => Ok(json!({
                "selected": false,
                "cancelled": true,
            })),
            DialogOutcome::Unavailable(reason) => Ok(json!({
                "selected": false,
                "cancelled": false,
                "unavailable": true,
                "reason": reason,
            })),
        };
    }

    if path == "/api/open-url" && method_upper == "POST" {
        let url = body_obj
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return Err((400, "Only http:// and https:// URLs can be opened.".to_string()));
        }
        open::that(url).map_err(|e| (500, format!("Failed to open URL: {e}")))?;
        return Ok(json!({ "opened": true }));
    }

    if path == "/api/open-folder" && method_upper == "POST" {
        let raw_target = body_obj
            .get("path")
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !s.is_empty());
        let folder = match raw_target {
            Some(p) => {
                let expanded = expand_tilde(p);
                if expanded.is_file() {
                    expanded
                        .parent()
                        .map(|pp| pp.to_path_buf())
                        .unwrap_or_else(|| state.exports_dir())
                } else {
                    expanded
                }
            }
            None => state.exports_dir(),
        };
        open::that(&folder).map_err(|e| (500, format!("Failed to open folder: {e}")))?;
        return Ok(json!({ "opened": true, "path": folder.to_string_lossy() }));
    }

    // 5. Projects / Multi-Tabs CRUD & Pipeline Launch
    if path == "/api/projects" && method_upper == "GET" {
        let only_open = qparams
            .get("open_only")
            .map(|v| v == "1" || v == "true")
            .unwrap_or(false);
        let list = state.db.list_projects(only_open).map_err(|e| (500, e))?;
        return Ok(json!({ "projects": list }));
    }

    if path == "/api/projects" && method_upper == "POST" {
        let settings = state.db.get_all_settings().map_err(|e| (500, e))?;
        let source_type = body_obj
            .get("source_type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        if !matches!(source_type.as_str(), "youtube" | "video" | "audio") {
            return Err((
                400,
                "source_type must be one of: 'youtube', 'video', or 'audio'.".to_string(),
            ));
        }

        let source_input = body_obj
            .get("source_input")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        if source_input.is_empty() {
            return Err((400, "Please provide a YouTube URL or media file.".to_string()));
        }

        let normalized_input = if source_type == "youtube" {
            validate_youtube_url(&source_input).map_err(|e| (400, e))?
        } else {
            let expanded = expand_tilde(&source_input);
            if !expanded.is_file() {
                return Err((
                    400,
                    format!("Media file '{}' does not exist.", expanded.display()),
                ));
            }
            expanded.to_string_lossy().to_string()
        };

        let stt_provider = body_obj
            .get("stt_provider")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| settings.get("stt_provider").cloned())
            .unwrap_or_else(|| "openrouter".to_string());

        if !state.crypto.is_unlocked_for_provider(&stt_provider) {
            return Err((
                401,
                format!(
                    "API key for '{}' is not unlocked. Please click 'API Key' in the header to set or unlock your key.",
                    stt_provider
                ),
            ));
        }

        let stt_model = body_obj
            .get("stt_model")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| settings.get("stt_model").cloned())
            .unwrap_or_else(|| "openai/whisper-large-v3-turbo".to_string());

        let llm_model = body_obj
            .get("llm_model")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| settings.get("llm_model").cloned())
            .unwrap_or_else(|| "google/gemini-2.5-flash".to_string());

        let spoken_language = normalize_spoken_language(
            body_obj
                .get("spoken_language")
                .and_then(|v| v.as_str())
                .or_else(|| settings.get("default_spoken_language").map(|s| s.as_str()))
                .unwrap_or("it"),
        );

        let clean_transcript = body_obj
            .get("clean_transcript")
            .and_then(|v| v.as_bool())
            .unwrap_or_else(|| {
                settings
                    .get("default_clean_transcript")
                    .map(|v| v != "false")
                    .unwrap_or(true)
            });

        let summarize_sections = body_obj
            .get("summarize_sections")
            .and_then(|v| v.as_bool())
            .unwrap_or_else(|| {
                settings
                    .get("default_summarize_sections")
                    .map(|v| v != "false")
                    .unwrap_or(true)
            });

        let min_section_seconds = body_obj
            .get("min_section_seconds")
            .and_then(json_val_as_i64)
            .or_else(|| {
                settings
                    .get("default_min_section_seconds")
                    .and_then(|s| s.parse::<i64>().ok())
            })
            .unwrap_or(120)
            .clamp(60, 900);

        let raw_title = body_obj
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let derived_title = if !raw_title.is_empty() {
            raw_title.to_string()
        } else if source_type == "youtube" {
            "YouTube Lecture".to_string()
        } else {
            Path::new(&normalized_input)
                .file_stem()
                .and_then(|s| s.to_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Lecture")
                .to_string()
        };

        let initial_media_kind = if source_type == "audio" {
            "audio".to_string()
        } else {
            "video".to_string()
        };

        // Remember user's chosen defaults for future tabs
        let mut pref_updates = HashMap::new();
        pref_updates.insert("default_spoken_language".into(), spoken_language.clone());
        pref_updates.insert("stt_provider".into(), stt_provider.clone());
        pref_updates.insert("stt_model".into(), stt_model.clone());
        pref_updates.insert("llm_model".into(), llm_model.clone());
        pref_updates.insert(
            "default_clean_transcript".into(),
            if clean_transcript { "true" } else { "false" }.into(),
        );
        pref_updates.insert(
            "default_summarize_sections".into(),
            if summarize_sections { "true" } else { "false" }.into(),
        );
        pref_updates.insert(
            "default_min_section_seconds".into(),
            min_section_seconds.to_string(),
        );
        if let Some(raw_cb) = body_obj.get("youtube_cookies_browser").and_then(|v| v.as_str()) {
            pref_updates.insert(
                "youtube_cookies_browser".into(),
                normalize_youtube_cookies_browser(raw_cb).to_string(),
            );
        }
        let _ = state.db.set_settings_bulk(&pref_updates);

        let created = state
            .db
            .create_project(NewProjectParams {
                title: derived_title,
                source_type,
                source_input: normalized_input,
                media_kind: initial_media_kind,
                spoken_language,
                stt_provider,
                stt_model,
                llm_model,
                clean_transcript,
                summarize_sections,
                min_section_seconds,
            })
            .map_err(|e| (500, e))?;

        let launch_async = body_obj
            .get("sync_for_test")
            .and_then(|v| v.as_bool())
            .map(|b| !b)
            .unwrap_or(true);

        if launch_async {
            spawn_project_pipeline(state.clone(), created.id);
            return Ok(json!({ "project": created }));
        } else {
            let flag = state.register_job_cancel_flag(created.id);
            let res = execute_project_pipeline(state, created.id, &flag).await;
            state.clear_job_cancel_flag(created.id, &flag);
            match res {
                Ok(note) => {
                    emit_progress_helper(
                        state,
                        created.id,
                        "ready",
                        "completed",
                        100.0,
                        note.as_deref().unwrap_or("Ready"),
                        "",
                    );
                }
                Err(e) => {
                    emit_progress_helper(state, created.id, "error", "failed", 0.0, "Failed", &e);
                    return Err((400, e));
                }
            }
            return state
                .db
                .get_full_project_bundle(created.id)
                .map_err(|e| (500, e));
        }
    }

    // Project-scoped routes: `/api/projects/{id}...`
    if let Some(rest) = path.strip_prefix("/api/projects/") {
        let parts: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
        if let Some(id_str) = parts.first() {
            let project_id = id_str
                .parse::<i64>()
                .map_err(|_| (400, format!("Invalid project ID '{id_str}'")))?;

            // GET /api/projects/{id}
            if parts.len() == 1 && method_upper == "GET" {
                return state
                    .db
                    .get_full_project_bundle(project_id)
                    .map_err(|e| (404, e));
            }

            // PUT /api/projects/{id} (rename tab, open/close tab, save last_playback_sec)
            if parts.len() == 1 && (method_upper == "PUT" || method_upper == "PATCH") {
                let title = body_obj.get("title").and_then(|v| v.as_str());
                let tab_open = body_obj.get("tab_open").and_then(|v| v.as_bool());
                let last_pos = body_obj.get("last_playback_sec").and_then(|v| v.as_f64());
                let updated = state
                    .db
                    .update_project_meta(project_id, title, tab_open, last_pos)
                    .map_err(|e| (404, e))?;
                return Ok(json!({ "project": updated }));
            }

            // DELETE /api/projects/{id}
            if parts.len() == 1 && method_upper == "DELETE" {
                state.cancel_project_job(project_id);
                if let Some(deleted) = state.db.delete_project(project_id).map_err(|e| (500, e))? {
                    let media_dir = state.media_dir_for_project(&deleted.project_uid);
                    if media_dir.exists() {
                        let _ = std::fs::remove_dir_all(&media_dir);
                    }
                    // If source_input was an uploaded copy inside `media/uploads/`, clean it up
                    // as long as no other saved project references that same uploaded path.
                    let uploads_dir = state.data_dir.join("media").join("uploads");
                    let src_path = PathBuf::from(&deleted.source_input);
                    if src_path.starts_with(&uploads_dir) && src_path.is_file() {
                        let still_referenced = state
                            .db
                            .list_projects(false)
                            .map(|all| {
                                all.iter()
                                    .any(|p| p.source_input == deleted.source_input)
                            })
                            .unwrap_or(false);
                        if !still_referenced {
                            let _ = std::fs::remove_file(&src_path);
                        }
                    }
                    return Ok(json!({ "deleted": true, "project_id": project_id }));
                }
                return Err((404, format!("Project {project_id} not found")));
            }

            // POST /api/projects/{id}/cancel
            if parts.len() == 2 && parts[1] == "cancel" && method_upper == "POST" {
                let was_running = state.cancel_project_job(project_id);
                emit_progress_helper(
                    state,
                    project_id,
                    "cancelled",
                    "cancelled",
                    0.0,
                    "Cancelled by user",
                    "Transcription cancelled.",
                );
                state.emit_ui_event("project-updated", json!({ "project_id": project_id }));
                return Ok(json!({ "cancelled": true, "was_running": was_running }));
            }

            // POST /api/projects/{id}/retry
            if parts.len() == 2 && parts[1] == "retry" && method_upper == "POST" {
                if let Some(raw_cb) = body_obj.get("youtube_cookies_browser").and_then(|v| v.as_str()) {
                    let mut cb_map = HashMap::new();
                    cb_map.insert(
                        "youtube_cookies_browser".to_string(),
                        normalize_youtube_cookies_browser(raw_cb).to_string(),
                    );
                    let _ = state.db.set_settings_bulk(&cb_map);
                }
                let updated = state
                    .db
                    .update_project_retry_options(
                        project_id,
                        body_obj.get("spoken_language").and_then(|v| v.as_str()),
                        body_obj.get("stt_provider").and_then(|v| v.as_str()),
                        body_obj.get("stt_model").and_then(|v| v.as_str()),
                        body_obj.get("llm_model").and_then(|v| v.as_str()),
                        body_obj.get("clean_transcript").and_then(|v| v.as_bool()),
                        body_obj.get("summarize_sections").and_then(|v| v.as_bool()),
                        body_obj.get("min_section_seconds").and_then(json_val_as_i64),
                    )
                    .map_err(|e| (404, e))?;
                if !state.crypto.is_unlocked_for_provider(&updated.stt_provider) {
                    return Err((
                        401,
                        format!(
                            "API key for '{}' is not unlocked. Please click 'API Key' in the header to set or unlock your key.",
                            updated.stt_provider
                        ),
                    ));
                }
                emit_progress_helper(
                    state,
                    project_id,
                    "processing",
                    "queued",
                    2.0,
                    "Restarting lecture transcription...",
                    "",
                );
                spawn_project_pipeline(state.clone(), project_id);
                let proj = state
                    .db
                    .get_project(project_id)
                    .map_err(|e| (500, e))?
                    .ok_or_else(|| (404, "Project not found".to_string()))?;
                return Ok(json!({ "project": proj }));
            }

            // POST /api/projects/{id}/summarize (on-demand Clean & Summarize)
            if parts.len() == 2 && parts[1] == "summarize" && method_upper == "POST" {
                let do_clean = body_obj
                    .get("clean_transcript")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let do_summarize = body_obj
                    .get("summarize_sections")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                let min_sec = body_obj.get("min_section_seconds").and_then(json_val_as_i64);
                let llm_model = body_obj.get("llm_model").and_then(|v| v.as_str());
                return run_on_demand_clean_and_summarize(
                    state,
                    project_id,
                    do_clean,
                    do_summarize,
                    min_sec,
                    llm_model,
                )
                .await
                .map_err(|e| (400, e));
            }

            // POST /api/projects/{id}/sentences (create new empty block below)
            if parts.len() == 2 && parts[1] == "sentences" && method_upper == "POST" {
                let after_sentence_id = body_obj.get("after_sentence_id").and_then(json_val_as_i64);
                let start_sec = parse_optional_integer_sec(&body_obj, "start_sec")?;
                let text = body_obj.get("text").and_then(|v| v.as_str());
                let (created, all_sentences, min_sec, max_sec) = state
                    .db
                    .create_sentence_below(project_id, after_sentence_id, start_sec, text)
                    .map_err(|e| (400, e))?;
                return Ok(json!({
                    "sentence": created,
                    "sentences": all_sentences,
                    "min_sec": min_sec,
                    "max_sec": max_sec,
                }));
            }

            // PUT /api/projects/{id}/sentences/{sentence_id}
            if parts.len() == 3 && parts[1] == "sentences" && method_upper == "PUT" {
                let sentence_id = parts[2]
                    .parse::<i64>()
                    .map_err(|_| (400, "Invalid sentence ID".to_string()))?;
                let text = body_obj
                    .get("text")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| (400, "Missing `text` field".to_string()))?;
                let start_sec = parse_optional_integer_sec(&body_obj, "start_sec")?;
                let (updated, all_sentences) = state
                    .db
                    .update_sentence(project_id, sentence_id, text, start_sec)
                    .map_err(|e| {
                        let code = if e.contains("not found") { 404 } else { 400 };
                        (code, e)
                    })?;
                return Ok(json!({
                    "sentence": updated,
                    "sentences": all_sentences,
                }));
            }

            // DELETE /api/projects/{id}/sentences/{sentence_id}
            if parts.len() == 3 && parts[1] == "sentences" && method_upper == "DELETE" {
                let sentence_id = parts[2]
                    .parse::<i64>()
                    .map_err(|_| (400, "Invalid sentence ID".to_string()))?;
                let restore_prev_end_sec = body_obj
                    .get("restore_prev_end_sec")
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite() && *v >= 0.0);
                let all_sentences = state
                    .db
                    .delete_sentence_with_restore(project_id, sentence_id, restore_prev_end_sec)
                    .map_err(|e| (404, e))?;
                return Ok(json!({
                    "deleted": true,
                    "sentences": all_sentences,
                }));
            }

            // POST /api/projects/{id}/sentences/{sentence_id}/merge-below
            if parts.len() == 4
                && parts[1] == "sentences"
                && parts[3] == "merge-below"
                && method_upper == "POST"
            {
                let sentence_id = parts[2]
                    .parse::<i64>()
                    .map_err(|_| (400, "Invalid sentence ID".to_string()))?;
                let top_text = body_obj.get("text").and_then(|v| v.as_str());
                let below_text = body_obj.get("below_text").and_then(|v| v.as_str());
                let start_sec = parse_optional_integer_sec(&body_obj, "start_sec")?;
                let (merged, all_sentences) = state
                    .db
                    .merge_sentence_with_below_with_time(
                        project_id,
                        sentence_id,
                        top_text,
                        below_text,
                        start_sec,
                    )
                    .map_err(|e| {
                        let code = if e.contains("not found") { 404 } else { 400 };
                        (code, e)
                    })?;
                return Ok(json!({
                    "sentence": merged,
                    "sentences": all_sentences,
                }));
            }

            // POST /api/projects/{id}/sections (create new empty section block below)
            if parts.len() == 2 && parts[1] == "sections" && method_upper == "POST" {
                let after_section_id = body_obj.get("after_section_id").and_then(json_val_as_i64);
                let start_sec = parse_optional_integer_sec(&body_obj, "start_sec")?;
                let title = body_obj.get("title").and_then(|v| v.as_str());
                let markdown_text = body_obj.get("markdown_text").and_then(|v| v.as_str());
                let (created, all_sections, min_sec, max_sec) = state
                    .db
                    .create_section_below(
                        project_id,
                        after_section_id,
                        start_sec,
                        title,
                        markdown_text,
                    )
                    .map_err(|e| (400, e))?;
                return Ok(json!({
                    "section": created,
                    "sections": all_sections,
                    "min_sec": min_sec,
                    "max_sec": max_sec,
                }));
            }

            // PUT /api/projects/{id}/sections/{section_id}
            if parts.len() == 3 && parts[1] == "sections" && method_upper == "PUT" {
                let section_id = parts[2]
                    .parse::<i64>()
                    .map_err(|_| (400, "Invalid section ID".to_string()))?;
                let title = body_obj.get("title").and_then(|v| v.as_str());
                let markdown_text = body_obj
                    .get("markdown_text")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| (400, "Missing `markdown_text` field".to_string()))?;
                let start_sec = parse_optional_integer_sec(&body_obj, "start_sec")?;
                let (updated, all_sections) = state
                    .db
                    .update_section_with_time(project_id, section_id, title, markdown_text, start_sec)
                    .map_err(|e| {
                        let code = if e.contains("not found") { 404 } else { 400 };
                        (code, e)
                    })?;
                return Ok(json!({
                    "section": updated,
                    "sections": all_sections,
                }));
            }

            // DELETE /api/projects/{id}/sections/{section_id}
            if parts.len() == 3 && parts[1] == "sections" && method_upper == "DELETE" {
                let section_id = parts[2]
                    .parse::<i64>()
                    .map_err(|_| (400, "Invalid section ID".to_string()))?;
                let all_sections = state
                    .db
                    .delete_section(project_id, section_id)
                    .map_err(|e| (404, e))?;
                return Ok(json!({
                    "deleted": true,
                    "sections": all_sections,
                }));
            }

            // POST /api/projects/{id}/sections/{section_id}/merge-below
            if parts.len() == 4
                && parts[1] == "sections"
                && parts[3] == "merge-below"
                && method_upper == "POST"
            {
                let section_id = parts[2]
                    .parse::<i64>()
                    .map_err(|_| (400, "Invalid section ID".to_string()))?;
                let top_title = body_obj.get("title").and_then(|v| v.as_str());
                let top_md = body_obj.get("markdown_text").and_then(|v| v.as_str());
                let below_md = body_obj.get("below_markdown_text").and_then(|v| v.as_str());
                let start_sec = parse_optional_integer_sec(&body_obj, "start_sec")?;
                let (merged, all_sections) = state
                    .db
                    .merge_section_with_below_with_time(
                        project_id,
                        section_id,
                        top_title,
                        top_md,
                        below_md,
                        start_sec,
                    )
                    .map_err(|e| {
                        let code = if e.contains("not found") { 404 } else { 400 };
                        (code, e)
                    })?;
                return Ok(json!({
                    "section": merged,
                    "sections": all_sections,
                }));
            }

            // GET /api/projects/{id}/export/transcript?format=md|txt|srt
            if parts.len() == 3
                && parts[1] == "export"
                && parts[2] == "transcript"
                && method_upper == "GET"
            {
                let project = state
                    .db
                    .get_project(project_id)
                    .map_err(|e| (500, e))?
                    .ok_or_else(|| (404, "Project not found".to_string()))?;
                let sentences = state.db.list_sentences(project_id).map_err(|e| (500, e))?;
                let fmt = qparams
                    .get("format")
                    .map(|s| s.as_str())
                    .unwrap_or("md");
                let (content, ext) = format_transcript_export(&project, &sentences, fmt);
                let filename = format!("{}_transcript.{}", sanitize_filename_slug(&project.title), ext);
                let default_path = state.exports_dir().join(&filename);
                return Ok(json!({
                    "content": content,
                    "format": ext,
                    "suggested_filename": filename,
                    "default_path": default_path.to_string_lossy(),
                }));
            }

            // POST /api/projects/{id}/export/transcript-file
            if parts.len() == 3
                && parts[1] == "export"
                && parts[2] == "transcript-file"
                && method_upper == "POST"
            {
                let project = state
                    .db
                    .get_project(project_id)
                    .map_err(|e| (500, e))?
                    .ok_or_else(|| (404, "Project not found".to_string()))?;
                let sentences = state.db.list_sentences(project_id).map_err(|e| (500, e))?;
                let fmt = body_obj
                    .get("format")
                    .and_then(|v| v.as_str())
                    .unwrap_or("md");
                let (content, ext) = format_transcript_export(&project, &sentences, fmt);
                let filename = format!("{}_transcript.{}", sanitize_filename_slug(&project.title), ext);
                let default_path = state.exports_dir().join(&filename);

                let target_path = resolve_export_target_path(
                    &body_obj,
                    &default_path,
                    "Save Lecture Transcript",
                )
                .await?;
                let Some(final_path) = target_path else {
                    return Ok(json!({ "saved": false, "cancelled": true }));
                };
                if let Some(parent) = final_path.parent() {
                    if !parent.as_os_str().is_empty() {
                        std::fs::create_dir_all(parent)
                            .map_err(|e| (400, format!("Failed to create folder: {e}")))?;
                    }
                }
                std::fs::write(&final_path, content.as_bytes())
                    .map_err(|e| (400, format!("Failed to write file: {e}")))?;
                return Ok(json!({
                    "saved": true,
                    "path": final_path.to_string_lossy(),
                    "bytes": content.len(),
                }));
            }

            // GET /api/projects/{id}/export/summary?format=md|txt
            if parts.len() == 3
                && parts[1] == "export"
                && parts[2] == "summary"
                && method_upper == "GET"
            {
                let project = state
                    .db
                    .get_project(project_id)
                    .map_err(|e| (500, e))?
                    .ok_or_else(|| (404, "Project not found".to_string()))?;
                let sections = state.db.list_sections(project_id).map_err(|e| (500, e))?;
                let fmt = qparams
                    .get("format")
                    .map(|s| s.as_str())
                    .unwrap_or("md");
                let (content, ext) = format_summary_export(&project, &sections, fmt);
                let filename = format!("{}_summary.{}", sanitize_filename_slug(&project.title), ext);
                let default_path = state.exports_dir().join(&filename);
                return Ok(json!({
                    "content": content,
                    "format": ext,
                    "suggested_filename": filename,
                    "default_path": default_path.to_string_lossy(),
                }));
            }

            // POST /api/projects/{id}/export/summary-file
            if parts.len() == 3
                && parts[1] == "export"
                && parts[2] == "summary-file"
                && method_upper == "POST"
            {
                let project = state
                    .db
                    .get_project(project_id)
                    .map_err(|e| (500, e))?
                    .ok_or_else(|| (404, "Project not found".to_string()))?;
                let sections = state.db.list_sections(project_id).map_err(|e| (500, e))?;
                if sections.is_empty() {
                    return Err((
                        400,
                        "No summary sections available yet. Generate a summary first.".to_string(),
                    ));
                }
                let fmt = body_obj
                    .get("format")
                    .and_then(|v| v.as_str())
                    .unwrap_or("md");
                let (content, ext) = format_summary_export(&project, &sections, fmt);
                let filename = format!("{}_summary.{}", sanitize_filename_slug(&project.title), ext);
                let default_path = state.exports_dir().join(&filename);

                let target_path = resolve_export_target_path(
                    &body_obj,
                    &default_path,
                    "Save Lecture Summary",
                )
                .await?;
                let Some(final_path) = target_path else {
                    return Ok(json!({ "saved": false, "cancelled": true }));
                };
                if let Some(parent) = final_path.parent() {
                    if !parent.as_os_str().is_empty() {
                        std::fs::create_dir_all(parent)
                            .map_err(|e| (400, format!("Failed to create folder: {e}")))?;
                    }
                }
                std::fs::write(&final_path, content.as_bytes())
                    .map_err(|e| (400, format!("Failed to write file: {e}")))?;
                return Ok(json!({
                    "saved": true,
                    "path": final_path.to_string_lossy(),
                    "bytes": content.len(),
                }));
            }

            // POST /api/projects/{id}/export/frame (Export video frame as PNG!)
            if parts.len() == 3
                && parts[1] == "export"
                && parts[2] == "frame"
                && method_upper == "POST"
            {
                let project = state
                    .db
                    .get_project(project_id)
                    .map_err(|e| (500, e))?
                    .ok_or_else(|| (404, "Project not found".to_string()))?;
                if project.media_kind != "video" {
                    return Err((
                        400,
                        "Frame export as PNG is only available for video lectures.".to_string(),
                    ));
                }
                let timestamp_sec = body_obj
                    .get("timestamp_sec")
                    .and_then(|v| v.as_f64().or_else(|| v.as_i64().map(|i| i as f64)))
                    .unwrap_or(0.0)
                    .max(0.0);
                let filename = suggested_frame_png_filename(&project.title, timestamp_sec);
                let default_path = state.exports_dir().join(&filename);

                let target_path = resolve_export_target_path(
                    &body_obj,
                    &default_path,
                    "Export Video Frame as PNG",
                )
                .await?;
                let Some(final_path) = target_path else {
                    return Ok(json!({ "saved": false, "cancelled": true }));
                };

                let runtime_bins = state.media_bins.resolved_for_runtime();
                let video_path = PathBuf::from(&project.playback_media_path);
                let saved_png = export_video_frame_png(
                    &runtime_bins,
                    &video_path,
                    timestamp_sec,
                    project.duration_sec,
                    &final_path,
                )
                .await
                .map_err(|e| (400, e))?;

                let byte_len = std::fs::metadata(&saved_png)
                    .map(|m| m.len())
                    .unwrap_or(0);
                return Ok(json!({
                    "saved": true,
                    "path": saved_png.to_string_lossy(),
                    "filename": filename,
                    "timestamp_sec": timestamp_sec,
                    "bytes": byte_len,
                }));
            }
        }
    }

    Err((404, format!("Unknown API endpoint: {method_upper} {path}")))
}

async fn resolve_export_target_path(
    body_obj: &Value,
    default_path: &Path,
    dialog_title: &str,
) -> Result<Option<PathBuf>, (u16, String)> {
    let use_dialog = body_obj
        .get("use_dialog")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if use_dialog {
        let def = default_path.to_path_buf();
        let title = dialog_title.to_string();
        let outcome = tokio::task::spawn_blocking(move || pick_save_file(&def, &title))
            .await
            .map_err(|e| (500, e.to_string()))?;
        return match outcome {
            DialogOutcome::Selected(p) => Ok(Some(p)),
            DialogOutcome::Cancelled => Ok(None),
            DialogOutcome::Unavailable(_) => Ok(Some(default_path.to_path_buf())),
        };
    }

    if let Some(explicit) = body_obj
        .get("path")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        return Ok(Some(expand_tilde(explicit)));
    }

    Ok(Some(default_path.to_path_buf()))
}

#[cfg(all(feature = "desktop", not(test)))]
#[tauri::command]
async fn api_dispatch(
    state: tauri::State<'_, AppState>,
    method: String,
    path: String,
    body: Option<Value>,
) -> Result<Value, String> {
    dispatch_api_request(&state, &method, &path, body)
        .await
        .map_err(|(_code, detail)| detail)
}

async fn serve_project_media_handler(
    State(state): State<AppState>,
    AxumPath(project_id): AxumPath<i64>,
    mut req: Request,
) -> Response {
    let proj_opt = match state.db.get_project(project_id) {
        Ok(p) => p,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
    };
    let Some(project) = proj_opt else {
        return (StatusCode::NOT_FOUND, "Project media not found").into_response();
    };
    if project.playback_media_path.trim().is_empty() {
        return (StatusCode::NOT_FOUND, "Playback media not ready yet").into_response();
    }
    let media_path = PathBuf::from(&project.playback_media_path);
    if !media_path.is_file() {
        return (StatusCode::NOT_FOUND, "Media file missing on disk").into_response();
    }

    // `ServeFile` expects the request URI path to be `/` when invoked directly inside a dynamic route.
    *req.uri_mut() = axum::http::Uri::from_static("/");

    // `ServeFile` natively implements HTTP `Range` (`206 Partial Content`), `Accept-Ranges: bytes`,
    // and chunked async disk streaming so HTML5 `<video>` & `<audio>` seeking works smoothly.
    match ServeFile::new(&media_path).oneshot(req).await {
        Ok(mut res) => {
            res.headers_mut().insert(
                header::ACCESS_CONTROL_ALLOW_ORIGIN,
                HeaderValue::from_static("*"),
            );
            res.into_response()
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Media stream error: {err}"),
        )
            .into_response(),
    }
}

async fn upload_media_stream_handler(
    State(state): State<AppState>,
    Query(q): Query<HashMap<String, String>>,
    req: Request,
) -> Response {
    let raw_name = q
        .get("filename")
        .map(|s| s.as_str())
        .unwrap_or("uploaded_media.bin");
    let ext = Path::new(raw_name)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| e.chars().all(|c| c.is_ascii_alphanumeric()) && e.len() <= 8)
        .unwrap_or("bin");
    let stem = Path::new(raw_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("media");
    let safe_stem = sanitize_filename_slug(stem);
    let uid = crate::database::generate_project_uid();

    let uploads_dir = state.data_dir.join("media").join("uploads");
    if let Err(e) = std::fs::create_dir_all(&uploads_dir) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            serde_json::to_string(&json!({ "detail": format!("Failed to create uploads dir: {e}") }))
                .unwrap_or_default(),
        )
            .into_response();
    }
    let dest_path = uploads_dir.join(format!("{uid}_{safe_stem}.{ext}"));

    let mut stream = req.into_body().into_data_stream();
    let mut file = match tokio::fs::File::create(&dest_path).await {
        Ok(f) => f,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::to_string(&json!({ "detail": format!("Failed to create file: {e}") }))
                    .unwrap_or_default(),
            )
                .into_response()
        }
    };

    let mut total_bytes: u64 = 0;
    while let Some(chunk_res) = stream.next().await {
        match chunk_res {
            Ok(bytes) => {
                if !bytes.is_empty() {
                    if let Err(e) = file.write_all(&bytes).await {
                        let _ = tokio::fs::remove_file(&dest_path).await;
                        return (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            serde_json::to_string(
                                &json!({ "detail": format!("Disk write error: {e}") }),
                            )
                            .unwrap_or_default(),
                        )
                            .into_response();
                    }
                    total_bytes += bytes.len() as u64;
                }
            }
            Err(e) => {
                let _ = tokio::fs::remove_file(&dest_path).await;
                return (
                    StatusCode::BAD_REQUEST,
                    serde_json::to_string(&json!({ "detail": format!("Upload stream error: {e}") }))
                        .unwrap_or_default(),
                )
                    .into_response();
            }
        }
    }
    let _ = file.flush().await;

    if total_bytes == 0 {
        let _ = std::fs::remove_file(&dest_path);
        return (
            StatusCode::BAD_REQUEST,
            [(header::CONTENT_TYPE, "application/json")],
            serde_json::to_string(&json!({ "detail": "Uploaded media file is empty (0 bytes)." }))
                .unwrap_or_default(),
        )
            .into_response();
    }

    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json")],
        serde_json::to_string(&json!({
            "uploaded": true,
            "path": dest_path.to_string_lossy(),
            "filename": raw_name,
            "bytes": total_bytes,
        }))
        .unwrap_or_default(),
    )
        .into_response()
}

async fn axum_api_fallback(State(state): State<AppState>, req: Request) -> Response {
    let method = req.method().clone();
    let uri = req.uri().clone();

    if method == Method::GET {
        match uri.path() {
            "/" | "/index.html" => return Html(EMBEDDED_INDEX_HTML).into_response(),
            "/styles.css" => {
                return (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    EMBEDDED_STYLES_CSS,
                )
                    .into_response()
            }
            "/i18n.js" => {
                return (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "application/javascript; charset=utf-8")],
                    EMBEDDED_I18N_JS,
                )
                    .into_response()
            }
            "/app.js" => {
                return (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "application/javascript; charset=utf-8")],
                    EMBEDDED_APP_JS,
                )
                    .into_response()
            }
            _ => {}
        }
    }

    let full_path = match uri.query() {
        Some(q) => format!("{}?{}", uri.path(), q),
        None => uri.path().to_string(),
    };

    let body_bytes: Bytes = axum::body::to_bytes(req.into_body(), 8 * 1024 * 1024)
        .await
        .unwrap_or_default();
    let body_val: Option<Value> = if body_bytes.is_empty() {
        None
    } else {
        serde_json::from_slice(&body_bytes).ok()
    };

    match dispatch_api_request(&state, method.as_str(), &full_path, body_val).await {
        Ok(val) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            serde_json::to_string(&val).unwrap_or_else(|_| "{}".to_string()),
        )
            .into_response(),
        Err((code, detail)) => {
            let status = StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST);
            (
                status,
                [(header::CONTENT_TYPE, "application/json")],
                serde_json::to_string(&json!({ "detail": detail }))
                    .unwrap_or_else(|_| "{}".to_string()),
            )
                .into_response()
        }
    }
}

pub fn build_axum_router(state: AppState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any)
        .expose_headers(Any);

    Router::new()
        .route(
            "/api/projects/{id}/media",
            get(serve_project_media_handler),
        )
        .route(
            "/api/upload-media",
            post(upload_media_stream_handler).layer(DefaultBodyLimit::disable()),
        )
        .fallback(any(axum_api_fallback))
        .layer(cors)
        .with_state(state)
}

pub async fn bind_loopback_listener(preferred_port: u16) -> Result<(tokio::net::TcpListener, u16), String> {
    if let Ok(listener) =
        tokio::net::TcpListener::bind(format!("127.0.0.1:{preferred_port}")).await
    {
        let port = listener
            .local_addr()
            .map(|a| a.port())
            .unwrap_or(preferred_port);
        return Ok((listener, port));
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind loopback HTTP server: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();
    Ok((listener, port))
}

pub async fn run_headless_server(
    cli_data_dir: Option<PathBuf>,
    port: u16,
) -> Result<(), String> {
    let state = AppState::new(cli_data_dir)?;
    let (listener, actual_port) = bind_loopback_listener(port).await?;
    let url = format!("http://127.0.0.1:{actual_port}");
    state.set_loopback_url(url.clone());
    println!("LectureTranscriber server listening on {url}");
    let router = build_axum_router(state);
    axum::serve(listener, router)
        .await
        .map_err(|e| format!("Server error: {e}"))
}

#[cfg(all(feature = "desktop", not(test)))]
pub fn run_tauri_app(cli_data_dir: Option<PathBuf>) {
    let app_state = AppState::new(cli_data_dir).expect("Failed to initialize AppState");

    // Bind the loopback media/upload HTTP listener synchronously BEFORE WebView startup so
    // `loopback_url` is guaranteed accurate on the very first `/api/bootstrap` IPC call.
    let std_listener = std::net::TcpListener::bind(format!("127.0.0.1:{DEFAULT_LOOPBACK_PORT}"))
        .or_else(|_| std::net::TcpListener::bind("127.0.0.1:0"))
        .ok();
    if let Some(ref l) = std_listener {
        let _ = l.set_nonblocking(true);
        if let Ok(addr) = l.local_addr() {
            app_state.set_loopback_url(format!("http://127.0.0.1:{}", addr.port()));
        }
    }

    tauri::Builder::default()
        .manage(app_state.clone())
        .invoke_handler(tauri::generate_handler![api_dispatch])
        .setup(move |app| {
            let emit_handle = app.handle().clone();
            app_state.set_ui_event_emitter(move |event_name, payload| {
                let _ = emit_handle.emit(event_name, payload);
            });

            let http_state = app_state.clone();
            tauri::async_runtime::spawn(async move {
                let listener_opt = match std_listener {
                    Some(sl) => tokio::net::TcpListener::from_std(sl).ok(),
                    None => bind_loopback_listener(DEFAULT_LOOPBACK_PORT)
                        .await
                        .ok()
                        .map(|(l, port)| {
                            http_state.set_loopback_url(format!("http://127.0.0.1:{port}"));
                            l
                        }),
                };
                if let Some(listener) = listener_opt {
                    let router = build_axum_router(http_state);
                    let _ = axum::serve(listener, router).await;
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running LectureTranscriber Tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderMap;
    use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
    use std::process::Command as StdCommand;
    use std::sync::atomic::AtomicUsize;

    static TEST_COUNTER: AtomicUsize = AtomicUsize::new(1);

    fn create_temp_dir(label: &str) -> PathBuf {
        let idx = TEST_COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "lecture_transcriber_test_{}_{}_{}",
            label,
            std::process::id(),
            idx
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn generate_sample_audio_wav(path: &Path, duration_secs: f64) {
        let status = StdCommand::new("ffmpeg")
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                &format!("sine=frequency=440:duration={duration_secs}"),
                "-ac",
                "1",
                "-ar",
                "16000",
            ])
            .arg(path)
            .status()
            .expect("ffmpeg must run to create test audio");
        assert!(status.success(), "ffmpeg failed creating test WAV");
    }

    fn generate_sample_video_mp4(path: &Path, duration_secs: f64, with_audio: bool) {
        let mut cmd = StdCommand::new("ffmpeg");
        cmd.args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("testsrc=size=320x180:rate=12:duration={duration_secs}"),
        ]);
        if with_audio {
            cmd.args([
                "-f",
                "lavfi",
                "-i",
                &format!("sine=frequency=330:duration={duration_secs}"),
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-shortest",
            ]);
        } else {
            cmd.args([
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
            ]);
        }
        let status = cmd.arg(path).status().expect("ffmpeg must run to create test MP4");
        assert!(status.success(), "ffmpeg failed creating test MP4");
    }

    #[derive(Debug, Clone)]
    struct RecordedApiCall {
        endpoint: String,
        auth_header: String,
        xi_api_key: String,
        content_type: String,
        model: String,
        language: String,
        audio_bytes_len: usize,
    }

    async fn spawn_mock_ai_gateway(
        reject_granularities_and_verbose: bool,
        return_empty_speech: bool,
    ) -> (String, Arc<Mutex<Vec<RecordedApiCall>>>) {
        let recorded: Arc<Mutex<Vec<RecordedApiCall>>> = Arc::new(Mutex::new(Vec::new()));
        let rec_stt = recorded.clone();
        let rec_el = recorded.clone();
        let rec_llm = recorded.clone();

        let router = Router::new()
            .route(
                "/v1/audio/transcriptions",
                post(move |headers: HeaderMap, body: Bytes| {
                    let rec = rec_stt.clone();
                    async move {
                        let ct = headers
                            .get(header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();
                        let auth = headers
                            .get(header::AUTHORIZATION)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();

                        let mut model = String::new();
                        let mut language = String::new();
                        let mut audio_bytes_len = 0usize;

                        if ct.contains("application/json") {
                            let val: Value = serde_json::from_slice(&body).unwrap_or_default();
                            if reject_granularities_and_verbose
                                && (val.get("timestamp_granularities").is_some()
                                    || val.get("response_format").and_then(|v| v.as_str())
                                        == Some("verbose_json"))
                            {
                                return (
                                    StatusCode::UNPROCESSABLE_ENTITY,
                                    [(header::CONTENT_TYPE, "application/json")],
                                    r#"{"error":{"message":"verbose_json / timestamp_granularities not supported by upstream adapter"}}"#.to_string(),
                                )
                                    .into_response();
                            }
                            model = val
                                .get("model")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            language = val
                                .get("language")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            if let Some(b64) = val
                                .get("input_audio")
                                .and_then(|ia| ia.get("data"))
                                .and_then(|d| d.as_str())
                            {
                                audio_bytes_len = BASE64.decode(b64).map(|b| b.len()).unwrap_or(0);
                            }
                        } else if ct.contains("multipart/form-data") {
                            let text_lossy = String::from_utf8_lossy(&body);
                            model = extract_multipart_field(&text_lossy, "model");
                            language = extract_multipart_field(&text_lossy, "language");
                            audio_bytes_len = body.len();
                        }

                        rec.lock().unwrap().push(RecordedApiCall {
                            endpoint: "/v1/audio/transcriptions".into(),
                            auth_header: auth,
                            xi_api_key: String::new(),
                            content_type: ct,
                            model,
                            language,
                            audio_bytes_len,
                        });

                        if return_empty_speech {
                            return (
                                StatusCode::OK,
                                [(header::CONTENT_TYPE, "application/json")],
                                r#"{"text":"","segments":[],"words":[]}"#.to_string(),
                            )
                                .into_response();
                        }

                        if reject_granularities_and_verbose {
                            // Minimal text-only JSON response
                            return (
                                StatusCode::OK,
                                [(header::CONTENT_TYPE, "application/json")],
                                r#"{"text":"Buongiorno a tutti, iniziamo la lezione di fisica. Studiamo il primo principio della termodinamica."}"#.to_string(),
                            )
                                .into_response();
                        }

                        let resp_json = json!({
                            "language": "it",
                            "duration": 8.0,
                            "text": "Buongiorno ehm a tutti gli studenti. Oggi analizziamo l'entropia nei sistemi isolati.",
                            "segments": [
                                {
                                    "start": 0.2,
                                    "end": 3.8,
                                    "text": "Buongiorno ehm a tutti gli studenti."
                                },
                                {
                                    "start": 4.1,
                                    "end": 7.9,
                                    "text": "Oggi analizziamo l'entropia nei sistemi isolati."
                                }
                            ]
                        });
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "application/json")],
                            serde_json::to_string(&resp_json).unwrap(),
                        )
                            .into_response()
                    }
                }),
            )
            .route(
                "/v1/speech-to-text",
                post(move |headers: HeaderMap, body: Bytes| {
                    let rec = rec_el.clone();
                    async move {
                        let ct = headers
                            .get(header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();
                        let xi = headers
                            .get("xi-api-key")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();
                        let text_lossy = String::from_utf8_lossy(&body);
                        let model = extract_multipart_field(&text_lossy, "model_id");
                        let language = extract_multipart_field(&text_lossy, "language_code");

                        rec.lock().unwrap().push(RecordedApiCall {
                            endpoint: "/v1/speech-to-text".into(),
                            auth_header: String::new(),
                            xi_api_key: xi,
                            content_type: ct,
                            model,
                            language,
                            audio_bytes_len: body.len(),
                        });

                        let resp_json = json!({
                            "language_code": "ita",
                            "text": "Benvenuti alla lezione di meccanica razionale.",
                            "words": [
                                {"text": "Benvenuti", "start": 0.1, "end": 0.6, "type": "word"},
                                {"text": " ", "start": 0.6, "end": 0.65, "type": "spacing"},
                                {"text": "alla", "start": 0.65, "end": 0.9, "type": "word"},
                                {"text": "lezione", "start": 0.95, "end": 1.4, "type": "word"},
                                {"text": "di", "start": 1.45, "end": 1.6, "type": "word"},
                                {"text": "meccanica.", "start": 1.65, "end": 2.3, "type": "word"}
                            ]
                        });
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "application/json")],
                            serde_json::to_string(&resp_json).unwrap(),
                        )
                            .into_response()
                    }
                }),
            )
            .route(
                "/v1/chat/completions",
                post(move |headers: HeaderMap, body: Bytes| {
                    let rec = rec_llm.clone();
                    async move {
                        let auth = headers
                            .get(header::AUTHORIZATION)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();
                        let val: Value = serde_json::from_slice(&body).unwrap_or_default();
                        let model = val
                            .get("model")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let sys_prompt = val["messages"][0]["content"]
                            .as_str()
                            .unwrap_or("");
                        let user_prompt = val["messages"][1]["content"]
                            .as_str()
                            .unwrap_or("");

                        rec.lock().unwrap().push(RecordedApiCall {
                            endpoint: "/v1/chat/completions".into(),
                            auth_header: auth,
                            xi_api_key: String::new(),
                            content_type: "application/json".into(),
                            model,
                            language: if sys_prompt.contains("'it'") {
                                "it".into()
                            } else {
                                "other".into()
                            },
                            audio_bytes_len: 0,
                        });

                        let content = if sys_prompt.contains("transcript editor") {
                            let parsed_in: Value =
                                serde_json::from_str(user_prompt).unwrap_or_default();
                            let cleaned: Vec<Value> = parsed_in["sentences"]
                                .as_array()
                                .cloned()
                                .unwrap_or_default()
                                .into_iter()
                                .map(|s| {
                                    let id = s["id"].as_i64().unwrap_or(0);
                                    let txt = s["text"]
                                        .as_str()
                                        .unwrap_or("")
                                        .replace(" ehm ", " ");
                                    json!({ "id": id, "text": txt })
                                })
                                .collect();
                            serde_json::to_string(&json!({ "sentences": cleaned })).unwrap()
                        } else {
                            serde_json::to_string(&json!({
                                "sections": [
                                    {
                                        "start_sec": 0.0,
                                        "end_sec": 120.0,
                                        "title": "Introduzione all'Entropia e Sistemi Isolati",
                                        "markdown_text": "- **Primo concetto**: definizione di sistema termodinamico isolato\n- **Entropia (`S`)**: grandezza di stato non decrescente (`dS >= 0`)"
                                    }
                                ]
                            }))
                            .unwrap()
                        };

                        let chat_resp = json!({
                            "choices": [
                                {
                                    "message": {
                                        "role": "assistant",
                                        "content": content
                                    }
                                }
                            ]
                        });
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "application/json")],
                            serde_json::to_string(&chat_resp).unwrap(),
                        )
                            .into_response()
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        (format!("http://127.0.0.1:{port}/v1"), recorded)
    }

    fn extract_multipart_field(raw: &str, field_name: &str) -> String {
        let marker = format!("name=\"{field_name}\"\r\n\r\n");
        if let Some(idx) = raw.find(&marker) {
            let after = &raw[idx + marker.len()..];
            if let Some(end) = after.find("\r\n") {
                return after[..end].to_string();
            }
        }
        String::new()
    }

    #[test]
    fn test_crypto_store_roundtrip_wrong_password_and_session_keys() {
        let dir = create_temp_dir("crypto");
        let secret_file = dir.join("secrets.enc");
        let store = CryptoStore::new(&secret_file);
        store.lock(); // clear any host env keys during isolated test

        assert!(!store.has_saved_key());
        assert!(!store.is_unlocked_for_provider("openrouter"));
        assert!(store
            .save_api_key_with_iterations(Some("openrouter"), "", "pw123", 1_000)
            .is_err());
        assert!(store
            .save_api_key_with_iterations(Some("openrouter"), "sk-or-test-1234567890", "", 1_000)
            .is_err());

        // Session-only key does not create secrets.enc on disk
        store
            .set_session_key_for_provider(Some("groq"), "gsk_session_only_key_9999")
            .unwrap();
        assert!(!store.has_saved_key());
        assert_eq!(
            store.get_api_key_for_provider("groq").as_deref(),
            Some("gsk_session_only_key_9999")
        );

        // Encrypted persistent key
        store
            .save_api_key_with_iterations(
                Some("openrouter"),
                "sk-or-v1-italianlecturekey9876",
                "correct-horse",
                2_000,
            )
            .unwrap();
        assert!(store.has_saved_key());
        assert_eq!(
            store.get_masked_key_for_provider("openrouter").as_deref(),
            Some("sk-or-v...9876")
        );

        store.lock();
        assert!(!store.is_unlocked_for_provider("openrouter"));
        assert!(store.unlock_api_key("wrong-password").is_err());
        assert!(!store.is_unlocked_for_provider("openrouter"));

        let unlocked = store.unlock_api_key("correct-horse").unwrap();
        assert_eq!(unlocked, "sk-or-v1-italianlecturekey9876");
        assert!(store.is_unlocked_for_provider("openrouter"));

        store.delete_saved_key();
        assert!(!store.has_saved_key());
        assert!(!store.is_unlocked_for_provider("openrouter"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_all_five_stt_models_transmit_italian_language_end_to_end() {
        let dir = create_temp_dir("five_models_it");
        let audio_file = dir.join("lezione_italiano.wav");
        generate_sample_audio_wav(&audio_file, 1.5);

        let (mock_base_url, recorded) = spawn_mock_ai_gateway(false, false).await;
        let state = AppState::new(Some(dir.join("data"))).unwrap();
        assert_eq!(
            state
                .db
                .get_setting("default_min_section_seconds")
                .unwrap()
                .as_deref(),
            Some("120"),
            "Seeded default_min_section_seconds must match UI default option 120"
        );
        state
            .crypto
            .set_session_key_for_provider(Some("openrouter"), "sk-or-test-key-12345678")
            .unwrap();
        state
            .crypto
            .set_session_key_for_provider(Some("groq"), "gsk-test-key-12345678")
            .unwrap();
        state
            .crypto
            .set_session_key_for_provider(Some("elevenlabs"), "el-test-key-12345678")
            .unwrap();

        let _ = dispatch_api_request(
            &state,
            "PUT",
            "/api/settings",
            Some(json!({
                "stt_base_url": mock_base_url,
                "llm_base_url": mock_base_url,
            })),
        )
        .await
        .unwrap();

        // Test all 5 required Speech-to-Text models on OpenRouter with Italian (`it`)
        let five_models = [
            "microsoft/mai-transcribe-2.5",
            "elevenlabs/scribe-v2",
            "openai/whisper-large-v3",
            "openai/whisper-large-v3-turbo",
            "nvidia/parakeet-tdt-0.6b-v3",
        ];

        for model_id in five_models {
            let bundle = dispatch_api_request(
                &state,
                "POST",
                "/api/projects",
                Some(json!({
                    "title": format!("Test IT {model_id}"),
                    "source_type": "audio",
                    "source_input": audio_file.to_string_lossy(),
                    "spoken_language": "it",
                    "stt_provider": "openrouter",
                    "stt_model": model_id,
                    "clean_transcript": false,
                    "summarize_sections": false,
                    "sync_for_test": true
                })),
            )
            .await
            .unwrap_or_else(|e| panic!("Model {model_id} failed: {e:?}"));

            assert_eq!(bundle["project"]["status"], "ready");
            assert_eq!(bundle["project"]["spoken_language"], "it");
            assert_eq!(bundle["project"]["media_kind"], "audio");
            assert_eq!(bundle["sentences"].as_array().unwrap().len(), 2);
        }

        // Also test Groq OpenAI-multipart wire protocol + ElevenLabs direct `/speech-to-text` wire protocol with Italian!
        let groq_bundle = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "title": "Test Groq Multipart IT",
                "source_type": "audio",
                "source_input": audio_file.to_string_lossy(),
                "spoken_language": "Italiano",
                "stt_provider": "groq",
                "stt_model": "openai/whisper-large-v3-turbo",
                "clean_transcript": false,
                "summarize_sections": false,
                "sync_for_test": true
            })),
        )
        .await
        .unwrap();
        assert_eq!(groq_bundle["project"]["spoken_language"], "it");

        let el_bundle = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "title": "Test ElevenLabs Direct IT",
                "source_type": "audio",
                "source_input": audio_file.to_string_lossy(),
                "spoken_language": "it",
                "stt_provider": "elevenlabs",
                "stt_model": "elevenlabs/scribe-v2",
                "clean_transcript": false,
                "summarize_sections": false,
                "sync_for_test": true
            })),
        )
        .await
        .unwrap();
        assert_eq!(el_bundle["sentences"].as_array().unwrap().len(), 1);
        assert_eq!(
            el_bundle["sentences"][0]["text"],
            "Benvenuti alla lezione di meccanica."
        );

        // Verify recorded wire calls
        let calls = recorded.lock().unwrap().clone();
        assert_eq!(calls.len(), 7);
        for (idx, expected_model) in five_models.iter().enumerate() {
            assert_eq!(calls[idx].model, *expected_model);
            assert_eq!(
                calls[idx].language, "it",
                "Model {} did not transmit Italian language='it'",
                expected_model
            );
            assert!(
                calls[idx].audio_bytes_len > 500,
                "Expected non-empty extracted 16kHz audio payload"
            );
            assert_eq!(calls[idx].auth_header, "Bearer sk-or-test-key-12345678");
        }
        // Groq mapped `openai/whisper-large-v3-turbo` -> `whisper-large-v3-turbo` over multipart with `language=it`
        assert_eq!(calls[5].model, "whisper-large-v3-turbo");
        assert_eq!(calls[5].language, "it");
        assert!(calls[5].content_type.contains("multipart/form-data"));
        // ElevenLabs direct mapped `elevenlabs/scribe-v2` -> `scribe_v2` with `language_code=it` and `xi-api-key`
        assert_eq!(calls[6].endpoint, "/v1/speech-to-text");
        assert_eq!(calls[6].model, "scribe_v2");
        assert_eq!(calls[6].language, "it");
        assert_eq!(calls[6].xi_api_key, "el-test-key-12345678");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_stt_api_parameter_fallback_when_upstream_rejects_granularities_or_verbose_json() {
        let dir = create_temp_dir("fallback_verbose");
        let audio_file = dir.join("clip.wav");
        generate_sample_audio_wav(&audio_file, 2.0);

        let (mock_base_url, _recorded) = spawn_mock_ai_gateway(true, false).await;
        let state = AppState::new(Some(dir.join("data"))).unwrap();
        assert_eq!(
            state
                .db
                .get_setting("default_min_section_seconds")
                .unwrap()
                .as_deref(),
            Some("120"),
            "Seeded default_min_section_seconds must match UI default option 120"
        );
        state
            .crypto
            .set_session_key_for_provider(Some("openrouter"), "sk-or-fallback")
            .unwrap();
        let _ = dispatch_api_request(
            &state,
            "PUT",
            "/api/settings",
            Some(json!({ "stt_base_url": mock_base_url })),
        )
        .await
        .unwrap();

        let bundle = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "source_type": "audio",
                "source_input": audio_file.to_string_lossy(),
                "spoken_language": "it",
                "stt_model": "nvidia/parakeet-tdt-0.6b-v3",
                "clean_transcript": false,
                "summarize_sections": false,
                "sync_for_test": true
            })),
        )
        .await
        .unwrap();

        assert_eq!(bundle["project"]["status"], "ready");
        let sentences = bundle["sentences"].as_array().unwrap();
        assert_eq!(sentences.len(), 2);
        assert!(sentences[1]["end_sec"].as_f64().unwrap() >= 1.8);

        let _ = std::fs::remove_dir_all(&dir);
    }

    fn compile_test_helper_bin(dir: &Path, stem: &str, rust_src: &str) -> PathBuf {
        let rs_path = dir.join(format!("{stem}.rs"));
        let bin_name = if cfg!(windows) {
            format!("{stem}.exe")
        } else {
            stem.to_string()
        };
        let bin_path = dir.join(bin_name);
        std::fs::write(&rs_path, rust_src.as_bytes()).unwrap();
        let rustc = std::env::var("RUSTC").unwrap_or_else(|_| "rustc".to_string());
        let status = StdCommand::new(rustc)
            .arg(&rs_path)
            .arg("-o")
            .arg(&bin_path)
            .status()
            .expect("Failed to invoke rustc for test helper binary");
        assert!(status.success(), "rustc failed compiling test helper {stem}");
        bin_path
    }

    fn create_mock_ytdlp_binary(dir: &Path, seed_video: &Path, title: &str) -> PathBuf {
        let info_json = serde_json::to_string(&json!({ "title": title })).unwrap();
        let src = format!(
            r#"use std::{{env, fs}};
fn main() {{
    let args: Vec<String> = env::args().skip(1).collect();
    if args.first().map(|s| s.as_str()) == Some("--version") {{
        println!("mock-ytdlp");
        return;
    }}
    let mut out_tpl = String::new();
    let mut i = 0;
    while i < args.len() {{
        if args[i] == "-o" && i + 1 < args.len() {{
            out_tpl = args[i + 1].clone();
            i += 2;
        }} else {{
            i += 1;
        }}
    }}
    let dest_mp4 = out_tpl.replace("%(ext)s", "mp4");
    let dest_info = out_tpl.replace("%(ext)s", "info.json");
    fs::copy({seed:?}, &dest_mp4).expect("mock copy mp4");
    fs::write(&dest_info, {info:?}.as_bytes()).expect("mock write info.json");
}}
"#,
            seed = seed_video.to_string_lossy().to_string(),
            info = info_json,
        );
        compile_test_helper_bin(dir, "mock_ytdlp_bin", &src)
    }

    fn create_slow_ytdlp_binary(dir: &Path) -> PathBuf {
        let src = r#"use std::{thread, time::Duration};
fn main() {
    thread::sleep(Duration::from_secs(30));
}
"#;
        compile_test_helper_bin(dir, "slow_ytdlp_bin", src)
    }

    #[tokio::test]
    async fn test_end_to_end_youtube_chunking_cleaning_summarization_editing_range_streaming_and_exports() {
        let dir = create_temp_dir("e2e_full");
        let seed_video = dir.join("seed_lecture.mp4");
        // 16s video with chunk threshold set to 10s -> genuinely splits into 2 chunks ([0..10s] and [10..16s])!
        generate_sample_video_mp4(&seed_video, 16.0, true);

        // Create a cross-platform mock executable `yt-dlp` script that copies `seed_video` and writes `.info.json`
        let mock_ytdlp =
            create_mock_ytdlp_binary(&dir, &seed_video, "Lezione Termodinamica — Prof. Rossi");

        let (mock_base_url, recorded) = spawn_mock_ai_gateway(false, false).await;
        let mut state = AppState::new(Some(dir.join("data"))).unwrap();
        state.media_bins.yt_dlp = mock_ytdlp.to_string_lossy().to_string();
        state.audio_chunk_max_secs = 10.0; // Force 2-chunk splitting on 16s lecture
        state
            .crypto
            .set_session_key_for_provider(Some("openrouter"), "sk-or-e2e-key")
            .unwrap();

        let _ = dispatch_api_request(
            &state,
            "PUT",
            "/api/settings",
            Some(json!({
                "stt_base_url": mock_base_url,
                "llm_base_url": mock_base_url,
            })),
        )
        .await
        .unwrap();

        let bundle = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "source_type": "youtube",
                "source_input": "https://www.youtube.com/watch?v=abc123italian",
                "spoken_language": "it",
                "stt_model": "microsoft/mai-transcribe-2.5",
                "llm_model": "google/gemini-2.5-flash",
                "clean_transcript": true,
                "summarize_sections": true,
                "min_section_seconds": 90,
                "sync_for_test": true
            })),
        )
        .await
        .unwrap();

        let project_id = bundle["project"]["id"].as_i64().unwrap();
        assert_eq!(
            bundle["project"]["title"],
            "Lezione Termodinamica — Prof. Rossi"
        );
        assert_eq!(bundle["project"]["media_kind"], "video");

        // 2 chunks * 2 sentences per chunk = 4 aligned sentences; chunk 2 offset >= 10.0s!
        let sentences = bundle["sentences"].as_array().unwrap();
        assert_eq!(sentences.len(), 4);
        assert!(
            !sentences[0]["text"].as_str().unwrap().contains(" ehm "),
            "LLM cleanup should have removed spoken filler 'ehm'"
        );
        assert!(
            sentences[2]["start_sec"].as_f64().unwrap() >= 10.0,
            "Second chunk sentence must be offset by >= 10.0s"
        );

        let sections = bundle["sections"].as_array().unwrap();
        assert_eq!(sections.len(), 1);
        assert!(sections[0]["title"]
            .as_str()
            .unwrap()
            .contains("Entropia"));

        // Verify wire calls: 2 STT chunk calls + 1 LLM cleanup call + 1 LLM summary call = 4 calls, all Italian!
        {
            let calls = recorded.lock().unwrap();
            assert_eq!(calls.len(), 4);
            assert!(calls.iter().all(|c| c.language == "it"));
        }

        // Test inline editing of Sentence & Section Summary + preservation across re-summarization!
        let first_sid = sentences[0]["id"].as_i64().unwrap();
        let edit_s_res = dispatch_api_request(
            &state,
            "PUT",
            &format!("/api/projects/{project_id}/sentences/{first_sid}"),
            Some(json!({ "text": "Buongiorno a **tutti** gli studenti di `Fisica Tecnica`!" })),
        )
        .await
        .unwrap();
        assert_eq!(edit_s_res["sentence"]["is_edited"], true);

        // Re-running on-demand Clean & Summarize MUST NOT overwrite user-edited sentence!
        let rerun_bundle = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{project_id}/summarize"),
            Some(json!({
                "clean_transcript": true,
                "summarize_sections": true,
                "min_section_seconds": 120
            })),
        )
        .await
        .unwrap();
        assert_eq!(
            rerun_bundle["sentences"][0]["text"],
            "Buongiorno a **tutti** gli studenti di `Fisica Tecnica`!"
        );

        let first_sec_id = rerun_bundle["sections"][0]["id"].as_i64().unwrap();
        let edit_sec_res = dispatch_api_request(
            &state,
            "PUT",
            &format!("/api/projects/{project_id}/sections/{first_sec_id}"),
            Some(json!({
                "title": "1. Slide 1–2: Primo Principio & Sistemi Isolati",
                "markdown_text": "- **Formula chiave**: `dU = Q - L`\n- Conservazione dell'energia"
            })),
        )
        .await
        .unwrap();
        assert_eq!(edit_sec_res["section"]["is_edited"], true);

        // Test Exports: Transcript (.md, .txt, .srt), Summary (.md), and Video Frame as PNG (mid & end-of-video boundary!)
        let srt_export = dispatch_api_request(
            &state,
            "GET",
            &format!("/api/projects/{project_id}/export/transcript?format=srt"),
            None,
        )
        .await
        .unwrap();
        assert!(srt_export["content"].as_str().unwrap().contains("-->"));
        assert!(srt_export["content"]
            .as_str()
            .unwrap()
            .contains("Buongiorno a tutti gli studenti"));

        let saved_md_path = dir.join("custom_exports").join("trascrizione.md");
        let save_tr_res = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{project_id}/export/transcript-file"),
            Some(json!({ "format": "md", "path": saved_md_path.to_string_lossy() })),
        )
        .await
        .unwrap();
        assert_eq!(save_tr_res["saved"], true);
        let disk_md = std::fs::read_to_string(&saved_md_path).unwrap();
        assert!(disk_md.contains("**tutti**"));

        let saved_sum_path = dir.join("custom_exports").join("riassunto.md");
        let save_sum_res = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{project_id}/export/summary-file"),
            Some(json!({ "format": "md", "path": saved_sum_path.to_string_lossy() })),
        )
        .await
        .unwrap();
        assert_eq!(save_sum_res["saved"], true);
        let disk_sum = std::fs::read_to_string(&saved_sum_path).unwrap();
        assert!(disk_sum.contains("dU = Q - L"));

        // Export video frame PNG at t = 1.2s AND boundary t = 999.0s (past end of video!)
        for ts in [1.2_f64, 999.0_f64] {
            let frame_res = dispatch_api_request(
                &state,
                "POST",
                &format!("/api/projects/{project_id}/export/frame"),
                Some(json!({ "timestamp_sec": ts })),
            )
            .await
            .unwrap();
            assert_eq!(frame_res["saved"], true);
            let png_path = PathBuf::from(frame_res["path"].as_str().unwrap());
            let png_bytes = std::fs::read(&png_path).unwrap();
            assert!(
                png_bytes.starts_with(b"\x89PNG\r\n\x1a\n") && png_bytes.len() > 100,
                "Exported frame at ts={ts} must be a valid non-empty PNG"
            );
        }

        // Test HTTP 206 Byte-Range Media Streaming & Streaming File Upload through real Axum server
        let (listener, port) = bind_loopback_listener(0).await.unwrap();
        let router = build_axum_router(state.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let range_resp = client
            .get(format!("http://127.0.0.1:{port}/api/projects/{project_id}/media"))
            .header("Range", "bytes=0-255")
            .send()
            .await
            .unwrap();
        assert_eq!(range_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            range_resp
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .unwrap(),
            "*"
        );
        let partial_bytes = range_resp.bytes().await.unwrap();
        assert_eq!(partial_bytes.len(), 256);

        // Streaming upload endpoint: non-empty succeeds, empty 0-byte upload returns 400
        let empty_up = client
            .post(format!("http://127.0.0.1:{port}/api/upload-media?filename=empty.mp3"))
            .body(Vec::<u8>::new())
            .send()
            .await
            .unwrap();
        assert_eq!(empty_up.status(), StatusCode::BAD_REQUEST);

        let raw_video_bytes = std::fs::read(&seed_video).unwrap();
        let ok_up = client
            .post(format!("http://127.0.0.1:{port}/api/upload-media?filename=lezione_caricata.mp4"))
            .body(raw_video_bytes.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(ok_up.status(), StatusCode::OK);
        let up_json: Value = ok_up.json().await.unwrap();
        assert_eq!(up_json["bytes"].as_u64().unwrap(), raw_video_bytes.len() as u64);
        assert!(PathBuf::from(up_json["path"].as_str().unwrap()).is_file());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_multi_tabs_and_edge_cases_silent_video_empty_speech_and_cancellation() {
        let dir = create_temp_dir("edge_cases");
        let audio_file = dir.join("short.wav");
        generate_sample_audio_wav(&audio_file, 1.0);
        let video_no_audio = dir.join("silent_screen_capture.mp4");
        generate_sample_video_mp4(&video_no_audio, 1.0, false);

        let (mock_empty_url, _) = spawn_mock_ai_gateway(false, true).await;
        let state = AppState::new(Some(dir.join("data"))).unwrap();
        assert_eq!(
            state
                .db
                .get_setting("default_min_section_seconds")
                .unwrap()
                .as_deref(),
            Some("120"),
            "Seeded default_min_section_seconds must match UI default option 120"
        );
        state
            .crypto
            .set_session_key_for_provider(Some("openrouter"), "sk-or-edge")
            .unwrap();
        let _ = dispatch_api_request(
            &state,
            "PUT",
            "/api/settings",
            Some(json!({ "stt_base_url": mock_empty_url, "llm_base_url": mock_empty_url })),
        )
        .await
        .unwrap();

        // Edge case 1: Video without an audio track is rejected with a clear diagnostic
        let no_audio_err = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "source_type": "video",
                "source_input": video_no_audio.to_string_lossy(),
                "spoken_language": "it",
                "sync_for_test": true
            })),
        )
        .await
        .unwrap_err();
        assert!(
            no_audio_err.1.contains("does not contain an audio stream"),
            "Unexpected error: {}",
            no_audio_err.1
        );
        // Clean up the failed project tab before testing Tab A & Tab B multi-tab state
        let failed_list = state.db.list_projects(true).unwrap();
        assert_eq!(failed_list.len(), 1);
        assert_eq!(failed_list[0].status, "error");
        let _ = dispatch_api_request(
            &state,
            "DELETE",
            &format!("/api/projects/{}", failed_list[0].id),
            None,
        )
        .await
        .unwrap();

        // Edge case 2: Silent audio returning 0 words/sentences completes gracefully without crashing
        let silent_bundle = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "title": "Tab A — Registrazione Silenziosa",
                "source_type": "audio",
                "source_input": audio_file.to_string_lossy(),
                "spoken_language": "it",
                "clean_transcript": true,
                "summarize_sections": true,
                "sync_for_test": true
            })),
        )
        .await
        .unwrap();
        let tab_a_id = silent_bundle["project"]["id"].as_i64().unwrap();
        assert_eq!(silent_bundle["project"]["status"], "ready");
        assert_eq!(silent_bundle["sentences"].as_array().unwrap().len(), 0);
        assert_eq!(silent_bundle["sections"].as_array().unwrap().len(), 0);

        // Audio-only project must reject video frame PNG export cleanly
        let frame_err = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{tab_a_id}/export/frame"),
            Some(json!({ "timestamp_sec": 0.5 })),
        )
        .await
        .unwrap_err();
        assert_eq!(frame_err.0, 400);

        // Multi-tabs: create Tab B, close Tab A, verify open_only=1 vs all projects, reopen Tab A, delete Tab B
        let tab_b_bundle = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "title": "Tab B — Seconda Lezione",
                "source_type": "audio",
                "source_input": audio_file.to_string_lossy(),
                "spoken_language": "it",
                "sync_for_test": true
            })),
        )
        .await
        .unwrap();
        let tab_b_id = tab_b_bundle["project"]["id"].as_i64().unwrap();
        let tab_b_uid = tab_b_bundle["project"]["project_uid"]
            .as_str()
            .unwrap()
            .to_string();

        // Close Tab A (keeps it in library)
        let _ = dispatch_api_request(
            &state,
            "PUT",
            &format!("/api/projects/{tab_a_id}"),
            Some(json!({ "tab_open": false, "last_playback_sec": 12.5 })),
        )
        .await
        .unwrap();

        let open_tabs = dispatch_api_request(&state, "GET", "/api/projects?open_only=1", None)
            .await
            .unwrap();
        assert_eq!(open_tabs["projects"].as_array().unwrap().len(), 1);
        assert_eq!(open_tabs["projects"][0]["id"], tab_b_id);

        // Delete Tab B permanently and verify its media directory is removed
        assert!(state.media_dir_for_project(&tab_b_uid).exists());
        let _ = dispatch_api_request(
            &state,
            "DELETE",
            &format!("/api/projects/{tab_b_id}"),
            None,
        )
        .await
        .unwrap();
        assert!(!state.media_dir_for_project(&tab_b_uid).exists());

        // Edge case 3: Mid-pipeline cancellation kills slow child `yt-dlp` process immediately
        let slow_ytdlp = create_slow_ytdlp_binary(&dir);
        let mut cancel_state = state.clone();
        cancel_state.media_bins.yt_dlp = slow_ytdlp.to_string_lossy().to_string();

        let async_proj = dispatch_api_request(
            &cancel_state,
            "POST",
            "/api/projects",
            Some(json!({
                "title": "Slow YouTube Download",
                "source_type": "youtube",
                "source_input": "https://youtu.be/dQw4w9WgXcQ",
                "spoken_language": "it"
            })),
        )
        .await
        .unwrap();
        let cancel_pid = async_proj["project"]["id"].as_i64().unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;

        let cancel_res = dispatch_api_request(
            &cancel_state,
            "POST",
            &format!("/api/projects/{cancel_pid}/cancel"),
            None,
        )
        .await
        .unwrap();
        assert_eq!(cancel_res["cancelled"], true);
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let after_cancel = cancel_state.db.get_project(cancel_pid).unwrap().unwrap();
        assert_eq!(after_cancel.status, "cancelled");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_per_provider_url_and_key_isolation_uploaded_file_cleanup_and_llm_cancellation() {
        let dir = create_temp_dir("isolation_and_cancel");
        let audio_file = dir.join("lezione_breve.wav");
        generate_sample_audio_wav(&audio_file, 1.2);

        let state = AppState::new(Some(dir.join("data"))).unwrap();
        assert_eq!(
            state
                .db
                .get_setting("default_min_section_seconds")
                .unwrap()
                .as_deref(),
            Some("120"),
            "Seeded default_min_section_seconds must match UI default option 120"
        );
        state.crypto.lock();

        // 1. Key isolation: setting ONLY an `openrouter` key must NOT pretend `elevenlabs` or `groq` is unlocked
        state
            .crypto
            .set_session_key_for_provider(Some("openrouter"), "sk-or-only-key-12345")
            .unwrap();
        assert!(state.crypto.is_unlocked_for_provider("openrouter"));
        assert!(state.crypto.is_unlocked_for_provider("custom"));
        assert!(!state.crypto.is_unlocked_for_provider("elevenlabs"));
        assert!(!state.crypto.is_unlocked_for_provider("groq"));

        // Reject creating an `elevenlabs` project when only `openrouter` has a key
        let missing_el_key = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "source_type": "audio",
                "source_input": audio_file.to_string_lossy(),
                "stt_provider": "elevenlabs",
                "stt_model": "elevenlabs/scribe-v2",
                "spoken_language": "it",
                "sync_for_test": true
            })),
        )
        .await
        .unwrap_err();
        assert_eq!(missing_el_key.0, 401);

        // 2. Per-provider URL isolation across TWO separate mock gateways (`openrouter` vs `elevenlabs`)
        let (mock_or_url, rec_or) = spawn_mock_ai_gateway(false, false).await;
        let (mock_el_url, rec_el) = spawn_mock_ai_gateway(false, false).await;
        state
            .crypto
            .set_session_key_for_provider(Some("elevenlabs"), "el-dedicated-key-999")
            .unwrap();

        // User configures OpenRouter URL, then switches Auth dialog to ElevenLabs URL
        let _ = dispatch_api_request(
            &state,
            "PUT",
            "/api/settings",
            Some(json!({
                "stt_provider": "openrouter",
                "stt_base_url": mock_or_url,
                "llm_base_url": mock_or_url,
            })),
        )
        .await
        .unwrap();
        let _ = dispatch_api_request(
            &state,
            "PUT",
            "/api/settings",
            Some(json!({
                "stt_provider": "elevenlabs",
                "stt_base_url": mock_el_url,
                "llm_base_url": mock_or_url,
            })),
        )
        .await
        .unwrap();

        // Tab 1 uses `openrouter` even though `elevenlabs` was the most recently selected provider!
        let or_proj = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "title": "Tab OpenRouter",
                "source_type": "audio",
                "source_input": audio_file.to_string_lossy(),
                "stt_provider": "openrouter",
                "stt_model": "openai/whisper-large-v3-turbo",
                "spoken_language": "it",
                "clean_transcript": false,
                "summarize_sections": false,
                "sync_for_test": true
            })),
        )
        .await
        .unwrap();
        assert_eq!(or_proj["project"]["status"], "ready");

        // Tab 2 uses `elevenlabs`
        let el_proj = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "title": "Tab ElevenLabs",
                "source_type": "audio",
                "source_input": audio_file.to_string_lossy(),
                "stt_provider": "elevenlabs",
                "stt_model": "elevenlabs/scribe-v2",
                "spoken_language": "it",
                "clean_transcript": false,
                "summarize_sections": false,
                "sync_for_test": true
            })),
        )
        .await
        .unwrap();
        assert_eq!(el_proj["project"]["status"], "ready");

        assert_eq!(rec_or.lock().unwrap().len(), 1);
        assert_eq!(rec_el.lock().unwrap().len(), 1);
        assert_eq!(rec_el.lock().unwrap()[0].endpoint, "/v1/speech-to-text");

        // 3. Uploaded file inside `media/uploads/` is deleted when its project is deleted
        let uploads_dir = state.data_dir.join("media").join("uploads");
        std::fs::create_dir_all(&uploads_dir).unwrap();
        let uploaded_copy = uploads_dir.join("deadbeef_upload.wav");
        std::fs::copy(&audio_file, &uploaded_copy).unwrap();
        assert!(uploaded_copy.is_file());

        let up_bundle = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "title": "Uploaded Lecture",
                "source_type": "audio",
                "source_input": uploaded_copy.to_string_lossy(),
                "stt_provider": "openrouter",
                "stt_model": "openai/whisper-large-v3-turbo",
                "spoken_language": "it",
                "clean_transcript": false,
                "summarize_sections": false,
                "sync_for_test": true
            })),
        )
        .await
        .unwrap();
        let up_pid = up_bundle["project"]["id"].as_i64().unwrap();
        let _ = dispatch_api_request(
            &state,
            "DELETE",
            &format!("/api/projects/{up_pid}"),
            None,
        )
        .await
        .unwrap();
        assert!(
            !uploaded_copy.exists(),
            "Deleting project must remove unreferenced uploaded file in media/uploads/"
        );

        // 4. Mid-LLM cancellation + JSON->multipart fallback on HTTP 422 `"Field required: 'file'"`
        let llm_calls = Arc::new(AtomicUsize::new(0));
        let llm_calls_cl = llm_calls.clone();
        let custom_router = Router::new()
            .route(
                "/v1/audio/transcriptions",
                post(move |headers: HeaderMap, _body: Bytes| async move {
                    let ct = headers
                        .get(header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if ct.contains("application/json") {
                        return (
                            StatusCode::UNPROCESSABLE_ENTITY,
                            [(header::CONTENT_TYPE, "application/json")],
                            r#"{"detail":"Field required: 'file'"}"#.to_string(),
                        )
                            .into_response();
                    }
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "application/json")],
                        r#"{"text":"Prima frase della lezione. Seconda frase importante."}"#.to_string(),
                    )
                        .into_response()
                }),
            )
            .route(
                "/v1/chat/completions",
                post(move || {
                    let counter = llm_calls_cl.clone();
                    async move {
                        counter.fetch_add(1, Ordering::SeqCst);
                        tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "application/json")],
                            r#"{"choices":[{"message":{"content":"{\"sentences\":[]}"}}]}"#,
                        )
                            .into_response()
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, custom_router).await;
        });
        let slow_llm_url = format!("http://127.0.0.1:{port}/v1");

        let _ = dispatch_api_request(
            &state,
            "PUT",
            "/api/settings",
            Some(json!({
                "stt_provider": "openrouter",
                "stt_base_url": slow_llm_url,
                "llm_base_url": slow_llm_url,
            })),
        )
        .await
        .unwrap();

        let started = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "title": "Cancel During LLM Cleanup",
                "source_type": "audio",
                "source_input": audio_file.to_string_lossy(),
                "stt_provider": "openrouter",
                "stt_model": "nvidia/parakeet-tdt-0.6b-v3",
                "spoken_language": "it",
                "clean_transcript": true,
                "summarize_sections": true
            })),
        )
        .await
        .unwrap();
        let llm_cancel_pid = started["project"]["id"].as_i64().unwrap();

        // Wait until STT completes (via multipart fallback!) and LLM cleanup request starts
        for _ in 0..40 {
            if llm_calls.load(Ordering::SeqCst) >= 1 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert_eq!(
            llm_calls.load(Ordering::SeqCst),
            1,
            "Expected STT JSON->multipart fallback to succeed and enter LLM cleanup"
        );

        let _ = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{llm_cancel_pid}/cancel"),
            None,
        )
        .await
        .unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(350)).await;

        let cancelled_rec = state.db.get_project(llm_cancel_pid).unwrap().unwrap();
        assert_eq!(
            cancelled_rec.status, "cancelled",
            "Cancelling during LLM cleanup must keep status='cancelled' and NOT proceed to summarization"
        );
        assert_eq!(
            llm_calls.load(Ordering::SeqCst),
            1,
            "Cancelling during cleanup must NOT fire summarization LLM call"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_legacy_105_seed_upgrade_cancel_immediate_retry_and_processing_guards() {
        let dir = create_temp_dir("cancel_retry_race");
        let data_dir = dir.join("data");
        std::fs::create_dir_all(&data_dir).unwrap();

        // 1. Pre-populate SQLite DB with legacy pre-fix `default_min_section_seconds = '105'`
        // and verify `AppState::new` / `Database::new` upgrades it to `'120'`!
        {
            let raw_conn = crate::sqlite_conn::SqliteConn::open(&data_dir.join("lectures.db")).unwrap();
            raw_conn
                .execute_batch(
                    "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                     INSERT INTO settings (key, value) VALUES ('default_min_section_seconds', '105');",
                )
                .unwrap();
        }
        let mut state = AppState::new(Some(data_dir)).unwrap();
        assert_eq!(
            state
                .db
                .get_setting("default_min_section_seconds")
                .unwrap()
                .as_deref(),
            Some("120"),
            "Legacy '105' seed must be upgraded to '120'"
        );

        // 2. Cancel -> immediate Retry (<30ms) race + `/summarize` guard while processing + `/retry` 401 guard
        let slow_ytdlp = create_slow_ytdlp_binary(&dir);
        state.media_bins.yt_dlp = slow_ytdlp.to_string_lossy().to_string();
        state.crypto.lock();
        state
            .crypto
            .set_session_key_for_provider(Some("openrouter"), "sk-or-race-test")
            .unwrap();

        let created = dispatch_api_request(
            &state,
            "POST",
            "/api/projects",
            Some(json!({
                "title": "Cancel Then Immediate Retry",
                "source_type": "youtube",
                "source_input": "https://youtu.be/dQw4w9WgXcQ",
                "spoken_language": "it",
                "min_section_seconds": "60"
            })),
        )
        .await
        .unwrap();
        let pid = created["project"]["id"].as_i64().unwrap();
        assert_eq!(
            created["project"]["min_section_seconds"], 60,
            "String '60' min_section_seconds should parse cleanly to 60"
        );
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;

        // Calling `/summarize` while project is actively processing must return 400 without killing active job
        let sum_while_proc = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{pid}/summarize"),
            Some(json!({ "clean_transcript": false, "summarize_sections": true })),
        )
        .await
        .unwrap_err();
        assert_eq!(sum_while_proc.0, 400);
        assert_eq!(
            state.db.get_project(pid).unwrap().unwrap().status,
            "processing"
        );

        // Cancel and IMMEDIATELY (<10ms) Retry, then wait 300ms past the 180ms poll interval:
        // old cancelled task MUST NOT overwrite the newly retried project's status back to 'cancelled'!
        let _ = dispatch_api_request(&state, "POST", &format!("/api/projects/{pid}/cancel"), None)
            .await
            .unwrap();
        let _ = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{pid}/retry"),
            Some(json!({ "min_section_seconds": 180.0 })),
        )
        .await
        .unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(320)).await;
        let after_retry = state.db.get_project(pid).unwrap().unwrap();
        assert_eq!(
            after_retry.status, "processing",
            "Old cancelled task clobbered the immediately retried project!"
        );
        assert_eq!(after_retry.min_section_seconds, 180);

        // Cancel again, lock keys, and verify `/retry` rejects with HTTP 401 when provider key is locked
        let _ = dispatch_api_request(&state, "POST", &format!("/api/projects/{pid}/cancel"), None)
            .await
            .unwrap();
        state.crypto.lock();
        let locked_retry = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{pid}/retry"),
            Some(json!({})),
        )
        .await
        .unwrap_err();
        assert_eq!(locked_retry.0, 401);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_multi_key_merge_wrong_password_guard_change_password_and_options_delete() {
        let dir = create_temp_dir("multi_key_and_pw_change");
        let state = AppState::new(Some(dir.join("data"))).unwrap();
        state.crypto.lock();

        // 1. Start with session-only keys for OpenRouter & Groq, test single session key removal
        let s1 = dispatch_api_request(
            &state,
            "POST",
            "/api/auth/save",
            Some(json!({
                "provider_id": "openrouter",
                "api_key": "sk-or-v1-primary-lecture-key-1111",
                "session_only": true
            })),
        )
        .await
        .unwrap();
        assert_eq!(s1["any_unlocked"], true);
        assert_eq!(s1["has_saved_key"], false);

        let _ = dispatch_api_request(
            &state,
            "POST",
            "/api/auth/save",
            Some(json!({
                "provider_id": "groq",
                "api_key": "gsk_temp_session_key_2222",
                "session_only": true
            })),
        )
        .await
        .unwrap();

        let after_rm_groq = dispatch_api_request(
            &state,
            "POST",
            "/api/auth/delete",
            Some(json!({ "provider_id": "groq" })),
        )
        .await
        .unwrap();
        assert_eq!(
            after_rm_groq["unlocked_providers"],
            json!(["openrouter"]),
            "Removing groq session key must preserve openrouter session key"
        );

        // 2. Encrypt active session key(s) onto disk using change_password_with_iterations
        state
            .crypto
            .change_password_with_iterations(None, "pw-alpha-111", 2_000)
            .unwrap();
        assert!(state.crypto.has_saved_key());
        assert!(state.crypto.is_disk_unlocked());
        assert_eq!(state.crypto.stored_providers_on_disk(), vec!["openrouter"]);

        // 3. Lock vault; adding ElevenLabs with a WRONG password must fail (HTTP 401 / DecryptionError)
        // and MUST NOT overwrite or destroy the existing OpenRouter key on disk!
        state.crypto.lock();
        assert!(!state.crypto.is_any_unlocked());
        assert!(!state.crypto.is_disk_unlocked());
        assert_eq!(
            state.crypto.stored_providers_on_disk(),
            vec!["openrouter"],
            "Stored provider metadata must remain readable while locked"
        );

        let bad_add = state.crypto.save_api_key_with_options(
            Some("elevenlabs"),
            "el-scribe-v2-key-3333333",
            "wrong-vault-password",
            false,
            2_000,
        );
        assert!(
            matches!(bad_add, Err(CryptoError::DecryptionError(_))),
            "Mismatched vault password when adding a second key must be rejected"
        );

        // Adding ElevenLabs while locked WITH the matching password merges BOTH keys cleanly!
        state
            .crypto
            .save_api_key_with_options(
                Some("elevenlabs"),
                "el-scribe-v2-key-3333333",
                "pw-alpha-111",
                false,
                2_000,
            )
            .unwrap();
        assert_eq!(
            state.crypto.stored_providers_on_disk(),
            vec!["elevenlabs", "openrouter"]
        );
        assert_eq!(
            state.crypto.get_api_key_for_provider("openrouter").as_deref(),
            Some("sk-or-v1-primary-lecture-key-1111"),
            "Primary OpenRouter key must be preserved after adding ElevenLabs while locked"
        );
        assert_eq!(
            state.crypto.get_api_key_for_provider("elevenlabs").as_deref(),
            Some("el-scribe-v2-key-3333333")
        );

        // 4. Change encryption password (reject empty new password & wrong current password; succeed with right current password)
        state.crypto.lock();
        assert!(state
            .crypto
            .change_password_with_iterations(Some("pw-alpha-111"), "", 2_000)
            .is_err());
        assert!(matches!(
            state
                .crypto
                .change_password_with_iterations(Some("wrong-old"), "pw-beta-222", 2_000),
            Err(CryptoError::DecryptionError(_))
        ));
        state
            .crypto
            .change_password_with_iterations(Some("pw-alpha-111"), "pw-beta-222", 2_000)
            .unwrap();

        // Lock and verify old password fails while new password unlocks BOTH OpenRouter and ElevenLabs
        state.crypto.lock();
        let old_unlock = dispatch_api_request(
            &state,
            "POST",
            "/api/auth/unlock",
            Some(json!({ "password": "pw-alpha-111" })),
        )
        .await;
        assert_eq!(old_unlock.unwrap_err().0, 401);

        let new_unlock = dispatch_api_request(
            &state,
            "POST",
            "/api/auth/unlock",
            Some(json!({ "password": "pw-beta-222" })),
        )
        .await
        .unwrap();
        assert_eq!(new_unlock["is_unlocked"], true);
        assert_eq!(new_unlock["disk_unlocked"], true);
        assert_eq!(
            new_unlock["unlocked_providers"],
            json!(["elevenlabs", "openrouter"])
        );
        assert_eq!(new_unlock["unlocked_keys"].as_array().unwrap().len(), 2);

        // 5. Delete stored keys via `/api/auth/delete` (as triggered from Options)
        let deleted_status = dispatch_api_request(&state, "POST", "/api/auth/delete", Some(json!({})))
            .await
            .unwrap();
        assert_eq!(deleted_status["has_saved_key"], false);
        assert_eq!(deleted_status["any_unlocked"], false);
        assert_eq!(deleted_status["is_unlocked"], false);
        assert!(!state.crypto.get_secret_path().exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_session_key_isolation_unlocked_vault_add_single_key_delete_and_concurrency() {
        let dir = create_temp_dir("session_isolation_single_delete");
        let state = AppState::new(Some(dir.join("data"))).unwrap();
        state.crypto.lock();

        // 1. Save a session-only key for Groq ("don't save on disk"), then save an encrypted OpenRouter key to disk.
        // Groq MUST stay strictly in RAM (`session_providers`) and MUST NOT leak into `secrets.enc`!
        let _ = dispatch_api_request(
            &state,
            "POST",
            "/api/auth/save",
            Some(json!({
                "provider_id": "groq",
                "api_key": "gsk_strictly_volatile_session_key_9999",
                "session_only": true
            })),
        )
        .await
        .unwrap();

        state
            .crypto
            .save_api_key_with_iterations(
                Some("openrouter"),
                "sk-or-v1-disk-persisted-key-1111",
                "vault-pw-1",
                2_000,
            )
            .unwrap();

        assert_eq!(
            state.crypto.stored_providers_on_disk(),
            vec!["openrouter"],
            "Volatile session-only key for groq must NEVER be written to secrets.enc"
        );
        assert_eq!(state.crypto.list_session_providers(), vec!["groq"]);
        assert_eq!(
            state.crypto.list_unlocked_providers(),
            vec!["groq", "openrouter"]
        );

        // 2. While secrets.enc is ALREADY unlocked, adding ElevenLabs with empty password (`""`)
        // saves directly into secrets.enc without re-prompting for password and still keeps Groq RAM-only!
        let after_unlocked_add = dispatch_api_request(
            &state,
            "POST",
            "/api/auth/save",
            Some(json!({
                "provider_id": "elevenlabs",
                "api_key": "el-added-while-unlocked-2222",
                "password": "",
                "session_only": false
            })),
        )
        .await
        .unwrap();
        assert_eq!(
            after_unlocked_add["stored_providers"],
            json!(["elevenlabs", "openrouter"])
        );
        assert_eq!(after_unlocked_add["session_providers"], json!(["groq"]));

        // Rotating password while Groq is in session RAM must also NEVER persist Groq to disk
        state
            .crypto
            .change_password_with_iterations(Some("vault-pw-1"), "vault-pw-2", 2_000)
            .unwrap();
        state.crypto.lock();
        state.crypto.unlock_api_key("vault-pw-2").unwrap();
        assert_eq!(
            state.crypto.list_unlocked_providers(),
            vec!["elevenlabs", "openrouter"],
            "After lock + unlock, volatile groq session key must be gone while both disk keys remain"
        );

        // 3. Remove a SINGLE stored provider (`elevenlabs`) from unlocked `secrets.enc`, lock & re-unlock to prove persistence
        let after_single_rm = dispatch_api_request(
            &state,
            "POST",
            "/api/auth/delete",
            Some(json!({ "provider_id": "elevenlabs" })),
        )
        .await
        .unwrap();
        assert_eq!(after_single_rm["has_saved_key"], true);
        assert_eq!(after_single_rm["stored_providers"], json!(["openrouter"]));
        assert_eq!(after_single_rm["unlocked_providers"], json!(["openrouter"]));

        state.crypto.lock();
        // Attempting single-provider removal on a disk-stored key while LOCKED must fail with 401
        let rm_while_locked = dispatch_api_request(
            &state,
            "POST",
            "/api/auth/delete",
            Some(json!({ "provider_id": "openrouter" })),
        )
        .await
        .unwrap_err();
        assert_eq!(rm_while_locked.0, 401);

        state.crypto.unlock_api_key("vault-pw-2").unwrap();
        assert_eq!(
            state.crypto.list_unlocked_providers(),
            vec!["openrouter"],
            "Removed elevenlabs key must stay removed after locking and unlocking secrets.enc"
        );

        // Removing the LAST stored key via provider_id deletes secrets.enc cleanly
        let after_last_rm = dispatch_api_request(
            &state,
            "POST",
            "/api/auth/delete",
            Some(json!({ "provider_id": "openrouter" })),
        )
        .await
        .unwrap();
        assert_eq!(after_last_rm["has_saved_key"], false);
        assert_eq!(after_last_rm["any_unlocked"], false);
        assert!(!state.crypto.get_secret_path().exists());

        // 4. Concurrent writes across tasks must serialize cleanly without `.tmp` collisions or lost providers
        let c1 = state.crypto.clone();
        let c2 = state.crypto.clone();
        let c3 = state.crypto.clone();
        c1.save_api_key_with_iterations(Some("openrouter"), "sk-or-concurrent-1111111", "conc-pw", 2_000)
            .unwrap();
        let (r2, r3) = tokio::join!(
            tokio::task::spawn_blocking(move || {
                c2.save_api_key_with_iterations(Some("elevenlabs"), "el-concurrent-2222222", "conc-pw", 2_000)
            }),
            tokio::task::spawn_blocking(move || {
                c3.save_api_key_with_iterations(Some("openai"), "sk-oa-concurrent-3333333", "conc-pw", 2_000)
            }),
        );
        r2.unwrap().unwrap();
        r3.unwrap().unwrap();
        state.crypto.lock();
        state.crypto.unlock_api_key("conc-pw").unwrap();
        assert_eq!(
            state.crypto.list_unlocked_providers(),
            vec!["elevenlabs", "openai", "openrouter"],
            "Concurrent key saves must serialize without losing any provider or failing fs::rename"
        );

        // 5. Corrupted secrets.enc recovery via `/api/auth/delete`
        std::fs::write(state.crypto.get_secret_path(), b"{invalid-json-corrupted").unwrap();
        state.crypto.lock();
        let corrupted_unlock = dispatch_api_request(
            &state,
            "POST",
            "/api/auth/unlock",
            Some(json!({ "password": "conc-pw" })),
        )
        .await
        .unwrap_err();
        assert_eq!(corrupted_unlock.0, 401);

        let recovered = dispatch_api_request(&state, "POST", "/api/auth/delete", Some(json!({})))
            .await
            .unwrap();
        assert_eq!(recovered["has_saved_key"], false);
        assert!(!state.crypto.get_secret_path().exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_bootstrap_and_requirements_detect_missing_ffmpeg() {
        let dir = create_temp_dir("requirements_check");
        let mut state = AppState::new(Some(dir.clone())).expect("init app state");

        // Default environment has ffmpeg & ffprobe installed
        let boot_ok = dispatch_api_request(&state, "GET", "/api/bootstrap", None)
            .await
            .unwrap();
        assert_eq!(boot_ok["requirements"]["ffmpeg_ok"], true);
        assert_eq!(boot_ok["requirements"]["ffprobe_ok"], true);

        // Point ffmpeg & ffprobe to non-existent paths -> must report false immediately on open & recheck
        state.media_bins.ffmpeg = "/nonexistent/path/ffmpeg".to_string();
        state.media_bins.ffprobe = "/nonexistent/path/ffprobe".to_string();

        let boot_missing = dispatch_api_request(&state, "GET", "/api/bootstrap", None)
            .await
            .unwrap();
        assert_eq!(boot_missing["requirements"]["ffmpeg_ok"], false);
        assert_eq!(boot_missing["requirements"]["ffprobe_ok"], false);

        let recheck = dispatch_api_request(&state, "GET", "/api/requirements", None)
            .await
            .unwrap();
        assert_eq!(recheck["requirements"]["ffmpeg_ok"], false);
        assert_eq!(recheck["requirements"]["ffprobe_ok"], false);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_api_block_create_integer_slider_bounds_and_merge_below() {
        let dir = create_temp_dir("api_block_create_merge");
        let state = AppState::new(Some(dir.clone())).expect("init app state");

        let proj = state
            .db
            .create_project(NewProjectParams {
                title: "Meccanica Quantistica".into(),
                source_type: "audio".into(),
                source_input: "/tmp/qm.wav".into(),
                media_kind: "audio".into(),
                spoken_language: "it".into(),
                stt_provider: "openrouter".into(),
                stt_model: "openai/whisper-large-v3-turbo".into(),
                llm_model: "google/gemini-2.5-flash".into(),
                clean_transcript: false,
                summarize_sections: false,
                min_section_seconds: 120,
            })
            .unwrap();
        state
            .db
            .update_project_media_info(proj.id, None, "audio", "/tmp/qm.wav", "/tmp/qm.wav", 180.0)
            .unwrap();
        state
            .db
            .replace_sentences(
                proj.id,
                &[
                    (45.0, 52.0, "Equazione di Schrodinger.".into(), "Equazione di Schrodinger.".into()),
                    (61.0, 70.0, "Operatore Hamiltoniano.".into(), "Operatore Hamiltoniano.".into()),
                ],
            )
            .unwrap();
        let initial = state.db.list_sentences(proj.id).unwrap();
        let s0_id = initial[0].id;

        // Non-integer seconds must be rejected with HTTP 400
        let non_int_err = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{}/sentences", proj.id),
            Some(json!({ "after_sentence_id": s0_id, "start_sec": 48.5 })),
        )
        .await
        .unwrap_err();
        assert_eq!(non_int_err.0, 400);

        // Out-of-bounds integer seconds (45 and 61) must be rejected with HTTP 400
        for invalid_sec in [45, 61] {
            let err = dispatch_api_request(
                &state,
                "POST",
                &format!("/api/projects/{}/sentences", proj.id),
                Some(json!({ "after_sentence_id": s0_id, "start_sec": invalid_sec })),
            )
            .await
            .unwrap_err();
            assert_eq!(err.0, 400);
        }

        // Valid creation between 45s and 1:01 (61s) -> bounds [46, 60]
        let created_res = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{}/sentences", proj.id),
            Some(json!({ "after_sentence_id": s0_id, "start_sec": 46 })),
        )
        .await
        .unwrap();
        assert_eq!(created_res["min_sec"], 46);
        assert_eq!(created_res["max_sec"], 60);
        assert_eq!(created_res["sentence"]["text"], "");
        assert_eq!(created_res["sentence"]["start_sec"], 46.0);
        let new_id = created_res["sentence"]["id"].as_i64().unwrap();

        // Update time slider to 60s (1:00) and set text via PUT
        let updated_res = dispatch_api_request(
            &state,
            "PUT",
            &format!("/api/projects/{}/sentences/{}", proj.id, new_id),
            Some(json!({ "text": "Funzione d'onda normalizzata.", "start_sec": 60 })),
        )
        .await
        .unwrap();
        assert_eq!(updated_res["sentence"]["start_sec"], 60.0);
        assert_eq!(updated_res["sentence"]["text"], "Funzione d'onda normalizzata.");

        // Reject fractional update on PUT
        let frac_put_err = dispatch_api_request(
            &state,
            "PUT",
            &format!("/api/projects/{}/sentences/{}", proj.id, new_id),
            Some(json!({ "text": "Test", "start_sec": 55.25 })),
        )
        .await
        .unwrap_err();
        assert_eq!(frac_put_err.0, 400);

        // Merge s0 with the newly created block below
        let merged_res = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{}/sentences/{}/merge-below", proj.id, s0_id),
            Some(json!({})),
        )
        .await
        .unwrap();
        assert_eq!(merged_res["sentences"].as_array().unwrap().len(), 2);
        assert_eq!(
            merged_res["sentence"]["text"],
            "Equazione di Schrodinger. Funzione d'onda normalizzata."
        );

        // Merge with below WITH atomic slider `start_sec` update (e.g. moving s0 from 45s -> 30s while merging)
        let merged_with_time = dispatch_api_request(
            &state,
            "POST",
            &format!("/api/projects/{}/sentences/{}/merge-below", proj.id, s0_id),
            Some(json!({ "text": " Blocco completo unito.", "start_sec": 30 })),
        )
        .await
        .unwrap();
        assert_eq!(merged_with_time["sentences"].as_array().unwrap().len(), 1);
        assert_eq!(merged_with_time["sentence"]["start_sec"], 30.0);
        assert_eq!(
            merged_with_time["sentence"]["text"],
            "Blocco completo unito. Operatore Hamiltoniano."
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
