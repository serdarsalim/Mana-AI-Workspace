// The sheet's rows, read before Claude sorts a thread and again just before writing (lib/pipeline.mjs): which column
// is which, the running numbers, the open and recent rows Claude sees, and the plan for what a triage writes. An
// issue that goes on updates its row (its No and row stay; the new messages' gist joins the problem, new links join
// the link, the steps are refreshed); only a new problem gets a new row and the next No.
//
// Which column is which: the sheet block's columns when it gives them (lib/sheet-config.mjs), else the tab's header
// row, by the header names (ROLE_WORDS: English, Turkish and German). The roles are the ones groups.json's columns
// always had: date, business, who, problem, link, status, no (the running number) and claude (Claude's steps) are
// written; sonuc (the team's answer) and decision (the owner's; a column named after the owner, ME_KEY, counts) are only read, as Claude's context. A header that
// names none of them stays empty in a new row. Without a problem column nothing can be filed, and the triage fails
// with a sentence saying so.
//
// Pure functions, plus readSheet, which takes the sheets client (lib/sheets.mjs) or a fake.
import { a1Tab } from "./sheet-config.mjs";
import { ME_KEY } from "./owner.mjs";
import { CONTEXT_ROWS, RECENT_DAYS, appendRange, cellText, colIndex, colLetter, rowFor } from "./triage.mjs";

/** How far down the tab its header row may sit (a title row above it is fine). */
export const HEADER_ROWS = 5;

// Header names per role, folded as fold() folds a header. Tried whole first, then as words of a longer header
// ("Çözüm adımları (Claude)" is claude by its word claude).
export const ROLE_WORDS = {
  no: ["no", "nr", "#", "number", "num", "numara", "sira", "sira no", "id", "nummer", "ticket"],
  date: ["date", "tarih", "datum", "day", "gun", "when", "created", "fecha"],
  status: ["status", "durum", "state", "stand", "stato", "estado"],
  claude: ["claude", "steps", "cozum adimlari", "cozum", "resolution", "resolution steps", "solution", "fix", "losung", "next steps", "oneri", "adimlar"],
  sonuc: ["sonuc", "result", "outcome", "answer", "cevap", "yanit", "ergebnis", "teams answer", "team answer"],
  decision: ["decision", "karar", "entscheidung", ...(ME_KEY ? [ME_KEY] : [])],
  problem: ["problem", "sorun", "issue", "description", "aciklama", "beschreibung", "bug", "request", "talep", "konu", "topic", "details", "detay"],
  link: ["link", "links", "ornek", "example", "examples", "url", "kayit", "record", "beispiel", "hubspot"],
  business: ["business", "isletme", "sirket", "company", "firma", "brand", "marka", "unternehmen", "kurum"],
  who: ["who", "reporter", "kim", "bildiren", "reported by", "from", "by", "gonderen", "melder", "name", "isim", "ad", "person", "kisi"],
};
// The order roles pick their header in: the specific ones first, so "Sonuç" isn't taken for an answer to a problem.
const ROLE_ORDER = ["no", "date", "status", "claude", "sonuc", "decision", "problem", "link", "business", "who"];

