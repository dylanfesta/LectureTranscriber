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

// 10. Verify simplified API Key dialog structure & Options stored-key deletion controls
assert.ok(
  indexHtml.includes('<dialog id="auth-dialog" class="modal-dialog"'),
  "#auth-dialog should use compact modal-dialog width instead of modal-dialog-lg"
);
for (const requiredId of [
  "auth-inline-error",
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

console.log(`✓ Frontend test suite passed (${enKeys.length} EN/IT keys, ${checkedAttrs} HTML bindings, XSS, multi-line Markdown, single-block draft resolution, simplified auth/options & sync verified).`);
