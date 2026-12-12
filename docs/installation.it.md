# Installazione e Primo Avvio

Gli installer desktop precompilati sono pubblicati nella [**pagina GitHub Releases**](https://github.com/dylanfesta/LectureTranscriber/releases/latest) per Windows, macOS (Apple Silicon e Intel) e Linux—senza bisogno di installare Rust o Node.js.

---

## 1. Scarica e Installa l'App Desktop Precompilata

=== "macOS (Apple Silicon e Intel)"

    | Architettura | Download Diretto |
    | :--- | :--- |
    | **Apple Silicon (M1–M4)** | [**⬇ Scarica `LectureTranscriber_macOS_AppleSilicon.dmg`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_macOS_AppleSilicon.dmg) |
    | **Intel (x86_64)** | [**⬇ Scarica `LectureTranscriber_macOS_Intel.dmg`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_macOS_Intel.dmg) |

    !!! important "Nota per il Primo Avvio su macOS (Gatekeeper / `xattr`)"
        Le build alpha non sono ancora autenticate con un certificato Apple Developer a pagamento, quindi macOS Gatekeeper potrebbe bloccare il primo avvio o mostrare il messaggio *"LectureTranscriber è danneggiato e non può essere aperto"*.

        1. Apri il file `.dmg` e trascina **`LectureTranscriber.app`** in **`/Applications`** (*Applicazioni*).
        2. Apri il **Terminale** (premi `⌘ Spazio`, scrivi `Terminale` e premi **Invio**), quindi **copia e incolla** questo comando (usa l'icona di copia a destra — fai attenzione allo **spazio** dopo `-cr` e alla singola `/`) e premi **Invio**:

            ```bash
            xattr -cr /Applications/LectureTranscriber.app
            ```

            *(Suggerimento: invece di digitare il percorso a mano, puoi scrivere `xattr -cr ` con uno spazio finale, trascinare `LectureTranscriber.app` da **Applicazioni** dentro la finestra del Terminale e premere **Invio**.)*

            Quando il comando va a buon fine, il Terminale **non stampa nulla** e torna subito al prompt.

        3. Avvia normalmente **LectureTranscriber** da **Applicazioni**.

        ??? tip "Errori Comuni nel Terminale su macOS"
            - **`xattr: invalid option -- /`** — Manca lo spazio tra `-cr` e `/Applications/LectureTranscriber.app` (oppure c'è una `/` di troppo, ad esempio `-cr//Applications/...`). Copia e incolla il comando esatto qui sopra con un singolo spazio dopo `-cr`.
            - **`xattr: No such file: /Applications/LectureTranscriber.app`** — Assicurati di aver prima trascinato `LectureTranscriber.app` dal file `.dmg` dentro la cartella **Applicazioni**.
            - **`Permission denied`** — Esegui `sudo xattr -cr /Applications/LectureTranscriber.app`, inserisci la password del tuo Mac (mentre scrivi non compariranno caratteri) e premi **Invio**.

=== "Linux (Ubuntu, Debian, Fedora e AppImage)"

    | Formato | Distribuzioni | Download Diretto |
    | :--- | :--- | :--- |
    | **`.deb`** | Ubuntu / Debian / Mint / Pop!_OS | [**⬇ Scarica `LectureTranscriber_Linux_amd64.deb`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_amd64.deb) |
    | **`.rpm`** | Fedora / RHEL / openSUSE | [**⬇ Scarica `LectureTranscriber_Linux_x86_64.rpm`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_x86_64.rpm) |
    | **`.AppImage`** | Linux Universale (x86_64) | [**⬇ Scarica `LectureTranscriber_Linux_amd64.AppImage`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_amd64.AppImage) |

    ```bash
    # Ubuntu / Debian
    sudo apt install ./LectureTranscriber_Linux_amd64.deb

    # Fedora / RHEL
    sudo dnf install ./LectureTranscriber_Linux_x86_64.rpm

    # AppImage Universale
    chmod +x LectureTranscriber_Linux_amd64.AppImage
    ./LectureTranscriber_Linux_amd64.AppImage
    ```

=== "Windows (x64)"

    | Formato | Download Diretto |
    | :--- | :--- |
    | **Setup NSIS (`.exe`)** | [**⬇ Scarica `LectureTranscriber_Windows_x64-setup.exe`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Windows_x64-setup.exe) |
    | **Installer MSI (`.msi`)** | [**⬇ Scarica `LectureTranscriber_Windows_x64.msi`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Windows_x64.msi) |

    !!! note "Windows SmartScreen al Primo Avvio"
        Poiché gli installer alpha non sono ancora firmati digitalmente, se compare Windows Defender SmartScreen clicca su **Ulteriori informazioni** (*More info*) → **Esegui comunque** (*Run anyway*).

---

## 2. Prerequisiti Multimediali (`ffmpeg` e `yt-dlp`)

LectureTranscriber richiede **`ffmpeg`** (con `ffprobe`) nel `PATH` di sistema per estrarre le tracce vocali mono a 16 kHz, suddividere lezioni di più ore ed esportare fotogrammi `.png` senza perdita di qualità dai video delle lezioni:

=== "Linux"

    ```bash
    # Fedora / RHEL
    sudo dnf install ffmpeg yt-dlp

    # Ubuntu / Debian
    sudo apt update && sudo apt install ffmpeg yt-dlp
    ```

=== "macOS (Homebrew)"

    LectureTranscriber richiede che `ffmpeg` sia installato sul tuo Mac (devi farlo **una sola volta**). Il modo più semplice è tramite [**Homebrew**](https://brew.sh), il gestore di pacchetti standard per macOS.

    1. Apri il **Terminale** (premi `⌘ Spazio`, scrivi `Terminale` e premi **Invio**).
    2. **Copia e incolla** il comando qui sotto nel Terminale e premi **Invio**:

        ```bash
        brew install ffmpeg yt-dlp
        ```

    3. **Se il Terminale risponde `command not found: brew`** (significa che Homebrew non è ancora installato):

        1. Installa **Homebrew** copiando e incollando il comando ufficiale da [brew.sh](https://brew.sh) e premendo **Invio**:

            ```bash
            /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
            ```

            - Il Terminale ti chiederà la **password di accesso del Mac**. *Mentre la digiti non comparirà alcun carattere sullo schermo: è normale per motivi di sicurezza.* Digitala e premi **Invio**.
            - Premi di nuovo **Invio** se ti viene chiesta una conferma e attendi qualche minuto il completamento dell'installazione.
            - Al termine, se Homebrew mostra una sezione **"Next steps"** con due comandi per aggiungere `brew` al `PATH`, copia e incolla anche quelli nel Terminale.

        2. Poi installa `ffmpeg` e `yt-dlp`:

            ```bash
            brew install ffmpeg yt-dlp
            ```

            *(Sui Mac Apple Silicon M1–M4, se `brew` risponde ancora `command not found`, esegui invece `/opt/homebrew/bin/brew install ffmpeg yt-dlp`. LectureTranscriber rileva automaticamente `ffmpeg` in `/opt/homebrew/bin` e `/usr/local/bin`.)*

=== "Windows (winget)"

    ```powershell
    winget install Gyan.FFmpeg yt-dlp.yt-dlp
    ```

!!! tip "Installazione Automatica di `yt-dlp` e Fallback alla Sessione del Browser"
    - **`yt-dlp` Auto-Provisionato**: Se `yt-dlp` non è installato o il pacchetto della tua distribuzione è obsoleto, LectureTranscriber scarica automaticamente e verifica tramite SHA-256 l'ultimo binario standalone ufficiale di `yt-dlp` dentro `~/LectureTranscriber/bin/` al primo download di una lezione da YouTube.
    - **Runtime JS e Cookie**: Se **Node.js** o **Deno** è installato sul tuo computer, LectureTranscriber lo utilizza automaticamente per risolvere le sfide JS del player YouTube. Se YouTube richiede comunque una verifica, seleziona il tuo browser autenticato (es. `Firefox` o `Chrome`) oppure salva un file `cookies.txt` in formato Netscape in `~/LectureTranscriber/cookies.txt` e scegli **cookies.txt nella Cartella Dati**.

---

## 3. Dove Vengono Salvati Dati ed Esportazioni Locali

Al primo avvio, **LectureTranscriber** crea una cartella autonoma nella tua directory utente (personalizzabile in qualsiasi momento con `--data-dir <percorso>` o `LECTURE_TRANSCRIBER_DATA_DIR`):

| Sistema Operativo | Cartella Dati Predefinita | Cartella Esportazioni (`.md`, `.txt`, `.srt`, `.png`) |
| :--- | :--- | :--- |
| **Linux** | `/home/<utente>/LectureTranscriber` | `/home/<utente>/LectureTranscriber/exports` |
| **macOS** | `/Users/<utente>/LectureTranscriber` | `/Users/<utente>/LectureTranscriber/exports` |
| **Windows** | `C:\Users\<utente>\LectureTranscriber` | `C:\Users\<utente>\LectureTranscriber\exports` |

All'interno della Cartella Dati:

- `lectures.db` — Database SQLite WAL contenente impostazioni, progetti/schede, frasi allineate e modificate, e sezioni del riassunto.
- `secrets.enc` — File opzionale con le chiavi API cifrate tramite PBKDF2-HMAC-SHA256 (600.000 iterazioni) + AES-256-GCM (eliminabile in qualsiasi momento da **⚙ Opzioni → Chiavi API Salvate**).
- `media/` — Lezioni scaricate da YouTube e tracce vocali estratte a 16 kHz (rimosse automaticamente quando elimini un progetto).
- `bin/` — Binario standalone auto-aggiornato di `yt-dlp`.

---

## 4. Compilazione da Sorgente (Opzionale)

Se preferisci compilare il programma da sorgente (interfaccia desktop Tauri v2 oppure server HTTP locale headless):

=== "Prerequisiti Linux"

    ```bash
    # Ubuntu / Debian
    sudo apt-get update && sudo apt-get install -y \
      build-essential pkg-config libssl-dev libwebkit2gtk-4.1-dev \
      libappindicator3-dev librsvg2-dev patchelf xdg-utils ffmpeg

    # Fedora
    sudo dnf install -y \
      gcc pkgconf-pkg-config openssl-devel webkit2gtk4.1-devel \
      libappindicator-gtk3-devel librsvg2-devel patchelf xdg-utils ffmpeg
    ```

=== "Prerequisiti macOS e Windows"

    - **macOS**: Xcode Command Line Tools (`xcode-select --install`), Rust stable (`rustup`), Node.js LTS e `ffmpeg`.
    - **Windows**: Microsoft C++ Build Tools, WebView2 Runtime (preinstallato su Windows 10/11), Rust stable (`rustup`), Node.js LTS e `ffmpeg`.

Poi clona il repository ed esegui:

```bash
git clone https://github.com/dylanfesta/LectureTranscriber.git
cd LectureTranscriber

# Esegui i test
cargo test --manifest-path src-tauri/Cargo.toml
node tests/frontend.test.mjs

# Avvia l'app desktop Tauri
./lecture-transcriber

# Oppure eseguila nel browser locale senza WebKitGTK / finestra GUI
./lecture-transcriber --headless-port 8788
```

Prosegui con **[I Primi 5 Minuti](getting-started.md)** per configurare la tua chiave API e trascrivere la tua prima lezione!
