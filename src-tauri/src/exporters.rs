//! Export formatters for Lecture Transcripts (`.md`, `.txt`, `.srt`),
//! Section Summaries (`.md`, `.txt`), and Video Frame PNG filenames.

use crate::database::{ProjectRecord, SummarySection, TranscriptSentence};

pub fn sanitize_filename_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_underscore = false;
    for ch in raw.chars() {
        if ch.is_alphanumeric() || ch == '-' {
            out.push(ch);
            prev_underscore = false;
        } else if (ch.is_whitespace() || ch == '_' || ch == '.') && !out.is_empty() && !prev_underscore {
            out.push('_');
            prev_underscore = true;
        }
    }
    let trimmed = out.trim_matches('_');
    if trimmed.is_empty() {
        "lecture".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}

pub fn format_timestamp_hms(sec: f64) -> String {
    let total = sec.max(0.0).floor() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h:02}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

pub fn format_timestamp_srt(sec: f64) -> String {
    let clamped = sec.max(0.0);
    let total_ms = (clamped * 1000.0).round() as u64;
    let h = total_ms / 3_600_000;
    let m = (total_ms % 3_600_000) / 60_000;
    let s = (total_ms % 60_000) / 1000;
    let ms = total_ms % 1000;
    format!("{h:02}:{m:02}:{s:02},{ms:03}")
}

