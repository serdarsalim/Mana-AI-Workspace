// A Google Sheet as it is right now, and the only way Mana writes into one. open() reads it, find() looks rows up, write()
// adds and changes rows, undo() takes one of those back.
//
// What holds for every write here:
// - Rows are read again right before it, and nothing goes in when one isn't what it was when it was looked up, when a cell
//   to be written holds a formula, or when a row someone else just began is in the way.
// - All cells of one write go in a single request, so it lands whole or not at all. When Google doesn't say which, the
//   cells are read again: they say.
// - No row, column or tab is ever deleted. An added row that's taken back is emptied and stays.
// - A hidden tab is never read. A hidden column's or row's words never leave this file; a hidden row's number still counts,
//   so none is given twice.
//
// One write at a time per spreadsheet is the caller's to keep (lib/sheet-door.mjs).
//
// The layout is what the sheet is made of (tabs, header rows, columns and their kinds), saved in sheets.json. open()
// compares it with the sheet by a hash of each tab's header row, column count and dropdowns, uses it when they're the
// same, and works it out again when they're not (news says what changed).
import { createHash } from "node:crypto";
import { a1Tab, colIndex, colLetter } from "./sheets.mjs";
import {
  ENOUGH_ROWS, cellFor, clock, columnKeys, cut, dateText, dayCount, fold, headerRowOf, isFinishedWord, learnColumn, namedColumns, numberOf, oneLine, problemColumn, readDate, shortName, statusColumn,
} from "./sheet-cells.mjs";

/** A sentence for whoever asked. again: the sheet moved under the write and nothing went in, so reading it anew and trying
 *  once more is safe. stale: the row isn't what it was when it was looked up. formula: the column that holds one. unsure:
 *  Google didn't say whether the write went in. */
export class SheetError extends Error {
  constructor(message, o = {}) { super(message); this.name = "SheetError"; Object.assign(this, { again: false, unsure: false }, o); }
}
const readOnly = (live) => new SheetError(`Mana can only read "${live.name}"; it isn't shared for editing.`, { readOnly: true, sheet: live.name });

const hash = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);
const text = (v) => String(v ?? "").trim();
const at = (row, letter) => String((Array.isArray(row) ? row : [])[colIndex(letter)] ?? "");

// ── reading ─────────────────────────────────────────────────────────────

/** The visible tabs with every cell of theirs. Hidden columns come back emptied, hidden rows as numbers alone. */
async function readTabs(client, id) {
  const meta = await client.meta(id);
  const shown = meta.tabs.filter((t) => !t.hidden && t.grid);
  if (!shown.length) return { name: meta.name, locale: meta.locale, tabs: [] };
  const [grid, values] = await Promise.all([client.grid(id, shown.map((t) => t.title)), client.values(id, shown.map((t) => a1Tab(t.title)))]);
  return {
    name: meta.name, locale: meta.locale,
    tabs: shown.map((t, i) => {
      const g = grid.get(t.gid) ?? { hiddenRows: [], hiddenCols: [], rules: {} };
      const hidden = new Set(g.hiddenCols.map(colIndex));
      const rows = (values[i] || []).map((r) => (Array.isArray(r) ? r : []).map((v, c) => (hidden.has(c) ? "" : String(v ?? ""))));
      return { gid: t.gid, title: t.title, gridRows: t.rows, cols: t.cols, hiddenRows: new Set(g.hiddenRows), hiddenCols: g.hiddenCols, rules: g.rules, rows };
    }),
  };
}

/** What a tab's layout is good for: its header cells where they are, how many columns, and what its dropdowns allow. */
const printOf = (tab, headerRow) => hash([headerRow, namedColumns(tab.rows[headerRow - 1], tab.hiddenCols), tab.cols,
  Object.entries(tab.rules).filter(([l]) => !tab.hiddenCols.includes(l)).sort(([a], [b]) => (a < b ? -1 : 1))]);

const keysOf = new WeakMap(); // a tab's columns → what each is called (columnKeys)
const keys = (tab) => { if (!keysOf.has(tab.columns)) keysOf.set(tab.columns, columnKeys(tab.columns)); return keysOf.get(tab.columns); };
/** Two tabs of one list: the same columns but for one or two. Finished rows are often moved to a second tab, whose headers
 *  somebody wrote a little differently. Not when each is another project's, or when both count from 1. */
