// A chat's sheet settings. They live in its knowledge base (groups.json's context) as one fenced json block, below
// the plain words Claude reads (the cockpit keeps the block last):
//
//   ```json
//   {
//     "sheet": {
//       "url": "https://docs.google.com/spreadsheets/d/<id>/edit#gid=<the tab's gid>",
//       "tab": "Issues",
//       "dateFormat": "dd.mm.yyyy",
//       "newStatus": "Bekliyor",
//       "columns": { "date": "B", "business": "C", "who": "D", "problem": "E", "link": "F", "status": "G", "sonuc": "H", "no": "I", "claude": "J", "decision": "K" }
//     }
//   }
//   ```
//
// url (the tab's link: it carries the spreadsheet and the tab's gid) and tab (its name) are needed. dateFormat
// (yyyy, mm and dd; default yyyy-mm-dd), newStatus (a new row's status, and how an open row is told), columns (role
// → column letter, as groups.json had them; without it the tab's header row says which column is which,
// lib/sheet-rows.mjs) and rules (text, or a list of lines, for Claude about filling the sheet) are optional. The
// block stays out of Claude's prompt; the rest of the knowledge base goes in.
//
// An older entry keeps its sheet in keys of its own (spreadsheetId, sheetUrl, range, columns, dateFormat, status)
// until the cockpit next saves it, which folds them into the block (foldSheet in dashboard/src/lib/whatsapp-model.ts,
// its business codes as a "Business codes:" line); until then they're read from there. A block in the knowledge
// base wins over them. The same rules as the cockpit's (whatsapp-model.ts: sheetBlock, sheetOf, sheetProblems);
// test/sheet-config.test.mjs checks the two read every entry alike.

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** The keys a sheet block may hold. */
export const SHEET_KEYS = ["url", "tab", "dateFormat", "newStatus", "columns", "rules"];
/** An older entry's sheet keys, which the cockpit folds into the block. */
export const LEGACY_SHEET_KEYS = ["spreadsheetId", "sheetUrl", "range", "columns", "dateFormat", "status"];

// ```json, then the block, then ``` at the start of a line. Only json-fenced blocks: a knowledge base may quote
// other code.
const FENCE = /^```json[^\S\r\n]*\r?\n([\s\S]*?)^```[^\S\r\n]*$/gim;

// A Google Sheet's link, its spreadsheet's id in group 1.
const SHEET_URL = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/;

/** The knowledge base's sheet block: { sheet, start, end } (where the fenced block sits in the text), with error
 *  when it doesn't read: its JSON is broken, or there are two. null when the knowledge base has none. A json block
 *  that parses without a "sheet" key isn't the sheet's (the knowledge base may quote other JSON); one that doesn't
 *  parse is, when it names "sheet". */
export function sheetBlock(context) {
  const text = typeof context === "string" ? context : "";
  const found = [];
  for (const m of text.matchAll(FENCE)) {
    const at = { start: m.index, end: m.index + m[0].length };
    let data;
    try {
      data = JSON.parse(m[1]);
    } catch (e) {
      if (/"sheet"\s*:/.test(m[1])) found.push({ ...at, sheet: undefined, error: `the sheet block isn't valid JSON: ${String(e.message).slice(0, 120)}` });
      continue;
    }
    if (isObject(data) && "sheet" in data) found.push({ ...at, sheet: data.sheet, error: null });
  }
  if (!found.length) return null;
  if (found.length > 1) return { ...found[0], error: "the knowledge base has more than one sheet block" };
  return found[0];
}

/** The knowledge base without its sheet block: what Claude reads. */
export function kbText(context) {
  const text = typeof context === "string" ? context : "";
  const b = sheetBlock(text);
  if (!b) return text.trim();
  const before = text.slice(0, b.start).trimEnd();
  const after = text.slice(b.end).trimStart();
  return (before && after ? `${before}\n\n${after}` : before || after).trim();
}

// "Issues" from "Issues!A:K"; a quoted name loses its quotes ("'My Tab'!A:K" → "My Tab").
function tabOfRange(range) {
  const s = String(range ?? "");
  const at = s.lastIndexOf("!");
  const tab = at > 0 ? s.slice(0, at) : "";
  return /^'.*'$/.test(tab) ? tab.slice(1, -1).replace(/''/g, "'") : tab;
}

const text = (v) => (typeof v === "string" ? v.trim() : v);

/** An older entry's sheet keys as a sheet block's object, with only what it has; null when it has none of them.
 *  Its link: sheetUrl when it's for the same spreadsheet (it carries the tab), else the spreadsheet by its id with
 *  the gid sheetUrl names, as the cockpit linked it before. */
