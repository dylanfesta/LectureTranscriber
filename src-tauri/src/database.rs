//! SQLite WAL database schema and CRUD operations for LectureTranscriber projects,
//! multi-tabs, synced transcript sentences, and lecture summary sections.

use crate::sqlite_conn::SqliteConn;
use chrono::Utc;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranscriptSentence {
    pub id: i64,
    pub project_id: i64,
    pub seq_index: i64,
    pub start_sec: f64,
    pub end_sec: f64,
    pub raw_text: String,
    pub text: String,
    pub is_edited: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SummarySection {
    pub id: i64,
    pub project_id: i64,
    pub seq_index: i64,
    pub start_sec: f64,
    pub end_sec: f64,
    pub title: String,
    pub markdown_text: String,
    pub is_edited: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectRecord {
    pub id: i64,
    pub project_uid: String,
    pub title: String,
    pub source_type: String,
    pub source_input: String,
    pub media_kind: String,
    pub playback_media_path: String,
    pub extracted_audio_path: String,
    pub duration_sec: f64,
    pub spoken_language: String,
    pub stt_provider: String,
    pub stt_model: String,
    pub llm_model: String,
    pub clean_transcript: bool,
    pub summarize_sections: bool,
    pub min_section_seconds: i64,
    pub status: String,
    pub stage: String,
    pub progress_pct: f64,
    pub status_message: String,
    pub error_message: String,
    pub tab_open: bool,
    pub tab_order: i64,
    pub last_playback_sec: f64,
    pub sentence_count: i64,
    pub section_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct NewProjectParams {
    pub title: String,
    pub source_type: String,
    pub source_input: String,
    pub media_kind: String,
    pub spoken_language: String,
    pub stt_provider: String,
    pub stt_model: String,
    pub llm_model: String,
    pub clean_transcript: bool,
    pub summarize_sections: bool,
    pub min_section_seconds: i64,
}

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<SqliteConn>>,
    db_path: PathBuf,
}

pub fn generate_project_uid() -> String {
    let mut bytes = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

impl Database {
    pub fn new(db_path: &Path) -> Result<Self, String> {
        let conn = SqliteConn::open(db_path)?;
        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
            db_path: db_path.to_path_buf(),
        };
        db.init_schema()?;
        db.seed_default_settings()?;
        db.recover_interrupted_projects()?;
        Ok(db)
    }

    pub fn get_db_path(&self) -> PathBuf {
        self.db_path.clone()
    }

    fn init_schema(&self) -> Result<(), String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_uid TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                source_type TEXT NOT NULL CHECK (source_type IN ('youtube', 'video', 'audio')),
                source_input TEXT NOT NULL DEFAULT '',
                media_kind TEXT NOT NULL DEFAULT 'audio' CHECK (media_kind IN ('video', 'audio')),
                playback_media_path TEXT NOT NULL DEFAULT '',
                extracted_audio_path TEXT NOT NULL DEFAULT '',
                duration_sec REAL NOT NULL DEFAULT 0.0,
                spoken_language TEXT NOT NULL DEFAULT 'it',
                stt_provider TEXT NOT NULL DEFAULT 'openrouter',
                stt_model TEXT NOT NULL DEFAULT 'openai/whisper-large-v3-turbo',
                llm_model TEXT NOT NULL DEFAULT 'google/gemini-2.5-flash',
                clean_transcript INTEGER NOT NULL DEFAULT 1,
                summarize_sections INTEGER NOT NULL DEFAULT 1,
                min_section_seconds INTEGER NOT NULL DEFAULT 120,
                status TEXT NOT NULL DEFAULT 'draft',
                stage TEXT NOT NULL DEFAULT '',
                progress_pct REAL NOT NULL DEFAULT 0.0,
                status_message TEXT NOT NULL DEFAULT '',
                error_message TEXT NOT NULL DEFAULT '',
                tab_open INTEGER NOT NULL DEFAULT 1,
                tab_order INTEGER NOT NULL DEFAULT 0,
                last_playback_sec REAL NOT NULL DEFAULT 0.0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS transcript_sentences (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                seq_index INTEGER NOT NULL,
                start_sec REAL NOT NULL,
                end_sec REAL NOT NULL,
                raw_text TEXT NOT NULL,
                text TEXT NOT NULL,
                is_edited INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_sentences_project_seq
                ON transcript_sentences(project_id, seq_index);

            CREATE TABLE IF NOT EXISTS summary_sections (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                seq_index INTEGER NOT NULL,
                start_sec REAL NOT NULL,
                end_sec REAL NOT NULL,
                title TEXT NOT NULL,
                markdown_text TEXT NOT NULL,
                is_edited INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_sections_project_seq
                ON summary_sections(project_id, seq_index);
            "#,
        )?;
        Ok(())
    }

    fn seed_default_settings(&self) -> Result<(), String> {
        let defaults = [
            ("ui_language", "en"),
            ("default_spoken_language", "it"),
            ("stt_provider", "openrouter"),
            ("stt_base_url", "https://openrouter.ai/api/v1"),
            ("stt_model", "openai/whisper-large-v3-turbo"),
            ("llm_base_url", "https://openrouter.ai/api/v1"),
            ("llm_model", "google/gemini-2.5-flash"),
            ("default_clean_transcript", "true"),
            ("default_summarize_sections", "true"),
            ("default_min_section_seconds", "120"),
            ("youtube_cookies_browser", "auto"),
        ];
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        for (k, v) in defaults {
            guard.execute(
                "INSERT OR IGNORE INTO settings (key, value) VALUES (?1, ?2)",
                &[k.into(), v.into()],
            )?;
        }
        // Upgrade legacy pre-fix 105s seed (which never matched any UI <option>) to 120s (2 min)
        guard.execute(
            "UPDATE settings SET value = '120' WHERE key = 'default_min_section_seconds' AND value = '105'",
            &[],
        )?;
        Ok(())
    }

    fn recover_interrupted_projects(&self) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute(
            "UPDATE projects
             SET status = 'error',
                 error_message = 'Processing was interrupted when the application closed. You can retry anytime.',
                 status_message = 'Interrupted',
                 updated_at = ?1
             WHERE status = 'processing'",
            &[now.into()],
        )?;
        Ok(())
    }

    pub fn get_all_settings(&self) -> Result<HashMap<String, String>, String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        let rows = guard.query_rows("SELECT key, value FROM settings", &[])?;
        let mut map = HashMap::new();
        for r in rows {
            if let (Some(k), Some(v)) = (
                r.get("key").and_then(|v| v.as_str()),
                r.get("value").and_then(|v| v.as_str()),
            ) {
                map.insert(k.to_string(), v.to_string());
            }
        }
        Ok(map)
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        let rows = guard.query_rows(
            "SELECT value FROM settings WHERE key = ?1",
            &[key.into()],
        )?;
        Ok(rows
            .first()
            .and_then(|r| r.get("value"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()))
    }

    pub fn set_settings_bulk(&self, updates: &HashMap<String, String>) -> Result<(), String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        for (k, v) in updates {
            guard.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                &[k.as_str().into(), v.as_str().into()],
            )?;
        }
        Ok(())
    }

    pub fn create_project(&self, params: NewProjectParams) -> Result<ProjectRecord, String> {
        let now = Utc::now().to_rfc3339();
        let uid = generate_project_uid();
        let min_sec = params.min_section_seconds.clamp(60, 900);
        let id = {
            let guard = self.conn.lock().map_err(|e| e.to_string())?;
            let next_order = guard
                .query_rows(
                    "SELECT COALESCE(MAX(tab_order), 0) + 1 AS next_ord FROM projects",
                    &[],
                )?
                .first()
                .and_then(|r| r.get("next_ord"))
                .and_then(|v| v.as_i64())
                .unwrap_or(1);

            guard.insert(
                r#"
                INSERT INTO projects (
                    project_uid, title, source_type, source_input, media_kind,
                    spoken_language, stt_provider, stt_model, llm_model,
                    clean_transcript, summarize_sections, min_section_seconds,
                    status, stage, progress_pct, status_message,
                    tab_open, tab_order, created_at, updated_at
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5,
                    ?6, ?7, ?8, ?9,
                    ?10, ?11, ?12,
                    'processing', 'queued', 2.0, 'Initializing project...',
                    1, ?13, ?14, ?15
                )
                "#,
                &[
                    uid.into(),
                    params.title.trim().into(),
                    params.source_type.trim().into(),
                    params.source_input.trim().into(),
                    params.media_kind.trim().into(),
                    params.spoken_language.trim().into(),
                    params.stt_provider.trim().into(),
                    params.stt_model.trim().into(),
                    params.llm_model.trim().into(),
                    params.clean_transcript.into(),
                    params.summarize_sections.into(),
                    min_sec.into(),
                    next_order.into(),
                    now.clone().into(),
                    now.into(),
                ],
            )?
        };
        self.get_project(id)?
            .ok_or_else(|| "Failed to read newly created project".to_string())
    }

    fn map_project_row(row: &HashMap<String, Value>) -> ProjectRecord {
        let get_str = |k: &str| {
            row.get(k)
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        };
        let get_i64 = |k: &str| row.get(k).and_then(|v| v.as_i64()).unwrap_or(0);
        let get_f64 = |k: &str| {
            row.get(k)
                .and_then(|v| v.as_f64().or_else(|| v.as_i64().map(|i| i as f64)))
                .unwrap_or(0.0)
        };
        ProjectRecord {
            id: get_i64("id"),
            project_uid: get_str("project_uid"),
            title: get_str("title"),
            source_type: get_str("source_type"),
            source_input: get_str("source_input"),
            media_kind: get_str("media_kind"),
            playback_media_path: get_str("playback_media_path"),
            extracted_audio_path: get_str("extracted_audio_path"),
            duration_sec: get_f64("duration_sec"),
            spoken_language: get_str("spoken_language"),
            stt_provider: get_str("stt_provider"),
            stt_model: get_str("stt_model"),
            llm_model: get_str("llm_model"),
            clean_transcript: get_i64("clean_transcript") != 0,
            summarize_sections: get_i64("summarize_sections") != 0,
            min_section_seconds: get_i64("min_section_seconds").max(60),
            status: get_str("status"),
            stage: get_str("stage"),
            progress_pct: get_f64("progress_pct"),
            status_message: get_str("status_message"),
            error_message: get_str("error_message"),
            tab_open: get_i64("tab_open") != 0,
            tab_order: get_i64("tab_order"),
            last_playback_sec: get_f64("last_playback_sec"),
            sentence_count: get_i64("sentence_count"),
            section_count: get_i64("section_count"),
            created_at: get_str("created_at"),
            updated_at: get_str("updated_at"),
        }
    }

    pub fn list_projects(&self, only_open_tabs: bool) -> Result<Vec<ProjectRecord>, String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        let where_clause = if only_open_tabs {
            "WHERE p.tab_open = 1"
        } else {
            ""
        };
        let sql = format!(
            r#"
            SELECT p.*,
                (SELECT COUNT(*) FROM transcript_sentences ts WHERE ts.project_id = p.id) AS sentence_count,
                (SELECT COUNT(*) FROM summary_sections ss WHERE ss.project_id = p.id) AS section_count
            FROM projects p
            {where_clause}
            ORDER BY p.tab_order ASC, p.id ASC
            "#
        );
        let rows = guard.query_rows(&sql, &[])?;
        Ok(rows.iter().map(Self::map_project_row).collect())
    }

    pub fn get_project(&self, project_id: i64) -> Result<Option<ProjectRecord>, String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        let rows = guard.query_rows(
            r#"
            SELECT p.*,
                (SELECT COUNT(*) FROM transcript_sentences ts WHERE ts.project_id = p.id) AS sentence_count,
                (SELECT COUNT(*) FROM summary_sections ss WHERE ss.project_id = p.id) AS section_count
            FROM projects p
            WHERE p.id = ?1
            "#,
            &[project_id.into()],
        )?;
        Ok(rows.first().map(Self::map_project_row))
    }

    pub fn update_project_progress(
        &self,
        project_id: i64,
        status: &str,
        stage: &str,
        progress_pct: f64,
        status_message: &str,
        error_message: &str,
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute(
            r#"
            UPDATE projects
            SET status = ?1,
                stage = ?2,
                progress_pct = ?3,
                status_message = ?4,
                error_message = ?5,
                updated_at = ?6
            WHERE id = ?7
            "#,
            &[
                status.into(),
                stage.into(),
                progress_pct.clamp(0.0, 100.0).into(),
                status_message.into(),
                error_message.into(),
                now.into(),
                project_id.into(),
            ],
        )?;
        Ok(())
    }

    pub fn update_project_media_info(
        &self,
        project_id: i64,
        title: Option<&str>,
        media_kind: &str,
        playback_media_path: &str,
        extracted_audio_path: &str,
        duration_sec: f64,
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        if let Some(new_title) = title.filter(|t| !t.trim().is_empty()) {
            guard.execute(
                r#"
                UPDATE projects
                SET title = ?1,
                    media_kind = ?2,
                    playback_media_path = ?3,
                    extracted_audio_path = ?4,
                    duration_sec = ?5,
                    updated_at = ?6
                WHERE id = ?7
                "#,
                &[
                    new_title.trim().into(),
                    media_kind.into(),
                    playback_media_path.into(),
                    extracted_audio_path.into(),
                    duration_sec.max(0.0).into(),
                    now.into(),
                    project_id.into(),
                ],
            )?;
        } else {
            guard.execute(
                r#"
                UPDATE projects
                SET media_kind = ?1,
                    playback_media_path = ?2,
                    extracted_audio_path = ?3,
                    duration_sec = ?4,
                    updated_at = ?5
                WHERE id = ?6
                "#,
                &[
                    media_kind.into(),
                    playback_media_path.into(),
                    extracted_audio_path.into(),
                    duration_sec.max(0.0).into(),
                    now.into(),
                    project_id.into(),
                ],
            )?;
        }
        Ok(())
    }

    pub fn update_project_meta(
        &self,
        project_id: i64,
        title: Option<&str>,
        tab_open: Option<bool>,
        last_playback_sec: Option<f64>,
    ) -> Result<ProjectRecord, String> {
        let existing = self
            .get_project(project_id)?
            .ok_or_else(|| format!("Project {project_id} not found"))?;
        let new_title = title
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&existing.title);
        let new_open = tab_open.unwrap_or(existing.tab_open);
        let new_pos = last_playback_sec
            .unwrap_or(existing.last_playback_sec)
            .max(0.0);
        let now = Utc::now().to_rfc3339();
        {
            let guard = self.conn.lock().map_err(|e| e.to_string())?;
            guard.execute(
                r#"
                UPDATE projects
                SET title = ?1,
                    tab_open = ?2,
                    last_playback_sec = ?3,
                    updated_at = ?4
                WHERE id = ?5
                "#,
                &[
                    new_title.into(),
                    new_open.into(),
                    new_pos.into(),
                    now.into(),
                    project_id.into(),
                ],
            )?;
        }
        self.get_project(project_id)?
            .ok_or_else(|| format!("Project {project_id} not found"))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_project_retry_options(
        &self,
        project_id: i64,
        spoken_language: Option<&str>,
        stt_provider: Option<&str>,
        stt_model: Option<&str>,
        llm_model: Option<&str>,
        clean_transcript: Option<bool>,
        summarize_sections: Option<bool>,
        min_section_seconds: Option<i64>,
    ) -> Result<ProjectRecord, String> {
        let existing = self
            .get_project(project_id)?
            .ok_or_else(|| format!("Project {project_id} not found"))?;
        let lang = spoken_language
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&existing.spoken_language);
        let prov = stt_provider
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&existing.stt_provider);
        let stt_m = stt_model
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&existing.stt_model);
        let llm_m = llm_model
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or(&existing.llm_model);
        let clean = clean_transcript.unwrap_or(existing.clean_transcript);
        let summ = summarize_sections.unwrap_or(existing.summarize_sections);
        let min_sec = min_section_seconds
            .unwrap_or(existing.min_section_seconds)
            .clamp(60, 900);
        let now = Utc::now().to_rfc3339();
        {
            let guard = self.conn.lock().map_err(|e| e.to_string())?;
            guard.execute(
                r#"
                UPDATE projects
                SET spoken_language = ?1,
                    stt_provider = ?2,
                    stt_model = ?3,
                    llm_model = ?4,
                    clean_transcript = ?5,
                    summarize_sections = ?6,
                    min_section_seconds = ?7,
                    updated_at = ?8
                WHERE id = ?9
                "#,
                &[
                    lang.into(),
                    prov.into(),
                    stt_m.into(),
                    llm_m.into(),
                    clean.into(),
                    summ.into(),
                    min_sec.into(),
                    now.into(),
                    project_id.into(),
                ],
            )?;
        }
        self.get_project(project_id)?
            .ok_or_else(|| format!("Project {project_id} not found"))
    }

    pub fn delete_project(&self, project_id: i64) -> Result<Option<ProjectRecord>, String> {
        let existing = self.get_project(project_id)?;
        if existing.is_some() {
            let guard = self.conn.lock().map_err(|e| e.to_string())?;
            guard.execute("DELETE FROM projects WHERE id = ?1", &[project_id.into()])?;
        }
        Ok(existing)
    }

    pub fn replace_sentences(
        &self,
        project_id: i64,
        sentences: &[(f64, f64, String, String)],
    ) -> Result<(), String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
        let res = (|| -> Result<(), String> {
            guard.execute(
                "DELETE FROM transcript_sentences WHERE project_id = ?1",
                &[project_id.into()],
            )?;
            for (idx, (start_sec, end_sec, raw_text, text)) in sentences.iter().enumerate() {
                guard.execute(
                    r#"
                    INSERT INTO transcript_sentences (
                        project_id, seq_index, start_sec, end_sec, raw_text, text, is_edited
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)
                    "#,
                    &[
                        project_id.into(),
                        (idx as i64).into(),
                        (*start_sec).into(),
                        (*end_sec).into(),
                        raw_text.as_str().into(),
                        text.as_str().into(),
                    ],
                )?;
            }
            Ok(())
        })();
        match res {
            Ok(()) => {
                guard.execute_batch("COMMIT;")?;
                Ok(())
            }
            Err(e) => {
                let _ = guard.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    fn list_sentences_with_conn(
        guard: &SqliteConn,
        project_id: i64,
    ) -> Result<Vec<TranscriptSentence>, String> {
        let rows = guard.query_rows(
            r#"
            SELECT id, project_id, seq_index, start_sec, end_sec, raw_text, text, is_edited
            FROM transcript_sentences
            WHERE project_id = ?1
            ORDER BY seq_index ASC, id ASC
            "#,
            &[project_id.into()],
        )?;
        Ok(rows
            .into_iter()
            .map(|r| TranscriptSentence {
                id: r.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
                project_id: r.get("project_id").and_then(|v| v.as_i64()).unwrap_or(0),
                seq_index: r.get("seq_index").and_then(|v| v.as_i64()).unwrap_or(0),
                start_sec: r.get("start_sec").and_then(|v| v.as_f64()).unwrap_or(0.0),
                end_sec: r.get("end_sec").and_then(|v| v.as_f64()).unwrap_or(0.0),
                raw_text: r
                    .get("raw_text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                text: r
                    .get("text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                is_edited: r.get("is_edited").and_then(|v| v.as_i64()).unwrap_or(0) != 0,
            })
            .collect())
    }

    fn get_project_duration_with_conn(guard: &SqliteConn, project_id: i64) -> Result<f64, String> {
        let rows = guard.query_rows(
            "SELECT duration_sec FROM projects WHERE id = ?1",
            &[project_id.into()],
        )?;
        let Some(row) = rows.first() else {
            return Err(format!("Project {project_id} not found"));
        };
        Ok(row
            .get("duration_sec")
            .and_then(|v| v.as_f64().or_else(|| v.as_i64().map(|i| i as f64)))
            .unwrap_or(0.0)
            .max(0.0))
    }

    fn reindex_sentences_with_conn(guard: &SqliteConn, project_id: i64) -> Result<(), String> {
        let rows = guard.query_rows(
            "SELECT id FROM transcript_sentences WHERE project_id = ?1 ORDER BY seq_index ASC, id ASC",
            &[project_id.into()],
        )?;
        for (idx, row) in rows.iter().enumerate() {
            if let Some(id) = row.get("id").and_then(|v| v.as_i64()) {
                guard.execute(
                    "UPDATE transcript_sentences SET seq_index = ?1 WHERE id = ?2",
                    &[(idx as i64).into(), id.into()],
                )?;
            }
        }
        Ok(())
    }

    fn join_merged_block_texts(top: &str, below: &str, sep: &str) -> String {
        let a = top.trim();
        let b = below.trim();
        if a.is_empty() {
            b.to_string()
        } else if b.is_empty() {
            a.to_string()
        } else {
            format!("{a}{sep}{b}")
        }
    }

    pub fn list_sentences(&self, project_id: i64) -> Result<Vec<TranscriptSentence>, String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        Self::list_sentences_with_conn(&guard, project_id)
    }

    pub fn update_sentence_text(
        &self,
        project_id: i64,
        sentence_id: i64,
        new_text: &str,
    ) -> Result<TranscriptSentence, String> {
        let (updated, _) = self.update_sentence(project_id, sentence_id, new_text, None)?;
        Ok(updated)
    }

    pub fn update_sentence(
        &self,
        project_id: i64,
        sentence_id: i64,
        new_text: &str,
        new_start_sec: Option<i64>,
    ) -> Result<(TranscriptSentence, Vec<TranscriptSentence>), String> {
        let now = Utc::now().to_rfc3339();
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
        let res = (|| -> Result<(TranscriptSentence, Vec<TranscriptSentence>), String> {
            let duration_sec = Self::get_project_duration_with_conn(&guard, project_id)?;
            let sentences = Self::list_sentences_with_conn(&guard, project_id)?;
            let Some(idx) = sentences.iter().position(|s| s.id == sentence_id) else {
                return Err(format!(
                    "Sentence {sentence_id} not found in project {project_id}"
                ));
            };

            if let Some(req_sec) = new_start_sec {
                let min_sec = if idx > 0 {
                    (sentences[idx - 1].start_sec.floor() as i64).max(0) + 1
                } else {
                    0
                };
                let max_sec = if let Some(next) = sentences.get(idx + 1) {
                    (next.start_sec.floor() as i64).max(0) - 1
                } else if duration_sec > 0.0 {
                    (duration_sec.floor() as i64).max(sentences[idx].start_sec.floor() as i64)
                } else {
                    (sentences[idx].end_sec.floor() as i64).max(min_sec)
                };
                if max_sec < min_sec || req_sec < min_sec || req_sec > max_sec {
                    return Err(format!(
                        "Block time {req_sec}s must be an integer between {min_sec}s and {max_sec}s."
                    ));
                }
                let new_start = req_sec as f64;
                let upper_end = if let Some(next) = sentences.get(idx + 1) {
                    ((max_sec + 1) as f64).min(next.start_sec).max(new_start)
                } else if duration_sec > 0.0 {
                    duration_sec.max(new_start)
                } else {
                    new_start + 1.0
                };
                let mut new_end = sentences[idx].end_sec.clamp(new_start, upper_end);
                if new_end <= new_start && upper_end > new_start {
                    new_end = upper_end;
                }

                if idx > 0
                    && (sentences[idx - 1].end_sec > new_start
                        || (sentences[idx - 1].end_sec - sentences[idx].start_sec).abs() < 1e-6)
                {
                    let clamped_prev_end = new_start.max(sentences[idx - 1].start_sec);
                    guard.execute(
                        "UPDATE transcript_sentences SET end_sec = ?1 WHERE id = ?2 AND project_id = ?3",
                        &[
                            clamped_prev_end.into(),
                            sentences[idx - 1].id.into(),
                            project_id.into(),
                        ],
                    )?;
                }

                guard.execute(
                    r#"
                    UPDATE transcript_sentences
                    SET text = ?1, start_sec = ?2, end_sec = ?3, is_edited = 1
                    WHERE id = ?4 AND project_id = ?5
                    "#,
                    &[
                        new_text.into(),
                        new_start.into(),
                        new_end.into(),
                        sentence_id.into(),
                        project_id.into(),
                    ],
                )?;
            } else {
                guard.execute(
                    r#"
                    UPDATE transcript_sentences
                    SET text = ?1, is_edited = 1
                    WHERE id = ?2 AND project_id = ?3
                    "#,
                    &[new_text.into(), sentence_id.into(), project_id.into()],
                )?;
            }

            let _ = guard.execute(
                "UPDATE projects SET updated_at = ?1 WHERE id = ?2",
                &[now.into(), project_id.into()],
            );
            let all = Self::list_sentences_with_conn(&guard, project_id)?;
            let updated = all
                .iter()
                .find(|s| s.id == sentence_id)
                .cloned()
                .ok_or_else(|| "Updated sentence could not be loaded".to_string())?;
            Ok((updated, all))
        })();

        match res {
            Ok(out) => {
                guard.execute_batch("COMMIT;")?;
                Ok(out)
            }
            Err(e) => {
                let _ = guard.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn create_sentence_below(
        &self,
        project_id: i64,
        after_sentence_id: Option<i64>,
        requested_start_sec: Option<i64>,
        initial_text: Option<&str>,
    ) -> Result<(TranscriptSentence, Vec<TranscriptSentence>, i64, i64), String> {
        let now = Utc::now().to_rfc3339();
        let text_val = initial_text.unwrap_or("");
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
        let res = (|| -> Result<(TranscriptSentence, Vec<TranscriptSentence>, i64, i64), String> {
            let duration_sec = Self::get_project_duration_with_conn(&guard, project_id)?;
            let sentences = Self::list_sentences_with_conn(&guard, project_id)?;

            let (insert_pos, min_sec, max_sec, default_sec, prev_to_clamp) =
                if let Some(after_id) = after_sentence_id {
                    let Some(idx) = sentences.iter().position(|s| s.id == after_id) else {
                        return Err(format!(
                            "Sentence {after_id} not found in project {project_id}"
                        ));
                    };
                    let cur = &sentences[idx];
                    let cur_int = (cur.start_sec.floor() as i64).max(0);
                    let min_s = cur_int + 1;
                    let max_s = if let Some(next) = sentences.get(idx + 1) {
                        (next.start_sec.floor() as i64).max(0) - 1
                    } else if duration_sec > 0.0 {
                        (duration_sec.floor() as i64).max(0)
                    } else {
                        (cur.end_sec.floor() as i64).max(0)
                    };
                    if max_s < min_s {
                        return Err(
                            "Cannot create a new block here: no integer second available before the end or block below."
                                .to_string(),
                        );
                    }
                    let def_s = (cur.end_sec.round() as i64).clamp(min_s, max_s);
                    (idx + 1, min_s, max_s, def_s, Some((cur.id, cur.start_sec, cur.end_sec)))
                } else {
                    let min_s = 0;
                    let max_s = if let Some(first) = sentences.first() {
                        (first.start_sec.floor() as i64).max(0) - 1
                    } else {
                        (duration_sec.floor() as i64).max(0)
                    };
                    if max_s < min_s {
                        return Err(
                            "Cannot create a new block before a block starting at 0s."
                                .to_string(),
                        );
                    }
                    (0, min_s, max_s, min_s, None)
                };

            let chosen_sec = match requested_start_sec {
                Some(req) => {
                    if req < min_sec || req > max_sec {
                        return Err(format!(
                            "Created block time {req}s must be an integer between {min_sec}s and {max_sec}s."
                        ));
                    }
                    req
                }
                None => default_sec,
            };

            let new_start = chosen_sec as f64;
            let upper_end = if let Some(next) = sentences.get(insert_pos) {
                ((max_sec + 1) as f64).min(next.start_sec).max(new_start)
            } else if duration_sec > 0.0 {
                duration_sec.max(new_start)
            } else {
                new_start + 1.0
            };

            let mut new_end = upper_end;
            if let Some((prev_id, prev_start, prev_end)) = prev_to_clamp {
                if prev_end > new_start {
                    new_end = prev_end.min(upper_end).max(new_start);
                    let clamped = new_start.max(prev_start);
                    guard.execute(
                        "UPDATE transcript_sentences SET end_sec = ?1 WHERE id = ?2 AND project_id = ?3",
                        &[clamped.into(), prev_id.into(), project_id.into()],
                    )?;
                }
            }

            // Shift trailing seq_index values up by 1 before inserting at insert_pos
            for s in sentences.iter().skip(insert_pos).rev() {
                guard.execute(
                    "UPDATE transcript_sentences SET seq_index = ?1 WHERE id = ?2",
                    &[((s.seq_index).max(insert_pos as i64) + 1).into(), s.id.into()],
                )?;
            }

            let created_id = guard.insert(
                r#"
                INSERT INTO transcript_sentences (
                    project_id, seq_index, start_sec, end_sec, raw_text, text, is_edited
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1)
                "#,
                &[
                    project_id.into(),
                    (insert_pos as i64).into(),
                    new_start.into(),
                    new_end.into(),
                    text_val.into(),
                    text_val.into(),
                ],
            )?;

            Self::reindex_sentences_with_conn(&guard, project_id)?;
            let _ = guard.execute(
                "UPDATE projects SET updated_at = ?1 WHERE id = ?2",
                &[now.into(), project_id.into()],
            );

            let all = Self::list_sentences_with_conn(&guard, project_id)?;
            let created = all
                .iter()
                .find(|s| s.id == created_id)
                .cloned()
                .ok_or_else(|| "Newly created sentence could not be loaded".to_string())?;
            Ok((created, all, min_sec, max_sec))
        })();

        match res {
            Ok(out) => {
                guard.execute_batch("COMMIT;")?;
                Ok(out)
            }
            Err(e) => {
                let _ = guard.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn merge_sentence_with_below(
        &self,
        project_id: i64,
        sentence_id: i64,
        top_text_override: Option<&str>,
        below_text_override: Option<&str>,
    ) -> Result<(TranscriptSentence, Vec<TranscriptSentence>), String> {
        self.merge_sentence_with_below_with_time(
            project_id,
            sentence_id,
            top_text_override,
            below_text_override,
            None,
        )
    }

    pub fn merge_sentence_with_below_with_time(
        &self,
        project_id: i64,
        sentence_id: i64,
        top_text_override: Option<&str>,
        below_text_override: Option<&str>,
        top_start_sec: Option<i64>,
    ) -> Result<(TranscriptSentence, Vec<TranscriptSentence>), String> {
        let now = Utc::now().to_rfc3339();
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
        let res = (|| -> Result<(TranscriptSentence, Vec<TranscriptSentence>), String> {
            let duration_sec = Self::get_project_duration_with_conn(&guard, project_id)?;
            let sentences = Self::list_sentences_with_conn(&guard, project_id)?;
            let Some(idx) = sentences.iter().position(|s| s.id == sentence_id) else {
                return Err(format!(
                    "Sentence {sentence_id} not found in project {project_id}"
                ));
            };
            let Some(below) = sentences.get(idx + 1) else {
                return Err("No block below to merge with.".to_string());
            };
            let top = &sentences[idx];
            let mut merged_start = top.start_sec;
            if let Some(req_sec) = top_start_sec {
                let min_sec = if idx > 0 {
                    (sentences[idx - 1].start_sec.floor() as i64).max(0) + 1
                } else {
                    0
                };
                let max_sec = if let Some(after_below) = sentences.get(idx + 2) {
                    (after_below.start_sec.floor() as i64).max(0) - 1
                } else if duration_sec > 0.0 {
                    (duration_sec.floor() as i64).max(top.start_sec.floor() as i64)
                } else {
                    (below.end_sec.floor() as i64).max(min_sec)
                };
                if max_sec < min_sec || req_sec < min_sec || req_sec > max_sec {
                    return Err(format!(
                        "Block time {req_sec}s must be an integer between {min_sec}s and {max_sec}s."
                    ));
                }
                merged_start = req_sec as f64;
                if idx > 0
                    && (sentences[idx - 1].end_sec > merged_start
                        || (sentences[idx - 1].end_sec - top.start_sec).abs() < 1e-6)
                {
                    let clamped_prev = merged_start.max(sentences[idx - 1].start_sec);
                    guard.execute(
                        "UPDATE transcript_sentences SET end_sec = ?1 WHERE id = ?2 AND project_id = ?3",
                        &[clamped_prev.into(), sentences[idx - 1].id.into(), project_id.into()],
                    )?;
                }
            }

            let top_txt = top_text_override.unwrap_or(&top.text);
            let below_txt = below_text_override.unwrap_or(&below.text);
            let merged_text = Self::join_merged_block_texts(top_txt, below_txt, " ");
            let merged_raw = Self::join_merged_block_texts(&top.raw_text, &below.raw_text, " ");
            let merged_end = top.end_sec.max(below.end_sec).max(merged_start);

            guard.execute(
                r#"
                UPDATE transcript_sentences
                SET text = ?1, raw_text = ?2, start_sec = ?3, end_sec = ?4, is_edited = 1
                WHERE id = ?5 AND project_id = ?6
                "#,
                &[
                    merged_text.as_str().into(),
                    merged_raw.as_str().into(),
                    merged_start.into(),
                    merged_end.into(),
                    top.id.into(),
                    project_id.into(),
                ],
            )?;
            guard.execute(
                "DELETE FROM transcript_sentences WHERE id = ?1 AND project_id = ?2",
                &[below.id.into(), project_id.into()],
            )?;
            Self::reindex_sentences_with_conn(&guard, project_id)?;
            let _ = guard.execute(
                "UPDATE projects SET updated_at = ?1 WHERE id = ?2",
                &[now.into(), project_id.into()],
            );

            let all = Self::list_sentences_with_conn(&guard, project_id)?;
            let merged = all
                .iter()
                .find(|s| s.id == top.id)
                .cloned()
                .ok_or_else(|| "Merged sentence could not be loaded".to_string())?;
            Ok((merged, all))
        })();

        match res {
            Ok(out) => {
                guard.execute_batch("COMMIT;")?;
                Ok(out)
            }
            Err(e) => {
                let _ = guard.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn delete_sentence(
        &self,
        project_id: i64,
        sentence_id: i64,
    ) -> Result<Vec<TranscriptSentence>, String> {
        self.delete_sentence_with_restore(project_id, sentence_id, None)
    }

    pub fn delete_sentence_with_restore(
        &self,
        project_id: i64,
        sentence_id: i64,
        restore_prev_end_sec: Option<f64>,
    ) -> Result<Vec<TranscriptSentence>, String> {
        let now = Utc::now().to_rfc3339();
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
        let res = (|| -> Result<Vec<TranscriptSentence>, String> {
            let sentences = Self::list_sentences_with_conn(&guard, project_id)?;
            let Some(idx) = sentences.iter().position(|s| s.id == sentence_id) else {
                return Err(format!(
                    "Sentence {sentence_id} not found in project {project_id}"
                ));
            };
            let target = &sentences[idx];
            if idx > 0 {
                let prev = &sentences[idx - 1];
                let next_cap = sentences.get(idx + 1).map(|n| n.start_sec);
                let restored_opt = if let Some(explicit_prev_end) =
                    restore_prev_end_sec.filter(|v| v.is_finite() && *v >= prev.start_sec)
                {
                    Some(match next_cap {
                        Some(cap) => explicit_prev_end.min(cap).max(prev.start_sec),
                        None => explicit_prev_end.max(prev.start_sec),
                    })
                } else if (prev.end_sec - target.start_sec).abs() < 1e-6 {
                    let candidate = prev.end_sec.max(target.end_sec);
                    Some(match next_cap {
                        Some(cap) => candidate.min(cap).max(prev.start_sec),
                        None => candidate.max(prev.start_sec),
                    })
                } else {
                    None
                };
                if let Some(restored_end) = restored_opt {
                    guard.execute(
                        "UPDATE transcript_sentences SET end_sec = ?1 WHERE id = ?2 AND project_id = ?3",
                        &[restored_end.into(), prev.id.into(), project_id.into()],
                    )?;
                }
            }
            guard.execute(
                "DELETE FROM transcript_sentences WHERE id = ?1 AND project_id = ?2",
                &[sentence_id.into(), project_id.into()],
            )?;
            Self::reindex_sentences_with_conn(&guard, project_id)?;
            let _ = guard.execute(
                "UPDATE projects SET updated_at = ?1 WHERE id = ?2",
                &[now.into(), project_id.into()],
            );
            Self::list_sentences_with_conn(&guard, project_id)
        })();

        match res {
            Ok(out) => {
                guard.execute_batch("COMMIT;")?;
                Ok(out)
            }
            Err(e) => {
                let _ = guard.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn apply_cleaned_sentences_preserving_edits(
        &self,
        project_id: i64,
        cleaned_by_id: &HashMap<i64, String>,
    ) -> Result<(), String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
        let res = (|| -> Result<(), String> {
            for (sid, cleaned_text) in cleaned_by_id {
                let clean_trimmed = cleaned_text.trim();
                if clean_trimmed.is_empty() {
                    continue;
                }
                guard.execute(
                    r#"
                    UPDATE transcript_sentences
                    SET text = ?1
                    WHERE id = ?2 AND project_id = ?3 AND is_edited = 0
                    "#,
                    &[clean_trimmed.into(), (*sid).into(), project_id.into()],
                )?;
            }
            Ok(())
        })();
        match res {
            Ok(()) => {
                guard.execute_batch("COMMIT;")?;
                Ok(())
            }
            Err(e) => {
                let _ = guard.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn replace_sections(
        &self,
        project_id: i64,
        sections: &[(f64, f64, String, String)],
    ) -> Result<(), String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
        let res = (|| -> Result<(), String> {
            guard.execute(
                "DELETE FROM summary_sections WHERE project_id = ?1",
                &[project_id.into()],
            )?;
            for (idx, (start_sec, end_sec, title, markdown_text)) in sections.iter().enumerate() {
                guard.execute(
                    r#"
                    INSERT INTO summary_sections (
                        project_id, seq_index, start_sec, end_sec, title, markdown_text, is_edited
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)
                    "#,
                    &[
                        project_id.into(),
                        (idx as i64).into(),
                        (*start_sec).into(),
                        (*end_sec).into(),
                        title.as_str().into(),
                        markdown_text.as_str().into(),
                    ],
                )?;
            }
            Ok(())
        })();
        match res {
            Ok(()) => {
                guard.execute_batch("COMMIT;")?;
                Ok(())
            }
            Err(e) => {
                let _ = guard.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    fn list_sections_with_conn(
        guard: &SqliteConn,
        project_id: i64,
    ) -> Result<Vec<SummarySection>, String> {
        let rows = guard.query_rows(
            r#"
            SELECT id, project_id, seq_index, start_sec, end_sec, title, markdown_text, is_edited
            FROM summary_sections
            WHERE project_id = ?1
            ORDER BY seq_index ASC, id ASC
            "#,
            &[project_id.into()],
        )?;
        Ok(rows
            .into_iter()
            .map(|r| SummarySection {
                id: r.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
                project_id: r.get("project_id").and_then(|v| v.as_i64()).unwrap_or(0),
                seq_index: r.get("seq_index").and_then(|v| v.as_i64()).unwrap_or(0),
                start_sec: r.get("start_sec").and_then(|v| v.as_f64()).unwrap_or(0.0),
                end_sec: r.get("end_sec").and_then(|v| v.as_f64()).unwrap_or(0.0),
                title: r
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                markdown_text: r
                    .get("markdown_text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                is_edited: r.get("is_edited").and_then(|v| v.as_i64()).unwrap_or(0) != 0,
            })
            .collect())
    }

    fn reindex_sections_with_conn(guard: &SqliteConn, project_id: i64) -> Result<(), String> {
        let rows = guard.query_rows(
            "SELECT id FROM summary_sections WHERE project_id = ?1 ORDER BY seq_index ASC, id ASC",
            &[project_id.into()],
        )?;
        for (idx, row) in rows.iter().enumerate() {
            if let Some(id) = row.get("id").and_then(|v| v.as_i64()) {
                guard.execute(
                    "UPDATE summary_sections SET seq_index = ?1 WHERE id = ?2",
                    &[(idx as i64).into(), id.into()],
                )?;
            }
        }
        Ok(())
    }

    pub fn list_sections(&self, project_id: i64) -> Result<Vec<SummarySection>, String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        Self::list_sections_with_conn(&guard, project_id)
    }

    pub fn update_section(
        &self,
        project_id: i64,
        section_id: i64,
        new_title: Option<&str>,
        new_markdown: &str,
    ) -> Result<SummarySection, String> {
        let (updated, _) =
            self.update_section_with_time(project_id, section_id, new_title, new_markdown, None)?;
        Ok(updated)
    }

    pub fn update_section_with_time(
        &self,
        project_id: i64,
        section_id: i64,
        new_title: Option<&str>,
        new_markdown: &str,
        new_start_sec: Option<i64>,
    ) -> Result<(SummarySection, Vec<SummarySection>), String> {
        let now = Utc::now().to_rfc3339();
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
        let res = (|| -> Result<(SummarySection, Vec<SummarySection>), String> {
            let duration_sec = Self::get_project_duration_with_conn(&guard, project_id)?;
            let sections = Self::list_sections_with_conn(&guard, project_id)?;
            let Some(idx) = sections.iter().position(|s| s.id == section_id) else {
                return Err(format!(
                    "Section {section_id} not found in project {project_id}"
                ));
            };
            let cur = &sections[idx];
            let title_final = new_title
                .map(|t| t.trim())
                .filter(|t| !t.is_empty())
                .unwrap_or(&cur.title);

            if let Some(req_sec) = new_start_sec {
                let min_sec = if idx > 0 {
                    (sections[idx - 1].start_sec.floor() as i64).max(0) + 1
                } else {
                    0
                };
                let max_sec = if let Some(next) = sections.get(idx + 1) {
                    (next.start_sec.floor() as i64).max(0) - 1
                } else {
                    let span_end = (cur.end_sec.max(duration_sec).floor() as i64).max(0);
                    (span_end - 1).max(min_sec)
                };
                if max_sec < min_sec || req_sec < min_sec || req_sec > max_sec {
                    return Err(format!(
                        "Section time {req_sec}s must be an integer between {min_sec}s and {max_sec}s."
                    ));
                }
                let new_start = req_sec as f64;
                let new_end = cur.end_sec.max(new_start + 1.0);
                if idx > 0 {
                    let prev_end = new_start.max(sections[idx - 1].start_sec);
                    guard.execute(
                        "UPDATE summary_sections SET end_sec = ?1 WHERE id = ?2 AND project_id = ?3",
                        &[prev_end.into(), sections[idx - 1].id.into(), project_id.into()],
                    )?;
                }
                guard.execute(
                    r#"
                    UPDATE summary_sections
                    SET title = ?1, markdown_text = ?2, start_sec = ?3, end_sec = ?4, is_edited = 1
                    WHERE id = ?5 AND project_id = ?6
                    "#,
                    &[
                        title_final.into(),
                        new_markdown.into(),
                        new_start.into(),
                        new_end.into(),
                        section_id.into(),
                        project_id.into(),
                    ],
                )?;
            } else {
                guard.execute(
                    r#"
                    UPDATE summary_sections
                    SET title = ?1, markdown_text = ?2, is_edited = 1
                    WHERE id = ?3 AND project_id = ?4
                    "#,
                    &[
                        title_final.into(),
                        new_markdown.into(),
                        section_id.into(),
                        project_id.into(),
                    ],
                )?;
            }

            let _ = guard.execute(
                "UPDATE projects SET updated_at = ?1 WHERE id = ?2",
                &[now.into(), project_id.into()],
            );
            let all = Self::list_sections_with_conn(&guard, project_id)?;
            let updated = all
                .iter()
                .find(|s| s.id == section_id)
                .cloned()
                .ok_or_else(|| "Updated section could not be loaded".to_string())?;
            Ok((updated, all))
        })();

        match res {
            Ok(out) => {
                guard.execute_batch("COMMIT;")?;
                Ok(out)
            }
            Err(e) => {
                let _ = guard.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn create_section_below(
        &self,
        project_id: i64,
        after_section_id: Option<i64>,
        requested_start_sec: Option<i64>,
        initial_title: Option<&str>,
        initial_markdown: Option<&str>,
    ) -> Result<(SummarySection, Vec<SummarySection>, i64, i64), String> {
        let now = Utc::now().to_rfc3339();
        let title_val = initial_title
            .map(|t| t.trim())
            .filter(|t| !t.is_empty())
            .unwrap_or("New Section");
        let md_val = initial_markdown.unwrap_or("");
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
        let res = (|| -> Result<(SummarySection, Vec<SummarySection>, i64, i64), String> {
            let duration_sec = Self::get_project_duration_with_conn(&guard, project_id)?;
            let sections = Self::list_sections_with_conn(&guard, project_id)?;

            let (insert_pos, min_sec, max_sec, default_sec, prev_id_opt, inherited_end) =
                if let Some(after_id) = after_section_id {
                    let Some(idx) = sections.iter().position(|s| s.id == after_id) else {
                        return Err(format!(
                            "Section {after_id} not found in project {project_id}"
                        ));
                    };
                    let cur = &sections[idx];
                    let cur_int = (cur.start_sec.floor() as i64).max(0);
                    let min_s = cur_int + 1;
                    let (max_s, end_bound) = if let Some(next) = sections.get(idx + 1) {
                        let next_int = (next.start_sec.floor() as i64).max(0);
                        (next_int - 1, next.start_sec)
                    } else {
                        let tail_end = if duration_sec > 0.0 {
                            cur.end_sec.max(duration_sec)
                        } else {
                            cur.end_sec
                        };
                        let tail_int = (tail_end.floor() as i64).max(0);
                        let m = tail_int - 1;
                        (m, tail_end)
                    };
                    if max_s < min_s {
                        return Err(
                            "Cannot create a new section block here: no integer second available before the end or section below."
                                .to_string(),
                        );
                    }
                    let def_s = (min_s + max_s) / 2;
                    (idx + 1, min_s, max_s, def_s, Some((cur.id, cur.start_sec)), end_bound)
                } else {
                    let min_s = 0;
                    let (max_s, end_bound) = if let Some(first) = sections.first() {
                        (((first.start_sec.floor() as i64).max(0)) - 1, first.start_sec)
                    } else {
                        let d = (duration_sec.floor() as i64).max(0);
                        (d, duration_sec.max(1.0))
                    };
                    if max_s < min_s {
                        return Err(
                            "Cannot create a new section before a section starting at 0s."
                                .to_string(),
                        );
                    }
                    (0, min_s, max_s, min_s, None, end_bound)
                };

            let chosen_sec = match requested_start_sec {
                Some(req) => {
                    if req < min_sec || req > max_sec {
                        return Err(format!(
                            "Created section time {req}s must be an integer between {min_sec}s and {max_sec}s."
                        ));
                    }
                    req
                }
                None => default_sec,
            };

            let new_start = chosen_sec as f64;
            let new_end = inherited_end.max(new_start + 1.0);

            if let Some((prev_id, prev_start)) = prev_id_opt {
                let clamped_prev_end = new_start.max(prev_start);
                guard.execute(
                    "UPDATE summary_sections SET end_sec = ?1 WHERE id = ?2 AND project_id = ?3",
                    &[clamped_prev_end.into(), prev_id.into(), project_id.into()],
                )?;
            }

            for s in sections.iter().skip(insert_pos).rev() {
                guard.execute(
                    "UPDATE summary_sections SET seq_index = ?1 WHERE id = ?2",
                    &[((s.seq_index).max(insert_pos as i64) + 1).into(), s.id.into()],
                )?;
            }

            let created_id = guard.insert(
                r#"
                INSERT INTO summary_sections (
                    project_id, seq_index, start_sec, end_sec, title, markdown_text, is_edited
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1)
                "#,
                &[
                    project_id.into(),
                    (insert_pos as i64).into(),
                    new_start.into(),
                    new_end.into(),
                    title_val.into(),
                    md_val.into(),
                ],
            )?;

            Self::reindex_sections_with_conn(&guard, project_id)?;
            let _ = guard.execute(
                "UPDATE projects SET updated_at = ?1 WHERE id = ?2",
                &[now.into(), project_id.into()],
            );

            let all = Self::list_sections_with_conn(&guard, project_id)?;
            let created = all
                .iter()
                .find(|s| s.id == created_id)
                .cloned()
                .ok_or_else(|| "Newly created section could not be loaded".to_string())?;
            Ok((created, all, min_sec, max_sec))
        })();

        match res {
            Ok(out) => {
                guard.execute_batch("COMMIT;")?;
                Ok(out)
            }
            Err(e) => {
                let _ = guard.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn merge_section_with_below(
        &self,
        project_id: i64,
        section_id: i64,
        top_title_override: Option<&str>,
        top_md_override: Option<&str>,
        below_md_override: Option<&str>,
    ) -> Result<(SummarySection, Vec<SummarySection>), String> {
        self.merge_section_with_below_with_time(
            project_id,
            section_id,
            top_title_override,
            top_md_override,
            below_md_override,
            None,
        )
    }

    pub fn merge_section_with_below_with_time(
        &self,
        project_id: i64,
        section_id: i64,
        top_title_override: Option<&str>,
        top_md_override: Option<&str>,
        below_md_override: Option<&str>,
        top_start_sec: Option<i64>,
    ) -> Result<(SummarySection, Vec<SummarySection>), String> {
        let now = Utc::now().to_rfc3339();
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
        let res = (|| -> Result<(SummarySection, Vec<SummarySection>), String> {
            let duration_sec = Self::get_project_duration_with_conn(&guard, project_id)?;
            let sections = Self::list_sections_with_conn(&guard, project_id)?;
            let Some(idx) = sections.iter().position(|s| s.id == section_id) else {
                return Err(format!(
                    "Section {section_id} not found in project {project_id}"
                ));
            };
            let Some(below) = sections.get(idx + 1) else {
                return Err("No section block below to merge with.".to_string());
            };
            let top = &sections[idx];
            let mut merged_start = top.start_sec;
            if let Some(req_sec) = top_start_sec {
                let min_sec = if idx > 0 {
                    (sections[idx - 1].start_sec.floor() as i64).max(0) + 1
                } else {
                    0
                };
                let max_sec = if let Some(after_below) = sections.get(idx + 2) {
                    (after_below.start_sec.floor() as i64).max(0) - 1
                } else {
                    let span_end = (below.end_sec.max(duration_sec).floor() as i64).max(0);
                    (span_end - 1).max(min_sec)
                };
                if max_sec < min_sec || req_sec < min_sec || req_sec > max_sec {
                    return Err(format!(
                        "Section time {req_sec}s must be an integer between {min_sec}s and {max_sec}s."
                    ));
                }
                merged_start = req_sec as f64;
                if idx > 0 {
                    let prev_end = merged_start.max(sections[idx - 1].start_sec);
                    guard.execute(
                        "UPDATE summary_sections SET end_sec = ?1 WHERE id = ?2 AND project_id = ?3",
                        &[prev_end.into(), sections[idx - 1].id.into(), project_id.into()],
                    )?;
                }
            }

            let merged_title = top_title_override
                .map(|t| t.trim())
                .filter(|t| !t.is_empty())
                .unwrap_or(&top.title);
            let top_md = top_md_override.unwrap_or(&top.markdown_text);
            let below_md = below_md_override.unwrap_or(&below.markdown_text);
            let merged_md = Self::join_merged_block_texts(top_md, below_md, "\n\n");
            let merged_end = top.end_sec.max(below.end_sec).max(merged_start + 1.0);

            guard.execute(
                r#"
                UPDATE summary_sections
                SET title = ?1, markdown_text = ?2, start_sec = ?3, end_sec = ?4, is_edited = 1
                WHERE id = ?5 AND project_id = ?6
                "#,
                &[
                    merged_title.into(),
                    merged_md.as_str().into(),
                    merged_start.into(),
                    merged_end.into(),
                    top.id.into(),
                    project_id.into(),
                ],
            )?;
            guard.execute(
                "DELETE FROM summary_sections WHERE id = ?1 AND project_id = ?2",
                &[below.id.into(), project_id.into()],
            )?;
            Self::reindex_sections_with_conn(&guard, project_id)?;
            let _ = guard.execute(
                "UPDATE projects SET updated_at = ?1 WHERE id = ?2",
                &[now.into(), project_id.into()],
            );

            let all = Self::list_sections_with_conn(&guard, project_id)?;
            let merged = all
                .iter()
                .find(|s| s.id == top.id)
                .cloned()
                .ok_or_else(|| "Merged section could not be loaded".to_string())?;
            Ok((merged, all))
        })();

        match res {
            Ok(out) => {
                guard.execute_batch("COMMIT;")?;
                Ok(out)
            }
            Err(e) => {
                let _ = guard.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn delete_section(
        &self,
        project_id: i64,
        section_id: i64,
    ) -> Result<Vec<SummarySection>, String> {
        let now = Utc::now().to_rfc3339();
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
        guard.execute_batch("BEGIN IMMEDIATE TRANSACTION;")?;
        let res = (|| -> Result<Vec<SummarySection>, String> {
            let sections = Self::list_sections_with_conn(&guard, project_id)?;
            let Some(idx) = sections.iter().position(|s| s.id == section_id) else {
                return Err(format!(
                    "Section {section_id} not found in project {project_id}"
                ));
            };
            let target = &sections[idx];
            if idx > 0 {
                let restored_end = sections[idx - 1].end_sec.max(target.end_sec);
                guard.execute(
                    "UPDATE summary_sections SET end_sec = ?1 WHERE id = ?2 AND project_id = ?3",
                    &[restored_end.into(), sections[idx - 1].id.into(), project_id.into()],
                )?;
            }
            guard.execute(
                "DELETE FROM summary_sections WHERE id = ?1 AND project_id = ?2",
                &[section_id.into(), project_id.into()],
            )?;
            Self::reindex_sections_with_conn(&guard, project_id)?;
            let _ = guard.execute(
                "UPDATE projects SET updated_at = ?1 WHERE id = ?2",
                &[now.into(), project_id.into()],
            );
            Self::list_sections_with_conn(&guard, project_id)
        })();

        match res {
            Ok(out) => {
                guard.execute_batch("COMMIT;")?;
                Ok(out)
            }
            Err(e) => {
                let _ = guard.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn get_full_project_bundle(&self, project_id: i64) -> Result<Value, String> {
        let project = self
            .get_project(project_id)?
            .ok_or_else(|| format!("Project {project_id} not found"))?;
        let sentences = self.list_sentences(project_id)?;
        let sections = self.list_sections(project_id)?;
        Ok(json!({
            "project": project,
            "sentences": sentences,
            "sections": sections,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_test_db(label: &str) -> (Database, PathBuf, i64) {
        let dir = std::env::temp_dir().join(format!(
            "lt_db_block_ops_test_{}_{}",
            label,
            generate_project_uid()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = Database::new(&dir.join("lectures.db")).unwrap();
        let proj = db
            .create_project(NewProjectParams {
                title: "Fisica Tecnica".into(),
                source_type: "audio".into(),
                source_input: "/tmp/test.wav".into(),
                media_kind: "audio".into(),
                spoken_language: "it".into(),
                stt_provider: "openrouter".into(),
                stt_model: "openai/whisper-large-v3-turbo".into(),
                llm_model: "google/gemini-2.5-flash".into(),
                clean_transcript: true,
                summarize_sections: true,
                min_section_seconds: 120,
            })
            .unwrap();
        db.update_project_media_info(proj.id, None, "audio", "/tmp/test.wav", "/tmp/test.wav", 120.0)
            .unwrap();
        (db, dir, proj.id)
    }

    #[test]
    fn test_create_block_integer_constraints_45s_to_1m01s_and_merge_below() {
        let (db, dir, pid) = sample_test_db("bounds_45_61");
        db.replace_sentences(
            pid,
            &[
                (45.0, 51.0, "Primo blocco.".into(), "Primo blocco.".into()),
                (61.0, 68.0, "Secondo blocco.".into(), "Secondo blocco.".into()),
                (62.0, 69.0, "Terzo ravvicinato.".into(), "Terzo ravvicinato.".into()),
            ],
        )
        .unwrap();
        let initial = db.list_sentences(pid).unwrap();
        assert_eq!(initial.len(), 3);

        // Exact task example: block at 45s and below at 1:01 (61s) -> allowed integer range is [46, 60]
        assert!(
            db.create_sentence_below(pid, Some(initial[0].id), Some(45), None)
                .is_err(),
            "45s must be rejected (must be >= 46s)"
        );
        assert!(
            db.create_sentence_below(pid, Some(initial[0].id), Some(61), None)
                .is_err(),
            "61s (1:01) must be rejected (must be <= 60s = 1:00)"
        );

        let (created, after_create, min_sec, max_sec) = db
            .create_sentence_below(pid, Some(initial[0].id), None, None)
            .unwrap();
        assert_eq!(min_sec, 46);
        assert_eq!(max_sec, 60);
        assert_eq!(created.text, "");
        assert!(created.is_edited);
        assert!(created.start_sec >= 46.0 && created.start_sec <= 60.0);
        assert_eq!(created.start_sec.fract(), 0.0, "Seconds must be integers");
        assert_eq!(after_create.len(), 4);
        assert_eq!(after_create[1].id, created.id);

        // Adjust slider on created block to boundaries 46 and 60 (1:00), rejecting 61
        let (at_46, _) = db
            .update_sentence(pid, created.id, "", Some(46))
            .unwrap();
        assert_eq!(at_46.start_sec, 46.0);
        let (at_60, _) = db
            .update_sentence(pid, created.id, "Blocco inserito a 1:00", Some(60))
            .unwrap();
        assert_eq!(at_60.start_sec, 60.0);
        assert_eq!(at_60.text, "Blocco inserito a 1:00");
        assert!(db.update_sentence(pid, created.id, "Fuori", Some(61)).is_err());

        // Zero-gap check: block at 61s and block below at 62s have NO integer between them
        assert!(
            db.create_sentence_below(pid, Some(initial[1].id), None, None)
                .is_err(),
            "61s followed by 62s has no integer strictly between them"
        );

        // Creating below the very last block (62s, duration 120s) allows [63, 120]
        let (tail_created, _, tail_min, tail_max) = db
            .create_sentence_below(pid, Some(initial[2].id), Some(75), None)
            .unwrap();
        assert_eq!((tail_min, tail_max), (63, 120));
        assert_eq!(tail_created.start_sec, 75.0);

        // Creating a block AT duration boundary (120s) succeeds, and creating ANOTHER block past 120s MUST fail
        let (at_end, _, _, _) = db
            .create_sentence_below(pid, Some(tail_created.id), Some(120), None)
            .unwrap();
        assert!(
            db.create_sentence_below(pid, Some(at_end.id), None, None).is_err(),
            "Must forbid infinite block creation past lecture duration (120s)"
        );
        db.delete_sentence(pid, at_end.id).unwrap();

        // Cancel/delete tail created block
        let after_del = db.delete_sentence(pid, tail_created.id).unwrap();
        assert_eq!(after_del.len(), 4);

        // Contiguous sentence split + Cancel rollback & rightward slider retiming without dead gaps:
        // Replace with contiguous [45..61] and [61..70], create block (clamps [45..61] -> [45..60]), then Cancel -> restores 61.0!
        let (db2, dir2, pid2) = sample_test_db("cancel_restore_and_section_bounds");
        db2.replace_sentences(
            pid2,
            &[
                (45.0, 61.0, "Contiguo A.".into(), "Contiguo A.".into()),
                (61.0, 70.0, "Contiguo B.".into(), "Contiguo B.".into()),
            ],
        )
        .unwrap();
        let c_init = db2.list_sentences(pid2).unwrap();
        let (c_new, c_after, _, _) = db2
            .create_sentence_below(pid2, Some(c_init[0].id), None, None)
            .unwrap();
        assert_eq!(c_after[0].end_sec, 60.0);
        let c_restored = db2.delete_sentence(pid2, c_new.id).unwrap();
        assert_eq!(
            c_restored[0].end_sec, 61.0,
            "Cancelling/deleting newly created sentence must restore upper contiguous end_sec"
        );

        // Create at 50s -> [45..50] & [50..61], then move slider right to 56s -> [45..56] & [56..61] (no dead gap),
        // then merge with below while adjusting slider to 48s!
        let (c_split, _, _, _) = db2
            .create_sentence_below(pid2, Some(c_init[0].id), Some(50), None)
            .unwrap();
        let (_, c_moved) = db2
            .update_sentence(pid2, c_split.id, "Split spostato", Some(56))
            .unwrap();
        assert_eq!(c_moved[0].end_sec, 56.0);
        assert_eq!(c_moved[1].start_sec, 56.0);
        let (c_merged, c_merged_all) = db2
            .merge_sentence_with_below_with_time(
                pid2,
                c_split.id,
                Some("Unito a 48"),
                None,
                Some(48),
            )
            .unwrap();
        assert_eq!(c_merged.start_sec, 48.0);
        assert_eq!(c_merged_all[0].end_sec, 48.0);

        // Summary section bounds at end of lecture (120s): section at [119..120] cannot create another section past 120s
        db2.replace_sections(pid2, &[(0.0, 120.0, "Sezione 1".into(), "- Punto".into())])
            .unwrap();
        let s_init = db2.list_sections(pid2).unwrap();
        let (sec_119, _, s_min, s_max) = db2
            .create_section_below(pid2, Some(s_init[0].id), Some(119), Some("Coda"), Some(""))
            .unwrap();
        assert_eq!((s_min, s_max), (1, 119));
        assert!(
            db2.create_section_below(pid2, Some(sec_119.id), None, None, None)
                .is_err(),
            "Section starting at 119s in a 120s lecture must not allow creating sections past 120s"
        );
        let _ = std::fs::remove_dir_all(&dir2);

        // Merge first block (45s) with created block below (60s)
        let (merged, after_merge) = db
            .merge_sentence_with_below(pid, initial[0].id, None, None)
            .unwrap();
        assert_eq!(after_merge.len(), 3);
        assert_eq!(merged.start_sec, 45.0);
        assert!(merged.end_sec >= 60.0);
        assert_eq!(merged.text, "Primo blocco. Blocco inserito a 1:00");
        for (expected_seq, row) in after_merge.iter().enumerate() {
            assert_eq!(row.seq_index, expected_seq as i64);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