function sameList(live, a, b) {
  const [x, y] = [new Set(keys(a).values()), new Set(keys(b).values())];
  if (!x.size || !y.size) return false;
  const shared = [...x].filter((k) => y.has(k)).length;
  const most = Math.max(x.size, y.size);
  if (shared / most < 0.8 && !(shared >= 4 && most - shared <= 2)) return false;
  const [p, q] = [a, b].map((t) => live.owners?.[t.title]);
  if (p && q) return p === q;
  if (!a.rows || !b.rows) return true;
  const [m, n] = [a, b].map((t) => new Set(t.rows.map((r) => r.no).filter((no) => no != null)));
  const both = [...m].filter((no) => n.has(no)).length;
  return both < 3 || both < Math.min(m.size, n.size) * 0.3;
}
/** The tabs of a tab's list, itself among them. */
export function listOf(live, tab) {
  const find = () => live.tabs.filter((t) => t === tab || sameList(live, t, tab));
  if (!live.kin) return find();
  if (!live.kin.has(tab)) live.kin.set(tab, find());
  return live.kin.get(tab);
}
/** A tab's column in another tab of its list. */
const twin = (other, tab, column) => { const k = column && keys(tab).get(column); return k ? [...keys(other)].find(([, x]) => x === k)?.[0] ?? null : null; };

/**
 * The sheet now → { id, name, locale, canEdit, layout, news, fresh, tabs: [{ gid, title, headerRow, columns, rows:
 * [{ row, no, cells: { "<header>": "<text>" }, print }], last, maxNo }] }.
 * o: { saved (the layout in sheets.json), canEdit, now, owners (whose a tab is, by its title, when a sheet has several
 *      projects': { "<title>": "<project>" }) }
 * news: what the layout says differently than the saved one, as sentences; null when it is the saved one. fresh: headers
 * the saved one doesn't have.
 */
export async function open(client, id, o = {}) {
  let raw;
  try { raw = await readTabs(client, id); } catch (e) {
    // A tab renamed between the two reads: its name is asked for again.
    if (e?.status !== 400) throw e;
    raw = await readTabs(client, id);
  }
  const saved = Array.isArray(o.saved?.tabs) ? o.saved.tabs : [];
  const live = { id, name: raw.name, locale: raw.locale, canEdit: o.canEdit !== false, owners: o.owners ?? {}, tabs: [] };
  const learn = [];
  for (const t of raw.tabs) {
    const had = saved.find((s) => s.gid === t.gid);
    const headerRow = had && printOf(t, had.headerRow) === had.print ? had.headerRow : headerRowOf(t.rows) + 1;
    if (!headerRow) continue; // no header, nothing to call a cell by
    const print = printOf(t, headerRow);
    const named = namedColumns(t.rows[headerRow - 1], t.hiddenCols);
    const known = had?.print === print && Array.isArray(had.columns) ? had.columns : null;
    const tab = { gid: t.gid, title: t.title, headerRow, print, columns: known ?? named, thin: known ? had.thin === true : true, raw: t };
    live.tabs.push(tab);
    if (!known) learn.push(tab);
  }
  // Kinds are learned over every tab of a list together, so a tab just emptied into another keeps its own.
  const dataOf = (tab, letter) => tab.raw.rows.slice(tab.headerRow).map((r) => at(r, letter));
  const filledRows = (tab) => tab.raw.rows.slice(tab.headerRow).filter((r) => tab.columns.some((c) => text(at(r, c.letter)))).length;
  for (const tab of live.tabs) {
    const kin = listOf(live, tab);
    const enough = kin.reduce((n, t) => n + filledRows(t), 0) >= ENOUGH_ROWS;
    if (tab.thin && enough && !learn.includes(tab)) learn.push(tab);
    tab.enough = enough;
  }
  const learned = learn.map((tab) => [tab, tab.columns.map((c) => learnColumn({ letter: c.letter, name: c.name },
    [tab, ...listOf(live, tab).filter((t) => t !== tab)].flatMap((t) => { const same = twin(t, tab, c); return same ? dataOf(t, same.letter) : []; }), tab.raw.rules[c.letter], live.locale))]);
  for (const [tab, columns] of learned) { tab.columns = columns; tab.thin = !tab.enough; }
  for (const tab of live.tabs) fill(tab);
  live.kin = new Map();
  for (const [tab] of learned) {
    const status = statusColumn(tab.columns);
    const usual = usualState(live, tab);
    if (status && usual) status.usual = usual;
  }
  live.news = learned.length || saved.length !== live.tabs.length || live.tabs.some((t) => saved.find((s) => s.gid === t.gid)?.title !== t.title) ? newsOf(saved, live.tabs) : null;
  live.fresh = keepUses(saved, live.tabs, new Set(learned.map(([tab]) => tab)));
  live.layout = {
    at: live.news ? o.now ?? Date.now() : o.saved?.at ?? 0,
    tabs: live.tabs.map((t) => ({ gid: t.gid, title: t.title, print: t.print, headerRow: t.headerRow, ...(t.thin ? { thin: true } : {}), columns: t.columns })),
  };
  return live;
}