export function legacySheet(g) {
  if (!isObject(g) || !LEGACY_SHEET_KEYS.some((k) => g[k] != null)) return null;
  const id = typeof g.spreadsheetId === "string" ? g.spreadsheetId.trim() : "";
  const link = typeof g.sheetUrl === "string" ? g.sheetUrl.trim() : "";
  const gid = /[#&?]gid=(\d+)/.exec(link)?.[1];
  const url = id && !(/^https:\/\//i.test(link) && link.includes(`/d/${id}`))
    ? `https://docs.google.com/spreadsheets/d/${id}/edit${gid ? `#gid=${gid}` : ""}`
    : link;
  const out = {};
  if (url) out.url = url;
  const tab = tabOfRange(g.range);
  if (tab) out.tab = tab;
  if (g.dateFormat != null && text(g.dateFormat) !== "") out.dateFormat = text(g.dateFormat);
  if (g.status != null && text(g.status) !== "") out.newStatus = text(g.status);
  if (isObject(g.columns) ? Object.keys(g.columns).length : g.columns != null) {
    out.columns = isObject(g.columns)
      ? Object.fromEntries(Object.entries(g.columns).map(([k, v]) => [k, typeof v === "string" ? v.trim().toUpperCase() : v]))
      : g.columns;
  }
  return out;
}

/** The raw sheet settings: the knowledge base's block, else an older entry's own keys. */
function rawSheet(g) {
  const b = sheetBlock(g?.context);
  if (b) return { raw: b.sheet, error: b.error, fromKb: true };
  const legacy = legacySheet(g);
  return legacy ? { raw: legacy, error: null, fromKb: false } : null;
}

/** What's wrong with a chat's sheet settings, as sentences; [] when they can be used. Only asked of a chat whose
 *  sheet is on. strict (the cockpit, on save) also names a key that isn't a setting, so a typo can't quietly turn
 *  one off; the watcher reads past it. */
export function sheetProblems(g, { strict = false } = {}) {
  const r = rawSheet(g);
  if (!r) return ["the knowledge base has no sheet block"];
  if (r.error) return [r.error];
  const s = r.raw;
  if (!isObject(s)) return ['sheet must be an object, like { "url": "…", "tab": "…" }'];
  const out = [];
  if (s.url == null || s.url === "") out.push("sheet.url is missing");
  else if (typeof s.url !== "string" || !SHEET_URL.test(s.url.trim())) out.push(`sheet.url is not a Google Sheet link: ${String(s.url).slice(0, 60)}`);
  if (s.tab == null || s.tab === "") out.push("sheet.tab is missing");
  else if (typeof s.tab !== "string" || !s.tab.trim()) out.push("sheet.tab must be the tab's name");
  if (s.dateFormat != null) {
    if (typeof s.dateFormat !== "string") out.push("sheet.dateFormat must be text");
    else if (!/yyyy|mm|dd/i.test(s.dateFormat)) out.push(`sheet.dateFormat has none of yyyy, mm, dd: ${s.dateFormat}`);
  }
  if (s.newStatus != null && typeof s.newStatus !== "string") out.push("sheet.newStatus must be text");
  if (s.columns != null) {
    if (!isObject(s.columns)) out.push('sheet.columns must give each column\'s letter, like { "problem": "E" }');
    else if (Object.keys(s.columns).length) {
      const used = new Map();
      for (const [key, letter] of Object.entries(s.columns)) {
        if (!/^[A-Za-z]{1,3}$/.test(String(letter))) { out.push(`sheet.columns.${key} is not a column letter: ${String(letter)}`); continue; }
        const l = String(letter).toUpperCase();
        if (used.has(l)) out.push(`sheet.columns.${used.get(l)} and sheet.columns.${key} both use ${l}`);
        used.set(l, key);
      }
      if (!s.columns.problem) out.push("sheet.columns.problem is missing");
    }
  }
  if (s.rules != null && typeof s.rules !== "string" && !(Array.isArray(s.rules) && s.rules.every((x) => typeof x === "string"))) {
    out.push("sheet.rules must be text");
  }
  if (strict && r.fromKb) {
    for (const k of Object.keys(s)) if (!SHEET_KEYS.includes(k)) out.push(`sheet.${k} isn't a sheet setting (${SHEET_KEYS.join(", ")})`);
  }
  return out;
}

/** A chat's sheet settings, ready to use, or null when it has none that read:
 *  { url, id, gid, tab, dateFormat, newStatus, columns (letters upper case; null: the header row says), rules }. */
export function sheetOf(g) {
  const r = rawSheet(g);
  if (!r || r.error || !isObject(r.raw)) return null;
  const s = r.raw;
  const url = typeof s.url === "string" ? s.url.trim() : "";
  const cols = isObject(s.columns) && Object.keys(s.columns).length
    ? Object.fromEntries(Object.entries(s.columns).map(([k, v]) => [k, String(v).trim().toUpperCase()]))
    : null;
  return {
    url,
    id: SHEET_URL.exec(url)?.[1] ?? "",
    gid: /[#&?]gid=(\d+)/.exec(url)?.[1] ?? null,
    tab: typeof s.tab === "string" ? s.tab.trim() : "",
    dateFormat: typeof s.dateFormat === "string" && s.dateFormat.trim() ? s.dateFormat.trim() : "yyyy-mm-dd",
    newStatus: typeof s.newStatus === "string" ? s.newStatus.trim() : "",
    columns: cols,
    rules: (Array.isArray(s.rules) ? s.rules : typeof s.rules === "string" ? [s.rules] : []).map((x) => String(x).trim()).filter(Boolean),
  };
}

/** A tab's name as A1 notation wants it: plain when it's letters, digits and _ (and doesn't read as a cell, like
 *  "Q1"), else in single quotes. */
export function a1Tab(tab) {
  const t = String(tab ?? "");
  return /^[A-Za-z0-9_]+$/.test(t) && !/^[A-Za-z]{1,3}\d+$/.test(t) ? t : `'${t.replace(/'/g, "''")}'`;
}
