import { app } from "/scripts/app.js";

// Matches node_id in TextEditorMinimax.define_schema() (text_editor_minimax.py)
const NODE_NAME = "TextEditorMinimax";
// v2 is the same node with a different editor (see TextEditorMinimaxV2 in
// text_editor_minimax.py): an editable <div> instead of a <textarea>, so
// "Same Line Space" can indent wrapped rows (v2 only).
const NODE_NAME_V2 = "TextEditorMinimaxV2";
const EDITOR_NODE_NAMES = new Set([NODE_NAME, NODE_NAME_V2]);
const WIDGET_NAME = "text"; // must match the INPUT_TYPES key

// How far v2 indents the wrapped rows of a long line. "ch" scales with the
// font size (1ch is about 9px at the default 15px).
const WRAP_INDENT = "1ch";

// User-level defaults shown in ComfyUI's Settings dialog under
// "Cherry Text Editor". They only seed brand-new nodes; existing nodes keep
// whatever font size / line height is saved in their node.properties.
const SETTING_FONT_SIZE = "CherryTextEditor.DefaultFontSize";
const SETTING_LINE_HEIGHT = "CherryTextEditor.DefaultLineHeight";
const SETTING_SAME_LINE_SPACE = "CherryTextEditor.DefaultSameLineSpace";
const SETTINGS_CATEGORY = "Cherry Text Editor";
const FALLBACK_FONT_SIZE = 15;
const FALLBACK_LINE_HEIGHT = 1.2;
const FALLBACK_SAME_LINE_SPACE = true;

