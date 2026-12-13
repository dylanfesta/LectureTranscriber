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
  "Empty markdown body must not overwrite non-empty section with blank content during implicit auto-save"
);
assert.deepEqual(
  {
    ...core.resolveSectionDraftSave(
      { title: "New Section", markdown_text: "" },
      "Slide 3: Entropia",
      "   "
    ),
  },
  { shouldSave: true, nextTitle: "Slide 3: Entropia", nextMarkdown: "" },
  "Editing title on a newly-created empty section must auto-save even while markdown is still empty"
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

// 14. Verify API key sanitizer & validator (cleans quotes/backticks/Bearer, rejects prose/stray quotes/non-ASCII)
assert.deepEqual(
  { ...core.sanitizeApiKeyInput('  "sk-or-v1-abc123"  ') },
  { ok: true, key: "sk-or-v1-abc123", errorKey: null }
);
assert.deepEqual(
  { ...core.sanitizeApiKeyInput("`sk-or-v1-abc123`") },
  { ok: true, key: "sk-or-v1-abc123", errorKey: null }
);
assert.deepEqual(
  { ...core.sanitizeApiKeyInput("Authorization: Bearer 'sk-or-v1-abc123'") },
  { ok: true, key: "sk-or-v1-abc123", errorKey: null }
);
assert.deepEqual(
  { ...core.sanitizeApiKeyInput("my key is `sk-or-v1-abc123`") },
  { ok: false, key: "", errorKey: "auth_err_key_whitespace" }
);
assert.deepEqual(
  { ...core.sanitizeApiKeyInput('sk-or-v1-"abc123') },
  { ok: false, key: "", errorKey: "auth_err_key_quotes" }
);
assert.deepEqual(
  { ...core.sanitizeApiKeyInput("sk-or-v1-abc\u2026123") },
  { ok: false, key: "", errorKey: "auth_err_key_non_ascii" }
);
assert.deepEqual(
  { ...core.sanitizeApiKeyInput('""') },
  { ok: false, key: "", errorKey: "auth_err_key_empty" }
);

// 15. Verify integer-second block creation & retiming slider constraints (exact task example: 45s & 1:01 -> 46..60)
assert.deepEqual(
  { ...core.computeNewBlockTimeBounds(45, 61, 180, 50) },
  { canCreate: true, minSec: 46, maxSec: 60, defaultSec: 50 },
  "Block at 45s with block below at 1:01 (61s) must constrain created block strictly to integer seconds 46..60 (1:00)"
);
assert.deepEqual(
  { ...core.computeNewBlockTimeBounds(45.8, 61.9, 180, 70) },
  { canCreate: true, minSec: 46, maxSec: 60, defaultSec: 60 },
  "Fractional timestamps must floor cleanly to integer bounds 46..60 and clamp defaultSec to maxSec"
);
assert.deepEqual(
  { ...core.computeNewBlockTimeBounds(45, 47, 180, 45.2) },
  { canCreate: true, minSec: 46, maxSec: 46, defaultSec: 46 },
  "Tight 2s gap (45s and 47s) leaves single valid integer second 46s"
);
assert.deepEqual(
  { ...core.computeNewBlockTimeBounds(45, 46, 180, 45.5) },
  { canCreate: false, minSec: 46, maxSec: 45, defaultSec: null },
  "Adjacent 1s blocks (45s and 46s) have no integer second between them and must disable creation"
);
assert.deepEqual(
  { ...core.computeNewBlockTimeBounds(45.1, 45.9, 180, 45.5) },
  { canCreate: false, minSec: 46, maxSec: 44, defaultSec: null },
  "Sub-second blocks in same second (45.1s and 45.9s) must disable creation"
);
assert.deepEqual(
  { ...core.computeNewBlockTimeBounds(45, null, 120.7, 52.3) },
  { canCreate: true, minSec: 46, maxSec: 120, defaultSec: 52 },
  "Creating below the last block uses integer floor of lecture duration"
);
assert.deepEqual(
  { ...core.computeNewBlockTimeBounds(120, null, 120.7, 120.7) },
  { canCreate: false, minSec: 121, maxSec: 120, defaultSec: null },
  "Block already at final integer second of lecture duration must forbid creating blocks past lecture end"
);
assert.deepEqual(
  { ...core.computeSectionTimeBounds(0, null, 120) },
  { canAdjust: true, minSec: 1, maxSec: 119, defaultSec: 60 },
  "Splitting a 1-section 0..120s lecture constrains new section slider to integer seconds 1..119"
);
assert.deepEqual(
  { ...core.computeSectionTimeBounds(119, null, 120) },
  { canAdjust: false, minSec: 120, maxSec: 119, defaultSec: null },
  "Trailing 1s section [119..120] at lecture end must forbid infinite section creation past 120s"
);
assert.deepEqual(
  { ...core.computeExistingBlockTimeBounds(45, 61, 180) },
  { canAdjust: true, minSec: 46, maxSec: 60 }
);
assert.deepEqual(
  { ...core.computeExistingBlockTimeBounds(null, 4.0, 180) },
  { canAdjust: true, minSec: 0, maxSec: 3 }
);

// 16. Verify 3-column resize & snap-to-close step math (resistance at minColPx, snap below snapClosePx, reopen hysteresis)
assert.deepEqual(
  {
    ...core.computeColumnResizeStep({
      startLeftPx: 450,
      startRightPx: 450,
      dx: 80,
      minColPx: 200,
      snapClosePx: 110,
      snapReopenPx: 145,
    }),
  },
  { snappedSide: null, nearSnapSide: null, leftPx: 530, rightPx: 370 }
);
assert.deepEqual(
  {
    ...core.computeColumnResizeStep({
      startLeftPx: 450,
      startRightPx: 450,
      dx: -290, // desiredLeft = 160 (< 200 minColPx, > 110 snapClosePx)
      minColPx: 200,
      snapClosePx: 110,
      snapReopenPx: 145,
    }),
  },
  { snappedSide: null, nearSnapSide: "left", leftPx: 200, rightPx: 700 },
  "Dragging between snapClosePx and minColPx holds minColPx with near-snap tension"
);
assert.deepEqual(
  {
    ...core.computeColumnResizeStep({
      startLeftPx: 450,
      startRightPx: 450,
      dx: -360, // desiredLeft = 90 (<= 110 snapClosePx)
      minColPx: 200,
      snapClosePx: 110,
      snapReopenPx: 145,
    }),
  },
  { snappedSide: "left", nearSnapSide: null, leftPx: 0, rightPx: 900 },
  "Dragging past snapClosePx snaps left column completely closed"
);
assert.deepEqual(
  {
    ...core.computeColumnResizeStep({
      startLeftPx: 450,
      startRightPx: 450,
      dx: -320, // desiredLeft = 130 (< 145 snapReopenPx while already snapped left)
      minColPx: 200,
      snapClosePx: 110,
      snapReopenPx: 145,
      prevSnappedSide: "left",
    }),
  },
  { snappedSide: "left", nearSnapSide: null, leftPx: 0, rightPx: 900 },
  "Hysteresis keeps column snapped closed until dragged past snapReopenPx"
);
assert.deepEqual(
  {
    ...core.computeColumnResizeStep({
      startLeftPx: 450,
      startRightPx: 450,
      dx: -280, // desiredLeft = 170 (>= 145 snapReopenPx)
      minColPx: 200,
      snapClosePx: 110,
      snapReopenPx: 145,
      prevSnappedSide: "left",
    }),
  },
  { snappedSide: null, nearSnapSide: "left", leftPx: 200, rightPx: 700 },
  "Dragging back past snapReopenPx snaps column back open"
);
assert.deepEqual(
  {
    ...core.computeColumnResizeStep({
      startLeftPx: 450,
      startRightPx: 450,
      dx: 370, // desiredRight = 80 (<= 110 snapClosePx)
      minColPx: 200,
      snapClosePx: 110,
      snapReopenPx: 145,
    }),
  },
  { snappedSide: "right", nearSnapSide: null, leftPx: 900, rightPx: 0 },
  "Dragging right past snapClosePx snaps right column completely closed"
);

for (const removedId of [
  "workspace-columns-bar",
  "btn-toggle-col-player",
  "btn-toggle-col-transcript",
  "btn-toggle-col-summary",
  "btn-reset-columns",
  "btn-rename-project",
  "btn-delete-active-project",
]) {
  assert.ok(
    !indexHtml.includes(`id="${removedId}"`),
    `Removed UI element #${removedId} must not appear in src/index.html`
  );
}

for (const wsColId of [
  "workspace-columns-row",
  "workspace-col-player",
  "workspace-col-transcript",
  "workspace-col-summary",
  "workspace-collapsed-player",
  "workspace-collapsed-transcript",
  "workspace-collapsed-summary",
  "workspace-resizer-1",
  "workspace-resizer-2",
  "workspace-all-closed-state",
  "delete-project-dialog",
  "delete-project-modal-title",
  "delete-project-target-title",
  "delete-project-warning-text",
  "form-delete-project-confirm",
  "input-delete-project-confirm",
  "delete-project-inline-error",
  "btn-cancel-delete-project",
  "btn-confirm-delete-project",
]) {
  assert.ok(
    indexHtml.includes(`id="${wsColId}"`),
    `Missing workspace/dialog element #${wsColId} in src/index.html`
  );
}
assert.ok(
  indexHtml.includes('aria-describedby="delete-project-warning-text delete-project-inline-error"'),
  "#input-delete-project-confirm must reference warning text and inline error via aria-describedby"
);

// 17. Verify collapsed column vertical handle bar pull-to-expand math
assert.deepEqual(
  {
    ...core.computeCollapsedBarExpandStep({
      expandSide: "left",
      dx: -20, // < 36px snapOpenPx
      startLeftNeighborPx: 800,
    }),
  },
  {
    isOpen: false,
    nearSnap: false,
    activeNeighbor: "left",
    expandedPx: 0,
    neighborPx: 800,
    pullPx: 20,
  },
  "Tiny pull below snapOpenPx keeps collapsed bar closed"
);
assert.deepEqual(
  {
    ...core.computeCollapsedBarExpandStep({
      expandSide: "left",
      dx: -80, // >= 36px snapOpenPx, < 200px minColPx
      startLeftNeighborPx: 800,
    }),
  },
  {
    isOpen: true,
    nearSnap: true,
    activeNeighbor: "left",
    expandedPx: 200,
    neighborPx: 600,
    pullPx: 80,
  },
  "Pulling collapsed right-edge bar left past snapOpenPx opens at minColPx with nearSnap indicator"
);
assert.deepEqual(
  {
    ...core.computeCollapsedBarExpandStep({
      expandSide: "left",
      dx: -360,
      startLeftNeighborPx: 800,
    }),
  },
  {
    isOpen: true,
    nearSnap: false,
    activeNeighbor: "left",
    expandedPx: 360,
    neighborPx: 440,
    pullPx: 360,
  },
  "Pulling collapsed right-edge bar left 360px expands column smoothly to 360px"
);
assert.deepEqual(
  {
    ...core.computeCollapsedBarExpandStep({
      expandSide: "left",
      dx: -20, // pushed back <= 28px snapCloseBackPx while wasOpenedDuringDrag
      startLeftNeighborPx: 800,
      wasOpenedDuringDrag: true,
    }),
  },
  {
    isOpen: false,
    nearSnap: false,
    activeNeighbor: "left",
    expandedPx: 0,
    neighborPx: 800,
    pullPx: 20,
  },
  "Pushing back to edge mid-drag snaps column back to collapsed vertical bar"
);
assert.deepEqual(
  {
    ...core.computeCollapsedBarExpandStep({
      expandSide: "right",
      dx: 320,
      startRightNeighborPx: 900,
    }),
  },
  {
    isOpen: true,
    nearSnap: false,
    activeNeighbor: "right",
    expandedPx: 320,
    neighborPx: 580,
    pullPx: 320,
  },
  "Pulling collapsed left-edge Player bar right 320px expands Player to 320px"
);
assert.deepEqual(
  {
    ...core.computeCollapsedBarExpandStep({
      expandSide: "both",
      dx: -260,
      startLeftNeighborPx: 600,
      startRightNeighborPx: 600,
    }),
  },
  {
    isOpen: true,
    nearSnap: false,
    activeNeighbor: "left",
    expandedPx: 260,
    neighborPx: 340,
    pullPx: 260,
  },
  "Pulling center collapsed Transcript bar left expands into left neighbor (Player)"
);
assert.deepEqual(
  {
    ...core.computeCollapsedBarExpandStep({
      expandSide: "both",
      dx: 280,
      startLeftNeighborPx: 600,
      startRightNeighborPx: 600,
    }),
  },
  {
    isOpen: true,
    nearSnap: false,
    activeNeighbor: "right",
    expandedPx: 280,
    neighborPx: 320,
    pullPx: 280,
  },
  "Pulling center collapsed Transcript bar right expands into right neighbor (Summary)"
);
assert.deepEqual(
  {
    ...core.computeCollapsedBarExpandStep({
      expandSide: "both",
      dx: -30,
      startLeftNeighborPx: 600,
      startRightNeighborPx: 600,
      openedNeighborSide: "left",
    }),
  },
  {
    isOpen: true,
    nearSnap: true,
    activeNeighbor: "left",
    expandedPx: 200,
    neighborPx: 400,
    pullPx: 30,
  },
  "Center bar close hysteresis applies on the currently opened neighbor side (left)"
);
assert.deepEqual(
  {
    ...core.computeCollapsedBarExpandStep({
      expandSide: "both",
      dx: 30, // crossed 0 from left to right (< 36px snapOpenPx on right)
      startLeftNeighborPx: 600,
      startRightNeighborPx: 600,
      openedNeighborSide: "left",
    }),
  },
  {
    isOpen: false,
    nearSnap: false,
    activeNeighbor: "right",
    expandedPx: 0,
    neighborPx: 600,
    pullPx: 30,
  },
  "Crossing dx=0 from left to right must not leak left-side close hysteresis onto unopened right side"
);
assert.deepEqual(
  {
    ...core.computeCollapsedBarExpandStep({
      expandSide: "right",
      dx: 60,
      startRightNeighborPx: 0, // all 3 columns closed
    }),
  },
  {
    isOpen: true,
    nearSnap: false,
    activeNeighbor: null,
    expandedPx: 200,
    neighborPx: 0,
    pullPx: 60,
  },
  "Pulling a collapsed bar when all 3 columns are closed opens it cleanly"
);

// 18. Verify language-aware permanent delete confirmation validator ("yes" in EN; "si", "Sì" & variations in IT)
for (const validEn of ["yes", "YES", "Yes", "yEs", "  yes  ", "\tyes\n"]) {
  assert.equal(
    core.isValidDeleteConfirmation(validEn, "en"),
    true,
    `Expected "${validEn}" to be accepted in English UI`
  );
}
for (const invalidEn of ["", "   ", "no", "y", "ye", "yep", "yeah", "yes!", "si", "sì", "Sì"]) {
  assert.equal(
    core.isValidDeleteConfirmation(invalidEn, "en"),
    false,
    `Expected "${invalidEn}" to be rejected in English UI`
  );
}

for (const validIt of [
  "si",
  "Si",
  "SI",
  "sI",
  "  si  ",
  "sì",
  "Sì",
  "SÌ",
  "sÌ",
  "s\u0069\u0300", // NFD decomposed "sì"
  "S\u0049\u0300", // NFD decomposed "SÌ"
  "sí",
  "Sí",
  "SÍ",
  "s\u0069\u0301", // NFD decomposed "sí"
  "si'",
  "Si'",
  "SI'",
  "si\u2019",
  "Si\u2019",
  "si\u2018",
  "si`",
  "si\u00b4",
  "Si\u00b4",
  "  Sì  ",
]) {
  assert.equal(
    core.isValidDeleteConfirmation(validIt, "it"),
    true,
    `Expected "${validIt}" to be accepted in Italian UI`
  );
}
for (const invalidIt of [
  "",
  "   ",
  "no",
  "s",
  "siamo",
  "sicuro",
  "sì!",
  "sì'",
  "yes",
  "YES",
]) {
  assert.equal(
    core.isValidDeleteConfirmation(invalidIt, "it"),
    false,
    `Expected "${invalidIt}" to be rejected in Italian UI`
  );
}

// Verify permanent-loss warning copy in both EN and IT dictionaries
assert.ok(
  /lost/i.test(i18n.en.delete_modal_warning) && /retriev/i.test(i18n.en.delete_modal_warning),
  "English delete_modal_warning must state data will be lost and cannot be retrieved"
);
assert.ok(
  /persi/i.test(i18n.it.delete_modal_warning) && /recuperat/i.test(i18n.it.delete_modal_warning),
  "Italian delete_modal_warning must state data will be lost and cannot be retrieved"
);

// 19. Verify collapsible eyeglass search bars (Transcript + Summary, closed by default, left of Export) & case-insensitive search/highlight
const transcriptHeaderActionsMatch = indexHtml.match(
  /id="workspace-col-transcript"[\s\S]*?<div class="pane-header-actions">([\s\S]*?)<\/div>/
);
assert.ok(transcriptHeaderActionsMatch, "Missing transcript .pane-header-actions in src/index.html");
const tActionsHtml = transcriptHeaderActionsMatch[1];
const tToggleIdx = tActionsHtml.indexOf('id="btn-toggle-transcript-search"');
const tExportIdx = tActionsHtml.indexOf('id="btn-export-transcript"');
assert.ok(
  tToggleIdx >= 0 && tExportIdx > tToggleIdx,
  "#btn-toggle-transcript-search eyeglass button must appear to the left of #btn-export-transcript"
);
assert.ok(
  tActionsHtml.includes("<svg") && tActionsHtml.includes('aria-expanded="false"'),
  "#btn-toggle-transcript-search must render an eyeglass SVG icon with aria-expanded=\"false\" by default"
);

const summaryHeaderActionsMatch = indexHtml.match(
  /id="workspace-col-summary"[\s\S]*?<div class="pane-header-actions">([\s\S]*?)<\/div>/
);
assert.ok(summaryHeaderActionsMatch, "Missing summary .pane-header-actions in src/index.html");
const sActionsHtml = summaryHeaderActionsMatch[1];
const sToggleIdx = sActionsHtml.indexOf('id="btn-toggle-summary-search"');
const sExportIdx = sActionsHtml.indexOf('id="btn-export-summary"');
assert.ok(
  sToggleIdx >= 0 && sExportIdx > sToggleIdx,
  "#btn-toggle-summary-search eyeglass button must appear to the left of #btn-export-summary"
);
assert.ok(
  sActionsHtml.includes("<svg") && sActionsHtml.includes('aria-expanded="false"'),
  "#btn-toggle-summary-search must render an eyeglass SVG icon with aria-expanded=\"false\" by default"
);

assert.ok(
  /<div[^>]*class="[^"]*\bpane-subtoolbar\b[^"]*\bhidden\b[^"]*"[^>]*id="transcript-search-toolbar"/.test(
    indexHtml
  ),
  "#transcript-search-toolbar must be closed (.hidden) by default in src/index.html"
);
assert.ok(
  /<div[^>]*class="[^"]*\bpane-subtoolbar\b[^"]*\bhidden\b[^"]*"[^>]*id="summary-search-toolbar"/.test(
    indexHtml
  ),
  "#summary-search-toolbar must be closed (.hidden) by default in src/index.html"
);
assert.ok(
  indexHtml.includes('id="input-transcript-search"') &&
    indexHtml.includes('id="input-summary-search"'),
  "Both #input-transcript-search and #input-summary-search must exist in src/index.html"
);

