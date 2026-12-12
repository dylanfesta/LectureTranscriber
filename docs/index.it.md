# LectureTranscriber

🌐 **Lingua / Language:** **Italiano** · [**🇬🇧 Read the documentation in English →**](https://dylanfesta.github.io/LectureTranscriber/) *(oppure usa il selettore lingua nella barra in alto)*

## Introduzione

**LectureTranscriber** è un'applicazione desktop multipiattaforma e multi-scheda sviluppata in **Tauri v2 + Rust** per trasformare lezioni universitarie registrate e seminari accademici in uno spazio di studio ispezionabile, sincronizzato e modificabile—utilizzando API cloud Speech-to-Text e LLM su **OpenRouter** (o gateway compatibili), **senza dover scaricare modelli Whisper o modelli pesanti in locale**.

Carica le lezioni da **tre formati sorgente**:

1. **Link YouTube** (`youtube.com/watch?v=...`, `youtu.be/...`, `youtube.com/live/...` — scaricati localmente tramite `yt-dlp`, con aggiornamento automatico del binario standalone `yt-dlp` e fallback opzionale ai cookie di sessione del browser).
2. **File Video Locali** (`.mp4`, `.mkv`, `.webm`, `.mov`, `.avi`, `.m4v`).
3. **File Audio Locali** (`.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`, `.opus`, `.aac`).

*Questo lavoro è stato supportato in parte dall'accesso gratuito a Google Antigravity e Gemini 4 Carbon per accelerare i flussi di lavoro scientifici. Ringrazio il team di Antigravity per la loro generosità.*

```mermaid
flowchart LR
    SRC["1. Sorgente Lezione\n(Link YouTube, File Video, File Audio)"] --> AUDIO["2. Traccia FFmpeg 16 kHz\n(Blocchi ~10 min sulle pause)"]
    AUDIO --> STT["3. Cloud Speech-to-Text\n(5 Modelli · Italiano e Multilingua)"]
    STT --> LLM["4. Post-Elaborazione AI Opzionale\n(Pulizia + Sezioni Slide >= 1–2+ min)"]
    LLM --> WS["5. Spazio a 3 Pannelli Sincronizzato\n(Player + Trascrizione e Riassunto Modificabili + Esportazioni)"]
```

!!! warning "Software Sperimentale in Versione Alpha e Limiti di Spesa API"
    - **Imposta un Limite di Spesa sulla Chiave API**: Trascrivere un'ora di audio di una lezione costa tipicamente pochi centesimi su OpenRouter. Poiché questo software è in versione alpha sperimentale, **usa sempre una chiave API configurata con un piccolo limite massimo di spesa** (ad esempio un tetto di 2–5 $ su OpenRouter).
    - **Fornito Così Com'è (As-Is)**: Rilasciato nel pubblico dominio con licenza **CC0-1.0** senza alcuna garanzia—usalo a tuo rischio!

---

## Punti di Forza

- **Speech-to-Text Interamente via Cloud (Zero Modelli Locali Richiesti)**:
    - Estrae una traccia vocale compatta mono a 16 kHz tramite `ffmpeg` e suddivide lezioni di più ore in corrispondenza delle pause naturali del docente (`silencedetect`), mantenendo gli offset temporali cumulativi esatti.
    - Preset integrati per **Whisper Large V3 Turbo**, **Whisper Large V3**, **MAI-Transcribe 2.5**, **ElevenLabs Scribe v2** e **NVIDIA Parakeet (TDT 0.6B v3)**.
- **Italiano e Multilingua in Primo Piano**:
    - Interfaccia utente completamente bilingue (**English `EN`** e **Italiano `IT`**).
    - Selezione esplicita della **Lingua Parlata nella Lezione** (impostata di default su **Italiano `it`**, supportata da tutti i 5 modelli Speech-to-Text integrati).
- **Pulizia Opzionale e Riassunti per Sezioni da >= 1–2+ Minuti**:
    - La pulizia LLM indicizzata rimuove intercalari parlati e corregge la terminologia accademica senza mai spostare i timestamp delle frasi né sovrascrivere le modifiche manuali.
    - Riassume le lezioni in sezioni autonome della durata di **almeno 1–2+ minuti di audio ciascuna** (corrispondenti a 1–2 slide o a un sotto-argomento coerente), con preset integrati tra cui **Gemini 4 Hydrogen**, **Gemini 4 Neon**, **Gemini 2.5 Flash**, **GPT-4o Mini**, **Claude 3.5 Haiku** e **Llama 3.3 70B**.
- **Player Sincronizzato Multi-Scheda a 3 Pannelli, Editor Markdown a Blocco Singolo ed Esportazioni**:
    - Mantieni aperti più progetti lezione contemporaneamente in schede separate mentre nuove registrazioni vengono trascritte in background.
    - **Clic singolo** su qualsiasi frase della trascrizione o scheda del riassunto per spostare immediatamente il player a quel punto chiave.
    - **Evidenziazione discreta della frase attiva** nella trascrizione affiancata a un **avanzamento lento sezione per sezione** nel riassunto.
    - Modifica testo e Markdown leggero direttamente in linea—un solo blocco è modificabile alla volta, chiudendo e salvando automaticamente il blocco precedente quando ne apri un altro.
    - Esporta **Trascrizioni** (`.md`, `.txt`, `.srt`), **Riassunti per Sezioni** (`.md`, `.txt`) e **Fotogrammi Video come slide `.png`** direttamente dalla barra del player.

---

## Come Proseguire

- **[Installazione e Primo Avvio](installation.md)** — Installer rapidi per Windows (`.exe`/`.msi`), macOS Apple Silicon e Intel (`.dmg` + nota Gatekeeper) e Linux (`.deb`, `.AppImage`, `.rpm`), configurazione di `ffmpeg` / `yt-dlp` e compilazione da sorgente.
- **[I Primi 5 Minuti](getting-started.md)** — Sblocca o salva la tua chiave API OpenRouter (`AES-256-GCM` in `secrets.enc` oppure solo per la sessione), scegli la lingua dell'interfaccia e dell'audio, e avvia la tua prima trascrizione multi-scheda.
- **[Modelli Audio e Riassunto (Pronti per l'Italiano)](models-and-languages.md)** — Confronta tutti i 5 modelli Speech-to-Text integrati, la gestione dell'italiano (`it`) e i modelli LLM di pulizia e riassunto (**Gemini 4 Hydrogen e Neon**).
- **[Spazio di Lavoro Sincronizzato, Modifica ed Esportazioni](workspace-and-exports.md)** — Ricerca rapida con clic singolo, modifica Markdown con salvataggio automatico a blocco singolo, 4 palette di colori Chiaro/Scuro ed esportazioni `.md` / `.txt` / `.srt` / `.png`.

---

## Domande Frequenti (FAQ)

### Serve una GPU o gigabyte di spazio su disco per modelli Whisper locali?

No! LectureTranscriber funziona esclusivamente **tramite API** per lo Speech-to-Text e il riassunto LLM opzionale. Il tuo computer esegue in locale soltanto `ffmpeg` per estrarre una leggera traccia audio mono a 16 kHz (pochi megabyte per lezione) e `yt-dlp` quando scarichi link da YouTube.

### Posso usare un'unica chiave API sia per lo Speech-to-Text sia per i Riassunti per Sezioni?

Sì. Con **OpenRouter** (il provider predefinito), una singola chiave API `sk-or-v1-...` instrada tutti i 5 modelli Speech-to-Text (`/api/v1/audio/transcriptions`) e tutti i modelli LLM di pulizia e riassunto (`/api/v1/chat/completions`). Puoi anche salvare chiavi aggiuntive per provider diretti (Groq, ElevenLabs Direct, OpenAI o gateway personalizzati) e cambiarle o eliminarle in qualsiasi momento da **⚙ Opzioni → Chiavi API Salvate**.

### Cosa succede se YouTube blocca i download anonimi di `yt-dlp`?

LectureTranscriber scarica e verifica automaticamente un binario standalone aggiornato di `yt-dlp` in `~/LectureTranscriber/bin/` quando il `yt-dlp` di sistema è obsoleto, rimuove i parametri di playlist dai link di singoli video, utilizza eventuali runtime JS locali (`node` / `deno` / `quickjs`) e—in modalità **Automatico**—ricorre automaticamente ai cookie della sessione del tuo browser desktop (o a `~/LectureTranscriber/cookies.txt`) se YouTube richiede una verifica o di ricaricare la pagina.
