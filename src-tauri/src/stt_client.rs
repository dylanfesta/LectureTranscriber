//! Speech-to-Text API client for OpenRouter and equivalent gateways.
//!
//! Built-in support for all 5 target lecture transcription models—every one of which
//! supports explicit spoken language selection including Italian (`it`):
//!   1. MAI-Transcribe 2.5       (`microsoft/mai-transcribe-2.5`)
//!   2. ElevenLabs Scribe v2     (`elevenlabs/scribe-v2` / `scribe_v2`)
//!   3. Whisper Large V3         (`openai/whisper-large-v3` / `whisper-large-v3`)
//!   4. Whisper Large V3 Turbo   (`openai/whisper-large-v3-turbo` / `whisper-large-v3-turbo`)
//!   5. NVIDIA Parakeet          (`nvidia/parakeet-tdt-0.6b-v3` — multilingual v3 supporting 25 European languages incl. Italian)

use crate::transcript_aligner::{RawSttChunkOutput, RawSttSegment, RawSttWord};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttProviderPreset {
    pub id: &'static str,
    pub name: &'static str,
    pub default_stt_base_url: &'static str,
    pub default_llm_base_url: &'static str,
    pub portal_url: &'static str,
    pub wire_protocol: &'static str, // "openrouter_json", "openai_multipart", "elevenlabs_multipart"
    pub supports_all_five_models: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttModelPreset {
    pub id: &'static str,
    pub label: &'static str,
    pub vendor: &'static str,
    pub supports_italian: bool,
    pub european_only: bool,
    pub description_en: &'static str,
    pub description_it: &'static str,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpokenLanguageSpec {
    pub code: &'static str,
    pub iso639_3: &'static str,
    pub native_name: &'static str,
    pub english_name: &'static str,
    pub supported_by_parakeet_v3: bool,
}

pub const STT_PROVIDERS: &[SttProviderPreset] = &[
    SttProviderPreset {
        id: "openrouter",
        name: "OpenRouter (Recommended — All Models + Summarization)",
        default_stt_base_url: "https://openrouter.ai/api/v1",
        default_llm_base_url: "https://openrouter.ai/api/v1",
        portal_url: "https://openrouter.ai/keys",
        wire_protocol: "openrouter_json",
        supports_all_five_models: true,
    },
    SttProviderPreset {
        id: "groq",
        name: "Groq Cloud (Whisper Large V3 / Turbo + Fast LLM)",
        default_stt_base_url: "https://api.groq.com/openai/v1",
        default_llm_base_url: "https://api.groq.com/openai/v1",
        portal_url: "https://console.groq.com/keys",
        wire_protocol: "openai_multipart",
        supports_all_five_models: false,
    },
    SttProviderPreset {
        id: "elevenlabs",
        name: "ElevenLabs Direct API (Scribe v2 Native)",
        default_stt_base_url: "https://api.elevenlabs.io/v1",
        default_llm_base_url: "https://openrouter.ai/api/v1",
        portal_url: "https://elevenlabs.io/app/settings/api-keys",
        wire_protocol: "elevenlabs_multipart",
        supports_all_five_models: false,
    },
    SttProviderPreset {
        id: "openai",
        name: "OpenAI Compatible / Direct",
        default_stt_base_url: "https://api.openai.com/v1",
        default_llm_base_url: "https://api.openai.com/v1",
        portal_url: "https://platform.openai.com/api-keys",
        wire_protocol: "openai_multipart",
        supports_all_five_models: false,
    },
    SttProviderPreset {
        id: "custom",
        name: "Custom OpenAI-Compatible Gateway (LiteLLM / NIM / DeepInfra)",
        default_stt_base_url: "https://openrouter.ai/api/v1",
        default_llm_base_url: "https://openrouter.ai/api/v1",
        portal_url: "https://openrouter.ai/keys",
        wire_protocol: "openai_multipart",
        supports_all_five_models: true,
    },
];

pub const STT_MODELS: &[SttModelPreset] = &[
    SttModelPreset {
        id: "openai/whisper-large-v3-turbo",
        label: "Whisper Large V3 Turbo",
        vendor: "OpenAI",
        supports_italian: true,
        european_only: false,
        description_en: "Fast, cost-effective 99-language lecture transcription with strong Italian accuracy and timestamps.",
        description_it: "Trascrizione rapida ed economica in 99 lingue con ottima precisione per lezioni in italiano e timestamp.",
    },
    SttModelPreset {
        id: "openai/whisper-large-v3",
        label: "Whisper Large V3",
        vendor: "OpenAI",
        supports_italian: true,
        european_only: false,
        description_en: "Full-size Whisper V3 flagship for complex academic accents, noisy lecture halls, and Italian technical vocabulary.",
        description_it: "Modello completo Whisper V3 ideale per audio d'aula complesso, accenti e terminologia accademica italiana.",
    },
    SttModelPreset {
        id: "microsoft/mai-transcribe-2.5",
        label: "MAI-Transcribe 2.5",
        vendor: "Microsoft AI",
        supports_italian: true,
        european_only: false,
        description_en: "Microsoft AI's 60+ language transcription model with crisp punctuation, Italian support, and code-switching.",
        description_it: "Modello Microsoft AI per oltre 60 lingue (incluso l'italiano), ottimo per punteggiatura e termini tecnici inglesi in lezioni italiane.",
    },
    SttModelPreset {
        id: "elevenlabs/scribe-v2",
        label: "ElevenLabs Scribe v2",
        vendor: "ElevenLabs",
        supports_italian: true,
        european_only: false,
        description_en: "High-precision 90+ language ASR with word-level timestamps and natural sentence boundaries in Italian.",
        description_it: "Modello ad altissima precisione in oltre 90 lingue con timestamp per parola e ottima resa sull'italiano parlato.",
    },
    SttModelPreset {
        id: "nvidia/parakeet-tdt-0.6b-v3",
        label: "NVIDIA Parakeet (TDT 0.6B v3)",
        vendor: "NVIDIA",
        supports_italian: true,
        european_only: true,
        description_en: "Ultra-fast multilingual FastConformer-TDT v3 supporting 25 European languages including Italian, with native punctuation.",
        description_it: "Modello FastConformer-TDT v3 ultra-veloce multilingue per 25 lingue europee incluso l'italiano, con punteggiatura nativa.",
    },
];

pub const LLM_MODELS: &[(&str, &str)] = &[
    ("google/gemini-4-hydrogen", "Gemini 4 Hydrogen (Fast Gemini 4 Reasoning & Lecture Summaries)"),
    ("google/gemini-4-neon", "Gemini 4 Neon (Advanced Gemini 4 Reasoning & Deep Summaries)"),
    ("google/gemini-2.5-flash", "Gemini 2.5 Flash (Fast & Long-Context Lecture Summaries)"),
    ("openai/gpt-4o-mini", "GPT-4o Mini (Balanced Cleanup & Section Summaries)"),
    ("anthropic/claude-3.5-haiku", "Claude 3.5 Haiku (Crisp Academic Notes)"),
    ("meta-llama/llama-3.3-70b-instruct", "Llama 3.3 70B Instruct (Open-Weights)"),
];

pub const SPOKEN_LANGUAGES: &[SpokenLanguageSpec] = &[
    SpokenLanguageSpec {
        code: "it",
        iso639_3: "ita",
        native_name: "Italiano",
        english_name: "Italian",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "auto",
        iso639_3: "auto",
        native_name: "Auto-detect",
        english_name: "Auto-detect",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "en",
        iso639_3: "eng",
        native_name: "English",
        english_name: "English",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "es",
        iso639_3: "spa",
        native_name: "Español",
        english_name: "Spanish",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "fr",
        iso639_3: "fra",
        native_name: "Français",
        english_name: "French",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "de",
        iso639_3: "deu",
        native_name: "Deutsch",
        english_name: "German",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "pt",
        iso639_3: "por",
        native_name: "Português",
        english_name: "Portuguese",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "nl",
        iso639_3: "nld",
        native_name: "Nederlands",
        english_name: "Dutch",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "pl",
        iso639_3: "pol",
        native_name: "Polski",
        english_name: "Polish",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "ro",
        iso639_3: "ron",
        native_name: "Română",
        english_name: "Romanian",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "el",
        iso639_3: "ell",
        native_name: "Ελληνικά",
        english_name: "Greek",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "cs",
        iso639_3: "ces",
        native_name: "Čeština",
        english_name: "Czech",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "sv",
        iso639_3: "swe",
        native_name: "Svenska",
        english_name: "Swedish",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "uk",
        iso639_3: "ukr",
        native_name: "Українська",
        english_name: "Ukrainian",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "ru",
        iso639_3: "rus",
        native_name: "Русский",
        english_name: "Russian",
        supported_by_parakeet_v3: true,
    },
    SpokenLanguageSpec {
        code: "ja",
        iso639_3: "jpn",
        native_name: "日本語",
        english_name: "Japanese",
        supported_by_parakeet_v3: false,
    },
    SpokenLanguageSpec {
        code: "zh",
        iso639_3: "zho",
        native_name: "中文",
        english_name: "Chinese",
        supported_by_parakeet_v3: false,
    },
];

pub fn get_provider_preset(provider_id: &str) -> &'static SttProviderPreset {
    let clean = provider_id.trim().to_lowercase();
    STT_PROVIDERS
        .iter()
        .find(|p| p.id == clean)
        .unwrap_or(&STT_PROVIDERS[0])
}