// Case-insensitive search matching across ASCII, accented Italian Unicode (NFC & NFD), Markdown tokens, and summary sections
assert.equal(core.matchesCaseInsensitiveSearch("Secondo Principio ed Entropia", ""), true);
assert.equal(core.matchesCaseInsensitiveSearch("Secondo Principio ed Entropia", "   "), true);
assert.equal(core.matchesCaseInsensitiveSearch("Secondo Principio ed Entropia", "ENTROPIA"), true);
assert.equal(core.matchesCaseInsensitiveSearch("Secondo Principio ed Entropia", "secondo principio"), true);
assert.equal(core.matchesCaseInsensitiveSearch("Secondo Principio ed Entropia", "eNtRoPiA"), true);
assert.equal(core.matchesCaseInsensitiveSearch("Irreversibilità dei processi", "IRREVERSIBILITÀ"), true);
assert.equal(
  core.matchesCaseInsensitiveSearch("Irreversibilita\u0300 dei processi", "IRREVERSIBILITÀ"),
  true,
  "NFD decomposed accented text must match NFC uppercase query case-insensitively"
);
assert.equal(
  core.matchesCaseInsensitiveSearch("IRREVERSIBILITÀ DEI PROCESSI", "irreversibilita\u0300"),
  true,
  "NFC uppercase accented text must match NFD decomposed lowercase query case-insensitively"
);
assert.equal(
  core.matchesCaseInsensitiveSearch("- **Primo** principio e `dS >= 0`", "PRIMO PRINCIPIO"),
  true,
  "Case-insensitive search must also match phrases spanning inline Markdown formatting"
);
assert.equal(
  core.matchesCaseInsensitiveSearch("- **Primo** principio e `dS >= 0`", "ds >= 0"),
  true
);
assert.equal(core.matchesCaseInsensitiveSearch("Primo principio", "Carnot"), false);

