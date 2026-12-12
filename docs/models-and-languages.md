# Speech & Summary Models (Italian Ready)

LectureTranscriber passes your chosen spoken language code explicitly on every Speech-to-Text request and preserves that exact language during optional LLM transcript cleanup and section summarization.

---

## 1. Built-In Speech-to-Text Models

All five built-in Speech-to-Text models explicitly support **Italian (`it`)** alongside English and major world languages:

| Model | OpenRouter ID | Vendor | Italian (`it`) | Best For |
| :--- | :--- | :--- | :---: | :--- |
| **Whisper Large V3 Turbo** | `openai/whisper-large-v3-turbo` | OpenAI | ✅ | Fast, low-cost everyday university lectures across 99+ languages. |
| **Whisper Large V3** | `openai/whisper-large-v3` | OpenAI | ✅ | Reverberant lecture halls, strong regional accents, and dense academic terminology. |
| **MAI-Transcribe 2.5** | `microsoft/mai-transcribe-2.5` | Microsoft AI | ✅ | Crisp punctuation and Italian lectures with English technical code-switching. |
| **ElevenLabs Scribe v2** | `elevenlabs/scribe-v2` (`scribe_v2` direct) | ElevenLabs | ✅ | Fine-grained word-level timestamps and natural sentence boundaries across 90+ languages. |
| **NVIDIA Parakeet (TDT 0.6B v3)** | `nvidia/parakeet-tdt-0.6b-v3` | NVIDIA | ✅ | High-speed FastConformer-TDT v3 covering 25 European languages (including Italian). |

!!! note "NVIDIA Parakeet v3 vs v2"
    LectureTranscriber specifically targets **`nvidia/parakeet-tdt-0.6b-v3`** (the multilingual 25-language European model that includes Italian), automatically upgrading any legacy `v2` slug. For non-European languages such as Japanese or Chinese, prefer Whisper, MAI-Transcribe 2.5, or ElevenLabs Scribe v2.

---

## 2. Cleanup & Section Summarization LLMs

When **Clean transcript text** or **Summarize into self-contained lecture sections** is enabled (either during initial setup or on demand inside the Workspace), you can pick from six built-in OpenRouter LLM presets—including advanced **Gemini 4 Hydrogen & Neon** reasoning models—or enter any custom model slug:

| LLM Preset | OpenRouter Model ID | Best For |
| :--- | :--- | :--- |
| **Gemini 4 Hydrogen** | `google/gemini-4-hydrogen` | Fast Gemini 4 reasoning for crisp, well-structured slide-section summaries and technical term cleanup. |
| **Gemini 4 Neon** | `google/gemini-4-neon` | Advanced Gemini 4 deep reasoning for math/physics/engineering lectures and dense conceptual syntheses. |
| **Gemini 2.5 Flash** | `google/gemini-2.5-flash` | High-speed, low-cost long-context summaries on multi-hour recordings. |
| **GPT-4o Mini** | `openai/gpt-4o-mini` | Balanced punctuation cleanup and concise bullet-point section notes. |
| **Claude 3.5 Haiku** | `anthropic/claude-3.5-haiku` | Clean academic prose and readable study outlines. |
| **Llama 3.3 70B Instruct** | `meta-llama/llama-3.3-70b-instruct` | Strong open-weights alternative for multilingual cleanup and summarization. |

!!! tip "Spending-Cap Friendly Token Budgeting"
    Reasoning models like **Gemini 4 Hydrogen** and **Gemini 4 Neon** advertise up to 1M max output tokens on OpenRouter. LectureTranscriber automatically caps `max_tokens` (`16384`, with automatic step-up or low-effort reasoning recovery when needed) so keys with a small \$2–\$5 spending cap are never rejected with `HTTP 402` credit-reservation errors.