pub fn normalize_spoken_language(code: &str) -> String {
    let c = code.trim().to_lowercase();
    if c.is_empty() || c == "auto" || c == "autodetect" || c == "auto-detect" {
        return "auto".to_string();
    }
    if c == "ita" || c == "italian" || c == "italiano" || c.starts_with("it-") || c.starts_with("it_") {
        return "it".to_string();
    }
    if let Some(found) = SPOKEN_LANGUAGES
        .iter()
        .find(|l| l.code == c || l.iso639_3 == c)
    {
        return found.code.to_string();
    }
    // Preserve custom 2- or 3-letter ISO language codes
    c
}

pub fn spoken_language_display_name(code: &str) -> String {
    let norm = normalize_spoken_language(code);
    if let Some(found) = SPOKEN_LANGUAGES.iter().find(|l| l.code == norm) {
        if found.code == "auto" {
            return "Auto-detect".to_string();
        }
        return format!("{} ({})", found.english_name, found.native_name);
    }
    norm
}

/// Adapts canonical OpenRouter model IDs to provider-specific slugs when calling direct APIs.
pub fn resolve_provider_model_id(provider_id: &str, model_id: &str) -> String {
    let p = provider_id.trim().to_lowercase();
    let m = model_id.trim();
    match p.as_str() {
        "groq" => match m {
            "openai/whisper-large-v3" => "whisper-large-v3".to_string(),
            "openai/whisper-large-v3-turbo" => "whisper-large-v3-turbo".to_string(),
            other => other.to_string(),
        },
        "elevenlabs" => match m {
            "elevenlabs/scribe-v2" | "scribe-v2" => "scribe_v2".to_string(),
            other => other.to_string(),
        },
        "openai" => match m {
            "openai/whisper-1" => "whisper-1".to_string(),
            "openai/gpt-4o-transcribe" => "gpt-4o-transcribe".to_string(),
            "openai/gpt-4o-mini-transcribe" => "gpt-4o-mini-transcribe".to_string(),
            other => other.strip_prefix("openai/").unwrap_or(other).to_string(),
        },
        _ => {
            // Ensure legacy/unqualified Parakeet v2 or bare names map to multilingual Parakeet v3
            match m {
                "parakeet" | "nvidia/parakeet" | "nvidia/parakeet-tdt-0.6b-v2" => {
                    "nvidia/parakeet-tdt-0.6b-v3".to_string()
                }
                "mai-transcribe-2.5" => "microsoft/mai-transcribe-2.5".to_string(),
                "scribe-v2" | "scribe_v2" => "elevenlabs/scribe-v2".to_string(),
                "whisper-large-v3" => "openai/whisper-large-v3".to_string(),
                "whisper-large-v3-turbo" => "openai/whisper-large-v3-turbo".to_string(),
                other => other.to_string(),
            }
        }
    }
}

