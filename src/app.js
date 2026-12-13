"use strict";

/* ============================================================================
   Pure Core Utilities (exported on globalThis.LectureTranscriberCore for tests)
   ============================================================================ */

function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Prevents WebKit2GTK Pango markup warnings on native <option> / title="" strings containing '&'
function escapeGtkText(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s*&\s*/g, " + ");
}

function formatTimeHms(sec) {
  const sTotal = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sTotal / 3600);
  const m = Math.floor((sTotal % 3600) / 60);
  const s = sTotal % 60;
  const pad = (n) => String(n).padStart(2, "0");
  if (h > 0) {
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  }
  return `${pad(m)}:${pad(s)}`;
}

const HTML_ENTITY_DECODE_MAP = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

function unescapeHtmlEntities(escapedStr) {
  return String(escapedStr ?? "").replace(
    /&(?:amp|lt|gt|quot|#39);/g,
    (entity) => HTML_ENTITY_DECODE_MAP[entity] || entity
  );
}

/**
 * Case-insensitively wraps search term occurrences in `<mark>...</mark>` across
 * already-HTML-escaped markup (including phrases spanning inline `<strong>`, `<em>`,
 * or `<code>` tags) without ever touching HTML tags, double-wrapping `<mark>`, or splitting HTML entities.
 */
function highlightEscapedHtmlText(escapedHtml, searchHighlight = "") {
  if (!escapedHtml) return "";
  const trimmedQuery = String(searchHighlight ?? "").normalize("NFC").trim();
  if (!trimmedQuery) return escapedHtml;

  const escapedRegex = trimmedQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let re;
  try {
    re = new RegExp(escapedRegex, "giu");
  } catch (_e) {
    return escapedHtml;
  }

  const INLINE_CONTINUATION_TAG_RE = /^<\/?(?:strong|em|code|mark)\b/i;
  const parts = String(escapedHtml).split(/(<[^>]+>)/g);
  const outputParts = [];
  let runTokens = [];
  let virtualText = "";
  let markDepth = 0;

  const flushRun = () => {
    if (runTokens.length === 0) return;
    if (!virtualText) {
      for (const tok of runTokens) outputParts.push(tok.raw);
      runTokens = [];
      return;
    }

    re.lastIndex = 0;
    const matches = [];
    let m;
    while ((m = re.exec(virtualText)) !== null) {
      if (m[0].length === 0) {
        const cp = virtualText.codePointAt(re.lastIndex);
        re.lastIndex += cp !== undefined && cp > 0xffff ? 2 : 1;
        continue;
      }
      matches.push([m.index, m.index + m[0].length]);
    }

    if (matches.length === 0) {
      for (const tok of runTokens) outputParts.push(tok.raw);
      runTokens = [];
      virtualText = "";
      return;
    }

    for (const tok of runTokens) {
      if (tok.isTag || tok.inMark || tok.start === tok.end) {
        outputParts.push(tok.raw);
        continue;
      }
      let cursor = 0;
      let piece = "";
      let touched = false;
      for (const [mStart, mEnd] of matches) {
        if (mEnd <= tok.start) continue;
        if (mStart >= tok.end) break;
        const localStart = Math.max(0, mStart - tok.start);
        const localEnd = Math.min(tok.decoded.length, mEnd - tok.start);
        if (localEnd <= localStart) continue;
        touched = true;
        if (localStart > cursor) {
          piece += escapeHtml(tok.decoded.slice(cursor, localStart));
        }
        piece += `<mark>${escapeHtml(tok.decoded.slice(localStart, localEnd))}</mark>`;
        cursor = localEnd;
      }
      if (!touched) {
        outputParts.push(tok.raw);
      } else {
        if (cursor < tok.decoded.length) {
          piece += escapeHtml(tok.decoded.slice(cursor));
        }
        outputParts.push(piece);
      }
    }

    runTokens = [];
    virtualText = "";
  };

  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("<")) {
      if (INLINE_CONTINUATION_TAG_RE.test(part)) {
        if (/^<mark\b/i.test(part)) markDepth++;
        else if (/^<\/mark>/i.test(part)) markDepth = Math.max(0, markDepth - 1);
        runTokens.push({ isTag: true, raw: part });
      } else {
        flushRun();
        outputParts.push(part);
      }
      continue;
    }

    const decoded = unescapeHtmlEntities(part).normalize("NFC");
    const start = virtualText.length;
    virtualText += decoded;
    const end = virtualText.length;
    runTokens.push({
      isTag: false,
      raw: part,
      inMark: markDepth > 0,
      decoded,
      start,
      end,
    });
  }

  flushRun();
  return outputParts.join("");
}

function renderSafeHighlightedText(rawText, searchHighlight = "") {
  if (rawText === null || rawText === undefined) return "";
  return highlightEscapedHtmlText(
    escapeHtml(String(rawText).normalize("NFC")),
    searchHighlight
  );
}

function stripMarkdownForSearch(rawText) {
  if (!rawText) return "";
  return String(rawText)
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*```[^\n]*$/gm, "")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/==([^=\n]+)==/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, "$1$2");
}

function buildCaseInsensitiveSearchRegex(query) {
  const trimmed = String(query ?? "").normalize("NFC").trim();
  if (!trimmed) return null;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return new RegExp(escaped, "iu");
  } catch (_e) {
    return null;
  }
}

/**
 * Case-insensitive search matcher (Unicode NFC + Unicode case-folding across raw text and plain-text Markdown).
 */
function matchesCaseInsensitiveSearch(haystack, query) {
  const qNorm = String(query ?? "").normalize("NFC").trim();
  if (!qNorm) return true;
  const raw = String(haystack ?? "").normalize("NFC");
  const stripped = stripMarkdownForSearch(raw);
  const re = buildCaseInsensitiveSearchRegex(qNorm);
  if (re && (re.test(raw) || re.test(stripped))) {
    return true;
  }
  const qLower = qNorm.toLowerCase();
  return raw.toLowerCase().includes(qLower) || stripped.toLowerCase().includes(qLower);
}

/**
 * Case-insensitive search matcher for a lecture summary section (matches section title or Markdown body).
 */
function matchesSectionSearch(section, query) {
  const q = String(query ?? "").normalize("NFC").trim();
  if (!q) return true;
  if (!section) return false;
  return (
    matchesCaseInsensitiveSearch(section.title, q) ||
    matchesCaseInsensitiveSearch(section.markdown_text, q)
  );
}

/**
 * Safe inline Markdown renderer (escapes ALL raw HTML first to prevent XSS,
 * then applies `code`, **bold**, *italic*, ==highlight==, optional search highlight,
 * and preserves explicit multi-line `<textarea>` line breaks as `<br>`).
 */
function renderSafeMarkdownInline(rawText, searchHighlight = "") {
  if (!rawText) return "";
  const codeSpans = [];
  let escaped = escapeHtml(String(rawText).normalize("NFC").replace(/\r\n?/g, "\n"));

  // Protect inline `code` spans before bold/italic regexes
  escaped = escaped.replace(/`([^`\n]+)`/g, (_m, codeBody) => {
    const token = `\u0000CODE${codeSpans.length}\u0000`;
    codeSpans.push(`<code>${codeBody}</code>`);
    return token;
  });

  // ==highlight==
  escaped = escaped.replace(/==([^=\n]+)==/g, "<mark>$1</mark>");
  // **bold** or __bold__
  escaped = escaped.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  escaped = escaped.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  // *italic* (avoiding mid-word underscores)
  escaped = escaped.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>");

  // Preserve explicit line breaks typed in the multi-line sentence editor
  escaped = escaped.replace(/\n/g, "<br>");

  // Restore `<code>` spans before search highlighting so queries like "code" never
  // corrupt internal placeholder tokens and terms inside `code` highlight cleanly.
  for (let i = 0; i < codeSpans.length; i++) {
    escaped = escaped.replace(`\u0000CODE${i}\u0000`, () => codeSpans[i]);
  }

  return highlightEscapedHtmlText(escaped, searchHighlight);
}

/**
 * Safe block-level Markdown renderer for lecture section summaries.
 * Escapes all HTML tags first, supporting headings, bullet/numbered lists,
 * blockquotes, fenced code blocks, and inline Markdown, plus case-insensitive search highlights.
 */
function renderSafeMarkdownBlocks(rawMarkdown, searchHighlight = "") {
  if (!rawMarkdown) return "";
  const lines = String(rawMarkdown).normalize("NFC").replace(/\r\n?/g, "\n").split("\n");
  const htmlParts = [];
  let inUl = false;
  let inOl = false;
  let inCodeBlock = false;
  let codeLines = [];

  const closeLists = () => {
    if (inUl) {
      htmlParts.push("</ul>");
      inUl = false;
    }
    if (inOl) {
      htmlParts.push("</ol>");
      inOl = false;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (trimmed.startsWith("```")) {
      closeLists();
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeLines = [];
      } else {
        const escapedCode = highlightEscapedHtmlText(
          escapeHtml(codeLines.join("\n")),
          searchHighlight
        );
        htmlParts.push(`<pre><code>${escapedCode}</code></pre>`);
        inCodeBlock = false;
        codeLines = [];
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(rawLine);
      continue;
    }

    if (!trimmed) {
      closeLists();
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      closeLists();
      const level = headingMatch[1].length <= 2 ? "h3" : "h4";
      htmlParts.push(`<${level}>${renderSafeMarkdownInline(headingMatch[2], searchHighlight)}</${level}>`);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) {
        htmlParts.push("</ol>");
        inOl = false;
      }
      if (!inUl) {
        htmlParts.push("<ul>");
        inUl = true;
      }
      htmlParts.push(`<li>${renderSafeMarkdownInline(ulMatch[1], searchHighlight)}</li>`);
      continue;
    }

    const olMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (inUl) {
        htmlParts.push("</ul>");
        inUl = false;
      }
      if (!inOl) {
        htmlParts.push("<ol>");
        inOl = true;
      }
      htmlParts.push(`<li>${renderSafeMarkdownInline(olMatch[1], searchHighlight)}</li>`);
      continue;
    }

    if (trimmed.startsWith(">")) {
      closeLists();
      const quoteText = trimmed.replace(/^>\s?/, "");
      htmlParts.push(`<blockquote>${renderSafeMarkdownInline(quoteText, searchHighlight)}</blockquote>`);
      continue;
    }

    closeLists();
    htmlParts.push(`<p>${renderSafeMarkdownInline(trimmed, searchHighlight)}</p>`);
  }

  closeLists();
  if (inCodeBlock && codeLines.length > 0) {
    const escapedCode = highlightEscapedHtmlText(
      escapeHtml(codeLines.join("\n")),
      searchHighlight
    );
    htmlParts.push(`<pre><code>${escapedCode}</code></pre>`);
  }

  return htmlParts.join("\n");
}

/**
 * Binary-search sentence synchronization.
 * Holds highlight through brief (< 1.8s) natural speaker breath pauses between sentences
 * so the subtle highlight never flickers on and off between adjacent sentences.
 */
function findActiveSentenceIndex(sentences, currentTimeSec) {
  if (!Array.isArray(sentences) || sentences.length === 0) return -1;
  const t = Number(currentTimeSec) || 0;
  if (t < sentences[0].start_sec - 0.25) return -1;

  let lo = 0;
  let hi = sentences.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sentences[mid].start_sec <= t + 0.06) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate < 0) return -1;
  const s = sentences[candidate];
  if (t <= s.end_sec + 0.35) {
    return candidate;
  }
  const next = sentences[candidate + 1];
  if (next && next.start_sec - s.end_sec <= 1.8 && t < next.start_sec) {
    return candidate;
  }
  return -1;
}

/**
 * Binary-search section summary synchronization (moves slowly, section-to-section).
 */
function findActiveSectionIndex(sections, currentTimeSec) {
  if (!Array.isArray(sections) || sections.length === 0) return -1;
  const t = Number(currentTimeSec) || 0;

  let lo = 0;
  let hi = sections.length - 1;
  let candidate = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sections[mid].start_sec <= t + 0.05) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const sec = sections[candidate];
  if (t <= sec.end_sec + 1.0 || candidate === sections.length - 1) {
    return candidate;
  }
  return candidate;
}

function isLikelyAudioFilename(nameOrPath) {
  return /\.(mp3|wav|m4a|flac|ogg|opus|aac|wma)$/i.test(String(nameOrPath || "").trim());
}

function isLikelyVideoFilename(nameOrPath) {
  return /\.(mp4|mkv|webm|mov|avi|m4v|ts|mts|m2ts|flv|wmv|mpg|mpeg|3gp|ogv)$/i.test(
    String(nameOrPath || "").trim()
  );
}

function inferLocalMediaSourceType(nameOrPath, mimeType = "", currentType = "video") {
  const cleanMime = String(mimeType || "").trim().toLowerCase();
  if (isLikelyAudioFilename(nameOrPath) || cleanMime.startsWith("audio/")) {
    return "audio";
  }
  if (isLikelyVideoFilename(nameOrPath) || cleanMime.startsWith("video/")) {
    return "video";
  }
  return currentType === "audio" ? "audio" : "video";
}

