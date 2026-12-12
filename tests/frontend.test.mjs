import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const i18nCode = fs.readFileSync(path.join(repoRoot, "src", "i18n.js"), "utf8");
const appCode = fs.readFileSync(path.join(repoRoot, "src", "app.js"), "utf8");
const indexHtml = fs.readFileSync(path.join(repoRoot, "src", "index.html"), "utf8");

// Execute i18n.js and app.js in an isolated VM without `document` so pure core helpers export cleanly
const sandbox = { window: {}, globalThis: {} };
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(i18nCode, sandbox);
vm.runInContext(appCode, sandbox);

const i18n = sandbox.LECTURE_I18N;
const core = sandbox.LectureTranscriberCore;

assert.ok(i18n && i18n.en && i18n.it, "LECTURE_I18N must expose both `en` and `it` dictionaries");
assert.ok(core, "LectureTranscriberCore must be exported");

// 1. Verify 100% key parity between English (`en`) and Italian (`it`) UI dictionaries
const enKeys = Object.keys(i18n.en).sort();
const itKeys = Object.keys(i18n.it).sort();
assert.deepEqual(enKeys, itKeys, "English and Italian UI translation dictionaries must have identical keys");
for (const k of enKeys) {
  assert.ok(i18n.en[k].trim().length > 0, `Empty English translation for key: ${k}`);
  assert.ok(i18n.it[k].trim().length > 0, `Empty Italian translation for key: ${k}`);
}

// 2. Verify every `data-i18n*` attribute in `src/index.html` exists in both `en` and `it`
const htmlAttrRegex = /data-i18n(?:-placeholder|-title|-aria-label)?="([^"]+)"/g;
let match;
let checkedAttrs = 0;
while ((match = htmlAttrRegex.exec(indexHtml)) !== null) {
  const key = match[1];
  checkedAttrs++;
  assert.ok(key in i18n.en, `src/index.html references missing i18n.en key: "${key}"`);
  assert.ok(key in i18n.it, `src/index.html references missing i18n.it key: "${key}"`);
}
assert.ok(checkedAttrs >= 40, `Expected at least 40 localized attributes in index.html, found ${checkedAttrs}`);

// 3. Verify XSS escaping & safe Markdown rendering
const xssAttempt = `<img src=x onerror="alert('xss')"> **Entropia** e *energia* con \`dS >= 0\` <script>evil()</script>`;
const inlineHtml = core.renderSafeMarkdownInline(xssAttempt, "energia");
assert.ok(!inlineHtml.includes("<script>"), "Script tag must be escaped");
assert.ok(!inlineHtml.includes("<img"), "Img tag must be escaped");
assert.ok(inlineHtml.includes("&lt;img src=x"), "Escaped angle brackets expected");
assert.ok(inlineHtml.includes("<strong>Entropia</strong>"), "Bold Markdown expected");
assert.ok(inlineHtml.includes("<code>dS &gt;= 0</code>"), "Code span Markdown expected");
assert.ok(inlineHtml.includes("<mark>energia</mark>"), "Search highlight expected");

const blockMd = `# Slide 1: Termodinamica
- **Primo principio**: conservazione dell'energia
- *Sistema chiuso* con \`Q - L = dU\`
> Nota importante <script>boom()</script>
1. Passo uno
2. Passo due`;
const blockHtml = core.renderSafeMarkdownBlocks(blockMd);
assert.ok(!blockHtml.includes("<script>"), "Block markdown must escape raw HTML");
assert.ok(blockHtml.includes("<h3>Slide 1: Termodinamica</h3>"));
assert.ok(blockHtml.includes("<ul>"));
assert.ok(blockHtml.includes("<ol>"));
assert.ok(blockHtml.includes("<blockquote>Nota importante &lt;script&gt;boom()&lt;/script&gt;</blockquote>"));

