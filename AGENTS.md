# LectureTranscriber — Architecture & Developer / AI Agent Guide

**LectureTranscriber** is a cross-platform multi-tab **Tauri v2 + Rust** desktop application (with a dual headless loopback HTTP server mode) for transcribing, inspecting, cleaning, summarizing, and editing recorded university lectures from **YouTube links**, **video files**, and **audio files** using cloud Speech-to-Text and LLM APIs on **OpenRouter** (or compatible gateways), with first-class **Italian (`it`)** and **English (`en`)** support and zero local Whisper model downloads.

---

## 1. Local Data Folder & Storage Layout

By default, LectureTranscriber stores all persistent state inside `~/LectureTranscriber` (overridable via `--data-dir <path>` or `LECTURE_TRANSCRIBER_DATA_DIR`):

```text
~/LectureTranscriber/                 # Active Data Folder
├── lectures.db                       # SQLite WAL database (settings, projects/tabs, sentences, sections)
├── secrets.enc                       # Optional PBKDF2-HMAC-SHA256 (600k iter) + AES-256-GCM encrypted API keys
├── cookies.txt                       # Optional Netscape-format YouTube cookies file for lock-free auth
├── bin/                              # Auto-provisioned SHA-256-verified standalone yt-dlp binary
├── media/
│   ├── uploads/                      # Streamed local media uploads (auto-cleaned when unreferenced)
│   └── <project_uid>/                # Downloaded YouTube video, browser-remuxed stream & 16 kHz mono chunks
└── exports/                          # Default target for exported .md/.txt/.srt files & .png video frames
```

### Key Architectural Principles

1. **Dual Desktop Tauri IPC + Axum HTTP 206 Range Media Server**:
   - In desktop GUI mode (`./lecture-transcriber`), API mutations and queries travel over Tauri IPC (`api_dispatch`), while an embedded `127.0.0.1` Axum listener serves `<video>` / `<audio>` streams via `tower_http::services::ServeFile` with full `206 Partial Content` byte-range seeking and zero-copy streaming file uploads (`POST /api/upload-media`).
   - Passing `--headless-port <PORT>` launches the exact same Rust backend and embedded frontend (`include_str!`) as a standalone loopback web server without requiring WebKitGTK or an X11/Wayland display.
2. **Silence-Aware FFmpeg 16 kHz Audio Pipeline (`media_pipeline.rs`)**:
   - YouTube URLs are validated strictly against flag/argument injection (`--` delimiter + host allowlist), canonicalized to strip playlist query params (`&list=`, `&index=`) from single-video watch links, and downloaded via `yt-dlp` (with SHA-256-verified auto-provisioning into `<data_dir>/bin/`, `--js-runtimes` auto-discovery, and `cookies.txt` / `--cookies-from-browser` retry fallbacks).
   - `ffprobe` inspects audio/video streams; non-browser containers (e.g. `.mkv`, `.avi`) are remuxed/transcoded into browser-playable MP4 when needed.
   - `ffmpeg` extracts a 16 kHz mono speech trace and splits long lectures (~10-minute chunks) at natural speaker pauses detected via `silencedetect`, preserving exact cumulative chunk start offsets.
3. **Cloud Speech-to-Text with Explicit Spoken Language & Multi-Tier Fallbacks (`stt_client.rs`)**:
   - Built-in presets for all 5 target lecture STT models, every one supporting **Italian (`it`)**:
     - `openai/whisper-large-v3-turbo` (**Whisper Large V3 Turbo**)
     - `openai/whisper-large-v3` (**Whisper Large V3**)
     - `microsoft/mai-transcribe-2.5` (**MAI-Transcribe 2.5**)
     - `elevenlabs/scribe-v2` / `scribe_v2` (**ElevenLabs Scribe v2**)
     - `nvidia/parakeet-tdt-0.6b-v3` (**NVIDIA Parakeet TDT 0.6B v3** — 25 European languages incl. Italian)
   - Automatic OpenRouter JSON (`input_audio` base64), OpenAI-compatible `multipart/form-data`, and ElevenLabs direct (`/v1/speech-to-text`) wire-protocol support, with graceful parameter fallbacks (`["segment", "word"]` → `["word"]` → `verbose_json` → minimal payload, plus final language-omitted fallback on HTTP `400 | 404 | 422` if an auto-detect-only provider rejects `language`).
4. **Index-Locked Transcript Cleanup & >= 1–2+ Min Slide-Section Summaries (`llm_processor.rs`)**:
   - Built-in OpenRouter LLM presets include **`google/gemini-4-hydrogen`** (*Gemini 4 Hydrogen*) and **`google/gemini-4-neon`** (*Gemini 4 Neon*) alongside `google/gemini-2.5-flash`, `openai/gpt-4o-mini`, `anthropic/claude-3.5-haiku`, and `meta-llama/llama-3.3-70b-instruct`, with `16384` `max_tokens` capping, `finish_reason == "length"` auto-recovery (`32768` / low-effort reasoning), and `HTTP 402` credit-cap step-downs.
   - Transcript cleanup sends batched `{id, text}` pairs and updates `transcript_sentences` in place (`WHERE is_edited = 0`), never shifting timestamps or overwriting manual user edits.
   - Section summarization partitions lectures (with 40-minute windowing for multi-hour recordings) and runs `enforce_section_constraints` so sections are contiguous across `[0 .. duration_sec]` and each spans at least `min_section_seconds` (`60s` to `900s`, default `120s` = 2 min) whenever total lecture length permits.
