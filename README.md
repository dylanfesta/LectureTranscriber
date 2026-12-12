# LectureTranscriber

[![Download Latest Release](https://img.shields.io/github/v/release/dylanfesta/LectureTranscriber?include_prereleases&label=Download%20Desktop%20App&style=for-the-badge&logo=github&color=2ea44f)](https://github.com/dylanfesta/LectureTranscriber/releases/latest)
[![Read Documentation (EN)](https://img.shields.io/badge/Docs%20(EN)-GitHub%20Pages-2563eb?style=for-the-badge&logo=readthedocs&logoColor=white)](https://dylanfesta.github.io/LectureTranscriber/)
[![Leggi Documentazione (IT)](https://img.shields.io/badge/Docs%20(IT)-Italiano-0284c7?style=for-the-badge&logo=readthedocs&logoColor=white)](https://dylanfesta.github.io/LectureTranscriber/it/)

[![Docs Deployment](https://github.com/dylanfesta/LectureTranscriber/actions/workflows/docs.yml/badge.svg)](https://github.com/dylanfesta/LectureTranscriber/actions/workflows/docs.yml)
[![License: CC0-1.0](https://img.shields.io/badge/License-CC0_1.0-lightgrey.svg)](http://creativecommons.org/publicdomain/zero/1.0/)
[![Status: Experimental Alpha](https://img.shields.io/badge/status-alpha%20%2F%20experimental-orange.svg)](https://github.com/dylanfesta/LectureTranscriber/releases/latest)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-blue.svg)](#download-desktop-app)
[![Italian Ready](https://img.shields.io/badge/Italiano%20%26%20English-UI%20%2B%20Docs%20%2B%205%20STT%20Models-2ea44f.svg)](#supported-speech-to-text-models--italian-support)

🌐 **Language / Lingua:** **English** · [**🇮🇹 Leggi questo README in Italiano →**](README.it.md) · [**Documentation (EN)**](https://dylanfesta.github.io/LectureTranscriber/) · [**Documentazione (IT)**](https://dylanfesta.github.io/LectureTranscriber/it/)

## Intro

**LectureTranscriber** is a multi-tab desktop app built with **Tauri v2 and Rust** for turning recorded university lectures and talks into an interactive, inspectable, and editable study workspace—using cloud Speech-to-Text and LLM APIs on **OpenRouter** (or compatible gateways), with **zero local Whisper or heavy local model downloads required**.

Load lectures from **three source formats**:
1. **YouTube Links** (`youtube.com/watch?v=...`, `youtu.be/...`, `youtube.com/live/...` — downloaded locally via `yt-dlp`)
2. **Local Video Files** (`.mp4`, `.mkv`, `.webm`, `.mov`, `.avi`, `.m4v`)
3. **Local Audio Files** (`.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`, `.opus`, `.aac`)

### How It Works

1. **Audio Trace Extraction & Silence-Aware Chunking**: `ffmpeg` extracts a clean 16 kHz mono speech audio trace and automatically splits multi-hour lectures (~10 minutes per chunk, snapping to natural speaker pauses via `silencedetect`) with exact timestamp offsetting so long university lectures never hit API payload limits or cut mid-word.
2. **Cloud Speech-to-Text with Explicit Spoken Language Selection**: Sends audio to **OpenRouter** (or Groq, ElevenLabs Direct, OpenAI, or any custom OpenAI-compatible gateway) using your choice of state-of-the-art Speech-to-Text models—all supporting **Italian (`it`)** alongside English and major world languages.
3. **Loading Screen & Multi-Tabs**: Each lecture opens in its own tab with a step-by-step progress screen. You can open multiple tabs and work on one lecture while another downloads and transcribes in the background.
4. **Optional AI Cleanup & 1–2+ Minute Slide-Section Summaries**: Optionally cleans spoken disfluencies/punctuation (preserving exact sentence timestamps) and summarizes the lecture into self-contained thematic sections of **at least 1–2+ minutes each** (`60s`–`300s+`, matching 1–2 slides or a lecture subsection).
5. **3-Pane Synced Player & Inline Markdown Editor**:
   - **Media Player & Navigator** on the left (with playback speed `0.75×`–`2.0×`, `±10s` skip, and **`🖼 Export Frame as PNG`** for video lectures).
   - **Synced Transcript** in the center with a **subtle highlight** following the exact sentence currently being discussed—single-click any sentence to move the player to that keypoint, or double-click / click `✎ Edit` to edit text & lightweight Markdown (`**bold**`, `*italic*`, `` `code` ``), with single-block editing that automatically closes and saves your previous block when opening another.
   - **Slow-Synced Section Summary** on the right, advancing calmly from section to section as the lecture progresses—single-click any summary section to jump the player to that keypoint, and double-click or click `✎ Edit` to refine it in Markdown.
6. **One-Click Exports**: Export the **Transcript** (`.md`, `.txt`, `.srt`), the **Section Summary** (`.md`, `.txt`), and **Video Frames as lossless `.png`** slides.

*This work was supported in part by complimentary access to Google Antigravity and Gemini 4 Carbon to accelerate scientific workflows. I thank the Antigravity team for their generosity.*

> [!WARNING]
> **Experimental Alpha Software & API Spending Limits**
> - **API Key Safety:** Transcribing an hour of lecture audio typically costs only a few cents on OpenRouter. Because this software is experimental, **always configure your API keys with a small maximum spending limit** (e.g., a \$2–\$5 cap on OpenRouter).
> - **Provided As-Is:** Released into the public domain under **CC0-1.0** without warranty of any kind—use at your own risk!

---

## Download Desktop App

Grab the pre-built installer for your platform below, or browse [**All Releases →**](https://github.com/dylanfesta/LectureTranscriber/releases/latest). For prerequisite `ffmpeg` / `yt-dlp` installation notes, model tables, and a 5-minute walkthrough, see the **[Full User Documentation →](https://dylanfesta.github.io/LectureTranscriber/)**.

| Operating System | Primary Installer (1-Click Download) | Alternative Formats |
| :--- | :--- | :--- |
| **Windows** (x64) | [**⬇ Download `.exe` Setup**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Windows_x64-setup.exe) | [`.msi` Installer](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Windows_x64.msi) |
| **macOS** (Apple Silicon M1–M4) | [**⬇ Download `.dmg` (Apple Silicon)**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_macOS_AppleSilicon.dmg) | — |
| **macOS** (Intel x64) | [**⬇ Download `.dmg` (Intel x64)**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_macOS_Intel.dmg) | — |
| **Linux** (x86_64) | [**⬇ Download `.deb` (Ubuntu / Debian)**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_amd64.deb) | [`.AppImage` (Universal)](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_amd64.AppImage) · [`.rpm` (Fedora / RHEL)](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_x86_64.rpm) |

**Documentation Quick Links (EN):**
[Installation & Prerequisites](https://dylanfesta.github.io/LectureTranscriber/installation/) · [First 5 Minutes](https://dylanfesta.github.io/LectureTranscriber/getting-started/) · [Speech Models & Italian Support](https://dylanfesta.github.io/LectureTranscriber/models-and-languages/) · [Synced Workspace, Editing & Exports](https://dylanfesta.github.io/LectureTranscriber/workspace-and-exports/)

**Documentazione Rapida (IT):**
[Panoramica](https://dylanfesta.github.io/LectureTranscriber/it/) · [Installazione e Prerequisiti](https://dylanfesta.github.io/LectureTranscriber/it/installation/) · [I Primi 5 Minuti](https://dylanfesta.github.io/LectureTranscriber/it/getting-started/) · [Modelli Audio e Supporto Italiano](https://dylanfesta.github.io/LectureTranscriber/it/models-and-languages/) · [Spazio di Lavoro, Modifica ed Esportazioni](https://dylanfesta.github.io/LectureTranscriber/it/workspace-and-exports/)

---

## Supported Speech-to-Text Models & Italian Support

Both the **User Interface** (`EN` / `IT` switcher in the header) and the **Spoken Audio Language** treat **Italian (`it`)** as a first-class citizen. All five built-in Speech-to-Text models explicitly support Italian language selection:

| Speech-to-Text Model | Canonical OpenRouter Model ID | Vendor | Italian (`it`) Selection | Notes |
| :--- | :--- | :--- | :---: | :--- |
| **Whisper Large V3 Turbo** | `openai/whisper-large-v3-turbo` | OpenAI | ✅ `language: "it"` | Fast, low-cost 99-language transcription with strong Italian accuracy. |
| **Whisper Large V3** | `openai/whisper-large-v3` | OpenAI | ✅ `language: "it"` | Full flagship model for noisy lecture halls and dense academic terminology. |
| **MAI-Transcribe 2.5** | `microsoft/mai-transcribe-2.5` | Microsoft AI | ✅ `language: "it"` | 60+ languages; handles Italian lectures with English technical code-switching cleanly. |
| **ElevenLabs Scribe v2** | `elevenlabs/scribe-v2` (`scribe_v2` direct) | ElevenLabs | ✅ `language: "it"` / `language_code: "it"` | 90+ languages with word-level timestamps and natural punctuation. |
| **NVIDIA Parakeet** | `nvidia/parakeet-tdt-0.6b-v3` | NVIDIA | ✅ `language: "it"` | Multilingual **v3** FastConformer-TDT covering 25 European languages including Italian. |

---

## Themes & Reading Typography

Inspired by [RSS-DecisionRanking4Science](https://github.com/dylanfesta/RSS-DecisionRanking4Science), LectureTranscriber includes:
- **4 Color Palettes** × **Dark & Light Modes**: *Slate Blue*, *Botanical Green*, *Dandelion Gold*, and *Warm Salmon*.
- **Reading Typography**: Switch between *Sans-serif* and *Academic Serif* at four reading scales (`SM`, `MD`, `LG`, `XL`).
- **Encrypted Key Store**: Optional PBKDF2-HMAC-SHA256 (600,000 iterations) + AES-256-GCM encrypted `secrets.enc` key storage (or in-memory session-only key / `OPENROUTER_API_KEY` environment variable).

---

## Technical Architecture & Repository Layout

```text
LectureTranscriber/
├── src/                               # Vanilla HTML/CSS/JS frontend (embedded via include_str!)
│   ├── index.html                     # Multi-tab bar, New Lecture setup, Loading view, 3-pane Workspace & <dialog> modals
│   ├── styles.css                     # 4 Light/Dark CSS custom-property palettes & responsive 3-pane layout
│   ├── i18n.js                        # Complete English (en) & Italiano (it) UI translations
│   └── app.js                         # Multi-tab state, O(1) synced sentence/section highlighting, inline Markdown editor
├── src-tauri/                         # Rust backend (Tauri v2 + Axum loopback server with HTTP 206 Range media streaming)
│   ├── Cargo.toml                     # Crate `lecture-transcriber` (`desktop` feature default)
│   ├── tauri.conf.json                # Bundle metadata & window configuration
│   └── src/
│       ├── main.rs                    # Desktop Tauri GUI or `--headless-port` loopback server entrypoint
│       ├── lib.rs                     # AppState, async job manager, Tauri IPC + HTTP 206 Range media server & tests
│       ├── database.rs                # SQLite WAL schema (settings, projects/tabs, sentences, summary sections)
│       ├── sqlite_conn.rs             # Safe FFI wrapper around bundled libsqlite3-sys
│       ├── crypto_store.rs            # PBKDF2-HMAC-SHA256 + AES-256-GCM encrypted API key store
│       ├── http_client.rs             # Proxy & system/custom CA certificate aware reqwest client
│       ├── media_pipeline.rs          # yt-dlp download, ffprobe check, 16kHz mono extraction, chunking & PNG frame export
│       ├── stt_client.rs              # OpenRouter / OpenAI-multipart / ElevenLabs STT client for all 5 models + Italian
│       ├── transcript_aligner.rs      # Abbreviation-aware Italian/English word & segment sentence aligner
│       ├── llm_processor.rs           # Index-locked transcript cleanup & >= 1–2+ min lecture section summarizer
│       ├── exporters.rs               # Markdown (.md), Plain Text (.txt), SubRip (.srt) & PNG frame export helpers
│       └── os_dialogs.rs              # Cross-platform native file open/save dialogs (zenity/kdialog, osascript, WinForms)
├── tests/
│   ├── frontend.test.mjs              # Node.js unit tests for EN/IT i18n parity, XSS-safe Markdown & playback sync
│   └── e2e_browser.py                 # Live headless Firefox (Marionette) E2E test against compiled Rust server
├── .github/workflows/                 # CI/CD workflows for GitHub Pages docs (`docs.yml`) & multi-OS releases (`release.yml`)
├── docs/ & mkdocs.yml                 # Bilingual (EN + IT) MkDocs Material documentation source
├── README.md & README.it.md           # English & Italian repository overview and setup guides
├── AGENTS.md                          # Architecture, REST/IPC API reference & developer/agent guide
├── scripts/set-version.sh             # Single-command SemVer + WiX MSI version synchronizer
└── lecture-transcriber                # Local developer & headless server launcher script
```

### Local Data Folder

By default, LectureTranscriber stores all data in `~/LectureTranscriber` (override via `--data-dir <path>` or `LECTURE_TRANSCRIBER_DATA_DIR`):
- `lectures.db` — SQLite WAL database (projects, open tabs, edited sentences, edited summary sections, settings)
- `secrets.enc` — AES-256-GCM encrypted API keys (if saved to disk)
- `media/` — Downloaded YouTube lectures & extracted 16 kHz audio traces
- `exports/` — Exported `.md` / `.txt` / `.srt` transcripts, summaries, and `.png` lecture slide frames

---

## Build, Test & Run Commands

**Prerequisites:**
- **Rust** (stable) and **Node.js** (LTS)
- **`ffmpeg`** (with `ffprobe`) in `PATH` for audio extraction and PNG video frame export
- **`yt-dlp`** in `PATH` for downloading YouTube lecture links
- On Linux for desktop GUI builds: Tauri v2 WebKit2GTK packages (`libwebkit2gtk-4.1-dev` on Ubuntu/Debian or `webkit2gtk4.1-devel` on Fedora)

```bash
# 1. Run the full Rust unit & end-to-end integration test suite + lints
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# 2. Run the Frontend i18n, XSS-safe Markdown, Sync Engine & Live Headless Browser E2E tests
node --check src/app.js
node tests/frontend.test.mjs
python3 tests/e2e_browser.py

# 3. Launch the Tauri desktop app (or headless server via ./lecture-transcriber --headless-port 8788)
./lecture-transcriber

# 4. Build headless loopback server binary ONLY (no WebKitGTK needed)
cargo build --release --manifest-path src-tauri/Cargo.toml --no-default-features

# 5. Verify version sync across Cargo.toml, tauri.conf.json, package.json & index.html
./scripts/set-version.sh --check
```

---

## License

Dedicated to the public domain under **[CC0 1.0 Universal (CC0-1.0)](./LICENSE)**. Provided strictly **as-is**, without warranty of any kind.