// 4. Verify Sentence & Slow-Section Binary-Search Synchronization
const sentences = [
  { id: 101, start_sec: 1.0, end_sec: 4.5 },
  { id: 102, start_sec: 5.5, end_sec: 9.0 },  // 1.0s breath pause after sentence 101
  { id: 103, start_sec: 15.0, end_sec: 20.0 } // 6.0s long silence gap after sentence 102
];
assert.equal(core.findActiveSentenceIndex([], 3.0), -1);
assert.equal(core.findActiveSentenceIndex(sentences, 0.2), -1, "Before first sentence");
assert.equal(core.findActiveSentenceIndex(sentences, 2.5), 0, "Inside sentence 1");
assert.equal(core.findActiveSentenceIndex(sentences, 5.0), 0, "Short breath pause holds sentence 1 without flicker");
assert.equal(core.findActiveSentenceIndex(sentences, 6.0), 1, "Advances to sentence 2");
assert.equal(core.findActiveSentenceIndex(sentences, 12.0), -1, "Long 6s silence clears active sentence highlight");
assert.equal(core.findActiveSentenceIndex(sentences, 16.2), 2, "Advances to sentence 3");

const sections = [
  { id: 1, start_sec: 0.0, end_sec: 135.0 },
  { id: 2, start_sec: 135.0, end_sec: 290.0 },
  { id: 3, start_sec: 290.0, end_sec: 420.0 }
];
assert.equal(core.findActiveSectionIndex([], 10), -1);
assert.equal(core.findActiveSectionIndex(sections, 0.0), 0);
assert.equal(core.findActiveSectionIndex(sections, 95.0), 0);
assert.equal(core.findActiveSectionIndex(sections, 140.0), 1);
assert.equal(core.findActiveSectionIndex(sections, 419.9), 2);

// 5. Verify Timestamp formatting
assert.equal(core.formatTimeHms(0), "00:00");
assert.equal(core.formatTimeHms(125.9), "02:05");
assert.equal(core.formatTimeHms(3661), "01:01:01");

// 6. Verify multi-line inline Markdown line breaks & `$` replacement safety in code spans
const multilineInline = core.renderSafeMarkdownInline(
  "Prima riga con `$&` e `$$`\r\nSeconda *riga* con **formula**\nTerza ==nota==",
  "riga"
);
assert.ok(
  multilineInline.includes("<code>$&amp;</code> e <code>$$</code><br>Seconda <em><mark>riga</mark></em> con <strong>formula</strong><br>Terza <mark>nota</mark>"),
  `Multi-line inline markdown failed: ${multilineInline}`
);

// 7. Verify summary minimum section duration `<select>` options include 60s (1 min) and default to 120s (2 min)
function extractSelectOptions(html, selectId) {
  const selRe = new RegExp(`<select[^>]*id="${selectId}"[^>]*>([\\s\\S]*?)<\\/select>`);
  const m = html.match(selRe);
  assert.ok(m, `Missing <select id="${selectId}"> in src/index.html`);
  const opts = [];
  let selectedVal = null;
  const optRe = /<option([^>]*)>/g;
  let om;
  while ((om = optRe.exec(m[1])) !== null) {
    const attrs = om[1];
    const valMatch = attrs.match(/value="([^"]+)"/);
    if (valMatch) {
      opts.push(valMatch[1]);
      if (/\bselected\b/.test(attrs)) selectedVal = valMatch[1];
    }
  }
  return { opts, selectedVal };
}
const setupMinOpts = extractSelectOptions(indexHtml, "select-min-section-sec");
const wsMinOpts = extractSelectOptions(indexHtml, "workspace-min-section-sec");
assert.deepEqual(setupMinOpts.opts, ["60", "90", "120", "180", "240", "300"]);
assert.deepEqual(wsMinOpts.opts, ["60", "90", "120", "180", "240", "300"]);
assert.equal(setupMinOpts.selectedVal, "120");
assert.equal(wsMinOpts.selectedVal, "120");