const testSummarySection = {
  title: "Slide 3–4: Ciclo di Carnot",
  markdown_text: "### Rendimento Termico\n- **Formula**: `eta = 1 - T_c / T_h`\n> Limite *teorico* reversibile",
};
assert.equal(core.matchesSectionSearch(testSummarySection, "CICLO DI CARNOT"), true);
assert.equal(core.matchesSectionSearch(testSummarySection, "ciclo di carnot"), true);
assert.equal(core.matchesSectionSearch(testSummarySection, "RENDIMENTO TERMICO"), true);
assert.equal(core.matchesSectionSearch(testSummarySection, "ETA = 1 - T_C / T_H"), true);
assert.equal(core.matchesSectionSearch(testSummarySection, "limite teorico"), true);
assert.equal(core.matchesSectionSearch(testSummarySection, "Maxwell"), false);

// Case-insensitive `<mark>` highlighting in section titles and block-level Markdown (preserving original case & escaping XSS)
const highlightedTitle = core.renderSafeHighlightedText(
  "Slide 1–2: Entropia <script>x</script> & Calore",
  "ENTROPIA"
);
assert.equal(
  highlightedTitle,
  "Slide 1–2: <mark>Entropia</mark> &lt;script&gt;x&lt;/script&gt; &amp; Calore"
);