fn strip_inline_paired_marker(input: &str, marker: char) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        let prev_ok = i == 0 || chars[i - 1].is_whitespace() || matches!(chars[i - 1], '(' | '[' | '"' | '«');
        if chars[i] == marker && prev_ok && i + 2 < chars.len() && !chars[i + 1].is_whitespace() && chars[i + 1] != marker {
            let mut close = None;
            let mut j = i + 1;
            while j < chars.len() {
                if chars[j] == '\n' {
                    break;
                }
                if chars[j] == marker && !chars[j - 1].is_whitespace() {
                    let next_ok = j + 1 == chars.len()
                        || chars[j + 1].is_whitespace()
                        || matches!(chars[j + 1], '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']' | '"' | '»');
                    if next_ok {
                        close = Some(j);
                        break;
                    }
                }
                j += 1;
            }
            if let Some(end_idx) = close {
                for ch in &chars[(i + 1)..end_idx] {
                    out.push(*ch);
                }
                i = end_idx + 1;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

pub fn strip_simple_markdown(text: &str) -> String {
    let mut cleaned_lines = Vec::new();
    for line in text.lines() {
        let mut l = line
            .replace("**", "")
            .replace("__", "")
            .replace("==", "")
            .replace('`', "");
        let trimmed_start = l.trim_start();
        if let Some(rest) = trimmed_start
            .strip_prefix("#### ")
            .or_else(|| trimmed_start.strip_prefix("### "))
            .or_else(|| trimmed_start.strip_prefix("## "))
            .or_else(|| trimmed_start.strip_prefix("# "))
        {
            l = rest.to_string();
        }
        l = strip_inline_paired_marker(&l, '*');
        cleaned_lines.push(l.trim_end().to_string());
    }
    cleaned_lines.join("\n").trim().to_string()
}

pub fn format_transcript_export(
    project: &ProjectRecord,
    sentences: &[TranscriptSentence],
    format: &str,
) -> (String, &'static str) {
    let fmt = format.trim().to_lowercase();
    match fmt.as_str() {
        "srt" => {
            let mut out = String::new();
            let mut cue_idx = 0usize;
            for s in sentences {
                let cue_text = strip_simple_markdown(&s.text)
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n");
                if cue_text.is_empty() {
                    continue;
                }
                cue_idx += 1;
                let start = format_timestamp_srt(s.start_sec);
                let end = format_timestamp_srt(s.end_sec.max(s.start_sec + 0.2));
                out.push_str(&format!(
                    "{}\n{} --> {}\n{}\n\n",
                    cue_idx,
                    start,
                    end,
                    cue_text
                ));
            }
            (out, "srt")
        }
        "txt" => {
            let mut out = format!(
                "{}\nLanguage: {} | Model: {} | Duration: {}\n{}\n\n",
                project.title,
                project.spoken_language,
                project.stt_model,
                format_timestamp_hms(project.duration_sec),
                "=".repeat(60)
            );
            for s in sentences {
                out.push_str(&format!(
                    "[{}] {}\n",
                    format_timestamp_hms(s.start_sec),
                    strip_simple_markdown(&s.text)
                ));
            }
            (out, "txt")
        }
        _ => {
            let mut out = format!(
                "# {}\n\n- **Spoken Language:** `{}`\n- **Speech-to-Text Model:** `{}`\n- **Duration:** `{}`\n\n---\n\n## Transcript\n\n",
                project.title,
                project.spoken_language,
                project.stt_model,
                format_timestamp_hms(project.duration_sec)
            );
            for s in sentences {
                let nested_md = s
                    .text
                    .trim()
                    .replace("\r\n", "\n")
                    .replace('\r', "\n")
                    .replace('\n', "\n  ");
                out.push_str(&format!(
                    "- **`[{}]`** {}\n",
                    format_timestamp_hms(s.start_sec),
                    nested_md
                ));
            }
            (out, "md")
        }
    }
}

pub fn format_summary_export(
    project: &ProjectRecord,
    sections: &[SummarySection],
    format: &str,
) -> (String, &'static str) {
    let fmt = format.trim().to_lowercase();
    if fmt == "txt" {
        let mut out = format!(
            "{} — Lecture Summary\nLanguage: {} | Duration: {}\n{}\n\n",
            project.title,
            project.spoken_language,
            format_timestamp_hms(project.duration_sec),
            "=".repeat(60)
        );
        for (idx, sec) in sections.iter().enumerate() {
            out.push_str(&format!(
                "{}. {} [{} - {}]\n{}\n\n",
                idx + 1,
                sec.title.trim(),
                format_timestamp_hms(sec.start_sec),
                format_timestamp_hms(sec.end_sec),
                strip_simple_markdown(&sec.markdown_text)
            ));
        }
        return (out, "txt");
    }

    let mut out = format!(
        "# {} — Lecture Summary\n\n- **Spoken Language:** `{}`\n- **Duration:** `{}`\n- **Sections:** `{}`\n\n---\n\n",
        project.title,
        project.spoken_language,
        format_timestamp_hms(project.duration_sec),
        sections.len()
    );
    for (idx, sec) in sections.iter().enumerate() {
        out.push_str(&format!(
            "## {}. {} (`{} – {}`)\n\n{}\n\n",
            idx + 1,
            sec.title.trim(),
            format_timestamp_hms(sec.start_sec),
            format_timestamp_hms(sec.end_sec),
            sec.markdown_text.trim()
        ));
    }
    (out, "md")
}

pub fn suggested_frame_png_filename(project_title: &str, timestamp_sec: f64) -> String {
    let slug = sanitize_filename_slug(project_title);
    let total = timestamp_sec.max(0.0).floor() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    let ms = ((timestamp_sec.max(0.0).fract()) * 100.0).round() as u64 % 100;
    format!("{slug}_frame_{h:02}h{m:02}m{s:02}s{ms:02}.png")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_export_formats_and_srt_timestamps() {
        assert_eq!(format_timestamp_srt(65.432), "00:01:05,432");
        assert_eq!(
            sanitize_filename_slug("Lezione 1: Fisica & Termodinamica!"),
            "Lezione_1_Fisica_Termodinamica"
        );
        assert_eq!(
            strip_simple_markdown("### Titolo\nConcetto **chiave**, *corsivo*, ==evidenziato== e `2 * 3 * 4`."),
            "Titolo\nConcetto chiave, corsivo, evidenziato e 2 * 3 * 4."
        );

        let dummy_proj = ProjectRecord {
            id: 1,
            project_uid: "abc".into(),
            title: "Fisica 1".into(),
            source_type: "video".into(),
            source_input: "/tmp/a.mp4".into(),
            media_kind: "video".into(),
            playback_media_path: "/tmp/a.mp4".into(),
            extracted_audio_path: "/tmp/a.mp3".into(),
            duration_sec: 120.0,
            spoken_language: "it".into(),
            stt_provider: "openrouter".into(),
            stt_model: "openai/whisper-large-v3-turbo".into(),
            llm_model: "google/gemini-2.5-flash".into(),
            clean_transcript: true,
            summarize_sections: true,
            min_section_seconds: 120,
            status: "ready".into(),
            stage: "completed".into(),
            progress_pct: 100.0,
            status_message: "Ready".into(),
            error_message: String::new(),
            tab_open: true,
            tab_order: 1,
            last_playback_sec: 0.0,
            sentence_count: 1,
            section_count: 0,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let multiline_sentences = vec![TranscriptSentence {
            id: 10,
            project_id: 1,
            seq_index: 0,
            start_sec: 1.0,
            end_sec: 5.0,
            raw_text: "Prima riga".into(),
            text: "Prima **riga**\n\nSeconda *riga*".into(),
            is_edited: true,
        }];
        let (srt, _) = format_transcript_export(&dummy_proj, &multiline_sentences, "srt");
        assert!(
            srt.contains("Prima riga\nSeconda riga\n\n"),
            "SRT cue must collapse internal blank lines so cues are not split: {srt}"
        );
        let (md, _) = format_transcript_export(&dummy_proj, &multiline_sentences, "md");
        assert!(
            md.contains("- **`[00:01]`** Prima **riga**\n  \n  Seconda *riga*"),
            "Markdown export should indent multi-line sentence continuations: {md}"
        );
    }
}