/** A tab's rows as they're used: the visible ones with something in them, the last row in use, the highest number. */
function fill(tab) {
  const { raw } = tab;
  const counter = tab.columns.find((c) => c.kind === "counter") ?? null;
  const box = (c) => c.kind === "choice" && c.options.join() === "TRUE,FALSE";
  // A number, a checkbox or a state filled in down to the bottom beforehand isn't a row in use.
  const counts = tab.columns.filter((c) => c.kind !== "counter" && c.kind !== "choice");
  const solid = counts.length ? counts : tab.columns.filter((c) => !box(c));
  const seen = new Set();
  tab.counter = counter;
  tab.gridRows = raw.gridRows;
  tab.rows = [];
  tab.last = tab.headerRow;
  tab.maxNo = 0;
  raw.rows.forEach((r, i) => {
    const row = i + 1;
    if (row <= tab.headerRow) return;
    const no = counter ? numberOf(at(r, counter.letter)) : null;
    const used = solid.some((c) => text(at(r, c.letter)));
    if (used) tab.last = row;
    if (used && no != null) tab.maxNo = Math.max(tab.maxNo, no);
    if (!used || raw.hiddenRows.has(row)) return;
    const cells = Object.fromEntries(tab.columns.map((c) => [c.name, at(r, c.letter)]));
    // A number used twice names the first row that has it.
    const mine = no != null && !seen.has(no) ? no : null;
    if (no != null) seen.add(no);
    tab.rows.push({ row, no: mine, cells, print: rowPrint(tab, r) });
  });
  delete tab.raw;
  delete tab.enough;
}
const rowPrint = (tab, cells) => hash(tab.columns.map((c) => [c.letter, text(at(cells, c.letter))]).filter(([, v]) => v));

/** A row's address, with what it held when it was read. */
export const refOf = (live, tab, r) => `${live.id}/${tab.gid}/${r.row}/${r.print}`;
export function parseRef(ref) {
  const m = /^([A-Za-z0-9_-]+)\/(\d+)\/(\d+)\/([0-9a-f]{16})$/.exec(String(ref ?? ""));
  return m ? { id: m[1], gid: m[2], row: Number(m[3]), print: m[4] } : null;
}

/** What changed since the saved layout, a sentence each. A sheet with none saved has no news. */
function newsOf(saved, tabs) {
  const out = [];
  if (!saved.length) return out;
  const many = tabs.length > 1;
  for (const t of tabs) {
    const was = saved.find((s) => s.gid === t.gid);
    if (!was) { out.push(`tab ${t.title} is new`); continue; }
    if (was.title !== t.title) out.push(`tab ${was.title} is now called ${t.title}`);
    const here = many ? ` in ${t.title}` : "";
    const key = (c) => fold(c.name) || c.name;
    const gone = was.columns.filter((c) => !t.columns.some((x) => key(x) === key(c)));
    const added = t.columns.filter((c) => !was.columns.some((x) => key(x) === key(c)));
    for (const c of added) {
      const before = gone.findIndex((g) => g.letter === c.letter);
      if (before >= 0) out.push(`column ${gone.splice(before, 1)[0].name} is now called ${c.name}${here}`);
      else out.push(`column ${c.name} is new${here}`);
    }
    for (const c of gone) out.push(`column ${c.name} is gone${here}`);
    for (const c of t.columns) {
      const had = was.columns.find((x) => key(x) === key(c));
      if (had && had.letter !== c.letter) out.push(`${c.name} moved from ${had.letter} to ${c.letter}${here}`);
      if (had?.options && c.options && c.strict && had.options.join("\n") !== c.options.join("\n")) out.push(`${c.name} can now be ${c.options.slice(0, 12).join(", ")}${here}`);
    }
  }
  for (const s of saved) if (!tabs.some((t) => t.gid === s.gid)) out.push(`tab ${s.title} is gone`);
  return out;
}

/** Carries each column's use over by its name, and says which headers have none to carry → [names], each once. */
function keepUses(saved, tabs, learned) {
  const uses = new Map();
  for (const s of saved) for (const c of s.columns ?? []) uses.set(fold(c.name) || c.name, (uses.get(fold(c.name) || c.name) || c.use) ?? "");
  const fresh = new Map();
  for (const t of tabs) {
    if (!learned.has(t)) continue;
    for (const c of t.columns) {
      const key = fold(c.name) || c.name;
      c.use = uses.get(key) ?? "";
      if (!uses.has(key)) fresh.set(key, c.name);
    }
  }
  return [...fresh.values()];
}