/** A header folded for matching: lower case, no accents (ı is i), words split on anything but letters, digits and #. */
export function fold(s) {
  return String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ı/g, "i").toLowerCase()
    .replace(/[^a-z0-9#]+/g, " ").trim();
}

/** The roles in a header row: { columns: { role: letter }, headers } (headers: the row's names by letter). A header
 *  names one role at most; a role takes the first header that names it whole, else the first with its word in it. */
export function rolesFromHeaders(row) {
  const names = (Array.isArray(row) ? row : []).map((v) => fold(v));
  const taken = new Set();
  const columns = {};
  const pick = (role, hit) => {
    const i = names.findIndex((h, at) => h && !taken.has(at) && hit(h));
    if (i < 0) return;
    taken.add(i);
    columns[role] = colLetter(i);
  };
  for (const role of ROLE_ORDER) pick(role, (h) => ROLE_WORDS[role].includes(h));
  for (const role of ROLE_ORDER) {
    if (columns[role]) continue;
    pick(role, (h) => ROLE_WORDS[role].some((w) => ` ${h} `.includes(` ${w} `)));
  }
  const headers = {};
  (Array.isArray(row) ? row : []).forEach((v, i) => { if (String(v ?? "").trim()) headers[colLetter(i)] = String(v).trim(); });
  return { columns, headers };
}

/** The first row of a range the Sheets API says it wrote, 14 for "Issues!B14:K15"; null when there is none. */
export function rowOfRange(range) {
  const m = /!\$?[A-Za-z]{1,3}\$?(\d+)(?::\$?[A-Za-z]{1,3}\$?\d+)?$/.exec(String(range ?? ""));
  return m ? Number(m[1]) : null;
}

/** A running number in a cell: 14, "14", "#14"; null otherwise. */
export function numberOf(v) {
  const m = /^\s*#?(\d{1,9})\s*$/.exec(String(v ?? ""));
  return m ? Number(m[1]) : null;
}

/** The tab as Mana reads it: { columns, first, last (the letters it spans), rows: [{ row, no, cells: { role: text } }],
 *  maxNo }. rows holds the numbered rows only, the ones an update can name. values: the Sheets API's answer for the
 *  range read, its first row being the sheet's row 1, from column offset (0 is A). headerAt: the header row's index
 *  in values, -1 when the columns came from the sheet block (then any row without a number is passed over). */
export function snapshotOf(values, columns, offset = 0, headerAt = -1) {
  const idx = Object.values(columns).map(colIndex);
  const at = (row, role) => {
    if (!columns[role]) return "";
    const v = row[colIndex(columns[role]) - offset];
    return v == null ? "" : String(v);
  };
  const rows = [];
  const seen = new Set();
  let maxNo = 0;
  (Array.isArray(values) ? values : []).forEach((row, i) => {
    if (i <= headerAt || !Array.isArray(row)) return;
    const no = columns.no ? numberOf(at(row, "no")) : null;
    if (no == null) return;
    if (no > maxNo) maxNo = no;
    if (seen.has(no)) return; // a number twice: the first row has it
    seen.add(no);
    rows.push({ row: i + 1, no, cells: Object.fromEntries(Object.keys(columns).map((k) => [k, at(row, k)])) });
  });
  return { columns, first: idx.length ? colLetter(Math.min(...idx)) : "", last: idx.length ? colLetter(Math.max(...idx)) : "", rows, maxNo };
}

/** Reads the tab: the columns the sheet block gives, from the first to the last; else the whole tab, its header row
 *  saying which column is which. The header row is the one among the first HEADER_ROWS that names a problem column
 *  and the most roles, so a title row above it, or a row of data that happens to hold a word like "request", isn't
 *  taken for it. s: sheetOf(chat) (lib/sheet-config.mjs). Throws a sentence when no row names a problem column. */
export async function readSheet(client, s) {
  if (s.columns) {
    const idx = Object.values(s.columns).map(colIndex);
    const first = Math.min(...idx);
    const values = await client.read(s.id, `${a1Tab(s.tab)}!${colLetter(first)}:${colLetter(Math.max(...idx))}`);
    return snapshotOf(values, s.columns, first);
  }
  const values = await client.read(s.id, a1Tab(s.tab));
  let best = null;
  for (let i = 0; i < Math.min(HEADER_ROWS, values.length); i++) {
    const { columns } = rolesFromHeaders(values[i]);
    if (columns.problem && (!best || Object.keys(columns).length > Object.keys(best.columns).length)) best = { i, columns };
  }
  if (best) return { ...snapshotOf(values, best.columns, 0, best.i), headerRow: best.i + 1 };
  const first = (values.find((r) => Array.isArray(r) && r.some((v) => String(v ?? "").trim())) || []).map((v) => String(v ?? "").trim()).filter(Boolean);
  throw new Error(`the ${s.tab} tab has no header row Mana can read a problem column from${first.length ? ` (it starts ${first.slice(0, 8).join(", ")})` : " (it's empty)"}; name the columns in the knowledge base's sheet block, like "columns": { "problem": "E" }`);
}

// The day a date cell names, as a day count (UTC days since 1970), read in the order the sheet's dateFormat puts
// day, month and year in ("07.12.2026" with dd.mm.yyyy); a cell starting with a four-digit year reads as year,
// month, day whatever the format. null when it isn't a date.
export function dayOf(value, format = "yyyy-mm-dd") {
  const m = /(\d{1,4})\D+(\d{1,2})\D+(\d{1,4})/.exec(String(value ?? ""));
  if (!m) return null;
  let order = ["yyyy", "mm", "dd"].map((t) => [t, String(format).toLowerCase().indexOf(t)]).filter(([, at]) => at >= 0).sort((a, b) => a[1] - b[1]).map(([t]) => t);
  if (m[1].length === 4) order = ["yyyy", "mm", "dd"];
  else if (order.length !== 3) order = ["dd", "mm", "yyyy"];
  const v = Object.fromEntries(order.map((t, i) => [t, Number(m[i + 1])]));
  const year = v.yyyy < 100 ? 2000 + v.yyyy : v.yyyy;
  if (!(v.mm >= 1 && v.mm <= 12 && v.dd >= 1 && v.dd <= 31 && year >= 1970 && year < 3000)) return null;
  return Math.floor(Date.UTC(year, v.mm - 1, v.dd) / 86_400_000);
}

/** Today as a day count, on the chat's clock. */
export function today(now, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return Math.floor(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) / 86_400_000);
}