5. **Multi-Tab 3-Pane Frontend & XSS-Safe Inline Markdown Editor (`src/`)**:
   - Complete English (`en`) and Italian (`it`) UI localization (`src/i18n.js`) + 4 dark/light color palettes (*Slate Blue*, *Botanical Green*, *Dandelion Gold*, *Warm Salmon*).
   - Binary-search `O(log N)` playback synchronization with breath-pause hold (`findActiveSentenceIndex`) for subtle sentence highlighting alongside slower section-to-section summary tracking (`findActiveSectionIndex`).
   - Inline `<textarea>` Markdown editing on both transcript sentences and summary sections, with HTML escaping before Markdown token expansion.
   - **Browser Support Policy**: Targets modern Tauri v2 system WebViews (WebKit2GTK 4.1, WKWebView, WebView2) and evergreen browsers; uses Baseline Widely Available features plus progressive `<dialog closedby="any">` with a lightweight JS backdrop-click fallback.

---

## 2. Launcher & Headless CLI / Server Usage (`./lecture-transcriber`)

```bash
# Launch the desktop Tauri v2 GUI (uses compiled binary or falls back to cargo run)
./lecture-transcriber

# Launch with a custom isolated Data Folder
./lecture-transcriber --data-dir /path/to/custom_lectures_dir

# Run headless loopback HTTP server (no GUI window needed — ideal for browser or automation)
./lecture-transcriber --headless-port 8788 --data-dir /tmp/lt_workspace
```

---

## 3. Loopback HTTP REST & Tauri IPC API Reference

All JSON endpoints below are served identically by `dispatch_api_request` via Tauri IPC (`invoke("api_dispatch", { method, path, body })`) and over HTTP when running `--headless-port`:

- `GET /api/bootstrap` — Returns app version, loopback URL, data/exports paths, settings, auth status, providers, 5 STT models, LLM models, spoken languages, and open/all projects.
- `GET /api/settings` / `PUT /api/settings` — Read or update UI language, default spoken language, per-provider STT/LLM base URLs, and post-processing defaults.
- `GET /api/auth/status`, `POST /api/auth/save`, `POST /api/auth/change-password`, `POST /api/auth/unlock`, `POST /api/auth/lock`, `POST /api/auth/delete` — Manage session-only or AES-256-GCM encrypted per-provider API keys and encryption password rotation.
- `GET /api/projects?open_only=0|1` — List all saved projects or currently open project tabs.
- `POST /api/projects` — Create a new lecture project (`source_type`: `"youtube" | "video" | "audio"`, `source_input`, `spoken_language`, `stt_provider`, `stt_model`, `llm_model`, `clean_transcript`, `summarize_sections`, `min_section_seconds`) and start background processing.
- `GET /api/projects/{id}` — Fetch full project bundle (`{ project, sentences, sections }`).
- `PUT /api/projects/{id}` — Rename project, toggle `tab_open`, or persist `last_playback_sec`.
- `DELETE /api/projects/{id}` — Cancel active job, delete project from SQLite, and clean up extracted/uploaded media files.
- `POST /api/projects/{id}/cancel` / `POST /api/projects/{id}/retry` — Cancel or restart pipeline execution.
- `POST /api/projects/{id}/summarize` — Run on-demand LLM transcript cleanup (preserving `is_edited = 1` sentences) and section summarization (`min_section_seconds`).
- `PUT /api/projects/{id}/sentences/{sentence_id}` — Save inline text/Markdown edit on a transcript sentence.
- `PUT /api/projects/{id}/sections/{section_id}` — Save inline title/Markdown edit on a summary section.
- `GET /api/projects/{id}/export/transcript?format=md|txt|srt` & `POST /api/projects/{id}/export/transcript-file` — Preview or save transcript export.
- `GET /api/projects/{id}/export/summary?format=md|txt` & `POST /api/projects/{id}/export/summary-file` — Preview or save section summary export.
- `POST /api/projects/{id}/export/frame` — Extract lossless `.png` video frame at `timestamp_sec` via `ffmpeg`.
- `GET /api/projects/{id}/media` — HTTP `206 Partial Content` byte-range media stream for `<video>` / `<audio>`.
- `POST /api/upload-media?filename=...` — Streaming raw-body upload into `media/uploads/`.

---

## 4. Build, Test, Lint & Release Commands

```bash
# 1. Rust unit & end-to-end integration tests + Clippy lints
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# 2. Frontend syntax, EN/IT i18n parity, XSS-safe Markdown & sync unit tests
node --check src/app.js
node tests/frontend.test.mjs

# 3. Live headless Firefox (Marionette) end-to-end browser test
python3 tests/e2e_browser.py

# 4. Version synchronization across Cargo.toml, tauri.conf.json, package.json & index.html
./scripts/set-version.sh --check
./scripts/set-version.sh alpha   # or explicit SemVer, e.g. 0.2.0-alpha.1

# 5. Strict-build bilingual (English + Italian via mkdocs-static-i18n) MkDocs Material documentation
pip install -r docs/requirements.txt
mkdocs build --strict
```
