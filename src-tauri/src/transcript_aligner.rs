//! Converts word-level, segment-level, or plain-text Speech-to-Text outputs into
//! clean, monotonic sentence-level intervals `(start_sec, end_sec, text)` for synced playback.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RawSttWord {
    pub text: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RawSttSegment {
    pub text: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RawSttChunkOutput {
    pub text: String,
    pub words: Vec<RawSttWord>,
    pub segments: Vec<RawSttSegment>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlignedSentence {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

/// Common Italian, English, and European academic abbreviations that end with `.`
/// and should NOT trigger a sentence split.
const ABBREVIATIONS: &[&str] = &[
    "prof.", "dott.", "dott.ssa", "dr.", "ing.", "avv.", "arch.", "geom.", "rag.", "sig.",
    "sig.ra", "sig.na", "mons.", "on.", "sen.", "fig.", "figg.", "tab.", "eq.", "es.", "ecc.",
    "cap.", "capp.", "pag.", "pagg.", "p.", "pp.", "vol.", "voll.", "sez.", "art.", "artt.",
    "n.", "nr.", "num.", "vs.", "mr.", "mrs.", "ms.", "jr.", "sr.", "st.", "co.", "inc.",
    "ltd.", "e.g.", "i.e.", "etc.", "al.", "cf.", "ca.", "approx.",
];

pub fn is_abbreviation_token(token: &str) -> bool {
    let clean = token
        .trim_matches(['(', ')', '[', ']', '"', '\'', '«', '»'])
        .to_lowercase();
    if clean.is_empty() || !clean.ends_with('.') {
        return false;
    }
    if ABBREVIATIONS.contains(&clean.as_str()) {
        return true;
    }
    // Single-letter initial like "A." or "L." or "U.S."
    let without_dot = clean.trim_end_matches('.');
    if without_dot.chars().count() == 1
        && without_dot
            .chars()
            .all(|c| c.is_alphabetic())
    {
        return true;
    }
    // Initialisms like "u.s.a." or "s.p.a."
    if clean.contains('.')
        && clean
            .split('.')
            .filter(|p| !p.is_empty())
            .all(|p| p.chars().count() == 1 && p.chars().all(|c| c.is_alphabetic()))
    {
        return true;
    }
    false
}

fn ends_sentence_token(token: &str) -> bool {
    let trimmed = token.trim_end_matches(['"', '\'', ')', ']', '»']);
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.ends_with('?') || trimmed.ends_with('!') || trimmed.ends_with('…') {
        return true;
    }
    if trimmed.ends_with("...") {
        return true;
    }
    if trimmed.ends_with('.') {
        return !is_abbreviation_token(trimmed);
    }
    false
}

fn is_standalone_punct(token: &str) -> bool {
    matches!(
        token,
        "." | "," | ";" | ":" | "!" | "?" | "…" | "..." | ")" | "]" | "»" | "'" | "’"
    )
}

fn join_word_tokens(tokens: &[String]) -> String {
    let mut out = String::new();
    for tok in tokens {
        let t = tok.trim();
        if t.is_empty() {
            continue;
        }
        if out.is_empty() {
            out.push_str(t);
        } else if is_standalone_punct(t) || out.ends_with('\'') || out.ends_with('’') || out.ends_with('(') || out.ends_with('«') {
            // Note: in Italian, elisions like "l'" + "energia" or "un'" + "onda" may come as separate word tokens!
            out.push_str(t);
        } else {
            out.push(' ');
            out.push_str(t);
        }
    }
    normalize_whitespace(&out)
}

pub fn normalize_whitespace(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Splits a block of text into clean sentences while respecting Italian & English abbreviations
/// and capping unpunctuated runs at `max_words_per_sentence`.
pub fn split_text_into_sentences(text: &str, max_words_per_sentence: usize) -> Vec<String> {
    let clean = normalize_whitespace(text);
    if clean.is_empty() {
        return Vec::new();
    }
    let max_words = max_words_per_sentence.max(8);
    let words: Vec<&str> = clean.split(' ').filter(|w| !w.is_empty()).collect();
    let mut sentences = Vec::new();
    let mut current: Vec<&str> = Vec::new();

    for (idx, &w) in words.iter().enumerate() {
        current.push(w);
        let is_last = idx + 1 == words.len();
        if is_last {
            break;
        }
        let has_terminal = ends_sentence_token(w);
        let has_clause_pause =
            (w.ends_with(';') || w.ends_with(':')) && current.len() >= (max_words * 2 / 3);
        let hit_hard_cap = current.len() >= max_words
            && (w.ends_with(',') || w.ends_with(';') || current.len() >= max_words + 4);

        if (has_terminal && current.len() >= 2) || has_clause_pause || hit_hard_cap {
            let joined = current.join(" ");
            if !joined.trim().is_empty() {
                sentences.push(joined);
            }
            current.clear();
        }
    }

    if !current.is_empty() {
        let joined = current.join(" ");
        if !joined.trim().is_empty() {
            // If trailing fragment is just 1 word and the previous sentence did not end with terminal punct, append it
            let prev_unfinished = sentences
                .last()
                .map(|prev| !ends_sentence_token(prev))
                .unwrap_or(false);
            if current.len() == 1 && prev_unfinished && !ends_sentence_token(&joined) {
                if let Some(last) = sentences.last_mut() {
                    last.push(' ');
                    last.push_str(&joined);
                }
            } else {
                sentences.push(joined);
            }
        }
    }

    sentences
}

pub fn align_chunk_output(
    raw: &RawSttChunkOutput,
    chunk_offset_sec: f64,
    chunk_duration_sec: f64,
) -> Vec<AlignedSentence> {
    let valid_words: Vec<RawSttWord> = raw
        .words
        .iter()
        .filter_map(|w| {
            let t = w.text.trim();
            if t.is_empty() || !w.start.is_finite() || !w.end.is_finite() {
                None
            } else {
                let s = w.start.max(0.0);
                let e = w.end.max(s);
                Some(RawSttWord {
                    text: t.to_string(),
                    start: s,
                    end: e,
                })
            }
        })
        .collect();

    let mut local_sentences = if !valid_words.is_empty() {
        align_from_words(&valid_words)
    } else if !raw.segments.is_empty() {
        align_from_segments(&raw.segments)
    } else {
        align_from_plain_text(&raw.text, chunk_duration_sec.max(1.0))
    };

    // Offset by chunk start & enforce monotonic clean intervals
    let offset = chunk_offset_sec.max(0.0);
    for s in &mut local_sentences {
        s.start_sec = round3((s.start_sec + offset).max(0.0));
        s.end_sec = round3((s.end_sec + offset).max(s.start_sec + 0.15));
    }

    for i in 0..local_sentences.len() {
        if i + 1 < local_sentences.len() {
            if local_sentences[i + 1].start_sec < local_sentences[i].start_sec {
                local_sentences[i + 1].start_sec = local_sentences[i].start_sec;
            }
            if local_sentences[i].end_sec > local_sentences[i + 1].start_sec
                && local_sentences[i + 1].start_sec > local_sentences[i].start_sec
            {
                local_sentences[i].end_sec = local_sentences[i + 1].start_sec;
            }
        }
    }

    local_sentences
}

fn align_from_words(words: &[RawSttWord]) -> Vec<AlignedSentence> {
    let mut out = Vec::new();
    let mut buf_tokens: Vec<String> = Vec::new();
    let mut start_sec = 0.0;

    for (idx, w) in words.iter().enumerate() {
        if buf_tokens.is_empty() {
            start_sec = w.start;
        }
        buf_tokens.push(w.text.clone());
        let end_sec = w.end.max(w.start);

        let is_last = idx + 1 == words.len();
        let next_gap = if !is_last {
            (words[idx + 1].start - end_sec).max(0.0)
        } else {
            0.0
        };
        let dur = (end_sec - start_sec).max(0.0);
        let word_count = buf_tokens.iter().filter(|t| !is_standalone_punct(t)).count();

        let terminal = ends_sentence_token(&w.text) && (word_count >= 3 || dur >= 1.1 || next_gap >= 0.45);
        let pause_break = next_gap >= 1.15 && word_count >= 5;
        let clause_cap = word_count >= 24
            && (w.text.ends_with(',') || w.text.ends_with(';') || w.text.ends_with(':') || word_count >= 28);

        if is_last || terminal || pause_break || clause_cap {
            let text = join_word_tokens(&buf_tokens);
            if !text.is_empty() {
                out.push(AlignedSentence {
                    start_sec,
                    end_sec: end_sec.max(start_sec + 0.15),
                    text,
                });
            }
            buf_tokens.clear();
        }
    }
    out
}

fn align_from_segments(segments: &[RawSttSegment]) -> Vec<AlignedSentence> {
    // Step 1: Split multi-sentence segments proportionally by character count
    let mut pieces: Vec<AlignedSentence> = Vec::new();
    for seg in segments {
        let clean = normalize_whitespace(&seg.text);
        if clean.is_empty() {
            continue;
        }
        let seg_start = if seg.start.is_finite() { seg.start.max(0.0) } else { 0.0 };
        let seg_end = if seg.end.is_finite() {
            seg.end.max(seg_start + 0.2)
        } else {
            seg_start + 2.0
        };
        let sub_sentences = split_text_into_sentences(&clean, 26);
        if sub_sentences.len() <= 1 {
            pieces.push(AlignedSentence {
                start_sec: seg_start,
                end_sec: seg_end,
                text: clean,
            });
        } else {
            let total_chars: usize = sub_sentences.iter().map(|s| s.chars().count().max(1)).sum();
            let seg_dur = (seg_end - seg_start).max(0.2);
            let mut cursor = seg_start;
            for (i, sub) in sub_sentences.iter().enumerate() {
                let frac = (sub.chars().count().max(1) as f64) / (total_chars.max(1) as f64);
                let sub_end = if i + 1 == sub_sentences.len() {
                    seg_end
                } else {
                    (cursor + seg_dur * frac).min(seg_end)
                };
                pieces.push(AlignedSentence {
                    start_sec: cursor,
                    end_sec: sub_end.max(cursor + 0.15),
                    text: sub.clone(),
                });
                cursor = sub_end;
            }
        }
    }

    // Step 2: Merge ultra-short unpunctuated consecutive fragments into natural sentences
    let mut merged: Vec<AlignedSentence> = Vec::new();
    for piece in pieces {
        if let Some(prev) = merged.last_mut() {
            let prev_words = prev.text.split_whitespace().count();
            let piece_words = piece.text.split_whitespace().count();
            let gap = (piece.start_sec - prev.end_sec).max(0.0);
            let prev_ends = ends_sentence_token(&prev.text);
            if !prev_ends && gap < 0.55 && prev_words < 6 && (prev_words + piece_words) <= 24 {
                prev.text = format!("{} {}", prev.text, piece.text);
                prev.end_sec = piece.end_sec.max(prev.end_sec);
                continue;
            }
        }
        merged.push(piece);
    }

    merged
}

fn align_from_plain_text(text: &str, duration_sec: f64) -> Vec<AlignedSentence> {
    let sentences = split_text_into_sentences(text, 24);
    if sentences.is_empty() {
        return Vec::new();
    }
    let total_chars: usize = sentences.iter().map(|s| s.chars().count().max(1)).sum();
    let total_dur = duration_sec.max(sentences.len() as f64 * 0.5);
    let mut cursor = 0.0;
    let mut out = Vec::with_capacity(sentences.len());

    for (idx, s) in sentences.iter().enumerate() {
        let frac = (s.chars().count().max(1) as f64) / (total_chars.max(1) as f64);
        let end = if idx + 1 == sentences.len() {
            total_dur
        } else {
            (cursor + total_dur * frac).min(total_dur)
        };
        out.push(AlignedSentence {
            start_sec: cursor,
            end_sec: end.max(cursor + 0.15),
            text: s.clone(),
        });
        cursor = end;
    }
    out
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_italian_abbreviations_preserved_during_sentence_split() {
        let sample = "Buongiorno, sono il Prof. Rossi e con la Dott.ssa Bianchi vedremo la Fig. 2 a pag. 14. Iniziamo subito con il primo teorema!";
        let sentences = split_text_into_sentences(sample, 26);
        assert_eq!(sentences.len(), 2);
        assert_eq!(
            sentences[0],
            "Buongiorno, sono il Prof. Rossi e con la Dott.ssa Bianchi vedremo la Fig. 2 a pag. 14."
        );
        assert_eq!(sentences[1], "Iniziamo subito con il primo teorema!");

        // Unpunctuated 1-word trailing token MUST NOT be glued onto a sentence that already ended with `.`
        let trailing = split_text_into_sentences("Questa è la prima legge della termodinamica. Grazie", 26);
        assert_eq!(trailing.len(), 2);
        assert_eq!(trailing[0], "Questa è la prima legge della termodinamica.");
        assert_eq!(trailing[1], "Grazie");
    }

    #[test]
    fn test_word_alignment_handles_elevenlabs_spacing_and_chunk_offsets() {
        let raw = RawSttChunkOutput {
            text: String::new(),
            words: vec![
                RawSttWord { text: "Oggi".into(), start: 0.0, end: 0.4 },
                RawSttWord { text: " ".into(), start: 0.4, end: 0.45 },
                RawSttWord { text: "studiamo".into(), start: 0.45, end: 1.0 },
                RawSttWord { text: "dell".into(), start: 1.02, end: 1.10 },
                RawSttWord { text: "'".into(), start: 1.10, end: 1.12 },
                RawSttWord { text: "entropia.".into(), start: 1.15, end: 1.8 },
                RawSttWord { text: "Vediamo".into(), start: 2.1, end: 2.6 },
                RawSttWord { text: "il".into(), start: 2.65, end: 2.8 },
                RawSttWord { text: "secondo".into(), start: 2.85, end: 3.3 },
                RawSttWord { text: "principio.".into(), start: 3.35, end: 4.0 },
            ],
            segments: vec![],
        };
        let aligned = align_chunk_output(&raw, 600.0, 10.0);
        assert_eq!(aligned.len(), 2);
        assert_eq!(aligned[0].text, "Oggi studiamo dell'entropia.");
        assert_eq!(aligned[0].start_sec, 600.0);
        assert_eq!(aligned[0].end_sec, 601.8);
        assert_eq!(aligned[1].text, "Vediamo il secondo principio.");
        assert_eq!(aligned[1].start_sec, 602.1);
        assert_eq!(aligned[1].end_sec, 604.0);
    }

    #[test]
    fn test_plain_text_fallback_handles_empty_and_distributes_timestamps() {
        let empty = RawSttChunkOutput::default();
        assert!(align_chunk_output(&empty, 0.0, 30.0).is_empty());

        let text_only = RawSttChunkOutput {
            text: "Prima frase della lezione. Seconda frase molto importante.".into(),
            words: vec![],
            segments: vec![],
        };
        let aligned = align_chunk_output(&text_only, 10.0, 20.0);
        assert_eq!(aligned.len(), 2);
        assert_eq!(aligned[0].start_sec, 10.0);
        assert!(aligned[0].end_sec > 15.0 && aligned[0].end_sec < 25.0);
        assert_eq!(aligned[1].end_sec, 30.0);
    }
}
