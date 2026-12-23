// What a sheet's cells say about it, worked out from the cells alone: which row is the header, what kind of column each
// one is, how its dates are written, which states are finished ones. Nothing here is set up by anyone, and nothing here
// reads a sheet (lib/sheet-live.mjs does). Every guess that isn't sure is left out.
import { colIndex, colLetter } from "./sheets.mjs";
import { ME_KEY } from "./owner.mjs";

/** How far down a tab its header row may sit (a title above it is fine). */
export const HEADER_ROWS = 5;
/** Rows of data a layout needs before its kinds count as settled: one learned from fewer is worked out again at this many. */
export const ENOUGH_ROWS = 6;
const HEADER_CHARS = 80;

/** Text folded for matching: lower case, no accents (ı is i, ß is ss), words split on anything but letters, digits and #. */
export function fold(s) {
  return String(s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").replace(/ı/g, "i").replace(/ß/g, "ss").toLowerCase()
    .replace(/[^\p{L}\p{N}#]+/gu, " ").trim();
}
/** A cell on one line: a header with a line break in it reads as words. */
export const oneLine = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
export const cut = (v, n) => { const t = oneLine(v); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

// Header words, folded: English, Turkish, German.
const WORDS = {
  no: ["no", "nr", "#", "number", "num", "numara", "sira", "sira no", "id", "nummer", "ticket", "ticket no", "lfd nr"],
  date: ["date", "tarih", "datum", "day", "gun", "when", "created", "created at", "reported", "reported on", "eklendi", "gemeldet"],
  status: ["status", "durum", "durumu", "state", "stand", "stage", "asama"],
  problem: ["problem", "sorun", "issue", "bug", "hata", "fehler", "request", "talep", "istek", "anfrage", "feedback", "task", "gorev", "aufgabe", "todo", "to do", "complaint", "sikayet", "wunsch"],
  // These say "problem" only beside a status: a price list has a description too.
  about: ["description", "aciklama", "beschreibung", "topic", "konu", "thema", "details", "detay", "detaylar", "subject", "title", "baslik", "titel", "what", "summary", "ozet"],
  link: ["link", "links", "url", "ornek", "example", "examples", "beispiel"],
  who: ["who", "reporter", "reported by", "requested by", "kim", "bildiren", "talep eden", "from", "gonderen", "melder", "gemeldet von", "wer", "name", "isim", "person", "kisi"],
  // The team's own columns: filing leaves them alone (lib/filing.mjs), a person may ask for them.
  team: ["decision", "karar", "entscheidung", "answer", "cevap", "yanit", "antwort", "result", "sonuc", "ergebnis", "outcome", "approved by", "onaylayan", ...(ME_KEY ? [ME_KEY] : [])],
};
// States nobody mistakes for an open one, whatever the sheet. "Approved" isn't here: it can mean "go ahead".
const FINISHED = ["done", "closed", "resolved", "fixed", "finished", "completed", "complete", "shipped", "cancelled", "canceled", "rejected", "wont do", "won t do", "duplicate",
  "cozuldu", "tamamlandi", "kapandi", "kapatildi", "bitti", "yapildi", "iptal", "iptal edildi", "reddedildi", "erledigt", "fertig", "geschlossen", "abgeschlossen", "gelost", "behoben", "abgelehnt", "storniert"];
export const isFinishedWord = (v) => FINISHED.includes(fold(v));

const names = (header, list) => list.includes(fold(header)) || list.includes(fold(shortName(header)));
const holds = (header, list) => list.some((w) => ` ${fold(header)} `.includes(` ${w} `));
/** A header without what it explains in brackets: "Date (filled in automatically)" → "Date". */
export const shortName = (header) => oneLine(String(header ?? "").replace(/[([].*$/s, "")) || oneLine(header);

/** The first column named for a role, else the first with the role's word in its name. */
export function columnFor(columns, role, ok = () => true) {
  const free = columns.filter(ok);
  return free.find((c) => names(c.name, WORDS[role])) ?? free.find((c) => holds(c.name, WORDS[role])) ?? null;
}
export const isTeamColumn = (c) => names(c.name, WORDS.team) || holds(c.name, WORDS.team);
export const statusColumn = (columns) => columnFor(columns, "status", (c) => c.kind === "choice" || c.kind === "text");
export const whoColumn = (columns) => columnFor(columns, "who", (c) => c.kind === "choice" || c.kind === "text");
/** The column links go in, or null. */
export const linkColumn = (columns) => columns.find((c) => c.kind === "link") ?? columnFor(columns, "link", (c) => c.kind === "text");
/** The column a problem or a request goes in, or null: a sheet without one isn't a log. */
export function problemColumn(columns) {
  const text = (c) => c.kind === "text";
  return columnFor(columns, "problem", text) ?? (statusColumn(columns) ? columnFor(columns, "about", (c) => text(c) && c !== statusColumn(columns)) : null);
}

/** What each column is called when two tabs are compared: its role when its header says one ("Problem / Feature" and
 *  "Sorun" are both the problem), else its header, folded. → Map column → key */
export function columnKeys(columns) {
  const out = new Map();
  for (const role of ["who", "no", "status", "problem", "link", "date"]) { const c = columnFor(columns, role, (x) => !out.has(x)); if (c) out.set(c, `:${role}`); }
  for (const c of columns) if (!out.has(c)) out.set(c, fold(c.name) || c.name);
  return out;
}

/** A running number in a cell: 14, "14", "#14"; null otherwise. */
export function numberOf(v) {
  const m = /^\s*#?(\d{1,9})\s*$/.exec(String(v ?? ""));
  return m ? Number(m[1]) : null;
}
const isNumber = (v) => /^[-+]?[\p{Sc}]?\s?\d[\d.,\s]*\s?(?:%|\p{Sc}|[A-Z]{3})?$/u.test(String(v).trim());
const isLink = (v) => /^https?:\/\/\S+/i.test(String(v).trim());

// ── dates ───────────────────────────────────────────────────────────────

const DATE = /^\s*(\d{1,4})([./-])\s?(\d{1,2})\2\s?(\d{1,4})\.?(?:[\s,T]+(\d{1,2}):(\d{2})(?::\d{2})?)?\s*$/;
const parts = (v) => { const m = DATE.exec(String(v ?? "")); return m ? { a: m[1], sep: m[2], b: m[3], c: m[4], time: m[5] != null, hh: Number(m[5] ?? 0), mi: Number(m[6] ?? 0) } : null; };
const real = ({ y, m, d }) => y >= 1900 && y < 3000 && m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
const fullYear = (y) => (y < 100 ? 2000 + y : y);

/** How a column writes its dates, "dd.mm.yyyy", from cells that read as dates; "" when none do. "03.12.2026" alone could be
 *  March or December: another cell of the column settles it, else the sheet's own locale. */
export function datePattern(values, locale = "") {
  // Typed text and real dates share a column, so the way most cells are written counts.
  const kinds = new Map();
  for (const p of values.map(parts).filter(Boolean)) {
    const k = `${p.sep}${p.a.length === 4}`;
    kinds.set(k, [...(kinds.get(k) ?? []), p]);
  }
  if (!kinds.size) return "";
  const same = [...kinds.values()].reduce((a, b) => (b.length > a.length ? b : a));
  const { sep } = same[0];
  const time = same.filter((p) => p.time).length * 2 > same.length ? " HH:MM" : "";
  const two = (xs) => (xs.some((x) => /^0\d$/.test(x)) || !xs.some((x) => x.length === 1));
  if (same[0].a.length === 4) return `yyyy${sep}${two(same.map((p) => p.b)) ? "mm" : "m"}${sep}${two(same.map((p) => p.c)) ? "dd" : "d"}${time}`;
  const monthFirst = same.some((p) => Number(p.b) > 12) || (!same.some((p) => Number(p.a) > 12) && sep === "/" && /^en_US|^en_PH|^$/.test(locale));
  const [d, m] = monthFirst ? [same.map((p) => p.b), same.map((p) => p.a)] : [same.map((p) => p.a), same.map((p) => p.b)];
  const both = two([...d, ...m]);
  const y = same.some((p) => p.c.length === 4) ? "yyyy" : "yy";
  const [dd, mm] = both ? ["dd", "mm"] : ["d", "m"];
  return `${monthFirst ? `${mm}${sep}${dd}` : `${dd}${sep}${mm}`}${sep}${y}${time}`;
}

/** The pattern for a date column with no dates in it yet. */
export function localePattern(locale = "") {
  if (/^en_US/.test(locale)) return "mm/dd/yyyy";
  if (/^(tr|de|az|pl|ru|fi|nb|no|da|cs|sk|ro|bg|uk)/.test(locale)) return "dd.mm.yyyy";
  if (/^(en_(GB|IE|AU|NZ|IN)|fr|es|it|pt)/.test(locale)) return "dd/mm/yyyy";
  return "yyyy-mm-dd";
}

/** A date as text → { y, m, d, hh, mi }, read as the column writes dates; one that starts with its year reads the same
 *  everywhere. null when it isn't a real date. */
export function readDate(value, pattern = "yyyy-mm-dd") {
  const p = parts(value);
  if (!p) return null;
  const [a, b, c] = [Number(p.a), Number(p.b), Number(p.c)];
  const monthFirst = /^m/.test(pattern);
  const got = p.a.length === 4 ? { y: a, m: b, d: c } : monthFirst ? { y: fullYear(c), m: a, d: b } : { y: fullYear(c), m: b, d: a };
  return real(got) ? { ...got, hh: p.hh, mi: p.mi } : null;
}

export function dateText({ y, m, d, hh = 0, mi = 0 }, pattern = "yyyy-mm-dd") {
  const two = (n) => String(n).padStart(2, "0");
  const out = { yyyy: String(y), yy: two(y % 100), mm: two(m), m: String(m), dd: two(d), d: String(d), HH: two(hh), MM: two(mi) };
  return pattern.replace(/yyyy|yy|mm|m|dd|d|HH|MM/g, (t) => out[t]);
}

/** Now on a clock → { y, m, d, hh, mi }. */
export function clock(ts, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(ts)).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, m: p.month, d: p.day, hh: p.hour, mi: p.minute };
}
/** Days since 1970, for "in the last 14 days". */
export const dayCount = ({ y, m, d }) => Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);

// ── the header row and the columns ──────────────────────────────────────

/** The index of the header row: the first of the top rows with the most names in it (short, distinct, not a number or a
 *  date; a usual header word counts twice), and with data under it. -1 when none has two. rows: cells from column A, hidden
 *  columns already emptied. */
export function headerRowOf(rows) {
  const filled = rows.map((r) => (Array.isArray(r) ? r : []).some((v) => oneLine(v)));
  const usual = Object.values(WORDS).flat();
  const score = rows.slice(0, HEADER_ROWS).map((r) => {
    const named = new Set((Array.isArray(r) ? r : []).map(oneLine).filter((v) => v && v.length <= HEADER_CHARS && !isNumber(v) && !parts(v) && !isLink(v)).map((v) => fold(v) || v));
    return named.size + (named.size > 1 ? [...named].filter((v) => usual.includes(v)).length : 0);
  });
  const under = score.map((_, i) => filled.slice(i + 1).some(Boolean));
  const best = Math.max(0, ...score.filter((_, i) => under[i]));
  if (best >= 2) return score.findIndex((s, i) => under[i] && s >= 2 && s >= best * 0.7);
  // A sheet nobody wrote in yet: its header is all there is.
  const only = score.findIndex((s) => s >= 2);
  return only >= 0 && !under[only] ? only : -1;
}

/** The named columns of a header row, hidden ones left out → [{ letter, name }]. Two of the same name are told apart by
 *  their letter. */
export function namedColumns(headerCells, hidden = []) {
  const out = [];
  const seen = new Set();
  (Array.isArray(headerCells) ? headerCells : []).forEach((v, i) => {
    const letter = colLetter(i);
    let name = oneLine(v);
    if (!name || hidden.includes(letter)) return;
    if (seen.has(fold(name) || name)) name = `${name} (${letter})`;
    seen.add(fold(name) || name);
    out.push({ letter, name });
  });
  return out;
}

const share = (list, ok) => (list.length ? list.filter(ok).length / list.length : 0);
const distinct = (list) => [...new Map(list.map((v) => [fold(v) || v, v])).values()];

/** Whether numbers count up: whole, each once, mostly one step at a time, up or (newest on top) down. */
function countsUp(values) {
  const n = values.map(numberOf);
  if (n.length < 5 || n.some((x) => x == null) || new Set(n).size !== n.length) return false;
  const steps = n.slice(1).map((x, i) => x - n[i]);
  return share(steps, (s) => s === 1) >= 0.7 || share(steps, (s) => s === -1) >= 0.7;
}

/** One column's kind and what goes with it. values: its cells top to bottom, empty ones included. rule: its dropdown or
 *  checkbox ({ type, values }) when it has one. strict: only its options can be written. listed: they're the dropdown's own, in
 *  its order. */
export function learnColumn({ letter, name }, values, rule, locale) {
  const filled = values.map((v) => String(v ?? "").trim()).filter(Boolean);
  const col = { letter, name };
  if (rule?.type === "BOOLEAN") return { ...col, kind: "choice", options: ["TRUE", "FALSE"], strict: true };
  if (rule?.type === "ONE_OF_LIST") return { ...col, kind: "choice", options: distinct(rule.values.map(oneLine).filter(Boolean)), strict: true, listed: true };
  // A dropdown fed from other cells: those may be on a hidden tab, so its options are the ones in use.
  if (rule?.type === "ONE_OF_RANGE" && filled.length) return { ...col, kind: "choice", options: distinct(filled.map(oneLine)).slice(0, 30), strict: true };
  const headed = (role) => names(name, WORDS[role]);
  if ((headed("no") && share(filled, (v) => numberOf(v) != null) >= (filled.length ? 0.8 : 0)) || countsUp(filled)) return { ...col, kind: "counter" };
  const dated = headed("date") || holds(name, ["date", "tarih", "tarihi", "datum"]);
  if (filled.length ? share(filled, (v) => !!parts(v)) >= (dated ? 0.4 : 0.7) : dated) {
    return { ...col, kind: "date", dateFormat: datePattern(filled, locale) || localePattern(locale) };
  }
  if (filled.length ? share(filled, isLink) >= 0.6 : headed("link")) return { ...col, kind: "link" };
  if (filled.length && share(filled, isNumber) >= 0.8) return { ...col, kind: "number" };
  const options = distinct(filled.map(oneLine));
  if (filled.length >= ENOUGH_ROWS && options.length <= 8 && options.length * 2 <= filled.length && options.every((o) => o.length <= 30)) {
    // Guessed from the cells: a state must be one that's in use, while a name nobody wrote yet is fine in a name's column.
    return { ...col, kind: "choice", options, ...(headed("status") || holds(name, WORDS.status) ? { strict: true } : {}) };
  }
  return { ...col, kind: "text" };
}

// ── what is typed into a cell ───────────────────────────────────────────

// What Google would turn into something else when it's typed: a formula, a number, a date, a checkbox.
const TURNS = /^[=+\-@']|^\d[\d.,:/\s-]*%?$|^(?:true|false|doğru|yanlış|wahr|falsch)$/i;
const YES = ["true", "yes", "evet", "ja", "x", "ok", "1", "dogru", "wahr"];
const NO = ["false", "no", "hayir", "nein", "0", "yanlis", "falsch"];
const list = (options) => options.slice(0, 20).join(", ");

/** What goes into a column for the words given → { text (as it will show), typed (as it's sent) }, or { error }, a
 *  sentence a person can read. A leading apostrophe keeps text text, and doesn't show. */
export function cellFor(column, value) {
  const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  if (column.kind === "counter") return { error: `${column.name} is the row's own number; it fills itself in and stays.` };
  if (!text) return { text: "", typed: "" };
  if (column.kind === "choice") {
    const f = fold(text);
    const box = column.options.length === 2 && column.options[0] === "TRUE" && column.options[1] === "FALSE";
    const hit = column.options.find((o) => (fold(o) || o) === (f || text)) ?? (box ? (YES.includes(f) ? "TRUE" : NO.includes(f) ? "FALSE" : undefined) : undefined);
    if (hit != null) return { text: hit, typed: box || !TURNS.test(hit) ? hit : `'${hit}` };
    if (column.strict) return { error: `${column.name} can be ${list(column.options)}, not "${cut(text, 60)}".` };
  }
  if (column.kind === "date") {
    const d = readDate(text, column.dateFormat);
    const like = dateText({ y: 2026, m: 12, d: 3 }, column.dateFormat);
    return d ? { text: dateText(d, column.dateFormat), typed: dateText(d, column.dateFormat) } : { error: `${column.name} is a date, written like ${like}, not "${cut(text, 60)}".` };
  }
  if (column.kind === "number" && isNumber(text) && !/^\+/.test(text)) return { text, typed: text };
  return { text, typed: TURNS.test(text) ? `'${text}` : text };
}

export { colIndex, colLetter };