#[derive(Debug, Clone)]
pub struct SttRequestConfig {
    pub provider_id: String,
    pub base_url: String,
    pub api_key: String,
    pub model_id: String,
    pub spoken_language: String,
}

fn audio_format_and_mime(path: &Path) -> (&'static str, &'static str) {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp3")
        .to_lowercase();
    match ext.as_str() {
        "wav" => ("wav", "audio/wav"),
        "flac" => ("flac", "audio/flac"),
        "m4a" | "mp4" => ("m4a", "audio/mp4"),
        "ogg" | "opus" => ("ogg", "audio/ogg"),
        "webm" => ("webm", "audio/webm"),
        _ => ("mp3", "audio/mpeg"),
    }
}

pub fn build_multipart_body(
    fields: &[(&str, &str)],
    file_field_name: &str,
    filename: &str,
    mime_type: &str,
    file_bytes: &[u8],
) -> (String, Vec<u8>) {
    let mut rnd = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut rnd);
    let boundary = format!("----LectureTranscriberBoundary{}", hex::encode(rnd));
    let mut body = Vec::with_capacity(file_bytes.len() + 2048);

    for (name, val) in fields {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n").as_bytes(),
        );
        body.extend_from_slice(val.as_bytes());
        body.extend_from_slice(b"\r\n");
    }

    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"{file_field_name}\"; filename=\"{filename}\"\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(format!("Content-Type: {mime_type}\r\n\r\n").as_bytes());
    body.extend_from_slice(file_bytes);
    body.extend_from_slice(b"\r\n");
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());

    (format!("multipart/form-data; boundary={boundary}"), body)
}

pub async fn transcribe_audio_chunk(
    client: &reqwest::Client,
    cfg: &SttRequestConfig,
    audio_path: &Path,
) -> Result<RawSttChunkOutput, String> {
    let audio_bytes = std::fs::read(audio_path).map_err(|e| {
        format!(
            "Failed to read extracted audio chunk '{}': {}",
            audio_path.display(),
            e
        )
    })?;
    if audio_bytes.is_empty() {
        return Err(format!(
            "Extracted audio chunk '{}' is empty (0 bytes).",
            audio_path.display()
        ));
    }

    let (audio_fmt, mime_type) = audio_format_and_mime(audio_path);
    let filename = audio_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("chunk.mp3");
    let resolved_model = resolve_provider_model_id(&cfg.provider_id, &cfg.model_id);
    let norm_lang = normalize_spoken_language(&cfg.spoken_language);
    let explicit_lang = if norm_lang == "auto" {
        None
    } else {
        Some(norm_lang.as_str())
    };

    let preset = get_provider_preset(&cfg.provider_id);
    let clean_base = cfg.base_url.trim().trim_end_matches('/');

    if preset.wire_protocol == "elevenlabs_multipart"
        || clean_base.contains("api.elevenlabs.io")
    {
        return call_elevenlabs_native(
            client,
            clean_base,
            &cfg.api_key,
            &resolved_model,
            explicit_lang,
            filename,
            mime_type,
            &audio_bytes,
        )
        .await;
    }

    let endpoint = if clean_base.ends_with("/audio/transcriptions") {
        clean_base.to_string()
    } else {
        format!("{clean_base}/audio/transcriptions")
    };

    if preset.wire_protocol == "openrouter_json" || clean_base.contains("openrouter.ai") {
        match call_openrouter_json_with_fallbacks(
            client,
            &endpoint,
            &cfg.api_key,
            &resolved_model,
            explicit_lang,
            audio_fmt,
            &audio_bytes,
        )
        .await
        {
            Ok(out) => return Ok(out),
            Err(json_err) => {
                // If an OpenRouter-compatible or OpenAI-compatible proxy requires multipart/form-data
                // (HTTP 415, "multipart", or HTTP 400/422 "Field required: file"), automatically
                // retry using OpenAI-compatible multipart/form-data before failing.
                if requires_multipart_upload(0, &json_err) {
                    return call_openai_multipart_with_fallbacks(
                        client,
                        &endpoint,
                        &cfg.api_key,
                        &resolved_model,
                        explicit_lang,
                        filename,
                        mime_type,
                        &audio_bytes,
                    )
                    .await;
                }
                return Err(json_err);
            }
        }
    }

    // Standard OpenAI-compatible multipart/form-data (`/v1/audio/transcriptions`)
    call_openai_multipart_with_fallbacks(
        client,
        &endpoint,
        &cfg.api_key,
        &resolved_model,
        explicit_lang,
        filename,
        mime_type,
        &audio_bytes,
    )
    .await
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SttParamAttempt {
    response_format: Option<&'static str>,
    granularities: Option<&'static [&'static str]>,
    include_language: bool,
}

