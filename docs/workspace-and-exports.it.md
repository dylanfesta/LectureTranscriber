# Spazio di Lavoro Sincronizzato, Modifica ed Esportazioni

Terminata la trascrizione, la scheda del progetto apre lo **Spazio di Lavoro a 3 Pannelli** (commutabile in qualsiasi momento tra **Vista Divisa**, **Solo Trascrizione** e **Solo Riassunto**):

---

## 1. Player Multimediale e Navigatore (Sinistra)

- Supporta velocità di riproduzione da **`0.75×` a `2.0×`**, salti rapidi **`−10s` / `+10s`**, salvataggio automatico della posizione tra cambi di scheda e riavvii dell'app, e scorrimento automatico **`Segui Sync`**.
- **Esportazione Fotogramma Video in PNG**: Per le lezioni video locali e da YouTube, clicca su **`🖼 Esporta Fotogramma PNG`** direttamente nella barra del player per salvare il fotogramma corrente alla piena risoluzione nativa in `~/LectureTranscriber/exports/` (oppure clicca su **`📂`** accanto al pulsante per scegliere un percorso personalizzato con *Salva con Nome*).
- **Rielaborazione AI su Richiesta**: Scegli qualsiasi modello LLM (inclusi **Gemini 4 Hydrogen** o **Gemini 4 Neon**) e la durata minima delle sezioni (`1 min`–`5 min`) subito sotto il player e clicca su **✨ Pulisci e Riassumi in Sezioni** in qualsiasi momento—le modifiche manuali alle frasi vengono sempre preservate.

---

## 2. Trascrizione Sincronizzata (Centro)

- **Evidenziazione Discreta della Frase Attiva**: Evidenzia con precisione la frase pronunciata in quel momento e mantiene l'evidenziazione durante le brevi pause di respiro del docente evitando qualsiasi sfarfallio.
- **Salto Rapido con Clic Singolo**: Fai **clic singolo in qualsiasi punto di una frase** (o sul suo badge temporale `[MM:SS]`) per spostare direttamente il player video/audio al timestamp di quella frase. La normale selezione del testo tramite trascinamento o `Maiusc+Clic` continua a funzionare liberamente senza attivare salti indesiderati.
- **Ricerca nella Trascrizione per Scheda**: Clicca sull'icona della lente d'ingrandimento (`🔍`) a sinistra di **Esporta Trascrizione** per aprire o chiudere la barra di ricerca non sensibile alle maiuscole/minuscole (chiusa per impostazione predefinita), filtrando ed evidenziando le frasi nella scheda attiva in modo indipendente dalle altre schede.

---

## 3. Riassunto per Sezioni a Sincronizzazione Lenta (Destra)

- Mostra sezioni autonome della lezione della durata di **almeno 1–2+ minuti di audio ciascuna** (`60s`–`300s+`), corrispondenti a 1–2 slide o a un sotto-argomento coerente della lezione.
- **Sync Lento Sezione per Sezione**: Avanza con calma da una sezione alla successiva man mano che la lezione procede.
- **Salto ai Punti Chiave con Clic Singolo**: Fai **clic singolo in qualsiasi punto di una scheda del riassunto** (o sul suo intervallo temporale) per portare il player all'inizio di quella sezione e allineare automaticamente la trascrizione.
- **Ricerca nel Riassunto per Scheda**: Clicca sull'icona della lente d'ingrandimento (`🔍`) a sinistra di **Esporta Riassunto** per aprire o chiudere la barra di ricerca non sensibile alle maiuscole/minuscole (chiusa per impostazione predefinita), filtrando ed evidenziando titoli e testo Markdown delle sezioni nella scheda attiva.

---

## 4. Modifica Testo e Markdown in Linea a Blocco Singolo

Sia le frasi della trascrizione sia le sezioni del riassunto sono modificabili direttamente in linea:

- Clicca su **`✎ Modifica`** (oppure fai **doppio clic** su qualsiasi frase o sezione del riassunto) per aprire l'editor in linea.
- **Un Blocco alla Volta (Chiusura e Salvataggio Automatici)**: Un solo blocco può trovarsi in modalità modifica nello spazio di lavoro in ogni istante. Se apri una seconda frase o sezione del riassunto mentre ne stai modificando un'altra, il blocco precedente **si chiude e salva automaticamente** le modifiche (se non hai cambiato il testo, si chiude senza contrassegnarlo come `modificato`).
- **Salvataggio Automatico ai Cambi di Contesto**: Le modifiche aperte vengono salvate automaticamente anche prima di cambiare scheda, chiudere una scheda, aprire la finestra di Esportazione o avviare **Pulisci e Riassumi in Sezioni**. Premi `Ctrl+Invio` (`Cmd+Invio` su macOS) per salvare subito, oppure `Esc` / `Annulla` per scartare le modifiche sul blocco attivo.
- **Markdown Supportato**:
    - *Frasi della trascrizione*: Testo semplice, a capo su più righe, `**grassetto**`, `*corsivo*`, `` `codice` `` ed `==evidenziazione==`.
    - *Sezioni del riassunto*: Titolo della sezione più intestazioni (`###`), elenchi puntati e numerati, citazioni (`>`), blocchi di codice (`` ``` ``) e Markdown in linea.

---

## 5. Temi, Tipografia, Chiavi Salvate e Crediti in Opzioni (`⚙`)

Clicca su **⚙ Opzioni** (*Options* in inglese) nella barra superiore per personalizzare:

- **Modalità Chiara e Scura** su **4 Palette di Colori**: *Blu Ardesia* (*Slate Blue*), *Verde Botanico* (*Botanical Green*), *Oro Tarassaco* (*Dandelion Gold*) e *Salmone Caldo* (*Warm Salmon*).
- **Tipografia di Lettura**: *Sans-serif* oppure *Serif Accademico* in quattro dimensioni (`SM`, `MD`, `LG`, `XL`).
- **Chiavi API Salvate**: Verifica le chiavi salvate su disco (`secrets.enc`) e quelle di sessione, rimuovi la chiave di un singolo provider (`×`) oppure clicca su **🗑 Elimina Chiavi Salvate** per cancellare `secrets.enc` e azzerare le chiavi attive in memoria.
- **Open Source, Licenza CC0-1.0 e Ringraziamenti**: Consulta l'informativa sulla licenza di pubblico dominio **CC0-1.0**, il ringraziamento al team di **Google Antigravity** e i collegamenti diretti al [Repository GitHub](https://github.com/dylanfesta/LectureTranscriber), alla [Documentazione](https://dylanfesta.github.io/LectureTranscriber/it/) e alla [Licenza CC0-1.0](https://github.com/dylanfesta/LectureTranscriber/blob/main/LICENSE).

---

## 6. Esportare il Lavoro

- **⬇ Esporta Trascrizione**: Visualizza l'anteprima, copia negli appunti, scarica nel browser o salva direttamente su disco in formato **Markdown (`.md`)**, **Testo Semplice (`.txt`)** o **Sottotitoli SubRip (`.srt`)** (con rimozione automatica dei marcatori Markdown nei formati `.txt` e `.srt`).
- **⬇ Esporta Riassunto**: Visualizza l'anteprima, copia o salva tutte le sezioni della lezione in **Markdown (`.md`)** o **Testo Semplice (`.txt`)**.
- **🖼 Esporta Fotogramma PNG**: Disponibile direttamente nella barra di navigazione video per catturare le slide della lezione.
