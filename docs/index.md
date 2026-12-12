# LectureTranscriber

🌐 **Language / Lingua:** **English** · [**🇮🇹 Leggi la documentazione in Italiano →**](https://dylanfesta.github.io/LectureTranscriber/it/) *(or use the language switcher in the top header)*

## Intro

**LectureTranscriber** is a cross-platform, multi-tab **Tauri v2 + Rust** desktop application for turning recorded university lectures and academic talks into an inspectable, synced, and editable study workspace—using cloud Speech-to-Text and LLM APIs on **OpenRouter** (or equivalent gateways), with **zero local Whisper or heavy local model downloads required**.

Load lectures in **three formats**:

1. **YouTube Links** (`youtube.com/watch?v=...`, `youtu.be/...`, `youtube.com/live/...` — downloaded locally via `yt-dlp`, with automatic standalone `yt-dlp` updates and optional browser-session cookie fallback).
2. **Local Video Files** (`.mp4`, `.mkv`, `.webm`, `.mov`, `.avi`, `.m4v`).
3. **Local Audio Files** (`.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`, `.opus`, `.aac`).

*This work was supported in part by complimentary access to Google Antigravity and Gemini 4 Carbon to accelerate scientific workflows. I thank the Antigravity team for their generosity.*

```mermaid
flowchart LR
    SRC["1. Lecture Source\n(YouTube Link, Video File, Audio File)"] --> AUDIO["2. FFmpeg 16 kHz Trace\n(Silence-Aware ~10 min Chunks)"]
    AUDIO --> STT["3. Cloud Speech-to-Text\n(5 Models · Italian & Multilingual)"]
    STT --> LLM["4. Optional AI Post-Processing\n(Cleanup + >= 1–2+ min Slide Sections)"]
    LLM --> WS["5. 3-Pane Synced Workspace\n(Player + Editable Transcript & Summary + Exports)"]
```

!!! warning "Experimental Alpha Software & API Spending Limits"
    - **Set an API Key Spending Cap**: Transcribing an hour of lecture audio typically costs only a few cents on OpenRouter. Because this is early alpha software, **always use an API key configured with a small maximum spending limit** (for example, a $2–$5 cap on OpenRouter).
    - **Provided As-Is**: Released into the public domain under **CC0-1.0** without warranty of any kind—use at your own risk!

---

## Key Highlights

- **Cloud-Only Speech-to-Text (Zero Local Models Needed)**:
    - Extracts a compact 16 kHz mono speech trace via `ffmpeg` and splits multi-hour lectures at natural speaker pauses (`silencedetect`) with exact cumulative timestamp offsets.
    - First-class presets for **Whisper Large V3 Turbo**, **Whisper Large V3**, **MAI-Transcribe 2.5**, **ElevenLabs Scribe v2**, and **NVIDIA Parakeet (TDT 0.6B v3)**.
- **Italian & Multilingual First**:
    - Complete bilingual User Interface (**English `EN`** & **Italiano `IT`**).
    - Explicit **Spoken Language** selection (defaulting to **Italiano `it`**, supported across all 5 built-in Speech-to-Text models).
- **Optional Cleanup & >= 1–2+ Minute Slide-Section Summaries**:
    - Index-locked LLM transcript cleanup removes spoken disfluencies and fixes academic terminology without shifting sentence timestamps or overwriting manual edits.
    - Summarizes lectures into self-contained sections spanning **at least 1–2+ minutes of audio each** (matching 1–2 slides or a coherent subsection), with built-in presets including **Gemini 4 Hydrogen**, **Gemini 4 Neon**, **Gemini 2.5 Flash**, **GPT-4o Mini**, **Claude 3.5 Haiku**, and **Llama 3.3 70B**.
- **Multi-Tab 3-Pane Synced Player, Single-Block Markdown Editor & Exports**:
    - Keep multiple lecture projects open simultaneously in tabs while new recordings transcribe in the background.
    - **Single-click** any transcript sentence or summary section card to jump the player directly to that keypoint.
    - **Subtle active sentence highlight** in the transcript alongside a **slower section-to-section highlight** in the summary.
    - Edit text and lightweight Markdown inline—only one block is editable at a time, automatically closing and saving the previous block when you open another.
    - Export **Transcripts** (`.md`, `.txt`, `.srt`), **Section Summaries** (`.md`, `.txt`), and **Video Frames as `.png`** slides right from the player navigator.

---

## Where to Go Next

- **[Installation & First Launch](installation.md)** — 1-click installers for Windows (`.exe`/`.msi`), macOS Apple Silicon & Intel (`.dmg` + Gatekeeper note), and Linux (`.deb`, `.AppImage`, `.rpm`), plus `ffmpeg` / `yt-dlp` setup and building from source.
- **[First 5 Minutes](getting-started.md)** — Unlock or save your OpenRouter API key (`AES-256-GCM` `secrets.enc` or session-only), switch UI & spoken lecture languages, and launch your first multi-tab transcription.
- **[Speech & Summary Models (Italian Ready)](models-and-languages.md)** — Compare all 5 built-in Speech-to-Text models, Italian (`it`) handling, and Cleanup/Summarization LLMs (**Gemini 4 Hydrogen & Neon**).
- **[Synced Workspace, Editing & Exports](workspace-and-exports.md)** — Single-click keypoint seeking, single-block auto-save Markdown editing, 4 Dark/Light color palettes, and `.md` / `.txt` / `.srt` / `.png` exports.

---

## FAQs

### Do I need a GPU or gigabytes of disk space for local Whisper models?

No! LectureTranscriber is strictly **API-only** for Speech-to-Text and optional LLM summarization. Your computer only runs `ffmpeg` locally to extract a lightweight 16 kHz mono audio trace (a few megabytes per lecture) and `yt-dlp` when downloading YouTube links.

### Can I use a single API key for both Speech-to-Text and Section Summaries?

Yes. With **OpenRouter** (the default provider), one single `sk-or-v1-...` API key routes all 5 Speech-to-Text models (`/api/v1/audio/transcriptions`) as well as all Cleanup & Summarization LLMs (`/api/v1/chat/completions`). You can also store additional keys for direct providers (Groq, ElevenLabs Direct, OpenAI, or custom gateways) and switch or delete them anytime in **⚙ Options → Stored API Keys**.

### What happens if YouTube blocks anonymous `yt-dlp` downloads?

LectureTranscriber automatically downloads and verifies an up-to-date standalone `yt-dlp` binary into `~/LectureTranscriber/bin/` when your system `yt-dlp` is outdated, strips playlist query parameters from single-video watch links, passes local JS runtimes (`node` / `deno` / `quickjs`), and—in **Auto** mode—falls back to your logged-in desktop browser cookies (or `~/LectureTranscriber/cookies.txt`) if YouTube asks to reload or verify.