/** The names in the header rows alone, for a sheet nobody uses yet → [{ title, headers }]. */
export async function headersOf(client, id) {
  const meta = await client.meta(id);
  const shown = meta.tabs.filter((t) => !t.hidden && t.grid).slice(0, 12);
  if (!shown.length) return [];
  const [grid, tops] = await Promise.all([client.grid(id, shown.map((t) => t.title)), client.values(id, shown.map((t) => `${a1Tab(t.title)}!1:8`))]);
  return shown.map((t, i) => {
    const hidden = grid.get(t.gid)?.hiddenCols ?? [];
    const rows = (tops[i] || []).map((r) => (r || []).map((v, c) => (hidden.includes(colLetter(c)) ? "" : String(v ?? ""))));
    const h = headerRowOf(rows);
    return { title: t.title, headers: h < 0 ? [] : namedColumns(rows[h], hidden).map((c) => c.name) };
  });
}

// ── what the rows say ───────────────────────────────────────────────────

const statesIn = (tab) => { const c = statusColumn(tab.columns); return c ? tab.rows.map((r) => oneLine(r.cells[c.name])).filter(Boolean) : []; };

/** The states finished rows have in a tab's list, folded; null when nothing says. A list split over tabs says it by where
 *  its rows are: states that only one tab has, the ones last in the dropdown; and by a tab named after a state, as long as
 *  it's the only one and new rows don't start with that state. Otherwise words nobody mistakes do. */
export function finishedStates(live, tab) {
  if (!statusColumn(tab.columns)) return null;
  const list = listOf(live, tab);
  // The tab finished rows were moved to may have no dropdown of its own.
  const status = list.map((t) => statusColumn(t.columns)).find((c) => c?.listed) ?? statusColumn(tab.columns);
  const kin = list.map((t) => ({ t, states: new Set(statesIn(t).map(fold)) })).filter((k) => k.states.size);
  const order = (status.options ?? []).map(fold);
  const out = new Set([...kin.flatMap((k) => [...k.states]), ...order].filter(isFinishedWord));
  const named = list.map((t) => fold(t.title)).filter((n) => order.includes(n));
  if (list.length > 1 && named.length === 1 && order.indexOf(named[0]) > 0) out.add(named[0]);
  if (kin.length > 1) {
    // A state typed by hand that isn't in the dropdown has no place in it, and takes none from the others.
    const place = (k) => { const at = [...k.states].map((s) => order.indexOf(s)).filter((n) => n >= 0); return at.reduce((n, x) => n + x, 0) / at.length; };
    const apart = kin.filter((k) => kin.every((o) => o === k || [...k.states].every((s) => !o.states.has(s))));
    const ranked = status.listed ? apart.map((k) => ({ ...k, place: place(k) })).filter((k) => !Number.isNaN(k.place)) : [];
    const lastOne = ranked.length === kin.length ? ranked.reduce((a, b) => (b.place > a.place ? b : a)) : null;
    if (lastOne) for (const s of lastOne.states) out.add(s);
  }
  return out.size ? out : null;
}
const stateOf = (tab, r) => { const c = statusColumn(tab.columns); return c ? oneLine(r.cells[c.name]) : ""; };

/** A tab finished rows were moved to: all of its states are finished ones, and another tab of the list has others. */
export function isArchive(live, tab) {
  const done = finishedStates(live, tab);
  const all = (t) => t.rows.length > 0 && t.rows.every((r) => { const s = stateOf(t, r); return s && done.has(fold(s)); });
  return !!done && all(tab) && listOf(live, tab).some((t) => t !== tab && !all(t));
}

const dateColumns = (tab) => tab.columns.filter((c) => c.kind === "date");
/** The date column a new row's day goes in: the first one nearly every row has. One that's filled in later (a due date, a
 *  day of approval) isn't it. */
export function dayColumn(live, tab) {
  const rows = listOf(live, tab).flatMap((t) => t.rows.map((r) => r.cells));
  return dateColumns(tab).find((c) => !rows.length || rows.filter((cells) => text(cells[c.name])).length >= rows.length * 0.8) ?? null;
}
const dayOf = (live, tab, r) => { const c = dayColumn(live, tab) ?? dateColumns(tab)[0]; const d = c ? readDate(r.cells[c.name], c.dateFormat) : null; return d ? dayCount(d) : null; };

/** Newest first: by number, else by day, else by place. */
export function newestFirst(live, tab, rows = tab.rows) {
  const key = (r) => [r.no ?? -1, dayOf(live, tab, r) ?? -1, r.row];
  return [...rows].sort((a, b) => { const [x, y] = [key(a), key(b)]; return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]; });
}

/** The state new rows start with, from the newest open rows: of the states a good part of them have, the first in the
 *  dropdown. A state no row has says nothing, whatever its place in the list, unless there's no row yet: then it's the
 *  first. "" when unsure. */