const ytCookieOpts = extractSelectOptions(indexHtml, "select-youtube-cookies");
const loadingYtCookieOpts = extractSelectOptions(indexHtml, "loading-select-youtube-cookies");
assert.equal(ytCookieOpts.selectedVal, "auto");
assert.deepEqual(ytCookieOpts.opts, loadingYtCookieOpts.opts, "Setup and Retry YouTube cookie selects must have identical options");
assert.ok(
  ytCookieOpts.opts.includes("firefox") &&
    ytCookieOpts.opts.includes("chrome") &&
    ytCookieOpts.opts.includes("cookies_txt") &&
    ytCookieOpts.opts.includes("none")
);
assert.ok(indexHtml.includes('id="workspace-llm-model"'), "Missing #workspace-llm-model in src/index.html");
assert.ok(indexHtml.includes('id="input-custom-llm-model"'), "Missing #input-custom-llm-model in src/index.html");

// 8. Verify cross-platform filename & title derivation helpers for Browse / Drag-and-Drop
assert.equal(core.extractFilenameFromPath("/home/prof/lezioni/Fisica_01.mp4"), "Fisica_01.mp4");
assert.equal(core.extractFilenameFromPath("C:\\Users\\Prof\\Lezione.04.Entropia.mkv"), "Lezione.04.Entropia.mkv");
assert.equal(core.deriveTitleFromFilename("C:\\Users\\Prof\\Lezione.04.Entropia.mkv"), "Lezione.04.Entropia");
assert.equal(core.deriveTitleFromFilename(".hidden_recording"), ".hidden_recording");
assert.equal(core.isLikelyAudioFilename("registrazione.opus"), true);
assert.equal(core.isLikelyAudioFilename("slides_capture.mp4"), false);
assert.equal(core.isLikelyVideoFilename("Seminario_Ottica_Quantistica.mp4"), true);
assert.equal(core.isLikelyVideoFilename("registrazione.webm"), true);
assert.equal(core.isLikelyVideoFilename("registrazione.mp3"), false);
assert.equal(
  core.inferLocalMediaSourceType("Seminario_Ottica_Quantistica.mp4", "", "audio"),
  "video",
  "Picking an .mp4 while on the 'audio' tab must infer 'video'"
);
assert.equal(
  core.inferLocalMediaSourceType("Lezione_03.mp3", "", "video"),
  "audio",
  "Picking an .mp3 while on the 'video' tab must infer 'audio'"
);
assert.equal(
  core.inferLocalMediaSourceType("clip_senza_estensione", "audio/ogg", "youtube"),
  "audio"
);

// 9. Verify search highlighting never corrupts `code` span placeholders or HTML entities
const codePlaceholderSearch = core.renderSafeMarkdownInline(
  "Formula `dS >= 0` & condizione `Q > 0`",
  "code"
);
assert.equal(
  codePlaceholderSearch,
  "Formula <code>dS &gt;= 0</code> &amp; condizione <code>Q &gt; 0</code>",
  "Searching 'code' must never match internal CODE0 placeholders"
);
const insideCodeSearch = core.renderSafeMarkdownInline("Formula `dS >= 0` importante", "dS");
assert.equal(insideCodeSearch, "Formula <code><mark>dS</mark> &gt;= 0</code> importante");

const entitySafeSearch = core.renderSafeMarkdownInline("Entropia dS > 0 & dU < 10", "gt");
assert.equal(
  entitySafeSearch,
  "Entropia dS &gt; 0 &amp; dU &lt; 10",
  "Searching 'gt' must not corrupt '&gt;' HTML entity"
);
const ampSafeSearch = core.renderSafeMarkdownInline("Fisica & Matematica", "amp");
assert.equal(ampSafeSearch, "Fisica &amp; Matematica");

