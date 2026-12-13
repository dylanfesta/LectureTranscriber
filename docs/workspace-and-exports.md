# Synced Workspace, Editing & Exports

Once transcription finishes, the project tab opens the **3-Pane Lecture Workspace** (switchable anytime between **Split View**, **Transcript Focus**, and **Summary Focus**):

---

## 1. Media Player & Navigator (Left)

- Supports playback speeds from **`0.75×` to `2.0×`**, **`−10s` / `+10s`** jumps, automatic position saving across tab switches and app restarts, and **`Follow Sync`** auto-scrolling.
- **Video Frame Export as PNG**: For YouTube and local video lectures, click **`🖼 Export Frame as PNG`** directly in the player navigator to save the exact current video frame at full native resolution into `~/LectureTranscriber/exports/` (or click **`📂`** next to it to choose a custom Save-As location).
- **On-Demand AI Re-Summarization**: Pick any LLM (including **Gemini 4 Hydrogen** or **Gemini 4 Neon**) and minimum section duration (`1 min` to `5 min`) right under the player card and click **✨ Clean & Summarize Sections** anytime—manual sentence edits are always preserved.

---

## 2. Synced Transcript (Center)

- **Subtle Active Sentence Highlight**: Smoothly highlights the exact sentence being discussed and holds across brief speaker breath pauses so it never flickers.
- **Single-Click Keypoint Seeking**: **Single-click anywhere on a sentence block** (or its `[MM:SS]` timestamp pill) to move the video/audio player directly to that sentence's timestamp. Normal click-drag and `Shift+Click` text selection still work freely without triggering unwanted jumps.
- **Per-Tab Transcript Search**: Click the eyeglass icon (`🔍`) to the left of **Export Transcript** to toggle a case-insensitive search bar (closed by default) that filters and highlights sentences within the active tab independently of other open tabs.

---

## 3. Slow-Synced Section Summary (Right)

- Displays self-contained lecture sections spanning **at least 1–2+ minutes of audio each** (`60s`–`300s+`), matching 1–2 slides or a coherent subsection of the lecture.
- **Slow Section-to-Section Sync**: Moves calmly from section to section as the lecture advances.
- **Single-Click Keypoint Seeking**: **Single-click anywhere on a summary section card** (or its time-range pill) to jump the player to the start of that lecture section and align the transcript automatically.
- **Per-Tab Summary Search**: Click the eyeglass icon (`🔍`) to the left of **Export Summary** to toggle a case-insensitive search bar (closed by default) that filters and highlights section titles and Markdown bodies within the active tab.

---

## 4. Single-Block Inline Text & Markdown Editing

Both transcript sentences and summary sections are editable inline:

- Click **`✎ Edit`** (or **double-click** any sentence or summary section) to open its inline editor.
- **One Block at a Time (Auto-Close & Save)**: Only one block can be open in edit mode across the workspace at any moment. If you open a second sentence or summary section while editing another, the previous block **automatically closes and saves** your changes (if left unchanged, it closes cleanly without marking it `edited`).
- **Boundary Auto-Save**: Open edits also save automatically before switching tabs, closing a tab, opening the Export dialog, or running **Clean & Summarize**. Press `Ctrl+Enter` (`Cmd+Enter` on macOS) to save immediately, or `Esc` / `Cancel` to discard changes on the active block.
- **Supported Markdown**:
    - *Transcript sentences*: Plain text, multi-line breaks, `**bold**`, `*italic*`, `` `code` ``, and `==highlight==`.
    - *Summary sections*: Section title plus headings (`###`), bullet and numbered lists, blockquotes (`>`), fenced code blocks (`` ``` ``), and inline Markdown.

---

## 5. Themes, Typography & Stored Keys in Options (`⚙`)

Click **⚙ Options** (*Opzioni* in Italian) in the top header to customize:

- **Dark & Light Modes** across **4 Color Palettes**: *Slate Blue*, *Botanical Green*, *Dandelion Gold*, and *Warm Salmon*.
- **Reading Typography**: *Sans-serif* or *Academic Serif* at four scales (`SM`, `MD`, `LG`, `XL`).
- **Stored API Keys**: Inspect saved disk (`secrets.enc`) and session keys, remove an individual provider key (`×`), or click **🗑 Delete Stored Keys** to wipe `secrets.enc` and clear active keys from memory.
- **Open Source, CC0-1.0 License & Acknowledgments**: View the **CC0-1.0** public-domain license notice, the acknowledgment thanking the **Google Antigravity** team, and direct links to the [GitHub Repository](https://github.com/dylanfesta/LectureTranscriber), [Documentation](https://dylanfesta.github.io/LectureTranscriber/), and [CC0-1.0 License](https://github.com/dylanfesta/LectureTranscriber/blob/main/LICENSE).

---

## 6. Exporting Your Work

- **⬇ Export Transcript**: Preview, copy to clipboard, browser-download, or save directly to disk as **Markdown (`.md`)**, **Plain Text (`.txt`)**, or **SubRip Subtitles (`.srt`)** (with Markdown tokens cleanly stripped in `.txt` and `.srt`).
- **⬇ Export Summary**: Preview, copy, or save all lecture sections as **Markdown (`.md`)** or **Plain Text (`.txt`)**.
- **🖼 Export Frame as PNG**: Available directly in the video navigator bar for capturing lecture slides.