function usualState(live, tab) {
  const status = statusColumn(tab.columns);
  if (!status || status.kind !== "choice") return "";
  const done = finishedStates(live, tab) ?? new Set();
  if (status.listed && listOf(live, tab).every((t) => !t.rows.length)) return done.has(fold(status.options[0])) ? "" : status.options[0];
  const open = listOf(live, tab).filter((t) => !isArchive(live, t)).flatMap((t) => newestFirst(live, t).map((r) => ({ no: r.no ?? 0, s: stateOf(t, r) })))
    .filter((x) => x.s && !done.has(fold(x.s))).sort((a, b) => b.no - a.no).slice(0, 8).map((x) => fold(x.s));
  if (open.length < 2) return "";
  const enough = status.options.filter((o) => open.filter((s) => s === fold(o)).length >= Math.max(2, open.length * 0.3));
  if (!enough.length) return "";
  return status.listed ? enough[0] : enough.reduce((a, b) => (open.filter((s) => s === fold(b)).length > open.filter((s) => s === fold(a)).length ? b : a));
}

/** The tab problems are filed in: the one a link named, unless finished rows are kept there; else the one named for the
 *  project; else the first that takes problems. ok: which tabs may be it at all. null when none does. */
export function logTab(live, { gid = null, names = [], ok = () => true } = {}) {
  const logs = live.tabs.filter((t) => isLogTab(t) && ok(t));
  const open = (t) => (t && isArchive(live, t) ? listOf(live, t).find((x) => logs.includes(x) && !isArchive(live, x)) ?? t : t);
  const folded = names.map(fold).filter(Boolean);
  return open(logs.find((t) => t.gid === gid)) ?? open(logs.find((t) => folded.includes(fold(t.title)))) ?? logs.find((t) => !isArchive(live, t)) ?? logs[0] ?? null;
}
/** Problems can be filed in it: it has a column for them, and a state, a number or a day beside it. */
export const isLogTab = (t) => !!problemColumn(t.columns) && (!!statusColumn(t.columns) || t.columns.some((c) => c.kind === "counter" || c.kind === "date"));

/**
 * The rows filing shows Claude: { open: [...], finished: [...] }, each { tab, r, state }, newest first. open: at most max of
 * the rows whose state isn't a finished one; when nothing says which are, the ones of the last days. finished: every other
 * row of the list, any age: when they're more than maxFinished, those that share words with the new messages come first.
 */
export function rowsFor(live, tab, { now = Date.now(), timeZone, max = 40, maxFinished = 80, days = 14, words = "" } = {}) {
  const done = finishedStates(live, tab);
  const today = dayCount(clock(now, timeZone));
  const all = listOf(live, tab).flatMap((t) => newestFirst(live, t).map((r) => ({ tab: t, r, state: stateOf(t, r) })))
    .sort((a, b) => (b.r.no ?? 0) - (a.r.no ?? 0));
  const isOpen = ({ tab: t, r, state }) => {
    if (done) return !(state && done.has(fold(state)));
    const d = dayOf(live, t, r);
    return d != null && today - d <= days && today - d >= -1;
  };
  const openRows = all.filter(isOpen);
  const open = openRows.slice(0, max);
  let finished = all.filter((x) => !open.includes(x));
  if (finished.length > maxFinished) {
    const said = [...wordsOf(words)];
    const shared = (x) => { const has = [...wordsOf(Object.values(x.r.cells).join(" "))]; return said.filter((w) => has.some((h) => alike(w, h))).length; };
    finished = finished.map((x, i) => ({ x, i, n: shared(x) })).sort((a, b) => b.n - a.n || a.i - b.i).slice(0, maxFinished).sort((a, b) => a.i - b.i).map(({ x }) => x);
  }
  return { open, finished };
}
const wordsOf = (s) => new Set(fold(s).split(" ").filter((w) => w.length >= 3 && !/^\d+$|^https?$/.test(w)));
/** Endings don't matter: "price" and "prices", "randevu" and "randevusu" are one word. */
const alike = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** Rows by number, by words (each of them somewhere in the row) or all of a tab, newest first → { rows: [{ ref, tab, no,
 *  cells }], more }. Empty cells are left out. */
export function find(live, { text: words = "", no = null, tab = null, limit = 10 } = {}) {
  const tabs = tab ? [tabNamed(live, tab)] : live.tabs;
  const want = fold(words).split(" ").filter(Boolean);
  const phrase = want.join(" ");
  const n = no == null || text(no) === "" ? null : numberOf(no);
  if (no != null && text(no) !== "" && n == null) throw new SheetError(`"${cut(no, 20)}" isn't a row number.`);
  const hits = [];
  for (const t of tabs) for (const r of newestFirst(live, t)) {
    if (n != null && r.no !== n) continue;
    const all = want.length ? ` ${fold(Object.values(r.cells).join(" "))} ` : "";
    if (want.some((w) => !all.includes(w))) continue;
    hits.push({ whole: want.length > 1 && all.includes(phrase), row: { ref: refOf(live, t, r), tab: t.title, no: r.no, cells: Object.fromEntries(Object.entries(r.cells).filter(([, v]) => text(v))) } });
  }
  const ranked = [...hits.filter((h) => h.whole), ...hits.filter((h) => !h.whole)].map((h) => h.row);
  return { rows: ranked.slice(0, limit), more: Math.max(0, ranked.length - limit) };
}