const highlightedBlocks = core.renderSafeMarkdownBlocks(
  `# Slide 1: Termodinamica
- **Entropia**: \`dS >= 0\` & Irreversibilità
> Ciclo di *Carnot*
\`\`\`
delta_S = Q_rev / T
\`\`\``,
  "IRREVERSIBILITÀ"
);
assert.ok(
  highlightedBlocks.includes("<mark>Irreversibilità</mark>"),
  `Block Markdown must highlight accented matches case-insensitively while preserving original casing: ${highlightedBlocks}`
);
const highlightedCodeBlocks = core.renderSafeMarkdownBlocks(
  "```\ndelta_S = Q_rev / T\n```\n- Formula `dS >= 0`",
  "q_rev"
);
assert.ok(
  highlightedCodeBlocks.includes("<pre><code>delta_S = <mark>Q_rev</mark> / T</code></pre>"),
  `Fenced code blocks in summary sections must highlight case-insensitive matches safely: ${highlightedCodeBlocks}`
);
const entityBoundaryHighlight = core.renderSafeMarkdownInline(
  "Condizione 'x' > 0 & gt_flag < 1",
  "> 0 & GT"
);
assert.equal(
  entityBoundaryHighlight,
  "Condizione &#39;x&#39; <mark>&gt; 0 &amp; gt</mark>_flag &lt; 1",
  "Highlighting across HTML special chars (> and &) must never corrupt surrounding HTML entities"
);

