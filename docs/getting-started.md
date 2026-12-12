# First 5 Minutes

## 1. Configure Your API Key

1. When you launch LectureTranscriber, the **API Key** prompt opens automatically (asking for your API key on first run, or for your encryption password if `secrets.enc` is already saved on disk; you can also click **API Key** in the top-right header at any time).
2. Keep **OpenRouter** selected (recommended—one single API key unlocks all 5 Speech-to-Text models plus Gemini/GPT/Claude/Llama for optional section summaries) or select Groq / ElevenLabs Direct / OpenAI / Custom Gateway.
3. Paste your API key (`sk-or-v1-...`).
4. Either encrypt it on disk with an AES-256-GCM password (`~/LectureTranscriber/secrets.enc`) or check **Session only (keep in memory, don't save on disk)**.
5. You can add keys for additional providers, rotate or reset your encryption password from the **API Key** menu, and remove individual or all stored keys inside **⚙ Options → Stored API Keys**.

!!! warning "Set a Small Spending Cap"
    Always configure a small spending limit (e.g., \$2–\$5) on your OpenRouter API key.

## 2. Choose Interface & Spoken Lecture Language

- Toggle **UI: `EN` / `IT`** in the top header to switch the entire interface between **English** and **Italiano** at any time.
- In the **New Lecture** tab, select the **Language Spoken in Lecture** (defaults to **Italiano (`it`)**).

## 3. Load a Lecture & Transcribe

1. Pick your input format: **YouTube Link**, **Video File**, or **Audio File**.
2. Choose a Speech-to-Text model (e.g. **Whisper Large V3 Turbo**, **MAI-Transcribe 2.5**, **ElevenLabs Scribe v2**, **Whisper Large V3**, or **NVIDIA Parakeet v3**).
3. Decide whether to enable **Clean transcript text** and **Summarize into self-contained lecture sections** (1–5+ minutes per section, defaulting to 2 minutes).
4. Click **Extract Audio & Start Transcription**. While the loading screen runs, you can click **`+ New Lecture`** to open another tab and work on multiple projects concurrently!
