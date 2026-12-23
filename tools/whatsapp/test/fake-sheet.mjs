// Google Sheets in memory, for tests: the client's own calls (lib/sheets.mjs) over tabs kept as arrays of cells. What's
// typed in behaves as in a sheet: a leading apostrophe makes text and doesn't show, "=" makes a formula. A cell is a
// string, or { f: "=…", v: "what it shows" }.
import { colIndex, colLetter } from "../lib/sheets.mjs";

const shown = (c) => (c && typeof c === "object" ? c.v : c ?? "");
const typedIn = (c) => (c && typeof c === "object" ? c.f : c ?? "");
const trimEnd = (row) => { const r = [...row]; while (r.length && (r.at(-1) ?? "") === "") r.pop(); return r; };

/** books: { "<id>": { name, locale?, canEdit?, sharedBy?, sharedAt?, modifiedAt?, tabs: [{ gid, title, hidden?, rows,
 *  hiddenRows?, hiddenCols?, rules?, gridRows?, cols? }] } } */
export function fakeSheets(books) {
  const w = {
    books, email: "claude@example.iam.gserviceaccount.com", asked: [], writes: 0, fail: null, before: null,
    tab: (id, title) => books[id].tabs.find((t) => t.title === title),
    /** What a tab shows, for a test to compare. */
    rows: (id, title) => w.tab(id, title).rows.map((r) => trimEnd(r.map((c) => String(shown(c))))),
  };
  const book = (id) => { const b = books[id]; if (!b) throw Object.assign(new Error(`sheets GET ${id}: HTTP 404 not found`), { status: 404 }); return b; };
  const parse = (id, range) => {
    w.asked.push(range);
    const m = /^'((?:[^']|'')+)'(?:!([A-Z]*)(\d*)(?::([A-Z]*)(\d*))?)?$/.exec(range);
    const title = m?.[1].replace(/''/g, "'");
    const tab = m && book(id).tabs.find((t) => t.title === title);
    if (!tab) throw Object.assign(new Error(`sheets GET ${id}: HTTP 400 Unable to parse range: ${range}`), { status: 400 });
    if (tab.hidden) throw new Error(`a hidden tab was read: ${range}`);
    const [c1, r1, c2, r2] = [m[2], m[3], m[4] ?? m[2], m[5] ?? m[3]];
    return { tab, c1: c1 ? colIndex(c1) : 0, r1: r1 ? Number(r1) : 1, c2: c2 ? colIndex(c2) : Infinity, r2: r2 ? Number(r2) : Infinity };
  };
  const put = (tab, row, col, v) => {
    while (tab.rows.length < row) tab.rows.push([]);
    const r = tab.rows[row - 1];
    while (r.length <= col) r.push("");
    const s = String(v ?? "");
    r[col] = s.startsWith("'") ? s.slice(1) : s.startsWith("=") ? { f: s, v: "#FORMULA" } : s;
  };
  const changing = async (apply) => {
    const { fail } = w;
    w.fail = null;
    if (fail === "refused") throw Object.assign(new Error("sheets POST: HTTP 403 The caller does not have permission"), { status: 403 });
    if (fail === "down") throw Object.assign(new Error("sheets POST: HTTP 503"), { status: 503 });
    await apply();
    w.writes++;
    if (fail === "late") throw new Error("The operation was aborted due to timeout");
    if (fail === "late and gone") { w.gone = true; throw new Error("The operation was aborted due to timeout"); }
  };
  return Object.assign(w, {
    listShared: async () => Object.entries(books).map(([id, b]) => ({ id, name: b.name, canEdit: b.canEdit !== false, sharedBy: b.sharedBy ?? "Alex", sharedAt: b.sharedAt ?? 0, modifiedAt: b.modifiedAt ?? 0 })),
    meta: async (id) => ({ id, name: book(id).name, locale: book(id).locale ?? "tr_TR", tabs: book(id).tabs.map((t) => ({ gid: t.gid, title: t.title, hidden: !!t.hidden, grid: true, rows: t.gridRows ?? 1000, cols: t.cols ?? 26 })) }),
    grid: async (id, titles) => new Map(titles.map((title) => {
      const { tab } = parse(id, `'${title.replace(/'/g, "''")}'`);
      return [tab.gid, { hiddenRows: tab.hiddenRows ?? [], hiddenCols: tab.hiddenCols ?? [], rules: tab.rules ?? {} }];
    })),
    values: async (id, ranges, { formulas = false } = {}) => {
      // before: something a person does in the sheet just before this read.
      if (w.before && ranges.some((r) => /![A-Z]+\d/.test(r))) { const f = w.before; w.before = null; f(); }
      if (w.gone) throw new Error("The operation was aborted due to timeout");
      return ranges.map((range) => {
        const { tab, c1, r1, c2, r2 } = parse(id, range);
        if (r1 > (tab.gridRows ?? 1000)) throw Object.assign(new Error("HTTP 400 exceeds grid limits"), { status: 400 });
        const out = tab.rows.slice(r1 - 1, r2 === Infinity ? undefined : r2).map((r) => trimEnd(r.slice(c1, c2 === Infinity ? undefined : c2 + 1).map((c) => (formulas ? typedIn(c) : String(shown(c))))));
        while (out.length && !out.at(-1).length) out.pop();
        return out;
      });
    },
    write: (id, data) => changing(() => { for (const { range, values } of data) { const { tab, c1, r1 } = parse(id, range); put(tab, r1, c1, values[0][0]); } }),
    clear: (id, ranges) => changing(() => { for (const range of ranges) { const { tab, c1, r1 } = parse(id, range); put(tab, r1, c1, ""); } }),
    addRows: async (id, gid, n) => { const t = book(id).tabs.find((x) => x.gid === gid); t.gridRows = (t.gridRows ?? 1000) + n; },
  });
}