// ── writing ─────────────────────────────────────────────────────────────

const list = (xs, n = 30) => xs.slice(0, n).join(", ");
export function tabNamed(live, name) {
  const f = fold(name) || text(name);
  const hit = live.tabs.find((t) => (fold(t.title) || t.title) === f);
  if (!hit) throw new SheetError(`"${live.name}" has no tab "${cut(name, 60)}". Its tabs are: ${list(live.tabs.map((t) => t.title))}.`);
  return hit;
}
/** A column by its header, or by the header without what it explains in brackets. */
export function columnNamed(live, tab, name) {
  const f = fold(name) || text(name);
  const hit = tab.columns.find((c) => (fold(c.name) || c.name) === f) ?? (() => {
    const near = tab.columns.filter((c) => (fold(shortName(c.name)) || shortName(c.name)) === f);
    return near.length === 1 ? near[0] : null;
  })();
  if (!hit) throw new SheetError(`"${live.name}" has no column "${cut(name, 60)}". Its columns are: ${list(tab.columns.map((c) => c.name), 40)}.`);
  return hit;
}
const nextNo = (live, tab) => Math.max(0, ...listOf(live, tab).map((t) => t.maxNo)) + 1;
/** What a row says, short: its state and the start of its other cells. */
const says = (tab, cells, only) => (only ?? tab.columns).filter((c) => text(cells[c.name])).slice(0, 6).map((c) => `${c.name}: ${cut(cells[c.name], 80)}`).join("; ") || "nothing";

/**
 * Writes ops in one request → a result per op: { op, gid, tab, row, no, ref, changed: [{ column, from, to }] }. Throws a
 * SheetError, or Google's own error, with nothing written.
 * ops: { op: "add", tab? (its title, else logTab), cells } or { op: "change", ref, cells }; cells by header.
 * o: { now, timeZone, gid, names (logTab's) }
 */
export async function write(client, live, ops, o = {}) {
  if (!live.canEdit) throw readOnly(live);
  const now = o.now ?? Date.now();
  const plans = [];
  const added = new Map(); // tab → rows going in under it
  for (const op of ops) {
    if (op.op === "change") {
      const ref = parseRef(op.ref);
      const tab = ref?.id === live.id ? live.tabs.find((t) => t.gid === ref.gid) : null;
      const r = tab?.rows.find((x) => x.row === ref.row);
      if (!r) throw new SheetError("That row isn't there any more. Look it up again.", { stale: true });
      plans.push({ op, tab, row: r.row, print: ref.print, cells: given(live, tab, op.cells) });
    } else {
      const tab = op.tab ? tabNamed(live, op.tab) : logTab(live, o) ?? (live.tabs.length === 1 ? live.tabs[0] : null);
      if (!tab) throw new SheetError(`Say which tab of "${live.name}" it goes in: ${list(live.tabs.map((t) => t.title))}.`);
      const cells = given(live, tab, op.cells, { add: true });
      if (![...cells.values()].some((c) => c.text)) throw new SheetError("There's nothing to write in the row.");
      const k = added.get(tab) ?? 0;
      added.set(tab, k + 1);
      plans.push({ op, tab, row: tab.last + 1 + k, cells });
    }
  }
  if (!plans.length) return [];
  for (const [tab, k] of added) if (tab.last + k > tab.gridRows) { await client.addRows(live.id, tab.gid, tab.last + k - tab.gridRows + 20); tab.gridRows = tab.last + k + 20; }

  const before = await readRows(client, live.id, plans);
  const data = [];
  const taken = new Map(); // tab's list → the next number
  for (const [i, p] of plans.entries()) {
    const { shown, typed, header } = before[i];
    if (!sameHeader(p.tab, header)) throw new SheetError("The sheet's columns moved just now, so nothing was written.", { again: true });
    if (p.print) {
      if (rowPrint(p.tab, shown) !== p.print) {
        const cells = Object.fromEntries(p.tab.columns.map((c) => [c.name, at(shown, c.letter)]));
        throw new SheetError(`That row changed since it was looked up, so nothing was written. It now says ${says(p.tab, cells, [...p.cells.keys(), ...p.tab.columns.filter((c) => !p.cells.has(c))])}.`, { stale: true });
      }
    } else autofill(live, p, { shown, typed, now, timeZone: o.timeZone, taken });
    p.changed = [];
    for (const [c, v] of p.cells) {
      const from = at(shown, c.letter);
      if (text(from) === v.text) continue;
      if (at(typed, c.letter).startsWith("=")) throw new SheetError(`${c.name} is worked out by a formula, so it can't be written over.`, { formula: c.name });
      p.changed.push({ column: c.name, from: p.print ? from : "", to: v.text });
      data.push({ range: `${a1Tab(p.tab.title)}!${c.letter}${p.row}`, values: [[v.typed]] });
    }
  }
  if (data.length) {
    try { await client.write(live.id, data); } catch (e) { await landed(client, live.id, plans, before, e); }
  }
  // Written: from here nothing may fail. The cells are read once more for how they show, which is what an undo compares.
  const after = data.length ? await readRows(client, live.id, plans).catch(() => null) : before;
  return plans.map((p, i) => {
    const row = after?.[i].shown;
    if (row) for (const c of p.changed) c.to = at(row, p.tab.columns.find((x) => x.name === c.column).letter);
    const no = (row && p.tab.counter ? numberOf(at(row, p.tab.counter.letter)) : null) ?? p.no ?? p.tab.rows.find((r) => r.row === p.row)?.no ?? null;
    return { op: p.op.op, gid: p.tab.gid, tab: p.tab.title, row: p.row, no, ref: row ? `${live.id}/${p.tab.gid}/${p.row}/${rowPrint(p.tab, row)}` : null, changed: p.changed };
  });
}