function extractFilenameFromPath(filePath) {
  const clean = String(filePath || "").trim().replace(/[\\/]+$/, "");
  if (!clean) return "";
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

function deriveTitleFromFilename(filenameOrPath) {
  const base = extractFilenameFromPath(filenameOrPath);
  if (!base) return "";
  return base.replace(/^(.+)\.[^.]+$/, "$1").trim() || base;
}

function normalizeComparableDraft(value) {
  return String(value ?? "").replace(/\r\n?/g, "\n").trim();
}

/**
 * Determines whether a closing sentence inline-editor draft has non-empty modifications
 * that should be persisted when switching to edit another block.
 */
function resolveSentenceDraftSave(prevSentence, rawDraft) {
  const fallbackText = String(prevSentence?.text ?? "");
  if (rawDraft === null || rawDraft === undefined) {
    return { shouldSave: false, nextText: fallbackText };
  }
  const normalizedDraft = normalizeComparableDraft(rawDraft);
  if (!normalizedDraft || normalizedDraft === normalizeComparableDraft(fallbackText)) {
    return { shouldSave: false, nextText: fallbackText };
  }
  return { shouldSave: true, nextText: normalizedDraft };
}

/**
 * Determines whether a closing summary-section inline-editor draft has non-empty modifications
 * (in either title or Markdown body) that should be persisted when switching to edit another block.
 */
function resolveSectionDraftSave(prevSection, rawTitle, rawMarkdown) {
  const fallbackTitle = String(prevSection?.title ?? "");
  const fallbackMd = String(prevSection?.markdown_text ?? "");
  if (
    (rawTitle === null || rawTitle === undefined) &&
    (rawMarkdown === null || rawMarkdown === undefined)
  ) {
    return { shouldSave: false, nextTitle: fallbackTitle, nextMarkdown: fallbackMd };
  }
  const normFallbackTitle = normalizeComparableDraft(fallbackTitle);
  const normFallbackMd = normalizeComparableDraft(fallbackMd);
  const cleanTitle =
    rawTitle !== null && rawTitle !== undefined
      ? normalizeComparableDraft(rawTitle) || normFallbackTitle || fallbackTitle
      : fallbackTitle;
  const cleanMd =
    rawMarkdown !== null && rawMarkdown !== undefined
      ? normalizeComparableDraft(rawMarkdown)
      : normFallbackMd;
  if (
    (!cleanMd && Boolean(normFallbackMd)) ||
    (normalizeComparableDraft(cleanTitle) === normFallbackTitle && cleanMd === normFallbackMd)
  ) {
    return { shouldSave: false, nextTitle: fallbackTitle, nextMarkdown: fallbackMd };
  }
  return { shouldSave: true, nextTitle: cleanTitle, nextMarkdown: cleanMd };
}

function sanitizeApiKeyInput(raw) {
  let s = String(raw ?? "").trim();
  if (!s) {
    return { ok: false, key: "", errorKey: "auth_err_key_empty" };
  }

  const stripMatchingWrappers = (val) => {
    let cur = val.trim();
    while (cur.length >= 2) {
      const first = cur[0];
      const last = cur[cur.length - 1];
      const isPair =
        (first === '"' && last === '"') ||
        (first === "'" && last === "'") ||
        (first === "`" && last === "`") ||
        (first === "\u201c" && last === "\u201d") ||
        (first === "\u2018" && last === "\u2019");
      if (!isPair) break;
      cur = cur.slice(1, -1).trim();
    }
    return cur;
  };

  s = stripMatchingWrappers(s);
  if (/^authorization:\s*/i.test(s)) {
    s = s.replace(/^authorization:\s*/i, "").trim();
  }
  if (/^bearer\s+/i.test(s)) {
    s = s.replace(/^bearer\s+/i, "").trim();
  }
  s = stripMatchingWrappers(s);

  if (!s) {
    return { ok: false, key: "", errorKey: "auth_err_key_empty" };
  }
  if (/\s/.test(s)) {
    return { ok: false, key: "", errorKey: "auth_err_key_whitespace" };
  }
  if (/["'`\u201c\u201d\u2018\u2019]/.test(s)) {
    return { ok: false, key: "", errorKey: "auth_err_key_quotes" };
  }
  if (/[^\x21-\x7e]/.test(s)) {
    return { ok: false, key: "", errorKey: "auth_err_key_non_ascii" };
  }
  return { ok: true, key: s, errorKey: null };
}

/**
 * Computes integer-second slider bounds `[minSec, maxSec]` when creating a new transcript block
 * immediately below `currentStartSec` and above `nextStartSec` (if a block exists further down).
 * Example: current block at 45s and next block below at 1:01 (61s) -> minSec = 46, maxSec = 60 (1:00).
 */
function computeNewBlockTimeBounds(
  currentStartSec,
  nextStartSec = null,
  durationSec = 0,
  currentEndSec = null
) {
  const curInt = Math.max(0, Math.floor(Number(currentStartSec) || 0));
  const minSec = curInt + 1;
  const hasNext =
    nextStartSec !== null &&
    nextStartSec !== undefined &&
    Number.isFinite(Number(nextStartSec));

  let maxSec;
  if (hasNext) {
    const nextInt = Math.max(0, Math.floor(Number(nextStartSec)));
    maxSec = nextInt - 1;
  } else {
    const rawDur = Number(durationSec) || 0;
    maxSec =
      rawDur > 0
        ? Math.max(0, Math.floor(rawDur))
        : Math.max(0, Math.floor(Number(currentEndSec) || 0));
  }

  if (maxSec < minSec) {
    return { canCreate: false, minSec, maxSec, defaultSec: null };
  }

  const endCandidate =
    currentEndSec !== null &&
    currentEndSec !== undefined &&
    Number.isFinite(Number(currentEndSec))
      ? Math.round(Number(currentEndSec))
      : minSec;
  const defaultSec = Math.min(maxSec, Math.max(minSec, endCandidate));
  return { canCreate: true, minSec, maxSec, defaultSec };
}

/**
 * Computes integer-second slider bounds `[minSec, maxSec]` when adjusting the timestamp
 * of an existing transcript block located between `prevStartSec` and `nextStartSec`.
 */
function computeExistingBlockTimeBounds(
  prevStartSec = null,
  nextStartSec = null,
  durationSec = 0,
  currentStartSec = null
) {
  const hasPrev =
    prevStartSec !== null &&
    prevStartSec !== undefined &&
    Number.isFinite(Number(prevStartSec));
  const hasNext =
    nextStartSec !== null &&
    nextStartSec !== undefined &&
    Number.isFinite(Number(nextStartSec));
  const hasCur =
    currentStartSec !== null &&
    currentStartSec !== undefined &&
    Number.isFinite(Number(currentStartSec));

  const minSec = hasPrev ? Math.max(0, Math.floor(Number(prevStartSec))) + 1 : 0;
  let maxSec;
  if (hasNext) {
    maxSec = Math.max(0, Math.floor(Number(nextStartSec))) - 1;
  } else {
    const rawDur = Number(durationSec) || 0;
    const curFloor = hasCur ? Math.max(0, Math.floor(Number(currentStartSec))) : 0;
    maxSec = rawDur > 0 ? Math.max(curFloor, Math.floor(rawDur)) : Math.max(minSec, curFloor);
  }

  return {
    canAdjust: maxSec >= minSec,
    minSec,
    maxSec,
  };
}

/**
 * Computes integer-second slider bounds for creating or editing a summary section block.
 */
function computeSectionTimeBounds(
  lowerBoundStartSec = null,
  nextSectionStartSec = null,
  tailEndSec = 0,
  currentSectionStartSec = null
) {
  const hasLower =
    lowerBoundStartSec !== null &&
    lowerBoundStartSec !== undefined &&
    Number.isFinite(Number(lowerBoundStartSec));
  const hasNext =
    nextSectionStartSec !== null &&
    nextSectionStartSec !== undefined &&
    Number.isFinite(Number(nextSectionStartSec));
  const hasCur =
    currentSectionStartSec !== null &&
    currentSectionStartSec !== undefined &&
    Number.isFinite(Number(currentSectionStartSec));

  const minSec = hasLower ? Math.max(0, Math.floor(Number(lowerBoundStartSec))) + 1 : 0;
  let maxSec;
  if (hasNext) {
    maxSec = Math.max(0, Math.floor(Number(nextSectionStartSec))) - 1;
  } else {
    const tailInt = Math.max(0, Math.floor(Number(tailEndSec) || 0));
    maxSec = hasCur
      ? Math.max(Math.max(0, Math.floor(Number(currentSectionStartSec))), tailInt - 1)
      : tailInt - 1;
  }
  if (maxSec < minSec) {
    return { canAdjust: false, minSec, maxSec, defaultSec: null };
  }
  const defaultSec = Math.floor((minSec + maxSec) / 2);
  return { canAdjust: true, minSec, maxSec, defaultSec };
}

/**
 * Pure resize + snap-to-close step calculator for a vertical column divider between
 * two open columns (`startLeftPx` and `startRightPx`) dragged by `dx` pixels.
 * Clamps at `minColPx`, then snaps completely closed below `snapClosePx` (with hysteresis `snapReopenPx`).
 */
function computeColumnResizeStep({
  startLeftPx,
  startRightPx,
  dx,
  minColPx = 200,
  snapClosePx = 110,
  snapReopenPx = 145,
  prevSnappedSide = null,
}) {
  const pairPx = Math.max(1, (Number(startLeftPx) || 0) + (Number(startRightPx) || 0));
  const effMin = Math.max(40, Math.min(minColPx, Math.floor(pairPx * 0.42)));
  const effSnapClose = Math.min(snapClosePx, Math.floor(effMin * 0.56));
  const effSnapReopen = Math.min(
    snapReopenPx,
    Math.max(effSnapClose + 16, Math.floor(effMin * 0.74))
  );

  const desiredLeft = (Number(startLeftPx) || 0) + (Number(dx) || 0);
  const desiredRight = pairPx - desiredLeft;

  if (prevSnappedSide === "left") {
    if (desiredLeft < effSnapReopen) {
      return { snappedSide: "left", nearSnapSide: null, leftPx: 0, rightPx: pairPx };
    }
  } else if (desiredLeft <= effSnapClose) {
    return { snappedSide: "left", nearSnapSide: null, leftPx: 0, rightPx: pairPx };
  }

  if (prevSnappedSide === "right") {
    if (desiredRight < effSnapReopen) {
      return { snappedSide: "right", nearSnapSide: null, leftPx: pairPx, rightPx: 0 };
    }
  } else if (desiredRight <= effSnapClose) {
    return { snappedSide: "right", nearSnapSide: null, leftPx: pairPx, rightPx: 0 };
  }

  let nearSnapSide = null;
  if (desiredLeft < effMin) {
    nearSnapSide = "left";
  } else if (desiredRight < effMin) {
    nearSnapSide = "right";
  }

  const leftPx = Math.min(pairPx - effMin, Math.max(effMin, desiredLeft));
  const rightPx = pairPx - leftPx;
  return {
    snappedSide: null,
    nearSnapSide,
    leftPx,
    rightPx,
  };
}

/**
 * Pure pull-to-expand step calculator when dragging a collapsed column's vertical handle bar.
 */
function computeCollapsedBarExpandStep({
  expandSide,
  dx,
  startLeftNeighborPx = 0,
  startRightNeighborPx = 0,
  minColPx = 200,
  snapOpenPx = 36,
  snapCloseBackPx = 28,
  wasOpenedDuringDrag = false,
  openedNeighborSide = undefined,
}) {
  const rawDx = Number(dx) || 0;
  let activeNeighbor = null;
  let pullPx = 0;
  let neighborStartPx = 0;

  if (expandSide === "right") {
    activeNeighbor = "right";
    pullPx = rawDx;
    neighborStartPx = Math.max(0, Number(startRightNeighborPx) || 0);
  } else if (expandSide === "left") {
    activeNeighbor = "left";
    pullPx = -rawDx;
    neighborStartPx = Math.max(0, Number(startLeftNeighborPx) || 0);
  } else if (rawDx >= 0) {
    activeNeighbor = "right";
    pullPx = rawDx;
    neighborStartPx = Math.max(0, Number(startRightNeighborPx) || 0);
  } else {
    activeNeighbor = "left";
    pullPx = -rawDx;
    neighborStartPx = Math.max(0, Number(startLeftNeighborPx) || 0);
  }

  if (neighborStartPx <= 0) {
    const useCloseHysteresis =
      openedNeighborSide !== undefined
        ? openedNeighborSide === "none"
        : Boolean(wasOpenedDuringDrag);
    const isOpen = useCloseHysteresis ? pullPx > snapCloseBackPx : pullPx >= snapOpenPx;
    return {
      isOpen,
      nearSnap: false,
      activeNeighbor: null,
      expandedPx: isOpen ? Math.max(minColPx, pullPx) : 0,
      neighborPx: 0,
      pullPx,
    };
  }

  const effMin = Math.max(20, Math.min(minColPx, Math.floor(neighborStartPx * 0.45)));
  const effSnapOpen = Math.min(snapOpenPx, Math.max(14, Math.floor(effMin * 0.45)));
  const effSnapClose = Math.min(snapCloseBackPx, Math.max(10, effSnapOpen - 8));

  const useCloseHysteresis =
    openedNeighborSide !== undefined
      ? openedNeighborSide === activeNeighbor
      : Boolean(wasOpenedDuringDrag);
  const shouldBeOpen = useCloseHysteresis
    ? pullPx > effSnapClose
    : pullPx >= effSnapOpen;

  if (!shouldBeOpen) {
    return {
      isOpen: false,
      nearSnap: false,
      activeNeighbor,
      expandedPx: 0,
      neighborPx: neighborStartPx,
      pullPx,
    };
  }

  const nearSnap = pullPx < effMin;
  const maxExpanded = Math.max(effMin, neighborStartPx - effMin);
  const expandedPx = Math.min(maxExpanded, Math.max(effMin, pullPx));
  const neighborPx = Math.max(0, neighborStartPx - expandedPx);

  return {
    isOpen: true,
    nearSnap,
    activeNeighbor,
    expandedPx,
    neighborPx,
    pullPx,
  };
}

/**
 * Validates typed permanent-deletion confirmation depending on active UI language:
 * - English (`en`): "yes" (case-insensitive, trimmed)
 * - Italian (`it`): "si", "sì", "Sì", "SÌ", "sí", "si'", "si’", "si‘", "si`", "si´" (NFC/NFD, case-insensitive, trimmed)
 */
function isValidDeleteConfirmation(rawInput, uiLang = "en") {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) return false;
  const lang = String(uiLang || "en").toLowerCase();
  if (lang === "it") {
    const nfc = trimmed.normalize("NFC");
    return /^si['\u2019\u2018`\u00b4]?$/i.test(nfc) || /^s[ìíîï]$/i.test(nfc);
  }
  return /^yes$/i.test(trimmed);
}

function extractErrorMessage(err, fallback = "Request failed") {
  if (err instanceof Error && typeof err.message === "string" && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === "string" && err.trim()) {
    return err.trim();
  }
  if (err && typeof err === "object") {
    for (const key of ["message", "detail", "error"]) {
      if (typeof err[key] === "string" && err[key].trim()) {
        return err[key].trim();
      }
    }
  }
  return fallback;
}

function localizeAuthErrorMessage(err, translateFn, fallbackKey = "auth_err_unlock_failed") {
  const raw = extractErrorMessage(err, "");
  const tr = typeof translateFn === "function" ? translateFn : (k) => k;
  if (/^incorrect password\.?$/i.test(raw)) {
    return tr("auth_err_wrong_password");
  }
  if (/^incorrect current password\.?$/i.test(raw)) {
    return tr("auth_err_wrong_current_password");
  }
  return raw || tr(fallbackKey);
}

globalThis.LectureTranscriberCore = {
  escapeHtml,
  escapeGtkText,
  formatTimeHms,
  highlightEscapedHtmlText,
  renderSafeHighlightedText,
  stripMarkdownForSearch,
  matchesCaseInsensitiveSearch,
  matchesSectionSearch,
  renderSafeMarkdownInline,
  renderSafeMarkdownBlocks,
  findActiveSentenceIndex,
  findActiveSectionIndex,
  isLikelyAudioFilename,
  isLikelyVideoFilename,
  inferLocalMediaSourceType,
  extractFilenameFromPath,
  deriveTitleFromFilename,
  resolveSentenceDraftSave,
  resolveSectionDraftSave,
  sanitizeApiKeyInput,
  extractErrorMessage,
  localizeAuthErrorMessage,
  computeNewBlockTimeBounds,
  computeExistingBlockTimeBounds,
  computeSectionTimeBounds,
  computeColumnResizeStep,
  computeCollapsedBarExpandStep,
  isValidDeleteConfirmation,
};

/* ============================================================================
   Browser / Tauri Desktop Application Runtime
   ============================================================================ */
if (typeof document !== "undefined") {
  const state = {
    uiLang: document.documentElement.getAttribute("lang") === "it" ? "it" : "en",
    loopbackUrl: "",
    dataDir: "~/LectureTranscriber",
    exportsDir: "~/LectureTranscriber/exports",
    settings: {},
    auth: {
      has_saved_key: false,
      is_unlocked: false,
      any_unlocked: false,
      disk_unlocked: false,
      masked_key: null,
      active_provider_id: "openrouter",
      active_provider_name: "OpenRouter",
      portal_url: "https://openrouter.ai/keys",
      unlocked_providers: [],
      session_providers: [],
      unlocked_keys: [],
      stored_providers: [],
    },
    requirements: {
      ffmpeg_ok: true,
      ffprobe_ok: true,
      ffmpeg_path: null,
      ffprobe_path: null,
      platform: "linux",
    },
    authModalView: "save", // "unlock" | "status" | "save" | "reset_password"
    authProviderBeforeSave: null,
    authSttModelBeforeSave: null,
    authRequestInFlight: false,
    pendingOptionsDeleteProvider: null,
    providers: [],
    sttModels: [],
    llmModels: [],
    spokenLanguages: [],
    openProjects: [],
    allProjects: [],

    // Multi-tab state: `"new"` or numeric project ID
    activeTab: "new",
    sourceType: "youtube",
    selectedLocalFilename: "",
    projectBundles: new Map(), // project_id -> { project, sentences, sections }
    tabPlaybackTime: new Map(), // project_id -> number (seconds)
    tabSearchQuery: new Map(), // project_id -> per-tab transcript search filter
    tabSearchOpen: new Map(), // project_id -> boolean (transcript search bar open state, default false)
    tabSearchPinnedIds: new Map(), // project_id -> Set<sentence_id> created/saved while filter active
    tabSummarySearchQuery: new Map(), // project_id -> per-tab summary search filter
    tabSummarySearchOpen: new Map(), // project_id -> boolean (summary search bar open state, default false)
    tabSummarySearchPinnedIds: new Map(), // project_id -> Set<section_id> created/saved while filter active

    // Active workspace playback, 3-column layout & editing state
    followSync: true,
    viewMode: "split",
    defaultColumnWeights: { player: 36, transcript: 32, summary: 32 },
    columnWeights: { player: 36, transcript: 32, summary: 32 },
    tabColumns: new Map(), // project_id -> { player, transcript, summary, userToggledSummary, weights, savedShares, absorbedBy }
    activeSentenceId: null,
    activeSectionId: null,
    editingSentenceId: null,
    editingSectionId: null,
    justCreatedSentenceId: null,
    justCreatedSentencePrevEndSec: null,
    justCreatedSectionId: null,
    renamingProjectId: null,
    editorSessionId: 0,
    suppressScrollPaneUntil: { pane: null, until: 0 },
    loadedMediaProjectId: null,
    summarizingProjectIds: new Set(), // per-project IDs running on-demand Clean & Summarize

    // Export modal state
    exportModal: {
      kind: "transcript", // "transcript" | "summary"
      format: "md",
      content: "",
      defaultPath: "",
      suggestedFilename: "",
    },
  };

  function t(key) {
    const dict = (window.LECTURE_I18N && window.LECTURE_I18N[state.uiLang]) || window.LECTURE_I18N.en;
    return dict[key] || window.LECTURE_I18N.en[key] || key;
  }

  function getTauriInvoke() {
    return window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === "function"
      ? window.__TAURI__.core.invoke
      : null;
  }

  function getMediaServerBase() {
    if (getTauriInvoke() && state.loopbackUrl) {
      return state.loopbackUrl.replace(/\/+$/, "");
    }
    return "";
  }

  async function apiFetch(path, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const rawBody = options.body ? JSON.parse(options.body) : null;
    const invoke = getTauriInvoke();

    if (invoke) {
      try {
        return await invoke("api_dispatch", {
          method,
          path,
          body: rawBody,
        });
      } catch (err) {
        if (err instanceof Error && typeof err.message === "string" && err.message.trim()) {
          throw err;
        }
        throw new Error(extractErrorMessage(err, "Request failed"));
      }
    }

    const resp = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: options.body || undefined,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.detail || `HTTP ${resp.status}`);
    }
    return data;
  }

  function showToast(message, type = "info") {
    const container = document.getElementById("toast-container");
    if (!container) return;
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 4400);
  }

  /* --------------------------------------------------------------------------
     Localization & Theme Controls
     -------------------------------------------------------------------------- */
  function applyTranslations() {
    document.documentElement.setAttribute("lang", state.uiLang);
    document.querySelectorAll("[data-set-ui-lang]").forEach((btn) => {
      const isSelected = btn.getAttribute("data-set-ui-lang") === state.uiLang;
      btn.classList.toggle("active", isSelected);
      btn.setAttribute("aria-pressed", String(isSelected));
    });

    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (key) el.textContent = t(key);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
      const key = el.getAttribute("data-i18n-placeholder");
      if (key) el.setAttribute("placeholder", t(key));
    });
    document.querySelectorAll("[data-i18n-title]").forEach((el) => {
      const key = el.getAttribute("data-i18n-title");
      if (key) el.setAttribute("title", escapeGtkText(t(key)));
    });
    document.querySelectorAll("[data-i18n-aria-label]").forEach((el) => {
      const key = el.getAttribute("data-i18n-aria-label");
      if (key) el.setAttribute("aria-label", t(key));
    });

    const aboutDocsLink = document.getElementById("link-about-docs");
    if (aboutDocsLink) {
      aboutDocsLink.setAttribute(
        "href",
        state.uiLang === "it"
          ? "https://dylanfesta.github.io/LectureTranscriber/it/"
          : "https://dylanfesta.github.io/LectureTranscriber/"
      );
    }

    if (state.selectedLocalFilename) {
      const dzTxt = document.getElementById("dropzone-status-text");
      if (dzTxt) dzTxt.textContent = `✓ ${state.selectedLocalFilename}`;
    }
    document.querySelectorAll("option[data-custom-min-sec]").forEach((opt) => {
      const numeric = Number(opt.value) || 120;
      opt.textContent = formatCustomMinSecOptionLabel(numeric);
    });
    const customSttOpt = document.querySelector('#select-stt-model option[value="__custom__"]');
    if (customSttOpt) {
      customSttOpt.textContent = state.uiLang === "it" ? "Modello personalizzato..." : "Custom Model ID...";
    }
    document
      .querySelectorAll('#select-llm-model option[value="__custom__"], #workspace-llm-model option[value="__custom__"]')
      .forEach((opt) => {
        opt.textContent =
          state.uiLang === "it" ? "Modello LLM personalizzato..." : "Custom LLM Model ID...";
      });
    if (typeof state.activeTab === "number") {
      syncSummarizeButtonState(state.activeTab);
    }

    updateSourceTypeUi();
    updateSttModelDescription();
    renderAuthStatusHeader();
    renderAuthDialogView(state.authModalView);
    renderActivePlayerPlayButton();
    renderProjectTabs();
    renderRequirementsBanner();
    syncDeleteConfirmDialogButtonState();
  }

  async function setUiLanguage(lang) {
    const clean = lang === "it" ? "it" : "en";
    state.uiLang = clean;
    try {
      localStorage.setItem("lt_ui_lang", clean);
    } catch (_e) {}
    applyTranslations();
    populateSpokenLanguagesSelect();
    if (typeof state.activeTab === "number") {
      renderCurrentProjectView();
    }
    try {
      await apiFetch("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ ui_language: clean }),
      });
    } catch (_e) {}
  }

  function syncAppearanceControls() {
    const root = document.documentElement;
    const theme = root.getAttribute("data-theme") || "dark";
    const palette = root.getAttribute("data-color-theme") || "blue";
    const font = root.getAttribute("data-lecture-font") || "sans";
    const size = root.getAttribute("data-lecture-font-size") || "md";

    document.querySelectorAll("[data-set-theme]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-set-theme") === theme);
    });
    document.querySelectorAll("[data-set-palette]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-set-palette") === palette);
    });
    document.querySelectorAll("[data-set-font]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-set-font") === font);
    });
    document.querySelectorAll("[data-set-size]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-set-size") === size);
    });
  }

  function setAppearanceAttr(attrName, storageKey, val) {
    document.documentElement.setAttribute(attrName, val);
    if (attrName === "data-theme") {
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.content = val === "light" ? "light" : "dark";
    }
    try {
      localStorage.setItem(storageKey, val);
    } catch (_e) {}
    syncAppearanceControls();
  }

  /* --------------------------------------------------------------------------
     Catalogs, Simplified Auth Prompt & Stored Keys Options
     -------------------------------------------------------------------------- */
  function isProviderUnlocked(providerId) {
    const pid = String(providerId || state.settings.stt_provider || "openrouter")
      .trim()
      .toLowerCase();
    if (Array.isArray(state.auth.unlocked_providers)) {
      if (state.auth.unlocked_providers.includes(pid)) return true;
      if (pid === "custom" && state.auth.unlocked_providers.length > 0) return true;
      return false;
    }
    return Boolean(state.auth.is_unlocked);
  }

  function isAnyProviderUnlocked() {
    if (typeof state.auth.any_unlocked === "boolean") {
      return state.auth.any_unlocked;
    }
    if (Array.isArray(state.auth.unlocked_providers) && state.auth.unlocked_providers.length > 0) {
      return true;
    }
    return Boolean(state.auth.is_unlocked);
  }

  function providerDisplayName(providerId) {
    const pid = String(providerId || "").trim().toLowerCase();
    const found = state.providers.find((p) => p.id === pid);
    if (found) {
      // Shorten verbose preset labels (e.g. "OpenRouter — Unified STT + LLM Gateway (Recommended)" -> "OpenRouter")
      return found.name.split(/\s+[—–-]\s+/)[0].trim() || found.name;
    }
    return pid || "OpenRouter";
  }

  function defaultAuthModalView() {
    if (state.auth.has_saved_key && !state.auth.disk_unlocked && !isAnyProviderUnlocked()) {
      return "unlock";
    }
    if (isAnyProviderUnlocked()) {
      return "status";
    }
    return "save";
  }

  function setAuthInlineError(msg = "", invalidInputId = null) {
    const errEl = document.getElementById("auth-inline-error");
    if (!errEl) return;
    for (const id of AUTH_SECRET_INPUT_IDS) {
      document.getElementById(id)?.removeAttribute("aria-invalid");
    }
    const clean = String(msg || "").trim();
    errEl.textContent = clean;
    errEl.classList.toggle("hidden", !clean);
    errEl.classList.remove("is-shaking");
    if (clean) {
      void errEl.offsetWidth;
      errEl.classList.add("is-shaking");
      if (invalidInputId) {
        const inp = document.getElementById(invalidInputId);
        if (inp) {
          inp.setAttribute("aria-invalid", "true");
          if (typeof inp.focus === "function") inp.focus();
          if (typeof inp.select === "function") inp.select();
        }
      }
    }
  }

  const AUTH_SECRET_INPUT_IDS = [
    "input-unlock-password",
    "input-new-apikey",
    "input-new-key-password",
    "input-reset-current-password",
    "input-reset-new-password",
  ];

  function resetSecretFieldToggles() {
    document.querySelectorAll("[data-toggle-secret]").forEach((btn) => {
      btn.setAttribute("aria-pressed", "false");
      const targetId = btn.getAttribute("data-toggle-secret");
      const inp = targetId ? document.getElementById(targetId) : null;
      if (inp && inp.type !== "password") {
        inp.type = "password";
      }
    });
  }

  function clearAuthSecretInputs() {
    for (const id of AUTH_SECRET_INPUT_IDS) {
      const inp = document.getElementById(id);
      if (inp) {
        inp.value = "";
        inp.removeAttribute("aria-invalid");
      }
    }
    resetSecretFieldToggles();
  }

  function snapshotBeforeAuthSave() {
    state.authProviderBeforeSave = state.settings.stt_provider || "openrouter";
    const sttSel = document.getElementById("select-stt-model");
    const customInp = document.getElementById("input-custom-stt-model");
    state.authSttModelBeforeSave = sttSel
      ? { selectVal: sttSel.value, customVal: customInp?.value || "" }
      : null;
    const sessionChk = document.getElementById("chk-session-only-key");
    if (sessionChk) sessionChk.checked = false;
  }

  function syncSaveKeyPasswordFieldVisibility() {
    const pwGroup = document.getElementById("new-key-password-group");
    const pwLabel = document.getElementById("label-new-key-password");
    const pwInp = document.getElementById("input-new-key-password");
    const unlockedNote = document.getElementById("auth-unlocked-vault-note");
    const sessionChk = document.getElementById("chk-session-only-key");
    const isSessionOnly = Boolean(sessionChk?.checked);
    const vaultAlreadyUnlocked = Boolean(state.auth.has_saved_key && state.auth.disk_unlocked);
    const hidePwField = isSessionOnly || vaultAlreadyUnlocked;

    pwGroup?.classList.toggle("hidden", hidePwField);
    unlockedNote?.classList.toggle("hidden", isSessionOnly || !vaultAlreadyUnlocked);

    if (pwInp) {
      pwInp.required = !hidePwField;
      if (hidePwField) {
        pwInp.value = "";
        pwInp.removeAttribute("aria-invalid");
      }
      pwInp.setAttribute(
        "placeholder",
        state.auth.has_saved_key
          ? t("auth_existing_vault_pw_placeholder")
          : t("auth_new_password_placeholder")
      );
      pwInp.setAttribute(
        "autocomplete",
        state.auth.has_saved_key ? "current-password" : "new-password"
      );
    }
    if (pwLabel) {
      pwLabel.textContent = state.auth.has_saved_key
        ? t("auth_existing_vault_pw_label")
        : t("auth_new_password_label");
    }
  }

  function syncProviderInputsToUi(providerId) {
    const pid = String(providerId || state.settings.stt_provider || "openrouter").trim() || "openrouter";
    const provSel = document.getElementById("select-auth-provider");
    if (provSel && Array.from(provSel.options).some((o) => o.value === pid)) {
      provSel.value = pid;
    }
    const preset = state.providers.find((p) => p.id === pid);
    const sttInp = document.getElementById("input-stt-base-url");
    const llmInp = document.getElementById("input-llm-base-url");
    if (sttInp && preset) {
      sttInp.value = state.settings[`stt_base_url_${pid}`] || preset.default_stt_base_url;
    }
    if (llmInp && preset) {
      llmInp.value = state.settings[`llm_base_url_${pid}`] || preset.default_llm_base_url;
    }
    const advDetails = document.getElementById("auth-advanced-urls");
    if (advDetails && pid === "custom") {
      advDetails.open = true;
    }
    const activePill = document.getElementById("auth-provider-active-pill");
    if (activePill) {
      const hasKeyForSelected =
        Array.isArray(state.auth.unlocked_providers) && state.auth.unlocked_providers.includes(pid);
      const hasLockedDiskKeyForSelected =
        !hasKeyForSelected &&
        Boolean(state.auth.has_saved_key) &&
        Array.isArray(state.auth.stored_providers) &&
        state.auth.stored_providers.includes(pid);
      if (hasKeyForSelected) {
        activePill.textContent = t("auth_provider_configured_badge");
        activePill.className = "badge badge-success";
        activePill.classList.remove("hidden");
      } else if (hasLockedDiskKeyForSelected) {
        activePill.textContent = t("auth_provider_stored_badge");
        activePill.className = "badge badge-muted";
        activePill.classList.remove("hidden");
      } else {
        activePill.classList.add("hidden");
      }
    }
  }

  function getUnlockedKeysEntries() {
    if (Array.isArray(state.auth.unlocked_keys) && state.auth.unlocked_keys.length > 0) {
      return state.auth.unlocked_keys;
    }
    if (Array.isArray(state.auth.unlocked_providers) && state.auth.unlocked_providers.length > 0) {
      const sessionSet = new Set(Array.isArray(state.auth.session_providers) ? state.auth.session_providers : []);
      return state.auth.unlocked_providers.map((pid) => ({
        provider_id: pid,
        provider_name: providerDisplayName(pid),
        masked_key: pid === state.auth.active_provider_id ? state.auth.masked_key || "***" : "***",
        storage: sessionSet.has(pid) || !state.auth.has_saved_key ? "session" : "disk",
      }));
    }
    return [];
  }

  function promptOptionsDeleteConfirmation(providerId = null) {
    state.pendingOptionsDeleteProvider = providerId || null;
    const confirmTextEl = document.getElementById("options-delete-confirm-text");
    if (confirmTextEl) {
      if (providerId) {
        confirmTextEl.textContent = `${t("options_delete_single_confirm_prefix")}${providerDisplayName(providerId)}?`;
      } else {
        confirmTextEl.textContent = t("options_delete_confirm_prompt");
      }
    }
    document.getElementById("options-keys-actions-row")?.classList.add("hidden");
    document.getElementById("options-delete-confirm-row")?.classList.remove("hidden");
    document.getElementById("btn-cancel-delete-keys")?.focus();
  }

  async function removeSingleProviderKey(providerId) {
    const cleanPid = String(providerId || "").trim().toLowerCase();
    if (!cleanPid) return;
    const activePid = (state.settings.stt_provider || "openrouter").trim().toLowerCase();
    state.auth = await apiFetch("/api/auth/delete", {
      method: "POST",
      body: JSON.stringify({ provider_id: cleanPid }),
    });
    if (
      cleanPid === activePid &&
      Array.isArray(state.auth.unlocked_providers) &&
      state.auth.unlocked_providers.length > 0
    ) {
      await switchActiveProvider(state.auth.unlocked_providers[0], false);
    } else {
      renderAuthStatusHeader();
    }
    showToast(`${t("toast_session_key_removed")}${providerDisplayName(cleanPid)}`, "info");
  }

  function renderOptionsStoredKeys() {
    const statusEl = document.getElementById("options-keys-status-text");
    const badgesEl = document.getElementById("options-keys-badges");
    const deleteBtn = document.getElementById("btn-delete-key");
    const actionsRow = document.getElementById("options-keys-actions-row");
    const confirmRow = document.getElementById("options-delete-confirm-row");
    if (!statusEl || !deleteBtn) return;

    const hasDisk = Boolean(state.auth.has_saved_key);
    const diskUnlocked = Boolean(state.auth.disk_unlocked);
    const anyMem = isAnyProviderUnlocked();
    const canDelete = hasDisk || anyMem;
    deleteBtn.disabled = !canDelete;

    if (!canDelete) {
      state.pendingOptionsDeleteProvider = null;
      confirmRow?.classList.add("hidden");
      actionsRow?.classList.remove("hidden");
    } else if (state.pendingOptionsDeleteProvider) {
      const confirmTextEl = document.getElementById("options-delete-confirm-text");
      if (confirmTextEl) {
        confirmTextEl.textContent = `${t("options_delete_single_confirm_prefix")}${providerDisplayName(state.pendingOptionsDeleteProvider)}?`;
      }
    }

    if (hasDisk && diskUnlocked) {
      statusEl.textContent = t("options_keys_disk_unlocked");
    } else if (hasDisk && anyMem) {
      statusEl.textContent = t("options_keys_disk_locked_plus_session");
    } else if (hasDisk) {
      statusEl.textContent = t("options_keys_disk_locked");
    } else if (anyMem) {
      statusEl.textContent = t("options_keys_session_only");
    } else {
      statusEl.textContent = t("options_keys_none");
    }

    if (badgesEl) {
      badgesEl.innerHTML = "";
      const unlockedEntries = getUnlockedKeysEntries();
      const unlockedSet = new Set(unlockedEntries.map((e) => e.provider_id));

      for (const item of unlockedEntries) {
        const span = document.createElement("span");
        span.className = "badge badge-success key-pill-chip";
        const shortName = providerDisplayName(item.provider_id);
        const labelSpan = document.createElement("span");
        labelSpan.textContent = item.masked_key ? `${shortName} (${item.masked_key})` : shortName;
        span.appendChild(labelSpan);

        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "btn-pill-remove";
        rmBtn.setAttribute("data-remove-stored-provider", item.provider_id);
        rmBtn.setAttribute("aria-label", `${t("options_remove_single_key_aria")}${shortName}`);
        rmBtn.title = escapeGtkText(`${t("options_remove_single_key_aria")}${shortName}`);
        rmBtn.textContent = "×";
        rmBtn.addEventListener("click", () => {
          promptOptionsDeleteConfirmation(item.provider_id);
        });
        span.appendChild(rmBtn);
        badgesEl.appendChild(span);
      }

      if (hasDisk && !diskUnlocked && Array.isArray(state.auth.stored_providers)) {
        for (const pid of state.auth.stored_providers) {
          if (unlockedSet.has(pid)) continue;
          const span = document.createElement("span");
          span.className = "badge badge-muted";
          span.textContent = `🔒 ${providerDisplayName(pid)}`;
          badgesEl.appendChild(span);
        }
      }
      badgesEl.classList.toggle("hidden", badgesEl.childElementCount === 0);
    }
  }

  function renderAuthStatusHeader() {
    const dot = document.getElementById("auth-status-dot");
    const txt = document.getElementById("auth-status-text");
    if (dot && txt) {
      if (state.auth.is_unlocked) {
        dot.className = "status-dot unlocked";
        const mask = state.auth.masked_key ? ` (${state.auth.masked_key})` : "";
        txt.textContent = `${t("api_key_ready")}${mask}`;
      } else if (state.auth.has_saved_key) {
        dot.className = "status-dot locked";
        txt.textContent = t("api_key_locked");
      } else {
        dot.className = "status-dot locked";
        txt.textContent = t("api_key_missing");
      }
    }
    renderOptionsStoredKeys();
  }

  async function switchActiveProvider(pid, showNotification = false) {
    const cleanPid = String(pid || "openrouter").trim() || "openrouter";
    syncProviderInputsToUi(cleanPid);
    syncSttModelForProvider(cleanPid);
    const sttUrl = document.getElementById("input-stt-base-url")?.value?.trim() || "";
    const llmUrl = document.getElementById("input-llm-base-url")?.value?.trim() || "";
    const res = await apiFetch("/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        stt_provider: cleanPid,
        stt_base_url: sttUrl,
        llm_base_url: llmUrl,
      }),
    });
    state.settings = res.settings;
    state.auth = res.auth;
    renderAuthStatusHeader();
    if (showNotification) {
      showToast(`${t("toast_provider_switched")}${providerDisplayName(cleanPid)}`, "success");
    }
  }

  function renderAuthDialogView(view = state.authModalView) {
    const allowedViews = new Set(["unlock", "status", "save", "reset_password"]);
    const targetView = allowedViews.has(view) ? view : defaultAuthModalView();
    state.authModalView = targetView;

    setAuthInlineError("");
    resetSecretFieldToggles();
    document.getElementById("forgot-confirm-row")?.classList.add("hidden");
    document.getElementById("forgot-initial-row")?.classList.remove("hidden");

    document.getElementById("form-unlock-key")?.classList.toggle("hidden", targetView !== "unlock");
    document.getElementById("auth-status-panel")?.classList.toggle("hidden", targetView !== "status");
    document.getElementById("form-save-key")?.classList.toggle("hidden", targetView !== "save");
    document.getElementById("form-reset-password")?.classList.toggle("hidden", targetView !== "reset_password");

    const titleEl = document.getElementById("auth-modal-title");
    const hasExisting = Boolean(state.auth.has_saved_key || isAnyProviderUnlocked());

    if (targetView === "unlock") {
      if (titleEl) titleEl.textContent = t("auth_title_unlock");
      const pillsEl = document.getElementById("auth-stored-providers-pills");
      if (pillsEl) {
        pillsEl.innerHTML = "";
        const stored = Array.isArray(state.auth.stored_providers) ? state.auth.stored_providers : [];
        for (const pid of stored) {
          const b = document.createElement("span");
          b.className = "badge badge-muted";
          b.textContent = providerDisplayName(pid);
          pillsEl.appendChild(b);
        }
        pillsEl.classList.toggle("hidden", pillsEl.childElementCount === 0);
      }
      return;
    }

    if (targetView === "status") {
      if (titleEl) titleEl.textContent = t("auth_title_status");
      const entries = getUnlockedKeysEntries();
      const storageBadge = document.getElementById("auth-storage-mode-badge");
      if (storageBadge) {
        const hasDiskEntries =
          Boolean(state.auth.has_saved_key && state.auth.disk_unlocked) &&
          entries.some((e) => e.storage !== "session");
        const hasSessionEntries =
          entries.some((e) => e.storage === "session") || (!state.auth.has_saved_key && entries.length > 0);
        if (hasDiskEntries && hasSessionEntries) {
          storageBadge.textContent = t("auth_status_storage_mixed");
          storageBadge.className = "badge badge-success";
        } else if (hasDiskEntries) {
          storageBadge.textContent = t("auth_status_storage_disk");
          storageBadge.className = "badge badge-success";
        } else if (state.auth.has_saved_key && !state.auth.disk_unlocked) {
          storageBadge.textContent = t("auth_status_storage_session_disk_locked");
          storageBadge.className = "badge badge-muted";
        } else {
          storageBadge.textContent = t("auth_status_storage_session");
          storageBadge.className = "badge badge-muted";
        }
      }
      const changePwBtn = document.getElementById("btn-status-goto-reset");
      if (changePwBtn) {
        changePwBtn.textContent = state.auth.has_saved_key
          ? t("auth_change_pw_btn")
          : t("auth_set_disk_pw_btn");
      }
      document
        .getElementById("btn-status-goto-unlock")
        ?.classList.toggle("hidden", !(state.auth.has_saved_key && !state.auth.disk_unlocked));
      // Only show "Lock" when an encrypted file exists on disk so RAM-only session keys aren't wiped by a misleading Lock button
      document
        .getElementById("btn-lock-key")
        ?.classList.toggle("hidden", !state.auth.has_saved_key);

      const listEl = document.getElementById("auth-unlocked-keys-list");
      if (listEl) {
        listEl.innerHTML = "";
        const activePid = (state.settings.stt_provider || "openrouter").trim().toLowerCase();
        for (const entry of entries) {
          const isCurrent = entry.provider_id === activePid;
          const row = document.createElement("div");
          row.className = `auth-key-row${isCurrent ? " is-active-provider" : ""}`;

          const info = document.createElement("div");
          info.className = "auth-key-info";
          const nameSpan = document.createElement("span");
          nameSpan.className = "auth-key-name";
          nameSpan.textContent = providerDisplayName(entry.provider_id);
          const maskSpan = document.createElement("span");
          maskSpan.className = "auth-key-mask";
          maskSpan.textContent = entry.masked_key || "***";
          info.append(nameSpan, maskSpan);

          const actions = document.createElement("div");
          actions.style.display = "inline-flex";
          actions.style.alignItems = "center";
          actions.style.gap = "0.35rem";

          if (isCurrent) {
            const activeBadge = document.createElement("span");
            activeBadge.className = "badge badge-success";
            activeBadge.textContent = t("auth_status_active_badge");
            actions.appendChild(activeBadge);
          } else {
            const useBtn = document.createElement("button");
            useBtn.type = "button";
            useBtn.className = "btn btn-xs btn-outline";
            useBtn.textContent = t("auth_status_use_btn");
            useBtn.addEventListener("click", async () => {
              if (state.authRequestInFlight) return;
              try {
                await switchActiveProvider(entry.provider_id, true);
                renderAuthDialogView("status");
              } catch (err) {
                setAuthInlineError(err.message);
              }
            });
            actions.appendChild(useBtn);
          }

          const canRemoveSingle =
            entries.length > 1 || !state.auth.has_saved_key || entry.storage === "session";
          if (canRemoveSingle) {
            const rmBtn = document.createElement("button");
            rmBtn.type = "button";
            rmBtn.className = "btn btn-xs btn-ghost";
            rmBtn.textContent = t("auth_status_remove_session_btn");
            rmBtn.addEventListener("click", async () => {
              if (state.authRequestInFlight) return;
              state.authRequestInFlight = true;
              rmBtn.disabled = true;
              try {
                await removeSingleProviderKey(entry.provider_id);
                renderAuthDialogView(defaultAuthModalView());
              } catch (err) {
                setAuthInlineError(err.message);
              } finally {
                state.authRequestInFlight = false;
                rmBtn.disabled = false;
              }
            });
            actions.appendChild(rmBtn);
          }

          row.append(info, actions);
          listEl.appendChild(row);
        }
      }
      return;
    }

    if (targetView === "reset_password") {
      if (titleEl) titleEl.textContent = t("auth_title_reset_pw");
      const hasDiskFile = Boolean(state.auth.has_saved_key);
      const resetDesc = document.getElementById("auth-reset-desc");
      if (resetDesc) {
        resetDesc.textContent = hasDiskFile
          ? t("auth_reset_desc_change")
          : t("auth_reset_desc_encrypt_session");
      }
      document.getElementById("reset-current-password-group")?.classList.toggle("hidden", !hasDiskFile);
      const curPwInp = document.getElementById("input-reset-current-password");
      if (curPwInp) curPwInp.required = hasDiskFile;
      document.getElementById("reset-forgot-box")?.classList.toggle("hidden", !hasDiskFile);
      return;
    }

    // Default: "save" view (initial setup or adding/updating a key)
    if (titleEl) {
      titleEl.textContent = hasExisting ? t("auth_title_add") : t("auth_title_setup");
    }
    const saveDesc = document.getElementById("auth-save-desc");
    if (saveDesc) {
      saveDesc.textContent = hasExisting ? t("auth_save_desc_add") : t("auth_save_desc_initial");
    }
    document.getElementById("btn-save-back")?.classList.toggle("hidden", !hasExisting);
    document.getElementById("auth-first-open-lang-group")?.classList.toggle("hidden", hasExisting);

    syncSaveKeyPasswordFieldVisibility();
    syncProviderInputsToUi(
      document.getElementById("select-auth-provider")?.value || state.settings.stt_provider || "openrouter"
    );
  }

  function focusActiveAuthControl(view) {
    const idMap = {
      unlock: "input-unlock-password",
      save: "input-new-apikey",
      status: "btn-status-goto-save",
      reset_password: state.auth.has_saved_key
        ? "input-reset-current-password"
        : "input-reset-new-password",
    };
    const el = document.getElementById(idMap[view] || "");
    if (el && typeof el.focus === "function") {
      setTimeout(() => el.focus(), 10);
    }
  }

  function openAuthDialog(preferredView = null) {
    const view = preferredView || defaultAuthModalView();
    clearAuthSecretInputs();
    if (view === "save") {
      snapshotBeforeAuthSave();
      syncProviderInputsToUi(state.settings.stt_provider || "openrouter");
    }
    renderAuthStatusHeader();
    renderAuthDialogView(view);
    const dlg = document.getElementById("auth-dialog");
    if (dlg && !dlg.open) {
      dlg.showModal();
    }
    focusActiveAuthControl(view);
  }

  function openOptionsDialog(focusStoredKeys = false) {
    state.pendingOptionsDeleteProvider = null;
    syncAppearanceControls();
    renderOptionsStoredKeys();
    document.getElementById("options-delete-confirm-row")?.classList.add("hidden");
    document.getElementById("options-keys-actions-row")?.classList.remove("hidden");
    const dlg = document.getElementById("appearance-dialog");
    if (dlg && !dlg.open) {
      dlg.showModal();
    }
    if (focusStoredKeys) {
      const target = document.getElementById("btn-delete-key");
      const fallback = document.getElementById("btn-options-manage-keys");
      const btn = target && !target.disabled ? target : fallback;
      if (btn) setTimeout(() => btn.focus(), 15);
    }
  }

  async function restoreProviderSelectionIfCancelled() {
    const prevPid = state.authProviderBeforeSave;
    const prevModel = state.authSttModelBeforeSave;
    state.authProviderBeforeSave = null;
    state.authSttModelBeforeSave = null;

    if (prevModel) {
      const sttSel = document.getElementById("select-stt-model");
      const customInp = document.getElementById("input-custom-stt-model");
      if (sttSel && Array.from(sttSel.options).some((o) => o.value === prevModel.selectVal)) {
        sttSel.value = prevModel.selectVal;
      }
      if (customInp) {
        customInp.value = prevModel.customVal;
      }
      updateSttModelDescription();
    }

    if (!prevPid) return;
    const currentPid = state.settings.stt_provider || "openrouter";
    if (prevPid !== currentPid) {
      try {
        syncProviderInputsToUi(prevPid);
        const sttUrl = document.getElementById("input-stt-base-url")?.value?.trim() || "";
        const llmUrl = document.getElementById("input-llm-base-url")?.value?.trim() || "";
        const res = await apiFetch("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            stt_provider: prevPid,
            stt_base_url: sttUrl,
            llm_base_url: llmUrl,
          }),
        });
        state.settings = res.settings;
        state.auth = res.auth;
        renderAuthStatusHeader();
      } catch (_e) {}
    }
  }

  function populateSpokenLanguagesSelect() {
    const sel = document.getElementById("select-spoken-language");
    if (!sel) return;
    const current = sel.value || state.settings.default_spoken_language || "it";
    sel.innerHTML = "";

    for (const lang of state.spokenLanguages) {
      const opt = document.createElement("option");
      opt.value = lang.code;
      if (lang.code === "auto") {
        opt.textContent = state.uiLang === "it" ? "Rilevamento automatico (Auto)" : "Auto-detect Language";
      } else if (lang.code === "it") {
        opt.textContent = `★ Italiano — Italian (${lang.code})`;
      } else {
        opt.textContent = escapeGtkText(`${lang.native_name} — ${lang.english_name} (${lang.code})`);
      }
      sel.appendChild(opt);
    }
    sel.value = current;
    if (!sel.value) sel.value = "it";
    checkParakeetLanguageCompatibility();
  }

  function populateModelsAndProviders() {
    // Providers in Auth modal
    const provSel = document.getElementById("select-auth-provider");
    if (provSel) {
      provSel.innerHTML = "";
      for (const p of state.providers) {
        const opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = escapeGtkText(p.name);
        provSel.appendChild(opt);
      }
      provSel.value = state.settings.stt_provider || "openrouter";
    }

    const activePid = state.settings.stt_provider || "openrouter";
    const activePreset = state.providers.find((p) => p.id === activePid);
    const sttUrlInp = document.getElementById("input-stt-base-url");
    const llmUrlInp = document.getElementById("input-llm-base-url");
    if (sttUrlInp) {
      sttUrlInp.value =
        state.settings[`stt_base_url_${activePid}`] ||
        activePreset?.default_stt_base_url ||
        state.settings.stt_base_url ||
        "https://openrouter.ai/api/v1";
    }
    if (llmUrlInp) {
      llmUrlInp.value =
        state.settings[`llm_base_url_${activePid}`] ||
        activePreset?.default_llm_base_url ||
        state.settings.llm_base_url ||
        "https://openrouter.ai/api/v1";
    }

    // Speech-to-Text Models
    const sttSel = document.getElementById("select-stt-model");
    if (sttSel) {
      sttSel.innerHTML = "";
      for (const m of state.sttModels) {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = escapeGtkText(`${m.label} (${m.vendor})`);
        sttSel.appendChild(opt);
      }
      const customOpt = document.createElement("option");
      customOpt.value = "__custom__";
      customOpt.textContent = state.uiLang === "it" ? "Modello personalizzato..." : "Custom Model ID...";
      sttSel.appendChild(customOpt);

      const savedModel = state.settings.stt_model || "openai/whisper-large-v3-turbo";
      const known = state.sttModels.some((m) => m.id === savedModel);
      if (known) {
        sttSel.value = savedModel;
      } else {
        sttSel.value = "__custom__";
        const customInp = document.getElementById("input-custom-stt-model");
        if (customInp) {
          customInp.value = savedModel;
          customInp.classList.remove("hidden");
        }
      }
      updateSttModelDescription();
    }

    // LLM Models for Cleaning & Section Summarization
    const savedLlm = state.settings.llm_model || "google/gemini-2.5-flash";
    const llmSel = document.getElementById("select-llm-model");
    if (llmSel) {
      llmSel.innerHTML = "";
      for (const m of state.llmModels) {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = escapeGtkText(m.label);
        llmSel.appendChild(opt);
      }
      const customLlmOpt = document.createElement("option");
      customLlmOpt.value = "__custom__";
      customLlmOpt.textContent = state.uiLang === "it" ? "Modello LLM personalizzato..." : "Custom LLM Model ID...";
      llmSel.appendChild(customLlmOpt);
      syncSetupLlmSelect(savedLlm);
    }

    const wsLlmSel = document.getElementById("workspace-llm-model");
    if (wsLlmSel) {
      wsLlmSel.innerHTML = "";
      for (const m of state.llmModels) {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = escapeGtkText(m.label);
        wsLlmSel.appendChild(opt);
      }
      const wsCustomOpt = document.createElement("option");
      wsCustomOpt.value = "__custom__";
      wsCustomOpt.textContent =
        state.uiLang === "it" ? "Modello LLM personalizzato..." : "Custom LLM Model ID...";
      wsLlmSel.appendChild(wsCustomOpt);
      setLlmSelectValue(wsLlmSel, savedLlm);
    }

    syncYoutubeCookiesSelects(state.settings.youtube_cookies_browser || "auto");

    const chkClean = document.getElementById("chk-clean-transcript");
    const chkSumm = document.getElementById("chk-summarize-sections");
    const minSecSel = document.getElementById("select-min-section-sec");
    if (chkClean) chkClean.checked = state.settings.default_clean_transcript !== "false";
    if (chkSumm) chkSumm.checked = state.settings.default_summarize_sections !== "false";
    if (minSecSel) {
      setMinSectionSelectValue(minSecSel, state.settings.default_min_section_seconds || 120);
    }
  }

  function formatCustomMinSecOptionLabel(numeric) {
    const mins = (numeric / 60).toFixed(numeric % 60 === 0 ? 0 : 1);
    return state.uiLang === "it"
      ? `Almeno ${mins.replace(".", ",")} min (${numeric}s per sezione)`
      : `At least ${mins} min (${numeric}s per section)`;
  }

  function setMinSectionSelectValue(selectEl, rawSeconds) {
    if (!selectEl) return;
    selectEl.querySelectorAll("[data-custom-min-sec]").forEach((opt) => opt.remove());
    const numeric = Math.max(60, Math.min(900, Math.round(Number(rawSeconds) || 120)));
    const strVal = String(numeric);
    const hasPreset = Array.from(selectEl.options).some((opt) => opt.value === strVal);
    if (!hasPreset) {
      const customOpt = document.createElement("option");
      customOpt.value = strVal;
      customOpt.setAttribute("data-custom-min-sec", "1");
      customOpt.textContent = formatCustomMinSecOptionLabel(numeric);
      selectEl.appendChild(customOpt);
    }
    selectEl.value = strVal;
  }

  function syncYoutubeCookiesSelects(rawVal) {
    const clean = rawVal || "auto";
    for (const selId of ["select-youtube-cookies", "loading-select-youtube-cookies"]) {
      const sel = document.getElementById(selId);
      if (!sel) continue;
      if (Array.from(sel.options).some((o) => o.value === clean)) {
        sel.value = clean;
      } else {
        sel.value = "auto";
      }
    }
  }

  function syncSetupLlmSelect(rawModelId) {
    const llmSel = document.getElementById("select-llm-model");
    if (!llmSel) return;
    const modelId = (rawModelId || "google/gemini-2.5-flash").trim() || "google/gemini-2.5-flash";
    if (state.llmModels.some((m) => m.id === modelId)) {
      llmSel.value = modelId;
    } else {
      llmSel.value = "__custom__";
      const customLlmInp = document.getElementById("input-custom-llm-model");
      if (customLlmInp) {
        customLlmInp.value = modelId;
      }
    }
    updateLlmModelInputVisibility();
  }

  function setLlmSelectValue(selectEl, rawModelId) {
    if (!selectEl) return;
    const modelId = (rawModelId || "google/gemini-2.5-flash").trim() || "google/gemini-2.5-flash";
    const hasPreset = Array.from(selectEl.options).some(
      (opt) =>
        opt.value === modelId &&
        opt.value !== "__custom__" &&
        !opt.hasAttribute("data-custom-llm")
    );
    const existingCustom = selectEl.querySelector("[data-custom-llm]");
    const customSentinel = selectEl.querySelector('option[value="__custom__"]');
    if (hasPreset) {
      if (existingCustom) existingCustom.remove();
    } else if (existingCustom) {
      if (existingCustom.value !== modelId) {
        existingCustom.value = modelId;
        existingCustom.textContent = modelId;
      }
    } else {
      const customOpt = document.createElement("option");
      customOpt.value = modelId;
      customOpt.setAttribute("data-custom-llm", "1");
      customOpt.textContent = modelId;
      if (customSentinel) {
        selectEl.insertBefore(customOpt, customSentinel);
      } else {
        selectEl.appendChild(customOpt);
      }
    }
    if (selectEl.value !== modelId) {
      selectEl.value = modelId;
    }
    selectEl.setAttribute("data-prev-llm", modelId);
  }

  function getSelectedLlmModelId() {
    const sel = document.getElementById("select-llm-model");
    if (!sel) return "google/gemini-2.5-flash";
    if (sel.value === "__custom__") {
      return (document.getElementById("input-custom-llm-model")?.value || "").trim() || "google/gemini-2.5-flash";
    }
    return sel.value || "google/gemini-2.5-flash";
  }

  function updateLlmModelInputVisibility() {
    const sel = document.getElementById("select-llm-model");
    const customInp = document.getElementById("input-custom-llm-model");
    if (!sel || !customInp) return;
    customInp.classList.toggle("hidden", sel.value !== "__custom__");
  }

  function syncSummarizeButtonState(projectId) {
    const isRunning = state.summarizingProjectIds.has(projectId);
    const btn = document.getElementById("btn-rerun-summarize");
    if (btn && state.activeTab === projectId) {
      btn.disabled = isRunning;
      btn.textContent = isRunning ? t("rerun_ai_running") : t("rerun_ai_btn");
    }
  }

  function getSelectedSttModelId() {
    const sel = document.getElementById("select-stt-model");
    if (!sel) return "openai/whisper-large-v3-turbo";
    if (sel.value === "__custom__") {
      return (document.getElementById("input-custom-stt-model")?.value || "").trim() || "openai/whisper-large-v3-turbo";
    }
    return sel.value;
  }

  function updateSttModelDescription() {
    const sel = document.getElementById("select-stt-model");
    const customInp = document.getElementById("input-custom-stt-model");
    const descEl = document.getElementById("stt-model-desc");
    if (!sel || !descEl) return;

    const isCustom = sel.value === "__custom__";
    if (customInp) customInp.classList.toggle("hidden", !isCustom);

    const found = state.sttModels.find((m) => m.id === sel.value);
    if (found) {
      descEl.textContent = state.uiLang === "it" ? found.description_it : found.description_en;
    } else {
      descEl.textContent = "";
    }
    checkParakeetLanguageCompatibility();
  }

  function checkParakeetLanguageCompatibility() {
    const warnEl = document.getElementById("parakeet-lang-warning");
    if (!warnEl) return;
    const modelId = getSelectedSttModelId();
    const langCode = document.getElementById("select-spoken-language")?.value || "it";
    const langSpec = state.spokenLanguages.find((l) => l.code === langCode);
    const showWarn =
      modelId.includes("parakeet") && langSpec && langSpec.supported_by_parakeet_v3 === false;
    warnEl.classList.toggle("hidden", !showWarn);
  }

  function syncSttModelForProvider(providerId) {
    const sttSel = document.getElementById("select-stt-model");
    if (!sttSel || sttSel.value === "__custom__") return;
    if (providerId === "elevenlabs" && sttSel.value !== "elevenlabs/scribe-v2") {
      sttSel.value = "elevenlabs/scribe-v2";
      updateSttModelDescription();
    } else if (
      providerId === "groq" &&
      sttSel.value !== "openai/whisper-large-v3" &&
      sttSel.value !== "openai/whisper-large-v3-turbo"
    ) {
      sttSel.value = "openai/whisper-large-v3-turbo";
      updateSttModelDescription();
    }
  }

  function updateSourceTypeUi() {
    document.querySelectorAll(".source-type-btn").forEach((btn) => {
      const isSelected = btn.getAttribute("data-source-type") === state.sourceType;
      btn.classList.toggle("active", isSelected);
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
    });
    const ytGroup = document.getElementById("source-group-youtube");
    const fileGroup = document.getElementById("source-group-file");
    const fileLabel = document.getElementById("label-local-file");
    const hiddenFileInp = document.getElementById("hidden-browser-file-input");

    if (state.sourceType === "youtube") {
      ytGroup?.classList.remove("hidden");
      fileGroup?.classList.add("hidden");
    } else {
      ytGroup?.classList.add("hidden");
      fileGroup?.classList.remove("hidden");
      if (fileLabel) {
        fileLabel.textContent =
          state.sourceType === "audio" ? t("local_audio_label") : t("local_video_label");
      }
      if (hiddenFileInp) {
        hiddenFileInp.setAttribute(
          "accept",
          state.sourceType === "audio"
            ? "audio/*,.mp3,.wav,.m4a,.flac,.ogg,.opus,.aac"
            : "video/*,.mp4,.mkv,.webm,.mov,.avi,.m4v"
        );
      }
    }
  }

  /* --------------------------------------------------------------------------
     Multi-Tabs Rendering & Tab Switching
     -------------------------------------------------------------------------- */
  function sourceBadgeText(sourceType) {
    if (sourceType === "youtube") return "YT";
    if (sourceType === "video") return "VID";
    return "AUD";
  }

  function getFfmpegInstallHint(platform) {
    if (platform === "macos") return "brew install ffmpeg";
    if (platform === "windows") return "winget install Gyan.FFmpeg";
    return "sudo apt install ffmpeg / sudo dnf install ffmpeg / sudo pacman -S ffmpeg";
  }

  function renderRequirementsBanner() {
    const banner = document.getElementById("requirements-warning-banner");
    const descEl = document.getElementById("requirements-banner-desc");
    if (!banner) return;
    const req = state.requirements || {};
    const missing = [];
    if (req.ffmpeg_ok === false) missing.push("ffmpeg");
    if (req.ffprobe_ok === false) missing.push("ffprobe");
    if (missing.length === 0) {
      banner.classList.add("hidden");
      return;
    }
    if (descEl) {
      const cmdHint = getFfmpegInstallHint(req.platform);
      descEl.innerHTML = `${escapeHtml(t("req_ffmpeg_missing_desc_prefix"))} <code>${escapeHtml(missing.join(", "))}</code>. ${escapeHtml(t("req_ffmpeg_missing_desc_body"))} <code>${escapeHtml(cmdHint)}</code>`;
    }
    banner.classList.remove("hidden");
  }

  async function recheckSystemRequirements(showFeedback = true) {
    try {
      const res = await apiFetch("/api/requirements");
      if (res && res.requirements) {
        state.requirements = res.requirements;
      }
      renderRequirementsBanner();
      const ok = Boolean(state.requirements.ffmpeg_ok && state.requirements.ffprobe_ok);
      if (showFeedback) {
        showToast(ok ? t("toast_ffmpeg_ok") : t("toast_ffmpeg_still_missing"), ok ? "success" : "error");
      }
      return ok;
    } catch (_e) {
      return Boolean(state.requirements.ffmpeg_ok && state.requirements.ffprobe_ok);
    }
  }

  function renderProjectTabs() {
    const listEl = document.getElementById("project-tabs-list");
    const newBtn = document.getElementById("btn-new-lecture-tab");
    const countBadge = document.getElementById("saved-projects-count-badge");
    if (countBadge) countBadge.textContent = String(state.allProjects.length);
    if (!listEl) return;

    let preservedRename = null;
    if (state.renamingProjectId !== null) {
      const existingInp = document.getElementById(`tab-rename-input-${state.renamingProjectId}`);
      if (existingInp) {
        preservedRename = {
          projectId: state.renamingProjectId,
          value: existingInp.value,
          selStart: existingInp.selectionStart,
          selEnd: existingInp.selectionEnd,
          hadFocus: document.activeElement === existingInp,
        };
      }
    }

    const existingById = new Map();
    listEl.querySelectorAll(".project-tab[data-tab-id]").forEach((el) => {
      const tid = Number(el.getAttribute("data-tab-id"));
      if (Number.isFinite(tid)) existingById.set(tid, el);
    });
    const keepIds = new Set(state.openProjects.map((p) => p.id));
    for (const [tid, el] of existingById.entries()) {
      if (!keepIds.has(tid)) el.remove();
    }

    for (let idx = 0; idx < state.openProjects.length; idx++) {
      const proj = state.openProjects[idx];
      const isActive = state.activeTab === proj.id;
      const isRenaming = state.renamingProjectId === proj.id;
      let btn = existingById.get(proj.id);
      if (!btn) {
        btn = document.createElement("div");
        btn.setAttribute("data-tab-id", String(proj.id));
        btn.setAttribute("role", "tab");
        btn.setAttribute("tabindex", "0");
        btn.addEventListener("click", (ev) => {
          if (
            ev.target.closest("[data-close-tab]") ||
            ev.target.closest("[data-edit-tab]") ||
            ev.target.closest("[data-delete-tab]") ||
            ev.target.closest(".project-tab-rename-input")
          ) {
            return;
          }
          if (ev.detail >= 2) {
            if (state.activeTab !== proj.id) {
              switchToTab(proj.id);
            }
            startTabRename(proj.id);
            return;
          }
          if (state.activeTab !== proj.id) {
            switchToTab(proj.id);
          }
        });
        btn.addEventListener("dblclick", (ev) => {
          if (
            ev.target.closest("[data-close-tab]") ||
            ev.target.closest("[data-edit-tab]") ||
            ev.target.closest("[data-delete-tab]") ||
            ev.target.closest(".project-tab-rename-input")
          ) {
            return;
          }
          startTabRename(proj.id);
        });
        btn.addEventListener("keydown", (ev) => {
          if (ev.target.closest(".project-tab-rename-input")) return;
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            if (state.activeTab !== proj.id) {
              switchToTab(proj.id);
            }
          }
        });
      }

      btn.className = `project-tab${isActive ? " active" : ""}${isRenaming ? " is-renaming" : ""}`;
      btn.setAttribute("aria-selected", isActive ? "true" : "false");

      const renderKey = JSON.stringify([
        isActive,
        isRenaming,
        proj.status,
        proj.source_type,
        proj.title,
        state.uiLang,
      ]);

      if (!isRenaming && btn.dataset.renderKey === renderKey) {
        if (listEl.children[idx] !== btn) {
          listEl.insertBefore(btn, listEl.children[idx] || null);
        }
        if (isActive && typeof btn.scrollIntoView === "function") {
          btn.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
        continue;
      }
      btn.dataset.renderKey = renderKey;

      const statusHtml =
        proj.status === "processing"
          ? `<span class="tab-spinner" aria-hidden="true"></span>`
          : `<span class="tab-kind-pill">${escapeHtml(sourceBadgeText(proj.source_type))}</span>`;
      const deleteBtnHtml = `<button type="button" class="tab-delete-btn" data-delete-tab="${proj.id}" title="${escapeGtkText(t("delete_tab_btn_title"))}" aria-label="${escapeGtkText(t("delete_tab_btn_title"))}"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 4h11M5.5 4V2.6c0-.33.27-.6.6-.6h3.8c.33 0 .6.27.6.6V4M4.2 4l.6 9.2c.03.45.4.8.85.8h4.7c.45 0 .82-.35.85-.8L11.8 4M6.8 7v4.2M9.2 7v4.2"/></svg></button>`;
      const closeBtnHtml = `<button type="button" class="tab-close-btn" data-close-tab="${proj.id}" title="${escapeGtkText(t("close_tab_aria"))}" aria-label="${escapeGtkText(t("close_tab_aria"))}">×</button>`;

      if (isRenaming) {
        btn.innerHTML = `
          ${statusHtml}
          <input
            type="text"
            class="project-tab-rename-input"
            id="tab-rename-input-${proj.id}"
            aria-label="${escapeGtkText(t("rename_tab_input_aria"))}"
          />
          ${isActive ? deleteBtnHtml : ""}
          ${closeBtnHtml}
        `;

        const inp = btn.querySelector(`#tab-rename-input-${proj.id}`);
        if (inp) {
          inp.value =
            preservedRename && preservedRename.projectId === proj.id
              ? preservedRename.value
              : proj.title;

          let settled = false;
          const finishSave = () => {
            if (settled) return;
            settled = true;
            commitTabRename(proj.id, inp.value);
          };
          const finishCancel = () => {
            if (settled) return;
            settled = true;
            cancelTabRename();
          };

          inp.addEventListener("click", (ev) => ev.stopPropagation());
          inp.addEventListener("dblclick", (ev) => ev.stopPropagation());
          inp.addEventListener("keydown", (ev) => {
            ev.stopPropagation();
            if (ev.key === "Enter") {
              ev.preventDefault();
              finishSave();
            } else if (ev.key === "Escape") {
              ev.preventDefault();
              finishCancel();
            }
          });
          inp.addEventListener("blur", () => {
            finishSave();
          });

          setTimeout(() => {
            if (!inp.isConnected) return;
            if (preservedRename && preservedRename.projectId === proj.id) {
              if (preservedRename.hadFocus) {
                inp.focus();
                if (
                  typeof preservedRename.selStart === "number" &&
                  typeof preservedRename.selEnd === "number"
                ) {
                  inp.setSelectionRange(preservedRename.selStart, preservedRename.selEnd);
                }
              }
            } else {
              inp.focus();
              inp.select();
            }
          }, 0);
        }
      } else {
        const activeTabActionsHtml = isActive
          ? `<button type="button" class="tab-edit-btn" data-edit-tab="${proj.id}" title="${escapeGtkText(t("rename_tab_btn_title"))}" aria-label="${escapeGtkText(t("rename_tab_btn_title"))}"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5a1.8 1.8 0 0 1 2.5 2.5L5.5 13.5 2 14.5l1-3.5L11.5 2.5z"/></svg></button>${deleteBtnHtml}`
          : "";
        btn.innerHTML = `
          ${statusHtml}
          <span class="project-tab-title" title="${escapeGtkText(proj.title)}">${escapeHtml(proj.title)}</span>
          ${activeTabActionsHtml}
          ${closeBtnHtml}
        `;
      }

      for (const actionSel of ["[data-edit-tab]", "[data-delete-tab]", "[data-close-tab]"]) {
        btn.querySelector(actionSel)?.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
        });
      }
      btn.querySelector("[data-edit-tab]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        startTabRename(proj.id);
      });
      btn.querySelector("[data-delete-tab]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (state.renamingProjectId === proj.id) {
          state.renamingProjectId = null;
          renderProjectTabs();
        }
        deleteProjectPermanently(proj.id);
      });
      btn.querySelector("[data-close-tab]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (state.renamingProjectId === proj.id) {
          state.renamingProjectId = null;
        }
        closeProjectTab(proj.id);
      });

      if (listEl.children[idx] !== btn) {
        listEl.insertBefore(btn, listEl.children[idx] || null);
      }
      if (isActive && typeof btn.scrollIntoView === "function") {
        btn.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }

    newBtn?.classList.toggle("active", state.activeTab === "new");
  }

  function getActiveMediaElement() {
    const bundle = typeof state.activeTab === "number" ? state.projectBundles.get(state.activeTab) : null;
    if (!bundle) return null;
    return bundle.project.media_kind === "video"
      ? document.getElementById("lecture-video")
      : document.getElementById("lecture-audio");
  }

  function pauseAndSaveCurrentPlayer() {
    const prevId = state.loadedMediaProjectId;
    const videoEl = document.getElementById("lecture-video");
    const audioEl = document.getElementById("lecture-audio");

    for (const el of [videoEl, audioEl]) {
      if (el && !el.paused) {
        el.pause();
      }
    }

    if (typeof prevId === "number") {
      const bundle = state.projectBundles.get(prevId);
      const activeEl =
        bundle?.project.media_kind === "video" ? videoEl : audioEl;
      if (
        activeEl &&
        activeEl.readyState >= 1 &&
        Number.isFinite(activeEl.currentTime) &&
        activeEl.currentTime >= 0
      ) {
        const pos = activeEl.currentTime;
        state.tabPlaybackTime.set(prevId, pos);
        apiFetch(`/api/projects/${prevId}`, {
          method: "PUT",
          body: JSON.stringify({ last_playback_sec: pos }),
        }).catch(() => {});
      }
    }
  }

  let editorSessionSeq = 0;

  async function switchToTab(target) {
    const switchingTabs = state.activeTab !== target;
    if (switchingTabs) {
      if (typeof state.activeTab === "number") {
        closeAndSaveActiveEditor(state.activeTab);
      }
      pauseAndSaveCurrentPlayer();
      state.editingSentenceId = null;
      state.editingSectionId = null;
      state.justCreatedSentenceId = null;
      state.justCreatedSentencePrevEndSec = null;
      state.justCreatedSectionId = null;
      state.renamingProjectId = null;
      state.editorSessionId = ++editorSessionSeq;
      state.activeSentenceId = null;
      state.activeSectionId = null;
    }
    state.activeTab = target;
    renderProjectTabs();

    if (target === "new") {
      showViewportSection("setup");
      return;
    }

    if (state.projectBundles.has(target)) {
      renderCurrentProjectView();
    }
    await fetchProjectBundle(target);
    if (state.activeTab === target) {
      renderCurrentProjectView();
    }
  }

  let editSaveGeneration = 0;
  const latestSentenceSaveGen = new Map();
  const latestSectionSaveGen = new Map();
  const unconfirmedSentenceBaseline = new Map();
  const unconfirmedSectionBaseline = new Map();
  const itemSaveChain = new Map();
  const inFlightEditSavePayloads = new Map();
  const inFlightEditSavePromises = new Map();
  const pendingEditSaves = new Set();
  const activeBlockMutations = new Set();

  async function flushPendingEditSaves(excludeTask = null) {
    while (true) {
      const snapshot = Array.from(pendingEditSaves).filter((p) => p !== excludeTask);
      if (snapshot.length === 0) break;
      await Promise.allSettled(snapshot);
    }
  }

  async function runExclusiveBlockMutation(projectId, triggerBtn, mutationFn) {
    if (activeBlockMutations.has(projectId)) return;
    activeBlockMutations.add(projectId);
    if (triggerBtn) triggerBtn.disabled = true;
    let opPromise;
    opPromise = (async () => {
      await flushPendingEditSaves(opPromise);
      return await mutationFn();
    })();
    pendingEditSaves.add(opPromise);
    try {
      return await opPromise;
    } finally {
      pendingEditSaves.delete(opPromise);
      activeBlockMutations.delete(projectId);
      if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
    }
  }

  function eventTargetElement(ev) {
    if (!ev || !ev.target) return null;
    if (ev.target instanceof Element) return ev.target;
    return ev.target.parentElement instanceof Element ? ev.target.parentElement : null;
  }

  function isSentenceVisibleUnderSearch(projectId, sentence, activeSearch = null) {
    if (!sentence) return false;
    const rawSearch =
      activeSearch !== null ? activeSearch : state.tabSearchQuery.get(projectId) || "";
    if (!rawSearch.trim()) return true;
    const pinnedSet = state.tabSearchPinnedIds.get(projectId);
    return (
      matchesCaseInsensitiveSearch(sentence.text, rawSearch) ||
      state.editingSentenceId === sentence.id ||
      Boolean(pinnedSet && pinnedSet.has(sentence.id))
    );
  }

  function isSectionVisibleUnderSearch(projectId, section, activeSearch = null) {
    if (!section) return false;
    const rawSearch =
      activeSearch !== null ? activeSearch : state.tabSummarySearchQuery.get(projectId) || "";
    if (!rawSearch.trim()) return true;
    const pinnedSet = state.tabSummarySearchPinnedIds.get(projectId);
    return (
      matchesSectionSearch(section, rawSearch) ||
      state.editingSectionId === section.id ||
      Boolean(pinnedSet && pinnedSet.has(section.id))
    );
  }

  function pinSentenceForActiveSearch(projectId, sentenceId) {
    const q = (state.tabSearchQuery.get(projectId) || "").trim();
    if (!q || typeof sentenceId !== "number") return;
    let pinned = state.tabSearchPinnedIds.get(projectId);
    if (!pinned) {
      pinned = new Set();
      state.tabSearchPinnedIds.set(projectId, pinned);
    }
    pinned.add(sentenceId);
  }

  function pinSectionForActiveSearch(projectId, sectionId) {
    const q = (state.tabSummarySearchQuery.get(projectId) || "").trim();
    if (!q || typeof sectionId !== "number") return;
    let pinned = state.tabSummarySearchPinnedIds.get(projectId);
    if (!pinned) {
      pinned = new Set();
      state.tabSummarySearchPinnedIds.set(projectId, pinned);
    }
    pinned.add(sectionId);
  }

  function syncPaneSearchBarsUi(projectId) {
    const hasPid = typeof projectId === "number";
    const transcriptQuery = hasPid ? state.tabSearchQuery.get(projectId) || "" : "";
    const transcriptOpen = hasPid
      ? Boolean(state.tabSearchOpen.get(projectId) || transcriptQuery.length > 0)
      : false;
    const summaryQuery = hasPid ? state.tabSummarySearchQuery.get(projectId) || "" : "";
    const summaryOpen = hasPid
      ? Boolean(state.tabSummarySearchOpen.get(projectId) || summaryQuery.length > 0)
      : false;

    const transcriptToolbar = document.getElementById("transcript-search-toolbar");
    const transcriptBtn = document.getElementById("btn-toggle-transcript-search");
    const transcriptInp = document.getElementById("input-transcript-search");
    transcriptToolbar?.classList.toggle("hidden", !transcriptOpen);
    if (transcriptBtn) {
      transcriptBtn.setAttribute("aria-expanded", transcriptOpen ? "true" : "false");
      transcriptBtn.classList.toggle("is-active", transcriptOpen);
      transcriptBtn.classList.toggle("has-query", transcriptQuery.trim().length > 0);
    }
    if (transcriptInp && transcriptInp.value !== transcriptQuery) {
      transcriptInp.value = transcriptQuery;
    }

    const summaryToolbar = document.getElementById("summary-search-toolbar");
    const summaryBtn = document.getElementById("btn-toggle-summary-search");
    const summaryInp = document.getElementById("input-summary-search");
    summaryToolbar?.classList.toggle("hidden", !summaryOpen);
    if (summaryBtn) {
      summaryBtn.setAttribute("aria-expanded", summaryOpen ? "true" : "false");
      summaryBtn.classList.toggle("is-active", summaryOpen);
      summaryBtn.classList.toggle("has-query", summaryQuery.trim().length > 0);
    }
    if (summaryInp && summaryInp.value !== summaryQuery) {
      summaryInp.value = summaryQuery;
    }
  }

  function togglePaneSearchBar(pane, forceOpen = undefined, restoreToggleFocus = false) {
    if (typeof state.activeTab !== "number") return;
    const projectId = state.activeTab;
    const bundle = state.projectBundles.get(projectId);

    if (pane === "summary") {
      const curQuery = state.tabSummarySearchQuery.get(projectId) || "";
      const curOpen = Boolean(state.tabSummarySearchOpen.get(projectId) || curQuery.length > 0);
      const nextOpen = typeof forceOpen === "boolean" ? forceOpen : !curOpen;
      state.tabSummarySearchOpen.set(projectId, nextOpen);
      if (!nextOpen) {
        const hadFilter = curQuery.trim().length > 0;
        state.tabSummarySearchQuery.delete(projectId);
        state.tabSummarySearchPinnedIds.delete(projectId);
        syncPaneSearchBarsUi(projectId);
        if (hadFilter && bundle) {
          renderSummaryList(bundle);
          syncPlaybackHighlights(false);
        }
        if (restoreToggleFocus) {
          document.getElementById("btn-toggle-summary-search")?.focus();
        }
      } else {
        syncPaneSearchBarsUi(projectId);
        const inp = document.getElementById("input-summary-search");
        if (inp) {
          inp.focus();
          inp.select();
        }
      }
      return;
    }

    const curQuery = state.tabSearchQuery.get(projectId) || "";
    const curOpen = Boolean(state.tabSearchOpen.get(projectId) || curQuery.length > 0);
    const nextOpen = typeof forceOpen === "boolean" ? forceOpen : !curOpen;
    state.tabSearchOpen.set(projectId, nextOpen);
    if (!nextOpen) {
      const hadFilter = curQuery.trim().length > 0;
      state.tabSearchQuery.delete(projectId);
      state.tabSearchPinnedIds.delete(projectId);
      syncPaneSearchBarsUi(projectId);
      if (hadFilter && bundle) {
        renderTranscriptList(bundle);
        syncPlaybackHighlights(false);
      }
      if (restoreToggleFocus) {
        document.getElementById("btn-toggle-transcript-search")?.focus();
      }
    } else {
      syncPaneSearchBarsUi(projectId);
      const inp = document.getElementById("input-transcript-search");
      if (inp) {
        inp.focus();
        inp.select();
      }
    }
  }

  async function fetchProjectBundle(projectId) {
    await flushPendingEditSaves();
    const bundle = await apiFetch(`/api/projects/${projectId}`);
    state.projectBundles.set(projectId, bundle);
    // Sync project summary inside openProjects & allProjects
    const p = bundle.project;
    const idxOpen = state.openProjects.findIndex((x) => x.id === projectId);
    if (idxOpen >= 0) state.openProjects[idxOpen] = p;
    else if (p.tab_open) state.openProjects.push(p);

    const idxAll = state.allProjects.findIndex((x) => x.id === projectId);
    if (idxAll >= 0) state.allProjects[idxAll] = p;
    else state.allProjects.push(p);

    renderProjectTabs();
    return bundle;
  }

  async function closeProjectTab(projectId) {
    if (state.activeTab === projectId) {
      closeAndSaveActiveEditor(projectId);
      pauseAndSaveCurrentPlayer();
    }
    await flushPendingEditSaves();
    try {
      await apiFetch(`/api/projects/${projectId}`, {
        method: "PUT",
        body: JSON.stringify({ tab_open: false }),
      });
      state.openProjects = state.openProjects.filter((p) => p.id !== projectId);
      const inAll = state.allProjects.find((p) => p.id === projectId);
      if (inAll) inAll.tab_open = false;
      state.tabSearchQuery.delete(projectId);
      state.tabSearchOpen.delete(projectId);
      state.tabSearchPinnedIds.delete(projectId);
      state.tabSummarySearchQuery.delete(projectId);
      state.tabSummarySearchOpen.delete(projectId);
      state.tabSummarySearchPinnedIds.delete(projectId);

      if (state.activeTab === projectId) {
        const nextTab = state.openProjects.length > 0
          ? state.openProjects[state.openProjects.length - 1].id
          : "new";
        await switchToTab(nextTab);
      } else {
        renderProjectTabs();
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function showViewportSection(which) {
    document.getElementById("view-setup")?.classList.toggle("hidden", which !== "setup");
    document.getElementById("view-loading")?.classList.toggle("hidden", which !== "loading");
    document.getElementById("view-workspace")?.classList.toggle("hidden", which !== "workspace");
  }

  /* --------------------------------------------------------------------------
     Loading Screen & Workspace Rendering
     -------------------------------------------------------------------------- */
  function findModelLabel(modelId) {
    const found = state.sttModels.find((m) => m.id === modelId);
    return found ? found.label : modelId;
  }

  function renderCurrentProjectView() {
    if (typeof state.activeTab !== "number") {
      showViewportSection("setup");
      return;
    }
    const bundle = state.projectBundles.get(state.activeTab);
    if (!bundle) return;
    const proj = bundle.project;

    if (proj.status === "ready") {
      showViewportSection("workspace");
      renderWorkspace(bundle);
    } else {
      showViewportSection("loading");
      renderLoadingOrError(proj);
    }
  }

  function renderLoadingOrError(proj) {
    document.getElementById("loading-project-title").textContent = proj.title;
    document.getElementById("loading-model-badge").textContent = findModelLabel(proj.stt_model);
    document.getElementById("loading-lang-badge").textContent = proj.spoken_language.toUpperCase();

    const isProcessing = proj.status === "processing";
    document.getElementById("loading-spinner-ring")?.classList.toggle("hidden", !isProcessing);
    document.getElementById("loading-progress-track")?.classList.toggle("hidden", !isProcessing);
    document.getElementById("loading-status-heading").textContent = isProcessing
      ? t("loading_heading")
      : t("error_heading");
    document.getElementById("loading-status-detail").textContent = proj.status_message || "";

    const fill = document.getElementById("loading-progress-fill");
    if (fill) fill.style.width = `${Math.max(5, Math.min(100, proj.progress_pct || 5))}%`;

    const stageOrder = ["downloading", "extracting_audio", "transcribing", "summarizing"];
    const normalizedStage = proj.stage === "cleaning" ? "summarizing" : proj.stage;
    const activeIdx = stageOrder.indexOf(normalizedStage);

    document.querySelectorAll("#pipeline-steps-list .pipeline-step").forEach((li, idx) => {
      li.classList.remove("active", "done");
      if (isProcessing) {
        if (idx < activeIdx) li.classList.add("done");
        else if (idx === activeIdx || (activeIdx < 0 && idx === 0)) li.classList.add("active");
      }
    });

    const errBox = document.getElementById("loading-error-box");
    if (errBox) {
      const hasErr = !isProcessing && Boolean(proj.error_message);
      errBox.classList.toggle("hidden", !hasErr);
      errBox.textContent = proj.error_message || "";
    }

    const ytRetryRow = document.getElementById("loading-youtube-retry-row");
    if (ytRetryRow) {
      const showYtCookies = !isProcessing && proj.source_type === "youtube";
      ytRetryRow.classList.toggle("hidden", !showYtCookies);
      if (showYtCookies) {
        syncYoutubeCookiesSelects(state.settings.youtube_cookies_browser || "auto");
      }
    }

    document.getElementById("btn-cancel-processing")?.classList.toggle("hidden", !isProcessing);
    document.getElementById("btn-retry-processing")?.classList.toggle("hidden", isProcessing);
    document.getElementById("btn-delete-failed-project")?.classList.toggle("hidden", isProcessing);
  }

  function updateWorkspaceCounts(bundle) {
    if (!bundle) return;
    const sLen = Array.isArray(bundle.sentences) ? bundle.sentences.length : 0;
    const secLen = Array.isArray(bundle.sections) ? bundle.sections.length : 0;
    if (bundle.project) {
      bundle.project.sentence_count = sLen;
      bundle.project.section_count = secLen;
    }
    const metaCounts = document.getElementById("meta-val-counts");
    if (metaCounts) metaCounts.textContent = `${sLen} / ${secLen}`;
    const trBadge = document.getElementById("transcript-count-badge");
    if (trBadge) trBadge.textContent = String(sLen);
    const sumBadge = document.getElementById("summary-count-badge");
    if (sumBadge) sumBadge.textContent = String(secLen);
  }

  /* --------------------------------------------------------------------------
     Resizable & Snap-Collapsible 3-Column Workspace Layout
     -------------------------------------------------------------------------- */
  function makeDefaultTabColumns(hasSummary) {
    return {
      player: true,
      transcript: true,
      summary: hasSummary,
      userToggledSummary: false,
      weights: { ...state.defaultColumnWeights },
      savedShares: { ...state.defaultColumnWeights },
      absorbedBy: { player: null, transcript: null, summary: null },
    };
  }

  function restoreAbsorbedWeightOnOpen(cols, colId) {
    const absorber = cols.absorbedBy?.[colId];
    if (absorber && cols[absorber]) {
      const desired = Math.max(
        8,
        Number(cols.savedShares?.[colId]) || state.defaultColumnWeights[colId] || 32
      );
      const absorberCur = Number(cols.weights[absorber]) || 32;
      const giveBack = Math.min(desired, Math.max(0, absorberCur - 8));
      if (giveBack >= 6) {
        cols.weights[absorber] = absorberCur - giveBack;
        cols.weights[colId] = giveBack;
      }
    }
    if (cols.absorbedBy) {
      cols.absorbedBy[colId] = null;
    }
    if (!cols.weights[colId] || cols.weights[colId] < 8) {
      cols.weights[colId] =
        Number(cols.savedShares?.[colId]) || state.defaultColumnWeights[colId] || 32;
    }
  }

  function getOrInitTabColumns(bundle) {
    const hasSummary = Boolean(Array.isArray(bundle?.sections) && bundle.sections.length > 0);
    const projectId = bundle?.project?.id;
    if (typeof projectId !== "number") {
      return makeDefaultTabColumns(hasSummary);
    }
    if (!state.tabColumns.has(projectId)) {
      state.tabColumns.set(projectId, makeDefaultTabColumns(hasSummary));
    } else {
      const existing = state.tabColumns.get(projectId);
      if (!existing.weights) existing.weights = { ...state.defaultColumnWeights };
      if (!existing.savedShares) existing.savedShares = { ...state.defaultColumnWeights };
      if (!existing.absorbedBy) {
        existing.absorbedBy = { player: null, transcript: null, summary: null };
      }
      if (!existing.userToggledSummary) {
        if (hasSummary && !existing.summary) {
          existing.summary = true;
          restoreAbsorbedWeightOnOpen(existing, "summary");
        } else {
          existing.summary = hasSummary;
        }
      }
    }
    return state.tabColumns.get(projectId);
  }

  function applyWorkspaceColumnLayout(projectId = state.activeTab) {
    const bundle = typeof projectId === "number" ? state.projectBundles.get(projectId) : null;
    const cols = getOrInitTabColumns(bundle);
    const tabWeights = cols.weights || state.defaultColumnWeights;
    state.columnWeights = tabWeights;

    const colEls = {
      player: document.getElementById("workspace-col-player"),
      transcript: document.getElementById("workspace-col-transcript"),
      summary: document.getElementById("workspace-col-summary"),
    };
    const barEls = {
      player: document.getElementById("workspace-collapsed-player"),
      transcript: document.getElementById("workspace-collapsed-transcript"),
      summary: document.getElementById("workspace-collapsed-summary"),
    };

    for (const colId of ["player", "transcript", "summary"]) {
      const el = colEls[colId];
      const barEl = barEls[colId];
      const isOpen = Boolean(cols[colId]);
      if (el) {
        el.classList.toggle("hidden", !isOpen);
        el.classList.remove("is-near-snap");
        if (isOpen) {
          const w = Math.max(5, Number(tabWeights[colId]) || 32);
          el.style.flex = `${w.toFixed(4)} 1 0px`;
        } else {
          el.style.flex = "";
        }
      }
      if (barEl) {
        barEl.classList.toggle("hidden", isOpen);
        barEl.setAttribute("aria-expanded", isOpen ? "true" : "false");
      }
    }

    const allClosed = !cols.player && !cols.transcript && !cols.summary;

    // Configure collapsed vertical handle bars (pull direction & clean spacing)
    if (barEls.player && !cols.player) {
      barEls.player.setAttribute("data-expand-dir", "right");
      barEls.player.classList.remove("gap-left");
      barEls.player.classList.add("gap-right");
    }
    if (barEls.transcript && !cols.transcript) {
      const dir =
        cols.player && cols.summary
          ? "both"
          : cols.player && !cols.summary
            ? "left"
            : "right";
      barEls.transcript.setAttribute("data-expand-dir", dir);
      barEls.transcript.classList.toggle("gap-left", Boolean(cols.player));
      barEls.transcript.classList.add("gap-right");
    }
    if (barEls.summary && !cols.summary) {
      const dir = !cols.player && !cols.transcript ? "right" : "left";
      barEls.summary.setAttribute("data-expand-dir", dir);
      barEls.summary.classList.toggle("gap-left", Boolean(cols.transcript));
      barEls.summary.classList.toggle("gap-right", allClosed);
    }

    // Configure vertical splitters between adjacent open columns
    const resizer1 = document.getElementById("workspace-resizer-1");
    const resizer2 = document.getElementById("workspace-resizer-2");
    if (resizer1) {
      const showR1 = Boolean(cols.player && cols.transcript);
      resizer1.classList.toggle("hidden", !showR1);
      if (showR1) {
        resizer1.dataset.leftCol = "player";
        resizer1.dataset.rightCol = "transcript";
        const lw = Number(tabWeights.player) || 36;
        const rw = Number(tabWeights.transcript) || 32;
        resizer1.setAttribute("aria-valuemin", "0");
        resizer1.setAttribute("aria-valuemax", "100");
        resizer1.setAttribute("aria-valuenow", String(Math.round((lw / (lw + rw)) * 100)));
      }
    }
    if (resizer2) {
      const showR2 = Boolean(cols.transcript && cols.summary);
      resizer2.classList.toggle("hidden", !showR2);
      if (showR2) {
        resizer2.dataset.leftCol = "transcript";
        resizer2.dataset.rightCol = "summary";
        const lw = Number(tabWeights.transcript) || 32;
        const rw = Number(tabWeights.summary) || 32;
        resizer2.setAttribute("aria-valuemin", "0");
        resizer2.setAttribute("aria-valuemax", "100");
        resizer2.setAttribute("aria-valuenow", String(Math.round((lw / (lw + rw)) * 100)));
      }
    }

    document.getElementById("workspace-all-closed-state")?.classList.toggle("hidden", !allClosed);

    // Sync View Mode buttons in metadata card
    const derivedMode =
      cols.transcript && cols.summary
        ? "split"
        : cols.transcript && !cols.summary
          ? "transcript"
          : !cols.transcript && cols.summary
            ? "summary"
            : "custom";
    state.viewMode = derivedMode;
    document.getElementById("view-workspace")?.setAttribute("data-view-mode", derivedMode);
    document.querySelectorAll("[data-layout-mode]").forEach((b) => {
      b.classList.toggle("active", b.getAttribute("data-layout-mode") === derivedMode);
    });
  }

  function setWorkspaceColumnOpen(colId, isOpen, projectId = state.activeTab) {
    if (!["player", "transcript", "summary"].includes(colId)) return;
    const bundle = typeof projectId === "number" ? state.projectBundles.get(projectId) : null;
    const cols = getOrInitTabColumns(bundle);
    const wasOpen = Boolean(cols[colId]);
    const nextOpen = Boolean(isOpen);
    cols[colId] = nextOpen;
    if (colId === "summary") {
      cols.userToggledSummary = true;
    }
    if (nextOpen && !wasOpen) {
      restoreAbsorbedWeightOnOpen(cols, colId);
    }
    applyWorkspaceColumnLayout(projectId);
  }

  function toggleWorkspaceColumn(colId, projectId = state.activeTab) {
    const bundle = typeof projectId === "number" ? state.projectBundles.get(projectId) : null;
    const cols = getOrInitTabColumns(bundle);
    setWorkspaceColumnOpen(colId, !cols[colId], projectId);
  }

  function resetWorkspaceColumnLayout(projectId = state.activeTab) {
    const bundle = typeof projectId === "number" ? state.projectBundles.get(projectId) : null;
    const hasSummary = Boolean(Array.isArray(bundle?.sections) && bundle.sections.length > 0);
    if (typeof projectId === "number") {
      state.tabColumns.set(projectId, makeDefaultTabColumns(hasSummary));
    }
    state.columnWeights = { ...state.defaultColumnWeights };
    applyWorkspaceColumnLayout(projectId);
  }

  function nudgeResizerByDelta(resizerEl, deltaPx) {
    if (!resizerEl || typeof state.activeTab !== "number") return;
    const leftCol = resizerEl.dataset.leftCol;
    const rightCol = resizerEl.dataset.rightCol;
    if (!leftCol || !rightCol) return;
    const leftEl = document.getElementById(`workspace-col-${leftCol}`);
    const rightEl = document.getElementById(`workspace-col-${rightCol}`);
    if (!leftEl || !rightEl || leftEl.classList.contains("hidden") || rightEl.classList.contains("hidden")) {
      return;
    }
    const bundle = state.projectBundles.get(state.activeTab);
    const cols = getOrInitTabColumns(bundle);
    const tabWeights = cols.weights;

    const startLeftPx = leftEl.getBoundingClientRect().width;
    const startRightPx = rightEl.getBoundingClientRect().width;
    const thirdCol = ["player", "transcript", "summary"].find((c) => c !== leftCol && c !== rightCol);
    const thirdEl = thirdCol ? document.getElementById(`workspace-col-${thirdCol}`) : null;
    const thirdOpen = Boolean(thirdEl && !thirdEl.classList.contains("hidden"));
    const thirdPx = thirdOpen ? thirdEl.getBoundingClientRect().width : 0;
    const thirdWeight = thirdOpen ? Number(tabWeights[thirdCol]) || 32 : 0;
    const pairWeightBudget =
      thirdPx > 0 ? ((startLeftPx + startRightPx) / thirdPx) * thirdWeight : 100;

    const savedLeftWeight = Number(tabWeights[leftCol]) || 32;
    const savedRightWeight = Number(tabWeights[rightCol]) || 32;

    const step = computeColumnResizeStep({
      startLeftPx,
      startRightPx,
      dx: deltaPx,
    });

    if (step.snappedSide === "left") {
      cols[leftCol] = false;
      if (leftCol === "summary") cols.userToggledSummary = true;
      cols.savedShares[leftCol] = savedLeftWeight;
      cols.absorbedBy[leftCol] = rightCol;
      tabWeights[leftCol] = savedLeftWeight;
      tabWeights[rightCol] = pairWeightBudget;
    } else if (step.snappedSide === "right") {
      cols[rightCol] = false;
      if (rightCol === "summary") cols.userToggledSummary = true;
      cols.savedShares[rightCol] = savedRightWeight;
      cols.absorbedBy[rightCol] = leftCol;
      tabWeights[rightCol] = savedRightWeight;
      tabWeights[leftCol] = pairWeightBudget;
    } else {
      const pairTotal = Math.max(1, step.leftPx + step.rightPx);
      cols.absorbedBy[leftCol] = null;
      cols.absorbedBy[rightCol] = null;
      tabWeights[leftCol] = Math.max(6, (step.leftPx / pairTotal) * pairWeightBudget);
      tabWeights[rightCol] = Math.max(6, (step.rightPx / pairTotal) * pairWeightBudget);
      cols.savedShares[leftCol] = tabWeights[leftCol];
      cols.savedShares[rightCol] = tabWeights[rightCol];
    }
    applyWorkspaceColumnLayout(state.activeTab);
  }

  function bindColumnResizerEvents() {
    document.querySelectorAll(".column-resizer").forEach((resizerEl) => {
      resizerEl.addEventListener("dblclick", (ev) => {
        ev.preventDefault();
        if (typeof state.activeTab !== "number") return;
        const leftCol = resizerEl.dataset.leftCol;
        const rightCol = resizerEl.dataset.rightCol;
        if (!leftCol || !rightCol) return;
        const cols = getOrInitTabColumns(state.projectBundles.get(state.activeTab));
        const tabWeights = cols.weights;
        const sumW =
          (Number(tabWeights[leftCol]) || 32) +
          (Number(tabWeights[rightCol]) || 32);
        const defL = state.defaultColumnWeights[leftCol] || 32;
        const defR = state.defaultColumnWeights[rightCol] || 32;
        cols.absorbedBy[leftCol] = null;
        cols.absorbedBy[rightCol] = null;
        tabWeights[leftCol] = (defL / (defL + defR)) * sumW;
        tabWeights[rightCol] = (defR / (defL + defR)) * sumW;
        cols.savedShares[leftCol] = tabWeights[leftCol];
        cols.savedShares[rightCol] = tabWeights[rightCol];
        applyWorkspaceColumnLayout(state.activeTab);
      });

      resizerEl.addEventListener("keydown", (ev) => {
        const stepPx = ev.shiftKey ? 72 : 28;
        if (ev.key === "ArrowLeft") {
          ev.preventDefault();
          nudgeResizerByDelta(resizerEl, -stepPx);
        } else if (ev.key === "ArrowRight") {
          ev.preventDefault();
          nudgeResizerByDelta(resizerEl, stepPx);
        } else if (ev.key === "Home") {
          ev.preventDefault();
          resetWorkspaceColumnLayout(state.activeTab);
        }
      });

      resizerEl.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || typeof state.activeTab !== "number") return;
        const projectId = state.activeTab;
        const leftCol = resizerEl.dataset.leftCol;
        const rightCol = resizerEl.dataset.rightCol;
        if (!leftCol || !rightCol) return;

        const leftEl = document.getElementById(`workspace-col-${leftCol}`);
        const rightEl = document.getElementById(`workspace-col-${rightCol}`);
        if (
          !leftEl ||
          !rightEl ||
          leftEl.classList.contains("hidden") ||
          rightEl.classList.contains("hidden")
        ) {
          return;
        }

        ev.preventDefault();
        const pointerId = ev.pointerId;
        try {
          if (typeof pointerId === "number") {
            document.documentElement.setPointerCapture(pointerId);
          }
        } catch (_e) {}

        const initCols = getOrInitTabColumns(state.projectBundles.get(projectId));
        const startX = ev.clientX;
        const startLeftPx = leftEl.getBoundingClientRect().width;
        const startRightPx = rightEl.getBoundingClientRect().width;

        const thirdCol = ["player", "transcript", "summary"].find(
          (c) => c !== leftCol && c !== rightCol
        );
        const thirdEl = thirdCol ? document.getElementById(`workspace-col-${thirdCol}`) : null;
        const thirdOpen = Boolean(thirdEl && !thirdEl.classList.contains("hidden"));
        const thirdPx = thirdOpen ? thirdEl.getBoundingClientRect().width : 0;
        const thirdWeight = thirdOpen ? Number(initCols.weights[thirdCol]) || 32 : 0;
        const pairWeightBudget =
          thirdPx > 0 ? ((startLeftPx + startRightPx) / thirdPx) * thirdWeight : 100;

        const savedLeftWeight = Number(initCols.weights[leftCol]) || 32;
        const savedRightWeight = Number(initCols.weights[rightCol]) || 32;
        let snappedSide = null;

        document.body.classList.add("is-resizing-columns");
        resizerEl.classList.add("is-dragging");

        const onMove = (moveEv) => {
          if (state.activeTab !== projectId) return;
          const bundle = state.projectBundles.get(projectId);
          const cols = getOrInitTabColumns(bundle);
          const tabWeights = cols.weights;
          const step = computeColumnResizeStep({
            startLeftPx,
            startRightPx,
            dx: moveEv.clientX - startX,
            prevSnappedSide: snappedSide,
          });
          snappedSide = step.snappedSide;

          if (step.snappedSide === "left") {
            cols[leftCol] = false;
            cols[rightCol] = true;
            if (leftCol === "summary") cols.userToggledSummary = true;
            cols.savedShares[leftCol] = savedLeftWeight;
            cols.absorbedBy[leftCol] = rightCol;
            cols.absorbedBy[rightCol] = null;
            tabWeights[leftCol] = savedLeftWeight;
            tabWeights[rightCol] = pairWeightBudget;
          } else if (step.snappedSide === "right") {
            cols[leftCol] = true;
            cols[rightCol] = false;
            if (rightCol === "summary") cols.userToggledSummary = true;
            cols.savedShares[rightCol] = savedRightWeight;
            cols.absorbedBy[rightCol] = leftCol;
            cols.absorbedBy[leftCol] = null;
            tabWeights[rightCol] = savedRightWeight;
            tabWeights[leftCol] = pairWeightBudget;
          } else {
            cols[leftCol] = true;
            cols[rightCol] = true;
            if (leftCol === "summary" || rightCol === "summary") {
              cols.userToggledSummary = true;
            }
            const pairTotal = Math.max(1, step.leftPx + step.rightPx);
            cols.absorbedBy[leftCol] = null;
            cols.absorbedBy[rightCol] = null;
            tabWeights[leftCol] = Math.max(
              6,
              (step.leftPx / pairTotal) * pairWeightBudget
            );
            tabWeights[rightCol] = Math.max(
              6,
              (step.rightPx / pairTotal) * pairWeightBudget
            );
            cols.savedShares[leftCol] = tabWeights[leftCol];
            cols.savedShares[rightCol] = tabWeights[rightCol];
          }

          applyWorkspaceColumnLayout(projectId);
          resizerEl.classList.add("is-dragging");
          resizerEl.classList.toggle("is-near-snap", Boolean(step.nearSnapSide));
          if (step.nearSnapSide === "left") {
            leftEl.classList.add("is-near-snap");
          } else if (step.nearSnapSide === "right") {
            rightEl.classList.add("is-near-snap");
          }
        };

        const finishDrag = () => {
          try {
            if (
              typeof pointerId === "number" &&
              document.documentElement.hasPointerCapture(pointerId)
            ) {
              document.documentElement.releasePointerCapture(pointerId);
            }
          } catch (_e) {}
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", finishDrag);
          window.removeEventListener("pointercancel", finishDrag);
          window.removeEventListener("blur", finishDrag);
          document.body.classList.remove("is-resizing-columns");
          resizerEl.classList.remove("is-dragging", "is-near-snap");
          leftEl.classList.remove("is-near-snap");
          rightEl.classList.remove("is-near-snap");
          if (state.activeTab === projectId) {
            applyWorkspaceColumnLayout(projectId);
          }
        };

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", finishDrag);
        window.addEventListener("pointercancel", finishDrag);
        window.addEventListener("blur", finishDrag);
      });
    });
  }

  function bindCollapsedColumnBarEvents() {
    document.querySelectorAll("[data-collapsed-column]").forEach((barEl) => {
      const targetCol = barEl.getAttribute("data-collapsed-column");
      if (!targetCol || !["player", "transcript", "summary"].includes(targetCol)) return;
      let suppressSameGestureClick = false;

      barEl.addEventListener("click", (ev) => {
        if (suppressSameGestureClick) {
          suppressSameGestureClick = false;
          ev.preventDefault();
          return;
        }
        if (typeof state.activeTab !== "number") return;
        setWorkspaceColumnOpen(targetCol, true, state.activeTab);
      });

      barEl.addEventListener("keydown", (ev) => {
        if (typeof state.activeTab !== "number") return;
        const dir = barEl.getAttribute("data-expand-dir") || "both";
        const isActivateKey =
          ev.key === "Enter" ||
          ev.key === " " ||
          (ev.key === "ArrowRight" && (dir === "right" || dir === "both")) ||
          (ev.key === "ArrowLeft" && (dir === "left" || dir === "both"));
        if (!isActivateKey) return;
        ev.preventDefault();
        setWorkspaceColumnOpen(targetCol, true, state.activeTab);
        const closeBtn = document.querySelector(
          `#workspace-col-${targetCol} [data-close-column="${targetCol}"]`
        );
        closeBtn?.focus();
      });

      barEl.addEventListener("pointerdown", (ev) => {
        suppressSameGestureClick = false;
        if (ev.button !== 0 || typeof state.activeTab !== "number") return;
        if (typeof window.matchMedia === "function" && window.matchMedia("(max-width: 760px)").matches) {
          return;
        }
        const projectId = state.activeTab;
        const initBundle = state.projectBundles.get(projectId);
        const initCols = getOrInitTabColumns(initBundle);
        if (initCols[targetCol]) return;

        ev.preventDefault();
        const pointerId = ev.pointerId;
        const startX = ev.clientX;

        let leftNeighbor = null;
        let rightNeighbor = null;
        let expandSide = "both";
        if (targetCol === "player") {
          rightNeighbor = initCols.transcript
            ? "transcript"
            : initCols.summary
              ? "summary"
              : null;
          expandSide = "right";
        } else if (targetCol === "summary") {
          leftNeighbor = initCols.transcript
            ? "transcript"
            : initCols.player
              ? "player"
              : null;
          expandSide = leftNeighbor ? "left" : "right";
        } else {
          leftNeighbor = initCols.player ? "player" : null;
          rightNeighbor = initCols.summary ? "summary" : null;
          expandSide =
            leftNeighbor && rightNeighbor
              ? "both"
              : leftNeighbor
                ? "left"
                : "right";
        }

        const startPx = { player: 0, transcript: 0, summary: 0 };
        for (const c of ["player", "transcript", "summary"]) {
          const cEl = document.getElementById(`workspace-col-${c}`);
          if (cEl && !cEl.classList.contains("hidden")) {
            startPx[c] = cEl.getBoundingClientRect().width;
          }
        }
        const startWeights = { ...initCols.weights };
        const startSavedShares = { ...initCols.savedShares };
        const startAbsorbedBy = { ...initCols.absorbedBy };
        const startUserToggledSummary = Boolean(initCols.userToggledSummary);

        let didDrag = false;
        let everOpenedInGesture = false;
        let openedNeighborSide = null;
        let lastStep = null;

        const onMove = (moveEv) => {
          if (state.activeTab !== projectId) return;
          const dx = moveEv.clientX - startX;
          if (!didDrag && Math.abs(dx) < 4) return;
          if (!didDrag) {
            didDrag = true;
            try {
              if (typeof pointerId === "number") {
                document.documentElement.setPointerCapture(pointerId);
              }
            } catch (_e) {}
            document.body.classList.add("is-resizing-columns");
            barEl.classList.add("is-dragging");
          }

          const step = computeCollapsedBarExpandStep({
            expandSide,
            dx,
            startLeftNeighborPx: leftNeighbor ? startPx[leftNeighbor] : 0,
            startRightNeighborPx: rightNeighbor ? startPx[rightNeighbor] : 0,
            openedNeighborSide,
          });
          lastStep = step;

          const cols = getOrInitTabColumns(state.projectBundles.get(projectId));
          for (const c of ["player", "transcript", "summary"]) {
            if (c !== targetCol) {
              cols[c] = startPx[c] > 0;
            }
            cols.weights[c] = startWeights[c];
            cols.savedShares[c] = startSavedShares[c];
            cols.absorbedBy[c] = startAbsorbedBy[c];
          }

          if (!step.isOpen) {
            openedNeighborSide = null;
            cols[targetCol] = false;
            cols.userToggledSummary = startUserToggledSummary;
            applyWorkspaceColumnLayout(projectId);
            barEl.classList.add("is-dragging");
            return;
          }

          everOpenedInGesture = true;
          openedNeighborSide = step.activeNeighbor || "none";
          cols[targetCol] = true;
          if (targetCol === "summary") {
            cols.userToggledSummary = true;
          }

          const neighborCol =
            step.activeNeighbor === "left"
              ? leftNeighbor
              : step.activeNeighbor === "right"
                ? rightNeighbor
                : null;

          if (!neighborCol) {
            cols.weights[targetCol] = state.defaultColumnWeights[targetCol] || 34;
            cols.absorbedBy[targetCol] = null;
          } else {
            const otherCol = ["player", "transcript", "summary"].find(
              (c) => c !== targetCol && c !== neighborCol && startPx[c] > 0
            );
            const pairPx = Math.max(1, step.expandedPx + step.neighborPx);
            const pairWeightBudget =
              otherCol && startPx[otherCol] > 0
                ? (pairPx / startPx[otherCol]) * (Number(startWeights[otherCol]) || 32)
                : 100;
            cols.weights[targetCol] = Math.max(
              6,
              (step.expandedPx / pairPx) * pairWeightBudget
            );
            cols.weights[neighborCol] = Math.max(
              6,
              (step.neighborPx / pairPx) * pairWeightBudget
            );
            cols.savedShares[targetCol] = cols.weights[targetCol];
            cols.savedShares[neighborCol] = cols.weights[neighborCol];
            cols.absorbedBy[targetCol] = null;
            cols.absorbedBy[neighborCol] = null;
          }

          applyWorkspaceColumnLayout(projectId);
          if (step.nearSnap) {
            document.getElementById(`workspace-col-${targetCol}`)?.classList.add("is-near-snap");
          }
        };

        const finishDrag = (upEv) => {
          try {
            if (
              typeof pointerId === "number" &&
              document.documentElement.hasPointerCapture(pointerId)
            ) {
              document.documentElement.releasePointerCapture(pointerId);
            }
          } catch (_e) {}
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", finishDrag);
          window.removeEventListener("pointercancel", finishDrag);
          window.removeEventListener("blur", finishDrag);
          document.body.classList.remove("is-resizing-columns");
          barEl.classList.remove("is-dragging");
          document.getElementById(`workspace-col-${targetCol}`)?.classList.remove("is-near-snap");

          if (didDrag) {
            if (
              !everOpenedInGesture &&
              upEv &&
              upEv.type === "pointerup" &&
              lastStep &&
              lastStep.pullPx >= 10 &&
              state.activeTab === projectId
            ) {
              setWorkspaceColumnOpen(targetCol, true, projectId);
            } else {
              if (state.activeTab === projectId) {
                applyWorkspaceColumnLayout(projectId);
              }
              const curCols = getOrInitTabColumns(state.projectBundles.get(projectId));
              if (!curCols[targetCol]) {
                suppressSameGestureClick = true;
                setTimeout(() => {
                  suppressSameGestureClick = false;
                }, 0);
              }
            }
          }
        };

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", finishDrag);
        window.addEventListener("pointercancel", finishDrag);
        window.addEventListener("blur", finishDrag);
      });
    });
  }

  function renderWorkspace(bundle) {
    const { project, sentences, sections } = bundle;
    const isVideo = project.media_kind === "video";

    document.getElementById("video-player-stage")?.classList.toggle("hidden", !isVideo);
    document.getElementById("audio-player-stage")?.classList.toggle("hidden", isVideo);
    document.getElementById("video-frame-export-group")?.classList.toggle("hidden", !isVideo);

    document.getElementById("workspace-project-title").textContent = project.title;
    document.getElementById("audio-stage-title").textContent = project.title;
    document.getElementById("meta-val-language").textContent = project.spoken_language.toUpperCase();
    document.getElementById("meta-val-model").textContent = findModelLabel(project.stt_model);
    document.getElementById("meta-val-duration").textContent = formatTimeHms(project.duration_sec);
    updateWorkspaceCounts(bundle);
    applyWorkspaceColumnLayout(project.id);

    const wsMinSel = document.getElementById("workspace-min-section-sec");
    if (wsMinSel) {
      setMinSectionSelectValue(wsMinSel, project.min_section_seconds || 120);
    }
    const wsLlmSel = document.getElementById("workspace-llm-model");
    if (wsLlmSel) {
      setLlmSelectValue(wsLlmSel, project.llm_model || state.settings.llm_model || "google/gemini-2.5-flash");
    }
    syncPaneSearchBarsUi(project.id);
    syncSummarizeButtonState(project.id);

    // Load media source only if switching to a different project
    const videoEl = document.getElementById("lecture-video");
    const audioEl = document.getElementById("lecture-audio");
    const activeMediaEl = isVideo ? videoEl : audioEl;
    const inactiveMediaEl = isVideo ? audioEl : videoEl;
    if (inactiveMediaEl) {
      inactiveMediaEl.pause();
      inactiveMediaEl.removeAttribute("src");
    }

    if (
      state.editingSentenceId !== null &&
      !sentences.some((s) => s.id === state.editingSentenceId)
    ) {
      state.editingSentenceId = null;
      state.editorSessionId = ++editorSessionSeq;
    }
    if (
      state.editingSectionId !== null &&
      !sections.some((s) => s.id === state.editingSectionId)
    ) {
      state.editingSectionId = null;
      state.editorSessionId = ++editorSessionSeq;
    }
    if (state.editingSentenceId !== null && state.editingSectionId !== null) {
      state.editingSectionId = null;
    }

    if (
      !state.tabPlaybackTime.has(project.id) &&
      Number.isFinite(project.last_playback_sec) &&
      project.last_playback_sec > 0
    ) {
      state.tabPlaybackTime.set(project.id, project.last_playback_sec);
    }

    const mediaUrl = `${getMediaServerBase()}/api/projects/${project.id}/media`;
    if (activeMediaEl && (state.loadedMediaProjectId !== project.id || activeMediaEl.getAttribute("data-project-id") !== String(project.id))) {
      const expectedProjectId = project.id;
      state.loadedMediaProjectId = expectedProjectId;
      activeMediaEl.setAttribute("data-project-id", String(expectedProjectId));
      activeMediaEl.src = mediaUrl;
      const onLoaded = () => {
        if (state.activeTab !== expectedProjectId || state.loadedMediaProjectId !== expectedProjectId) {
          return;
        }
        const rate = Number(document.getElementById("select-playback-rate")?.value || 1);
        activeMediaEl.playbackRate = rate;
        const latestPos = state.tabPlaybackTime.get(expectedProjectId) ?? project.last_playback_sec ?? 0;
        if (latestPos > 0 && latestPos < (activeMediaEl.duration || Infinity)) {
          activeMediaEl.currentTime = latestPos;
        }
        updateTimeReadout();
        syncPlaybackHighlights(true);
      };
      activeMediaEl.addEventListener("loadedmetadata", onLoaded, { once: true });
    }

    renderTranscriptList(bundle);
    renderSummaryList(bundle);
    updateTimeReadout();
    syncPlaybackHighlights(false);
  }

  function renderTranscriptList(bundle) {
    const container = document.getElementById("transcript-sentences-list");
    const countBadge = document.getElementById("transcript-count-badge");
    if (!container) return;

    // Preserve any in-progress user draft, slider position & caret focus inside an open sentence editor across re-renders
    let draftSentenceState = null;
    if (state.editingSentenceId !== null) {
      const activeTa = document.getElementById(`edit-sentence-textarea-${state.editingSentenceId}`);
      const activeSlider = document.getElementById(`edit-sentence-time-slider-${state.editingSentenceId}`);
      if (activeTa || activeSlider) {
        draftSentenceState = {
          text: activeTa ? activeTa.value : "",
          hadFocus: Boolean(activeTa && document.activeElement === activeTa),
          selStart: activeTa ? activeTa.selectionStart : null,
          selEnd: activeTa ? activeTa.selectionEnd : null,
          startSec: activeSlider ? parseInt(activeSlider.value, 10) : null,
          sliderDirty: Boolean(activeSlider && activeSlider.dataset.sliderDirty === "true"),
        };
      }
    }

    const allSentences = bundle.sentences || [];

    if (allSentences.length === 0) {
      if (countBadge) countBadge.textContent = "0";
      container.innerHTML = `<div class="empty-pane-state"><p>${escapeHtml(t("transcript_empty"))}</p></div>`;
      return;
    }

    const rawSearch = state.tabSearchQuery.get(bundle.project.id) || "";
    const hasFilter = rawSearch.trim().length > 0;
    const visible = hasFilter
      ? allSentences.filter((s) => isSentenceVisibleUnderSearch(bundle.project.id, s, rawSearch))
      : allSentences;
    if (countBadge) {
      countBadge.textContent = hasFilter
        ? `${visible.length} / ${allSentences.length}`
        : String(allSentences.length);
    }

    if (visible.length === 0) {
      container.innerHTML = `<div class="empty-pane-state"><p>${escapeHtml(t("transcript_no_matches"))}</p></div>`;
      return;
    }

    container.innerHTML = "";
    for (const s of visible) {
      const el = buildSentenceElement(
        bundle.project.id,
        s,
        s.id === state.editingSentenceId ? draftSentenceState : null,
        rawSearch
      );
      container.appendChild(el);
    }
  }

  function makeDragSelectionTracker(containerEl) {
    let downX = null;
    let downY = null;
    let dragged = false;
    containerEl.addEventListener("pointerdown", (ev) => {
      downX = ev.clientX;
      downY = ev.clientY;
      dragged = false;
    });
    containerEl.addEventListener("pointerup", (ev) => {
      if (downX !== null && downY !== null) {
        dragged = Math.hypot(ev.clientX - downX, ev.clientY - downY) > 4;
      }
      downX = null;
      downY = null;
    });
    containerEl.addEventListener("pointercancel", () => {
      downX = null;
      downY = null;
      dragged = false;
    });
    return (ev) => {
      const wasDragged = dragged;
      dragged = false;
      if (!(wasDragged || ev?.shiftKey) || typeof window.getSelection !== "function") {
        return false;
      }
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !String(sel.toString()).trim()) return false;
      return Boolean(
        (sel.anchorNode && containerEl.contains(sel.anchorNode)) ||
          (sel.focusNode && containerEl.contains(sel.focusNode))
      );
    };
  }

  function persistSentenceEdit(
    projectId,
    sentenceId,
    trimmedText,
    prevSnapshot = null,
    newStartSec = null
  ) {
    const itemKey = `${projectId}:${sentenceId}`;
    const inflightKey = `sentence:${itemKey}`;
    const hasStartSec =
      newStartSec !== null && newStartSec !== undefined && Number.isFinite(Number(newStartSec));
    const intStartSec = hasStartSec ? Math.round(Number(newStartSec)) : null;
    const payloadSig = JSON.stringify([trimmedText, intStartSec]);

    if (
      inFlightEditSavePayloads.get(inflightKey) === payloadSig &&
      inFlightEditSavePromises.has(inflightKey)
    ) {
      return inFlightEditSavePromises.get(inflightKey);
    }

    if (!unconfirmedSentenceBaseline.has(itemKey)) {
      const curBundle = state.projectBundles.get(projectId);
      const curItem = prevSnapshot || curBundle?.sentences.find((s) => s.id === sentenceId);
      if (curItem) {
        unconfirmedSentenceBaseline.set(itemKey, { ...curItem });
      }
    }

    const gen = ++editSaveGeneration;
    latestSentenceSaveGen.set(itemKey, gen);
    inFlightEditSavePayloads.set(inflightKey, payloadSig);
    const prevChain = itemSaveChain.get(inflightKey) || Promise.resolve();

    const reqBody = { text: trimmedText };
    if (intStartSec !== null) {
      reqBody.start_sec = intStartSec;
    }

    const task = (async () => {
      await prevChain.catch(() => {});
      try {
        const res = await apiFetch(`/api/projects/${projectId}/sentences/${sentenceId}`, {
          method: "PUT",
          body: JSON.stringify(reqBody),
        });
        if (latestSentenceSaveGen.get(itemKey) === gen) {
          unconfirmedSentenceBaseline.delete(itemKey);
          const bundle = state.projectBundles.get(projectId);
          if (bundle) {
            if (intStartSec !== null && Array.isArray(res.sentences)) {
              bundle.sentences = res.sentences;
            } else {
              const idx = bundle.sentences.findIndex((s) => s.id === sentenceId);
              if (idx >= 0) bundle.sentences[idx] = res.sentence;
            }
          }
          if (state.activeTab === projectId && state.editingSentenceId !== sentenceId) {
            if (intStartSec !== null && bundle) {
              renderTranscriptList(bundle);
              syncPlaybackHighlights(false);
            } else {
              refreshSingleSentenceDom(projectId, sentenceId);
            }
          }
          showToast(t("toast_sentence_saved"), "success");
        } else {
          unconfirmedSentenceBaseline.set(itemKey, { ...res.sentence });
        }
        return res.sentence;
      } catch (err) {
        if (latestSentenceSaveGen.get(itemKey) === gen) {
          const rollbackItem = unconfirmedSentenceBaseline.get(itemKey);
          unconfirmedSentenceBaseline.delete(itemKey);
          if (rollbackItem) {
            const bundle = state.projectBundles.get(projectId);
            if (bundle) {
              const idx = bundle.sentences.findIndex((s) => s.id === sentenceId);
              if (idx >= 0) bundle.sentences[idx] = rollbackItem;
            }
            if (state.activeTab === projectId && state.editingSentenceId !== sentenceId) {
              refreshSingleSentenceDom(projectId, sentenceId);
            }
          }
        }
        showToast(err.message, "error");
        throw err;
      } finally {
        if (latestSentenceSaveGen.get(itemKey) === gen) {
          inFlightEditSavePayloads.delete(inflightKey);
          inFlightEditSavePromises.delete(inflightKey);
          itemSaveChain.delete(inflightKey);
        }
      }
    })();

    itemSaveChain.set(inflightKey, task);
    inFlightEditSavePromises.set(inflightKey, task);
    pendingEditSaves.add(task);
    task.finally(() => pendingEditSaves.delete(task)).catch(() => {});
    return task;
  }

  function persistSectionEdit(
    projectId,
    sectionId,
    idx,
    cleanTitle,
    cleanMd,
    prevSnapshot = null,
    newStartSec = null
  ) {
    const itemKey = `${projectId}:${sectionId}`;
    const inflightKey = `section:${itemKey}`;
    const hasStartSec =
      newStartSec !== null && newStartSec !== undefined && Number.isFinite(Number(newStartSec));
    const intStartSec = hasStartSec ? Math.round(Number(newStartSec)) : null;
    const payloadSig = JSON.stringify([cleanTitle, cleanMd, intStartSec]);
    if (
      inFlightEditSavePayloads.get(inflightKey) === payloadSig &&
      inFlightEditSavePromises.has(inflightKey)
    ) {
      return inFlightEditSavePromises.get(inflightKey);
    }

    if (!unconfirmedSectionBaseline.has(itemKey)) {
      const curBundle = state.projectBundles.get(projectId);
      const curItem = prevSnapshot || curBundle?.sections.find((s) => s.id === sectionId);
      if (curItem) {
        unconfirmedSectionBaseline.set(itemKey, { ...curItem });
      }
    }

    const gen = ++editSaveGeneration;
    latestSectionSaveGen.set(itemKey, gen);
    inFlightEditSavePayloads.set(inflightKey, payloadSig);
    const prevChain = itemSaveChain.get(inflightKey) || Promise.resolve();

    const reqBody = {
      title: cleanTitle,
      markdown_text: cleanMd,
    };
    if (intStartSec !== null) {
      reqBody.start_sec = intStartSec;
    }

    const task = (async () => {
      await prevChain.catch(() => {});
      try {
        const res = await apiFetch(`/api/projects/${projectId}/sections/${sectionId}`, {
          method: "PUT",
          body: JSON.stringify(reqBody),
        });
        if (latestSectionSaveGen.get(itemKey) === gen) {
          unconfirmedSectionBaseline.delete(itemKey);
          const bundle = state.projectBundles.get(projectId);
          if (bundle) {
            if (intStartSec !== null && Array.isArray(res.sections)) {
              bundle.sections = res.sections;
            } else {
              const sIdx = bundle.sections.findIndex((s) => s.id === sectionId);
              if (sIdx >= 0) bundle.sections[sIdx] = res.section;
            }
          }
          if (state.activeTab === projectId && state.editingSectionId !== sectionId) {
            if (intStartSec !== null && bundle) {
              renderSummaryList(bundle);
              syncPlaybackHighlights(false);
            } else {
              refreshSingleSectionDom(projectId, sectionId, idx);
            }
          }
          showToast(t("toast_section_saved"), "success");
        } else {
          unconfirmedSectionBaseline.set(itemKey, { ...res.section });
        }
        return res.section;
      } catch (err) {
        if (latestSectionSaveGen.get(itemKey) === gen) {
          const rollbackItem = unconfirmedSectionBaseline.get(itemKey);
          unconfirmedSectionBaseline.delete(itemKey);
          if (rollbackItem) {
            const bundle = state.projectBundles.get(projectId);
            if (bundle) {
              const sIdx = bundle.sections.findIndex((s) => s.id === sectionId);
              if (sIdx >= 0) bundle.sections[sIdx] = rollbackItem;
            }
            if (state.activeTab === projectId && state.editingSectionId !== sectionId) {
              refreshSingleSectionDom(projectId, sectionId, idx);
            }
          }
        }
        showToast(err.message, "error");
        throw err;
      } finally {
        if (latestSectionSaveGen.get(itemKey) === gen) {
          inFlightEditSavePayloads.delete(inflightKey);
          inFlightEditSavePromises.delete(inflightKey);
          itemSaveChain.delete(inflightKey);
        }
      }
    })();

    itemSaveChain.set(inflightKey, task);
    inFlightEditSavePromises.set(inflightKey, task);
    pendingEditSaves.add(task);
    task.finally(() => pendingEditSaves.delete(task)).catch(() => {});
    return task;
  }

  function hasDirtyActiveEditor(projectId) {
    if (state.activeTab !== projectId) return false;
    const bundle = state.projectBundles.get(projectId);
    if (!bundle) return false;
    if (state.editingSentenceId !== null) {
      const prevSentence = bundle.sentences.find((s) => s.id === state.editingSentenceId);
      const ta = document.getElementById(`edit-sentence-textarea-${state.editingSentenceId}`);
      const sliderEl = document.getElementById(
        `edit-sentence-time-slider-${state.editingSentenceId}`
      );
      if (prevSentence) {
        const textDirty = ta ? resolveSentenceDraftSave(prevSentence, ta.value).shouldSave : false;
        const sliderDirty =
          Boolean(sliderEl && sliderEl.dataset.sliderDirty === "true") &&
          parseInt(sliderEl.value, 10) !== prevSentence.start_sec;
        return textDirty || sliderDirty;
      }
    }
    if (state.editingSectionId !== null) {
      const prevSec = bundle.sections.find((s) => s.id === state.editingSectionId);
      const titleInp = document.getElementById(`edit-sec-title-${state.editingSectionId}`);
      const mdTa = document.getElementById(`edit-sec-md-${state.editingSectionId}`);
      const sliderEl = document.getElementById(`edit-sec-time-slider-${state.editingSectionId}`);
      if (prevSec) {
        const textDirty =
          titleInp || mdTa
            ? resolveSectionDraftSave(
                prevSec,
                titleInp ? titleInp.value : null,
                mdTa ? mdTa.value : null
              ).shouldSave
            : false;
        const sliderDirty =
          Boolean(sliderEl && sliderEl.dataset.sliderDirty === "true") &&
          parseInt(sliderEl.value, 10) !== prevSec.start_sec;
        return textDirty || sliderDirty;
      }
    }
    return false;
  }

  /**
   * Closes any currently open inline editor block (transcript sentence or summary section),
   * saving modified draft content before another block opens so at most one block is editable at a time.
   */
  function closeAndSaveActiveEditor(projectId) {
    const bundle = state.projectBundles.get(projectId);

    if (state.editingSentenceId !== null) {
      const prevSentenceId = state.editingSentenceId;
      const ta =
        state.activeTab === projectId
          ? document.getElementById(`edit-sentence-textarea-${prevSentenceId}`)
          : null;
      const sliderEl =
        state.activeTab === projectId
          ? document.getElementById(`edit-sentence-time-slider-${prevSentenceId}`)
          : null;
      const rawDraft = ta ? ta.value : null;
      const sliderWasDirty = Boolean(sliderEl && sliderEl.dataset.sliderDirty === "true");
      const rawSliderSec = sliderWasDirty ? parseInt(sliderEl.value, 10) : null;

      state.editingSentenceId = null;
      if (state.justCreatedSentenceId === prevSentenceId) {
        state.justCreatedSentenceId = null;
        state.justCreatedSentencePrevEndSec = null;
      }
      state.editorSessionId = ++editorSessionSeq;

      const sIdx = bundle ? bundle.sentences.findIndex((s) => s.id === prevSentenceId) : -1;
      if (bundle && sIdx >= 0) {
        const prevSentence = bundle.sentences[sIdx];
        const { shouldSave: textShouldSave, nextText } = resolveSentenceDraftSave(
          prevSentence,
          rawDraft
        );
        const startChanged =
          rawSliderSec !== null &&
          Number.isFinite(rawSliderSec) &&
          rawSliderSec !== prevSentence.start_sec;

        if (textShouldSave || startChanged) {
          pinSentenceForActiveSearch(projectId, prevSentenceId);
          const prevSnapshot = { ...prevSentence };
          const updatedStart = startChanged ? rawSliderSec : prevSentence.start_sec;
          const updatedEnd = startChanged
            ? Math.max(prevSentence.end_sec, updatedStart)
            : prevSentence.end_sec;
          if (startChanged && sIdx > 0) {
            const upper = bundle.sentences[sIdx - 1];
            if (
              upper.end_sec > updatedStart ||
              Math.abs(upper.end_sec - prevSentence.start_sec) < 1e-6
            ) {
              bundle.sentences[sIdx - 1] = {
                ...upper,
                end_sec: Math.max(upper.start_sec, updatedStart),
              };
            }
          }
          bundle.sentences[sIdx] = {
            ...prevSentence,
            text: nextText,
            start_sec: updatedStart,
            end_sec: updatedEnd,
            is_edited: true,
          };
          refreshSingleSentenceDom(projectId, prevSentenceId);
          persistSentenceEdit(
            projectId,
            prevSentenceId,
            nextText,
            prevSnapshot,
            startChanged ? rawSliderSec : null
          ).catch(() => {});
        } else {
          refreshSingleSentenceDom(projectId, prevSentenceId);
        }
      }
    }

    if (state.editingSectionId !== null) {
      const prevSectionId = state.editingSectionId;
      const titleInp =
        state.activeTab === projectId
          ? document.getElementById(`edit-sec-title-${prevSectionId}`)
          : null;
      const mdTa =
        state.activeTab === projectId
          ? document.getElementById(`edit-sec-md-${prevSectionId}`)
          : null;
      const sliderEl =
        state.activeTab === projectId
          ? document.getElementById(`edit-sec-time-slider-${prevSectionId}`)
          : null;
      const rawTitle = titleInp ? titleInp.value : null;
      const rawMd = mdTa ? mdTa.value : null;
      const sliderWasDirty = Boolean(sliderEl && sliderEl.dataset.sliderDirty === "true");
      const rawSliderSec = sliderWasDirty ? parseInt(sliderEl.value, 10) : null;

      state.editingSectionId = null;
      if (state.justCreatedSectionId === prevSectionId) {
        state.justCreatedSectionId = null;
      }
      state.editorSessionId = ++editorSessionSeq;

      const secIdx = bundle ? bundle.sections.findIndex((s) => s.id === prevSectionId) : -1;
      if (bundle && secIdx >= 0) {
        const prevSec = bundle.sections[secIdx];
        const { shouldSave: textShouldSave, nextTitle, nextMarkdown } = resolveSectionDraftSave(
          prevSec,
          rawTitle,
          rawMd
        );
        const startChanged =
          rawSliderSec !== null &&
          Number.isFinite(rawSliderSec) &&
          rawSliderSec !== prevSec.start_sec;
        const effectiveTitle =
          !textShouldSave && rawTitle !== null
            ? normalizeComparableDraft(rawTitle) || prevSec.title
            : nextTitle;
        const effectiveMd = !textShouldSave ? prevSec.markdown_text : nextMarkdown;

        if (textShouldSave || startChanged) {
          pinSectionForActiveSearch(projectId, prevSectionId);
          const prevSnapshot = { ...prevSec };
          const updatedStart = startChanged ? rawSliderSec : prevSec.start_sec;
          if (startChanged && secIdx > 0) {
            const upperSec = bundle.sections[secIdx - 1];
            bundle.sections[secIdx - 1] = {
              ...upperSec,
              end_sec: Math.max(upperSec.start_sec, updatedStart),
            };
          }
          bundle.sections[secIdx] = {
            ...prevSec,
            title: effectiveTitle,
            markdown_text: effectiveMd,
            start_sec: updatedStart,
            end_sec: Math.max(prevSec.end_sec, updatedStart + 1),
            is_edited: true,
          };
          if (startChanged && secIdx > 0) {
            refreshSingleSectionDom(projectId, bundle.sections[secIdx - 1].id, secIdx - 1);
          }
          refreshSingleSectionDom(projectId, prevSectionId, secIdx);
          persistSectionEdit(
            projectId,
            prevSectionId,
            secIdx,
            effectiveTitle,
            effectiveMd,
            prevSnapshot,
            startChanged ? rawSliderSec : null
          ).catch(() => {});
        } else {
          refreshSingleSectionDom(projectId, prevSectionId, secIdx);
        }
      }
    }
  }

  function openSentenceEditor(projectId, sentenceId) {
    if (state.editingSentenceId === sentenceId && state.editingSectionId === null) {
      document.getElementById(`edit-sentence-textarea-${sentenceId}`)?.focus();
      return;
    }
    closeAndSaveActiveEditor(projectId);
    state.editingSectionId = null;
    state.editingSentenceId = sentenceId;
    state.editorSessionId = ++editorSessionSeq;
    refreshSingleSentenceDom(projectId, sentenceId);
  }

  function openSectionEditor(projectId, sectionId, idx = null, focusTarget = "markdown") {
    if (state.editingSectionId === sectionId && state.editingSentenceId === null) {
      const targetId =
        focusTarget === "title" ? `edit-sec-title-${sectionId}` : `edit-sec-md-${sectionId}`;
      document.getElementById(targetId)?.focus();
      return;
    }
    closeAndSaveActiveEditor(projectId);
    state.editingSentenceId = null;
    state.editingSectionId = sectionId;
    state.editorSessionId = ++editorSessionSeq;
    refreshSingleSectionDom(projectId, sectionId, idx, focusTarget);
  }

  async function cancelSentenceEdit(projectId, sentenceId, triggerBtn = null) {
    const wasJustCreated = state.justCreatedSentenceId === sentenceId;
    const restorePrevEndSec = wasJustCreated ? state.justCreatedSentencePrevEndSec : null;
    state.editingSentenceId = null;
    state.justCreatedSentenceId = null;
    state.justCreatedSentencePrevEndSec = null;
    state.editorSessionId = ++editorSessionSeq;

    if (wasJustCreated) {
      await runExclusiveBlockMutation(projectId, triggerBtn, async () => {
        try {
          const delBody =
            typeof restorePrevEndSec === "number" && Number.isFinite(restorePrevEndSec)
              ? JSON.stringify({ restore_prev_end_sec: restorePrevEndSec })
              : undefined;
          const res = await apiFetch(`/api/projects/${projectId}/sentences/${sentenceId}`, {
            method: "DELETE",
            body: delBody,
          });
          state.tabSearchPinnedIds.get(projectId)?.delete(sentenceId);
          const bundle = state.projectBundles.get(projectId);
          if (bundle && Array.isArray(res.sentences)) {
            bundle.sentences = res.sentences;
            updateWorkspaceCounts(bundle);
            if (state.activeTab === projectId) {
              renderTranscriptList(bundle);
              syncPlaybackHighlights(false);
            }
          }
        } catch (err) {
          showToast(err.message, "error");
          refreshSingleSentenceDom(projectId, sentenceId);
        }
      });
      return;
    }
    refreshSingleSentenceDom(projectId, sentenceId);
  }

  async function createNewSentenceBlockBelow(projectId, sentenceId, triggerBtn = null) {
    const bundle = state.projectBundles.get(projectId);
    if (!bundle || activeBlockMutations.has(projectId)) return;
    if (state.editingSentenceId !== null || state.editingSectionId !== null) {
      closeAndSaveActiveEditor(projectId);
    }

    await runExclusiveBlockMutation(projectId, triggerBtn, async () => {
      const latestBundle = state.projectBundles.get(projectId);
      if (!latestBundle) return;
      const sIdx = latestBundle.sentences.findIndex((s) => s.id === sentenceId);
      if (sIdx < 0) return;
      const curSentence = latestBundle.sentences[sIdx];
      const nextSentence = latestBundle.sentences[sIdx + 1] || null;
      const prevEndBeforeCreate = curSentence.end_sec;
      const bounds = computeNewBlockTimeBounds(
        curSentence.start_sec,
        nextSentence ? nextSentence.start_sec : null,
        latestBundle.project.duration_sec || 0,
        curSentence.end_sec
      );
      if (!bounds.canCreate) {
        showToast(t("create_block_no_room_title"), "error");
        return;
      }

      try {
        const res = await apiFetch(`/api/projects/${projectId}/sentences`, {
          method: "POST",
          body: JSON.stringify({
            after_sentence_id: sentenceId,
            start_sec: bounds.defaultSec,
            text: "",
          }),
        });
        latestBundle.sentences = Array.isArray(res.sentences)
          ? res.sentences
          : latestBundle.sentences;
        pinSentenceForActiveSearch(projectId, res.sentence.id);
        state.editingSectionId = null;
        state.justCreatedSectionId = null;
        state.editingSentenceId = res.sentence.id;
        state.justCreatedSentenceId = res.sentence.id;
        state.justCreatedSentencePrevEndSec = prevEndBeforeCreate;
        state.editorSessionId = ++editorSessionSeq;

        if (state.activeTab === projectId) {
          updateWorkspaceCounts(latestBundle);
          renderTranscriptList(latestBundle);
          const createdEl = document.querySelector(`[data-sentence-id="${res.sentence.id}"]`);
          if (createdEl && typeof createdEl.scrollIntoView === "function") {
            createdEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
          }
        }
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  }

  async function mergeSentenceBlockWithBelow(projectId, sentenceId, triggerBtn = null) {
    const bundle = state.projectBundles.get(projectId);
    if (!bundle || activeBlockMutations.has(projectId)) return;
    const sIdx = bundle.sentences.findIndex((s) => s.id === sentenceId);
    if (sIdx < 0 || sIdx + 1 >= bundle.sentences.length) return;
    const belowSentence = bundle.sentences[sIdx + 1];
    if (!isSentenceVisibleUnderSearch(projectId, belowSentence)) return;

    let topOverride = undefined;
    let belowOverride = undefined;
    let topStartSecOverride = undefined;
    if (state.activeTab === projectId && state.editingSentenceId === sentenceId) {
      const ta = document.getElementById(`edit-sentence-textarea-${sentenceId}`);
      if (ta) {
        topOverride = normalizeComparableDraft(ta.value);
      }
      const sliderEl = document.getElementById(`edit-sentence-time-slider-${sentenceId}`);
      if (sliderEl && sliderEl.dataset.sliderDirty === "true") {
        const parsedSec = parseInt(sliderEl.value, 10);
        if (Number.isFinite(parsedSec)) {
          topStartSecOverride = parsedSec;
        }
      }
      state.editingSentenceId = null;
      state.justCreatedSentenceId = null;
      state.justCreatedSentencePrevEndSec = null;
      state.editorSessionId = ++editorSessionSeq;
    } else if (state.activeTab === projectId && state.editingSentenceId === belowSentence.id) {
      const ta = document.getElementById(`edit-sentence-textarea-${belowSentence.id}`);
      if (ta) {
        belowOverride = normalizeComparableDraft(ta.value);
      }
      state.editingSentenceId = null;
      state.justCreatedSentenceId = null;
      state.justCreatedSentencePrevEndSec = null;
      state.editorSessionId = ++editorSessionSeq;
    } else if (state.editingSentenceId !== null || state.editingSectionId !== null) {
      closeAndSaveActiveEditor(projectId);
    }

    await runExclusiveBlockMutation(projectId, triggerBtn, async () => {
      try {
        const res = await apiFetch(
          `/api/projects/${projectId}/sentences/${sentenceId}/merge-below`,
          {
            method: "POST",
            body: JSON.stringify({
              text: topOverride,
              below_text: belowOverride,
              start_sec: topStartSecOverride,
            }),
          }
        );
        pinSentenceForActiveSearch(projectId, sentenceId);
        const latestBundle = state.projectBundles.get(projectId);
        if (latestBundle && Array.isArray(res.sentences)) {
          latestBundle.sentences = res.sentences;
          if (state.activeTab === projectId) {
            updateWorkspaceCounts(latestBundle);
            renderTranscriptList(latestBundle);
            syncPlaybackHighlights(false);
          }
        }
        showToast(t("toast_blocks_merged"), "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  }

  function buildSentenceElement(projectId, sentence, preservedDraft = null, searchQuery = null) {
    const activeSearch =
      searchQuery !== null ? searchQuery : state.tabSearchQuery.get(projectId) || "";
    const bundle = state.projectBundles.get(projectId);
    const allSentences = bundle?.sentences || [];
    const sIdx = allSentences.findIndex((s) => s.id === sentence.id);
    const prevSentence = sIdx > 0 ? allSentences[sIdx - 1] : null;
    const nextSentence = sIdx >= 0 && sIdx + 1 < allSentences.length ? allSentences[sIdx + 1] : null;
    const projectDuration = bundle?.project?.duration_sec || 0;

    const nextHiddenByFilter = Boolean(
      nextSentence && !isSentenceVisibleUnderSearch(projectId, nextSentence, activeSearch)
    );
    const createBounds = computeNewBlockTimeBounds(
      sentence.start_sec,
      nextSentence ? nextSentence.start_sec : null,
      projectDuration,
      sentence.end_sec
    );

    const isEditing = state.editingSentenceId === sentence.id;
    const row = document.createElement("div");
    row.className = `sentence-item${state.activeSentenceId === sentence.id ? " is-active" : ""}${isEditing ? " is-editing" : ""}`;
    row.setAttribute("data-sentence-id", String(sentence.id));
    const didDragSelectText = makeDragSelectionTracker(row);

    row.addEventListener("click", (ev) => {
      const targetEl = eventTargetElement(ev);
      if (!targetEl) return;
      const seekPill = targetEl.closest("[data-seek-sec]");
      const clickedSeekPill = Boolean(seekPill);
      if (
        !clickedSeekPill &&
        targetEl.closest(
          "[data-edit-sentence], [data-merge-sentence], [data-create-sentence], [data-save-sentence], [data-cancel-sentence], .inline-editor-box, a[href]"
        )
      ) {
        return;
      }
      if (state.editingSentenceId === sentence.id && !clickedSeekPill) {
        return;
      }
      if (!clickedSeekPill && didDragSelectText(ev)) {
        return;
      }
      const targetSec = seekPill
        ? Number(seekPill.getAttribute("data-seek-sec"))
        : sentence.start_sec;
      seekPlayerTo(Number.isFinite(targetSec) ? targetSec : sentence.start_sec, false, "transcript");
    });

    const mergeActionBtnHtml = nextSentence
      ? `<button type="button" class="btn btn-xs btn-ghost" data-merge-sentence="${sentence.id}" title="${escapeGtkText(t("merge_below_title"))}" ${nextHiddenByFilter ? "disabled" : ""}>${escapeHtml(t("merge_below_btn"))}</button>`
      : "";
    const createTitle = createBounds.canCreate
      ? t("create_block_title")
      : t("create_block_no_room_title");
    const createActionBtnHtml = `<button type="button" class="btn btn-xs btn-ghost" data-create-sentence="${sentence.id}" title="${escapeGtkText(createTitle)}" ${createBounds.canCreate ? "" : "disabled"}>${escapeHtml(t("create_block_btn"))}</button>`;

    if (isEditing) {
      const editBounds = computeExistingBlockTimeBounds(
        prevSentence ? prevSentence.start_sec : null,
        nextSentence ? nextSentence.start_sec : null,
        projectDuration,
        sentence.start_sec
      );
      const isJustCreated = state.justCreatedSentenceId === sentence.id;
      const initialSliderDirty =
        preservedDraft && typeof preservedDraft.sliderDirty === "boolean"
          ? preservedDraft.sliderDirty
          : isJustCreated;
      const initialSliderSec = editBounds.canAdjust
        ? Math.min(
            editBounds.maxSec,
            Math.max(
              editBounds.minSec,
              preservedDraft && typeof preservedDraft.startSec === "number"
                ? preservedDraft.startSec
                : Math.floor(Number(sentence.start_sec) || 0)
            )
          )
        : Math.floor(Number(sentence.start_sec) || 0);
      const pillDisplaySec =
        editBounds.canAdjust && initialSliderDirty ? initialSliderSec : sentence.start_sec;

      const sliderHtml = editBounds.canAdjust
        ? `
          <div class="block-time-slider-row">
            <label class="block-time-slider-label" for="edit-sentence-time-slider-${sentence.id}">
              <span>${escapeHtml(t("block_time_slider_label"))}</span>
              <strong class="block-time-readout" id="edit-sentence-time-readout-${sentence.id}">${escapeHtml(formatTimeHms(initialSliderSec))} (${initialSliderSec}s)</strong>
            </label>
            <div class="block-time-slider-controls">
              <span class="block-time-bound" data-time-min="${editBounds.minSec}">${escapeHtml(formatTimeHms(editBounds.minSec))}</span>
              <input
                type="range"
                class="block-time-slider"
                id="edit-sentence-time-slider-${sentence.id}"
                data-sentence-time-slider="${sentence.id}"
                data-slider-dirty="${initialSliderDirty ? "true" : "false"}"
                min="${editBounds.minSec}"
                max="${editBounds.maxSec}"
                step="1"
                value="${initialSliderSec}"
              />
              <span class="block-time-bound" data-time-max="${editBounds.maxSec}">${escapeHtml(formatTimeHms(editBounds.maxSec))}</span>
            </div>
          </div>
        `
        : "";

      row.innerHTML = `
        <div class="sentence-top-bar">
          <button type="button" class="ts-pill" id="edit-sentence-ts-pill-${sentence.id}" data-seek-sec="${pillDisplaySec}" title="${escapeGtkText(t("sentence_seek_title"))}">
            ${escapeHtml(formatTimeHms(pillDisplaySec))}
          </button>
          <span class="badge badge-muted">${escapeHtml(formatTimeHms(sentence.end_sec))}</span>
        </div>
        <div class="inline-editor-box">
          ${sliderHtml}
          <textarea class="textarea" rows="3" id="edit-sentence-textarea-${sentence.id}"></textarea>
          <div class="inline-editor-footer">
            <span class="field-hint">${escapeHtml(t("markdown_edit_hint"))}</span>
            <div class="inline-editor-actions-bar">
              ${mergeActionBtnHtml}
              ${createActionBtnHtml}
              <button type="button" class="btn btn-xs btn-ghost" data-cancel-sentence="${sentence.id}">${escapeHtml(t("cancel_edit_btn"))}</button>
              <button type="button" class="btn btn-xs btn-primary" data-save-sentence="${sentence.id}">${escapeHtml(t("save_edit_btn"))}</button>
            </div>
          </div>
        </div>
      `;

      const sliderInput = row.querySelector(`#edit-sentence-time-slider-${sentence.id}`);
      const sliderReadout = row.querySelector(`#edit-sentence-time-readout-${sentence.id}`);
      const tsPill = row.querySelector(`#edit-sentence-ts-pill-${sentence.id}`);
      if (sliderInput) {
        const onSliderInput = () => {
          const val = parseInt(sliderInput.value, 10);
          if (!Number.isFinite(val)) return;
          sliderInput.dataset.sliderDirty = "true";
          if (sliderReadout) {
            sliderReadout.textContent = `${formatTimeHms(val)} (${val}s)`;
          }
          if (tsPill) {
            tsPill.textContent = formatTimeHms(val);
            tsPill.setAttribute("data-seek-sec", String(val));
          }
        };
        sliderInput.addEventListener("input", onSliderInput);
        sliderInput.addEventListener("change", onSliderInput);
      }

      const readChosenStartSec = () => {
        if (sliderInput && sliderInput.dataset.sliderDirty === "true") {
          const parsed = parseInt(sliderInput.value, 10);
          if (Number.isFinite(parsed)) return parsed;
        }
        return null;
      };

      const ta = row.querySelector("textarea");
      if (ta) {
        ta.value = preservedDraft !== null ? preservedDraft.text : sentence.text;
        ta.addEventListener("keydown", (ev) => {
          if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
            ev.preventDefault();
            if (ev.isComposing || ev.keyCode === 229) {
              return;
            }
            saveSentenceEdit(projectId, sentence.id, ta.value, readChosenStartSec());
          } else if (ev.key === "Escape") {
            if (ev.isComposing || ev.keyCode === 229) {
              return;
            }
            ev.preventDefault();
            cancelSentenceEdit(projectId, sentence.id);
          }
        });
        if (preservedDraft === null) {
          setTimeout(() => {
            if (ta.isConnected) ta.focus();
          }, 20);
        } else if (preservedDraft.hadFocus) {
          setTimeout(() => {
            if (!ta.isConnected) return;
            ta.focus();
            if (typeof preservedDraft.selStart === "number" && typeof preservedDraft.selEnd === "number") {
              ta.setSelectionRange(preservedDraft.selStart, preservedDraft.selEnd);
            }
          }, 0);
        }
      }
      row.querySelector("[data-merge-sentence]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        mergeSentenceBlockWithBelow(projectId, sentence.id, ev.currentTarget);
      });
      row.querySelector("[data-create-sentence]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        createNewSentenceBlockBelow(projectId, sentence.id, ev.currentTarget);
      });
      row.querySelector("[data-cancel-sentence]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        cancelSentenceEdit(projectId, sentence.id, ev.currentTarget);
      });
      row.querySelector("[data-save-sentence]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        saveSentenceEdit(
          projectId,
          sentence.id,
          ta ? ta.value : sentence.text,
          readChosenStartSec()
        );
      });
      return row;
    }

    const editedTag = sentence.is_edited
      ? `<span class="badge badge-muted">${escapeHtml(t("edited_badge"))}</span>`
      : "";
    const renderedBody = sentence.text.trim()
      ? renderSafeMarkdownInline(sentence.text, activeSearch)
      : `<span class="sentence-empty-placeholder">${escapeHtml(t("empty_block_placeholder"))}</span>`;

    row.innerHTML = `
      <div class="sentence-top-bar">
        <div style="display: inline-flex; align-items: center; gap: 0.35rem;">
          <button type="button" class="ts-pill" data-seek-sec="${sentence.start_sec}" title="${escapeGtkText(t("sentence_seek_title"))}">
            ${escapeHtml(formatTimeHms(sentence.start_sec))}
          </button>
          ${editedTag}
        </div>
        <div class="sentence-actions">
          <button type="button" class="btn btn-xs btn-ghost" data-edit-sentence="${sentence.id}">${escapeHtml(t("edit_btn"))}</button>
          ${mergeActionBtnHtml}
          ${createActionBtnHtml}
        </div>
      </div>
      <div class="sentence-text">${renderedBody}</div>
    `;

    row.querySelector("[data-edit-sentence]")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openSentenceEditor(projectId, sentence.id);
    });
    row.querySelector("[data-merge-sentence]")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      mergeSentenceBlockWithBelow(projectId, sentence.id, ev.currentTarget);
    });
    row.querySelector("[data-create-sentence]")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      createNewSentenceBlockBelow(projectId, sentence.id, ev.currentTarget);
    });
    row.addEventListener("dblclick", (ev) => {
      const targetEl = eventTargetElement(ev);
      if (
        targetEl &&
        targetEl.closest(
          "[data-seek-sec], [data-edit-sentence], [data-merge-sentence], [data-create-sentence], [data-save-sentence], [data-cancel-sentence], .inline-editor-box"
        )
      ) {
        return;
      }
      openSentenceEditor(projectId, sentence.id);
    });

    return row;
  }

  function refreshSingleSentenceDom(projectId, sentenceId) {
    if (state.activeTab !== projectId) return;
    const bundle = state.projectBundles.get(projectId);
    if (!bundle) return;
    const sIdx = bundle.sentences.findIndex((s) => s.id === sentenceId);
    const sentence = sIdx >= 0 ? bundle.sentences[sIdx] : null;
    const existingEl = document.querySelector(`[data-sentence-id="${sentenceId}"]`);
    if (!sentence) return;

    const rawSearch = state.tabSearchQuery.get(projectId) || "";
    const hasFilter = rawSearch.trim().length > 0;
    const matchesFilter = isSentenceVisibleUnderSearch(projectId, sentence, rawSearch);
    const syncPrevSentenceMergeState = (nextIsHidden) => {
      if (sIdx <= 0) return;
      const prevId = bundle.sentences[sIdx - 1]?.id;
      if (typeof prevId !== "number") return;
      const prevMergeBtn = document.querySelector(
        `[data-sentence-id="${prevId}"] [data-merge-sentence="${prevId}"]`
      );
      if (prevMergeBtn) {
        prevMergeBtn.disabled = Boolean(nextIsHidden);
      }
    };

    if (!matchesFilter) {
      if (existingEl) existingEl.remove();
      syncPrevSentenceMergeState(true);
      const container = document.getElementById("transcript-sentences-list");
      const remainingCount = container ? container.querySelectorAll(".sentence-item").length : 0;
      const countBadge = document.getElementById("transcript-count-badge");
      if (countBadge) {
        countBadge.textContent = hasFilter
          ? `${remainingCount} / ${bundle.sentences.length}`
          : String(bundle.sentences.length);
      }
      if (container && remainingCount === 0) {
        renderTranscriptList(bundle);
      }
      return;
    }

    if (existingEl) {
      existingEl.replaceWith(buildSentenceElement(projectId, sentence, null, rawSearch));
      syncPrevSentenceMergeState(false);
    } else if (state.activeTab === projectId) {
      renderTranscriptList(bundle);
    }
  }

  async function saveSentenceEdit(projectId, sentenceId, newText, newStartSec = null) {
    const bundle = state.projectBundles.get(projectId);
    const trimmed = normalizeComparableDraft(newText);
    pinSentenceForActiveSearch(projectId, sentenceId);

    const sessionAtStart = state.editorSessionId;
    const saveBtn = document.querySelector(`[data-save-sentence="${sentenceId}"]`);
    const cancelBtn = document.querySelector(`[data-cancel-sentence="${sentenceId}"]`);
    if (saveBtn) saveBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    try {
      await persistSentenceEdit(projectId, sentenceId, trimmed, null, newStartSec);
      if (state.justCreatedSentenceId === sentenceId) {
        state.justCreatedSentenceId = null;
        state.justCreatedSentencePrevEndSec = null;
      }
      if (state.editorSessionId === sessionAtStart && state.editingSentenceId === sentenceId) {
        state.editingSentenceId = null;
        state.editorSessionId = ++editorSessionSeq;
        if (state.activeTab === projectId) {
          if (newStartSec !== null && bundle) {
            renderTranscriptList(bundle);
            syncPlaybackHighlights(false);
          } else {
            refreshSingleSentenceDom(projectId, sentenceId);
          }
        }
      }
    } catch (_err) {
      if (state.editorSessionId === sessionAtStart && state.editingSentenceId === sentenceId) {
        if (saveBtn) saveBtn.disabled = false;
        if (cancelBtn) cancelBtn.disabled = false;
      }
    }
  }

  function renderSummaryList(bundle) {
    const container = document.getElementById("summary-sections-list");
    const countBadge = document.getElementById("summary-count-badge");
    if (!container) return;

    let draftSectionState = null;
    if (state.editingSectionId !== null) {
      const tInp = document.getElementById(`edit-sec-title-${state.editingSectionId}`);
      const mTa = document.getElementById(`edit-sec-md-${state.editingSectionId}`);
      const sInp = document.getElementById(`edit-sec-time-slider-${state.editingSectionId}`);
      if (tInp || mTa || sInp) {
        const activeEl = document.activeElement;
        draftSectionState = {
          title: tInp ? tInp.value : null,
          md: mTa ? mTa.value : null,
          focusedField: activeEl === tInp ? "title" : activeEl === mTa ? "markdown" : null,
          selStart: activeEl === tInp || activeEl === mTa ? activeEl.selectionStart : null,
          selEnd: activeEl === tInp || activeEl === mTa ? activeEl.selectionEnd : null,
          startSec: sInp ? parseInt(sInp.value, 10) : null,
          sliderDirty: Boolean(sInp && sInp.dataset.sliderDirty === "true"),
        };
      }
    }

    const sections = bundle.sections || [];
    const isProjectSummarizing = state.summarizingProjectIds.has(bundle.project.id);

    if (sections.length === 0) {
      if (countBadge) countBadge.textContent = "0";
      container.innerHTML = `
        <div class="empty-pane-state">
          <strong>${escapeHtml(t("summary_empty_title"))}</strong>
          <p class="field-hint">${escapeHtml(t("summary_empty_desc"))}</p>
          <button type="button" class="btn btn-sm btn-primary" id="btn-empty-generate-summary" ${isProjectSummarizing ? "disabled" : ""}>
            ${escapeHtml(isProjectSummarizing ? t("rerun_ai_running") : t("generate_summary_now_btn"))}
          </button>
        </div>
      `;
      container.querySelector("#btn-empty-generate-summary")?.addEventListener("click", () => {
        triggerOnDemandSummarize(false);
      });
      return;
    }

    const rawSearch = state.tabSummarySearchQuery.get(bundle.project.id) || "";
    const hasFilter = rawSearch.trim().length > 0;
    const visibleEntries = [];
    sections.forEach((sec, idx) => {
      if (isSectionVisibleUnderSearch(bundle.project.id, sec, rawSearch)) {
        visibleEntries.push({ sec, idx });
      }
    });
    if (countBadge) {
      countBadge.textContent = hasFilter
        ? `${visibleEntries.length} / ${sections.length}`
        : String(sections.length);
    }

    if (visibleEntries.length === 0) {
      container.innerHTML = `<div class="empty-pane-state"><p>${escapeHtml(t("summary_no_matches"))}</p></div>`;
      return;
    }

    container.innerHTML = "";
    for (const { sec, idx } of visibleEntries) {
      const draft = sec.id === state.editingSectionId ? draftSectionState : null;
      container.appendChild(
        buildSectionCardElement(bundle.project.id, sec, idx, draft, "markdown", rawSearch)
      );
    }
  }

  async function cancelSectionEdit(projectId, sectionId, idx, triggerBtn = null) {
    const wasJustCreated = state.justCreatedSectionId === sectionId;
    state.editingSectionId = null;
    state.justCreatedSectionId = null;
    state.editorSessionId = ++editorSessionSeq;

    if (wasJustCreated) {
      await runExclusiveBlockMutation(projectId, triggerBtn, async () => {
        try {
          const res = await apiFetch(`/api/projects/${projectId}/sections/${sectionId}`, {
            method: "DELETE",
          });
          state.tabSummarySearchPinnedIds.get(projectId)?.delete(sectionId);
          const bundle = state.projectBundles.get(projectId);
          if (bundle && Array.isArray(res.sections)) {
            bundle.sections = res.sections;
            updateWorkspaceCounts(bundle);
            if (state.activeTab === projectId) {
              renderSummaryList(bundle);
              syncPlaybackHighlights(false);
            }
          }
        } catch (err) {
          showToast(err.message, "error");
          refreshSingleSectionDom(projectId, sectionId, idx);
        }
      });
      return;
    }
    refreshSingleSectionDom(projectId, sectionId, idx);
  }

  async function createNewSectionBlockBelow(projectId, sectionId, triggerBtn = null) {
    const bundle = state.projectBundles.get(projectId);
    if (!bundle || activeBlockMutations.has(projectId)) return;
    if (state.editingSentenceId !== null || state.editingSectionId !== null) {
      closeAndSaveActiveEditor(projectId);
    }

    await runExclusiveBlockMutation(projectId, triggerBtn, async () => {
      const latestBundle = state.projectBundles.get(projectId);
      if (!latestBundle) return;
      const secIdx = latestBundle.sections.findIndex((s) => s.id === sectionId);
      if (secIdx < 0) return;
      const curSec = latestBundle.sections[secIdx];
      const nextSec = latestBundle.sections[secIdx + 1] || null;
      const tailEnd = Math.max(curSec.end_sec || 0, latestBundle.project.duration_sec || 0);
      const bounds = computeSectionTimeBounds(
        curSec.start_sec,
        nextSec ? nextSec.start_sec : null,
        tailEnd
      );
      if (!bounds.canAdjust) {
        showToast(t("create_block_no_room_title"), "error");
        return;
      }

      try {
        const res = await apiFetch(`/api/projects/${projectId}/sections`, {
          method: "POST",
          body: JSON.stringify({
            after_section_id: sectionId,
            start_sec: bounds.defaultSec,
            title: t("new_section_default_title"),
            markdown_text: "",
          }),
        });
        latestBundle.sections = Array.isArray(res.sections) ? res.sections : latestBundle.sections;
        pinSectionForActiveSearch(projectId, res.section.id);
        state.editingSentenceId = null;
        state.justCreatedSentenceId = null;
        state.justCreatedSentencePrevEndSec = null;
        state.editingSectionId = res.section.id;
        state.justCreatedSectionId = res.section.id;
        state.editorSessionId = ++editorSessionSeq;

        if (state.activeTab === projectId) {
          updateWorkspaceCounts(latestBundle);
          renderSummaryList(latestBundle);
          const createdCard = document.querySelector(`[data-section-id="${res.section.id}"]`);
          if (createdCard && typeof createdCard.scrollIntoView === "function") {
            createdCard.scrollIntoView({ block: "nearest", behavior: "smooth" });
          }
        }
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  }

  async function mergeSectionBlockWithBelow(projectId, sectionId, triggerBtn = null) {
    const bundle = state.projectBundles.get(projectId);
    if (!bundle || activeBlockMutations.has(projectId)) return;
    const secIdx = bundle.sections.findIndex((s) => s.id === sectionId);
    if (secIdx < 0 || secIdx + 1 >= bundle.sections.length) return;
    const belowSec = bundle.sections[secIdx + 1];
    if (!isSectionVisibleUnderSearch(projectId, belowSec)) return;

    let topTitleOverride = undefined;
    let topMdOverride = undefined;
    let belowMdOverride = undefined;
    let topStartSecOverride = undefined;

    if (state.activeTab === projectId && state.editingSectionId === sectionId) {
      const titleInp = document.getElementById(`edit-sec-title-${sectionId}`);
      const mdTa = document.getElementById(`edit-sec-md-${sectionId}`);
      if (titleInp) {
        const normT = normalizeComparableDraft(titleInp.value);
        if (normT) topTitleOverride = normT;
      }
      if (mdTa) {
        topMdOverride = normalizeComparableDraft(mdTa.value);
      }
      const sliderEl = document.getElementById(`edit-sec-time-slider-${sectionId}`);
      if (sliderEl && sliderEl.dataset.sliderDirty === "true") {
        const parsedSec = parseInt(sliderEl.value, 10);
        if (Number.isFinite(parsedSec)) {
          topStartSecOverride = parsedSec;
        }
      }
      state.editingSectionId = null;
      state.justCreatedSectionId = null;
      state.editorSessionId = ++editorSessionSeq;
    } else if (state.activeTab === projectId && state.editingSectionId === belowSec.id) {
      const mdTa = document.getElementById(`edit-sec-md-${belowSec.id}`);
      if (mdTa) {
        belowMdOverride = normalizeComparableDraft(mdTa.value);
      }
      state.editingSectionId = null;
      state.justCreatedSectionId = null;
      state.editorSessionId = ++editorSessionSeq;
    } else if (state.editingSentenceId !== null || state.editingSectionId !== null) {
      closeAndSaveActiveEditor(projectId);
    }

    await runExclusiveBlockMutation(projectId, triggerBtn, async () => {
      try {
        const res = await apiFetch(
          `/api/projects/${projectId}/sections/${sectionId}/merge-below`,
          {
            method: "POST",
            body: JSON.stringify({
              title: topTitleOverride,
              markdown_text: topMdOverride,
              below_markdown_text: belowMdOverride,
              start_sec: topStartSecOverride,
            }),
          }
        );
        pinSectionForActiveSearch(projectId, sectionId);
        const latestBundle = state.projectBundles.get(projectId);
        if (latestBundle && Array.isArray(res.sections)) {
          latestBundle.sections = res.sections;
          if (state.activeTab === projectId) {
            updateWorkspaceCounts(latestBundle);
            renderSummaryList(latestBundle);
            syncPlaybackHighlights(false);
          }
        }
        showToast(t("toast_blocks_merged"), "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  }

  function buildSectionCardElement(
    projectId,
    sec,
    idx,
    preservedDraft = null,
    focusTarget = "markdown",
    searchQuery = null
  ) {
    const activeSearch =
      searchQuery !== null ? searchQuery : state.tabSummarySearchQuery.get(projectId) || "";
    const bundle = state.projectBundles.get(projectId);
    const allSections = bundle?.sections || [];
    const prevSec = idx > 0 ? allSections[idx - 1] : null;
    const nextSec = idx + 1 < allSections.length ? allSections[idx + 1] : null;
    const projectDuration = bundle?.project?.duration_sec || 0;
    const nextHiddenByFilter = Boolean(
      nextSec && !isSectionVisibleUnderSearch(projectId, nextSec, activeSearch)
    );
    const createBounds = computeSectionTimeBounds(
      sec.start_sec,
      nextSec ? nextSec.start_sec : null,
      Math.max(sec.end_sec || 0, projectDuration)
    );

    const isEditing = state.editingSectionId === sec.id;
    const card = document.createElement("article");
    card.className = `section-card${state.activeSectionId === sec.id ? " is-active" : ""}${isEditing ? " is-editing" : ""}`;
    card.setAttribute("data-section-id", String(sec.id));
    const didDragSelectText = makeDragSelectionTracker(card);

    card.addEventListener("click", (ev) => {
      const targetEl = eventTargetElement(ev);
      if (!targetEl) return;
      const seekPill = targetEl.closest("[data-seek-sec]");
      const clickedSeekPill = Boolean(seekPill);
      if (
        !clickedSeekPill &&
        targetEl.closest(
          "[data-edit-sec], [data-merge-sec], [data-create-sec], [data-save-sec], [data-cancel-sec], .inline-editor-box, a[href]"
        )
      ) {
        return;
      }
      if (state.editingSectionId === sec.id && !clickedSeekPill) {
        return;
      }
      if (!clickedSeekPill && didDragSelectText(ev)) {
        return;
      }
      const targetSec = seekPill
        ? Number(seekPill.getAttribute("data-seek-sec"))
        : sec.start_sec;
      seekPlayerTo(Number.isFinite(targetSec) ? targetSec : sec.start_sec, false, "summary");
    });

    const mergeSecBtnHtml = nextSec
      ? `<button type="button" class="btn btn-xs btn-ghost" data-merge-sec="${sec.id}" title="${escapeGtkText(t("merge_below_title"))}" ${nextHiddenByFilter ? "disabled" : ""}>${escapeHtml(t("merge_below_btn"))}</button>`
      : "";
    const createSecTitle = createBounds.canAdjust
      ? t("create_block_title")
      : t("create_block_no_room_title");
    const createSecBtnHtml = `<button type="button" class="btn btn-xs btn-ghost" data-create-sec="${sec.id}" title="${escapeGtkText(createSecTitle)}" ${createBounds.canAdjust ? "" : "disabled"}>${escapeHtml(t("create_block_btn"))}</button>`;

    const durMin = Math.max(0.1, (sec.end_sec - sec.start_sec) / 60).toFixed(1);
    const rangeLabel = `${formatTimeHms(sec.start_sec)} – ${formatTimeHms(sec.end_sec)}`;

    if (isEditing) {
      const editBounds = computeSectionTimeBounds(
        prevSec ? prevSec.start_sec : null,
        nextSec ? nextSec.start_sec : null,
        Math.max(sec.end_sec || 0, projectDuration),
        sec.start_sec
      );
      const isJustCreated = state.justCreatedSectionId === sec.id;
      const initialSliderDirty =
        preservedDraft && typeof preservedDraft.sliderDirty === "boolean"
          ? preservedDraft.sliderDirty
          : isJustCreated;
      const initialSliderSec = editBounds.canAdjust
        ? Math.min(
            editBounds.maxSec,
            Math.max(
              editBounds.minSec,
              preservedDraft && typeof preservedDraft.startSec === "number"
                ? preservedDraft.startSec
                : Math.floor(Number(sec.start_sec) || 0)
            )
          )
        : Math.floor(Number(sec.start_sec) || 0);
      const pillStartSec =
        editBounds.canAdjust && initialSliderDirty ? initialSliderSec : sec.start_sec;
      const pillRangeLabel = `${formatTimeHms(pillStartSec)} – ${formatTimeHms(Math.max(sec.end_sec, pillStartSec))}`;

      const sliderHtml = editBounds.canAdjust
        ? `
          <div class="block-time-slider-row">
            <label class="block-time-slider-label" for="edit-sec-time-slider-${sec.id}">
              <span>${escapeHtml(t("block_time_slider_label"))}</span>
              <strong class="block-time-readout" id="edit-sec-time-readout-${sec.id}">${escapeHtml(formatTimeHms(initialSliderSec))} (${initialSliderSec}s)</strong>
            </label>
            <div class="block-time-slider-controls">
              <span class="block-time-bound" data-time-min="${editBounds.minSec}">${escapeHtml(formatTimeHms(editBounds.minSec))}</span>
              <input
                type="range"
                class="block-time-slider"
                id="edit-sec-time-slider-${sec.id}"
                data-sec-time-slider="${sec.id}"
                data-slider-dirty="${initialSliderDirty ? "true" : "false"}"
                min="${editBounds.minSec}"
                max="${editBounds.maxSec}"
                step="1"
                value="${initialSliderSec}"
              />
              <span class="block-time-bound" data-time-max="${editBounds.maxSec}">${escapeHtml(formatTimeHms(editBounds.maxSec))}</span>
            </div>
          </div>
        `
        : "";

      card.innerHTML = `
        <div class="section-card-header">
          <button type="button" class="ts-pill" id="edit-sec-ts-pill-${sec.id}" data-seek-sec="${pillStartSec}" title="${escapeGtkText(t("section_seek_title"))}">
            ${escapeHtml(pillRangeLabel)} (${durMin}m)
          </button>
        </div>
        <div class="inline-editor-box">
          ${sliderHtml}
          <label class="field-label" for="edit-sec-title-${sec.id}">${escapeHtml(t("section_title_label"))}</label>
          <input type="text" class="input input-sm" id="edit-sec-title-${sec.id}" />
          <label class="field-label" for="edit-sec-md-${sec.id}">${escapeHtml(t("section_markdown_label"))}</label>
          <textarea class="textarea" rows="6" id="edit-sec-md-${sec.id}"></textarea>
          <div class="inline-editor-footer">
            <span class="field-hint">${escapeHtml(t("markdown_edit_hint"))}</span>
            <div class="inline-editor-actions-bar">
              ${mergeSecBtnHtml}
              ${createSecBtnHtml}
              <button type="button" class="btn btn-xs btn-ghost" data-cancel-sec="${sec.id}">${escapeHtml(t("cancel_edit_btn"))}</button>
              <button type="button" class="btn btn-xs btn-primary" data-save-sec="${sec.id}">${escapeHtml(t("save_edit_btn"))}</button>
            </div>
          </div>
        </div>
      `;

      const sliderInput = card.querySelector(`#edit-sec-time-slider-${sec.id}`);
      const sliderReadout = card.querySelector(`#edit-sec-time-readout-${sec.id}`);
      const tsPill = card.querySelector(`#edit-sec-ts-pill-${sec.id}`);
      if (sliderInput) {
        const onSliderInput = () => {
          const val = parseInt(sliderInput.value, 10);
          if (!Number.isFinite(val)) return;
          sliderInput.dataset.sliderDirty = "true";
          if (sliderReadout) {
            sliderReadout.textContent = `${formatTimeHms(val)} (${val}s)`;
          }
          if (tsPill) {
            const endDisp = Math.max(sec.end_sec, val);
            const nextDurMin = Math.max(0.1, (endDisp - val) / 60).toFixed(1);
            tsPill.textContent = `${formatTimeHms(val)} – ${formatTimeHms(endDisp)} (${nextDurMin}m)`;
            tsPill.setAttribute("data-seek-sec", String(val));
          }
        };
        sliderInput.addEventListener("input", onSliderInput);
        sliderInput.addEventListener("change", onSliderInput);
      }

      const readChosenStartSec = () => {
        if (sliderInput && sliderInput.dataset.sliderDirty === "true") {
          const parsed = parseInt(sliderInput.value, 10);
          if (Number.isFinite(parsed)) return parsed;
        }
        return null;
      };

      const titleInp = card.querySelector(`#edit-sec-title-${sec.id}`);
      const mdTa = card.querySelector(`#edit-sec-md-${sec.id}`);
      if (titleInp) {
        titleInp.value = preservedDraft && preservedDraft.title !== null ? preservedDraft.title : sec.title;
        titleInp.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            if (ev.isComposing || ev.keyCode === 229) {
              return;
            }
            saveSectionEdit(
              projectId,
              sec.id,
              idx,
              titleInp.value,
              mdTa ? mdTa.value : sec.markdown_text,
              readChosenStartSec()
            );
          } else if (ev.key === "Escape") {
            if (ev.isComposing || ev.keyCode === 229) {
              return;
            }
            ev.preventDefault();
            cancelSectionEdit(projectId, sec.id, idx);
          }
        });
      }
      if (mdTa) {
        mdTa.value = preservedDraft && preservedDraft.md !== null ? preservedDraft.md : sec.markdown_text;
        mdTa.addEventListener("keydown", (ev) => {
          if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
            ev.preventDefault();
            if (ev.isComposing || ev.keyCode === 229) {
              return;
            }
            saveSectionEdit(
              projectId,
              sec.id,
              idx,
              titleInp ? titleInp.value : sec.title,
              mdTa.value,
              readChosenStartSec()
            );
          } else if (ev.key === "Escape") {
            if (ev.isComposing || ev.keyCode === 229) {
              return;
            }
            ev.preventDefault();
            cancelSectionEdit(projectId, sec.id, idx);
          }
        });
      }
      if (!preservedDraft) {
        const toFocus = focusTarget === "title" ? titleInp : mdTa;
        if (toFocus) {
          setTimeout(() => {
            if (toFocus.isConnected) toFocus.focus();
          }, 20);
        }
      } else if (preservedDraft.focusedField) {
        const restoreEl = preservedDraft.focusedField === "title" ? titleInp : mdTa;
        if (restoreEl) {
          setTimeout(() => {
            if (!restoreEl.isConnected) return;
            restoreEl.focus();
            if (typeof preservedDraft.selStart === "number" && typeof preservedDraft.selEnd === "number") {
              restoreEl.setSelectionRange(preservedDraft.selStart, preservedDraft.selEnd);
            }
          }, 0);
        }
      }
      card.querySelector("[data-merge-sec]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        mergeSectionBlockWithBelow(projectId, sec.id, ev.currentTarget);
      });
      card.querySelector("[data-create-sec]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        createNewSectionBlockBelow(projectId, sec.id, ev.currentTarget);
      });
      card.querySelector("[data-cancel-sec]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        cancelSectionEdit(projectId, sec.id, idx, ev.currentTarget);
      });
      card.querySelector("[data-save-sec]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        saveSectionEdit(
          projectId,
          sec.id,
          idx,
          titleInp ? titleInp.value : sec.title,
          mdTa ? mdTa.value : sec.markdown_text,
          readChosenStartSec()
        );
      });
      return card;
    }

    const editedTag = sec.is_edited
      ? `<span class="badge badge-muted">${escapeHtml(t("edited_badge"))}</span>`
      : "";
    const renderedTitle = renderSafeHighlightedText(sec.title, activeSearch);
    const renderedMdBody = sec.markdown_text.trim()
      ? renderSafeMarkdownBlocks(sec.markdown_text, activeSearch)
      : `<p class="sentence-empty-placeholder">${escapeHtml(t("empty_block_placeholder"))}</p>`;

    card.innerHTML = `
      <div class="section-card-header">
        <div style="display: inline-flex; align-items: center; gap: 0.35rem; flex-wrap: wrap;">
          <button type="button" class="ts-pill" data-seek-sec="${sec.start_sec}" title="${escapeGtkText(t("section_seek_title"))}">
            ${escapeHtml(rangeLabel)}
          </button>
          <span class="badge badge-muted">${durMin} min</span>
          ${editedTag}
        </div>
        <div class="section-card-actions">
          <button type="button" class="btn btn-xs btn-ghost" data-edit-sec="${sec.id}">${escapeHtml(t("edit_btn"))}</button>
          ${mergeSecBtnHtml}
          ${createSecBtnHtml}
        </div>
      </div>
      <h4 class="section-card-title">${idx + 1}. ${renderedTitle}</h4>
      <div class="markdown-body">${renderedMdBody}</div>
    `;

    card.querySelector("[data-edit-sec]")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openSectionEditor(projectId, sec.id, idx, "markdown");
    });
    card.querySelector("[data-merge-sec]")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      mergeSectionBlockWithBelow(projectId, sec.id, ev.currentTarget);
    });
    card.querySelector("[data-create-sec]")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      createNewSectionBlockBelow(projectId, sec.id, ev.currentTarget);
    });
    card.addEventListener("dblclick", (ev) => {
      const targetEl = eventTargetElement(ev);
      if (
        targetEl &&
        targetEl.closest(
          "[data-seek-sec], [data-edit-sec], [data-merge-sec], [data-create-sec], [data-save-sec], [data-cancel-sec], .inline-editor-box"
        )
      ) {
        return;
      }
      const focusField = targetEl && targetEl.closest(".section-card-title") ? "title" : "markdown";
      openSectionEditor(projectId, sec.id, idx, focusField);
    });

    return card;
  }

  function refreshSingleSectionDom(projectId, sectionId, idx, focusTarget = "markdown") {
    if (state.activeTab !== projectId) return;
    const bundle = state.projectBundles.get(projectId);
    if (!bundle) return;
    const secIdx =
      typeof idx === "number" && bundle.sections[idx]?.id === sectionId
        ? idx
        : bundle.sections.findIndex((s) => s.id === sectionId);
    const sec = secIdx >= 0 ? bundle.sections[secIdx] : null;
    const existingEl = document.querySelector(`[data-section-id="${sectionId}"]`);
    if (!sec) return;

    const rawSearch = state.tabSummarySearchQuery.get(projectId) || "";
    const hasFilter = rawSearch.trim().length > 0;
    const matchesFilter = isSectionVisibleUnderSearch(projectId, sec, rawSearch);
    const syncPrevSectionMergeState = (nextIsHidden) => {
      if (secIdx <= 0) return;
      const prevId = bundle.sections[secIdx - 1]?.id;
      if (typeof prevId !== "number") return;
      const prevMergeBtn = document.querySelector(
        `[data-section-id="${prevId}"] [data-merge-sec="${prevId}"]`
      );
      if (prevMergeBtn) {
        prevMergeBtn.disabled = Boolean(nextIsHidden);
      }
    };

    if (!matchesFilter) {
      if (existingEl) existingEl.remove();
      syncPrevSectionMergeState(true);
      const container = document.getElementById("summary-sections-list");
      const remainingCount = container ? container.querySelectorAll(".section-card").length : 0;
      const countBadge = document.getElementById("summary-count-badge");
      if (countBadge) {
        countBadge.textContent = hasFilter
          ? `${remainingCount} / ${bundle.sections.length}`
          : String(bundle.sections.length);
      }
      if (container && remainingCount === 0) {
        renderSummaryList(bundle);
      }
      return;
    }

    if (existingEl) {
      existingEl.replaceWith(
        buildSectionCardElement(projectId, sec, secIdx, null, focusTarget, rawSearch)
      );
      syncPrevSectionMergeState(false);
    } else if (state.activeTab === projectId) {
      renderSummaryList(bundle);
    }
  }

  async function saveSectionEdit(
    projectId,
    sectionId,
    idx,
    newTitle,
    newMarkdown,
    newStartSec = null
  ) {
    const bundle = state.projectBundles.get(projectId);
    const curSec = bundle?.sections.find((s) => s.id === sectionId);
    const cleanMd = normalizeComparableDraft(newMarkdown);
    pinSectionForActiveSearch(projectId, sectionId);

    const sessionAtStart = state.editorSessionId;
    const cleanTitle =
      normalizeComparableDraft(newTitle) ||
      normalizeComparableDraft(curSec?.title) ||
      curSec?.title ||
      "";
    const saveBtn = document.querySelector(`[data-save-sec="${sectionId}"]`);
    const cancelBtn = document.querySelector(`[data-cancel-sec="${sectionId}"]`);
    if (saveBtn) saveBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    try {
      await persistSectionEdit(projectId, sectionId, idx, cleanTitle, cleanMd, null, newStartSec);
      if (state.justCreatedSectionId === sectionId) {
        state.justCreatedSectionId = null;
      }
      if (state.editorSessionId === sessionAtStart && state.editingSectionId === sectionId) {
        state.editingSectionId = null;
        state.editorSessionId = ++editorSessionSeq;
        if (state.activeTab === projectId) {
          if (newStartSec !== null && bundle) {
            renderSummaryList(bundle);
            syncPlaybackHighlights(false);
          } else {
            refreshSingleSectionDom(projectId, sectionId, idx);
          }
        }
      }
    } catch (_err) {
      if (state.editorSessionId === sessionAtStart && state.editingSectionId === sectionId) {
        if (saveBtn) saveBtn.disabled = false;
        if (cancelBtn) cancelBtn.disabled = false;
      }
    }
  }

  /* --------------------------------------------------------------------------
     Player Transport & O(1) Synced Sentence + Slow Section Highlight Engine
     -------------------------------------------------------------------------- */
  function seekPlayerTo(sec, autoPlay = false, sourcePane = null) {
    const el = getActiveMediaElement();
    if (!el) return;
    const targetSec = Math.max(0, Number(sec) || 0);
    if (typeof state.activeTab === "number") {
      state.tabPlaybackTime.set(state.activeTab, targetSec);
    }
    if (sourcePane === "transcript" || sourcePane === "summary") {
      state.suppressScrollPaneUntil = {
        pane: sourcePane,
        until: (typeof performance !== "undefined" ? performance.now() : Date.now()) + 600,
      };
    }
    try {
      el.currentTime = targetSec;
    } catch (_e) {}
    updateTimeReadout();
    syncPlaybackHighlights(true);
    if (autoPlay && el.paused) {
      el.play().catch(() => {});
    }
  }

  function renderActivePlayerPlayButton() {
    const btn = document.getElementById("btn-nav-play-pause");
    const el = getActiveMediaElement();
    if (!btn) return;
    btn.textContent = el && !el.paused ? t("nav_pause") : t("nav_play");
  }

  function updateTimeReadout() {
    const el = getActiveMediaElement();
    const readout = document.getElementById("nav-time-readout");
    if (!readout) return;
    const bundle = typeof state.activeTab === "number" ? state.projectBundles.get(state.activeTab) : null;
    const cur =
      el && el.readyState >= 1
        ? el.currentTime || 0
        : (typeof state.activeTab === "number"
            ? state.tabPlaybackTime.get(state.activeTab)
            : null) ?? (el ? el.currentTime || 0 : 0);
    const dur = (el && Number.isFinite(el.duration) && el.duration > 0)
      ? el.duration
      : (bundle?.project.duration_sec || 0);
    readout.textContent = `${formatTimeHms(cur)} / ${formatTimeHms(dur)}`;
  }

  function scrollIntoPaneCenter(scrollContainer, childEl) {
    if (!scrollContainer || !childEl) return;
    const cRect = scrollContainer.getBoundingClientRect();
    const eRect = childEl.getBoundingClientRect();
    const relTop = eRect.top - cRect.top;
    const comfortTop = cRect.height * 0.22;
    const comfortBottom = cRect.height * 0.75;
    if (relTop < comfortTop || eRect.bottom - cRect.top > comfortBottom) {
      const targetScroll =
        scrollContainer.scrollTop + relTop - cRect.height * 0.35 + eRect.height * 0.5;
      scrollContainer.scrollTo({ top: Math.max(0, targetScroll), behavior: "smooth" });
    }
  }

  function isPaneScrollSuppressed(paneName) {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    return (
      state.suppressScrollPaneUntil.pane === paneName &&
      now < state.suppressScrollPaneUntil.until
    );
  }

  function syncPlaybackHighlights(forceScroll = false) {
    if (typeof state.activeTab !== "number") return;
    const bundle = state.projectBundles.get(state.activeTab);
    const el = getActiveMediaElement();
    if (!bundle || !el) return;

    const currentTime =
      el.readyState >= 1
        ? el.currentTime || 0
        : state.tabPlaybackTime.get(state.activeTab) ?? (el.currentTime || 0);
    state.tabPlaybackTime.set(state.activeTab, currentTime);

    // 1. Sentence-level subtle sync
    const sIdx = findActiveSentenceIndex(bundle.sentences, currentTime);
    const nextSentenceId = sIdx >= 0 ? bundle.sentences[sIdx].id : null;

    if (nextSentenceId !== state.activeSentenceId || forceScroll) {
      if (state.activeSentenceId !== null && state.activeSentenceId !== nextSentenceId) {
        document
          .querySelector(`[data-sentence-id="${state.activeSentenceId}"]`)
          ?.classList.remove("is-active");
      }
      state.activeSentenceId = nextSentenceId;
      if (nextSentenceId !== null) {
        const activeRow = document.querySelector(`[data-sentence-id="${nextSentenceId}"]`);
        activeRow?.classList.add("is-active");
        if (
          (state.followSync || forceScroll) &&
          state.editingSentenceId === null &&
          !isPaneScrollSuppressed("transcript") &&
          activeRow
        ) {
          scrollIntoPaneCenter(document.getElementById("transcript-scroll-container"), activeRow);
        }
      } else if (
        forceScroll &&
        state.editingSentenceId === null &&
        !isPaneScrollSuppressed("transcript") &&
        bundle.sentences.length > 0
      ) {
        const nearest =
          bundle.sentences.find((s) => s.end_sec >= currentTime) ||
          bundle.sentences[bundle.sentences.length - 1];
        const nearestRow = nearest
          ? document.querySelector(`[data-sentence-id="${nearest.id}"]`)
          : null;
        if (nearestRow) {
          scrollIntoPaneCenter(document.getElementById("transcript-scroll-container"), nearestRow);
        }
      }
    }

    // 2. Slower section-to-section summary sync
    const secIdx = findActiveSectionIndex(bundle.sections, currentTime);
    const nextSectionId = secIdx >= 0 ? bundle.sections[secIdx].id : null;

    if (nextSectionId !== state.activeSectionId || forceScroll) {
      if (state.activeSectionId !== null && state.activeSectionId !== nextSectionId) {
        document
          .querySelector(`[data-section-id="${state.activeSectionId}"]`)
          ?.classList.remove("is-active");
      }
      state.activeSectionId = nextSectionId;
      if (nextSectionId !== null) {
        const activeCard = document.querySelector(`[data-section-id="${nextSectionId}"]`);
        activeCard?.classList.add("is-active");
        if (
          (state.followSync || forceScroll) &&
          state.editingSectionId === null &&
          !isPaneScrollSuppressed("summary") &&
          activeCard
        ) {
          scrollIntoPaneCenter(document.getElementById("summary-scroll-container"), activeCard);
        }
      }
    }
  }

  /* --------------------------------------------------------------------------
     Exports: Transcript, Section Summary, and Video Frame as PNG
     -------------------------------------------------------------------------- */
  async function exportVideoFramePng(useDialog = false) {
    if (typeof state.activeTab !== "number") return;
    const bundle = state.projectBundles.get(state.activeTab);
    if (!bundle || bundle.project.media_kind !== "video") return;

    const videoEl = document.getElementById("lecture-video");
    const ts = videoEl ? videoEl.currentTime || 0 : 0;
    const btn = document.getElementById("btn-export-frame-png");
    if (btn) btn.disabled = true;

    try {
      const res = await apiFetch(`/api/projects/${bundle.project.id}/export/frame`, {
        method: "POST",
        body: JSON.stringify({
          timestamp_sec: ts,
          use_dialog: useDialog,
        }),
      });
      if (res.saved) {
        showToast(`${t("toast_frame_exported")}${res.path}`, "success");
      }
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function openExportModal(kind) {
    if (typeof state.activeTab !== "number") return;
    if (hasDirtyActiveEditor(state.activeTab)) {
      closeAndSaveActiveEditor(state.activeTab);
    }
    state.exportModal.kind = kind;
    const fmtSel = document.getElementById("select-export-format");
    const titleEl = document.getElementById("export-modal-title");
    if (!fmtSel || !titleEl) return;

    titleEl.textContent =
      kind === "summary" ? t("export_modal_summary_title") : t("export_modal_transcript_title");

    fmtSel.innerHTML = "";
    const formats =
      kind === "summary"
        ? [
            ["md", t("export_format_md")],
            ["txt", t("export_format_txt")],
          ]
        : [
            ["md", t("export_format_md")],
            ["txt", t("export_format_txt")],
            ["srt", t("export_format_srt")],
          ];

    for (const [val, label] of formats) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      fmtSel.appendChild(opt);
    }
    fmtSel.value = "md";
    await refreshExportModalPreview();

    const dlg = document.getElementById("export-dialog");
    if (dlg && !dlg.open) dlg.showModal();
  }

  async function refreshExportModalPreview() {
    if (typeof state.activeTab !== "number") return;
    await flushPendingEditSaves();
    const fmt = document.getElementById("select-export-format")?.value || "md";
    const endpoint =
      state.exportModal.kind === "summary"
        ? `/api/projects/${state.activeTab}/export/summary?format=${encodeURIComponent(fmt)}`
        : `/api/projects/${state.activeTab}/export/transcript?format=${encodeURIComponent(fmt)}`;

    try {
      const data = await apiFetch(endpoint);
      state.exportModal.format = data.format;
      state.exportModal.content = data.content || "";
      state.exportModal.defaultPath = data.default_path || "";
      state.exportModal.suggestedFilename = data.suggested_filename || "export.md";

      const pathInp = document.getElementById("input-export-path");
      const previewEl = document.getElementById("export-preview-box");
      if (pathInp) pathInp.value = state.exportModal.defaultPath;
      if (previewEl) previewEl.textContent = state.exportModal.content;
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function saveExportToDisk(useDialog = false) {
    if (typeof state.activeTab !== "number") return;
    await flushPendingEditSaves();
    const fmt = document.getElementById("select-export-format")?.value || "md";
    const explicitPath = (document.getElementById("input-export-path")?.value || "").trim();
    const endpoint =
      state.exportModal.kind === "summary"
        ? `/api/projects/${state.activeTab}/export/summary-file`
        : `/api/projects/${state.activeTab}/export/transcript-file`;

    try {
      const res = await apiFetch(endpoint, {
        method: "POST",
        body: JSON.stringify({
          format: fmt,
          path: useDialog ? undefined : explicitPath,
          use_dialog: useDialog,
        }),
      });
      if (res.saved) {
        showToast(`${t("toast_exported_to")}${res.path}`, "success");
        document.getElementById("export-dialog")?.close();
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function triggerOnDemandSummarize(doClean = true) {
    if (typeof state.activeTab !== "number") return;
    const projectId = state.activeTab;
    if (state.summarizingProjectIds.has(projectId)) return;
    closeAndSaveActiveEditor(projectId);

    const minSec = Number(document.getElementById("workspace-min-section-sec")?.value || 120);
    const existingBundle = state.projectBundles.get(projectId);
    const rawWsVal = document.getElementById("workspace-llm-model")?.value || "";
    const selectedLlm =
      (rawWsVal && rawWsVal !== "__custom__" ? rawWsVal : "") ||
      existingBundle?.project?.llm_model ||
      state.settings.llm_model ||
      "google/gemini-2.5-flash";

    state.summarizingProjectIds.add(projectId);
    syncSummarizeButtonState(projectId);
    if (existingBundle && existingBundle.sections.length === 0) {
      renderSummaryList(existingBundle);
    }

    try {
      await flushPendingEditSaves();
      const updatedBundle = await apiFetch(`/api/projects/${projectId}/summarize`, {
        method: "POST",
        body: JSON.stringify({
          clean_transcript: Boolean(doClean),
          summarize_sections: true,
          min_section_seconds: minSec,
          llm_model: selectedLlm,
        }),
      });
      if (!state.allProjects.some((p) => p.id === projectId)) {
        return;
      }
      state.settings.llm_model = selectedLlm;
      syncSetupLlmSelect(selectedLlm);
      state.tabSummarySearchPinnedIds.delete(projectId);
      if (doClean) {
        state.tabSearchPinnedIds.delete(projectId);
      }
      state.projectBundles.set(projectId, updatedBundle);
      if (Array.isArray(updatedBundle.sections) && updatedBundle.sections.length > 0) {
        const cols = getOrInitTabColumns(updatedBundle);
        if (!cols.summary) {
          cols.summary = true;
          restoreAbsorbedWeightOnOpen(cols, "summary");
        }
      }
      if (state.activeTab === projectId) {
        renderWorkspace(updatedBundle);
      }
      showToast(t("toast_summary_ready"), "success");
    } catch (err) {
      if (state.allProjects.some((p) => p.id === projectId)) {
        showToast(err.message, "error");
      }
    } finally {
      state.summarizingProjectIds.delete(projectId);
      if (state.activeTab === projectId) {
        syncSummarizeButtonState(projectId);
        const curBundle = state.projectBundles.get(projectId);
        if (curBundle && curBundle.sections.length === 0) {
          renderSummaryList(curBundle);
        }
      }
    }
  }

  /* --------------------------------------------------------------------------
     Projects Library, Renaming & Deletion
     -------------------------------------------------------------------------- */
  function renderLibraryDialogList() {
    const listEl = document.getElementById("library-projects-list");
    if (!listEl) return;
    if (state.allProjects.length === 0) {
      listEl.innerHTML = `<div class="empty-pane-state"><p>${escapeHtml(t("library_empty"))}</p></div>`;
      return;
    }

    listEl.innerHTML = "";
    for (const p of state.allProjects) {
      const item = document.createElement("div");
      item.className = "library-item";
      item.innerHTML = `
        <div style="min-width: 0; flex: 1;">
          <div style="display: flex; align-items: center; gap: 0.4rem;">
            <span class="tab-kind-pill">${escapeHtml(sourceBadgeText(p.source_type))}</span>
            <strong style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(p.title)}</strong>
            <span class="badge badge-muted">${escapeHtml(p.spoken_language.toUpperCase())}</span>
          </div>
          <div class="field-hint">${escapeHtml(findModelLabel(p.stt_model))} · ${escapeHtml(formatTimeHms(p.duration_sec))} · ${escapeHtml(p.status)}</div>
        </div>
        <div style="display: inline-flex; gap: 0.4rem; flex-shrink: 0;">
          <button type="button" class="btn btn-xs btn-primary" data-lib-open="${p.id}">
            ${escapeHtml(p.tab_open ? t("library_tab_active") : t("library_open_tab"))}
          </button>
          <button type="button" class="btn btn-xs btn-danger" data-lib-del="${p.id}">
            ${escapeHtml(t("library_delete"))}
          </button>
        </div>
      `;
      item.querySelector("[data-lib-open]")?.addEventListener("click", async () => {
        if (!p.tab_open) {
          await apiFetch(`/api/projects/${p.id}`, {
            method: "PUT",
            body: JSON.stringify({ tab_open: true }),
          });
          p.tab_open = true;
          if (!state.openProjects.some((x) => x.id === p.id)) {
            state.openProjects.push(p);
          }
        }
        document.getElementById("library-dialog")?.close();
        await switchToTab(p.id);
      });
      item.querySelector("[data-lib-del]")?.addEventListener("click", async () => {
        await deleteProjectPermanently(p.id);
        renderLibraryDialogList();
      });
      listEl.appendChild(item);
    }
  }

  function startTabRename(projectId) {
    state.renamingProjectId = projectId;
    renderProjectTabs();
  }

  function cancelTabRename() {
    if (state.renamingProjectId === null) return;
    state.renamingProjectId = null;
    renderProjectTabs();
  }

  async function commitTabRename(projectId, rawTitle) {
    state.renamingProjectId = null;
    const bundle = state.projectBundles.get(projectId);
    const openProj = state.openProjects.find((p) => p.id === projectId);
    const allProj = state.allProjects.find((p) => p.id === projectId);
    const currentTitle = bundle?.project.title || openProj?.title || allProj?.title || "";
    const nextTitle = String(rawTitle || "").trim();
    if (!nextTitle || nextTitle === currentTitle) {
      renderProjectTabs();
      return;
    }
    try {
      const res = await apiFetch(`/api/projects/${projectId}`, {
        method: "PUT",
        body: JSON.stringify({ title: nextTitle }),
      });
      if (bundle) bundle.project = res.project;
      const oIdx = state.openProjects.findIndex((p) => p.id === projectId);
      if (oIdx >= 0) state.openProjects[oIdx] = res.project;
      const aIdx = state.allProjects.findIndex((p) => p.id === projectId);
      if (aIdx >= 0) state.allProjects[aIdx] = res.project;
      renderProjectTabs();
      if (state.activeTab === projectId) {
        const wsTitle = document.getElementById("workspace-project-title");
        if (wsTitle) wsTitle.textContent = res.project.title;
        const audioTitle = document.getElementById("audio-stage-title");
        if (audioTitle) audioTitle.textContent = res.project.title;
        const loadingTitle = document.getElementById("loading-project-title");
        if (loadingTitle) loadingTitle.textContent = res.project.title;
      }
    } catch (err) {
      renderProjectTabs();
      showToast(err.message, "error");
    }
  }

  let pendingDeleteConfirmResolve = null;
  const deletingProjectIds = new Set();

  function unloadProjectMediaIfLoaded(projectId) {
    const pidStr = String(projectId);
    for (const mediaId of ["lecture-video", "lecture-audio"]) {
      const el = document.getElementById(mediaId);
      if (!el) continue;
      if (
        state.loadedMediaProjectId === projectId ||
        state.activeTab === projectId ||
        el.getAttribute("data-project-id") === pidStr
      ) {
        if (!el.paused) el.pause();
        if (el.getAttribute("data-project-id") === pidStr || state.loadedMediaProjectId === projectId) {
          el.removeAttribute("src");
          el.removeAttribute("data-project-id");
          try {
            el.load();
          } catch (_e) {}
        }
      }
    }
    if (state.loadedMediaProjectId === projectId) {
      state.loadedMediaProjectId = null;
    }
  }

  function setDeleteConfirmInlineError(msg) {
    const errEl = document.getElementById("delete-project-inline-error");
    const inp = document.getElementById("input-delete-project-confirm");
    if (!errEl) return;
    if (msg) {
      errEl.textContent = msg;
      errEl.classList.remove("hidden");
      inp?.setAttribute("aria-invalid", "true");
    } else {
      errEl.textContent = "";
      errEl.classList.add("hidden");
      inp?.removeAttribute("aria-invalid");
    }
  }

  function syncDeleteConfirmDialogButtonState() {
    const inp = document.getElementById("input-delete-project-confirm");
    const btn = document.getElementById("btn-confirm-delete-project");
    if (!inp || !btn) return;
    const valid = isValidDeleteConfirmation(inp.value, state.uiLang);
    btn.disabled = !valid;
    if (valid) {
      setDeleteConfirmInlineError("");
    }
  }

  function promptDeleteProjectConfirmation(projectId) {
    const dlg = document.getElementById("delete-project-dialog");
    const inp = document.getElementById("input-delete-project-confirm");
    const titleEl = document.getElementById("delete-project-target-title");
    if (!dlg || !inp) {
      return Promise.resolve(false);
    }

    if (pendingDeleteConfirmResolve) {
      const prev = pendingDeleteConfirmResolve;
      pendingDeleteConfirmResolve = null;
      prev(false);
    }

    const bundle = state.projectBundles.get(projectId);
    const openProj = state.openProjects.find((p) => p.id === projectId);
    const allProj = state.allProjects.find((p) => p.id === projectId);
    const title = bundle?.project?.title || openProj?.title || allProj?.title || "";
    if (titleEl) {
      titleEl.textContent = title;
      titleEl.classList.toggle("hidden", !title);
    }

    inp.value = "";
    setDeleteConfirmInlineError("");
    syncDeleteConfirmDialogButtonState();

    return new Promise((resolve) => {
      pendingDeleteConfirmResolve = resolve;
      if (!dlg.open) {
        dlg.showModal();
      }
      setTimeout(() => {
        if (dlg.open) inp.focus();
      }, 0);
    });
  }

  async function deleteProjectPermanently(projectId) {
    if (deletingProjectIds.has(projectId)) return false;
    const confirmed = await promptDeleteProjectConfirmation(projectId);
    if (!confirmed || deletingProjectIds.has(projectId)) return false;

    deletingProjectIds.add(projectId);
    unloadProjectMediaIfLoaded(projectId);
    if (state.activeTab === projectId) {
      state.editingSentenceId = null;
      state.editingSectionId = null;
      state.justCreatedSentenceId = null;
      state.justCreatedSentencePrevEndSec = null;
      state.justCreatedSectionId = null;
      state.renamingProjectId = null;
      state.editorSessionId = ++editorSessionSeq;
    } else if (state.renamingProjectId === projectId) {
      state.renamingProjectId = null;
    }
    try {
      await apiFetch(`/api/projects/${projectId}`, { method: "DELETE" });
      unloadProjectMediaIfLoaded(projectId);
      state.summarizingProjectIds.delete(projectId);
      state.tabSearchQuery.delete(projectId);
      state.tabSearchOpen.delete(projectId);
      state.tabSearchPinnedIds.delete(projectId);
      state.tabSummarySearchQuery.delete(projectId);
      state.tabSummarySearchOpen.delete(projectId);
      state.tabSummarySearchPinnedIds.delete(projectId);
      state.tabPlaybackTime.delete(projectId);
      state.tabColumns.delete(projectId);
      state.projectBundles.delete(projectId);
      state.openProjects = state.openProjects.filter((p) => p.id !== projectId);
      state.allProjects = state.allProjects.filter((p) => p.id !== projectId);
      showToast(t("toast_project_deleted"), "info");
      if (state.activeTab === projectId) {
        state.activeTab = null;
        const nextTab = state.openProjects.length > 0
          ? state.openProjects[state.openProjects.length - 1].id
          : "new";
        await switchToTab(nextTab);
      } else {
        renderProjectTabs();
      }
      return true;
    } catch (err) {
      showToast(err.message, "error");
      return false;
    } finally {
      deletingProjectIds.delete(projectId);
    }
  }

  /* --------------------------------------------------------------------------
     Local File Upload / Native Picker / Drag-and-Drop
     -------------------------------------------------------------------------- */
  function applySelectedLocalMediaPath(fullPath, explicitFilename = "") {
    const cleanPath = String(fullPath || "").trim();
    if (!cleanPath) return;
    const filename = String(explicitFilename || "").trim() || extractFilenameFromPath(cleanPath);
    state.selectedLocalFilename = filename;

    const pathInp = document.getElementById("input-local-path");
    if (pathInp) pathInp.value = cleanPath;

    const statusText = document.getElementById("dropzone-status-text");
    if (statusText) {
      statusText.textContent = filename ? `✓ ${filename}` : `✓ ${cleanPath}`;
    }

    const titleInp = document.getElementById("input-project-title");
    if (titleInp && filename) {
      const currentVal = titleInp.value.trim();
      if (!currentVal || titleInp.getAttribute("data-autofilled") === "true") {
        const derived = deriveTitleFromFilename(filename);
        if (derived) {
          titleInp.value = derived;
          titleInp.setAttribute("data-autofilled", "true");
        }
      }
    }
  }

  async function handleNativeDroppedPaths(paths) {
    if (!Array.isArray(paths) || paths.length === 0) return;
    const p = String(paths[0] || "").trim();
    if (!p) return;
    for (const dlgId of [
      "auth-dialog",
      "library-dialog",
      "appearance-dialog",
      "export-dialog",
      "delete-project-dialog",
    ]) {
      const dlg = document.getElementById(dlgId);
      if (dlg && dlg.open) dlg.close();
    }
    if (state.activeTab !== "new") {
      await switchToTab("new");
    }
    state.sourceType = inferLocalMediaSourceType(p, "", state.sourceType);
    updateSourceTypeUi();
    applySelectedLocalMediaPath(p);
  }

  async function uploadBrowserFileToWorkspace(file) {
    if (!file) return;
    const statusText = document.getElementById("dropzone-status-text");
    if (statusText) statusText.textContent = `${t("uploading_file_msg")} (${file.name})`;

    try {
      const uploadUrl = `${getMediaServerBase()}/api/upload-media?filename=${encodeURIComponent(file.name)}`;
      const resp = await fetch(uploadUrl, {
        method: "POST",
        body: file,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data.detail || `Upload failed (${resp.status})`);
      }
      const nextType = inferLocalMediaSourceType(file.name, file.type || "", state.sourceType);
      if (state.sourceType !== nextType) {
        state.sourceType = nextType;
        updateSourceTypeUi();
      }
      applySelectedLocalMediaPath(data.path, file.name);
    } catch (err) {
      if (statusText) {
        statusText.textContent = state.selectedLocalFilename
          ? `✓ ${state.selectedLocalFilename}`
          : t("dropzone_hint");
      }
      showToast(err.message, "error");
    }
  }

  /* --------------------------------------------------------------------------
     Background Progress Polling & Tauri Live Events
     -------------------------------------------------------------------------- */
  async function pollProcessingProjects() {
    const hasProcessing = state.openProjects.some((p) => p.status === "processing");
    if (!hasProcessing) return;

    try {
      const data = await apiFetch("/api/projects?open_only=1");
      const freshList = data.projects || [];
      let tabsChanged = false;

      for (const fresh of freshList) {
        const prev = state.openProjects.find((p) => p.id === fresh.id);
        const wasProcessing = !prev || prev.status === "processing";
        const transitionedFromProcessing = Boolean(prev && prev.status === "processing" && fresh.status !== "processing");
        if (!prev || prev.status !== fresh.status || prev.title !== fresh.title) {
          tabsChanged = true;
        }

        const oIdx = state.openProjects.findIndex((p) => p.id === fresh.id);
        if (oIdx >= 0) state.openProjects[oIdx] = fresh;
        const aIdx = state.allProjects.findIndex((p) => p.id === fresh.id);
        if (aIdx >= 0) state.allProjects[aIdx] = fresh;

        const existingBundle = state.projectBundles.get(fresh.id);
        if (existingBundle) existingBundle.project = fresh;

        if (transitionedFromProcessing) {
          await fetchProjectBundle(fresh.id);
        }
        // Only re-render the active viewport if THIS active tab itself is processing or just finished;
        // never clobber an already-ready active tab (or its open inline editors) while another tab runs!
        if (state.activeTab === fresh.id && (wasProcessing || fresh.status === "processing")) {
          renderCurrentProjectView();
        }
      }
      if (tabsChanged) {
        renderProjectTabs();
      }
    } catch (_e) {}
  }

  function setupTauriEventListeners() {
    const listen = window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.listen;
    if (typeof listen !== "function") return;

    listen("project-progress", (ev) => {
      const p = ev.payload || {};
      const pid = Number(p.project_id);
      const bundle = state.projectBundles.get(pid);
      if (bundle) {
        bundle.project.status = p.status || bundle.project.status;
        bundle.project.stage = p.stage || bundle.project.stage;
        bundle.project.progress_pct = p.progress_pct ?? bundle.project.progress_pct;
        bundle.project.status_message = p.status_message ?? bundle.project.status_message;
        bundle.project.error_message = p.error_message ?? bundle.project.error_message;
      }
      const inOpen = state.openProjects.find((x) => x.id === pid);
      if (inOpen) {
        inOpen.status = p.status || inOpen.status;
        inOpen.stage = p.stage || inOpen.stage;
        inOpen.progress_pct = p.progress_pct ?? inOpen.progress_pct;
        inOpen.status_message = p.status_message ?? inOpen.status_message;
        inOpen.error_message = p.error_message ?? inOpen.error_message;
      }
      renderProjectTabs();
      if (state.activeTab === pid && p.status !== "ready") {
        renderCurrentProjectView();
      }
    });

    listen("project-updated", async (ev) => {
      const pid = Number(ev.payload?.project_id);
      if (!pid) return;
      await fetchProjectBundle(pid);
      if (state.activeTab === pid) {
        renderCurrentProjectView();
      }
    });

    // Native Tauri window file drag & drop (zero file copying — uses OS path directly,
    // and automatically opens the New Lecture setup tab if dropped while viewing another tab!)
    listen("tauri://drag-enter", () => {
      document.getElementById("file-upload-dropzone")?.classList.add("dragover");
    });
    listen("tauri://drag-leave", () => {
      document.getElementById("file-upload-dropzone")?.classList.remove("dragover");
    });
    listen("tauri://drag-drop", (ev) => {
      document.getElementById("file-upload-dropzone")?.classList.remove("dragover");
      const paths = Array.isArray(ev.payload?.paths)
        ? ev.payload.paths
        : Array.isArray(ev.payload)
          ? ev.payload
          : [];
      handleNativeDroppedPaths(paths);
    });
  }

  /* --------------------------------------------------------------------------
     DOM Event Wiring & Bootstrap
     -------------------------------------------------------------------------- */
  function bindUiEvents() {
    // Close buttons for native <dialog> modals + light-dismiss fallback if closedby unsupported
    document.querySelectorAll("[data-close-dialog]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-close-dialog");
        document.getElementById(id)?.close();
      });
    });
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      const isOutsideDialog = (ev, dlg) => {
        if (ev.clientX === 0 && ev.clientY === 0) return false;
        const rect = dlg.getBoundingClientRect();
        return (
          ev.clientX < rect.left ||
          ev.clientX > rect.right ||
          ev.clientY < rect.top ||
          ev.clientY > rect.bottom
        );
      };
      document.querySelectorAll('dialog.modal-dialog[closedby="any"]').forEach((dlg) => {
        let pressedOutside = false;
        dlg.addEventListener("pointerdown", (ev) => {
          pressedOutside = ev.target === dlg && isOutsideDialog(ev, dlg);
        });
        dlg.addEventListener("pointerup", (ev) => {
          if (pressedOutside && ev.target === dlg && isOutsideDialog(ev, dlg)) {
            dlg.close();
          }
          pressedOutside = false;
        });
      });
    }

    // UI Language Switch
    document.querySelectorAll("[data-set-ui-lang]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const lang = btn.getAttribute("data-set-ui-lang");
        if (lang) setUiLanguage(lang);
      });
    });

    // Header modals
    document.getElementById("btn-open-appearance")?.addEventListener("click", () => {
      openOptionsDialog(false);
    });
    document.getElementById("btn-open-auth")?.addEventListener("click", () => {
      openAuthDialog();
    });
    document.getElementById("btn-open-library")?.addEventListener("click", async () => {
      try {
        const res = await apiFetch("/api/projects");
        state.allProjects = res.projects || [];
      } catch (_e) {}
      renderLibraryDialogList();
      const libDlg = document.getElementById("library-dialog");
      if (libDlg && !libDlg.open) libDlg.showModal();
    });
    const openProviderPortalUrl = (providerOverride = null) => {
      const pid = providerOverride || state.auth.active_provider_id || state.settings.stt_provider || "openrouter";
      const preset = state.providers.find((p) => p.id === pid);
      const url = preset?.portal_url || state.auth.portal_url || "https://openrouter.ai/keys";
      apiFetch("/api/open-url", {
        method: "POST",
        body: JSON.stringify({ url }),
      }).catch(() => window.open(url, "_blank", "noopener,noreferrer"));
    };
    document.getElementById("btn-open-provider-portal")?.addEventListener("click", () => openProviderPortalUrl());
    document.getElementById("btn-auth-modal-portal")?.addEventListener("click", () => {
      const selectedPid = document.getElementById("select-auth-provider")?.value || null;
      openProviderPortalUrl(selectedPid);
    });

    // External links (e.g. GitHub repo, Documentation, CC0-1.0 License in Options):
    // open via OS browser through `/api/open-url` on primary click (including keyboard Enter
    // and WebKit Text-node targets) and middle-click (`auxclick`) inside Tauri desktop WebView.
    const handleExternalLinkActivation = (ev) => {
      const isPrimaryClick = ev.type === "click" && ev.button === 0;
      const isMiddleClick = ev.type === "auxclick" && ev.button === 1;
      if (!isPrimaryClick && !isMiddleClick) return;
      const targetEl =
        ev.target instanceof Element
          ? ev.target
          : ev.target && ev.target.parentElement instanceof Element
            ? ev.target.parentElement
            : null;
      if (!targetEl) return;
      const extLink = targetEl.closest("a.external-link");
      if (extLink && getTauriInvoke()) {
        const href = (extLink.getAttribute("href") || "").trim();
        if (href.startsWith("http://") || href.startsWith("https://")) {
          ev.preventDefault();
          apiFetch("/api/open-url", {
            method: "POST",
            body: JSON.stringify({ url: href }),
          }).catch(() => {
            window.open(href, "_blank", "noopener,noreferrer");
          });
        }
      }
    };
    document.addEventListener("click", handleExternalLinkActivation);
    document.addEventListener("auxclick", handleExternalLinkActivation);

    // Appearance controls
    document.querySelectorAll("[data-set-theme]").forEach((btn) => {
      btn.addEventListener("click", () => setAppearanceAttr("data-theme", "lt_theme", btn.getAttribute("data-set-theme")));
    });
    document.querySelectorAll("[data-set-palette]").forEach((btn) => {
      btn.addEventListener("click", () => setAppearanceAttr("data-color-theme", "lt_color_theme", btn.getAttribute("data-set-palette")));
    });
    document.querySelectorAll("[data-set-font]").forEach((btn) => {
      btn.addEventListener("click", () => setAppearanceAttr("data-lecture-font", "lt_font", btn.getAttribute("data-set-font")));
    });
    document.querySelectorAll("[data-set-size]").forEach((btn) => {
      btn.addEventListener("click", () => setAppearanceAttr("data-lecture-font-size", "lt_font_size", btn.getAttribute("data-set-size")));
    });
    document.getElementById("btn-open-exports-dir")?.addEventListener("click", () => {
      apiFetch("/api/open-folder", { method: "POST", body: JSON.stringify({}) }).catch((e) =>
        showToast(e.message, "error")
      );
    });

    // New Tab button
    document.getElementById("btn-new-lecture-tab")?.addEventListener("click", () => switchToTab("new"));

    // Source format selector
    document.querySelectorAll(".source-type-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.sourceType = btn.getAttribute("data-source-type") || "youtube";
        updateSourceTypeUi();
      });
    });

    // Spoken language, STT model, LLM model & YouTube cookies change listeners
    document.getElementById("select-spoken-language")?.addEventListener("change", checkParakeetLanguageCompatibility);
    document.getElementById("select-stt-model")?.addEventListener("change", updateSttModelDescription);
    document.getElementById("input-custom-stt-model")?.addEventListener("input", checkParakeetLanguageCompatibility);
    document.getElementById("select-llm-model")?.addEventListener("change", updateLlmModelInputVisibility);
    document.getElementById("workspace-llm-model")?.addEventListener("change", (ev) => {
      const sel = ev.target;
      if (sel.value === "__custom__") {
        const prev = sel.getAttribute("data-prev-llm") || state.settings.llm_model || "google/gemini-2.5-flash";
        const entered = window.prompt(t("custom_llm_prompt"), prev);
        if (entered && entered.trim()) {
          setLlmSelectValue(sel, entered.trim());
        } else {
          setLlmSelectValue(sel, prev);
        }
      } else if (sel.value) {
        sel.setAttribute("data-prev-llm", sel.value);
      }
    });
    const onYoutubeCookiesChange = (ev) => {
      const val = ev.target.value || "auto";
      state.settings.youtube_cookies_browser = val;
      syncYoutubeCookiesSelects(val);
      apiFetch("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ youtube_cookies_browser: val }),
      }).catch(() => {});
    };
    document.getElementById("select-youtube-cookies")?.addEventListener("change", onYoutubeCookiesChange);
    document.getElementById("loading-select-youtube-cookies")?.addEventListener("change", onYoutubeCookiesChange);

    // Track manual edits to project title & local path
    document.getElementById("input-project-title")?.addEventListener("input", (ev) => {
      ev.target.removeAttribute("data-autofilled");
    });
    document.getElementById("input-local-path")?.addEventListener("input", (ev) => {
      const typed = ev.target.value.trim();
      if (!typed) {
        state.selectedLocalFilename = "";
        const dzTxt = document.getElementById("dropzone-status-text");
        if (dzTxt) dzTxt.textContent = t("dropzone_hint");
        const titleInp = document.getElementById("input-project-title");
        if (titleInp && titleInp.getAttribute("data-autofilled") === "true") {
          titleInp.value = "";
          titleInp.removeAttribute("data-autofilled");
        }
        return;
      }
      const fname = extractFilenameFromPath(typed);
      if (isLikelyAudioFilename(fname) || isLikelyVideoFilename(fname)) {
        const nextType = inferLocalMediaSourceType(fname, "", state.sourceType);
        if (state.sourceType !== nextType) {
          state.sourceType = nextType;
          updateSourceTypeUi();
        }
      }
      state.selectedLocalFilename = fname;
      const dzTxt = document.getElementById("dropzone-status-text");
      if (dzTxt) dzTxt.textContent = fname ? `✓ ${fname}` : `✓ ${typed}`;
      const titleInp = document.getElementById("input-project-title");
      if (titleInp && fname) {
        const curTitle = titleInp.value.trim();
        if (!curTitle || titleInp.getAttribute("data-autofilled") === "true") {
          const derived = deriveTitleFromFilename(fname);
          if (derived) {
            titleInp.value = derived;
            titleInp.setAttribute("data-autofilled", "true");
          }
        }
      }
    });

    // Native OS file picker + Browser/Dropzone file upload fallback
    document.getElementById("btn-browse-native-file")?.addEventListener("click", async () => {
      try {
        const res = await apiFetch("/api/dialogs/pick-media", {
          method: "POST",
          body: JSON.stringify({ media_type: state.sourceType }),
        });
        if (res.selected && res.path) {
          const pickedName = res.filename || extractFilenameFromPath(res.path);
          const nextType = inferLocalMediaSourceType(pickedName, "", state.sourceType);
          if (state.sourceType !== nextType) {
            state.sourceType = nextType;
            updateSourceTypeUi();
          }
          applySelectedLocalMediaPath(res.path, pickedName);
        } else if (res.unavailable) {
          document.getElementById("hidden-browser-file-input")?.click();
        }
      } catch (_e) {
        document.getElementById("hidden-browser-file-input")?.click();
      }
    });

    const dropzone = document.getElementById("file-upload-dropzone");
    const hiddenFileInput = document.getElementById("hidden-browser-file-input");
    dropzone?.addEventListener("click", () => hiddenFileInput?.click());
    dropzone?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        hiddenFileInput?.click();
      }
    });
    dropzone?.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      dropzone.classList.add("dragover");
    });
    dropzone?.addEventListener("dragleave", () => dropzone.classList.remove("dragover"));
    dropzone?.addEventListener("drop", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      dropzone.classList.remove("dragover");
      if (getTauriInvoke()) return;
      const f = ev.dataTransfer?.files?.[0];
      if (f) uploadBrowserFileToWorkspace(f);
    });
    hiddenFileInput?.addEventListener("change", () => {
      const f = hiddenFileInput.files?.[0];
      if (f) uploadBrowserFileToWorkspace(f);
    });

    // Window-level file drag & drop fallback in browser/headless mode (switches to New Lecture tab if needed)
    window.addEventListener("dragover", (ev) => {
      const types = ev.dataTransfer?.types;
      if (types && Array.from(types).includes("Files")) {
        ev.preventDefault();
      }
    });
    window.addEventListener("drop", async (ev) => {
      const f = ev.dataTransfer?.files?.[0];
      if (!f || getTauriInvoke()) return;
      ev.preventDefault();
      if (state.activeTab !== "new") {
        await switchToTab("new");
      }
      await uploadBrowserFileToWorkspace(f);
    });

    // Submit New Lecture Form
    document.getElementById("btn-recheck-requirements")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget;
      if (btn) btn.disabled = true;
      try {
        await recheckSystemRequirements(true);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    document.getElementById("new-lecture-form")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (!state.requirements.ffmpeg_ok || !state.requirements.ffprobe_ok) {
        const nowOk = await recheckSystemRequirements(false);
        if (!nowOk) {
          showToast(t("toast_ffmpeg_required"), "error");
          document.getElementById("requirements-warning-banner")?.scrollIntoView({ block: "nearest" });
          return;
        }
      }
      const targetProvider = state.settings.stt_provider || "openrouter";
      if (!isProviderUnlocked(targetProvider)) {
        showToast(t("toast_unlock_required"), "error");
        if (state.auth.has_saved_key && !state.auth.disk_unlocked) {
          openAuthDialog("unlock");
        } else {
          syncProviderInputsToUi(targetProvider);
          openAuthDialog("save");
        }
        return;
      }

      const sourceInput =
        state.sourceType === "youtube"
          ? (document.getElementById("input-youtube-url")?.value || "").trim()
          : (document.getElementById("input-local-path")?.value || "").trim();

      if (!sourceInput) {
        showToast(t("toast_missing_input"), "error");
        return;
      }

      const submitBtn = document.getElementById("btn-submit-new-lecture");
      if (submitBtn) submitBtn.disabled = true;

      try {
        const chosenLang = document.getElementById("select-spoken-language")?.value || "it";
        const chosenStt = getSelectedSttModelId();
        const chosenLlm = getSelectedLlmModelId();
        const chosenClean = Boolean(document.getElementById("chk-clean-transcript")?.checked);
        const chosenSumm = Boolean(document.getElementById("chk-summarize-sections")?.checked);
        const chosenMinSec = Number(document.getElementById("select-min-section-sec")?.value || 120);
        const chosenYtCookies = document.getElementById("select-youtube-cookies")?.value || "auto";

        const res = await apiFetch("/api/projects", {
          method: "POST",
          body: JSON.stringify({
            title: (document.getElementById("input-project-title")?.value || "").trim(),
            source_type: state.sourceType,
            source_input: sourceInput,
            spoken_language: chosenLang,
            stt_provider: state.settings.stt_provider || "openrouter",
            stt_model: chosenStt,
            llm_model: chosenLlm,
            clean_transcript: chosenClean,
            summarize_sections: chosenSumm,
            min_section_seconds: chosenMinSec,
            youtube_cookies_browser: chosenYtCookies,
          }),
        });

        state.settings.default_spoken_language = chosenLang;
        state.settings.stt_model = chosenStt;
        state.settings.llm_model = chosenLlm;
        state.settings.default_clean_transcript = chosenClean ? "true" : "false";
        state.settings.default_summarize_sections = chosenSumm ? "true" : "false";
        state.settings.default_min_section_seconds = String(chosenMinSec);
        state.settings.youtube_cookies_browser = chosenYtCookies;
        syncYoutubeCookiesSelects(chosenYtCookies);

        const created = res.project;
        state.openProjects.push(created);
        state.allProjects.push(created);
        state.projectBundles.set(created.id, {
          project: created,
          sentences: [],
          sections: [],
        });

        // Reset input fields for the next tab
        state.selectedLocalFilename = "";
        document.getElementById("input-youtube-url").value = "";
        document.getElementById("input-local-path").value = "";
        const titleInp = document.getElementById("input-project-title");
        if (titleInp) {
          titleInp.value = "";
          titleInp.removeAttribute("data-autofilled");
        }
        if (hiddenFileInput) hiddenFileInput.value = "";
        const dzTxt = document.getElementById("dropzone-status-text");
        if (dzTxt) dzTxt.textContent = t("dropzone_hint");

        await switchToTab(created.id);
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    // Loading Screen buttons (Cancel, Retry, Delete)
    document.getElementById("btn-cancel-processing")?.addEventListener("click", async () => {
      if (typeof state.activeTab !== "number") return;
      try {
        await apiFetch(`/api/projects/${state.activeTab}/cancel`, { method: "POST" });
        await fetchProjectBundle(state.activeTab);
        renderCurrentProjectView();
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    document.getElementById("btn-retry-processing")?.addEventListener("click", async () => {
      if (typeof state.activeTab !== "number") return;
      const projProvider =
        state.projectBundles.get(state.activeTab)?.project.stt_provider ||
        state.settings.stt_provider ||
        "openrouter";
      if (!isProviderUnlocked(projProvider)) {
        showToast(t("toast_unlock_required"), "error");
        if (state.auth.has_saved_key && !state.auth.disk_unlocked) {
          openAuthDialog("unlock");
        } else {
          syncProviderInputsToUi(projProvider);
          openAuthDialog("save");
        }
        return;
      }
      try {
        const retryCookies =
          document.getElementById("loading-select-youtube-cookies")?.value ||
          state.settings.youtube_cookies_browser ||
          "auto";
        state.settings.youtube_cookies_browser = retryCookies;
        syncYoutubeCookiesSelects(retryCookies);
        await apiFetch(`/api/projects/${state.activeTab}/retry`, {
          method: "POST",
          body: JSON.stringify({
            youtube_cookies_browser: retryCookies,
          }),
        });
        await fetchProjectBundle(state.activeTab);
        renderCurrentProjectView();
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    document.getElementById("btn-delete-failed-project")?.addEventListener("click", () => {
      if (typeof state.activeTab === "number") deleteProjectPermanently(state.activeTab);
    });

    // Simplified Auth Modal & Options Stored Keys Wiring
    document.getElementById("auth-dialog")?.addEventListener("close", () => {
      setAuthInlineError("");
      clearAuthSecretInputs();
      restoreProviderSelectionIfCancelled();
    });

    document.querySelectorAll("[data-toggle-secret]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.getAttribute("data-toggle-secret");
        const inp = targetId ? document.getElementById(targetId) : null;
        if (!inp) return;
        const willShow = inp.type === "password";
        inp.type = willShow ? "text" : "password";
        btn.setAttribute("aria-pressed", willShow ? "true" : "false");
      });
    });

    for (const errClearId of AUTH_SECRET_INPUT_IDS) {
      document.getElementById(errClearId)?.addEventListener("input", (ev) => {
        ev.target?.removeAttribute("aria-invalid");
        setAuthInlineError("");
      });
    }

    for (const urlId of ["input-stt-base-url", "input-llm-base-url"]) {
      document.getElementById(urlId)?.addEventListener("invalid", () => {
        const details = document.getElementById("auth-advanced-urls");
        if (details) details.open = true;
      });
    }

    // View navigation buttons inside #auth-dialog
    document.getElementById("btn-unlock-goto-save")?.addEventListener("click", () => {
      if (state.authRequestInFlight) return;
      clearAuthSecretInputs();
      snapshotBeforeAuthSave();
      syncProviderInputsToUi(state.settings.stt_provider || "openrouter");
      renderAuthDialogView("save");
      focusActiveAuthControl("save");
    });
    document.getElementById("btn-unlock-goto-reset")?.addEventListener("click", () => {
      if (state.authRequestInFlight) return;
      clearAuthSecretInputs();
      renderAuthDialogView("reset_password");
      focusActiveAuthControl("reset_password");
    });
    document.getElementById("btn-status-goto-save")?.addEventListener("click", () => {
      if (state.authRequestInFlight) return;
      clearAuthSecretInputs();
      snapshotBeforeAuthSave();
      syncProviderInputsToUi(state.settings.stt_provider || "openrouter");
      renderAuthDialogView("save");
      focusActiveAuthControl("save");
    });
    document.getElementById("btn-status-goto-reset")?.addEventListener("click", () => {
      if (state.authRequestInFlight) return;
      clearAuthSecretInputs();
      renderAuthDialogView("reset_password");
      focusActiveAuthControl("reset_password");
    });
    document.getElementById("btn-status-goto-unlock")?.addEventListener("click", () => {
      if (state.authRequestInFlight) return;
      clearAuthSecretInputs();
      renderAuthDialogView("unlock");
      focusActiveAuthControl("unlock");
    });
    document.getElementById("btn-save-back")?.addEventListener("click", async () => {
      if (state.authRequestInFlight) return;
      clearAuthSecretInputs();
      await restoreProviderSelectionIfCancelled();
      const backView = defaultAuthModalView();
      renderAuthDialogView(backView);
      focusActiveAuthControl(backView);
    });
    document.getElementById("btn-reset-back")?.addEventListener("click", () => {
      if (state.authRequestInFlight) return;
      clearAuthSecretInputs();
      const backView = defaultAuthModalView();
      renderAuthDialogView(backView);
      focusActiveAuthControl(backView);
    });
    document.getElementById("btn-auth-open-options")?.addEventListener("click", () => {
      if (state.authRequestInFlight) return;
      document.getElementById("auth-dialog")?.close();
      openOptionsDialog(true);
    });

    document.getElementById("select-auth-provider")?.addEventListener("change", async (ev) => {
      const pid = ev.target.value;
      syncProviderInputsToUi(pid);
      syncSttModelForProvider(pid);
      try {
        const res = await apiFetch("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            stt_provider: pid,
            stt_base_url: document.getElementById("input-stt-base-url").value,
            llm_base_url: document.getElementById("input-llm-base-url").value,
          }),
        });
        state.settings = res.settings;
        state.auth = res.auth;
        renderAuthStatusHeader();
        syncProviderInputsToUi(pid);
      } catch (err) {
        setAuthInlineError(err.message);
      }
    });

    const saveUrlsOnBlur = async () => {
      const pid = document.getElementById("select-auth-provider")?.value || state.settings.stt_provider || "openrouter";
      try {
        const res = await apiFetch("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            stt_provider: pid,
            stt_base_url: document.getElementById("input-stt-base-url").value.trim(),
            llm_base_url: document.getElementById("input-llm-base-url").value.trim(),
          }),
        });
        state.settings = res.settings;
        state.auth = res.auth;
        renderAuthStatusHeader();
      } catch (_e) {}
    };
    document.getElementById("input-stt-base-url")?.addEventListener("change", saveUrlsOnBlur);
    document.getElementById("input-llm-base-url")?.addEventListener("change", saveUrlsOnBlur);

    document.getElementById("chk-session-only-key")?.addEventListener("change", () => {
      syncSaveKeyPasswordFieldVisibility();
    });

    document.getElementById("form-save-key")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (state.authRequestInFlight) return;
      setAuthInlineError("");
      const providerId = document.getElementById("select-auth-provider")?.value || "openrouter";
      const rawApiKey = document.getElementById("input-new-apikey")?.value || "";
      const keyCheck = sanitizeApiKeyInput(rawApiKey);
      const sessionOnly = Boolean(document.getElementById("chk-session-only-key")?.checked);
      const password = document.getElementById("input-new-key-password")?.value || "";

      if (!keyCheck.ok) {
        setAuthInlineError(t(keyCheck.errorKey), "input-new-apikey");
        return;
      }
      const apiKey = keyCheck.key;
      const keyInputEl = document.getElementById("input-new-apikey");
      if (keyInputEl && keyInputEl.value !== apiKey) {
        keyInputEl.value = apiKey;
      }

      const submitBtn = document.getElementById("btn-submit-save-key");
      state.authRequestInFlight = true;
      if (submitBtn) submitBtn.disabled = true;
      try {
        await saveUrlsOnBlur();
        const auth = await apiFetch("/api/auth/save", {
          method: "POST",
          body: JSON.stringify({
            provider_id: providerId,
            api_key: apiKey,
            password,
            session_only: sessionOnly,
          }),
        });
        state.auth = auth;
        state.authProviderBeforeSave = null;
        state.authSttModelBeforeSave = null;
        const sessionChk = document.getElementById("chk-session-only-key");
        if (sessionChk) sessionChk.checked = false;
        clearAuthSecretInputs();
        renderAuthStatusHeader();
        document.getElementById("auth-dialog")?.close();
        showToast(t("toast_key_saved"), "success");
      } catch (err) {
        const msg = extractErrorMessage(err, t("auth_err_unlock_failed"));
        const targetId = /password/i.test(msg) ? "input-new-key-password" : "input-new-apikey";
        setAuthInlineError(msg, targetId);
      } finally {
        state.authRequestInFlight = false;
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    for (const id of AUTH_SECRET_INPUT_IDS) {
      document.getElementById(id)?.addEventListener("input", (ev) => {
        ev.currentTarget?.removeAttribute("aria-invalid");
      });
    }

    document.getElementById("form-unlock-key")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (state.authRequestInFlight) return;
      setAuthInlineError("");
      const password = document.getElementById("input-unlock-password")?.value || "";
      const submitBtn = document.getElementById("btn-submit-unlock");
      state.authRequestInFlight = true;
      if (submitBtn) submitBtn.disabled = true;
      try {
        const auth = await apiFetch("/api/auth/unlock", {
          method: "POST",
          body: JSON.stringify({ password }),
        });
        state.auth = auth;
        clearAuthSecretInputs();
        // If current stt_provider has no key in unlocked vault, automatically switch to an unlocked provider
        if (!state.auth.is_unlocked && Array.isArray(state.auth.unlocked_providers) && state.auth.unlocked_providers.length > 0) {
          await switchActiveProvider(state.auth.unlocked_providers[0], false);
        } else {
          renderAuthStatusHeader();
        }
        document.getElementById("auth-dialog")?.close();
        showToast(t("toast_key_unlocked"), "success");
      } catch (err) {
        const msg = localizeAuthErrorMessage(err, t, "auth_err_unlock_failed");
        setAuthInlineError(msg, "input-unlock-password");
      } finally {
        state.authRequestInFlight = false;
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    document.getElementById("form-reset-password")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      if (state.authRequestInFlight) return;
      setAuthInlineError("");
      const currentPassword = document.getElementById("input-reset-current-password")?.value || "";
      const newPassword = document.getElementById("input-reset-new-password")?.value || "";
      const submitBtn = document.getElementById("btn-submit-reset-password");
      state.authRequestInFlight = true;
      if (submitBtn) submitBtn.disabled = true;
      try {
        const auth = await apiFetch("/api/auth/change-password", {
          method: "POST",
          body: JSON.stringify({
            current_password: currentPassword,
            new_password: newPassword,
          }),
        });
        state.auth = auth;
        clearAuthSecretInputs();
        renderAuthStatusHeader();
        renderAuthDialogView("status");
        showToast(t("toast_password_updated"), "success");
      } catch (err) {
        const raw = extractErrorMessage(err, "");
        const msg = localizeAuthErrorMessage(err, t, "auth_err_unlock_failed");
        const targetId =
          state.auth.has_saved_key && /current/i.test(raw)
            ? "input-reset-current-password"
            : "input-reset-new-password";
        setAuthInlineError(msg, targetId);
      } finally {
        state.authRequestInFlight = false;
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    document.getElementById("btn-forgot-start-reset")?.addEventListener("click", () => {
      document.getElementById("forgot-initial-row")?.classList.add("hidden");
      document.getElementById("forgot-confirm-row")?.classList.remove("hidden");
      document.getElementById("btn-forgot-cancel-reset")?.focus();
    });
    document.getElementById("btn-forgot-cancel-reset")?.addEventListener("click", () => {
      document.getElementById("forgot-confirm-row")?.classList.add("hidden");
      document.getElementById("forgot-initial-row")?.classList.remove("hidden");
    });
    document.getElementById("btn-forgot-confirm-reset")?.addEventListener("click", async () => {
      if (state.authRequestInFlight) return;
      const confirmBtn = document.getElementById("btn-forgot-confirm-reset");
      state.authRequestInFlight = true;
      if (confirmBtn) confirmBtn.disabled = true;
      try {
        state.auth = await apiFetch("/api/auth/delete", { method: "POST" });
        clearAuthSecretInputs();
        snapshotBeforeAuthSave();
        renderAuthStatusHeader();
        renderAuthDialogView("save");
        focusActiveAuthControl("save");
        showToast(t("toast_key_deleted"), "info");
      } catch (err) {
        setAuthInlineError(err.message);
      } finally {
        state.authRequestInFlight = false;
        if (confirmBtn) confirmBtn.disabled = false;
      }
    });

    document.getElementById("btn-lock-key")?.addEventListener("click", async () => {
      if (state.authRequestInFlight || !state.auth.has_saved_key) return;
      state.authRequestInFlight = true;
      try {
        state.auth = await apiFetch("/api/auth/lock", { method: "POST" });
        clearAuthSecretInputs();
        renderAuthStatusHeader();
        renderAuthDialogView(defaultAuthModalView());
        focusActiveAuthControl(state.authModalView);
        showToast(t("toast_key_locked"), "info");
      } catch (err) {
        setAuthInlineError(err.message);
      } finally {
        state.authRequestInFlight = false;
      }
    });

    // Stored API Keys management inside Options (#appearance-dialog)
    document.getElementById("btn-options-manage-keys")?.addEventListener("click", () => {
      document.getElementById("appearance-dialog")?.close();
      openAuthDialog();
    });
    document.getElementById("btn-delete-key")?.addEventListener("click", () => {
      if (!(state.auth.has_saved_key || isAnyProviderUnlocked())) return;
      promptOptionsDeleteConfirmation(null);
    });
    document.getElementById("btn-cancel-delete-keys")?.addEventListener("click", () => {
      state.pendingOptionsDeleteProvider = null;
      document.getElementById("options-delete-confirm-row")?.classList.add("hidden");
      document.getElementById("options-keys-actions-row")?.classList.remove("hidden");
      document.getElementById("btn-delete-key")?.focus();
    });
    document.getElementById("btn-confirm-delete-keys")?.addEventListener("click", async () => {
      if (state.authRequestInFlight) return;
      const confirmBtn = document.getElementById("btn-confirm-delete-keys");
      state.authRequestInFlight = true;
      if (confirmBtn) confirmBtn.disabled = true;
      try {
        const singlePid = state.pendingOptionsDeleteProvider;
        state.pendingOptionsDeleteProvider = null;
        if (singlePid) {
          await removeSingleProviderKey(singlePid);
        } else {
          state.auth = await apiFetch("/api/auth/delete", { method: "POST" });
          const sessionChk = document.getElementById("chk-session-only-key");
          if (sessionChk) sessionChk.checked = false;
          renderAuthStatusHeader();
          showToast(t("toast_key_deleted"), "info");
        }
        document.getElementById("options-delete-confirm-row")?.classList.add("hidden");
        document.getElementById("options-keys-actions-row")?.classList.remove("hidden");
        renderAuthDialogView(defaultAuthModalView());
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        state.authRequestInFlight = false;
        if (confirmBtn) confirmBtn.disabled = false;
      }
    });

    // Player & Navigator bindings
    const videoEl = document.getElementById("lecture-video");
    const audioEl = document.getElementById("lecture-audio");
    for (const mediaEl of [videoEl, audioEl]) {
      if (!mediaEl) continue;
      mediaEl.addEventListener("timeupdate", () => {
        updateTimeReadout();
        syncPlaybackHighlights(false);
      });
      mediaEl.addEventListener("seeked", () => {
        updateTimeReadout();
        syncPlaybackHighlights(true);
      });
      mediaEl.addEventListener("play", renderActivePlayerPlayButton);
      mediaEl.addEventListener("pause", renderActivePlayerPlayButton);
    }

    document.getElementById("btn-nav-play-pause")?.addEventListener("click", () => {
      const el = getActiveMediaElement();
      if (!el) return;
      if (el.paused) el.play().catch(() => {});
      else el.pause();
    });
    document.getElementById("btn-nav-back10")?.addEventListener("click", () => {
      const el = getActiveMediaElement();
      if (el) seekPlayerTo(Math.max(0, (el.currentTime || 0) - 10));
    });
    document.getElementById("btn-nav-fwd10")?.addEventListener("click", () => {
      const el = getActiveMediaElement();
      if (el) seekPlayerTo((el.currentTime || 0) + 10);
    });
    document.getElementById("select-playback-rate")?.addEventListener("change", (ev) => {
      const rate = Number(ev.target.value) || 1;
      for (const el of [videoEl, audioEl]) {
        if (el) el.playbackRate = rate;
      }
    });
    document.getElementById("btn-toggle-follow-sync")?.addEventListener("click", (ev) => {
      state.followSync = !state.followSync;
      ev.currentTarget.setAttribute("aria-pressed", state.followSync ? "true" : "false");
      if (state.followSync) syncPlaybackHighlights(true);
    });

    // Video Frame PNG Export buttons
    document.getElementById("btn-export-frame-png")?.addEventListener("click", () => exportVideoFramePng(false));
    document.getElementById("btn-export-frame-save-as")?.addEventListener("click", () => exportVideoFramePng(true));

    // Workspace Resizable/Collapsible Columns & View Mode Switcher
    bindColumnResizerEvents();
    bindCollapsedColumnBarEvents();
    document.querySelectorAll("[data-close-column]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const colId = btn.getAttribute("data-close-column");
        if (colId) setWorkspaceColumnOpen(colId, false);
      });
    });

    document.querySelectorAll("[data-layout-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-layout-mode") || "split";
        const pid = state.activeTab;
        const bundle = typeof pid === "number" ? state.projectBundles.get(pid) : null;
        const cols = getOrInitTabColumns(bundle);
        if (!cols.player) {
          cols.player = true;
          restoreAbsorbedWeightOnOpen(cols, "player");
        }
        if (mode === "transcript") {
          if (!cols.transcript) {
            cols.transcript = true;
            restoreAbsorbedWeightOnOpen(cols, "transcript");
          }
          cols.summary = false;
          cols.userToggledSummary = true;
        } else if (mode === "summary") {
          cols.transcript = false;
          if (!cols.summary) {
            cols.summary = true;
            restoreAbsorbedWeightOnOpen(cols, "summary");
          }
          cols.userToggledSummary = true;
        } else {
          if (!cols.transcript) {
            cols.transcript = true;
            restoreAbsorbedWeightOnOpen(cols, "transcript");
          }
          if (!cols.summary) {
            cols.summary = true;
            restoreAbsorbedWeightOnOpen(cols, "summary");
          }
          cols.userToggledSummary = true;
        }
        applyWorkspaceColumnLayout(pid);
      });
    });

    // Permanent Project Deletion Confirmation Dialog Wiring (typed "yes" / "sì" / "si")
    document.getElementById("input-delete-project-confirm")?.addEventListener("input", () => {
      setDeleteConfirmInlineError("");
      syncDeleteConfirmDialogButtonState();
    });
    document.getElementById("input-delete-project-confirm")?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) {
        const inp = ev.currentTarget;
        if (!isValidDeleteConfirmation(inp?.value || "", state.uiLang)) {
          ev.preventDefault();
          setDeleteConfirmInlineError(t("delete_modal_invalid_error"));
        }
      }
    });
    document.getElementById("form-delete-project-confirm")?.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const inp = document.getElementById("input-delete-project-confirm");
      if (!isValidDeleteConfirmation(inp?.value || "", state.uiLang)) {
        setDeleteConfirmInlineError(t("delete_modal_invalid_error"));
        inp?.focus();
        return;
      }
      const resolve = pendingDeleteConfirmResolve;
      pendingDeleteConfirmResolve = null;
      document.getElementById("delete-project-dialog")?.close();
      if (resolve) resolve(true);
    });
    document.getElementById("delete-project-dialog")?.addEventListener("close", () => {
      setDeleteConfirmInlineError("");
      const inp = document.getElementById("input-delete-project-confirm");
      if (inp) inp.value = "";
      syncDeleteConfirmDialogButtonState();
      if (pendingDeleteConfirmResolve) {
        const resolve = pendingDeleteConfirmResolve;
        pendingDeleteConfirmResolve = null;
        resolve(false);
      }
    });

    document.getElementById("btn-rerun-summarize")?.addEventListener("click", () => triggerOnDemandSummarize(true));

    // Transcript & Summary Collapsible Case-Insensitive Search Filters (isolated per project tab)
    document.getElementById("btn-toggle-transcript-search")?.addEventListener("click", () => {
      togglePaneSearchBar("transcript");
    });
    document.getElementById("btn-toggle-summary-search")?.addEventListener("click", () => {
      togglePaneSearchBar("summary");
    });

    const onTranscriptSearchChange = (ev) => {
      if (typeof state.activeTab !== "number") return;
      const val = ev.target.value || "";
      const prevVal = state.tabSearchQuery.get(state.activeTab) || "";
      if (val === prevVal && (val.length === 0 || state.tabSearchOpen.get(state.activeTab))) {
        return;
      }
      if (val.length > 0) {
        state.tabSearchOpen.set(state.activeTab, true);
      }
      state.tabSearchQuery.set(state.activeTab, val);
      state.tabSearchPinnedIds.delete(state.activeTab);
      syncPaneSearchBarsUi(state.activeTab);
      const bundle = state.projectBundles.get(state.activeTab);
      if (bundle) {
        renderTranscriptList(bundle);
        if (!val.trim() && prevVal.trim()) {
          syncPlaybackHighlights(false);
        }
      }
    };
    document.getElementById("input-transcript-search")?.addEventListener("input", onTranscriptSearchChange);
    document.getElementById("input-transcript-search")?.addEventListener("search", onTranscriptSearchChange);
    document.getElementById("input-transcript-search")?.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault();
        togglePaneSearchBar("transcript", false, true);
      }
    });

    const onSummarySearchChange = (ev) => {
      if (typeof state.activeTab !== "number") return;
      const val = ev.target.value || "";
      const prevVal = state.tabSummarySearchQuery.get(state.activeTab) || "";
      if (val === prevVal && (val.length === 0 || state.tabSummarySearchOpen.get(state.activeTab))) {
        return;
      }
      if (val.length > 0) {
        state.tabSummarySearchOpen.set(state.activeTab, true);
      }
      state.tabSummarySearchQuery.set(state.activeTab, val);
      state.tabSummarySearchPinnedIds.delete(state.activeTab);
      syncPaneSearchBarsUi(state.activeTab);
      const bundle = state.projectBundles.get(state.activeTab);
      if (bundle) {
        renderSummaryList(bundle);
        if (!val.trim() && prevVal.trim()) {
          syncPlaybackHighlights(false);
        }
      }
    };
    document.getElementById("input-summary-search")?.addEventListener("input", onSummarySearchChange);
    document.getElementById("input-summary-search")?.addEventListener("search", onSummarySearchChange);
    document.getElementById("input-summary-search")?.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault();
        togglePaneSearchBar("summary", false, true);
      }
    });

    // Export Transcript & Summary Modal Buttons
    document.getElementById("btn-export-transcript")?.addEventListener("click", () => openExportModal("transcript"));
    document.getElementById("btn-export-summary")?.addEventListener("click", () => openExportModal("summary"));
    document.getElementById("select-export-format")?.addEventListener("change", refreshExportModalPreview);
    document.getElementById("btn-export-quick-save")?.addEventListener("click", () => saveExportToDisk(false));
    document.getElementById("btn-export-save-as")?.addEventListener("click", () => saveExportToDisk(true));
    document.getElementById("btn-export-copy")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(state.exportModal.content || "");
        showToast(t("toast_copied"), "success");
      } catch (_e) {}
    });
    document.getElementById("btn-export-browser-dl")?.addEventListener("click", () => {
      const blob = new Blob([state.exportModal.content || ""], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = state.exportModal.suggestedFilename || "export.md";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  async function bootstrapApp() {
    bindUiEvents();
    setupTauriEventListeners();
    syncAppearanceControls();

    try {
      const boot = await apiFetch("/api/bootstrap");
      state.loopbackUrl = boot.loopback_url || "";
      state.dataDir = boot.data_dir || "~/LectureTranscriber";
      state.exportsDir = boot.exports_dir || "~/LectureTranscriber/exports";
      state.settings = boot.settings || {};
      state.auth = boot.auth || state.auth;
      if (boot.requirements) {
        state.requirements = boot.requirements;
      }
      state.providers = boot.providers || [];
      state.sttModels = boot.stt_models || [];
      state.llmModels = boot.llm_models || [];
      state.spokenLanguages = boot.spoken_languages || [];
      state.openProjects = boot.open_projects || [];
      state.allProjects = boot.all_projects || [];

      const verBadge = document.getElementById("app-version-badge");
      if (verBadge && boot.app_version) verBadge.textContent = `v${boot.app_version}`;
      const dirCode = document.getElementById("appearance-data-dir-code");
      if (dirCode) dirCode.textContent = state.dataDir;

      // Sync UI language from stored settings if localStorage wasn't explicitly set
      let storedUiLang = null;
      try {
        storedUiLang = localStorage.getItem("lt_ui_lang");
      } catch (_e) {}
      if (!storedUiLang && (state.settings.ui_language === "it" || state.settings.ui_language === "en")) {
        state.uiLang = state.settings.ui_language;
      }

      populateSpokenLanguagesSelect();
      populateModelsAndProviders();
      applyTranslations();
      renderProjectTabs();

      if (state.openProjects.length > 0) {
        await switchToTab(state.openProjects[0].id);
      } else {
        await switchToTab("new");
      }

      // Prompt automatically on startup when the active provider has no unlocked key:
      // - asks for the encryption password if secrets.enc is stored on disk and locked
      // - asks for an API key if none is configured yet
      // - or auto-selects an unlocked session/env provider if one is already available
      if (!state.auth.is_unlocked) {
        if (state.auth.has_saved_key && !state.auth.disk_unlocked) {
          if (!document.querySelector("dialog[open]")) {
            openAuthDialog("unlock");
          }
        } else if (!isAnyProviderUnlocked()) {
          if (!document.querySelector("dialog[open]")) {
            openAuthDialog("save");
          }
        } else if (
          Array.isArray(state.auth.unlocked_providers) &&
          state.auth.unlocked_providers.length > 0
        ) {
          await switchActiveProvider(state.auth.unlocked_providers[0], false);
        }
      }
    } catch (err) {
      applyTranslations();
      showToast(`Bootstrap error: ${err.message}`, "error");
    }

    setInterval(pollProcessingProjects, 1300);
  }

  document.addEventListener("DOMContentLoaded", bootstrapApp);
}