// 10. Verify simplified API Key dialog structure, first-open/Options language menus & stored-key deletion controls
assert.ok(
  indexHtml.includes('<dialog id="auth-dialog" class="modal-dialog"'),
  "#auth-dialog should use compact modal-dialog width instead of modal-dialog-lg"
);
const headerMatch = indexHtml.match(/<header[^>]*class="app-header"[^>]*>([\s\S]*?)<\/header>/);
assert.ok(headerMatch, "Missing <header class=\"app-header\"> in src/index.html");
assert.ok(
  !headerMatch[1].includes("lang-switch-pill") && !headerMatch[1].includes("data-set-ui-lang"),
  "Top header must not contain the UI language switcher (moved to first-open setup and Options)"
);
const saveKeyFormMatch = indexHtml.match(/<form[^>]*id="form-save-key"[^>]*>([\s\S]*?)<\/form>/);
assert.ok(saveKeyFormMatch, "Missing <form id=\"form-save-key\"> in src/index.html");
assert.ok(
  saveKeyFormMatch[1].includes('id="auth-first-open-lang-group"') &&
    saveKeyFormMatch[1].includes('id="btn-auth-ui-lang-en"') &&
    saveKeyFormMatch[1].includes('id="btn-auth-ui-lang-it"'),
  "First-open API key form (#form-save-key) must contain the interface language selector"
);
for (const requiredId of [
  "requirements-warning-banner",
  "btn-recheck-requirements",
  "link-ffmpeg-download",
  "auth-inline-error",
  "auth-first-open-lang-group",
  "btn-auth-ui-lang-en",
  "btn-auth-ui-lang-it",
  "options-ui-lang-group",
  "btn-ui-lang-en",
  "btn-ui-lang-it",
  "form-unlock-key",
  "auth-status-panel",
  "form-save-key",
  "form-reset-password",
  "auth-advanced-urls",
  "btn-unlock-goto-save",
  "btn-unlock-goto-reset",
  "btn-status-goto-save",
  "btn-status-goto-reset",
  "btn-submit-unlock",
  "btn-submit-save-key",
  "btn-submit-reset-password",
  "auth-unlocked-vault-note",
  "options-stored-keys-card",
  "btn-delete-key",
  "options-delete-confirm-row",
  "options-delete-confirm-text",
  "btn-cancel-delete-keys",
  "btn-confirm-delete-keys",
]) {
  assert.ok(
    indexHtml.includes(`id="${requiredId}"`),
    `Missing expected auth/options element #${requiredId} in src/index.html`
  );
}
const apiKeyInputMatch = indexHtml.match(/<input[^>]*id="input-new-apikey"[^>]*>/);
assert.ok(
  apiKeyInputMatch &&
    apiKeyInputMatch[0].includes('autocomplete="off"') &&
    apiKeyInputMatch[0].includes('autocorrect="off"') &&
    apiKeyInputMatch[0].includes('spellcheck="false"'),
  "#input-new-apikey must disable password-manager autofill and text-correction"
);
const advDetailsMatch = indexHtml.match(/<details[^>]*id="auth-advanced-urls"[^>]*>([\s\S]*?)<\/details>/);
assert.ok(advDetailsMatch, "Missing <details id=\"auth-advanced-urls\"> progressive disclosure");
assert.ok(
  advDetailsMatch[1].includes('id="input-stt-base-url"') &&
    advDetailsMatch[1].includes('id="input-llm-base-url"'),
  "Custom STT and LLM base URL inputs must be tucked inside <details id=\"auth-advanced-urls\">"
);

// 11. Verify single-block auto-save draft resolution helpers (sentence & summary section boundary cases)
assert.deepEqual(
  { ...core.resolveSentenceDraftSave({ text: "Primo principio." }, null) },
  { shouldSave: false, nextText: "Primo principio." },
  "Null draft must not trigger save"
);
assert.deepEqual(
  { ...core.resolveSentenceDraftSave({ text: "Primo principio." }, "   \n\t  ") },
  { shouldSave: false, nextText: "Primo principio." },
  "Empty/whitespace-only sentence draft must revert cleanly without saving blank text"
);
assert.deepEqual(
  { ...core.resolveSentenceDraftSave({ text: "Primo principio." }, "  Primo principio.  ") },
  { shouldSave: false, nextText: "Primo principio." },
  "Unchanged sentence draft (modulo outer whitespace) must not trigger redundant save"
);
assert.deepEqual(
  { ...core.resolveSentenceDraftSave({ text: "Primo principio." }, "  **Primo** principio!\nNota `dU`  ") },
  { shouldSave: true, nextText: "**Primo** principio!\nNota `dU`" },
  "Modified multi-line sentence draft must trim outer whitespace and save"
);