// Single-character case-insensitive highlight (e.g. physics/math symbols Q, q, η, &) without corrupting entities/tags
assert.equal(
  core.renderSafeMarkdownInline("Calore `Q > 0` & q_rev", "q"),
  "Calore <code><mark>Q</mark> &gt; 0</code> &amp; <mark>q</mark>_rev",
  "1-character search query must highlight case-insensitively inside text and code spans without touching entities"
);
assert.equal(
  core.renderSafeMarkdownInline("Bilancio > 0 & Q < 1", "&"),
  "Bilancio &gt; 0 <mark>&amp;</mark> Q &lt; 1",
  "Searching single-character '&' must highlight literal '&' without touching '&gt;' or '&lt;' entities"
);

// Cross-tag inline Markdown search highlighting (phrases spanning **bold**, *italic*, `code`, and ==highlight==)
const crossTagInline = core.renderSafeMarkdownInline(
  "- **Primo** *principio* e `dS >= 0`",
  "PRIMO PRINCIPIO E DS"
);
assert.equal(
  crossTagInline,
  "- <strong><mark>Primo</mark></strong><mark> </mark><em><mark>principio</mark></em><mark> e </mark><code><mark>dS</mark> &gt;= 0</code>",
  "Phrases spanning inline Markdown formatting tags must highlight across tag boundaries with strictly well-formed HTML"
);
const crossTagBlocks = core.renderSafeMarkdownBlocks(
  "- **Primo** principio della termodinamica\n- ==Secondo== principio",
  "primo principio"
);
assert.ok(
  crossTagBlocks.includes("<li><strong><mark>Primo</mark></strong><mark> principio</mark> della termodinamica</li>"),
  `Block Markdown list items must highlight phrases spanning **bold** boundaries: ${crossTagBlocks}`
);
const crossExistingMark = core.renderSafeMarkdownInline(
  "Primo ==secondo== principio",
  "primo secondo principio"
);
assert.equal(
  crossExistingMark,
  "<mark>Primo </mark><mark>secondo</mark><mark> principio</mark>",
  "Highlighting across an existing ==highlight== span must never double-nest <mark><mark>"
);

