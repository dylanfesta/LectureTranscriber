//! Optional LLM post-processing via OpenRouter (or OpenAI-compatible `/chat/completions`):
//!   1. Index-locked transcript cleanup (preserves exact sentence timestamps & spoken language)
//!   2. Self-contained lecture section summarization (>= 1–2+ min per section, matching 1–2 slides)

use crate::database::TranscriptSentence;
use crate::stt_client::{format_api_error, normalize_spoken_language, spoken_language_display_name};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct LlmRequestConfig {
    pub base_url: String,
    pub api_key: String,
    pub model_id: String,
    pub spoken_language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DraftSummarySection {
    pub start_sec: f64,
    pub end_sec: f64,
    pub title: String,
    pub markdown_text: String,
}

const CLEAN_BATCH_SIZE: usize = 45;
const SUMMARY_WINDOW_TARGET_SEC: f64 = 2400.0; // 40-minute windows for multi-hour lectures
const SUMMARY_WINDOW_MAX_SENTENCES: usize = 360;

pub async fn clean_transcript_sentences(
    client: &reqwest::Client,
    cfg: &LlmRequestConfig,
    sentences: &[TranscriptSentence],
    cancel_flag: &AtomicBool,
) -> Result<HashMap<i64, String>, String> {
    let non_empty_sentences: Vec<&TranscriptSentence> = sentences
        .iter()
        .filter(|s| !s.text.trim().is_empty())
        .collect();
    if non_empty_sentences.is_empty() {
        return Ok(HashMap::new());
    }
    let lang_norm = normalize_spoken_language(&cfg.spoken_language);
    let lang_instruction = if lang_norm == "auto" {
        "Keep the exact same language as the original spoken transcript (do NOT translate).".to_string()
    } else {
        format!(
            "Keep everything strictly in {} (ISO code '{}') — do NOT translate into another language.",
            spoken_language_display_name(&lang_norm),
            lang_norm
        )
    };

    let mut cleaned_map: HashMap<i64, String> = HashMap::with_capacity(non_empty_sentences.len());

    for chunk in non_empty_sentences.chunks(CLEAN_BATCH_SIZE) {
        if cancel_flag.load(Ordering::Acquire) {
            return Err("CANCELLED".to_string());
        }
        let items_json: Vec<Value> = chunk
            .iter()
            .map(|s| json!({ "id": s.id, "text": s.text }))
            .collect();

        let system_prompt = format!(
            "You are an expert academic lecture transcript editor. \
             Clean spoken disfluencies (filler sounds like 'ehm', 'uhm', accidental stutters), \
             fix punctuation and capitalization, and correct obvious speech-to-text typos in technical or scientific terms \
             while preserving the speaker's exact meaning and sentence-by-sentence alignment. \
             {lang_instruction} \
             Return ONLY valid JSON of the form: {{\"sentences\": [{{\"id\": <number>, \"text\": \"<cleaned sentence>\"}}]}} \
             with the exact same sentence IDs."
        );
        let user_prompt = serde_json::to_string(&json!({ "sentences": items_json }))
            .unwrap_or_else(|_| "{}".to_string());

        let raw_content =
            call_chat_completion_cancellable(client, cfg, &system_prompt, &user_prompt, cancel_flag)
                .await?;
        if let Some(parsed) = extract_json_value(&raw_content) {
            let arr_opt = parsed
                .get("sentences")
                .and_then(|v| v.as_array())
                .or_else(|| parsed.as_array());
            if let Some(arr) = arr_opt {
                for item in arr {
                    let id_opt = item.get("id").and_then(|v| v.as_i64());
                    let text_opt = item.get("text").and_then(|v| v.as_str());
                    if let (Some(sid), Some(txt)) = (id_opt, text_opt) {
                        let clean_txt = txt.trim();
                        if !clean_txt.is_empty() {
                            cleaned_map.insert(sid, clean_txt.to_string());
                        }
                    }
                }
            }
        }
    }

    if !non_empty_sentences.is_empty() && cleaned_map.is_empty() {
        return Err("LLM cleanup response did not contain valid JSON sentences.".to_string());
    }

    Ok(cleaned_map)
}

fn partition_sentences_into_summary_windows(
    sentences: &[TranscriptSentence],
    effective_duration: f64,
    min_sec: f64,
) -> Vec<&[TranscriptSentence]> {
    if sentences.len() <= SUMMARY_WINDOW_MAX_SENTENCES
        && effective_duration <= SUMMARY_WINDOW_TARGET_SEC * 1.25
    {
        return vec![sentences];
    }

    let window_sec = SUMMARY_WINDOW_TARGET_SEC.max(min_sec * 3.0);
    let mut windows: Vec<&[TranscriptSentence]> = Vec::new();
    let mut start_idx = 0usize;

    while start_idx < sentences.len() {
        let win_start_sec = sentences[start_idx].start_sec;
        let mut end_idx = start_idx;
        while end_idx < sentences.len() {
            let span_sec = sentences[end_idx].end_sec - win_start_sec;
            let count = end_idx - start_idx + 1;
            end_idx += 1;
            if span_sec >= window_sec || count >= SUMMARY_WINDOW_MAX_SENTENCES {
                break;
            }
        }
        // Avoid leaving a tiny trailing window shorter than 1.5 * min_sec
        let remaining = sentences.len() - end_idx;
        if remaining > 0 {
            let tail_span =
                effective_duration - sentences[end_idx].start_sec;
            if remaining < 25 || tail_span < min_sec * 1.5 {
                end_idx = sentences.len();
            }
        }
        windows.push(&sentences[start_idx..end_idx]);
        start_idx = end_idx;
    }

    windows
}

pub async fn summarize_lecture_sections(
    client: &reqwest::Client,
    cfg: &LlmRequestConfig,
    lecture_title: &str,
    sentences: &[TranscriptSentence],
    total_duration_sec: f64,
    min_section_seconds: i64,
    cancel_flag: &AtomicBool,
) -> Result<Vec<DraftSummarySection>, String> {
    if sentences.is_empty() {
        return Ok(Vec::new());
    }

    let effective_duration = total_duration_sec
        .max(sentences.last().map(|s| s.end_sec).unwrap_or(0.0))
        .max(1.0);
    let min_sec = (min_section_seconds.clamp(60, 900)) as f64;

    let lang_norm = normalize_spoken_language(&cfg.spoken_language);
    let lang_instruction = if lang_norm == "auto" {
        "Write all section titles and Markdown summaries in the exact same language spoken in the lecture.".to_string()
    } else {
        format!(
            "Write all section titles and Markdown summaries in {} (ISO code '{}').",
            spoken_language_display_name(&lang_norm),
            lang_norm
        )
    };

    let windows =
        partition_sentences_into_summary_windows(sentences, effective_duration, min_sec);
    let mut raw_sections: Vec<DraftSummarySection> = Vec::new();

    for (w_idx, win_sentences) in windows.iter().enumerate() {
        if cancel_flag.load(Ordering::Acquire) {
            return Err("CANCELLED".to_string());
        }
        let win_start = if w_idx == 0 {
            0.0
        } else {
            win_sentences.first().map(|s| s.start_sec).unwrap_or(0.0)
        };
        let win_end = if w_idx + 1 == windows.len() {
            effective_duration
        } else {
            win_sentences
                .last()
                .map(|s| s.end_sec)
                .unwrap_or(effective_duration)
                .max(win_start + 1.0)
        };
        let win_dur = (win_end - win_start).max(1.0);
        let max_sections = ((win_dur / min_sec).floor() as usize).max(1);

        let mut transcript_lines = String::new();
        for s in *win_sentences {
            transcript_lines.push_str(&format!(
                "[{:.1}s - {:.1}s] {}\n",
                s.start_sec,
                s.end_sec,
                s.text.trim()
            ));
        }

        let system_prompt = format!(
            "You are an expert university teaching assistant summarizing a recorded lecture titled \"{}\".\n\
             Partition this lecture range ([{:.1}s .. {:.1}s]) chronologically into self-contained thematic sections that match 1–2 lecture slides or a coherent subsection.\n\
             CRITICAL TIMING RULES:\n\
             - Time range covered here is {:.1}s to {:.1}s (span {:.1} seconds).\n\
             - Each section MUST span AT LEAST {:.0} seconds ({:.1}+ minutes) of audio whenever the span allows (produce at most {} sections).\n\
             - Sections must cover [{:.1}s .. {:.1}s] chronologically from start to finish.\n\
             - {lang_instruction}\n\
             - Format each `markdown_text` using concise, readable Markdown: 2–5 bullet points (`- `), **bold** key terms/definitions, and any key relationships or formulas.\n\
             Return ONLY valid JSON matching:\n\
             {{\"sections\": [{{\"start_sec\": {:.1}, \"end_sec\": {:.1}, \"title\": \"Section Title\", \"markdown_text\": \"- **Concept**: explanation...\"}}]}}",
            lecture_title,
            win_start,
            win_end,
            win_start,
            win_end,
            win_dur,
            min_sec,
            min_sec / 60.0,
            max_sections,
            win_start,
            win_end,
            win_start,
            (win_start + min_sec).min(win_end),
        );

        let raw_content = call_chat_completion_cancellable(
            client,
            cfg,
            &system_prompt,
            &transcript_lines,
            cancel_flag,
        )
        .await?;
        let parsed = extract_json_value(&raw_content).ok_or_else(|| {
            "LLM summary response did not contain valid JSON sections.".to_string()
        })?;

        let arr = parsed
            .get("sections")
            .and_then(|v| v.as_array())
            .or_else(|| parsed.as_array())
            .ok_or_else(|| "LLM summary JSON is missing `sections` array.".to_string())?;

        for item in arr {
            let start_sec = item
                .get("start_sec")
                .or_else(|| item.get("start"))
                .and_then(|v| {
                    v.as_f64()
                        .or_else(|| v.as_i64().map(|i| i as f64))
                        .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
                })
                .unwrap_or(win_start)
                .max(0.0);
            let end_sec = item
                .get("end_sec")
                .or_else(|| item.get("end"))
                .and_then(|v| {
                    v.as_f64()
                        .or_else(|| v.as_i64().map(|i| i as f64))
                        .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
                })
                .unwrap_or(start_sec + min_sec)
                .max(start_sec);
            let next_num = raw_sections.len() + 1;
            let title = item
                .get("title")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("Section {next_num}"));
            let markdown_text = item
                .get("markdown_text")
                .or_else(|| item.get("summary"))
                .or_else(|| item.get("markdown"))
                .or_else(|| item.get("content"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if !markdown_text.is_empty() {
                raw_sections.push(DraftSummarySection {
                    start_sec,
                    end_sec,
                    title,
                    markdown_text,
                });
            }
        }
    }

    if raw_sections.is_empty() {
        return Err("LLM returned zero non-empty summary sections.".to_string());
    }

    Ok(enforce_section_constraints(
        raw_sections,
        effective_duration,
        min_sec,
    ))
}

fn combine_section_titles(primary: &str, secondary: &str) -> String {
    if primary.contains(secondary) || primary.matches(" · ").count() >= 2 || primary.chars().count() >= 90 {
        primary.to_string()
    } else {
        format!("{primary} · {secondary}")
    }
}

/// Ensures summary sections are chronologically sorted, cover `[0 .. total_duration_sec]`
/// without gaps for smooth slow section-to-section playback sync, and each strictly span at least
/// `min_section_sec` whenever `total_duration_sec >= min_section_sec`.
pub fn enforce_section_constraints(
    mut sections: Vec<DraftSummarySection>,
    total_duration_sec: f64,
    min_section_sec: f64,
) -> Vec<DraftSummarySection> {
    if sections.is_empty() {
        return Vec::new();
    }

    let total_dur = total_duration_sec.max(1.0);
    sections.sort_by(|a, b| {
        a.start_sec
            .partial_cmp(&b.start_sec)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    // Make intervals contiguous across [0.0 .. total_dur]
    sections[0].start_sec = 0.0;
    for i in 0..sections.len() {
        if i + 1 < sections.len() {
            let next_start = sections[i + 1]
                .start_sec
                .clamp(sections[i].start_sec, total_dur);
            sections[i].end_sec = next_start;
            sections[i + 1].start_sec = next_start;
        } else {
            sections[i].end_sec = total_dur.max(sections[i].start_sec);
        }
    }

    // If total lecture is shorter than `min_section_sec`, collapse into 1 self-contained section
    if total_dur < min_section_sec && sections.len() > 1 {
        let mut first = sections.remove(0);
        for sec in sections {
            first.end_sec = sec.end_sec;
            first.title = combine_section_titles(&first.title, &sec.title);
            first.markdown_text = format!("{}\n\n{}", first.markdown_text, sec.markdown_text);
        }
        return vec![first];
    }

    // Merge sections shorter than `min_section_sec` into neighbors so every section genuinely
    // spans `>= min_section_sec` (matching 1–2 slides / >= 1–2+ min of audio).
    if total_dur >= min_section_sec && sections.len() > 1 {
        let eps = 1e-3;
        let mut merged: Vec<DraftSummarySection> = Vec::with_capacity(sections.len());
        for sec in sections {
            if let Some(prev) = merged.last_mut() {
                let prev_dur = prev.end_sec - prev.start_sec;
                if prev_dur + eps < min_section_sec {
                    prev.end_sec = sec.end_sec;
                    prev.title = combine_section_titles(&prev.title, &sec.title);
                    prev.markdown_text = format!("{}\n\n{}", prev.markdown_text, sec.markdown_text);
                    continue;
                }
            }
            merged.push(sec);
        }
        // Check if trailing section(s) ended up shorter than `min_section_sec` and merge backward
        while merged.len() > 1 {
            let last_dur = merged
                .last()
                .map(|s| s.end_sec - s.start_sec)
                .unwrap_or(min_section_sec);
            if last_dur + eps < min_section_sec {
                if let Some(tail) = merged.pop() {
                    if let Some(prev) = merged.last_mut() {
                        prev.end_sec = tail.end_sec;
                        prev.markdown_text = format!(
                            "{}\n\n### {}\n{}",
                            prev.markdown_text, tail.title, tail.markdown_text
                        );
                    }
                }
            } else {
                break;
            }
        }
        return merged;
    }

    sections
}

async fn call_chat_completion_cancellable(
    client: &reqwest::Client,
    cfg: &LlmRequestConfig,
    system_prompt: &str,
    user_prompt: &str,
    cancel_flag: &AtomicBool,
) -> Result<String, String> {
    if cancel_flag.load(Ordering::Acquire) {
        return Err("CANCELLED".to_string());
    }
    let fut = call_chat_completion(client, cfg, system_prompt, user_prompt);
    tokio::pin!(fut);
    loop {
        tokio::select! {
            res = &mut fut => return res,
            _ = tokio::time::sleep(Duration::from_millis(180)) => {
                if cancel_flag.load(Ordering::Acquire) {
                    return Err("CANCELLED".to_string());
                }
            }
        }
    }
}

fn is_gemini4_or_long_reasoning_model(model_id: &str) -> bool {
    let lower = model_id.trim().to_ascii_lowercase();
    lower.contains("gemini-4")
        || lower.contains("gemini-hydrogen")
        || lower.contains("gemini-neon")
        || lower.contains("/hydrogen")
        || lower.contains("/neon")
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct LlmAttemptSpec {
    temperature: Option<f64>,
    max_tokens: Option<u64>,
    reasoning_effort: Option<&'static str>,
}

fn extract_message_text_and_length_flag(val: &Value) -> Result<(String, bool), String> {
    let choice = val
        .get("choices")
        .and_then(|c| c.get(0))
        .ok_or_else(|| "LLM response missing `choices[0]`.".to_string())?;
    let finish_reason = choice
        .get("finish_reason")
        .and_then(|f| f.as_str())
        .unwrap_or("");
    let hit_length = finish_reason.eq_ignore_ascii_case("length")
        || finish_reason.eq_ignore_ascii_case("max_tokens");
    let content_val = choice.get("message").and_then(|m| m.get("content"));

    let extracted = match content_val {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => {
            let mut out = String::new();
            for part in parts {
                let ptype = part.get("type").and_then(|t| t.as_str()).unwrap_or("text");
                if matches!(ptype, "thinking" | "reasoning" | "thought") {
                    continue;
                }
                if let Some(txt) = part.get("text").and_then(|t| t.as_str()) {
                    if !out.is_empty() && !out.ends_with('\n') {
                        out.push('\n');
                    }
                    out.push_str(txt);
                }
            }
            out
        }
        _ => String::new(),
    };

    Ok((extracted, hit_length))
}

async fn call_chat_completion(
    client: &reqwest::Client,
    cfg: &LlmRequestConfig,
    system_prompt: &str,
    user_prompt: &str,
) -> Result<String, String> {
    let clean_base = cfg.base_url.trim().trim_end_matches('/');
    let endpoint = if clean_base.ends_with("/chat/completions") {
        clean_base.to_string()
    } else {
        format!("{clean_base}/chat/completions")
    };

    let model_trimmed = cfg.model_id.trim();
    let is_gemini4 = is_gemini4_or_long_reasoning_model(model_trimmed);
    // Gemini 4 Hydrogen & Neon expose up to 1M max output tokens and share max_tokens with internal thinking:
    // setting 16384 avoids OpenRouter's 1M-token credit-cap HTTP 402 rejection on $2–$5 capped keys while
    // leaving ample headroom for reasoning + structured JSON output.
    let initial_max_tokens: Option<u64> = if is_gemini4 { Some(16_384) } else { None };

    let mut attempts: Vec<LlmAttemptSpec> = vec![LlmAttemptSpec {
        temperature: Some(0.2),
        max_tokens: initial_max_tokens,
        reasoning_effort: None,
    }];
    let mut idx = 0usize;
    let mut saw_402 = false;
    let mut last_err = String::new();

    while idx < attempts.len() {
        let spec = attempts[idx];
        idx += 1;

        let mut payload = json!({
            "model": model_trimmed,
            "messages": [
                { "role": "system", "content": system_prompt },
                { "role": "user", "content": user_prompt }
            ]
        });
        if let Some(obj) = payload.as_object_mut() {
            if let Some(t) = spec.temperature {
                obj.insert("temperature".to_string(), json!(t));
            }
            if let Some(mt) = spec.max_tokens {
                obj.insert("max_tokens".to_string(), json!(mt));
            }
            if let Some(effort) = spec.reasoning_effort {
                obj.insert("reasoning".to_string(), json!({ "effort": effort }));
            }
        }

        let resp = client
            .post(&endpoint)
            .header("Authorization", format!("Bearer {}", cfg.api_key.trim()))
            .header("Content-Type", "application/json")
            .header(
                "HTTP-Referer",
                "https://github.com/dylanfesta/LectureTranscriber",
            )
            .header("X-Title", "LectureTranscriber")
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("Network error calling LLM endpoint '{endpoint}': {e}"))?;

        let status = resp.status();
        let code = status.as_u16();
        let body_text = resp.text().await.unwrap_or_default();
        if status.is_success() {
            let val: Value = serde_json::from_str(&body_text)
                .map_err(|e| format!("Invalid JSON from LLM endpoint: {e}"))?;
            let (extracted, hit_length) = extract_message_text_and_length_flag(&val)?;

            if hit_length && (extracted.trim().is_empty() || extract_json_value(&extracted).is_none()) {
                last_err =
                    "LLM output reached `max_tokens` during reasoning before completing final JSON."
                        .to_string();
                if attempts.len() < 5 {
                    if !saw_402 && spec.max_tokens.unwrap_or(0) < 32_768 {
                        let cand = LlmAttemptSpec {
                            temperature: spec.temperature,
                            max_tokens: Some(32_768),
                            reasoning_effort: if is_gemini4 { Some("medium") } else { None },
                        };
                        if !attempts.contains(&cand) {
                            attempts.push(cand);
                            continue;
                        }
                    }
                    if is_gemini4 && spec.reasoning_effort != Some("low") {
                        let cand = LlmAttemptSpec {
                            temperature: spec.temperature,
                            max_tokens: spec.max_tokens,
                            reasoning_effort: Some("low"),
                        };
                        if !attempts.contains(&cand) {
                            attempts.push(cand);
                            continue;
                        }
                    }
                }
                return Err(last_err);
            }

            if extracted.trim().is_empty() {
                return Err("LLM response missing `choices[0].message.content`.".to_string());
            }
            return Ok(extracted);
        }

        last_err = format_api_error("LLM API", code, &body_text);

        // OpenRouter returns HTTP 402 when `max_tokens` reservation exceeds remaining key cap:
        // step down `max_tokens` (32768 -> 16384 -> 8192 -> 4096) and lower reasoning effort on tight caps
        // so thinking tokens do not starve the JSON response.
        if code == 402 && attempts.len() < 5 {
            saw_402 = true;
            let next_mt = match spec.max_tokens {
                Some(mt) if mt > 16_384 => Some(16_384),
                None => Some(8_192),
                Some(mt) if mt > 8_192 => Some(8_192),
                Some(mt) if mt > 4_096 => Some(4_096),
                _ => None,
            };
            if let Some(nmt) = next_mt {
                let cand = LlmAttemptSpec {
                    temperature: spec.temperature,
                    max_tokens: Some(nmt),
                    reasoning_effort: if is_gemini4
                        && (nmt <= 8_192 || (nmt <= 16_384 && spec.max_tokens > Some(16_384)))
                    {
                        Some("low")
                    } else {
                        spec.reasoning_effort
                    },
                };
                if !attempts.contains(&cand) {
                    attempts.push(cand);
                    continue;
                }
            }
        }

        // Strict reasoning endpoints may reject `reasoning`, `temperature`, or custom `max_tokens` with HTTP 400/422:
        if (code == 400 || code == 422) && attempts.len() < 5 {
            if spec.reasoning_effort.is_some() {
                let no_reasoning = LlmAttemptSpec {
                    temperature: spec.temperature,
                    max_tokens: spec.max_tokens,
                    reasoning_effort: None,
                };
                if !attempts.contains(&no_reasoning) {
                    attempts.push(no_reasoning);
                    continue;
                }
            }
            if spec.temperature.is_some() && spec.max_tokens.is_some() {
                let keep_max_tok = LlmAttemptSpec {
                    temperature: None,
                    max_tokens: spec.max_tokens,
                    reasoning_effort: None,
                };
                if !attempts.contains(&keep_max_tok) {
                    attempts.push(keep_max_tok);
                    continue;
                }
            }
            if spec.temperature.is_some() || spec.max_tokens.is_some() {
                let minimal = LlmAttemptSpec {
                    temperature: None,
                    max_tokens: None,
                    reasoning_effort: None,
                };
                if !attempts.contains(&minimal) {
                    attempts.push(minimal);
                    continue;
                }
            }
        }
    }

    Err(last_err)
}

fn strip_inline_thinking_blocks(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(open_idx) = rest.to_ascii_lowercase().find("<think>") {
        out.push_str(&rest[..open_idx]);
        let after_open = &rest[open_idx + "<think>".len()..];
        if let Some(close_idx) = after_open.to_ascii_lowercase().find("</think>") {
            rest = &after_open[close_idx + "</think>".len()..];
        } else {
            // Unclosed `<think>` block (truncated mid-thought): nothing after it is final JSON
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

fn try_extract_json_from_slice(text: &str) -> Option<Value> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        if v.is_object() || v.is_array() {
            return Some(v);
        }
    }
    // Check all ```json ... ``` markdown code fences
    let mut search_rest = trimmed;
    while let Some(fence_start) = search_rest.find("```") {
        let after_ticks = &search_rest[fence_start + 3..];
        let after_lang = after_ticks
            .strip_prefix("json")
            .or_else(|| after_ticks.strip_prefix("JSON"))
            .unwrap_or(after_ticks)
            .trim_start();
        let Some(fence_end) = after_lang.find("```") else {
            break;
        };
        let candidate = after_lang[..fence_end].trim();
        if let Ok(v) = serde_json::from_str::<Value>(candidate) {
            if v.is_object() || v.is_array() {
                return Some(v);
            }
        }
        search_rest = &after_lang[fence_end + 3..];
    }

    // Scan each `{` offset so preamble text containing `{...}` before the real JSON never breaks parsing
    let last_brace_opt = trimmed.rfind('}');
    for (byte_idx, ch) in trimmed.char_indices() {
        if ch != '{' {
            continue;
        }
        if let Some(last_brace) = last_brace_opt {
            if last_brace > byte_idx {
                if let Ok(v) = serde_json::from_str::<Value>(&trimmed[byte_idx..=last_brace]) {
                    if v.is_object() {
                        return Some(v);
                    }
                }
            }
        }
        let mut stream = serde_json::Deserializer::from_str(&trimmed[byte_idx..]).into_iter::<Value>();
        if let Some(Ok(v)) = stream.next() {
            if v.is_object() {
                return Some(v);
            }
        }
    }
    None
}

pub fn extract_json_value(raw: &str) -> Option<Value> {
    let stripped = strip_inline_thinking_blocks(raw);
    try_extract_json_from_slice(&stripped).or_else(|| {
        if stripped.len() != raw.len() {
            try_extract_json_from_slice(raw)
        } else {
            None
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_json_from_markdown_code_fence() {
        let raw = "Ecco il risultato:\n```json\n{\"sections\": [{\"start_sec\": 0, \"end_sec\": 120, \"title\": \"Intro\", \"markdown_text\": \"- Punto 1\"}]}\n```";
        let val = extract_json_value(raw).expect("Should parse fenced JSON");
        assert_eq!(val["sections"].as_array().unwrap().len(), 1);

        // Reasoning `<think>...</think>` containing `{...}` before unfenced JSON must not break extraction
        let with_think = "<think>Plan: format as {\"sections\": [...]} for [0..150s]</think>\n{\"sections\": [{\"start_sec\": 0, \"end_sec\": 150, \"title\": \"Entropia\", \"markdown_text\": \"- **dS >= 0**\"}]}";
        let val2 = extract_json_value(with_think).expect("Should strip <think> block with braces");
        assert_eq!(val2["sections"][0]["title"], "Entropia");

        // Unfenced preamble containing `{invalid}` before valid JSON + trailing prose after JSON
        let with_preamble_braces = "Note on schema {id, text}:\n{\"sentences\": [{\"id\": 7, \"text\": \"Frase pulita.\"}]}\nDone.";
        let val3 = extract_json_value(with_preamble_braces)
            .expect("Should skip invalid preamble braces and trailing prose");
        assert_eq!(val3["sentences"][0]["id"], 7);
    }

    #[test]
    fn test_enforce_section_constraints_merges_short_micro_sections() {
        let draft = vec![
            DraftSummarySection {
                start_sec: 5.0,
                end_sec: 35.0,
                title: "Slide 1a".into(),
                markdown_text: "- Intro".into(),
            },
            DraftSummarySection {
                start_sec: 35.0,
                end_sec: 130.0,
                title: "Slide 1b".into(),
                markdown_text: "- Definizione".into(),
            },
            DraftSummarySection {
                start_sec: 130.0,
                end_sec: 270.0,
                title: "Slide 2".into(),
                markdown_text: "- Teorema".into(),
            },
            DraftSummarySection {
                start_sec: 270.0,
                end_sec: 300.0,
                title: "Chiusura".into(),
                markdown_text: "- Domande".into(),
            },
        ];
        // Minimum 105s (1m45s) on a 300s (5m) lecture:
        // Slide 1a (30s) merges with Slide 1b -> [0..130] (130s >= 105s)
        // Chiusura (30s tail) merges backward into Slide 2 -> [130..300] (170s >= 105s)
        let enforced = enforce_section_constraints(draft, 300.0, 105.0);
        assert_eq!(enforced.len(), 2);
        assert_eq!(enforced[0].start_sec, 0.0);
        assert_eq!(enforced[0].end_sec, 130.0);
        assert_eq!(enforced[1].start_sec, 130.0);
        assert_eq!(enforced[1].end_sec, 300.0);
        assert!(enforced[0].end_sec - enforced[0].start_sec >= 105.0);
        assert!(enforced[1].end_sec - enforced[1].start_sec >= 105.0);

        // Strict minimum enforcement without 0.85/0.75 slack: 120s minimum on [0..105, 105..210, 210..300]
        let borderline = vec![
            DraftSummarySection {
                start_sec: 0.0,
                end_sec: 105.0,
                title: "Parte 1".into(),
                markdown_text: "- A".into(),
            },
            DraftSummarySection {
                start_sec: 105.0,
                end_sec: 210.0,
                title: "Parte 2".into(),
                markdown_text: "- B".into(),
            },
            DraftSummarySection {
                start_sec: 210.0,
                end_sec: 300.0,
                title: "Parte 3".into(),
                markdown_text: "- C".into(),
            },
        ];
        let strict = enforce_section_constraints(borderline, 300.0, 120.0);
        assert!(strict.iter().all(|s| s.end_sec - s.start_sec >= 120.0));

        // Multi-hour windowing: 900 sentences across 7,200s (2 hours) splits into multiple <=360-sentence windows
        let long_sentences: Vec<TranscriptSentence> = (0..900)
            .map(|i| TranscriptSentence {
                id: i + 1,
                project_id: 1,
                seq_index: i,
                start_sec: (i as f64) * 8.0,
                end_sec: (i as f64) * 8.0 + 7.5,
                raw_text: "Frase".into(),
                text: "Frase".into(),
                is_edited: false,
            })
            .collect();
        let wins = partition_sentences_into_summary_windows(&long_sentences, 7200.0, 120.0);
        assert!(wins.len() >= 3);
        assert!(wins.iter().all(|w| w.len() <= SUMMARY_WINDOW_MAX_SENTENCES));
    }

    #[tokio::test]
    async fn test_gemini4_hydrogen_and_neon_max_tokens_402_stepdown_and_reasoning_parts() {
        use axum::{extract::State, http::StatusCode, routing::post, Json, Router};
        use std::sync::{Arc, Mutex};

        let recorded: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let rec_clone = recorded.clone();

        let app = Router::new()
            .route(
                "/v1/chat/completions",
                post(
                    |State(rec): State<Arc<Mutex<Vec<Value>>>>, Json(body): Json<Value>| async move {
                        let model = body["model"].as_str().unwrap_or("").to_string();
                        let max_tok = body.get("max_tokens").and_then(|v| v.as_u64());
                        let has_temp = body.get("temperature").is_some();
                        rec.lock().unwrap().push(body);

                        // Simulate OpenRouter $2-$5 credit cap returning 402 at 16384 tokens on Neon, succeeding at 8192
                        if model == "google/gemini-4-neon" && max_tok == Some(16_384) {
                            return (
                                StatusCode::PAYMENT_REQUIRED,
                                Json(json!({
                                    "error": { "message": "This request requires more credits, or fewer max_tokens." }
                                })),
                            );
                        }
                        // Simulate strict reasoning endpoint rejecting `temperature` with 400 on Hydrogen
                        if model == "google/gemini-4-hydrogen" && has_temp {
                            return (
                                StatusCode::BAD_REQUEST,
                                Json(json!({
                                    "error": { "message": "Unsupported parameter: temperature" }
                                })),
                            );
                        }

                        // Return multimodal array with a `thinking` block + final `text` JSON block
                        (
                            StatusCode::OK,
                            Json(json!({
                                "choices": [{
                                    "finish_reason": "stop",
                                    "message": {
                                        "role": "assistant",
                                        "content": [
                                            { "type": "thinking", "text": "Analyzing lecture structure... {invalid}" },
                                            { "type": "text", "text": "{\"sections\": [{\"start_sec\": 0.0, \"end_sec\": 150.0, \"title\": \"Introduzione\", \"markdown_text\": \"- **Concetto**: sintesi\"}]}" }
                                        ]
                                    }
                                }]
                            })),
                        )
                    },
                ),
            )
            .with_state(rec_clone);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = crate::http_client::build_api_http_client(30).unwrap();
        let sample_sentences = vec![TranscriptSentence {
            id: 1,
            project_id: 1,
            seq_index: 0,
            start_sec: 0.0,
            end_sec: 150.0,
            raw_text: "Lezione sul primo principio.".into(),
            text: "Lezione sul primo principio.".into(),
            is_edited: false,
        }];
        let cancel = AtomicBool::new(false);

        // 1. Gemini 4 Neon: starts with max_tokens=16384 -> gets 402 -> steps down to 8192 -> parses reasoning+text array
        let neon_cfg = LlmRequestConfig {
            base_url: format!("http://{addr}/v1"),
            api_key: "sk-test".into(),
            model_id: "google/gemini-4-neon".into(),
            spoken_language: "it".into(),
        };
        let neon_secs = summarize_lecture_sections(
            &client,
            &neon_cfg,
            "Termodinamica",
            &sample_sentences,
            150.0,
            120,
            &cancel,
        )
        .await
        .unwrap();
        assert_eq!(neon_secs.len(), 1);
        assert_eq!(neon_secs[0].title, "Introduzione");

        // 2. Gemini 4 Hydrogen: starts with max_tokens=16384 + temperature=0.2 -> gets 400 -> retries minimal -> succeeds
        let hydro_cfg = LlmRequestConfig {
            base_url: format!("http://{addr}/v1"),
            api_key: "sk-test".into(),
            model_id: "google/gemini-4-hydrogen".into(),
            spoken_language: "it".into(),
        };
        let hydro_secs = summarize_lecture_sections(
            &client,
            &hydro_cfg,
            "Termodinamica",
            &sample_sentences,
            150.0,
            120,
            &cancel,
        )
        .await
        .unwrap();
        assert_eq!(hydro_secs.len(), 1);

        {
            let calls = recorded.lock().unwrap();
            assert_eq!(calls.len(), 4);
            assert_eq!(calls[0]["model"], "google/gemini-4-neon");
            assert_eq!(calls[0]["max_tokens"], 16_384);
            assert_eq!(calls[1]["model"], "google/gemini-4-neon");
            assert_eq!(calls[1]["max_tokens"], 8_192);
            assert_eq!(calls[1]["reasoning"]["effort"], "low");
            assert_eq!(calls[2]["model"], "google/gemini-4-hydrogen");
            assert_eq!(calls[2]["max_tokens"], 16_384);
            assert!(calls[3].get("temperature").is_none());
            assert_eq!(calls[3]["max_tokens"], 16_384);
        }

        // 3. Test `finish_reason == "length"` mid-JSON truncation recovery -> steps up to 32768,
        //    and if 32768 hits HTTP 402 spending cap, falls back to 16384 with `reasoning.effort = "low"`!
        let trunc_calls: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let tc_clone = trunc_calls.clone();
        let trunc_app = Router::new()
            .route(
                "/v1/chat/completions",
                post(
                    |State(rec): State<Arc<Mutex<Vec<Value>>>>, Json(body): Json<Value>| async move {
                        let max_tok = body.get("max_tokens").and_then(|v| v.as_u64());
                        let effort = body
                            .get("reasoning")
                            .and_then(|r| r.get("effort"))
                            .and_then(|e| e.as_str())
                            .unwrap_or("")
                            .to_string();
                        rec.lock().unwrap().push(body);

                        // Call 1: 16384 without effort cap -> truncated mid-JSON (`finish_reason: "length"`)
                        if max_tok == Some(16_384) && effort.is_empty() {
                            return (
                                StatusCode::OK,
                                Json(json!({
                                    "choices": [{
                                        "finish_reason": "length",
                                        "message": {
                                            "role": "assistant",
                                            "content": "{\"sections\": [{\"start_sec\": 0.0, \"title\": \"Cut off..."
                                        }
                                    }]
                                })),
                            );
                        }
                        // Call 2: 32768 -> simulate OpenRouter $2 cap returning HTTP 402
                        if max_tok == Some(32_768) {
                            return (
                                StatusCode::PAYMENT_REQUIRED,
                                Json(json!({ "error": { "message": "Exceeds credit cap at 32768" } })),
                            );
                        }
                        // Call 3: 16384 with `reasoning.effort == "low"` -> completes full JSON!
                        (
                            StatusCode::OK,
                            Json(json!({
                                "choices": [{
                                    "finish_reason": "stop",
                                    "message": {
                                        "role": "assistant",
                                        "content": "{\"sections\": [{\"start_sec\": 0.0, \"end_sec\": 150.0, \"title\": \"Recuperato\", \"markdown_text\": \"- **OK**\"}]}"
                                    }
                                }]
                            })),
                        )
                    },
                ),
            )
            .with_state(tc_clone);
        let t_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let t_addr = t_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(t_listener, trunc_app).await;
        });

        let trunc_cfg = LlmRequestConfig {
            base_url: format!("http://{t_addr}/v1"),
            api_key: "sk-test".into(),
            model_id: "google/gemini-4-neon".into(),
            spoken_language: "it".into(),
        };
        let recovered = summarize_lecture_sections(
            &client,
            &trunc_cfg,
            "Meccanica Quantistica",
            &sample_sentences,
            150.0,
            120,
            &cancel,
        )
        .await
        .expect("Should recover from finish_reason=length truncation + 402 cap");
        assert_eq!(recovered[0].title, "Recuperato");
        let t_recorded = trunc_calls.lock().unwrap();
        assert_eq!(t_recorded.len(), 3);
        assert_eq!(t_recorded[0]["max_tokens"], 16_384);
        assert_eq!(t_recorded[1]["max_tokens"], 32_768);
        assert_eq!(t_recorded[1]["reasoning"]["effort"], "medium");
        assert_eq!(t_recorded[2]["max_tokens"], 16_384);
        assert_eq!(t_recorded[2]["reasoning"]["effort"], "low");
    }
}