/** The cells asked for, by column; an unknown header, a wrong option or a date nobody can read is an error. */
function given(live, tab, cells, { add = false } = {}) {
  const out = new Map();
  for (const [name, value] of Object.entries(cells ?? {})) {
    const column = columnNamed(live, tab, name);
    if (add && column.kind === "counter") continue;
    const cell = cellFor(column, value);
    if (cell.error) throw new SheetError(cell.error);
    out.set(column, cell);
  }
  return out;
}

/** Fills a new row's number, day and state in when nobody gave them. A cell that has something waiting in it (a number, a
 *  state or a formula put there beforehand) keeps it. */
function autofill(live, p, { shown, typed, now, timeZone, taken }) {
  const { tab, cells } = p;
  const waiting = (c) => { const v = text(at(shown, c.letter)); return /^false$/i.test(v) ? "" : v; };
  const formula = (c) => at(typed, c.letter).startsWith("=");
  for (const c of tab.columns) {
    if (!waiting(c) || formula(c) || c.kind === "counter" || c.kind === "choice") continue;
    throw new SheetError(`Someone just wrote in the next free row of ${tab.title}, so nothing was written.`, { again: true });
  }
  if (tab.counter) {
    const kin = listOf(live, tab)[0];
    const own = numberOf(waiting(tab.counter));
    p.no = own ?? taken.get(kin) ?? nextNo(live, tab);
    taken.set(kin, Math.max(p.no + 1, taken.get(kin) ?? 0));
    if (own == null && !formula(tab.counter)) cells.set(tab.counter, { text: String(p.no), typed: p.no });
    if (formula(tab.counter) && own == null) p.no = null;
  }
  const day = dayColumn(live, tab);
  if (day && !cells.get(day)?.text) {
    if (formula(day)) cells.delete(day);
    else { const t = dateText(clock(now, timeZone), day.dateFormat); cells.set(day, { text: t, typed: t }); }
  }
  const status = statusColumn(tab.columns);
  if (status?.usual && !cells.get(status)?.text) {
    if (waiting(status) || formula(status)) cells.delete(status);
    else cells.set(status, cellFor(status, status.usual));
  }
}

const sameHeader = (tab, header) => tab.columns.every((c) => { const v = oneLine(at(header, c.letter)); return v === c.name || `${v} (${c.letter})` === c.name; });

/** Each plan's row and its tab's header row, as shown and as typed in. */
async function readRows(client, id, plans) {
  const ranges = plans.flatMap((p) => {
    const lastCol = p.tab.columns.reduce((a, c) => (colIndex(c.letter) > colIndex(a) ? c.letter : a), "A");
    return [p.tab.headerRow, p.row].map((n) => `${a1Tab(p.tab.title)}!A${n}:${lastCol}${n}`);
  });
  const [shown, typed] = await Promise.all([client.values(id, ranges), client.values(id, ranges, { formulas: true })]);
  return plans.map((_, i) => ({ header: shown[i * 2]?.[0] ?? [], shown: shown[i * 2 + 1]?.[0] ?? [], typed: typed[i * 2 + 1]?.[0] ?? [] }));
}

/** A write Google didn't confirm: returns when the cells hold it, throws the error when they hold what they did before, and
 *  says it isn't known when they can't be read. A refusal (4xx) wrote nothing. */