// Unicode case-folding parity between matchesCaseInsensitiveSearch and highlightEscapedHtmlText (µ <-> μ <-> Μ, σ <-> ς <-> Σ)
assert.equal(
  core.matchesCaseInsensitiveSearch("Condensatore da 10 μF e 5 ΜF", "10 µf"),
  true,
  "Micro sign µ (U+00B5, AltGr+M) must match Greek mu μ (U+03BC) case-insensitively"
);
assert.equal(
  core.renderSafeMarkdownInline("Condensatore da 10 μF", "10 µf"),
  "Condensatore da <mark>10 μF</mark>",
  "Micro sign µ query must highlight Greek mu μ text while preserving original character"
);
assert.equal(
  core.matchesCaseInsensitiveSearch("νόμος fisica", "σ"),
  true,
  "Greek sigma σ must match final sigma ς case-insensitively"
);

// Verify dedicated Light & Dark <mark> contrast tokens and non-wrapping narrow pane-header-actions in src/styles.css
const stylesCss = fs.readFileSync(path.join(repoRoot, "src", "styles.css"), "utf8");
assert.ok(
  stylesCss.includes("--mark-bg:") && stylesCss.includes("--mark-border:") && stylesCss.includes("var(--mark-bg)"),
  "src/styles.css must define dedicated --mark-bg and --mark-border contrast tokens for search highlights in Dark & Light themes"
);
assert.ok(
  /\.pane-header-actions\s*\{[^}]*flex-wrap:\s*nowrap/s.test(stylesCss),
  ".pane-header-actions must use flex-wrap: nowrap so the eyeglass button stays strictly to the left of Export at 200px min column width"
);

