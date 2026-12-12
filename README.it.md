# LectureTranscriber

[![Scarica Ultima Release](https://img.shields.io/github/v/release/dylanfesta/LectureTranscriber?include_prereleases&label=Scarica%20App%20Desktop&style=for-the-badge&logo=github&color=2ea44f)](https://github.com/dylanfesta/LectureTranscriber/releases/latest)
[![Leggi Documentazione (IT)](https://img.shields.io/badge/Docs%20(IT)-Italiano-0284c7?style=for-the-badge&logo=readthedocs&logoColor=white)](https://dylanfesta.github.io/LectureTranscriber/it/)
[![Read Documentation (EN)](https://img.shields.io/badge/Docs%20(EN)-English-2563eb?style=for-the-badge&logo=readthedocs&logoColor=white)](https://dylanfesta.github.io/LectureTranscriber/)

[![Docs Deployment](https://github.com/dylanfesta/LectureTranscriber/actions/workflows/docs.yml/badge.svg)](https://github.com/dylanfesta/LectureTranscriber/actions/workflows/docs.yml)
[![License: CC0-1.0](https://img.shields.io/badge/License-CC0_1.0-lightgrey.svg)](http://creativecommons.org/publicdomain/zero/1.0/)
[![Status: Experimental Alpha](https://img.shields.io/badge/status-alpha%20%2F%20sperimentale-orange.svg)](https://github.com/dylanfesta/LectureTranscriber/releases/latest)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-blue.svg)](#scarica-lapp-desktop)
[![Pronto per l'Italiano](https://img.shields.io/badge/Italiano%20%26%20English-UI%20%2B%20Docs%20%2B%205%20Modelli%20STT-2ea44f.svg)](#modelli-speech-to-text-supportati-e-supporto-italiano)

🌐 **Lingua / Language:** **Italiano** · [**🇬🇧 Read this README in English →**](README.md) · [**Documentazione (IT)**](https://dylanfesta.github.io/LectureTranscriber/it/) · [**Documentation (EN)**](https://dylanfesta.github.io/LectureTranscriber/)

## Introduzione

**LectureTranscriber** è un'applicazione desktop multi-scheda sviluppata con **Tauri v2 e Rust** per trasformare lezioni universitarie registrate e conferenze in uno spazio di studio interattivo, ispezionabile e modificabile—utilizzando API cloud Speech-to-Text e LLM su **OpenRouter** (o gateway compatibili), **senza dover scaricare modelli Whisper o modelli pesanti in locale**.

Carica le lezioni da **tre formati sorgente**:
1. **Link YouTube** (`youtube.com/watch?v=...`, `youtu.be/...`, `youtube.com/live/...` — scaricati localmente tramite `yt-dlp`)
2. **File Video Locali** (`.mp4`, `.mkv`, `.webm`, `.mov`, `.avi`, `.m4v`)
3. **File Audio Locali** (`.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`, `.opus`, `.aac`)

### Come Funziona

1. **Estrazione Traccia Audio e Suddivisione sulle Pause**: `ffmpeg` estrae una traccia audio vocale pulita mono a 16 kHz e suddivide automaticamente lezioni di più ore (~10 minuti per blocco, agganciandosi alle pause naturali del docente tramite `silencedetect`) con calcolo esatto degli offset temporali, così le lezioni lunghe non superano mai i limiti API né tagliano le parole a metà.
2. **Cloud Speech-to-Text con Selezione Esplicita della Lingua Parlata**: Invia l'audio a **OpenRouter** (oppure Groq, ElevenLabs Direct, OpenAI o qualsiasi gateway compatibile OpenAI) usando il modello Speech-to-Text scelto—tutti e cinque supportano l'**italiano (`it`)** oltre all'inglese e alle principali lingue del mondo.
3. **Schermata di Avanzamento e Multi-Scheda**: Ogni lezione si apre nella propria scheda con una schermata di avanzamento passo-passo. Puoi aprire più schede e studiare una lezione mentre un'altra viene scaricata e trascritta in background.
4. **Pulizia AI Opzionale e Riassunti per Sezioni da 1–2+ Minuti**: Rimuove opzionalmente gli intercalari parlati e sistema la punteggiatura (preservando i timestamp esatti delle frasi) e riassume la lezione in sezioni tematiche autonome da **almeno 1–2+ minuti ciascuna** (`60s`–`300s+`, corrispondenti a 1–2 slide o a un sotto-argomento della lezione).
5. **Player Sincronizzato a 3 Pannelli ed Editor Markdown in Linea**:
   - **Player Multimediale e Navigatore** a sinistra (con velocità `0.75×`–`2.0×`, salto `±10s` ed **`🖼 Esporta Fotogramma PNG`** per le lezioni video).
   - **Trascrizione Sincronizzata** al centro con un'**evidenziazione discreta** che segue esattamente la frase pronunciata in quel momento—fai clic singolo su qualsiasi frase per portare il player a quel punto chiave, oppure doppio clic / clic su `✎ Modifica` per modificare testo e Markdown leggero (`**grassetto**`, `*corsivo*`, `` `codice` ``), con modifica a blocco singolo che chiude e salva automaticamente il blocco precedente quando ne apri un altro.
   - **Riassunto per Sezioni a Sincronizzazione Lenta** a destra, che avanza con calma da una sezione alla successiva durante la lezione—fai clic singolo su qualsiasi sezione per saltare a quel punto nel player, e doppio clic o clic su `✎ Modifica` per rifinirla in Markdown.
6. **Esportazioni con Un Clic**: Esporta la **Trascrizione** (`.md`, `.txt`, `.srt`), il **Riassunto per Sezioni** (`.md`, `.txt`) e i **Fotogrammi Video come slide `.png` senza perdita di qualità**.

*Questo lavoro è stato supportato in parte dall'accesso gratuito a Google Antigravity e Gemini 4 Carbon per accelerare i flussi di lavoro scientifici. Ringrazio il team di Antigravity per la loro generosità.*

> [!WARNING]
> **Software Sperimentale in Versione Alpha e Limiti di Spesa API**
> - **Sicurezza della Chiave API:** Trascrivere un'ora di audio di una lezione costa tipicamente pochi centesimi su OpenRouter. Poiché questo software è sperimentale, **configura sempre le tue chiavi API con un piccolo limite massimo di spesa** (ad es. un tetto di 2–5 $ su OpenRouter).
> - **Fornito Così Com'è (As-Is):** Rilasciato nel pubblico dominio con licenza **CC0-1.0** senza alcuna garanzia—usalo a tuo rischio!

---

## Scarica l'App Desktop

Scarica l'installer precompilato per la tua piattaforma qui sotto, oppure sfoglia [**Tutte le Release →**](https://github.com/dylanfesta/LectureTranscriber/releases/latest). Per le istruzioni sui prerequisiti `ffmpeg` / `yt-dlp`, le tabelle dei modelli e la guida rapida di 5 minuti, consulta la **[Documentazione Utente Completa in Italiano →](https://dylanfesta.github.io/LectureTranscriber/it/)** (disponibile anche in **[Inglese →](https://dylanfesta.github.io/LectureTranscriber/)**).

| Sistema Operativo | Installer Principale (Download con 1 Clic) | Formati Alternativi |
| :--- | :--- | :--- |
| **Windows** (x64) | [**⬇ Scarica Setup `.exe`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Windows_x64-setup.exe) | [Installer `.msi`](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Windows_x64.msi) |
| **macOS** (Apple Silicon M1–M4) | [**⬇ Scarica `.dmg` (Apple Silicon)**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_macOS_AppleSilicon.dmg) | — |
| **macOS** (Intel x64) | [**⬇ Scarica `.dmg` (Intel x64)**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_macOS_Intel.dmg) | — |
| **Linux** (x86_64) | [**⬇ Scarica `.deb` (Ubuntu / Debian)**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_amd64.deb) | [`.AppImage` (Universale)](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_amd64.AppImage) · [`.rpm` (Fedora / RHEL)](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_x86_64.rpm) |

**Documentazione Rapida (IT):**
[Panoramica](https://dylanfesta.github.io/LectureTranscriber/it/) · [Installazione e Prerequisiti](https://dylanfesta.github.io/LectureTranscriber/it/installation/) · [I Primi 5 Minuti](https://dylanfesta.github.io/LectureTranscriber/it/getting-started/) · [Modelli Audio e Supporto Italiano](https://dylanfesta.github.io/LectureTranscriber/it/models-and-languages/) · [Spazio di Lavoro, Modifica ed Esportazioni](https://dylanfesta.github.io/LectureTranscriber/it/workspace-and-exports/)

**Documentation Quick Links (EN):**
[Overview](https://dylanfesta.github.io/LectureTranscriber/) · [Installation & Prerequisites](https://dylanfesta.github.io/LectureTranscriber/installation/) · [First 5 Minutes](https://dylanfesta.github.io/LectureTranscriber/getting-started/) · [Speech Models & Italian Support](https://dylanfesta.github.io/LectureTranscriber/models-and-languages/) · [Synced Workspace, Editing & Exports](https://dylanfesta.github.io/LectureTranscriber/workspace-and-exports/)

---

## Modelli Speech-to-Text Supportati e Supporto Italiano

Sia l'**Interfaccia Utente** (selettore `EN` / `IT` nell'intestazione) sia la **Lingua Parlata nell'Audio** trattano l'**italiano (`it`)** come lingua di prima classe. Tutti i cinque modelli Speech-to-Text integrati supportano esplicitamente la selezione della lingua italiana:

| Modello Speech-to-Text | ID Canonico OpenRouter | Produttore | Selezione Italiano (`it`) | Note |
| :--- | :--- | :--- | :---: | :--- |
| **Whisper Large V3 Turbo** | `openai/whisper-large-v3-turbo` | OpenAI | ✅ `language: "it"` | Trascrizione veloce ed economica in 99 lingue con ottima accuratezza in italiano. |
| **Whisper Large V3** | `openai/whisper-large-v3` | OpenAI | ✅ `language: "it"` | Modello completo di punta per aule rumorose e terminologia accademica densa. |
| **MAI-Transcribe 2.5** | `microsoft/mai-transcribe-2.5` | Microsoft AI | ✅ `language: "it"` | 60+ lingue; gestisce ottimamente lezioni in italiano con termini tecnici in inglese. |
| **ElevenLabs Scribe v2** | `elevenlabs/scribe-v2` (`scribe_v2` diretto) | ElevenLabs | ✅ `language: "it"` / `language_code: "it"` | 90+ lingue con timestamp a livello di parola e punteggiatura naturale. |
| **NVIDIA Parakeet** | `nvidia/parakeet-tdt-0.6b-v3` | NVIDIA | ✅ `language: "it"` | FastConformer-TDT **v3** multilingue per 25 lingue europee incluso l'italiano. |

---

## Temi e Tipografia di Lettura

Ispirato a [RSS-DecisionRanking4Science](https://github.com/dylanfesta/RSS-DecisionRanking4Science), LectureTranscriber include:
- **4 Palette di Colori** × **Modalità Chiara e Scura**: *Blu Ardesia* (*Slate Blue*), *Verde Botanico* (*Botanical Green*), *Oro Tarassaco* (*Dandelion Gold*) e *Salmone Caldo* (*Warm Salmon*).
- **Tipografia di Lettura**: Scegli tra *Sans-serif* e *Serif Accademico* in quattro dimensioni di lettura (`SM`, `MD`, `LG`, `XL`).
- **Portachiavi Cifrato**: Salvataggio opzionale delle chiavi API su disco in `secrets.enc` cifrato con PBKDF2-HMAC-SHA256 (600.000 iterazioni) + AES-256-GCM (oppure chiave in memoria per la sola sessione / variabile d'ambiente `OPENROUTER_API_KEY`).

---

## Architettura Tecnica e Struttura del Repository

```text
LectureTranscriber/
├── src/                               # Frontend vanilla HTML/CSS/JS (incorporato tramite include_str!)
│   ├── index.html                     # Barra multi-scheda, Nuova Lezione, schermata caricamento, Workspace a 3 pannelli e modali <dialog>
│   ├── styles.css                     # 4 palette Chiaro/Scuro con custom properties CSS e layout responsivo a 3 pannelli
│   ├── i18n.js                        # Traduzioni complete dell'interfaccia in English (en) e Italiano (it)
│   └── app.js                         # Stato multi-scheda, evidenziazione sincronizzata frasi/sezioni, editor Markdown in linea
├── src-tauri/                         # Backend Rust (Tauri v2 + server loopback Axum con streaming multimediale HTTP 206 Range)
│   ├── Cargo.toml                     # Crate `lecture-transcriber` (feature `desktop` predefinita)
│   ├── tauri.conf.json                # Metadati bundle e configurazione finestra
│   └── src/
│       ├── main.rs                    # Entrypoint GUI desktop Tauri o server loopback `--headless-port`
│       ├── lib.rs                     # AppState, gestore job asincroni, Tauri IPC + media server HTTP 206 Range e test
│       ├── database.rs                # Schema SQLite WAL (impostazioni, progetti/schede, frasi, sezioni riassunto)
│       ├── sqlite_conn.rs             # Wrapper FFI sicuro per libsqlite3-sys integrato
│       ├── crypto_store.rs            # Archivio chiavi API cifrato PBKDF2-HMAC-SHA256 + AES-256-GCM
│       ├── http_client.rs             # Client reqwest con supporto proxy e certificati CA di sistema/personalizzati
│       ├── media_pipeline.rs          # Download yt-dlp, verifica ffprobe, estrazione mono 16kHz, chunking ed export PNG
│       ├── stt_client.rs              # Client STT OpenRouter / OpenAI-multipart / ElevenLabs per tutti i 5 modelli + italiano
│       ├── transcript_aligner.rs      # Allineatore di frasi consapevole delle abbreviazioni italiane e inglesi
│       ├── llm_processor.rs           # Pulizia trascrizione indicizzata e riassuntore per sezioni da >= 1–2+ min
│       ├── exporters.rs               # Esportazione Markdown (.md), Testo Semplice (.txt), SubRip (.srt) e fotogrammi PNG
│       └── os_dialogs.rs              # Finestre native multipiattaforma apri/salva file (zenity/kdialog, osascript, WinForms)
├── tests/
│   ├── frontend.test.mjs              # Test unitari Node.js per parità i18n EN/IT, documentazione bilingue, Markdown sicuro XSS e sync
│   └── e2e_browser.py                 # Test E2E live con Firefox headless (Marionette) contro il server Rust compilato
├── .github/workflows/                 # Workflow CI/CD per documentazione GitHub Pages (`docs.yml`) e release multi-OS (`release.yml`)
├── docs/ & mkdocs.yml                 # Sorgenti documentazione bilingue (EN + IT) MkDocs Material
├── README.md & README.it.md           # Guide panoramiche del repository in inglese e italiano
├── AGENTS.md                          # Architettura, riferimento API REST/IPC e guida per sviluppatori/agenti
├── scripts/set-version.sh             # Sincronizzatore versione SemVer + WiX MSI con singolo comando
└── lecture-transcriber                # Script di avvio locale per sviluppo e modalità server headless
```

### Cartella Dati Locale

Per impostazione predefinita, LectureTranscriber salva tutti i dati in `~/LectureTranscriber` (personalizzabile tramite `--data-dir <percorso>` o `LECTURE_TRANSCRIBER_DATA_DIR`):
- `lectures.db` — Database SQLite WAL (progetti, schede aperte, frasi modificate, sezioni riassunto modificate, impostazioni)
- `secrets.enc` — Chiavi API cifrate con AES-256-GCM (se salvate su disco)
- `media/` — Lezioni YouTube scaricate e tracce audio estratte a 16 kHz
- `exports/` — Trascrizioni, riassunti (`.md` / `.txt` / `.srt`) e fotogrammi `.png` delle slide esportati

---

## Comandi di Compilazione, Test e Avvio

**Prerequisiti:**
- **Rust** (stable) e **Node.js** (LTS)
- **`ffmpeg`** (con `ffprobe`) nel `PATH` per l'estrazione audio e l'esportazione dei fotogrammi video PNG
- **`yt-dlp`** nel `PATH` per scaricare i link delle lezioni da YouTube
- Su Linux per compilare l'interfaccia desktop GUI: pacchetti WebKit2GTK per Tauri v2 (`libwebkit2gtk-4.1-dev` su Ubuntu/Debian oppure `webkit2gtk4.1-devel` su Fedora)

```bash
# 1. Esegui l'intera suite di test unitari e d'integrazione Rust + lint Clippy
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# 2. Esegui i test Frontend i18n, Markdown XSS-safe, Sync Engine e Browser E2E Headless
node --check src/app.js
node tests/frontend.test.mjs
python3 tests/e2e_browser.py

# 3. Avvia l'app desktop Tauri (o il server headless con ./lecture-transcriber --headless-port 8788)
./lecture-transcriber

# 4. Compila SOLO il binario del server loopback headless (senza bisogno di WebKitGTK)
cargo build --release --manifest-path src-tauri/Cargo.toml --no-default-features

# 5. Verifica la sincronizzazione delle versioni tra Cargo.toml, tauri.conf.json, package.json e index.html
./scripts/set-version.sh --check
```

---

## Licenza

Dedicato al pubblico dominio secondo **[CC0 1.0 Universal (CC0-1.0)](./LICENSE)**. Fornito rigorosamente **così com'è (*as-is*)**, senza alcuna garanzia.
