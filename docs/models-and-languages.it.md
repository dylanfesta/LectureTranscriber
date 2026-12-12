# Modelli Audio e Riassunto (Pronti per l'Italiano)

LectureTranscriber invia esplicitamente il codice della lingua parlata selezionata in ogni richiesta Speech-to-Text e mantiene esattamente quella lingua durante la pulizia opzionale del testo e il riassunto per sezioni tramite LLM.

---

## 1. Modelli Speech-to-Text Integrati

Tutti i cinque modelli Speech-to-Text integrati supportano esplicitamente l'**italiano (`it`)** insieme all'inglese e alle principali lingue del mondo:

| Modello | ID OpenRouter | Produttore | Italiano (`it`) | Ideale Per |
| :--- | :--- | :--- | :---: | :--- |
| **Whisper Large V3 Turbo** | `openai/whisper-large-v3-turbo` | OpenAI | ✅ | Lezioni universitarie quotidiane rapide ed economiche in oltre 99 lingue. |
| **Whisper Large V3** | `openai/whisper-large-v3` | OpenAI | ✅ | Aule con riverbero, accenti regionali marcati e terminologia accademica densa. |
| **MAI-Transcribe 2.5** | `microsoft/mai-transcribe-2.5` | Microsoft AI | ✅ | Punteggiatura precisa e lezioni in italiano con termini tecnici in inglese (*code-switching*). |
| **ElevenLabs Scribe v2** | `elevenlabs/scribe-v2` (`scribe_v2` diretto) | ElevenLabs | ✅ | Timestamp a livello di parola e confini di frase naturali in oltre 90 lingue. |
| **NVIDIA Parakeet (TDT 0.6B v3)** | `nvidia/parakeet-tdt-0.6b-v3` | NVIDIA | ✅ | FastConformer-TDT v3 ad altissima velocità per 25 lingue europee (incluso l'italiano). |

!!! note "NVIDIA Parakeet v3 rispetto a v2"
    LectureTranscriber utilizza specificamente **`nvidia/parakeet-tdt-0.6b-v3`** (il modello multilingue europeo a 25 lingue che include l'italiano), aggiornando automaticamente eventuali vecchi identificatori `v2`. Per lingue extraeuropee come giapponese o cinese, scegli Whisper, MAI-Transcribe 2.5 o ElevenLabs Scribe v2.

---

## 2. Modelli LLM per Pulizia e Riassunto per Sezioni

Quando attivi **Pulisci la trascrizione** o **Riassumi in sezioni autonome della lezione** (sia durante la configurazione iniziale sia su richiesta nello Spazio di Lavoro), puoi scegliere tra sei preset LLM OpenRouter integrati—inclusi i modelli di ragionamento avanzato **Gemini 4 Hydrogen e Neon**—oppure inserire qualsiasi ID modello personalizzato:

| Preset LLM | ID Modello OpenRouter | Ideale Per |
| :--- | :--- | :--- |
| **Gemini 4 Hydrogen** | `google/gemini-4-hydrogen` | Ragionamento rapido Gemini 4 per riassunti chiari per sezione/slide e pulizia dei termini tecnici. |
| **Gemini 4 Neon** | `google/gemini-4-neon` | Ragionamento profondo Gemini 4 per lezioni di matematica, fisica, ingegneria e sintesi concettuali dense. |
| **Gemini 2.5 Flash** | `google/gemini-2.5-flash` | Riassunti veloci ed economici ad ampio contesto per registrazioni di più ore. |
| **GPT-4o Mini** | `openai/gpt-4o-mini` | Pulizia equilibrata della punteggiatura e appunti sintetici per punti elenco. |
| **Claude 3.5 Haiku** | `anthropic/claude-3.5-haiku` | Prosa accademica scorrevole e schemi di studio ordinati. |
| **Llama 3.3 70B Instruct** | `meta-llama/llama-3.3-70b-instruct` | Solida alternativa *open-weights* per pulizia e riassunti multilingua. |

!!! tip "Gestione dei Token Compatibile con Piccoli Limiti di Spesa"
    I modelli di ragionamento come **Gemini 4 Hydrogen** e **Gemini 4 Neon** dichiarano fino a 1 milione di token massimi di output su OpenRouter. LectureTranscriber limita automaticamente `max_tokens` (`16384`, con recupero automatico a `32768` o ragionamento a basso sforzo se necessario) così che le chiavi API con un piccolo tetto di spesa di 2–5 $ non vengano mai rifiutate con errori `HTTP 402` di prenotazione credito.