// Verify Tauri IPC string-rejection & auth wrong-password error normalization + EN/IT localization
assert.equal(
  core.extractErrorMessage("Incorrect password."),
  "Incorrect password.",
  "extractErrorMessage must handle raw string rejections from Tauri invoke()"
);
assert.equal(
  core.extractErrorMessage(new Error("HTTP 401")),
  "HTTP 401",
  "extractErrorMessage must handle standard Error instances"
);
assert.equal(
  core.extractErrorMessage({ detail: "Corrupted encrypted key file." }),
  "Corrupted encrypted key file.",
  "extractErrorMessage must handle structured { detail } error objects"
);
assert.equal(
  core.extractErrorMessage(undefined, "Fallback error"),
  "Fallback error",
  "extractErrorMessage must return fallback when error is empty/undefined"
);
assert.equal(
  core.extractErrorMessage(new Error("   "), "Fallback error"),
  "Fallback error",
  "extractErrorMessage must return fallback when Error.message is whitespace-only"
);
const trEn = (k) => i18n.en[k] || k;
const trIt = (k) => i18n.it[k] || k;
assert.equal(
  core.localizeAuthErrorMessage("Incorrect password.", trEn),
  i18n.en.auth_err_wrong_password,
  "Raw Tauri string 'Incorrect password.' must map to localized EN wrong-password notification"
);
assert.equal(
  core.localizeAuthErrorMessage(new Error("Incorrect password."), trIt),
  i18n.it.auth_err_wrong_password,
  "Error('Incorrect password.') must map to localized IT wrong-password notification"
);
assert.equal(
  core.localizeAuthErrorMessage("Incorrect current password.", trIt),
  i18n.it.auth_err_wrong_current_password,
  "'Incorrect current password.' must map to localized IT message"
);
assert.equal(
  core.localizeAuthErrorMessage("Corrupted encrypted key file.", trEn),
  "Corrupted encrypted key file.",
  "Other backend errors must pass through unchanged"
);
assert.equal(
  core.localizeAuthErrorMessage("", trIt),
  i18n.it.auth_err_unlock_failed,
  "Empty error must fall back to localized unlock-failed message"
);

console.log(`✓ Frontend test suite passed (${enKeys.length} EN/IT keys, ${checkedAttrs} HTML bindings, ${navPages.length} bilingual EN/IT docs pages, collapsible eyeglass case-insensitive transcript+summary search, 3-column resize/snap, integer block slider bounds, XSS, multi-line Markdown, single-block draft resolution, simplified auth/options, CC0/repo/Antigravity credits & sync verified).`);
