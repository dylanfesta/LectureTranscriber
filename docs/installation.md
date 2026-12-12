# Installation & First Launch

Pre-built desktop installers are published on the [**GitHub Releases page**](https://github.com/dylanfesta/LectureTranscriber/releases/latest) for Windows, macOS (Apple Silicon & Intel), and Linux—no Rust or Node.js toolchain required.

---

## 1. Download & Install Pre-Built Desktop App

=== "macOS (Apple Silicon & Intel)"

    | Architecture | Direct Download |
    | :--- | :--- |
    | **Apple Silicon (M1–M4)** | [**⬇ Download `LectureTranscriber_macOS_AppleSilicon.dmg`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_macOS_AppleSilicon.dmg) |
    | **Intel (x86_64)** | [**⬇ Download `LectureTranscriber_macOS_Intel.dmg`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_macOS_Intel.dmg) |

    !!! important "macOS First-Launch Note (Gatekeeper / `xattr`)"
        Alpha builds are not notarized with a paid Apple Developer certificate yet, so macOS Gatekeeper may block first launch or display *"LectureTranscriber is damaged and can't be opened"*.

        1. Open the `.dmg` and drag **`LectureTranscriber.app`** into **`/Applications`**.
        2. Open **Terminal** (press `⌘ Space`, type `Terminal`, press **Return**), then **copy and paste** this command (use the copy icon on the right — note the **space** after `-cr` and the single `/`) and press **Return**:

            ```bash
            xattr -cr /Applications/LectureTranscriber.app
            ```

            *(Tip: Instead of typing the path by hand, you can type `xattr -cr ` with a space at the end, drag `LectureTranscriber.app` from **Applications** into the Terminal window, and press **Return**.)*

            When the command succeeds, Terminal prints **no output** and immediately returns to the prompt.

        3. Launch **LectureTranscriber** normally from **Applications**.

        ??? tip "Common Terminal Errors on macOS"
            - **`xattr: invalid option -- /`** — There is a missing space between `-cr` and `/Applications/LectureTranscriber.app` (or an extra `/`, such as `-cr//Applications/...`). Copy and paste the exact command above with a single space after `-cr`.
            - **`xattr: No such file: /Applications/LectureTranscriber.app`** — Make sure you dragged `LectureTranscriber.app` from the `.dmg` into your **Applications** folder first.
            - **`Permission denied`** — Run `sudo xattr -cr /Applications/LectureTranscriber.app`, enter your Mac login password (characters won't appear as you type), and press **Return**.

=== "Linux (Ubuntu, Debian, Fedora & AppImage)"

    | Format | Target Distros | Direct Download |
    | :--- | :--- | :--- |
    | **`.deb`** | Ubuntu / Debian / Mint / Pop!_OS | [**⬇ Download `LectureTranscriber_Linux_amd64.deb`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_amd64.deb) |
    | **`.rpm`** | Fedora / RHEL / openSUSE | [**⬇ Download `LectureTranscriber_Linux_x86_64.rpm`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_x86_64.rpm) |
    | **`.AppImage`** | Universal Linux (x86_64) | [**⬇ Download `LectureTranscriber_Linux_amd64.AppImage`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Linux_amd64.AppImage) |

    ```bash
    # Ubuntu / Debian
    sudo apt install ./LectureTranscriber_Linux_amd64.deb

    # Fedora / RHEL
    sudo dnf install ./LectureTranscriber_Linux_x86_64.rpm

    # Universal AppImage
    chmod +x LectureTranscriber_Linux_amd64.AppImage
    ./LectureTranscriber_Linux_amd64.AppImage
    ```

=== "Windows (x64)"

    | Format | Direct Download |
    | :--- | :--- |
    | **NSIS Setup (`.exe`)** | [**⬇ Download `LectureTranscriber_Windows_x64-setup.exe`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Windows_x64-setup.exe) |
    | **MSI Installer (`.msi`)** | [**⬇ Download `LectureTranscriber_Windows_x64.msi`**](https://github.com/dylanfesta/LectureTranscriber/releases/latest/download/LectureTranscriber_Windows_x64.msi) |

    !!! note "Windows SmartScreen on First Launch"
        Because alpha installers are not code-signed yet, if Windows Defender SmartScreen appears, click **More info** → **Run anyway**.

---

## 2. Media Tool Prerequisites (`ffmpeg` & `yt-dlp`)

LectureTranscriber requires **`ffmpeg`** (with `ffprobe`) in your `PATH` to extract 16 kHz mono speech traces, chunk multi-hour lectures, and export lossless `.png` frames from lecture videos:

=== "Linux"

    ```bash
    # Fedora / RHEL
    sudo dnf install ffmpeg yt-dlp

    # Ubuntu / Debian
    sudo apt update && sudo apt install ffmpeg yt-dlp
    ```

=== "macOS (Homebrew)"

    LectureTranscriber needs `ffmpeg` installed on your Mac (you only need to do this **once**). The easiest way is via [**Homebrew**](https://brew.sh), the standard macOS package manager.

    1. Open **Terminal** (press `⌘ Space`, type `Terminal`, and press **Return**).
    2. **Copy and paste** the command below into Terminal and press **Return**:

        ```bash
        brew install ffmpeg yt-dlp
        ```

    3. **If Terminal says `command not found: brew`** (meaning Homebrew is not installed yet):

        1. Install **Homebrew** by copying and pasting the official installer command from [brew.sh](https://brew.sh) and pressing **Return**:

            ```bash
            /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
            ```

            - Terminal will ask for your **Mac login password**. *Nothing appears on screen while you type your password—this is normal for security.* Type it and press **Return**.
            - Press **Return** again if asked to confirm, and wait a few minutes for installation to finish.
            - At the end, if Homebrew prints a **"Next steps"** section with two commands to add `brew` to your `PATH`, copy and paste those lines into Terminal too.

        2. Then install `ffmpeg` and `yt-dlp`:

            ```bash
            brew install ffmpeg yt-dlp
            ```

            *(On Apple Silicon M1–M4 Macs, if `brew` still says `command not found`, run `/opt/homebrew/bin/brew install ffmpeg yt-dlp` instead. LectureTranscriber automatically finds `ffmpeg` in `/opt/homebrew/bin` and `/usr/local/bin`.)*

=== "Windows (winget)"

    ```powershell
    winget install Gyan.FFmpeg yt-dlp.yt-dlp
    ```

!!! tip "Automatic `yt-dlp` Self-Provisioning & Browser Session Fallback"
    - **Auto-Provisioned `yt-dlp`**: If `yt-dlp` is missing or your distro package is outdated, LectureTranscriber automatically downloads and SHA-256-verifies the latest official standalone `yt-dlp` binary into `~/LectureTranscriber/bin/` on your first YouTube lecture download.
    - **JS Runtimes & Cookies**: If **Node.js** or **Deno** is installed on your machine, LectureTranscriber passes it automatically to solve YouTube player JS challenges. If YouTube still asks to reload or verify, select your logged-in browser (e.g. `Firefox` or `Chrome`) or place a Netscape-format `cookies.txt` inside `~/LectureTranscriber/cookies.txt` and choose **cookies.txt in Data Folder**.

---

## 3. Where Your Local Data & Exports Live

On first launch, **LectureTranscriber** creates a self-contained folder inside your home directory (override anytime with `--data-dir <path>` or `LECTURE_TRANSCRIBER_DATA_DIR`):

| Operating System | Default Data Folder | Exports Folder (`.md`, `.txt`, `.srt`, `.png`) |
| :--- | :--- | :--- |
| **Linux** | `/home/<user>/LectureTranscriber` | `/home/<user>/LectureTranscriber/exports` |
| **macOS** | `/Users/<user>/LectureTranscriber` | `/Users/<user>/LectureTranscriber/exports` |
| **Windows** | `C:\Users\<user>\LectureTranscriber` | `C:\Users\<user>\LectureTranscriber\exports` |

Inside the Data Folder:

- `lectures.db` — SQLite WAL database storing settings, projects/tabs, aligned & edited sentences, and section summaries.
- `secrets.enc` — Optional PBKDF2-HMAC-SHA256 (600,000 iterations) + AES-256-GCM encrypted API keys (deletable anytime from **⚙ Options → Stored API Keys**).
- `media/` — Downloaded YouTube lectures and extracted 16 kHz speech traces (automatically cleaned up when you delete a project).
- `bin/` — Auto-provisioned standalone `yt-dlp` binary.

---

## 4. Building from Source (Optional)

If you prefer compiling from source (desktop Tauri v2 GUI or headless loopback HTTP server):

=== "Linux Prerequisites"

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

=== "macOS & Windows Prerequisites"

    - **macOS**: Xcode Command Line Tools (`xcode-select --install`), Rust stable (`rustup`), Node.js LTS, and `ffmpeg`.
    - **Windows**: Microsoft C++ Build Tools, WebView2 Runtime (pre-installed on Windows 10/11), Rust stable (`rustup`), Node.js LTS, and `ffmpeg`.

Then clone and run:

```bash
git clone https://github.com/dylanfesta/LectureTranscriber.git
cd LectureTranscriber

# Run tests
cargo test --manifest-path src-tauri/Cargo.toml
node tests/frontend.test.mjs

# Launch the Tauri desktop app
./lecture-transcriber

# Or run as a local browser app without WebKitGTK / GUI window
./lecture-transcriber --headless-port 8788
```

Continue to **[First 5 Minutes](getting-started.md)** to configure your API key and transcribe your first lecture!