const sampleSec = {
  title: "Slide 1: Introduzione",
  markdown_text: "- Punto A\n- Punto B",
};
assert.deepEqual(
  { ...core.resolveSectionDraftSave(sampleSec, null, null) },
  { shouldSave: false, nextTitle: sampleSec.title, nextMarkdown: sampleSec.markdown_text }
);
assert.deepEqual(
  { ...core.resolveSectionDraftSave(sampleSec, "  Slide 1: Introduzione ", " - Punto A\n- Punto B\n") },
  { shouldSave: false, nextTitle: sampleSec.title, nextMarkdown: sampleSec.markdown_text },
  "Unchanged section title and markdown must not trigger redundant save"
);
assert.deepEqual(
  { ...core.resolveSectionDraftSave(sampleSec, "Nuovo Titolo", "   ") },
  { shouldSave: false, nextTitle: sampleSec.title, nextMarkdown: sampleSec.markdown_text },
  "Empty markdown body must not overwrite section with blank content"
);
assert.deepEqual(
  { ...core.resolveSectionDraftSave(sampleSec, "Slide 1–2: Termodinamica", sampleSec.markdown_text) },
  {
    shouldSave: true,
    nextTitle: "Slide 1–2: Termodinamica",
    nextMarkdown: sampleSec.markdown_text,
  },
  "Title-only modification on a summary section must trigger auto-save when switching blocks"
);
assert.deepEqual(
  { ...core.resolveSectionDraftSave(sampleSec, "   ", "- **Punto A aggiornato**") },
  {
    shouldSave: true,
    nextTitle: sampleSec.title,
    nextMarkdown: "- **Punto A aggiornato**",
  },
  "Clearing section title to blank while modifying markdown must preserve fallback title and save markdown"
);
assert.deepEqual(
  {
    ...core.resolveSentenceDraftSave(
      { text: "Riga uno\r\nRiga due " },
      "Riga uno\nRiga due"
    ),
  },
  { shouldSave: false, nextText: "Riga uno\r\nRiga due " },
  "Browser <textarea> CRLF->LF normalization and outer whitespace on untouched sentence must not trigger phantom auto-save"
);
assert.deepEqual(
  {
    ...core.resolveSectionDraftSave(
      { title: "Slide 1 ", markdown_text: "- Punto A\r\n- Punto B\r\n" },
      "Slide 1",
      "- Punto A\n- Punto B"
    ),
  },
  {
    shouldSave: false,
    nextTitle: "Slide 1 ",
    nextMarkdown: "- Punto A\r\n- Punto B\r\n",
  },
  "Browser <textarea> CRLF->LF normalization and outer whitespace on untouched summary section must not trigger phantom auto-save"
);

// 12. Verify RSSReader-style Antigravity thank-you note in README/docs & Options About/CC0/Repo card
const readmeMd = fs.readFileSync(path.join(repoRoot, "README.md"), "utf8");
const docsIndexMd = fs.readFileSync(path.join(repoRoot, "docs", "index.md"), "utf8");
const expectedThankYou =
  "This work was supported in part by complimentary access to Google Antigravity and Gemini 4 Carbon to accelerate scientific workflows. I thank the Antigravity team for their generosity.";
assert.ok(
  readmeMd.includes(`*${expectedThankYou}*`),
  "README.md must include the italicized Antigravity thank-you note matching RSSReader"
);
assert.ok(
  docsIndexMd.includes(`*${expectedThankYou}*`),
  "docs/index.md must include the italicized Antigravity thank-you note matching RSSReader"
);

