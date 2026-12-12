# I Primi 5 Minuti

## 1. Configura la Tua Chiave API

1. All'avvio di LectureTranscriber, la finestra **Chiave API** si apre automaticamente (chiedendoti la chiave API al primo avvio, oppure la password di cifratura se `secrets.enc` è già salvato su disco; puoi anche cliccare su **Chiave API** nell'intestazione in alto a destra in qualsiasi momento).
2. Lascia selezionato **OpenRouter** (consigliato—un'unica chiave API sblocca tutti i 5 modelli Speech-to-Text oltre a Gemini/GPT/Claude/Llama per i riassunti opzionali per sezioni) oppure scegli Groq / ElevenLabs Direct / OpenAI / Gateway Personalizzato.
3. Incolla la tua chiave API (`sk-or-v1-...`).
4. Cifrala su disco con una password AES-256-GCM (`~/LectureTranscriber/secrets.enc`) oppure spunta **Solo per questa sessione (non salvare su disco)**.
5. Puoi aggiungere chiavi per ulteriori provider, cambiare o reimpostare la password di cifratura dal menu **Chiave API**, e rimuovere singole chiavi o tutte le chiavi salvate in **⚙ Opzioni → Chiavi API Salvate**.

!!! warning "Imposta un Piccolo Limite di Spesa"
    Configura sempre un piccolo tetto massimo di spesa (es. 2–5 $) sulla tua chiave API OpenRouter.

## 2. Scegli la Lingua dell'Interfaccia e della Lezione Parlata

- Usa il selettore **UI: `EN` / `IT`** nella barra in alto per cambiare in qualsiasi momento l'intera interfaccia tra **English** e **Italiano**.
- Nella scheda **+ Nuova Lezione**, seleziona la **Lingua Parlata nella Lezione** (impostata di default su **Italiano (`it`)**).

## 3. Carica una Lezione e Avvia la Trascrizione

1. Scegli il formato sorgente: **▶ Link YouTube**, **🎬 File Video** o **🎙 File Audio**.
2. Seleziona un modello Speech-to-Text (es. **Whisper Large V3 Turbo**, **MAI-Transcribe 2.5**, **ElevenLabs Scribe v2**, **Whisper Large V3** o **NVIDIA Parakeet v3**).
3. Scegli se attivare **Pulisci la trascrizione** e **Riassumi in sezioni autonome della lezione** (da 1 a 5+ minuti per sezione, con 2 minuti come valore predefinito).
4. Clicca su **🚀 Estrai Audio e Avvia Trascrizione**. Mentre la schermata di avanzamento elabora l'audio, puoi cliccare su **`+ Nuova Lezione`** per aprire un'altra scheda e lavorare su più progetti contemporaneamente!
