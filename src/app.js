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

/**
 * Safe inline Markdown renderer (escapes ALL raw HTML first to prevent XSS,
 * then applies `code`, **bold**, *italic*, ==highlight==, optional search highlight,
 * and preserves explicit multi-line `<textarea>` line breaks as `<br>`).
 */
function renderSafeMarkdownInline(rawText, searchHighlight = "") {
  if (!rawText) return "";
  const codeSpans = [];
  let escaped = escapeHtml(String(rawText).replace(/\r\n?/g, "\n"));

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

  if (searchHighlight && searchHighlight.trim().length >= 2) {
    const escapedTerm = escapeHtml(searchHighlight.trim()).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    try {
      const re = new RegExp(`(${escapedTerm})`, "gi");
      const termHasEntityAmp = escapedTerm.includes("&");
      const splitRe = termHasEntityAmp
        ? /(<[^>]+>)/g
        : /(<[^>]+>|&(?:amp|lt|gt|quot|#39);)/g;
      // Highlight only outside HTML tags (and outside HTML character entities)
      escaped = escaped
        .split(splitRe)
        .map((part) =>
          part.startsWith("<") || (!termHasEntityAmp && /^&(?:amp|lt|gt|quot|#39);$/.test(part))
            ? part
            : part.replace(re, "<mark>$1</mark>")
        )
        .join("");
    } catch (_e) {
      // Ignore regex edge errors
    }
  }

  return escaped;
}

/**
 * Safe block-level Markdown renderer for lecture section summaries.
 * Escapes all HTML tags first, supporting headings, bullet/numbered lists,
 * blockquotes, fenced code blocks, and inline Markdown.
 */
function renderSafeMarkdownBlocks(rawMarkdown) {
  if (!rawMarkdown) return "";
  const lines = String(rawMarkdown).replace(/\r\n?/g, "\n").split("\n");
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
        htmlParts.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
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
      htmlParts.push(`<${level}>${renderSafeMarkdownInline(headingMatch[2])}</${level}>`);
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
      htmlParts.push(`<li>${renderSafeMarkdownInline(ulMatch[1])}</li>`);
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
      htmlParts.push(`<li>${renderSafeMarkdownInline(olMatch[1])}</li>`);
      continue;
    }

    if (trimmed.startsWith(">")) {
      closeLists();
      const quoteText = trimmed.replace(/^>\s?/, "");
      htmlParts.push(`<blockquote>${renderSafeMarkdownInline(quoteText)}</blockquote>`);
      continue;
    }

    closeLists();
    htmlParts.push(`<p>${renderSafeMarkdownInline(trimmed)}</p>`);
  }

  closeLists();
  if (inCodeBlock && codeLines.length > 0) {
    htmlParts.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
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
    !cleanMd ||
    (normalizeComparableDraft(cleanTitle) === normFallbackTitle && cleanMd === normFallbackMd)
  ) {
    return { shouldSave: false, nextTitle: fallbackTitle, nextMarkdown: fallbackMd };
  }
  return { shouldSave: true, nextTitle: cleanTitle, nextMarkdown: cleanMd };
}

globalThis.LectureTranscriberCore = {
  escapeHtml,
  escapeGtkText,
  formatTimeHms,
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

    // Active workspace playback & editing state
    followSync: true,
    viewMode: "split",
    activeSentenceId: null,
    activeSectionId: null,
    editingSentenceId: null,
    editingSectionId: null,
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
      return await invoke("api_dispatch", {
        method,
        path,
        body: rawBody,
      });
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
    const clean = String(msg || "").trim();
    errEl.textContent = clean;
    errEl.classList.toggle("hidden", !clean);
    if (clean && invalidInputId) {
      const inp = document.getElementById(invalidInputId);
      if (inp) {
        inp.setAttribute("aria-invalid", "true");
        if (typeof inp.focus === "function") inp.focus();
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

    listEl.innerHTML = "";
    for (const proj of state.openProjects) {
      const isActive = state.activeTab === proj.id;
      const isRenaming = state.renamingProjectId === proj.id;
      const btn = document.createElement("div");
      btn.className = `project-tab${isActive ? " active" : ""}${isRenaming ? " is-renaming" : ""}`;
      btn.setAttribute("role", "tab");
      btn.setAttribute("tabindex", "0");
      btn.setAttribute("aria-selected", isActive ? "true" : "false");

      const statusHtml =
        proj.status === "processing"
          ? `<span class="tab-spinner" aria-hidden="true"></span>`
          : `<span class="tab-kind-pill">${escapeHtml(sourceBadgeText(proj.source_type))}</span>`;

      if (isRenaming) {
        btn.innerHTML = `
          ${statusHtml}
          <input
            type="text"
            class="project-tab-rename-input"
            id="tab-rename-input-${proj.id}"
            aria-label="${escapeGtkText(t("rename_tab_input_aria"))}"
          />
          <button type="button" class="tab-close-btn" data-close-tab="${proj.id}" aria-label="${escapeGtkText(t("close_tab_aria"))}">×</button>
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
        const editBtnHtml = isActive
          ? `<button type="button" class="tab-edit-btn" data-edit-tab="${proj.id}" title="${escapeGtkText(t("rename_tab_btn_title"))}" aria-label="${escapeGtkText(t("rename_tab_btn_title"))}"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2.5a1.8 1.8 0 0 1 2.5 2.5L5.5 13.5 2 14.5l1-3.5L11.5 2.5z"/></svg></button>`
          : "";
        btn.innerHTML = `
          ${statusHtml}
          <span class="project-tab-title" title="${escapeGtkText(proj.title)}">${escapeHtml(proj.title)}</span>
          ${editBtnHtml}
          <button type="button" class="tab-close-btn" data-close-tab="${proj.id}" aria-label="${escapeGtkText(t("close_tab_aria"))}">×</button>
        `;
      }

      btn.addEventListener("click", (ev) => {
        if (
          ev.target.closest("[data-close-tab]") ||
          ev.target.closest("[data-edit-tab]") ||
          ev.target.closest(".project-tab-rename-input")
        ) {
          return;
        }
        switchToTab(proj.id);
      });
      btn.addEventListener("dblclick", (ev) => {
        if (
          ev.target.closest("[data-close-tab]") ||
          ev.target.closest("[data-edit-tab]") ||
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
          switchToTab(proj.id);
        }
      });
      btn.querySelector("[data-edit-tab]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        startTabRename(proj.id);
      });
      btn.querySelector("[data-close-tab]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (state.renamingProjectId === proj.id) {
          state.renamingProjectId = null;
        }
        closeProjectTab(proj.id);
      });

      listEl.appendChild(btn);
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

  async function flushPendingEditSaves() {
    while (pendingEditSaves.size > 0) {
      const snapshot = Array.from(pendingEditSaves);
      await Promise.allSettled(snapshot);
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
    document.getElementById("meta-val-counts").textContent = `${sentences.length} / ${sections.length}`;

    const wsMinSel = document.getElementById("workspace-min-section-sec");
    if (wsMinSel) {
      setMinSectionSelectValue(wsMinSel, project.min_section_seconds || 120);
    }
    const wsLlmSel = document.getElementById("workspace-llm-model");
    if (wsLlmSel) {
      setLlmSelectValue(wsLlmSel, project.llm_model || state.settings.llm_model || "google/gemini-2.5-flash");
    }
    const searchInp = document.getElementById("input-transcript-search");
    const tabSearch = state.tabSearchQuery.get(project.id) || "";
    if (searchInp && searchInp.value !== tabSearch) {
      searchInp.value = tabSearch;
    }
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

    // Preserve any in-progress user draft & caret focus inside an open sentence editor across re-renders
    let draftSentenceState = null;
    if (state.editingSentenceId !== null) {
      const activeTa = document.getElementById(`edit-sentence-textarea-${state.editingSentenceId}`);
      if (activeTa) {
        draftSentenceState = {
          text: activeTa.value,
          hadFocus: document.activeElement === activeTa,
          selStart: activeTa.selectionStart,
          selEnd: activeTa.selectionEnd,
        };
      }
    }

    const allSentences = bundle.sentences || [];
    if (countBadge) countBadge.textContent = String(allSentences.length);

    if (allSentences.length === 0) {
      container.innerHTML = `<div class="empty-pane-state"><p>${escapeHtml(t("transcript_empty"))}</p></div>`;
      return;
    }

    const rawSearch = state.tabSearchQuery.get(bundle.project.id) || "";
    const filterTerm = rawSearch.trim().toLowerCase();
    const visible = filterTerm
      ? allSentences.filter((s) => s.text.toLowerCase().includes(filterTerm) || s.id === state.editingSentenceId)
      : allSentences;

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

  function persistSentenceEdit(projectId, sentenceId, trimmedText, prevSnapshot = null) {
    const itemKey = `${projectId}:${sentenceId}`;
    const inflightKey = `sentence:${itemKey}`;
    if (
      inFlightEditSavePayloads.get(inflightKey) === trimmedText &&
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
    inFlightEditSavePayloads.set(inflightKey, trimmedText);
    const prevChain = itemSaveChain.get(inflightKey) || Promise.resolve();

    const task = (async () => {
      await prevChain.catch(() => {});
      try {
        const res = await apiFetch(`/api/projects/${projectId}/sentences/${sentenceId}`, {
          method: "PUT",
          body: JSON.stringify({ text: trimmedText }),
        });
        if (latestSentenceSaveGen.get(itemKey) === gen) {
          unconfirmedSentenceBaseline.delete(itemKey);
          const bundle = state.projectBundles.get(projectId);
          if (bundle) {
            const idx = bundle.sentences.findIndex((s) => s.id === sentenceId);
            if (idx >= 0) bundle.sentences[idx] = res.sentence;
          }
          if (state.activeTab === projectId && state.editingSentenceId !== sentenceId) {
            refreshSingleSentenceDom(projectId, sentenceId);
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

  function persistSectionEdit(projectId, sectionId, idx, cleanTitle, cleanMd, prevSnapshot = null) {
    const itemKey = `${projectId}:${sectionId}`;
    const inflightKey = `section:${itemKey}`;
    const payloadSig = JSON.stringify([cleanTitle, cleanMd]);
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

    const task = (async () => {
      await prevChain.catch(() => {});
      try {
        const res = await apiFetch(`/api/projects/${projectId}/sections/${sectionId}`, {
          method: "PUT",
          body: JSON.stringify({
            title: cleanTitle,
            markdown_text: cleanMd,
          }),
        });
        if (latestSectionSaveGen.get(itemKey) === gen) {
          unconfirmedSectionBaseline.delete(itemKey);
          const bundle = state.projectBundles.get(projectId);
          if (bundle) {
            const sIdx = bundle.sections.findIndex((s) => s.id === sectionId);
            if (sIdx >= 0) bundle.sections[sIdx] = res.section;
          }
          if (state.activeTab === projectId && state.editingSectionId !== sectionId) {
            refreshSingleSectionDom(projectId, sectionId, idx);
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
      if (prevSentence && ta) {
        return resolveSentenceDraftSave(prevSentence, ta.value).shouldSave;
      }
    }
    if (state.editingSectionId !== null) {
      const prevSec = bundle.sections.find((s) => s.id === state.editingSectionId);
      const titleInp = document.getElementById(`edit-sec-title-${state.editingSectionId}`);
      const mdTa = document.getElementById(`edit-sec-md-${state.editingSectionId}`);
      if (prevSec && (titleInp || mdTa)) {
        return resolveSectionDraftSave(
          prevSec,
          titleInp ? titleInp.value : null,
          mdTa ? mdTa.value : null
        ).shouldSave;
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
      const rawDraft = ta ? ta.value : null;
      state.editingSentenceId = null;
      state.editorSessionId = ++editorSessionSeq;

      const sIdx = bundle ? bundle.sentences.findIndex((s) => s.id === prevSentenceId) : -1;
      if (bundle && sIdx >= 0) {
        const prevSentence = bundle.sentences[sIdx];
        const { shouldSave, nextText } = resolveSentenceDraftSave(prevSentence, rawDraft);
        if (shouldSave) {
          const prevSnapshot = { ...prevSentence };
          bundle.sentences[sIdx] = {
            ...prevSentence,
            text: nextText,
            is_edited: true,
          };
          refreshSingleSentenceDom(projectId, prevSentenceId);
          persistSentenceEdit(projectId, prevSentenceId, nextText, prevSnapshot).catch(() => {});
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
      const rawTitle = titleInp ? titleInp.value : null;
      const rawMd = mdTa ? mdTa.value : null;
      state.editingSectionId = null;
      state.editorSessionId = ++editorSessionSeq;

      const secIdx = bundle ? bundle.sections.findIndex((s) => s.id === prevSectionId) : -1;
      if (bundle && secIdx >= 0) {
        const prevSec = bundle.sections[secIdx];
        const { shouldSave, nextTitle, nextMarkdown } = resolveSectionDraftSave(
          prevSec,
          rawTitle,
          rawMd
        );
        if (shouldSave) {
          const prevSnapshot = { ...prevSec };
          bundle.sections[secIdx] = {
            ...prevSec,
            title: nextTitle,
            markdown_text: nextMarkdown,
            is_edited: true,
          };
          refreshSingleSectionDom(projectId, prevSectionId, secIdx);
          persistSectionEdit(
            projectId,
            prevSectionId,
            secIdx,
            nextTitle,
            nextMarkdown,
            prevSnapshot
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

  function buildSentenceElement(projectId, sentence, preservedDraft = null, searchQuery = null) {
    const activeSearch =
      searchQuery !== null ? searchQuery : state.tabSearchQuery.get(projectId) || "";
    const isEditing = state.editingSentenceId === sentence.id;
    const row = document.createElement("div");
    row.className = `sentence-item${state.activeSentenceId === sentence.id ? " is-active" : ""}${isEditing ? " is-editing" : ""}`;
    row.setAttribute("data-sentence-id", String(sentence.id));
    const didDragSelectText = makeDragSelectionTracker(row);

    row.addEventListener("click", (ev) => {
      const clickedSeekPill = Boolean(ev.target.closest("[data-seek-sec]"));
      if (
        !clickedSeekPill &&
        ev.target.closest(
          "[data-edit-sentence], [data-save-sentence], [data-cancel-sentence], .inline-editor-box, a[href]"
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
      seekPlayerTo(sentence.start_sec, false, "transcript");
    });

    if (isEditing) {
      row.innerHTML = `
        <div class="sentence-top-bar">
          <button type="button" class="ts-pill" data-seek-sec="${sentence.start_sec}" title="${escapeGtkText(t("sentence_seek_title"))}">
            ${escapeHtml(formatTimeHms(sentence.start_sec))}
          </button>
          <span class="badge badge-muted">${escapeHtml(formatTimeHms(sentence.end_sec))}</span>
        </div>
        <div class="inline-editor-box">
          <textarea class="textarea" rows="3" id="edit-sentence-textarea-${sentence.id}"></textarea>
          <div class="inline-editor-footer">
            <span class="field-hint">${escapeHtml(t("markdown_edit_hint"))}</span>
            <div style="display: inline-flex; gap: 0.35rem;">
              <button type="button" class="btn btn-xs btn-ghost" data-cancel-sentence="${sentence.id}">${escapeHtml(t("cancel_edit_btn"))}</button>
              <button type="button" class="btn btn-xs btn-primary" data-save-sentence="${sentence.id}">${escapeHtml(t("save_edit_btn"))}</button>
            </div>
          </div>
        </div>
      `;
      const ta = row.querySelector("textarea");
      if (ta) {
        ta.value = preservedDraft !== null ? preservedDraft.text : sentence.text;
        ta.addEventListener("keydown", (ev) => {
          if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
            ev.preventDefault();
            if (ev.isComposing || ev.keyCode === 229) {
              return;
            }
            saveSentenceEdit(projectId, sentence.id, ta.value);
          } else if (ev.key === "Escape") {
            if (ev.isComposing || ev.keyCode === 229) {
              return;
            }
            ev.preventDefault();
            state.editingSentenceId = null;
            state.editorSessionId = ++editorSessionSeq;
            refreshSingleSentenceDom(projectId, sentence.id);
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
      row.querySelector("[data-cancel-sentence]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.editingSentenceId = null;
        state.editorSessionId = ++editorSessionSeq;
        refreshSingleSentenceDom(projectId, sentence.id);
      });
      row.querySelector("[data-save-sentence]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        saveSentenceEdit(projectId, sentence.id, ta ? ta.value : sentence.text);
      });
      return row;
    }

    const editedTag = sentence.is_edited
      ? `<span class="badge badge-muted">${escapeHtml(t("edited_badge"))}</span>`
      : "";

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
        </div>
      </div>
      <div class="sentence-text">${renderSafeMarkdownInline(sentence.text, activeSearch)}</div>
    `;

    row.querySelector("[data-edit-sentence]")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openSentenceEditor(projectId, sentence.id);
    });
    row.addEventListener("dblclick", (ev) => {
      if (
        ev.target.closest(
          "[data-seek-sec], [data-edit-sentence], [data-save-sentence], [data-cancel-sentence], .inline-editor-box"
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
    const sentence = bundle.sentences.find((s) => s.id === sentenceId);
    const existingEl = document.querySelector(`[data-sentence-id="${sentenceId}"]`);
    if (!sentence) return;

    const rawSearch = state.tabSearchQuery.get(projectId) || "";
    const filterTerm = rawSearch.trim().toLowerCase();
    const matchesFilter =
      !filterTerm ||
      sentence.text.toLowerCase().includes(filterTerm) ||
      state.editingSentenceId === sentenceId;

    if (!matchesFilter) {
      if (existingEl) existingEl.remove();
      const container = document.getElementById("transcript-sentences-list");
      if (container && container.querySelectorAll(".sentence-item").length === 0) {
        renderTranscriptList(bundle);
      }
      return;
    }

    if (existingEl) {
      existingEl.replaceWith(buildSentenceElement(projectId, sentence, null, rawSearch));
    } else if (state.activeTab === projectId) {
      renderTranscriptList(bundle);
    }
  }

  async function saveSentenceEdit(projectId, sentenceId, newText) {
    const trimmed = normalizeComparableDraft(newText);
    if (!trimmed) return;
    const sessionAtStart = state.editorSessionId;
    const saveBtn = document.querySelector(`[data-save-sentence="${sentenceId}"]`);
    const cancelBtn = document.querySelector(`[data-cancel-sentence="${sentenceId}"]`);
    if (saveBtn) saveBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    try {
      await persistSentenceEdit(projectId, sentenceId, trimmed);
      if (state.editorSessionId === sessionAtStart && state.editingSentenceId === sentenceId) {
        state.editingSentenceId = null;
        state.editorSessionId = ++editorSessionSeq;
        if (state.activeTab === projectId) {
          refreshSingleSentenceDom(projectId, sentenceId);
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
      if (tInp || mTa) {
        const activeEl = document.activeElement;
        draftSectionState = {
          title: tInp ? tInp.value : null,
          md: mTa ? mTa.value : null,
          focusedField: activeEl === tInp ? "title" : activeEl === mTa ? "markdown" : null,
          selStart: activeEl === tInp || activeEl === mTa ? activeEl.selectionStart : null,
          selEnd: activeEl === tInp || activeEl === mTa ? activeEl.selectionEnd : null,
        };
      }
    }

    const sections = bundle.sections || [];
    const isProjectSummarizing = state.summarizingProjectIds.has(bundle.project.id);
    if (countBadge) countBadge.textContent = String(sections.length);

    if (sections.length === 0) {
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

    container.innerHTML = "";
    sections.forEach((sec, idx) => {
      const draft = sec.id === state.editingSectionId ? draftSectionState : null;
      container.appendChild(buildSectionCardElement(bundle.project.id, sec, idx, draft));
    });
  }

  function buildSectionCardElement(
    projectId,
    sec,
    idx,
    preservedDraft = null,
    focusTarget = "markdown"
  ) {
    const isEditing = state.editingSectionId === sec.id;
    const card = document.createElement("article");
    card.className = `section-card${state.activeSectionId === sec.id ? " is-active" : ""}${isEditing ? " is-editing" : ""}`;
    card.setAttribute("data-section-id", String(sec.id));
    const didDragSelectText = makeDragSelectionTracker(card);

    card.addEventListener("click", (ev) => {
      const clickedSeekPill = Boolean(ev.target.closest("[data-seek-sec]"));
      if (
        !clickedSeekPill &&
        ev.target.closest(
          "[data-edit-sec], [data-save-sec], [data-cancel-sec], .inline-editor-box, a[href]"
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
      seekPlayerTo(sec.start_sec, false, "summary");
    });

    const durMin = Math.max(0.1, (sec.end_sec - sec.start_sec) / 60).toFixed(1);
    const rangeLabel = `${formatTimeHms(sec.start_sec)} – ${formatTimeHms(sec.end_sec)}`;

    if (isEditing) {
      card.innerHTML = `
        <div class="section-card-header">
          <button type="button" class="ts-pill" data-seek-sec="${sec.start_sec}" title="${escapeGtkText(t("section_seek_title"))}">
            ${escapeHtml(rangeLabel)} (${durMin}m)
          </button>
        </div>
        <div class="inline-editor-box">
          <label class="field-label" for="edit-sec-title-${sec.id}">${escapeHtml(t("section_title_label"))}</label>
          <input type="text" class="input input-sm" id="edit-sec-title-${sec.id}" />
          <label class="field-label" for="edit-sec-md-${sec.id}">${escapeHtml(t("section_markdown_label"))}</label>
          <textarea class="textarea" rows="6" id="edit-sec-md-${sec.id}"></textarea>
          <div class="inline-editor-footer">
            <span class="field-hint">${escapeHtml(t("markdown_edit_hint"))}</span>
            <div style="display: inline-flex; gap: 0.35rem;">
              <button type="button" class="btn btn-xs btn-ghost" data-cancel-sec="${sec.id}">${escapeHtml(t("cancel_edit_btn"))}</button>
              <button type="button" class="btn btn-xs btn-primary" data-save-sec="${sec.id}">${escapeHtml(t("save_edit_btn"))}</button>
            </div>
          </div>
        </div>
      `;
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
              mdTa ? mdTa.value : sec.markdown_text
            );
          } else if (ev.key === "Escape") {
            if (ev.isComposing || ev.keyCode === 229) {
              return;
            }
            ev.preventDefault();
            state.editingSectionId = null;
            state.editorSessionId = ++editorSessionSeq;
            refreshSingleSectionDom(projectId, sec.id, idx);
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
            saveSectionEdit(projectId, sec.id, idx, titleInp ? titleInp.value : sec.title, mdTa.value);
          } else if (ev.key === "Escape") {
            if (ev.isComposing || ev.keyCode === 229) {
              return;
            }
            ev.preventDefault();
            state.editingSectionId = null;
            state.editorSessionId = ++editorSessionSeq;
            refreshSingleSectionDom(projectId, sec.id, idx);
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
      card.querySelector("[data-cancel-sec]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.editingSectionId = null;
        state.editorSessionId = ++editorSessionSeq;
        refreshSingleSectionDom(projectId, sec.id, idx);
      });
      card.querySelector("[data-save-sec]")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        saveSectionEdit(
          projectId,
          sec.id,
          idx,
          titleInp ? titleInp.value : sec.title,
          mdTa ? mdTa.value : sec.markdown_text
        );
      });
      return card;
    }

    const editedTag = sec.is_edited
      ? `<span class="badge badge-muted">${escapeHtml(t("edited_badge"))}</span>`
      : "";

    card.innerHTML = `
      <div class="section-card-header">
        <div style="display: inline-flex; align-items: center; gap: 0.35rem; flex-wrap: wrap;">
          <button type="button" class="ts-pill" data-seek-sec="${sec.start_sec}" title="${escapeGtkText(t("section_seek_title"))}">
            ${escapeHtml(rangeLabel)}
          </button>
          <span class="badge badge-muted">${durMin} min</span>
          ${editedTag}
        </div>
        <button type="button" class="btn btn-xs btn-ghost" data-edit-sec="${sec.id}">${escapeHtml(t("edit_btn"))}</button>
      </div>
      <h4 class="section-card-title">${idx + 1}. ${escapeHtml(sec.title)}</h4>
      <div class="markdown-body">${renderSafeMarkdownBlocks(sec.markdown_text)}</div>
    `;

    card.querySelector("[data-edit-sec]")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openSectionEditor(projectId, sec.id, idx, "markdown");
    });
    card.addEventListener("dblclick", (ev) => {
      if (
        ev.target.closest(
          "[data-seek-sec], [data-edit-sec], [data-save-sec], [data-cancel-sec], .inline-editor-box"
        )
      ) {
        return;
      }
      const focusField = ev.target.closest(".section-card-title") ? "title" : "markdown";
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
    if (sec && existingEl) {
      existingEl.replaceWith(buildSectionCardElement(projectId, sec, secIdx, null, focusTarget));
    }
  }

  async function saveSectionEdit(projectId, sectionId, idx, newTitle, newMarkdown) {
    const cleanMd = normalizeComparableDraft(newMarkdown);
    if (!cleanMd) return;
    const sessionAtStart = state.editorSessionId;
    const bundle = state.projectBundles.get(projectId);
    const curSec = bundle?.sections.find((s) => s.id === sectionId);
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
      await persistSectionEdit(projectId, sectionId, idx, cleanTitle, cleanMd);
      if (state.editorSessionId === sessionAtStart && state.editingSectionId === sectionId) {
        state.editingSectionId = null;
        state.editorSessionId = ++editorSessionSeq;
        if (state.activeTab === projectId) {
          refreshSingleSectionDom(projectId, sectionId, idx);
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
    await flushPendingEditSaves();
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
      const updatedBundle = await apiFetch(`/api/projects/${projectId}/summarize`, {
        method: "POST",
        body: JSON.stringify({
          clean_transcript: Boolean(doClean),
          summarize_sections: true,
          min_section_seconds: minSec,
          llm_model: selectedLlm,
        }),
      });
      state.settings.llm_model = selectedLlm;
      syncSetupLlmSelect(selectedLlm);
      state.projectBundles.set(projectId, updatedBundle);
      if (state.activeTab === projectId) {
        renderWorkspace(updatedBundle);
      }
      showToast(t("toast_summary_ready"), "success");
    } catch (err) {
      showToast(err.message, "error");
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

  async function deleteProjectPermanently(projectId) {
    if (!window.confirm(t("confirm_delete_project"))) return;
    if (state.activeTab === projectId) {
      pauseAndSaveCurrentPlayer();
      state.loadedMediaProjectId = null;
    }
    try {
      await apiFetch(`/api/projects/${projectId}`, { method: "DELETE" });
      state.summarizingProjectIds.delete(projectId);
      state.tabSearchQuery.delete(projectId);
      state.tabPlaybackTime.delete(projectId);
      state.projectBundles.delete(projectId);
      state.openProjects = state.openProjects.filter((p) => p.id !== projectId);
      state.allProjects = state.allProjects.filter((p) => p.id !== projectId);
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
    for (const dlgId of ["auth-dialog", "library-dialog", "appearance-dialog", "export-dialog"]) {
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
      const apiKey = (document.getElementById("input-new-apikey")?.value || "").trim();
      const sessionOnly = Boolean(document.getElementById("chk-session-only-key")?.checked);
      const password = document.getElementById("input-new-key-password")?.value || "";

      if (!apiKey) {
        setAuthInlineError("API key cannot be empty.", "input-new-apikey");
        return;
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
        const msg = String(err.message || "");
        const targetId = /password/i.test(msg) ? "input-new-key-password" : "input-new-apikey";
        setAuthInlineError(msg, targetId);
      } finally {
        state.authRequestInFlight = false;
        if (submitBtn) submitBtn.disabled = false;
      }
    });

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
        setAuthInlineError(err.message, "input-unlock-password");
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
        const msg = String(err.message || "");
        const targetId =
          state.auth.has_saved_key && /current/i.test(msg)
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

    // Workspace View Mode Switcher & Metadata Actions
    document.querySelectorAll("[data-layout-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-layout-mode") || "split";
        state.viewMode = mode;
        document.getElementById("view-workspace")?.setAttribute("data-view-mode", mode);
        document.querySelectorAll("[data-layout-mode]").forEach((b) => {
          b.classList.toggle("active", b.getAttribute("data-layout-mode") === mode);
        });
      });
    });

    document.getElementById("btn-rename-project")?.addEventListener("click", () => {
      if (typeof state.activeTab === "number") promptRenameProject(state.activeTab);
    });
    document.getElementById("btn-delete-active-project")?.addEventListener("click", () => {
      if (typeof state.activeTab === "number") deleteProjectPermanently(state.activeTab);
    });
    document.getElementById("btn-rerun-summarize")?.addEventListener("click", () => triggerOnDemandSummarize(true));

    // Transcript Search Filter (isolated per project tab)
    document.getElementById("input-transcript-search")?.addEventListener("input", (ev) => {
      if (typeof state.activeTab === "number") {
        state.tabSearchQuery.set(state.activeTab, ev.target.value || "");
        const bundle = state.projectBundles.get(state.activeTab);
        if (bundle) renderTranscriptList(bundle);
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