fn build_stt_fallback_attempts(
    has_explicit_lang: bool,
    minimal_response_format: Option<&'static str>,
) -> Vec<SttParamAttempt> {
    const GRAN_SEG_AND_WORD: &[&str] = &["segment", "word"];
    const GRAN_WORD_ONLY: &[&str] = &["word"];

    let base_ladder: [(Option<&'static str>, Option<&'static [&'static str]>); 4] = [
        (Some("verbose_json"), Some(GRAN_SEG_AND_WORD)),
        (Some("verbose_json"), Some(GRAN_WORD_ONLY)),
        (Some("verbose_json"), None),
        (minimal_response_format, None),
    ];

    let mut attempts = Vec::with_capacity(if has_explicit_lang { 8 } else { 4 });
    for (resp_fmt, grans) in base_ladder {
        attempts.push(SttParamAttempt {
            response_format: resp_fmt,
            granularities: grans,
            include_language: has_explicit_lang,
        });
    }
    // Final fallback tier: if an auto-detect-only model backend (e.g. Parakeet v3 on certain
    // providers) rejects the explicit `language` parameter, retry omitting `language` while still
    // preferring the richest supported timestamp format.
    if has_explicit_lang {
        for (resp_fmt, grans) in base_ladder {
            attempts.push(SttParamAttempt {
                response_format: resp_fmt,
                granularities: grans,
                include_language: false,
            });
        }
    }
    attempts
}

fn requires_multipart_upload(status_code: u16, err_msg: &str) -> bool {
    let lower = err_msg.to_lowercase();
    status_code == 415
        || lower.contains("multipart")
        || lower.contains("415")
        || lower.contains("unsupported media type")
        || lower.contains("'file'")
        || lower.contains("\"file\"")
        || (lower.contains("field required") && lower.contains("file"))
}

fn is_retryable_stt_param_status(status_code: u16) -> bool {
    // HTTP 400 / 422: upstream adapter rejected an optional parameter.
    // HTTP 404: OpenRouter provider router found no endpoints supporting the optional parameter set.
    matches!(status_code, 400 | 404 | 422)
}

async fn call_openrouter_json_with_fallbacks(
    client: &reqwest::Client,
    endpoint: &str,
    api_key: &str,
    model_id: &str,
    explicit_lang: Option<&str>,
    audio_fmt: &str,
    audio_bytes: &[u8],
) -> Result<RawSttChunkOutput, String> {
    let b64_audio = BASE64.encode(audio_bytes);
    let attempts = build_stt_fallback_attempts(explicit_lang.is_some(), None);

    let mut last_err = String::new();
    for (idx, attempt) in attempts.iter().enumerate() {
        let mut payload = json!({
            "model": model_id,
            "input_audio": {
                "data": b64_audio,
                "format": audio_fmt,
            }
        });
        if attempt.include_language {
            if let Some(lang) = explicit_lang {
                payload["language"] = json!(lang);
            }
        }
        if let Some(fmt) = attempt.response_format {
            payload["response_format"] = json!(fmt);
        }
        if let Some(grans) = attempt.granularities {
            payload["timestamp_granularities"] = json!(grans);
        }

        let resp = client
            .post(endpoint)
            .header("Authorization", format!("Bearer {}", api_key.trim()))
            .header("Content-Type", "application/json")
            .header(
                "HTTP-Referer",
                "https://github.com/dylanfesta/LectureTranscriber",
            )
            .header("X-Title", "LectureTranscriber")
            .json(&payload)
            .send()
            .await
            .map_err(|e| format!("Network error calling STT endpoint '{endpoint}': {e}"))?;

        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        if status.is_success() {
            return parse_stt_response_body(&body_text);
        }

        last_err = format_api_error("STT API", status.as_u16(), &body_text);
        if requires_multipart_upload(status.as_u16(), &last_err)
            || requires_multipart_upload(status.as_u16(), &body_text)
        {
            if !requires_multipart_upload(0, &last_err) {
                last_err = format!("{last_err} (multipart file upload required)");
            }
            return Err(last_err);
        }
        if !is_retryable_stt_param_status(status.as_u16()) || idx + 1 == attempts.len() {
            return Err(last_err);
        }
    }
    Err(last_err)
}

#[allow(clippy::too_many_arguments)]
async fn call_openai_multipart_with_fallbacks(
    client: &reqwest::Client,
    endpoint: &str,
    api_key: &str,
    model_id: &str,
    explicit_lang: Option<&str>,
    filename: &str,
    mime_type: &str,
    audio_bytes: &[u8],
) -> Result<RawSttChunkOutput, String> {
    let attempts = build_stt_fallback_attempts(explicit_lang.is_some(), Some("json"));

    let mut last_err = String::new();
    for (idx, attempt) in attempts.iter().enumerate() {
        let mut fields: Vec<(&str, &str)> = vec![("model", model_id)];
        if attempt.include_language {
            if let Some(lang) = explicit_lang {
                fields.push(("language", lang));
            }
        }
        if let Some(fmt) = attempt.response_format {
            fields.push(("response_format", fmt));
        }
        if let Some(grans) = attempt.granularities {
            for g in grans {
                fields.push(("timestamp_granularities[]", g));
            }
        }

        let (content_type, body) =
            build_multipart_body(&fields, "file", filename, mime_type, audio_bytes);

        let resp = client
            .post(endpoint)
            .header("Authorization", format!("Bearer {}", api_key.trim()))
            .header("Content-Type", content_type)
            .header(
                "HTTP-Referer",
                "https://github.com/dylanfesta/LectureTranscriber",
            )
            .header("X-Title", "LectureTranscriber")
            .body(body)
            .send()
            .await
            .map_err(|e| format!("Network error calling STT endpoint '{endpoint}': {e}"))?;

        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        if status.is_success() {
            return parse_stt_response_body(&body_text);
        }

        last_err = format_api_error("STT API", status.as_u16(), &body_text);
        if !is_retryable_stt_param_status(status.as_u16()) || idx + 1 == attempts.len() {
            return Err(last_err);
        }
    }
    Err(last_err)
}

#[allow(clippy::too_many_arguments)]
async fn call_elevenlabs_native(
    client: &reqwest::Client,
    clean_base: &str,
    api_key: &str,
    model_id: &str,
    explicit_lang: Option<&str>,
    filename: &str,
    mime_type: &str,
    audio_bytes: &[u8],
) -> Result<RawSttChunkOutput, String> {
    let endpoint = if clean_base.ends_with("/speech-to-text") {
        clean_base.to_string()
    } else {
        format!("{clean_base}/speech-to-text")
    };

    let lang_attempts: &[Option<&str>] = if explicit_lang.is_some() {
        &[explicit_lang, None]
    } else {
        &[None]
    };

    let mut last_err = String::new();
    for (idx, lang_opt) in lang_attempts.iter().enumerate() {
        let mut fields: Vec<(&str, &str)> = vec![
            ("model_id", model_id),
            ("timestamps_granularity", "word"),
        ];
        if let Some(lang) = *lang_opt {
            fields.push(("language_code", lang));
        }

        let (content_type, body) =
            build_multipart_body(&fields, "file", filename, mime_type, audio_bytes);

        let resp = client
            .post(&endpoint)
            .header("xi-api-key", api_key.trim())
            .header("Content-Type", content_type)
            .body(body)
            .send()
            .await
            .map_err(|e| format!("Network error calling ElevenLabs STT '{endpoint}': {e}"))?;

        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        if status.is_success() {
            return parse_stt_response_body(&body_text);
        }

        last_err = format_api_error("ElevenLabs STT API", status.as_u16(), &body_text);
        if !is_retryable_stt_param_status(status.as_u16()) || idx + 1 == lang_attempts.len() {
            return Err(last_err);
        }
    }
    Err(last_err)
}

pub fn format_api_error(label: &str, status_code: u16, raw_body: &str) -> String {
    if let Ok(val) = serde_json::from_str::<Value>(raw_body) {
        if let Some(msg) = val
            .get("error")
            .and_then(|e| {
                e.get("message")
                    .and_then(|m| m.as_str())
                    .or_else(|| e.as_str())
            })
            .or_else(|| val.get("detail").and_then(|d| d.as_str()))
            .or_else(|| {
                val.get("detail")
                    .and_then(|d| d.get("message"))
                    .and_then(|m| m.as_str())
            })
            .or_else(|| val.get("message").and_then(|m| m.as_str()))
        {
            return format!("{label} returned HTTP {status_code}: {msg}");
        }
    }
    let snippet: String = raw_body.chars().take(320).collect();
    if snippet.trim().is_empty() {
        format!("{label} returned HTTP {status_code}")
    } else {
        format!("{label} returned HTTP {status_code}: {}", snippet.trim())
    }
}

pub fn parse_stt_response_body(raw_body: &str) -> Result<RawSttChunkOutput, String> {
    let trimmed = raw_body.trim();
    if trimmed.is_empty() {
        return Ok(RawSttChunkOutput::default());
    }

    let val: Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(_) => {
            // Plain text response format
            return Ok(RawSttChunkOutput {
                text: trimmed.to_string(),
                words: Vec::new(),
                segments: Vec::new(),
            });
        }
    };

    let mut full_text = val
        .get("text")
        .and_then(|v| v.as_str())
        .or_else(|| val.get("transcript").and_then(|v| v.as_str()))
        .or_else(|| {
            val.get("result")
                .and_then(|r| r.get("text"))
                .and_then(|v| v.as_str())
        })
        .or_else(|| {
            val.get("data")
                .and_then(|d| d.get("text"))
                .and_then(|v| v.as_str())
        })
        .or_else(|| {
            val.get("choices")
                .and_then(|c| c.get(0))
                .and_then(|c| c.get("message"))
                .and_then(|m| m.get("content"))
                .and_then(|t| t.as_str())
        })
        .unwrap_or("")
        .to_string();

    let push_word_item = |words_out: &mut Vec<RawSttWord>, item: &Value| {
        // Skip ElevenLabs audio_event / spacing non-word entries
        if let Some(item_type) = item.get("type").and_then(|t| t.as_str()) {
            if item_type == "spacing" || item_type == "audio_event" {
                return;
            }
        }
        let w_text = item
            .get("word")
            .or_else(|| item.get("text"))
            .or_else(|| item.get("token"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if w_text.is_empty() {
            return;
        }
        let start = extract_f64(item, &["start", "start_sec", "start_offset", "startTime"]);
        let end = extract_f64(item, &["end", "end_sec", "end_offset", "endTime"]);
        if let (Some(s), Some(e)) = (start, end) {
            words_out.push(RawSttWord {
                text: w_text.to_string(),
                start: s.max(0.0),
                end: e.max(s.max(0.0)),
            });
        }
    };

    let mut words: Vec<RawSttWord> = Vec::new();
    let word_arrays = [
        val.get("words"),
        val.get("timestamps").and_then(|t| t.get("word")),
        val.get("timestamps").and_then(|t| t.get("words")),
    ];
    for arr_opt in word_arrays.into_iter().flatten() {
        if let Some(arr) = arr_opt.as_array() {
            for item in arr {
                push_word_item(&mut words, item);
            }
            if !words.is_empty() {
                break;
            }
        }
    }

    let mut segments: Vec<RawSttSegment> = Vec::new();
    let mut unaligned_segment_texts: Vec<String> = Vec::new();
    let seg_arrays = [
        val.get("segments"),
        val.get("utterances"),
        val.get("chunks"),
        val.get("timestamps").and_then(|t| t.get("segment")),
        val.get("timestamps").and_then(|t| t.get("segments")),
    ];
    for arr_opt in seg_arrays.into_iter().flatten() {
        if let Some(arr) = arr_opt.as_array() {
            let collect_nested_words = words.is_empty();
            for item in arr {
                if collect_nested_words {
                    if let Some(nested_words) = item.get("words").and_then(|w| w.as_array()) {
                        for nw in nested_words {
                            push_word_item(&mut words, nw);
                        }
                    }
                }
                let s_text = item
                    .get("text")
                    .or_else(|| item.get("segment"))
                    .or_else(|| item.get("transcript"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if s_text.is_empty() {
                    continue;
                }
                // HuggingFace / Parakeet `chunks` format sometimes uses `"timestamp": [0.0, 4.2]`
                let tuple_ts = item
                    .get("timestamp")
                    .and_then(|t| t.as_array())
                    .and_then(|a| {
                        let s = a.first().and_then(val_as_f64)?;
                        let e = a.get(1).and_then(val_as_f64).unwrap_or(s + 1.5);
                        Some((s, e))
                    });
                let start = tuple_ts
                    .map(|t| t.0)
                    .or_else(|| extract_f64(item, &["start", "start_sec", "start_offset", "startTime"]));
                let end = tuple_ts
                    .map(|t| t.1)
                    .or_else(|| extract_f64(item, &["end", "end_sec", "end_offset", "endTime"]));
                if let (Some(s), Some(e)) = (start, end) {
                    segments.push(RawSttSegment {
                        text: s_text.to_string(),
                        start: s.max(0.0),
                        end: e.max(s.max(0.0)),
                    });
                } else {
                    unaligned_segment_texts.push(s_text.to_string());
                }
            }
            if !segments.is_empty() || !unaligned_segment_texts.is_empty() {
                break;
            }
        }
    }

    if full_text.trim().is_empty() {
        if !segments.is_empty() {
            full_text = segments
                .iter()
                .map(|s| s.text.as_str())
                .collect::<Vec<_>>()
                .join(" ");
        } else if !unaligned_segment_texts.is_empty() {
            full_text = unaligned_segment_texts.join(" ");
        } else if !words.is_empty() {
            full_text = words
                .iter()
                .map(|w| w.text.as_str())
                .collect::<Vec<_>>()
                .join(" ");
        }
    }

    Ok(RawSttChunkOutput {
        text: full_text,
        words,
        segments,
    })
}

fn val_as_f64(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_i64().map(|i| i as f64))
        .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
        .filter(|f| f.is_finite())
}

fn extract_f64(obj: &Value, keys: &[&str]) -> Option<f64> {
    for &k in keys {
        if let Some(v) = obj.get(k).and_then(val_as_f64) {
            return Some(v);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_all_five_requested_models_present_and_support_italian() {
        let required_ids = [
            "microsoft/mai-transcribe-2.5",
            "elevenlabs/scribe-v2",
            "openai/whisper-large-v3",
            "openai/whisper-large-v3-turbo",
            "nvidia/parakeet-tdt-0.6b-v3",
        ];
        for req_id in required_ids {
            let preset = STT_MODELS
                .iter()
                .find(|m| m.id == req_id)
                .unwrap_or_else(|| panic!("Missing required STT model preset: {req_id}"));
            assert!(
                preset.supports_italian,
                "Model {} MUST support Italian language selection",
                preset.id
            );
        }
        let italian = SPOKEN_LANGUAGES
            .iter()
            .find(|l| l.code == "it")
            .expect("Italian language spec missing");
        assert!(italian.supported_by_parakeet_v3);
        assert_eq!(normalize_spoken_language("Italiano"), "it");
        assert_eq!(normalize_spoken_language("it-IT"), "it");
        assert_eq!(normalize_spoken_language("ita"), "it");

        for req_llm in ["google/gemini-4-hydrogen", "google/gemini-4-neon"] {
            assert!(
                LLM_MODELS.iter().any(|(id, _)| *id == req_llm),
                "Missing required advanced summary LLM preset: {req_llm}"
            );
        }
    }

    #[test]
    fn test_provider_slug_resolution() {
        assert_eq!(
            resolve_provider_model_id("groq", "openai/whisper-large-v3-turbo"),
            "whisper-large-v3-turbo"
        );
        assert_eq!(
            resolve_provider_model_id("elevenlabs", "elevenlabs/scribe-v2"),
            "scribe_v2"
        );
        // Parakeet v2 (English-only) automatically upgrades to Parakeet v3 (Multilingual incl. Italian)
        assert_eq!(
            resolve_provider_model_id("openrouter", "nvidia/parakeet-tdt-0.6b-v2"),
            "nvidia/parakeet-tdt-0.6b-v3"
        );
    }

    #[test]
    fn test_parse_whisper_elevenlabs_and_parakeet_json_shapes() {
        // 1. ElevenLabs Scribe v2 shape
        let el_json = r#"{
            "language_code": "ita",
            "text": "Benvenuti al corso di analisi matematica.",
            "words": [
                {"text": "Benvenuti", "start": 0.1, "end": 0.6, "type": "word"},
                {"text": " ", "start": 0.6, "end": 0.65, "type": "spacing"},
                {"text": "al", "start": 0.65, "end": 0.8, "type": "word"},
                {"text": "corso.", "start": 0.85, "end": 1.4, "type": "word"}
            ]
        }"#;
        let parsed_el = parse_stt_response_body(el_json).unwrap();
        assert_eq!(parsed_el.words.len(), 3);
        assert_eq!(parsed_el.words[0].text, "Benvenuti");

        // 2. Parakeet / HF chunks shape
        let pk_json = r#"{
            "text": "Consideriamo un sistema termodinamico chiuso.",
            "chunks": [
                {"timestamp": [0.0, 3.4], "text": "Consideriamo un sistema termodinamico chiuso."}
            ]
        }"#;
        let parsed_pk = parse_stt_response_body(pk_json).unwrap();
        assert_eq!(parsed_pk.segments.len(), 1);
        assert_eq!(parsed_pk.segments[0].end, 3.4);

        // 3. Nested `segments[*].words` without top-level `text` or top-level `words`
        let nested_json = r#"{
            "segments": [
                {
                    "start": 0.0,
                    "end": 2.2,
                    "text": "Teorema di Gauss.",
                    "words": [
                        {"word": "Teorema", "start": 0.0, "end": 0.7},
                        {"word": "di", "start": 0.75, "end": 0.95},
                        {"word": "Gauss.", "start": 1.0, "end": 2.2}
                    ]
                }
            ]
        }"#;
        let parsed_nested = parse_stt_response_body(nested_json).unwrap();
        assert_eq!(parsed_nested.text, "Teorema di Gauss.");
        assert_eq!(parsed_nested.words.len(), 3);
        assert_eq!(parsed_nested.words[2].text, "Gauss.");
    }

    #[tokio::test]
    async fn test_openrouter_fallbacks_word_only_granularity_404_routing_and_language_omission() {
        use axum::{body::Bytes, http::StatusCode, response::IntoResponse, routing::post, Router};
        use std::sync::{Arc, Mutex};

        let payloads: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
        let payloads_cl = payloads.clone();

        let router = Router::new().route(
            "/v1/audio/transcriptions",
            post(move |body: Bytes| {
                let rec = payloads_cl.clone();
                async move {
                    let val: Value = serde_json::from_slice(&body).unwrap_or_default();
                    rec.lock().unwrap().push(val.clone());

                    let model = val.get("model").and_then(|v| v.as_str()).unwrap_or("");
                    let grans: Vec<&str> = val
                        .get("timestamp_granularities")
                        .and_then(|v| v.as_array())
                        .map(|arr| arr.iter().filter_map(|x| x.as_str()).collect())
                        .unwrap_or_default();

                    if model == "auth-error-model" {
                        return (
                            StatusCode::UNAUTHORIZED,
                            r#"{"error":{"message":"Invalid API key"}}"#,
                        )
                            .into_response();
                    }

                    // Case A: `microsoft/mai-transcribe-2.5` rejects `"segment"` (with OpenRouter 404
                    // "No endpoints found..."), but accepts `["word"]` + `language: "it"`!
                    if model == "microsoft/mai-transcribe-2.5" {
                        if grans.contains(&"segment") {
                            return (
                                StatusCode::NOT_FOUND,
                                r#"{"error":{"message":"No endpoints found that can handle timestamp_granularities=segment","code":404}}"#,
                            )
                                .into_response();
                        }
                        assert_eq!(grans, vec!["word"]);
                        assert_eq!(val.get("language").and_then(|l| l.as_str()), Some("it"));
                        return (
                            StatusCode::OK,
                            r#"{"text":"Lezione di fisica.","words":[{"word":"Lezione","start":0.1,"end":0.6},{"word":"di","start":0.65,"end":0.8},{"word":"fisica.","start":0.85,"end":1.4}]}"#,
                        )
                            .into_response();
                    }

                    // Case B: Auto-detect-only Parakeet backend rejects `language` parameter with HTTP 404/400,
                    // and also rejects `"segment"` granularity, accepting `["word"]` without `language`.
                    if model == "nvidia/parakeet-tdt-0.6b-v3" {
                        if val.get("language").is_some() {
                            return (
                                StatusCode::NOT_FOUND,
                                r#"{"error":{"message":"No endpoints found supporting parameter: language"}}"#,
                            )
                                .into_response();
                        }
                        if grans.contains(&"segment") {
                            return (
                                StatusCode::BAD_REQUEST,
                                r#"{"error":{"message":"Unsupported granularity: segment"}}"#,
                            )
                                .into_response();
                        }
                        return (
                            StatusCode::OK,
                            r#"{"text":"Sistema termodinamico isolato.","words":[{"word":"Sistema","start":0.0,"end":0.5},{"word":"termodinamico","start":0.55,"end":1.3},{"word":"isolato.","start":1.35,"end":1.9}]}"#,
                        )
                            .into_response();
                    }

                    (StatusCode::INTERNAL_SERVER_ERROR, "unexpected model").into_response()
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let tmp_audio = std::env::temp_dir().join(format!(
            "lt_stt_fallback_test_{}.mp3",
            std::process::id()
        ));
        std::fs::write(&tmp_audio, b"ID3-synthetic-mp3-bytes-for-wire-test").unwrap();
        let client = crate::http_client::build_api_http_client(30).unwrap();
        let base_url = format!("http://127.0.0.1:{port}/v1");

        // Test Case A: MAI-Transcribe 2.5 falls back from ["segment", "word"] (404) -> ["word"] (200) keeping `language: "it"` and word timestamps!
        let mai_out = transcribe_audio_chunk(
            &client,
            &SttRequestConfig {
                provider_id: "openrouter".into(),
                base_url: base_url.clone(),
                api_key: "sk-or-test".into(),
                model_id: "microsoft/mai-transcribe-2.5".into(),
                spoken_language: "it".into(),
            },
            &tmp_audio,
        )
        .await
        .expect("MAI-Transcribe 2.5 should succeed on ['word'] fallback");
        assert_eq!(mai_out.words.len(), 3);
        assert_eq!(mai_out.words[0].text, "Lezione");
        assert_eq!(payloads.lock().unwrap().len(), 2);

        // Test Case B: Parakeet auto-detect-only provider rejects `language` (404) and `segment` (400), succeeds without `language` keeping `["word"]` timestamps!
        payloads.lock().unwrap().clear();
        let pk_out = transcribe_audio_chunk(
            &client,
            &SttRequestConfig {
                provider_id: "openrouter".into(),
                base_url: base_url.clone(),
                api_key: "sk-or-test".into(),
                model_id: "nvidia/parakeet-tdt-0.6b-v3".into(),
                spoken_language: "it".into(),
            },
            &tmp_audio,
        )
        .await
        .expect("Parakeet should succeed on language-omitted fallback");
        assert_eq!(pk_out.words.len(), 3);
        assert_eq!(pk_out.words[1].text, "termodinamico");
        {
            let recorded = payloads.lock().unwrap();
            // First 4 attempts tried keeping `language: "it"`, then attempt 5 tried `["segment","word"]` without language, attempt 6 succeeded with `["word"]` without language
            assert_eq!(recorded.len(), 6);
            assert!(recorded[..4].iter().all(|p| p.get("language").and_then(|l| l.as_str()) == Some("it")));
            assert!(recorded[4..].iter().all(|p| p.get("language").is_none()));
        }

        // Test Case C: Non-retryable HTTP 401 fails immediately after 1 request
        payloads.lock().unwrap().clear();
        let auth_err = transcribe_audio_chunk(
            &client,
            &SttRequestConfig {
                provider_id: "openrouter".into(),
                base_url: base_url.clone(),
                api_key: "bad-key".into(),
                model_id: "auth-error-model".into(),
                spoken_language: "it".into(),
            },
            &tmp_audio,
        )
        .await
        .unwrap_err();
        assert!(auth_err.contains("401"));
        assert_eq!(payloads.lock().unwrap().len(), 1);

        let _ = std::fs::remove_file(&tmp_audio);
    }

    #[tokio::test]
    async fn test_elevenlabs_language_fallback_and_long_422_multipart_detection() {
        use axum::{
            body::Bytes,
            http::{header, HeaderMap, StatusCode},
            response::IntoResponse,
            routing::post,
            Router,
        };
        use std::sync::{Arc, Mutex};

        let el_calls = Arc::new(Mutex::new(Vec::<String>::new()));
        let el_calls_cl = el_calls.clone();
        let stt_cts = Arc::new(Mutex::new(Vec::<String>::new()));
        let stt_cts_cl = stt_cts.clone();

        let router = Router::new()
            .route(
                "/v1/speech-to-text",
                post(move |body: Bytes| {
                    let rec = el_calls_cl.clone();
                    async move {
                        let s = String::from_utf8_lossy(&body).into_owned();
                        let has_lang = s.contains("name=\"language_code\"");
                        rec.lock()
                            .unwrap()
                            .push(if has_lang { "with_lang".into() } else { "no_lang".into() });
                        if has_lang {
                            return (
                                StatusCode::UNPROCESSABLE_ENTITY,
                                r#"{"detail":{"message":"Unsupported language_code"}}"#,
                            )
                                .into_response();
                        }
                        (
                            StatusCode::OK,
                            r#"{"text":"Lezione rilevata automaticamente."}"#,
                        )
                            .into_response()
                    }
                }),
            )
            .route(
                "/v1/audio/transcriptions",
                post(move |headers: HeaderMap, _body: Bytes| {
                    let rec = stt_cts_cl.clone();
                    async move {
                        let ct = headers
                            .get(header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();
                        rec.lock().unwrap().push(ct.clone());
                        if ct.contains("application/json") {
                            // >360 chars of padding before `"file"` so truncated 320-char snippet misses `"file"`
                            let pad = "x".repeat(360);
                            let body_json = format!(
                                "{{\"padding\":\"{pad}\",\"detail\":[{{\"type\":\"missing\",\"loc\":[\"body\",\"file\"],\"msg\":\"Field required\"}}]}}"
                            );
                            return (StatusCode::UNPROCESSABLE_ENTITY, body_json).into_response();
                        }
                        (
                            StatusCode::OK,
                            r#"{"text":"Trascrizione via multipart fallback."}"#,
                        )
                            .into_response()
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        let tmp_audio = std::env::temp_dir().join(format!(
            "lt_stt_el_long422_{}.mp3",
            std::process::id()
        ));
        std::fs::write(&tmp_audio, b"ID3-synthetic-mp3-bytes").unwrap();
        let client = crate::http_client::build_api_http_client(30).unwrap();
        let base_url = format!("http://127.0.0.1:{port}/v1");

        let el_out = transcribe_audio_chunk(
            &client,
            &SttRequestConfig {
                provider_id: "elevenlabs".into(),
                base_url: base_url.clone(),
                api_key: "el-key".into(),
                model_id: "elevenlabs/scribe-v2".into(),
                spoken_language: "xx".into(),
            },
            &tmp_audio,
        )
        .await
        .expect("ElevenLabs native should fall back to omitting language_code on 422");
        assert_eq!(el_out.text, "Lezione rilevata automaticamente.");
        assert_eq!(*el_calls.lock().unwrap(), vec!["with_lang", "no_lang"]);

        let mp_out = transcribe_audio_chunk(
            &client,
            &SttRequestConfig {
                provider_id: "openrouter".into(),
                base_url,
                api_key: "or-key".into(),
                model_id: "openai/whisper-large-v3-turbo".into(),
                spoken_language: "it".into(),
            },
            &tmp_audio,
        )
        .await
        .expect("Long >320-char 422 body mentioning missing file should still trigger multipart fallback");
        assert_eq!(mp_out.text, "Trascrizione via multipart fallback.");
        let cts = stt_cts.lock().unwrap().clone();
        assert_eq!(cts.len(), 2);
        assert!(cts[0].contains("application/json"));
        assert!(cts[1].contains("multipart/form-data"));

        let _ = std::fs::remove_file(&tmp_audio);
    }
}