const appearanceDlgMatch = indexHtml.match(
  /<dialog[^>]*id="appearance-dialog"[^>]*>([\s\S]*?)<\/dialog>/
);
assert.ok(appearanceDlgMatch, "Missing <dialog id=\"appearance-dialog\"> in src/index.html");
const appearanceDlgHtml = appearanceDlgMatch[1];
for (const requiredAboutId of [
  "options-ui-lang-group",
  "btn-ui-lang-en",
  "btn-ui-lang-it",
  "options-about-card",
  "options-about-heading",
  "options-about-license-badge",
  "options-about-desc",
  "options-about-thanks",
  "link-about-github-repo",
  "link-about-docs",
  "link-about-license",
]) {
  assert.ok(
    appearanceDlgHtml.includes(`id="${requiredAboutId}"`),
    `Options (#appearance-dialog) must contain #${requiredAboutId}`
  );
}
const aboutCardOpenTag = appearanceDlgHtml.match(/<div\b[^>]*id="options-about-card"[^>]*>/);
assert.ok(aboutCardOpenTag, "Missing #options-about-card opening tag");
assert.ok(
  aboutCardOpenTag[0].includes('role="group"') &&
    aboutCardOpenTag[0].includes('aria-labelledby="options-about-heading"') &&
    !aboutCardOpenTag[0].includes("aria-label="),
  `#options-about-card must use role="group" + aria-labelledby="options-about-heading" without prohibited aria-label on generic div: ${aboutCardOpenTag[0]}`
);
assert.ok(
  /<h3\b[^>]*id="options-about-heading"[^>]*>/.test(appearanceDlgHtml),
  "#options-about-heading must be a semantic <h3> element inside <dialog id=\"appearance-dialog\">"
);
assert.ok(
  appearanceDlgHtml.includes('href="https://github.com/dylanfesta/LectureTranscriber"') &&
    appearanceDlgHtml.includes('href="https://dylanfesta.github.io/LectureTranscriber/"') &&
    appearanceDlgHtml.includes('href="https://github.com/dylanfesta/LectureTranscriber/blob/main/LICENSE"'),
  "Options (#appearance-dialog) must link to the GitHub repository, documentation, and CC0-1.0 LICENSE"
);
for (const extAnchorMatch of appearanceDlgHtml.matchAll(/<a\b[^>]*>/g)) {
  const tag = extAnchorMatch[0];
  assert.ok(
    tag.includes('target="_blank"') &&
      tag.includes('rel="noopener noreferrer"') &&
      tag.includes("external-link"),
    `External link in Options must have target="_blank", rel="noopener noreferrer", and class "external-link": ${tag}`
  );
}
assert.equal(i18n.en.options_about_thanks, expectedThankYou);
assert.ok(
  i18n.en.options_about_desc.includes("CC0-1.0") &&
    i18n.it.options_about_desc.includes("CC0-1.0"),
  "Both EN and IT Options descriptions must explicitly state CC0-1.0"
);
assert.ok(
  i18n.it.options_about_thanks.includes("Google Antigravity") &&
    i18n.it.options_about_thanks.includes("Gemini 4 Carbon") &&
    i18n.it.options_about_thanks.includes("Antigravity"),
  "Italian Options thank-you message must thank Google Antigravity / Gemini 4 Carbon / Antigravity team"
);

// 13. Verify bilingual English/Italian documentation parity (MkDocs Material + README.md / README.it.md)
const readmeItMd = fs.readFileSync(path.join(repoRoot, "README.it.md"), "utf8");
const docsIndexItMd = fs.readFileSync(path.join(repoRoot, "docs", "index.it.md"), "utf8");
const docsReqs = fs.readFileSync(path.join(repoRoot, "docs", "requirements.txt"), "utf8");
const mkdocsYml = fs.readFileSync(path.join(repoRoot, "mkdocs.yml"), "utf8");