function hslToHex(hue, sat, light) {
  const s = sat / 100;
  const l = light / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((hue % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) {
    r = c;
    g = x;
  } else if (hp < 2) {
    r = x;
    g = c;
  } else if (hp < 3) {
    g = c;
    b = x;
  } else if (hp < 4) {
    g = x;
    b = c;
  } else if (hp < 5) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  const m = l - c / 2;
  const hex = (channel) => Math.round((channel + m) * 255).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

// One dark color. Saturation runs from muted up to fully saturated, so two
// clicks of the same hue can look quite different. Lightness can go darker
// than before, and the bright end is unchanged. Yellow turns olive first as
// it gets darker, so that hue stays a little higher and a little stronger.
function randomSemiDarkHex() {
  const hue = Math.random() * 360;
  const yellow = Math.exp(-((hue - 55) ** 2) / (2 * 18 ** 2));
  const sat = Math.min(100, 38 + yellow * 14 + Math.random() * 62);
  const light = (16 + yellow * 8 + Math.random() * 25) * 0.9;
  return hslToHex(hue, sat, light);
}

// Header (`color`) and body (`bgcolor`) are separate rolls, so they can be
// different hues.
function randomSemiDarkNodeColors() {
  return {
    color: randomSemiDarkHex(),
    bgcolor: randomSemiDarkHex(),
  };
}

// Keys a text field owns. ComfyUI treats <textarea>, <input>, and
// contentEditable === "true" as text fields, but not "plaintext-only"
// (v2's editor), so these have to be claimed here.
const TEXT_FIELD_KEYS = new Set([
  "a", "c", "v", "x", "z", "y",
  "backspace", "delete", "home", "end",
  "arrowleft", "arrowright", "arrowup", "arrowdown",
]);

function isTextFieldKey(e) {
  const ctrl = e.ctrlKey || e.metaKey;
  return (!ctrl && !e.altKey) || (ctrl && !e.altKey && TEXT_FIELD_KEYS.has(e.key.toLowerCase()));
}

function isEditorHistoryKey(e) {
  if (e.altKey || e.isComposing) return false;
  if (!(e.ctrlKey || e.metaKey)) return false;
  const key = e.key.toLowerCase();
  return key === "z" || key === "y";
}

// Per-editor undo/redo. The window listener below owns the key, because it
// stopImmediatePropagation()s before the div's own keydown can see it.
const v2History = new WeakMap();
const HISTORY_NAV_KEYS = new Set([
  "arrowleft", "arrowright", "arrowup", "arrowdown", "home", "end",
]);

// ComfyUI's ChangeTracker treats Ctrl+Z in a focused <textarea> as text
// undo, but v2 is a contenteditable div, so the same key reloads the whole
// workflow and the editor is rebuilt a moment later. Skip that reload
// while this editor is focused; the div has its own undo stack.
function patchChangeTrackerUndo() {
  const CT = window.comfyAPI?.changeTracker?.ChangeTracker;
  if (!CT?.prototype?.undoRedo || CT._temUndoPatched) return;
  const orig = CT.prototype.undoRedo;
  CT.prototype.undoRedo = function (event) {
    const target = event?.target;
    const active = document.activeElement;
    const inV2 =
      (target instanceof Element && !!target.closest(".tem-v2 .tem-input")) ||
      (active instanceof Element && !!active.closest(".tem-v2 .tem-input"));
    if (inV2 && event && (event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = String(event.key || "").toLowerCase();
      if (key === "z" || key === "y") return false;
    }
    return orig.apply(this, arguments);
  };
  CT._temUndoPatched = true;
}
patchChangeTrackerUndo();

// Registered at import, before other extensions attach their setup()
// listeners. Canvas arrow-key panning listens on window during capture,
// ignores <textarea>/<input> only, and preventDefault()s arrow keys.
// That runs before a listener on the div can stopPropagation, so the
// caret never moves. Stopping here — without preventDefault on arrow
// keys — leaves the browser's own caret movement and keeps the pan off
// the editor. Ctrl+Z / Ctrl+Y are preventDefault'd so the browser can't
// restore one <div> per line (that layout doesn't match the highlight,
// so the text jumps and the caret is dropped). Alt combinations are
// left alone so canvas shortcuts still work.
window.addEventListener("keydown", (e) => {
  const target = e.target;
  if (!(target instanceof Element)) return;
  const input = target.closest(".tem-v2 .tem-input");
  if (!input || !isTextFieldKey(e)) return;
  patchChangeTrackerUndo();
  const history = v2History.get(input);
  if (history && isEditorHistoryKey(e)) {
    e.preventDefault();
    history.onKey(e);
  } else if (history && HISTORY_NAV_KEYS.has(e.key.toLowerCase())) {
    history.breakGroup();
  }
  e.stopImmediatePropagation();
}, true);

function readSetting(id) {
  try {
    return app.extensionManager?.setting?.get?.(id) ?? app.ui?.settings?.getSettingValue?.(id);
  } catch {
    return undefined;
  }
}

function getBooleanSetting(id, fallback) {
  const value = readSetting(id);
  return typeof value === "boolean" ? value : fallback;
}

function getSetting(id, fallback) {
  const num = Number(readSetting(id));
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function escapeHtml(str) {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Classic "copy" glyph: a front rectangle over an offset back rectangle.
const COPY_ICON_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;

const DEFAULT_FONT_FAMILY ='"SF Mono", "Fira Code", Menlo, Consolas, monospace';

// Common code-editor-friendly fonts likely already installed on the user's
// system. value === "" is the built-in default stack above.
const BUILTIN_CODE_FONTS = [
  { label: "Default", value: "" },
  { label: "Consolas", value: `Consolas, ${DEFAULT_FONT_FAMILY}` },
  { label: "Cascadia Code", value: `"Cascadia Code", ${DEFAULT_FONT_FAMILY}` },
  { label: "JetBrains Mono", value: `"JetBrains Mono", ${DEFAULT_FONT_FAMILY}` },
  { label: "Courier New", value: `"Courier New", ${DEFAULT_FONT_FAMILY}` },
];

// CSS generic family keywords. Unlike named fonts (which differ wildly
// between Windows and Linux, with no overlap), these always resolve to
// *some* installed font on any OS/browser, so they're a safe way to offer
// non-monospace styles (serif, cursive, etc.) without guessing.
const GENERIC_FONT_FAMILIES = [
  { label: "Serif", value: "serif" },
  { label: "Sans-serif", value: "sans-serif" },
  { label: "Cursive", value: "cursive" },
  { label: "Fantasy", value: "fantasy" },
  { label: "System UI", value: "system-ui" },
];

const BUILTIN_FONT_GROUPS = [
  { label: "Code fonts", fonts: BUILTIN_CODE_FONTS },
  { label: "Generic families", fonts: GENERIC_FONT_FAMILIES },
];

// Pulls the first family=... param out of a Google Fonts css2 stylesheet URL
// (e.g. "https://fonts.googleapis.com/css2?family=Doppio+One&display=swap")
// and decodes it into the plain family name Google would use in font-family.
// Returns null if the URL isn't a recognizable Google Fonts link.
function parseGoogleFontUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!/(^|\.)fonts\.googleapis\.com$/i.test(parsed.hostname)) return null;

  const family = parsed.searchParams.get("family");
  if (!family) return null;

  // Strip any weight/style spec after ':' (e.g. "Doppio+One:ital,wght@0,400")
  // and turn URL "+"/"%20" encoding of spaces into real spaces.
  const name = family.split(":")[0].replace(/\+/g, " ").trim();
  return name || null;
}

const COMMENT_LINE_RE = /^\s*#.*$/;

// Drops comment lines from the text sent downstream (execute()), while the
// textarea itself keeps them so the user can still see/edit them.
function stripComments(text) {
  return text
    .split("\n")
    .filter((line) => !COMMENT_LINE_RE.test(line))
    .join("\n");
}

// A shot marker: "[", the word "shot" (any case), one space, a single word,
// letter, or number, then "]" — e.g. [Shot 1], [shot 10], [SHOT n], [Shot high].
const SHOT_MARKER_RE = /\[shot [\p{L}\p{N}]+\]/giu;

// The detailed_description section: from that keyword up to whichever of
// overall_soundscape / non_diegetic_music comes next, or the end of the text
// if neither does.
const SHOT_SECTION_RE = /\bdetailed_description\b[\s\S]*?(?=\b(?:overall_soundscape|non_diegetic_music)\b|$)/gi;
const DETAILED_DESCRIPTION_RE = /\bdetailed_description\b/i;

// "Auto increment shots": rewrites shot markers in the text sent downstream
// (execute()), top to bottom, as [Shot 1], [Shot 2], ... and leaves all
// other text untouched. If the text has a detailed_description section, only
// markers inside it are renumbered; if not (e.g. a bare shot list), every
// marker is. Like stripComments(), the textarea itself is never changed. Run
// after stripComments() so commented-out shots aren't counted.
function renumberShots(text) {
  const renumber = (section) => {
    let shot = 0;
    return section.replace(SHOT_MARKER_RE, () => `[Shot ${++shot}]`);
  };
  if (!DETAILED_DESCRIPTION_RE.test(text)) return renumber(text);
  return text.replace(SHOT_SECTION_RE, renumber);
}

function highlightLine(line) {
  // Comment lines: only when the (unescaped) line starts with optional
  // whitespace then '#'. Checked against the raw line so mid-line '#'
  // (e.g. "1girl with a # on her thigh") never qualifies.
  const commentMatch = line.match(/^(\s*)(#.*)$/);
  if (commentMatch) {
    const [, leading, comment] = commentMatch;
    return `${escapeHtml(leading)}<span class="tem-comment">${escapeHtml(comment)}</span>`;
  }

  let escaped = escapeHtml(line);

  // Highlight text actually wrapped in "quotes" first, using the real
  // quote characters from the source (never invent quotes that aren't
  // in the underlying text, or the highlight layer desyncs from the
  // textarea and selection/copy will drop characters the user can see).
  escaped = escaped.replace(/"([^"]*)"/g, '<span class="tem-quote">"$1"</span>');

  escaped = escaped.replace(/\[([^\]]+)\]/g, '<span class="tem-keyword">[$1]</span>');
  escaped = escaped.replace(/\[[^\]]*\]|\b(camera|shot|off-screen voiceover)\b/gi, (m, word) =>
    word ? `<span class="tem-camera">${word}</span>` : m
  );

  // Now the rest, which are safe because [] and ** etc. won't collide with quotes
  escaped = escaped.replace(/&lt;d&gt;(.*?)&lt;\/d&gt;/g, '<span class="tem-tag">&lt;d&gt;$1&lt;/d&gt;</span>');
  escaped = escaped.replace(/\*\*(.*?)\*\*/g, '<span class="tem-bold">**$1**</span>');
  escaped = escaped.replace(/\b(\d+:\d+\.\d+|\d+:\d+|\d+\.\d+)\b/g, '<span class="tem-time">$1</span>');
  escaped = escaped.replace(/\b(subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music|diegetic_music|integrated_multimodal_description)\b/gi, '<span class="tem-field">$1</span>');
  escaped = escaped.replace(/\b(fully_preserved|partially_preserved|attribute_transfer|weak_reference|fully_copy|partially_copy|reference(?= -))\b/gi, '<span class="tem-quote">$1</span>');
  escaped = escaped.replace(/&lt;((?:subject|picture|video|audio|cutoff|scenetrans)\s*\d+)&gt;/gi, '<span class="tem-ref">&lt;$1&gt;</span>');
  escaped = escaped.replace(/\(s\d+(?:\s*,\s*s\d+)*\)/gi, '<span class="tem-subj">$&</span>');

  return escaped;
}

// Injected once; scoped with tem- prefixed classes so it won't collide with
// ComfyUI's own styles.
function injectStyles() {
  if (document.getElementById("text-editor-minimax-style")) return;
  const style = document.createElement("style");
  style.id = "text-editor-minimax-style";
  style.textContent = `
    .tem-wrap {
      display: flex;
      flex-direction: column;
      width: 100%;
      max-width: 100%;
      min-width: 0;
      height: 100%;
      background: #1e1e1e;
      border: 1px solid #333;
      border-radius: 6px;
      overflow: hidden;
      font-family: var(--tem-font-family, "SF Mono", "Fira Code", Menlo, Consolas, monospace);
    }
    .tem-toolbar {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 6px;
      padding: 4px 6px;
      background: #2d2d2d;
      border-bottom: 1px solid #333;
      flex: 0 0 auto;
    }
    .tem-toolbar button {
      background: #3a3a3a;
      color: #d4d4d4;
      border: 1px solid #333;
      border-radius: 4px;
      padding: 2px 8px;
      font-size: 11px;
      font-family: inherit;
      cursor: pointer;
    }
    .tem-toolbar button.active {
      background: #0e639c;
      border-color: #0e639c;
    }
    .tem-copy-btn, .tem-settings-btn {
      padding: 2px 6px;
      font-size: 13px;
      line-height: 1.3;
    }
    .tem-copy-btn svg {
      display: block;
    }
    .tem-color-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 2px 6px;
    }
    .tem-color-swatch {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      background: conic-gradient(#a33b2b, #a37b14, #2f7a45, #2a6499, #6d3a8c, #a33b2b);
      box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.28);
    }
    .tem-color-swatch.picked {
      background: var(--tem-swatch, #3a3a3a);
    }
    .tem-settings-wrap {
      position: relative;
    }
    .tem-settings-popup {
      display: none;
      position: absolute;
      top: calc(100% + 4px);
      right: 0;
      z-index: 10;
      min-width: 260px;
      background: #2d2d2d;
      border: 1px solid #444;
      border-radius: 6px;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
      padding: 8px;
      font-size: 12px;
      color: #d4d4d4;
    }
    .tem-settings-popup.open {
      display: block;
    }
    .tem-settings-popup h4 {
      margin: 0 0 6px;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #9d9d9d;
      font-weight: 600;
    }
    .tem-settings-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .tem-settings-label {
      color: #d4d4d4;
      font-size: 11px;
    }
    .tem-settings-control {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .tem-settings-check {
      display: flex;
      align-items: center;
      gap: 6px;
      color: #d4d4d4;
      font-size: 11px;
      cursor: pointer;
      user-select: none;
    }
    .tem-settings-check input {
      margin: 0;
      cursor: pointer;
    }
    .tem-settings-control button {
      background: #3a3a3a;
      color: #d4d4d4;
      border: 1px solid #333;
      border-radius: 4px;
      padding: 1px 6px;
      font-size: 11px;
      font-family: inherit;
      cursor: pointer;
    }
    .tem-lineheight-label {
      color: #9d9d9d;
      font-size: 11px;
      min-width: 24px;
      text-align: right;
      user-select: none;
    }
    .tem-settings-popup select,
    .tem-settings-popup input[type="text"] {
      background: #1e1e1e;
      color: #d4d4d4;
      border: 1px solid #444;
      border-radius: 4px;
      padding: 3px 5px;
      font-size: 11px;
      font-family: inherit;
      width: 100%;
      box-sizing: border-box;
    }
    .tem-settings-divider {
      height: 1px;
      background: #444;
      margin: 8px 0;
      border: none;
    }
    .tem-font-status {
      color: #7a7a7a;
      font-size: 10px;
      min-height: 12px;
    }
    .tem-font-status.error {
      color: #e06c75;
    }
    .tem-google-fonts-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .tem-google-font-row {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .tem-google-font-row input[type="text"] {
      flex: 1 1 auto;
      min-width: 0;
    }
    .tem-google-font-row button {
      flex: 0 0 auto;
      background: #3a3a3a;
      color: #d4d4d4;
      border: 1px solid #333;
      border-radius: 4px;
      padding: 1px 6px;
      font-size: 11px;
      font-family: inherit;
      cursor: pointer;
    }
    .tem-google-font-add {
      align-self: flex-start;
      background: #3a3a3a;
      color: #d4d4d4;
      border: 1px solid #333;
      border-radius: 4px;
      padding: 1px 8px;
      font-size: 11px;
      font-family: inherit;
      cursor: pointer;
    }
    .tem-font-group {
      display: flex;
      align-items: center;
      gap: 2px;
    }
    .tem-font-group button {
      padding: 2px 7px;
      line-height: 1;
    }
    .tem-font-size-label {
      color: #9d9d9d;
      font-size: 11px;
      min-width: 26px;
      text-align: center;
      user-select: none;
    }
    .tem-editor {
      position: relative;
      display: flex;
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
    }
    .tem-wrap {
      --tem-font-size: 15px;
      --tem-line-height: 1.2;
    }
    .tem-body {
      position: relative;
      flex: 1 1 auto;
      display: flex;
      align-items: stretch;
      min-width: 0;
      overflow: auto;
    }
    .tem-gutter {
      flex: 0 0 auto;
      position: sticky;
      left: 0;
      z-index: 1;
      padding: 6px 8px 6px 0;
      text-align: right;
      color: #6e7681;
      background: #252526;
      border-right: 1px solid #333;
      user-select: none;
      font-size: var(--tem-font-size);
      line-height: var(--tem-line-height);
    }
    .tem-gutter div { white-space: pre; }
    .tem-text {
      position: relative;
      flex: 1 1 auto;
      min-width: 0;
    }
    .tem-highlight, .tem-input {
      margin: 0;
      padding: 6px 8px;
      font-size: var(--tem-font-size);
      line-height: var(--tem-line-height);
      font-family: inherit;
      min-height: 100%;
      width: max-content;
      min-width: 100%;
      box-sizing: border-box;
    }
    .tem-highlight { color: #d4d4d4; pointer-events: none; }
    .tem-highlight > div { white-space: inherit; }
    /* v2 "Same Line Space": indents every row of a line except its first.
       "each-line" restarts that at every real newline, and the same rule is
       applied to both layers, so the editable div (one block with "\\n"s)
       and the highlight layer (one <div> per line) wrap identically and the
       caret stays on the text. A textarea ignores "each-line", which is why
       v1 can't do this. */
    .tem-wrap.tem-v2.tem-same-line-space .tem-body.wrap .tem-highlight,
    .tem-wrap.tem-v2.tem-same-line-space .tem-body.wrap .tem-input {
      text-indent: var(--tem-wrap-indent, ${WRAP_INDENT}) each-line hanging;
    }
    .tem-wrap.tem-v2 .tem-input {
      user-select: text;
      -webkit-user-select: text;
      /* Glyphs stay invisible so the highlight underneath shows through.
         -webkit-text-fill-color is what Chrome actually paints; spellcheck
         otherwise draws the editing layer in the default text color on undo. */
      -webkit-text-fill-color: transparent;
    }
    .tem-wrap.tem-v2 .tem-input::spelling-error,
    .tem-wrap.tem-v2 .tem-input::grammar-error {
      color: transparent;
      -webkit-text-fill-color: transparent;
    }
    .tem-wrap.tem-v2 .tem-input::spelling-error {
      text-decoration-color: #fc6a6a;
    }
    .tem-wrap.tem-v2 .tem-input::grammar-error {
      text-decoration-color: #6adb6a;
    }
    .tem-input {
      position: absolute;
      top: 0; left: 0;
      min-height: 100%;
      background: transparent;
      color: transparent;
      caret-color: #eb00ff;
      border: none;
      outline: none;
      resize: none;
      overflow: hidden;
    }
    .tem-body.wrap .tem-highlight, .tem-body.wrap .tem-input {
      white-space: pre-wrap;
      word-break: break-word;
      width: 100%;
    }
    .tem-body.nowrap .tem-highlight, .tem-body.nowrap .tem-input {
      white-space: pre;
    }
    /* Color only: no font-weight/font-style here. The textarea above renders
       everything at normal weight, so bold/italic glyphs (wider in many
       fonts) would push the highlight layer out of sync with the caret. */
    .tem-keyword { color: #ec6091; }
    .tem-tag     { color: #4fc1ff; }
    .tem-bold    { color: #6bcf6b; }
    .tem-time    { color: #d19a66; }
    .tem-field   { color: #c586c0; }
    .tem-ref     { color: #4ec9b0; }
    .tem-subj    { color: #e5c07b; }
    .tem-quote   { color: #98c379; }
    .tem-camera  { color: #56b6c2; }
    .tem-comment { color: #6a9955; }
  `;
  document.head.appendChild(style);
}

// Injects (or reuses) a <link rel="stylesheet"> for a Google Fonts URL.
// Tags are cached by href on document.head so switching between a few fonts
// during a session doesn't pile up duplicate <link> elements.
function ensureGoogleFontLink(url) {
  const existing = document.head.querySelector(`link[data-tem-font-url="${CSS.escape(url)}"]`);
  if (existing) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url;
  link.dataset.temFontUrl = url;
  document.head.appendChild(link);
}

function buildEditorElement(
  initialValue,
  onChange,
  initialFontSize,
  onFontSizeChange,
  initialLineHeight,
  onLineHeightChange,
  initialFontFamily,
  initialGoogleFonts,
  onFontFamilyChange,
  onGoogleFontsChange,
  initialAutoIncrementShots,
  onAutoIncrementShotsChange,
  initialSameLineSpace,
  onSameLineSpaceChange,
  initialNodeBg,
  onNodeColor,
  variant = "v1"
) {
  injectStyles();

  const isV2 = variant === "v2";
  // "Same Line Space" (indenting wrapped rows) is v2 only: v1's textarea
  // can't indent them without the caret drifting off the text.
  const sameLineSpaceMarkup = isV2
    ? `<label class="tem-settings-check" title="Indents the wrapped part of long lines (word wrap only), so it's easy to see where a line carries on">
              <input class="tem-samelinespace-toggle" type="checkbox" />
              Same Line Space
            </label>`
    : "";
  // v1 types into a textarea; v2 into a plain-text editable div, which
  // (unlike a textarea) can indent wrapped rows per line. Both sit invisibly
  // over the highlight layer and are only there for the caret/selection.
  const inputMarkup = isV2
    ? `<div class="tem-input" contenteditable="plaintext-only" spellcheck="true" role="textbox" aria-multiline="true"></div>`
    : `<textarea class="tem-input" spellcheck="true"></textarea>`;

  const root = document.createElement("div");
  root.className = isV2 ? "tem-wrap tem-v2" : "tem-wrap";
  root.innerHTML = `
    <div class="tem-toolbar">
      <div class="tem-font-group">
        <button class="tem-font-minus" type="button" title="Decrease font size">A-</button>
        <span class="tem-font-size-label">15px</span>
        <button class="tem-font-plus" type="button" title="Increase font size">A+</button>
      </div>
      <button class="tem-wrap-btn active" type="button">Wrap: On</button>
      <button class="tem-copy-btn" type="button" title="Copy text">${COPY_ICON_SVG}</button>
      <button class="tem-color-btn" type="button" title="Random dark color for this node"><span class="tem-color-swatch"></span></button>
      <div class="tem-settings-wrap">
        <button class="tem-settings-btn" type="button" title="Advanced settings">⚙️</button>
        <div class="tem-settings-popup">
          <h4>Advanced Settings</h4>
          <div class="tem-settings-row">
            <label class="tem-settings-check" title="In the output, renumbers [Shot 1], [shot n], [Shot high], ... as [Shot 1], [Shot 2], [Shot 3], ... between detailed_description and overall_soundscape / non_diegetic_music (or everywhere, if there's no detailed_description)">
              <input class="tem-autoshots-toggle" type="checkbox" />
              Auto increment shots
            </label>
            ${sameLineSpaceMarkup}
          </div>
          <hr class="tem-settings-divider" />
          <div class="tem-settings-row">
            <span class="tem-settings-label">Line height</span>
            <div class="tem-settings-control">
              <button class="tem-lineheight-minus" type="button" title="Decrease line height">-</button>
              <span class="tem-lineheight-label">1.2</span>
              <button class="tem-lineheight-plus" type="button" title="Increase line height">+</button>
            </div>
          </div>
          <hr class="tem-settings-divider" />
          <div class="tem-settings-row">
            <span class="tem-settings-label">Font family</span>
            <select class="tem-font-select"></select>
          </div>
          <div class="tem-settings-row">
            <span class="tem-settings-label">(not working atm, comfyui CSP) Google Fonts URLs</span>
            <div class="tem-google-fonts-list"></div>
            <button class="tem-google-font-add" type="button" title="Add another Google Font">+ Add font</button>
          </div>
        </div>
      </div>
    </div>
    <div class="tem-editor">
      <div class="tem-body wrap">
        <div class="tem-gutter"></div>
        <div class="tem-text">
          <div class="tem-highlight"></div>
          ${inputMarkup}
        </div>
      </div>
    </div>
  `;

  const gutter = root.querySelector(".tem-gutter");
  const highlight = root.querySelector(".tem-highlight");
  const input = root.querySelector(".tem-input");
  const body = root.querySelector(".tem-body");
  const wrapBtn = root.querySelector(".tem-wrap-btn");
  const copyBtn = root.querySelector(".tem-copy-btn");
  const colorBtn = root.querySelector(".tem-color-btn");
  const colorSwatch = root.querySelector(".tem-color-swatch");
  const settingsBtn = root.querySelector(".tem-settings-btn");
  const settingsPopup = root.querySelector(".tem-settings-popup");
  const fontMinusBtn = root.querySelector(".tem-font-minus");
  const fontPlusBtn = root.querySelector(".tem-font-plus");
  const fontSizeLabel = root.querySelector(".tem-font-size-label");
  const lineHeightMinusBtn = root.querySelector(".tem-lineheight-minus");
  const lineHeightPlusBtn = root.querySelector(".tem-lineheight-plus");
  const lineHeightLabel = root.querySelector(".tem-lineheight-label");
  const fontSelect = root.querySelector(".tem-font-select");
  const googleFontsList = root.querySelector(".tem-google-fonts-list");
  const googleFontAddBtn = root.querySelector(".tem-google-font-add");
  const autoShotsToggle = root.querySelector(".tem-autoshots-toggle");
  const sameLineSpaceToggle = root.querySelector(".tem-samelinespace-toggle"); // v2 only

  let wrapEnabled = true;
  let sameLineSpace = !!initialSameLineSpace;
  // On unless explicitly turned off, so nodes saved before this setting
  // existed get it too.
  let autoIncrementShots = initialAutoIncrementShots !== false;
  const FONT_MIN = 4;
  const FONT_MAX = 500;
  let fontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, initialFontSize || 15));
  const LINE_HEIGHT_MIN = 1;
  const LINE_HEIGHT_MAX = 3;
  const LINE_HEIGHT_STEP = 0.1;
  let lineHeightMultiplier = Math.min(
    LINE_HEIGHT_MAX,
    Math.max(LINE_HEIGHT_MIN, initialLineHeight || 1.2)
  );
  // Google Font <option> values are namespaced "google:<name>" so they
  // can't collide with a built-in's plain CSS value and are self-describing.
  const GOOGLE_OPTION_PREFIX = "google:";
  const googleFontFamilyValue = (name) => `"${name}", ${DEFAULT_FONT_FAMILY}`;
  let fontFamily = initialFontFamily || "";
  // Each entry: { url, name }. name is the parsed Google font-family name,
  // kept alongside the url so re-injecting the <link> on reload never needs
  // to re-parse it.
  let googleFonts = Array.isArray(initialGoogleFonts) ? initialGoogleFonts.slice() : [];

  // Text accessors, so nothing else needs to know which input v1/v2 uses.
  //
  // v2's editable div: Chrome stores newlines as "\n" text and sometimes
  // <br>, and whenever the text ends in a newline it adds one extra trailing
  // "\n" or <br> as a placeholder, so the empty last line has somewhere to
  // put the caret. So reading drops exactly one trailing newline, and
  // writing adds the placeholder back when the text ends with "\n".
  // Undo may also restore one <div> per line; those count as line breaks.
  // Inline nodes (spellcheck wrappers) do not.
  const BLOCK_TAGS = new Set(["DIV", "P", "LI", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6"]);

  function collectEditableText(root, stop) {
    let text = "";
    let hit = false;
    const visit = (node) => {
      if (hit) return;
      if (node.nodeType === Node.TEXT_NODE) {
        if (stop && node === stop.container) {
          text += node.data.slice(0, stop.offset);
          hit = true;
          return;
        }
        text += node.data;
        return;
      }
      if (node.nodeName === "BR") {
        text += "\n";
        if (stop && node === stop.container) hit = true;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const block = BLOCK_TAGS.has(node.nodeName);
      if (stop && node === stop.container) {
        const kids = node.childNodes;
        for (let i = 0; i < stop.offset && i < kids.length; i++) visit(kids[i]);
        hit = true;
        return;
      }
      if (!block) {
        node.childNodes.forEach(visit);
        return;
      }
      if (stop && node.contains(stop.container)) {
        node.childNodes.forEach(visit);
        return;
      }
      const before = text.length;
      node.childNodes.forEach(visit);
      if (hit) return;
      const inner = text.slice(before);
      const placeholderBr = inner === "\n" && node.childNodes.length === 1 && node.firstChild?.nodeName === "BR";
      if (!placeholderBr && !text.endsWith("\n")) text += "\n";
    };
    if (stop && root === stop.container) {
      const kids = root.childNodes;
      for (let i = 0; i < stop.offset && i < kids.length; i++) visit(kids[i]);
    } else {
      root.childNodes.forEach(visit);
    }
    return text;
  }

  function readDivText() {
    const text = collectEditableText(input, null);
    return text.endsWith("\n") ? text.slice(0, -1) : text;
  }
  function writeDivText(text) {
    input.textContent = text.endsWith("\n") ? `${text}\n` : text;
  }

  function editableDomHasBlocks() {
    const stack = [...input.childNodes];
    while (stack.length) {
      const node = stack.pop();
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (BLOCK_TAGS.has(node.nodeName)) return true;
      stack.push(...node.childNodes);
    }
    return false;
  }

  // Undo can leave one block per line. That wraps differently from the
  // highlight (one text node, "\\n"s), so the lines jump. Flatten before
  // painting. contentEditable is off during the write so this is not a new
  // undo step. Inline spellcheck markup is left alone.
  function flattenEditableDom() {
    if (!isV2 || !editableDomHasBlocks()) return;
    const sel = window.getSelection();
    let caret = null;
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (input.contains(range.startContainer) || range.startContainer === input) {
        const logicalLength = readDivText().length;
        const clamp = (container, offset) =>
          Math.max(0, Math.min(logicalLength, collectEditableText(input, { container, offset }).length));
        caret = {
          start: clamp(range.startContainer, range.startOffset),
          end: clamp(range.endContainer, range.endOffset),
        };
      }
    }
    const text = readDivText();
    const mode = input.getAttribute("contenteditable") || "plaintext-only";
    const wasFocused = document.activeElement === input;
    input.contentEditable = "false";
    writeDivText(text);
    input.setAttribute("contenteditable", mode);
    if (wasFocused) input.focus({ preventScroll: true });
    if (!caret) return;
    const node = input.firstChild;
    const range = document.createRange();
    if (!node || node.nodeType !== Node.TEXT_NODE) {
      range.setStart(input, 0);
      range.collapse(true);
    } else {
      const max = node.data.length;
      range.setStart(node, Math.min(Math.min(caret.start, caret.end), max));
      range.setEnd(node, Math.min(Math.max(caret.start, caret.end), max));
    }
    const next = window.getSelection();
    next.removeAllRanges();
    next.addRange(range);
  }
  const getText = isV2 ? readDivText : () => input.value;
  const setText = isV2 ? writeDivText : (text) => (input.value = text);

  if (isV2 && input.contentEditable !== "plaintext-only") {
    // Very old browsers ignore "plaintext-only"; fall back to a rich-text
    // editable div. Paste is forced to plain text below either way.
    console.warn("[text_editor_minimax] contenteditable=plaintext-only unsupported; v2 editor using contenteditable=true");
    input.contentEditable = "true";
  }

  setText(initialValue || "");

  for (const group of BUILTIN_FONT_GROUPS) {
    const optgroup = document.createElement("optgroup");
    optgroup.label = group.label;
    for (const font of group.fonts) {
      const option = document.createElement("option");
      option.value = font.value;
      option.textContent = font.label;
      optgroup.appendChild(option);
    }
    fontSelect.appendChild(optgroup);
  }

  const googleOptgroup = document.createElement("optgroup");
  googleOptgroup.label = "Google Fonts";
  fontSelect.appendChild(googleOptgroup);

  // Rebuilds the "Google Fonts" <optgroup> options from the googleFonts
  // array. Called whenever a row is added, edited, or removed.
  function renderGoogleFontOptions() {
    googleOptgroup.innerHTML = "";
    for (const font of googleFonts) {
      const option = document.createElement("option");
      option.value = GOOGLE_OPTION_PREFIX + font.name;
      option.textContent = font.name;
      googleOptgroup.appendChild(option);
    }
    googleOptgroup.hidden = googleFonts.length === 0;
  }
  renderGoogleFontOptions();

  // Re-inject each saved font's <link> (lost on page refresh) without
  // re-parsing — the name was already resolved and persisted previously.
  for (const font of googleFonts) ensureGoogleFontLink(font.url);

  // If the persisted fontFamily matches one of the saved Google fonts,
  // select that option; otherwise treat it as a built-in value (falls back
  // to "Default" automatically if it matches nothing, e.g. after a removal).
  const activeGoogleFont = googleFonts.find((f) => googleFontFamilyValue(f.name) === fontFamily);
  fontSelect.value = activeGoogleFont ? GOOGLE_OPTION_PREFIX + activeGoogleFont.name : fontFamily;

  // One row per saved font, plus a trailing empty row to type a new one into.
  for (const font of googleFonts) createGoogleFontRow(font);
  addGoogleFontRow();

  // Renders one wrapper <div> per source line in the highlight layer so each
  // line's actual rendered height (after real word-wrapping) can be measured
  // from the DOM, instead of estimating wrapped-row counts from char widths.
  function renderHighlight() {
    const lines = getText().split("\n");
    highlight.innerHTML = lines
      .map((line) => `<div>${highlightLine(line) || "&nbsp;"}</div>`)
      .join("");
  }

  function updateGutter() {
    const lineEls = highlight.children;
    // One visual row's height, from the CSS values rather than measuring line
    // 1 (which is wrong whenever line 1 itself wraps). offsetHeight is in
    // layout px, unaffected by the canvas zoom transform, so it matches.
    const singleLineHeight = fontSize * lineHeightMultiplier;
    const rows = [];
    for (let i = 0; i < lineEls.length; i++) {
      rows.push(String(i + 1));
      if (wrapEnabled && singleLineHeight > 0) {
        const visualRows = Math.max(1, Math.round(lineEls[i].offsetHeight / singleLineHeight));
        for (let r = 1; r < visualRows; r++) rows.push("");
      }
    }
    gutter.innerHTML = rows.map((r) => `<div>${r || "&nbsp;"}</div>`).join("");
  }

  // Grows the textarea to its full content height so `.tem-body` is the only
  // scroll container; gutter and text then scroll together natively instead
  // of relying on mirrored scrollTop, which drifted once scrollbars appeared.
  function syncInputHeight() {
    input.style.height = "0px";
    input.style.height = `${Math.max(input.scrollHeight, highlight.offsetHeight)}px`;
  }

  // Flattening writes the div, which can fire "input" and re-enter update.
  let updating = false;
  // Replaced for v2. External setValue (workflow restore) drops the stack
  // so Ctrl+Z can't bring back text from before the restore.
  let resetEditorHistory = () => {};
  function update() {
    if (updating) return;
    updating = true;
    try {
      flattenEditableDom();
      renderHighlight();
      syncInputHeight();
      updateGutter();
      onChange?.(getText());
    } finally {
      updating = false;
    }
  }

  function applyFontSize() {
    root.style.setProperty("--tem-font-size", `${fontSize}px`);
    fontSizeLabel.textContent = `${fontSize}px`;
    fontMinusBtn.disabled = fontSize <= FONT_MIN;
    fontPlusBtn.disabled = fontSize >= FONT_MAX;
    onFontSizeChange?.(fontSize);
    update(); // line heights depend on font size
  }

  function applyLineHeight() {
    // Rounds off floating point drift from repeated +/- 0.1 steps (e.g. 1.7999999999999998).
    lineHeightMultiplier = Math.round(lineHeightMultiplier * 10) / 10;
    root.style.setProperty("--tem-line-height", `${lineHeightMultiplier}`);
    lineHeightLabel.textContent = lineHeightMultiplier.toFixed(1);
    lineHeightMinusBtn.disabled = lineHeightMultiplier <= LINE_HEIGHT_MIN;
    lineHeightPlusBtn.disabled = lineHeightMultiplier >= LINE_HEIGHT_MAX;
    onLineHeightChange?.(lineHeightMultiplier);
    update(); // line heights depend on line-height
  }

  function applyFontFamily() {
    if (fontFamily) {
      root.style.setProperty("--tem-font-family", fontFamily);
    } else {
      root.style.removeProperty("--tem-font-family");
    }
    onFontFamilyChange?.(fontFamily);
    update(); // line/char widths depend on font family
  }

  function applyAutoIncrementShots() {
    autoShotsToggle.checked = autoIncrementShots;
    onAutoIncrementShotsChange?.(autoIncrementShots);
  }

  function applySameLineSpace() {
    if (!isV2) return;
    sameLineSpaceToggle.checked = sameLineSpace;
    root.classList.toggle("tem-same-line-space", sameLineSpace);
    onSameLineSpaceChange?.(sameLineSpace);
  }

  function persistGoogleFonts() {
    onGoogleFontsChange?.(googleFonts.slice());
  }

  // Applies a built-in or previously-added Google font selection based on
  // the <select>'s current value.
  function applySelectedFont() {
    const value = fontSelect.value;
    if (value.startsWith(GOOGLE_OPTION_PREFIX)) {
      const name = value.slice(GOOGLE_OPTION_PREFIX.length);
      fontFamily = googleFontFamilyValue(name);
    } else {
      fontFamily = value;
    }
    applyFontFamily();
  }

  // Parses+applies one row's pasted Google Fonts URL, adding/updating its
  // entry in googleFonts and the dropdown. Leaves prior state (including
  // that row's own status) untouched if the URL isn't a recognizable
  // Google Fonts link, other than reporting the error in that row.
  function applyGoogleFontRow(row) {
    const trimmed = row.input.value.trim();
    const previousName = row.entry?.name;
    if (!trimmed) {
      row.setStatus("");
      return;
    }
    const name = parseGoogleFontUrl(trimmed);
    if (!name) {
      row.setStatus("Not a recognizable Google Fonts URL.", true);
      return;
    }
    ensureGoogleFontLink(trimmed);

    // Renaming an already-added row (URL edited to a different family)
    // replaces its old entry instead of appending a duplicate.
    if (previousName && previousName !== name) {
      googleFonts = googleFonts.filter((f) => f.name !== previousName);
    }
    const existingIndex = googleFonts.findIndex((f) => f.name === name);
    const entry = { url: trimmed, name };
    if (existingIndex >= 0) {
      googleFonts[existingIndex] = entry;
    } else {
      googleFonts.push(entry);
    }
    row.entry = entry;
    row.setStatus("");
    renderGoogleFontOptions();
    persistGoogleFonts();

    // Adding/confirming a font immediately makes it the active one, same
    // as picking it from the dropdown would.
    fontSelect.value = GOOGLE_OPTION_PREFIX + name;
    applySelectedFont();
  }

  // Creates one URL-input row in the popup for a (possibly empty, possibly
  // already-applied) Google Font entry.
  function createGoogleFontRow(entry) {
    const rowEl = document.createElement("div");
    rowEl.className = "tem-google-font-row";
    rowEl.innerHTML = `
      <input type="text" placeholder="https://fonts.googleapis.com/css2?family=..." spellcheck="false" />
      <button type="button" title="Remove this font">-</button>
    `;
    const rowInput = rowEl.querySelector("input");
    const removeBtn = rowEl.querySelector("button");
    const statusEl = document.createElement("span");
    statusEl.className = "tem-font-status";
    const statusWrap = document.createElement("div");
    statusWrap.appendChild(statusEl);

    const row = {
      entry: entry || null,
      input: rowInput,
      setStatus(text, isError) {
        statusEl.textContent = text;
        statusEl.classList.toggle("error", !!isError);
      },
    };

    if (entry) {
      rowInput.value = entry.url;
    }

    rowInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        applyGoogleFontRow(row);
      }
    });
    rowInput.addEventListener("blur", () => applyGoogleFontRow(row));

    removeBtn.addEventListener("click", () => {
      if (row.entry) {
        const wasSelected = fontFamily === googleFontFamilyValue(row.entry.name);
        googleFonts = googleFonts.filter((f) => f.name !== row.entry.name);
        renderGoogleFontOptions();
        persistGoogleFonts();
        if (wasSelected) {
          fontSelect.value = "";
          applySelectedFont();
        }
      }
      rowEl.remove();
      statusWrap.remove();
      // Always leave at least one (possibly empty) row so there's somewhere to type a new URL.
      if (!googleFontsList.querySelector(".tem-google-font-row")) addGoogleFontRow();
    });

    googleFontsList.appendChild(rowEl);
    googleFontsList.appendChild(statusWrap);
  }

  function addGoogleFontRow() {
    createGoogleFontRow(null);
  }

  input.addEventListener("input", update);

  if (isV2) {
    // Browser undo on this div restores <div>s / spellcheck markup, which
    // wrap differently from the highlight and paint in the default text
    // color until the next pass. Own the stack instead: one flat string,
    // applied together with the highlight, caret included.
    const HISTORY_LIMIT = 200;
    const undoStack = [];
    const redoStack = [];
    let historyMode = null;
    let historyCaret = null;
    let applyingHistory = false;
    let suppressNativeHistory = false;
    let historyKeyStamp = -1;
    const TYPE_INPUTS = new Set([
      "insertText",
      "insertCompositionText",
      "insertLineBreak",
      "insertParagraph",
    ]);

    function logicalSelection() {
      const logicalLength = readDivText().length;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return { start: logicalLength, end: logicalLength };
      const range = sel.getRangeAt(0);
      if (range.startContainer !== input && !input.contains(range.startContainer)) {
        return { start: logicalLength, end: logicalLength };
      }
      const clamp = (container, offset) =>
        Math.max(0, Math.min(logicalLength, collectEditableText(input, { container, offset }).length));
      return {
        start: clamp(range.startContainer, range.startOffset),
        end: clamp(range.endContainer, range.endOffset),
      };
    }

    function restoreCaret(start, end) {
      if (document.activeElement !== input) input.focus({ preventScroll: true });
      const sel = window.getSelection();
      if (!sel) return;
      const range = document.createRange();
      const node = input.firstChild;
      if (!node || node.nodeType !== Node.TEXT_NODE) {
        range.setStart(input, 0);
        range.collapse(true);
      } else {
        const max = node.data.length;
        const a = Math.max(0, Math.min(start, max));
        const b = Math.max(0, Math.min(end, max));
        range.setStart(node, Math.min(a, b));
        range.setEnd(node, Math.max(a, b));
      }
      sel.removeAllRanges();
      sel.addRange(range);
    }

    function pushUndoPoint() {
      const sel = logicalSelection();
      const entry = { text: readDivText(), start: sel.start, end: sel.end };
      const last = undoStack[undoStack.length - 1];
      if (last && last.text === entry.text && last.start === entry.start && last.end === entry.end) {
        redoStack.length = 0;
        return;
      }
      undoStack.push(entry);
      if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
      redoStack.length = 0;
    }

    function applyHistoryState(state) {
      const scrollTop = body.scrollTop;
      const scrollLeft = body.scrollLeft;
      applyingHistory = true;
      try {
        writeDivText(state.text);
        update();
        restoreCaret(state.start, state.end);
      } finally {
        applyingHistory = false;
        body.scrollTop = scrollTop;
        body.scrollLeft = scrollLeft;
      }
    }

    function performUndo() {
      if (!undoStack.length) return;
      const sel = logicalSelection();
      redoStack.push({ text: readDivText(), start: sel.start, end: sel.end });
      applyHistoryState(undoStack.pop());
      historyMode = null;
      historyCaret = null;
    }

    function performRedo() {
      if (!redoStack.length) return;
      const sel = logicalSelection();
      undoStack.push({ text: readDivText(), start: sel.start, end: sel.end });
      applyHistoryState(redoStack.pop());
      historyMode = null;
      historyCaret = null;
    }

    function breakHistoryGroup() {
      historyMode = null;
      historyCaret = null;
    }

    function onHistoryKey(e) {
      if (suppressNativeHistory && e.timeStamp === historyKeyStamp) return;
      historyKeyStamp = e.timeStamp;
      suppressNativeHistory = true;
      try {
        const key = e.key.toLowerCase();
        if (key === "y" || (key === "z" && e.shiftKey)) performRedo();
        else performUndo();
      } finally {
        queueMicrotask(() => {
          suppressNativeHistory = false;
        });
      }
    }

    resetEditorHistory = () => {
      undoStack.length = 0;
      redoStack.length = 0;
      breakHistoryGroup();
    };
    v2History.set(input, { onKey: onHistoryKey, breakGroup: breakHistoryGroup });

    input.addEventListener("beforeinput", (e) => {
      const type = e.inputType || "";
      if (type === "historyUndo" || type === "historyRedo") {
        e.preventDefault();
        if (suppressNativeHistory || applyingHistory) return;
        if (type === "historyRedo") performRedo();
        else performUndo();
        return;
      }
      if (updating || applyingHistory) return;
      const isLineBreak = type === "insertLineBreak" || type === "insertParagraph";
      const isType = TYPE_INPUTS.has(type);
      const isDelete = type.startsWith("delete");
      const sel = logicalSelection();
      // A newline is its own step. Characters and deletions keep grouping
      // while the caret advances, same as a textarea's undo burst.
      const canCoalesce =
        !isLineBreak &&
        ((type === "insertCompositionText" && historyMode === "type") ||
          (sel.start === sel.end &&
            historyCaret === sel.start &&
            ((historyMode === "type" && isType) || (historyMode === "delete" && isDelete))));
      if (!canCoalesce) pushUndoPoint();
      else redoStack.length = 0;
      historyMode = isLineBreak ? null : isType ? "type" : isDelete ? "delete" : null;
      if (!historyMode) historyCaret = null;
    });

    // After update() has flattened and the browser has placed the caret.
    input.addEventListener("input", () => {
      if (applyingHistory || updating) return;
      if (historyMode !== "type" && historyMode !== "delete") return;
      const sel = logicalSelection();
      if (sel.start !== sel.end) {
        breakHistoryGroup();
        return;
      }
      historyCaret = sel.start;
    });

    // Bubble-phase backup for the window capture listener above. ComfyUI's
    // handlers listen on window/document, so stopping propagation here keeps
    // them out of keys a text field owns: Delete would delete the node,
    // Ctrl+V would paste copied nodes, Ctrl+A would select all nodes.
    // Shortcuts like Ctrl+Enter (queue) still propagate, the same as in v1.
    // The capture listener usually stopImmediatePropagation()s first; this
    // still runs if a key reaches the div, and onHistoryKey ignores the
    // duplicate.
    input.addEventListener("keydown", (e) => {
      if (isEditorHistoryKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        onHistoryKey(e);
        return;
      }
      if (isTextFieldKey(e)) e.stopPropagation();
    });

    input.addEventListener("pointerdown", () => breakHistoryGroup());
    input.addEventListener("blur", () => breakHistoryGroup());

    // Raw text offset of a DOM position inside the div, counting <br> as "\n"
    // like readDivText() does.
    function textOffset(container, offset) {
      const range = document.createRange();
      range.setStart(input, 0);
      range.setEnd(container, offset);
      let length = 0;
      const walk = (node) => {
        if (node.nodeType === Node.TEXT_NODE) length += node.data.length;
        else if (node.nodeName === "BR") length += 1;
        else node.childNodes.forEach(walk);
      };
      range.cloneContents().childNodes.forEach(walk);
      return length;
    }

    // Selected text from our own model rather than the browser's, which
    // would also put HTML (with the invisible text color) on the clipboard
    // and could include the trailing newline placeholder.
    function selectedText() {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return "";
      const range = sel.getRangeAt(0);
      if (!input.contains(range.startContainer) && range.startContainer !== input) return "";
      const text = getText();
      const start = Math.min(text.length, textOffset(range.startContainer, range.startOffset));
      const end = Math.min(text.length, textOffset(range.endContainer, range.endOffset));
      return text.slice(start, end);
    }

    function onCopyOrCut(e) {
      e.stopPropagation();
      const text = selectedText();
      if (!text || !e.clipboardData) return; // nothing selected: let the browser do its default
      e.preventDefault();
      e.clipboardData.setData("text/plain", text);
      // execCommand("delete") does not emit beforeinput, so the undo
      // point has to be taken before the text disappears.
      if (e.type === "cut") {
        pushUndoPoint();
        document.execCommand("delete");
      }
    }
    input.addEventListener("copy", onCopyOrCut);
    input.addEventListener("cut", onCopyOrCut);

    input.addEventListener("paste", (e) => {
      e.stopPropagation();
      // plaintext-only already pastes plain text natively; only the
      // rich-text fallback needs forcing.
      if (input.contentEditable === "true") {
        e.preventDefault();
        pushUndoPoint();
        document.execCommand("insertText", false, e.clipboardData?.getData("text/plain") ?? "");
      }
    });
  }

  // Stop ComfyUI's canvas from also handling drag/zoom while typing/scrolling.
  // Middle-click (button 1) is left alone so canvas panning still works over the textarea.
  // MIDDLE: 
  // input.addEventListener("pointerdown", (e) => {
  //   if (e.button !== 1) e.stopPropagation();
  // });
  // Scroll by a fixed number of lines per wheel click instead of the
  // browser's default (which varies by OS/pixel-vs-line delta mode).
  const SCROLL_LINES_PER_WHEEL = 3;
  input.addEventListener("wheel", (e) => {
    e.stopPropagation();
    e.preventDefault();
    const lineHeight = fontSize * lineHeightMultiplier;
    body.scrollTop += Math.sign(e.deltaY) * SCROLL_LINES_PER_WHEEL * lineHeight;
  });

  fontMinusBtn.addEventListener("click", () => {
    fontSize = Math.max(FONT_MIN, fontSize - 1);
    applyFontSize();
  });

  fontPlusBtn.addEventListener("click", () => {
    fontSize = Math.min(FONT_MAX, fontSize + 1);
    applyFontSize();
  });

  lineHeightMinusBtn.addEventListener("click", () => {
    lineHeightMultiplier = Math.max(LINE_HEIGHT_MIN, lineHeightMultiplier - LINE_HEIGHT_STEP);
    applyLineHeight();
  });

  lineHeightPlusBtn.addEventListener("click", () => {
    lineHeightMultiplier = Math.min(LINE_HEIGHT_MAX, lineHeightMultiplier + LINE_HEIGHT_STEP);
    applyLineHeight();
  });

  fontSelect.addEventListener("change", applySelectedFont);

  autoShotsToggle.addEventListener("change", () => {
    autoIncrementShots = autoShotsToggle.checked;
    applyAutoIncrementShots();
  });

  sameLineSpaceToggle?.addEventListener("change", () => {
    sameLineSpace = sameLineSpaceToggle.checked;
    applySameLineSpace();
  });

  googleFontAddBtn.addEventListener("click", addGoogleFontRow);

  wrapBtn.addEventListener("click", () => {
    wrapEnabled = !wrapEnabled;
    body.classList.toggle("wrap", wrapEnabled);
    body.classList.toggle("nowrap", !wrapEnabled);
    wrapBtn.textContent = `Wrap: ${wrapEnabled ? "On" : "Off"}`;
    wrapBtn.classList.toggle("active", wrapEnabled);
    update();
  });

  function paintColorSwatch(hex) {
    if (typeof hex !== "string" || !hex) return;
    colorSwatch.style.setProperty("--tem-swatch", hex);
    colorSwatch.classList.add("picked");
  }
  paintColorSwatch(initialNodeBg);

  colorBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const colors = randomSemiDarkNodeColors();
    paintColorSwatch(colors.bgcolor);
    onNodeColor?.(colors);
  });

  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(getText());
    } catch {
      if (isV2) {
        // Select the whole div; the copy handler above then supplies the
        // plain text.
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(input);
        sel.removeAllRanges();
        sel.addRange(range);
        document.execCommand("copy");
        sel.removeAllRanges();
      } else {
        input.select();
        document.execCommand("copy");
        input.setSelectionRange(0, 0);
      }
    }
    copyBtn.textContent = "✅";
    copyBtn.classList.add("active");
    setTimeout(() => {
      copyBtn.innerHTML = COPY_ICON_SVG;
      copyBtn.classList.remove("active");
    }, 900);
  });

  settingsBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    settingsPopup.classList.toggle("open");
  });

  // Stop scroll/drag inside the popup from reaching ComfyUI's canvas,
  // same reasoning as the wheel handler on the textarea above.
  settingsPopup.addEventListener("wheel", (e) => e.stopPropagation());
  settingsPopup.addEventListener("pointerdown", (e) => e.stopPropagation());

  function closeSettingsPopup() {
    settingsPopup.classList.remove("open");
  }

  function onDocumentPointerDown(e) {
    if (!settingsPopup.classList.contains("open")) return;
    if (!root.contains(e.target)) closeSettingsPopup();
  }
  function onDocumentKeyDown(e) {
    if (e.key === "Escape") closeSettingsPopup();
  }
  document.addEventListener("pointerdown", onDocumentPointerDown);
  document.addEventListener("keydown", onDocumentKeyDown);

  const resizeObserver = new ResizeObserver(() => {
    if (wrapEnabled) {
      // Container width changed, so wrapped line heights may have too.
      syncInputHeight();
      updateGutter();
    }
  });
  resizeObserver.observe(body);

  applyFontSize();
  applyLineHeight();
  applyFontFamily();
  applyAutoIncrementShots();
  applySameLineSpace();
  update();

  return {
    root,
    getValue: getText,
    setValue: (v) => {
      const next = v ?? "";
      if (isV2 && next !== getText()) resetEditorHistory();
      setText(next);
      update();
    },

    // HERE ! ! ! !
    // maybe this fixes the bug???
    // Re-measures the editor (highlight height, textarea height, gutter rows).
    refresh: () => {
      syncInputHeight();
      updateGutter();
    },
    paintNodeSwatch: paintColorSwatch,

    // Detaches everything registered outside `root` (document listeners,
    // ResizeObserver) so a deleted node can be garbage-collected.
    destroy: () => {
      document.removeEventListener("pointerdown", onDocumentPointerDown);
      document.removeEventListener("keydown", onDocumentKeyDown);
      resizeObserver.disconnect();
    },
  };
}