const same = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

/** The rows Claude sees: the open ones (status is the sheet's newStatus) and the others dated in the last
 *  RECENT_DAYS, newest first up to CONTEXT_ROWS, then in number order. The sheet keeps no date for when a row was
 *  closed, so a closed row counts as recent by the date it was filed. None without a running-number column: an
 *  update needs a number to name. */
export function contextRows(snap, s, { now, timeZone }) {
  if (!snap?.columns?.no) return [];
  const day = today(now, timeZone);
  const canOpen = !!(s.newStatus && snap.columns.status);
  const open = [];
  const recent = [];
  for (const r of snap.rows) {
    if (canOpen && same(r.cells.status, s.newStatus)) { open.push(r); continue; }
    const d = dayOf(r.cells.date, s.dateFormat);
    if (d != null && day - d <= RECENT_DAYS && day - d >= -1) recent.push(r);
  }
  const newest = (a, b) => b.no - a.no;
  return [...open.sort(newest), ...recent.sort(newest)].slice(0, CONTEXT_ROWS).sort((a, b) => a.no - b.no);
}

// A line joined to a cell's text, unless the cell holds it already (a retry writes the same update again); with no
// line, the cell as it was.
function withLine(cell, line) {
  const t = String(cell ?? "");
  if (!line || t.includes(line)) return t;
  return t.trimEnd() ? `${t.trimEnd()}\n${line}` : line;
}

/** What a triage writes, from the tab as it is now: items, the issues in Claude's order, each with its no and, for
 *  an update, its row and updated: true; data, the cells the updates change (for the values API's batchUpdate, one
 *  range and value per cell); rows, the new rows to append at range; first and last, the letters a row spans. An
 *  update naming a number the tab doesn't have becomes a new row, its number listed in missing. date: the day the
 *  issues are filed, in the sheet's dateFormat. */
export function planWrites(snap, s, issues, date) {
  const cols = snap.columns;
  const tab = a1Tab(s.tab);
  const byNo = new Map(snap.rows.map((r) => [r.no, r]));
  let next = cols.no ? snap.maxNo + 1 : null;
  const items = [];
  const missing = [];
  const changed = new Map(); // row → its cells as they'll be
  for (const it of issues) {
    const target = it.update != null && cols.no ? byNo.get(it.update) : undefined;
    const { update: _u, ...item } = it;
    if (it.update != null && !target) missing.push(it.update);
    if (!target) {
      items.push(next == null ? { ...item } : { ...item, no: next++ });
      continue;
    }
    const c = changed.get(target.row) ?? { ...target.cells };
    if (cols.problem) c.problem = withLine(c.problem, it.problem ? `${date}: ${it.problem}` : "");
    if (cols.link) {
      const have = new Set(String(c.link ?? "").split(/\s+/).filter(Boolean));
      c.link = withLine(c.link, String(it.link ?? "").split(/\s+/).filter((l) => l && !have.has(l)).join(" "));
    }
    if (cols.claude && it.steps) c.claude = it.steps;
    changed.set(target.row, c);
    items.push({ ...item, no: target.no, row: target.row, updated: true });
  }
  const data = [];
  for (const [row, c] of changed) {
    const was = snap.rows.find((r) => r.row === row).cells;
    for (const role of ["problem", "link", "claude"]) {
      if (cols[role] && String(c[role] ?? "") !== String(was[role] ?? "")) data.push({ range: `${tab}!${cols[role]}${row}`, values: [[cellText(c[role])]] });
    }
  }
  const target = appendRange({ tab: s.tab, columns: cols });
  const fresh = items.filter((it) => !it.updated);
  const rows = fresh.map((it) => rowFor({ columns: cols, newStatus: s.newStatus }, it, date, it.no).slice(target.offset));
  return { items, data, range: target.range, rows, missing, first: snap.first, last: snap.last };
}