async function landed(client, id, plans, before, error) {
  if (error?.status >= 400 && error.status < 500) throw error;
  let now;
  try { now = await readRows(client, id, plans); } catch { throw new SheetError("Google Sheets didn't answer in time, so the change may be in the sheet or not.", { unsure: true, cause: error }); }
  const touched = plans.flatMap((p, i) => p.changed.map((c) => { const { letter } = p.tab.columns.find((x) => x.name === c.column); return { was: text(at(before[i].shown, letter)), is: text(at(now[i].shown, letter)), to: text(c.to) }; }));
  if (touched.some((t) => t.is === t.to || t.is !== t.was)) return;
  throw error;
}

/**
 * Takes back what one line of the change log did → { gid, tab, row, no, changed }. A change's cells get their old words
 * back, an added row is emptied. Only when the cells still hold what was written; an added row also mustn't have got
 * anything since. entry: { gid, row, no, op, changed }.
 */
export async function undo(client, live, entry) {
  if (!live.canEdit) throw readOnly(live);
  const tab = live.tabs.find((t) => t.gid === String(entry.gid));
  if (!tab) throw new SheetError("The tab that was changed isn't there any more, so nothing was taken back.");
  const cols = entry.changed.map((c) => ({ ...c, column: columnNamed(live, tab, c.column) }));
  const holds = (r) => cols.every((c) => text(r.cells[c.column.name]) === text(c.to));
  // The row may have moved: its number finds it.
  const r = tab.rows.find((x) => x.row === entry.row && holds(x)) ?? tab.rows.find((x) => entry.no != null && x.no === entry.no) ?? tab.rows.find((x) => x.row === entry.row);
  if (!r) throw new SheetError("That row isn't there any more, so nothing was taken back.");
  const added = entry.op === "add";
  const more = added ? tab.columns.filter((c) => text(r.cells[c.name]) && !/^false$/i.test(text(r.cells[c.name])) && !cols.some((x) => x.column === c)) : [];
  if (!holds(r) || more.length) throw new SheetError(`Someone changed ${r.no != null ? `No ${r.no}` : "that row"} since, so nothing was taken back. It now says ${says(tab, r.cells, more.length ? more : cols.map((c) => c.column))}.`);
  const plan = { tab, row: r.row, print: r.print, changed: cols.map((c) => ({ column: c.column.name, from: r.cells[c.column.name], to: added ? "" : c.from })) };
  const [{ shown, typed, header }] = await readRows(client, live.id, [plan]);
  if (!sameHeader(tab, header) || rowPrint(tab, shown) !== r.print) throw new SheetError("The row changed just now, so nothing was taken back.", { again: true });
  if (cols.some((c) => at(typed, c.column.letter).startsWith("="))) throw new SheetError("A formula is in that row now, so nothing was taken back.");
  const range = (c) => `${a1Tab(tab.title)}!${c.column.letter}${r.row}`;
  try {
    if (added) await client.clear(live.id, cols.map(range));
    else await client.write(live.id, cols.map((c) => ({ range: range(c), values: [[back(c.column, c.from)]] })));
  } catch (e) { await landed(client, live.id, [plan], [{ shown }], e); }
  return { gid: tab.gid, tab: tab.title, row: r.row, no: r.no, changed: plan.changed };
}
// What a cell showed goes back as it would be typed; what no longer fits its column (an option that's gone) goes back as text.
function back(column, was) {
  const cell = column.kind === "counter" ? { typed: was } : cellFor(column, was);
  return cell.error ? `'${was}` : cell.typed;
}

// ── in words ────────────────────────────────────────────────────────────

/** A tab's columns for a prompt, a line each: name, kind, options, what new rows start with, use. */
export function columnLines(columns) {
  return columns.map((c) => {
    const kind = c.kind === "choice" ? `${c.strict ? "one of" : "like"}: ${c.options.join(", ")}` : c.kind === "date" ? `date, ${c.dateFormat}` : c.kind === "counter" ? "running number" : c.kind;
    return `- ${c.name} (${kind}${c.usual ? `; new rows start with ${c.usual}` : ""})${c.use ? `: ${c.use}` : ""}`;
  }).join("\n");
}

/** A row's own link: its tab, on the row. */
export function rowUrl(id, tab, row) {
  const base = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/edit#gid=${tab.gid}`;
  if (!row || !tab.columns.length) return base;
  return `${base}&range=${spanOf(tab, row)}`;
}
/** The cells a row spans, "B14:K14". */
export function spanOf(tab, row) {
  const letters = tab.columns.map((c) => c.letter).sort((a, b) => colIndex(a) - colIndex(b));
  return `${letters[0]}${row}:${letters.at(-1)}${row}`;
}