/** A log as teams keep one: column A empty, a header with a line break, one with a trailing space, a renamed tab, finished
 *  rows moved to a second tab with the same headers, and a hidden tab with people's numbers. */
export function backlog(o = {}) {
  const header = ["", "Date\n(filled in automatically)", "Reported by ", "Problem", "Link", "Status", "Answer", "No", "Internal cost"];
  const states = { type: "ONE_OF_LIST", values: ["New", "Pending", "In review", "Approved"] };
  const tab = (gid, title, rows, more = {}) => ({ gid, title, rows: [[...header], ...rows], hiddenCols: ["I"], rules: { F: states }, cols: 26, ...more });
  return {
    name: "Quote portal backlog", locale: "tr_TR",
    tabs: [
      tab("1328", "Quote portal", [
        ["", "20.11.2026", "Dana", "The total is wrong when a discount is set", "", "Pending", "", "8", "900"],
        ["", "24.11.2026", "Ben", "Customers can't pick a delivery day", "https://quotes.example/a", "Pending", "", "9", "120"],
        ["", "28.11.2026", "Dana", "The PDF has the old logo", "", "In review", "New logo is up", "11", "50"],
        ["", "yesterday", "Maya", "Search finds nothing with a space at the end", "", "Pending", "", "12", ""],
      ]),
      tab("77", "Approved", [
        ["", "02.11.2026", "Ben", "Prices show without VAT", "", "Approved", "There is a switch in Settings", "7", "10"],
        ["", "26.11.2026", "Dana", "Logging in takes a minute", "", "Approved", "Fixed, it takes a second", "10", "20"],
      ]),
      { gid: "9", title: "People", hidden: true, rows: [["Name", "Phone"], ["Dana", "+44 7700 900123"]] },
    ],
    ...o,
  };
}
/** A list for looking things up, shared to read. */
export const priceList = () => ({
  name: "Price list 2027", canEdit: false, locale: "en_GB",
  tabs: [{ gid: "0", title: "Prices", rows: [["Item", "Description", "Price"], ["Desk", "Oak, 140 cm", "£420.00"], ["Chair", "Grey", "£95.00"], ["Lamp", "Brass", "£60.00"]] }],
});
export { colLetter };
