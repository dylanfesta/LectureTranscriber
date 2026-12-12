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
        2. Esegui una sola volta nel **Terminale** il comando per rimuovere l'attributo di quarantena:

            ```bash
            xattr -cr /Applications/LectureTranscriber.app
            ```

        3. Avvia normalmente **LectureTranscriber** da **Applicazioni**.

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

    ```bash
    brew install ffmpeg yt-dlp
    ```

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