assert.ok(
  readmeItMd.includes(`*${i18n.it.options_about_thanks}*`),
  "README.it.md must include the italicized Italian Antigravity thank-you note"
);
assert.ok(
  docsIndexItMd.includes(`*${i18n.it.options_about_thanks}*`),
  "docs/index.it.md must include the italicized Italian Antigravity thank-you note"
);
assert.ok(
  readmeMd.includes("README.it.md") &&
    readmeMd.includes("https://dylanfesta.github.io/LectureTranscriber/it/") &&
    readmeItMd.includes("README.md") &&
    readmeItMd.includes("https://dylanfesta.github.io/LectureTranscriber/it/") &&
    readmeItMd.includes("CC0-1.0"),
  "README.md and README.it.md must cross-link each other and both EN/IT documentation sites"
);
assert.ok(
  /^mkdocs-static-i18n>=1\.2/m.test(docsReqs),
  "docs/requirements.txt must include mkdocs-static-i18n>=1.2 for bilingual MkDocs builds"
);
assert.ok(
  !mkdocsYml.includes("default_language:"),
  "mkdocs.yml must use mkdocs-static-i18n v1.x schema (`default: true` under `languages:`) without removed v0.x `default_language:`"
);
assert.ok(
  mkdocsYml.includes("docs_structure: suffix") &&
    mkdocsYml.includes("reconfigure_material: true") &&
    mkdocsYml.includes("reconfigure_search: true") &&
    mkdocsYml.includes("locale: en") &&
    mkdocsYml.includes("locale: it") &&
    mkdocsYml.includes("name: Italiano"),
  "mkdocs.yml must configure mkdocs-static-i18n suffix mode for English (en) and Italiano (it)"
);