console.log("[text_editor_minimax] extension script loaded"); // confirms the JS file itself was fetched and executed

app.registerExtension({
  name: "minimax.TextEditorMinimax",
  setup() {
    patchChangeTrackerUndo();
  },
  settings: [
    {
      id: SETTING_FONT_SIZE,
      category: [SETTINGS_CATEGORY, "Defaults", "Font size"],
      name: "Default font size (px) for new Text Editor nodes",
      tooltip: "Existing nodes keep their own font size.",
      type: "number",
      defaultValue: FALLBACK_FONT_SIZE,
      attrs: { min: 4, max: 500, step: 1 },
    },
    {
      id: SETTING_LINE_HEIGHT,
      category: [SETTINGS_CATEGORY, "Defaults", "Line height"],
      name: "Default line height for new Text Editor nodes",
      tooltip: "Multiplier of the font size (1.0 - 3.0). Existing nodes keep their own line height.",
      type: "number",
      defaultValue: FALLBACK_LINE_HEIGHT,
      attrs: { min: 1, max: 3, step: 0.1 },
    },
    {
      id: SETTING_SAME_LINE_SPACE,
      category: [SETTINGS_CATEGORY, "Defaults", "Same Line Space"],
      name: "Same Line Space: indent the wrapped part of long lines in new Text Editor v2 nodes",
      tooltip: "Can also be toggled per node in its ⚙️ Advanced Settings. Existing nodes keep their own choice.",
      type: "boolean",
      defaultValue: FALLBACK_SAME_LINE_SPACE,
    },
  ],
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (!EDITOR_NODE_NAMES.has(nodeData.name)) return;
    const variant = nodeData.name === NODE_NAME_V2 ? "v2" : "v1";
    console.log("[text_editor_minimax] starting........ 0 ");

    // Workflow restore calls node.configure(data) with the saved size/
    // properties. Whether that happens before or after the
    // requestAnimationFrame below is NOT guaranteed — it's usually fast
    // enough locally, but on a slow/remote/cloud machine the frame can fire
    // first, so node.size at that point is still the constructor's default
    // guess (computed from the original default STRING widget), not the
    // saved value. Hooking onConfigure directly instead of racing it tells
    // us for certain whether (and with what size) a restore happened.
    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (data) {
      const result = onConfigure?.apply(this, arguments);
      this._temConfigured = true;
      this._temConfiguredSize = Array.isArray(data?.size) ? data.size.slice() : null;
      // Restore can land after the editor's first frame. The node color
      // itself is applied by LiteGraph; this only keeps the swatch in step.
      this._temPaintNodeSwatch?.(data?.bgcolor);
      return result;
    };

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const result = onNodeCreated?.apply(this, arguments);
      const node = this;

      // Some ComfyUI frontend versions finish attaching the default
      // "text" STRING widget AFTER onNodeCreated returns (e.g. on the
      // next frame), so removing it synchronously here can be a no-op
      // and leave both the default textarea and our editor on the node.
      // Deferring one frame guarantees the default widget already exists.
      requestAnimationFrame(() => {
        // LiteGraph swallows exceptions thrown inside these callbacks
        // without printing anything to console, so we catch and log
        // ourselves — otherwise a failure here is invisible.
        try {
          if (node.widgets?.some((w) => w.name === WIDGET_NAME && w.type === "TEM_EDITOR")) {
            return; // already attached (e.g. re-entrant call)
          }

          // Remove any default widget(s) ComfyUI auto-created for the
          // "text" STRING input, so we can replace them with our editor.
          let initialValue = "";
          if (node.widgets) {
            for (let i = node.widgets.length - 1; i >= 0; i--) {
              const w = node.widgets[i];
              if (w.name === WIDGET_NAME) {
                initialValue = w.value ?? initialValue;
                w.onRemove?.();
                node.widgets.splice(i, 1);
              }
            }
          }

          // Stored on node.properties so it round-trips through the saved
          // workflow JSON (like size/position), surviving a page refresh.
          node.properties = node.properties || {};
          const editor = buildEditorElement(
            initialValue,
            () => {
              node.setDirtyCanvas(true, false);
            },
            // New nodes have no saved value yet, so fall back to the
            // user's defaults from Settings > Cherry Text Editor.
            node.properties.fontSize ?? getSetting(SETTING_FONT_SIZE, FALLBACK_FONT_SIZE),
            (fontSize) => {
              node.properties.fontSize = fontSize;
            },
            node.properties.lineHeight ?? getSetting(SETTING_LINE_HEIGHT, FALLBACK_LINE_HEIGHT),
            (lineHeight) => {
              node.properties.lineHeight = lineHeight;
            },
            node.properties.fontFamily,
            node.properties.googleFonts,
            (fontFamily) => {
              node.properties.fontFamily = fontFamily;
            },
            (googleFonts) => {
              node.properties.googleFonts = googleFonts;
            },
            node.properties.autoIncrementShots,
            (enabled) => {
              node.properties.autoIncrementShots = enabled;
            },
            node.properties.sameLineSpace ??
              getBooleanSetting(SETTING_SAME_LINE_SPACE, FALLBACK_SAME_LINE_SPACE),
            (enabled) => {
              node.properties.sameLineSpace = enabled;
            },
            node.bgcolor,
            ({ color, bgcolor }) => {
              // Same fields as right-click → Colors. `color` is the header,
              // `bgcolor` is the body. Both are saved on the workflow node.
              if (typeof node.setColorOption === "function") {
                node.setColorOption({ color, bgcolor });
              } else {
                node.color = color;
                node.bgcolor = bgcolor;
              }
              node.setDirtyCanvas(true, true);
            },
            variant
          );
          node._temPaintNodeSwatch = editor.paintNodeSwatch;
          editor.root.style.minHeight = "220px";
          // No minWidth here. Nodes 2.0 puts this element in a grid column
          // whose max is min-content, so a 340px floor becomes the width the
          // column locks to (the random ~300px). The node min_size below
          // still stops the node itself from going under 340.

          if (typeof node.addDOMWidget !== "function") {
            console.error(
              "[text_editor_minimax] node.addDOMWidget is not available on this ComfyUI frontend version."
            );
            return;
          }

          const widget = node.addDOMWidget(WIDGET_NAME, "TEM_EDITOR", editor.root, {
            getValue: editor.getValue,
            setValue: editor.setValue,
            getMinHeight: () => 220,
            getMinWidth: () => 340,
          });
          // The canvas overlay sizes the DOM box as `widget.width ?? node.width`.
          // A numeric widget.width (the side panel stamps one) freezes that box
          // while the node keeps resizing. Always report the live node width.
          Object.defineProperty(widget, "width", {
            configurable: true,
            get() {
              return node.size?.[0];
            },
            set() {},
          });
          // Like comment stripping, shot renumbering only applies to the text
          // sent downstream; the editor keeps whatever the user typed.
          widget.serializeValue = () => {
            const text = stripComments(editor.getValue());
            return node.properties.autoIncrementShots !== false ? renumberShots(text) : text;
          };

          // Nodes 2.0 lays widgets out in
          //   min-content | minmax(80px, min-content) | minmax(125px, 1fr)
          // The editor's grid item often lands in the middle column only.
          // That column cannot grow past the editor's own min-content, which
          // is the toolbar (a few hundred pixels, and it changes with font
          // size and zoom). The node grows; the editor stays put. Span every
          // column after the socket so the 1fr track is included.
          function stretchEditor() {
            const root = editor.root;
            root.style.width = "100%";
            root.style.maxWidth = "100%";
            root.style.minWidth = "0";
            const row = root.closest(".lg-node-widget");
            if (!row) return;
            let item = root;
            while (item.parentElement && item.parentElement !== row) item = item.parentElement;
            item.style.gridColumn = "2 / -1";
            item.style.width = "100%";
            item.style.minWidth = "0";
            item.style.maxWidth = "100%";
            item.style.justifySelf = "stretch";
          }
          editor.root.addEventListener("pointerdown", stretchEditor, true);
          const stretchObserver = new ResizeObserver(stretchEditor);
          stretchObserver.observe(editor.root);
          stretchEditor();

          // ComfyUI calls widget.onRemove when the node is deleted (it's
          // also what removes the DOM element), so chain our cleanup onto it.
          const onWidgetRemove = widget.onRemove;
          widget.onRemove = function () {
            stretchObserver.disconnect();
            editor.root.removeEventListener("pointerdown", stretchEditor, true);
            if (node._temPaintNodeSwatch === editor.paintNodeSwatch) node._temPaintNodeSwatch = null;
            editor.destroy();
            return onWidgetRemove?.apply(this, arguments);
          };

          // getMinWidth is ignored by this frontend. min_size is what stops a
          // drag below the editor, and onResize covers the other layout paths
          // that ignore min_size.
          const MIN_NODE_WIDTH = 340;
          const MIN_NODE_HEIGHT = 220;
          // LiteGraph's own drag-resize handler clamps against node.min_size
          // before onResize ever runs, so setting this stops the user from
          // dragging the node below the editor's minimum in the first place.
          node.min_size = [MIN_NODE_WIDTH, MIN_NODE_HEIGHT];
          const onResize = node.onResize;
          node.onResize = function (size) {
            const result = onResize?.apply(this, arguments);
            if (size) {
              size[0] = Math.max(size[0], MIN_NODE_WIDTH);
              size[1] = Math.max(size[1], MIN_NODE_HEIGHT);
            }
            stretchEditor();
            return result;
          };

          // Only auto-size brand-new nodes; a restored node keeps its saved
          // size. We used to infer "was this restored?" from node.size
          // being non-zero here, but a brand-new node already gets a
          // non-zero default size from its own constructor-time
          // computeSize(), before configure() ever runs — so that check
          // almost never caught the "not restored" case. On a slow/remote
          // machine where this rAF could fire before configure() finishes,
          // that let a restored node settle on the stale default (then get
          // clamped to the 340x220 minimum) instead of its real saved size
          // — the "shrunk to 1/2 or 1/3" bug. _temConfigured is set
          // synchronously by configure() itself (see onConfigure above), so
          // it isn't a guess.
          if (!node._temConfigured) {
            const computed = node.computeSize();
            computed[0] = Math.max(computed[0], 400);
            computed[1] = Math.max(computed[1], 300);
            node.setSize?.(computed);
          } else {
            // A restored node's saved size might itself be smaller than the
            // editor's real minimum (e.g. from before this widget existed,
            // or saved while the bug was clipping it). Re-clamp now so it
            // doesn't render clipped until the next manual resize. Use the
            // size configure() actually applied rather than node.size read
            // fresh here, in case other deferred work has mutated it since.
            // setSize (not onResize on a copy) so node.size actually changes.
            const saved = node._temConfiguredSize || node.size;
            node.setSize([
              Math.max(saved[0], MIN_NODE_WIDTH),
              Math.max(saved[1], MIN_NODE_HEIGHT),
            ]);
          }
        } catch (err) {
          console.error("[text_editor_minimax] failed to build custom widget:", err);
        }
      });

      return result;
    };
  },
});
