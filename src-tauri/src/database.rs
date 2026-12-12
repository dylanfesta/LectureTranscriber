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

    pub fn list_sentences(&self, project_id: i64) -> Result<Vec<TranscriptSentence>, String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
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

    pub fn update_sentence_text(
        &self,
        project_id: i64,
        sentence_id: i64,
        new_text: &str,
    ) -> Result<TranscriptSentence, String> {
        let now = Utc::now().to_rfc3339();
        {
            let guard = self.conn.lock().map_err(|e| e.to_string())?;
            let changed = guard.execute(
                r#"
                UPDATE transcript_sentences
                SET text = ?1, is_edited = 1
                WHERE id = ?2 AND project_id = ?3
                "#,
                &[new_text.into(), sentence_id.into(), project_id.into()],
            )?;
            if changed == 0 {
                return Err(format!(
                    "Sentence {sentence_id} not found in project {project_id}"
                ));
            }
            let _ = guard.execute(
                "UPDATE projects SET updated_at = ?1 WHERE id = ?2",
                &[now.into(), project_id.into()],
            );
        }
        let all = self.list_sentences(project_id)?;
        all.into_iter()
            .find(|s| s.id == sentence_id)
            .ok_or_else(|| "Updated sentence could not be loaded".to_string())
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

    pub fn list_sections(&self, project_id: i64) -> Result<Vec<SummarySection>, String> {
        let guard = self.conn.lock().map_err(|e| e.to_string())?;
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

    pub fn update_section(
        &self,
        project_id: i64,
        section_id: i64,
        new_title: Option<&str>,
        new_markdown: &str,
    ) -> Result<SummarySection, String> {
        let current_sections = self.list_sections(project_id)?;
        let cur = current_sections
            .iter()
            .find(|s| s.id == section_id)
            .ok_or_else(|| format!("Section {section_id} not found in project {project_id}"))?;
        let title_final = new_title
            .map(|t| t.trim())
            .filter(|t| !t.is_empty())
            .unwrap_or(&cur.title);
        let now = Utc::now().to_rfc3339();
        {
            let guard = self.conn.lock().map_err(|e| e.to_string())?;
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
            let _ = guard.execute(
                "UPDATE projects SET updated_at = ?1 WHERE id = ?2",
                &[now.into(), project_id.into()],
            );
        }
        let updated = self.list_sections(project_id)?;
        updated
            .into_iter()
            .find(|s| s.id == section_id)
            .ok_or_else(|| "Updated section could not be loaded".to_string())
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