// Extract all `nav:` page targets and labels from mkdocs.yml and verify 100% EN/IT file & nav_translations parity
const navBlockMatch = mkdocsYml.match(/^nav:\r?\n([\s\S]*)$/m);
assert.ok(navBlockMatch, "mkdocs.yml must contain a `nav:` block");
const navLines = navBlockMatch[1].split(/\r?\n/).filter((l) => l.trim().length > 0 && !l.trim().startsWith("#"));
const navLabels = [];
const navPages = [];
for (const line of navLines) {
  const itemMatch = line.match(/^\s*-\s+([^:]+):\s*(.*)$/);
  assert.ok(itemMatch, `Unexpected line inside mkdocs.yml nav block: ${line}`);
  const label = itemMatch[1].trim().replace(/^["']|["']$/g, "");
  const target = itemMatch[2].trim().replace(/^["']|["']$/g, "");
  navLabels.push(label);
  if (target.endsWith(".md")) {
    navPages.push(target);
  }
}
assert.ok(navPages.length >= 5, `Expected at least 5 documentation pages in mkdocs.yml nav, got ${navPages.length}`);

const navTransMatch = mkdocsYml.match(/nav_translations:\r?\n((?:[ \t]{12,}[^\r\n]+\r?\n?)+)/);
assert.ok(navTransMatch, "mkdocs.yml must define `nav_translations:` under `locale: it`");
const navTranslations = new Map();
for (const rawLine of navTransMatch[1].split(/\r?\n/)) {
  if (!rawLine.trim()) continue;
  const kv = rawLine.match(/^\s*([^:]+):\s*(.+)$/);
  assert.ok(kv, `Invalid nav_translations entry in mkdocs.yml: ${rawLine}`);
  const k = kv[1].trim().replace(/^["']|["']$/g, "");
  const v = kv[2].trim().replace(/^["']|["']$/g, "");
  assert.ok(v.length > 0, `Empty Italian nav translation for "${k}"`);
  navTranslations.set(k, v);
}
for (const navLabel of navLabels) {
  assert.ok(
    navTranslations.has(navLabel),
    `Missing Italian nav_translations entry in mkdocs.yml for nav item: "${navLabel}"`
  );
}

// Verify bidirectional 1:1 parity between docs/*.md, docs/*.it.md, and mkdocs.yml nav (no orphan pages),
// 4-space-aligned fenced code blocks, zero Python-Markdown `\$` backslash leaks, and valid relative .md links
const docsDir = path.join(repoRoot, "docs");
const stripCodeFromMarkdown = (md) =>
  md
    .replace(/^([ \t]*)```[^\r\n]*\r?\n[\s\S]*?^\1```[ \t]*$/gm, "")
    .replace(/``[^`\r\n]+``|`[^`\r\n]+`/g, "");

// Self-check helper: inline triple backticks must never swallow links before a fenced code block
assert.ok(
  stripCodeFromMarkdown("Inline (`` ``` ``) then [Guide](installation.md)\n\n```bash\necho [skip](fake.md)\n```\n").includes(
    "[Guide](installation.md)"
  ),
  "stripCodeFromMarkdown must preserve prose links between inline backticks and fenced code blocks"
);

const allDocFiles = fs
  .readdirSync(docsDir)
  .filter((f) => f.endsWith(".md"))
  .sort();
const expectedDocFiles = [...navPages, ...navPages.map((p) => p.replace(/\.md$/, ".it.md"))].sort();
assert.deepEqual(
  allDocFiles,
  expectedDocFiles,
  "Every docs/*.md and docs/*.it.md file must have a 1:1 EN/IT counterpart and be listed in mkdocs.yml nav"
);

const mdLinkRegex = /(?<!!)\[[^\]]+\]\(([^)]+)\)/g;

for (const relPage of navPages) {
  const enPath = path.join(docsDir, relPage);
  const itRelPage = relPage.replace(/\.md$/, ".it.md");
  const itPath = path.join(docsDir, itRelPage);
  assert.ok(fs.existsSync(enPath), `Missing English doc file referenced in nav: docs/${relPage}`);
  assert.ok(fs.existsSync(itPath), `Missing Italian doc translation file: docs/${itRelPage}`);

  const enContent = fs.readFileSync(enPath, "utf8");
  const itContent = fs.readFileSync(itPath, "utf8");
  assert.ok(/^#\s+\S+/m.test(enContent), `docs/${relPage} must have a top-level H1 heading`);
  assert.ok(/^#\s+\S+/m.test(itContent), `docs/${itRelPage} must have a top-level H1 heading`);

  for (const [docLabel, content] of [
    [`docs/${relPage}`, enContent],
    [`docs/${itRelPage}`, itContent],
  ]) {
    const fenceMatches = [...content.matchAll(/^([ \t]*)```/gm)];
    assert.equal(fenceMatches.length % 2, 0, `Unbalanced fenced code blocks in ${docLabel}`);
    for (const fm of fenceMatches) {
      assert.ok(
        !fm[1].includes("\t") && fm[1].length % 4 === 0,
        `${docLabel} contains non-4-space-aligned fenced code block (${fm[1].length} spaces), which breaks Python-Markdown nested blocks`
      );
    }

    const cleaned = stripCodeFromMarkdown(content);
    assert.ok(
      !cleaned.includes("\\$"),
      `${docLabel} contains escaped '\\$' outside code spans, which renders a literal backslash in Python-Markdown / MkDocs`
    );

    mdLinkRegex.lastIndex = 0;
    let lm;
    while ((lm = mdLinkRegex.exec(cleaned)) !== null) {
      const rawHref = lm[1].trim().split(/\s+/)[0];
      if (
        rawHref.startsWith("http://") ||
        rawHref.startsWith("https://") ||
        rawHref.startsWith("#") ||
        rawHref.startsWith("mailto:")
      ) {
        continue;
      }
      const [filePart] = rawHref.split("#");
      assert.ok(
        !filePart.endsWith(".it.md"),
        `${docLabel} must link to canonical default .md filenames (not .it.md) for mkdocs-static-i18n suffix resolution: "${rawHref}"`
      );
      const resolvedTarget = path.resolve(path.dirname(path.join(docsDir, relPage)), filePart);
      assert.ok(
        fs.existsSync(resolvedTarget),
        `${docLabel} contains broken relative link "${rawHref}" (missing ${resolvedTarget})`
      );
    }
  }
}

console.log(`✓ Frontend test suite passed (${enKeys.length} EN/IT keys, ${checkedAttrs} HTML bindings, ${navPages.length} bilingual EN/IT docs pages, XSS, multi-line Markdown, single-block draft resolution, simplified auth/options, CC0/repo/Antigravity credits & sync verified).`);
