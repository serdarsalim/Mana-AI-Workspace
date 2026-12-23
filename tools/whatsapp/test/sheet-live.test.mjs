import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { backlog, fakeSheets, priceList } from "./fake-sheet.mjs";
import { SheetError, columnLines, find, finishedStates, headersOf, isArchive, logTab, open, parseRef, rowUrl, rowsFor, undo, write } from "../lib/sheet-live.mjs";

const ID = "backlog1";
const NOW = Date.UTC(2026, 11, 3, 6, 0); // 3 December, 14:00 in Singapore
const O = { now: NOW, timeZone: "Asia/Singapore", gid: "1328" };
const world = (book = backlog()) => fakeSheets({ [ID]: book, prices: priceList() });
const says = (re) => (e) => { assert.ok(e instanceof SheetError, e.stack); assert.match(e.message, re); return true; };
const rowNo = (live, no) => find(live, { no }).rows[0];

test("what a sheet is made of: headers on one line, kinds, options, the finished tab, and nothing hidden", async () => {
  const w = world();
  const live = await open(w, ID, { now: NOW });
  assert.deepEqual(live.tabs.map((t) => t.title), ["Quote portal", "Approved"]);
  assert.deepEqual(live.tabs[0].columns.map((c) => [c.letter, c.name, c.kind]), [
    ["B", "Date (filled in automatically)", "date"], ["C", "Reported by", "choice"], ["D", "Problem", "text"], ["E", "Link", "link"],
    ["F", "Status", "choice"], ["G", "Answer", "text"], ["H", "No", "counter"],
  ]);
  const [date, who, , , status] = live.tabs[0].columns;
  assert.equal(who.strict, undefined, "guessed from the names in it: a new name is fine");
  assert.equal(date.dateFormat, "dd.mm.yyyy", "a typed word among the dates changes nothing");
  assert.deepEqual(status.options, ["New", "Pending", "In review", "Approved"]);
  assert.equal(status.usual, "Pending", "New is in the list, but no row has it");
  assert.deepEqual([...finishedStates(live, live.tabs[0])], ["approved"]);
  assert.deepEqual(live.tabs.map((t) => isArchive(live, t)), [false, true]);
  assert.ok(!JSON.stringify(live).includes("900123"), "the hidden tab");
  assert.ok(!/Internal cost|"900"/.test(JSON.stringify(live)), "the hidden column");
  assert.ok(!w.asked.some((r) => r.includes("People")), "the hidden tab was never asked for");
  assert.match(columnLines(live.tabs[0].columns), /^- Status \(one of: New, Pending, In review, Approved; new rows start with Pending\)$/m);
});

test("a state typed by hand that isn't in the dropdown, or a finished row not moved yet, doesn't make the finished ones open", async () => {
  const states = (book) => open(world(book), ID, { now: NOW }).then((live) => [[...finishedStates(live, live.tabs[0]) ?? []], live.tabs[0].columns.find((c) => c.name === "Status").usual, rowsFor(live, live.tabs[0], { now: NOW }).open.length]);
  const typed = backlog();
  typed.tabs[0].rows[3][5] = "Sorted";
  assert.deepEqual(await states(typed), [["approved"], "Pending", 4]);
  const waiting = backlog();
  waiting.tabs[0].rows[3][5] = "Approved";
  assert.deepEqual(await states(waiting), [["approved"], "Pending", 3], "the tab is named after the state");
  const empty = backlog();
  for (const t of empty.tabs) t.rows.length = 1;
  assert.deepEqual(await states(empty), [["approved"], "New", 0], "no row yet: the first in the dropdown");
  // A tab per state: which of them are finished, the names alone don't say.
  const board = backlog();
  board.tabs[0].title = "In review";
  board.tabs[0].rows[3][5] = "Approved";
  assert.deepEqual((await states(board))[0], []);
});

test("the tab a link names by its gid is found under whatever name it has now; a finished tab isn't filed in", async () => {
  const book = backlog();
  book.tabs[0].title = "Renamed since";
  const live = await open(world(book), ID, { now: NOW });
  assert.equal(logTab(live, { gid: "1328" }).title, "Renamed since");
  assert.equal(logTab(live, { gid: "77" }).title, "Renamed since", "a link to the finished rows");
  assert.equal(logTab(live, { gid: "5555" }).title, "Renamed since", "a gid that's gone");
  assert.equal(logTab(live, { names: ["renamed  SINCE"] }).title, "Renamed since");
  assert.equal(logTab(await open(world(), "prices", {})), null, "a price list takes no problems");
});

test("a header row under a title, two columns of one name, a column with no name", async () => {
  const w = world({ name: "Ops", locale: "de_DE", tabs: [{ gid: "0", title: "Q1", rows: [["Ops, all requests"], [], ["Nr", "Wunsch", "Notiz", "", "Notiz"], ["1", "Neuer Drucker", "a", "x", "b"], ["2", "Licht im Flur", "", "", ""]] }] });
  const live = await open(w, ID, { now: NOW });
  assert.equal(live.tabs[0].headerRow, 3);
  assert.deepEqual(live.tabs[0].columns.map((c) => [c.letter, c.name, c.kind]), [["A", "Nr", "counter"], ["B", "Wunsch", "text"], ["C", "Notiz", "text"], ["E", "Notiz (E)", "text"]]);
  assert.deepEqual(find(live, { no: 1 }).rows[0].cells, { Nr: "1", Wunsch: "Neuer Drucker", Notiz: "a", "Notiz (E)": "b" });
  assert.deepEqual(await headersOf(w, ID), [{ title: "Q1", headers: ["Nr", "Wunsch", "Notiz", "Notiz (E)"] }]);
});

test("find: by number in any tab, by words whatever their case and accents, newest first, hidden rows never", async () => {
  const book = backlog();
  book.tabs[0].hiddenRows = [3];
  const live = await open(world(book), ID, { now: NOW });
  assert.deepEqual(find(live, { no: "#10" }).rows.map((r) => [r.tab, r.no]), [["Approved", 10]]);
  assert.deepEqual(find(live, { text: "THE dana" }).rows.map((r) => r.no), [11, 8]);
  assert.deepEqual(find(live, { tab: "approved" }).rows.map((r) => r.no), [10, 7]);
  assert.deepEqual(find(live, { no: 9 }).rows, [], "a hidden row");
  assert.deepEqual([find(live, { limit: 2 }).rows.length, find(live, { limit: 2 }).more], [2, 3]);
  assert.throws(() => find(live, { tab: "People" }), says(/has no tab "People"\. Its tabs are: Quote portal, Approved\./));
  const ref = parseRef(rowNo(live, 8).ref);
  assert.deepEqual([ref.id, ref.gid, ref.row], [ID, "1328", 2]);
});

test("add: under the last row, in the right columns, the number over both tabs, the day, the usual state", async () => {
  const w = world();
  const live = await open(w, ID, { now: NOW });
  const [r] = await write(w, live, [{ op: "add", cells: { problem: "=SUM is shown instead of a price", "reported by": "Dana" } }], O);
  assert.deepEqual([r.tab, r.row, r.no], ["Quote portal", 6, 13]);
  assert.deepEqual(w.rows(ID, "Quote portal")[5], ["", "03.12.2026", "Dana", "=SUM is shown instead of a price", "", "Pending", "", "13"]);
  assert.equal(w.tab(ID, "Quote portal").rows[5][3], "=SUM is shown instead of a price", "text, not a formula");
  assert.deepEqual(r.changed.find((c) => c.column === "Problem"), { column: "Problem", from: "", to: "=SUM is shown instead of a price" });
  assert.equal(rowUrl(ID, logTab(live, O), r.row), `https://docs.google.com/spreadsheets/d/${ID}/edit#gid=1328&range=B6:H6`);
  // The number counts a hidden row's and an emptied tab's.
  const moved = backlog();
  moved.tabs[1].rows.push(...moved.tabs[0].rows.splice(1).map((x) => x.map((c, i) => (i === 5 ? "Approved" : c))));
  moved.tabs[1].hiddenRows = [7];
  const m = world(moved);
  const [first] = await write(m, await open(m, ID, { now: NOW }), [{ op: "add", tab: "Quote portal", cells: { Problem: "First in an empty tab" } }], O);
  assert.deepEqual([first.row, first.no, m.rows(ID, "Quote portal")[1][1]], [2, 13, "03.12.2026"]);
});

test("add: words for a cell are checked, an unknown header names the real ones, and nothing goes in", async () => {
  const w = world();
  const live = await open(w, ID, { now: NOW });
  const add = (cells) => write(w, live, [{ op: "add", cells }], O);
  await assert.rejects(add({ Problem: "x", Priority: "high" }), says(/no column "Priority"\. Its columns are: Date \(filled in automatically\), Reported by, Problem, Link, Status, Answer, No\./));
  await assert.rejects(add({ Problem: "x", Status: "Done" }), says(/^Status can be New, Pending, In review, Approved, not "Done"\.$/));
  await assert.rejects(add({ Problem: "x", Date: "31.02.2026" }), says(/is a date, written like 03\.12\.2026/));
  await assert.rejects(add({ Answer: " " }), says(/nothing to write/));
  await assert.rejects(add({ "Internal cost": "5" }), says(/no column "Internal cost"/));
  assert.equal(w.writes, 0);
  await write(w, live, [{ op: "add", cells: { Problem: "Call +44 7700 900123", Date: "2026-12-01", Status: "in REVIEW", Answer: "10/12" } }], O);
  assert.deepEqual(w.rows(ID, "Quote portal")[5], ["", "01.12.2026", "", "Call +44 7700 900123", "", "In review", "10/12", "13"]);
});

test("two rows and a change go in together; a number waiting in the next row is that row's", async () => {
  const w = world();
  const live = await open(w, ID, { now: NOW });
  const out = await write(w, live, [{ op: "add", cells: { Problem: "One" } }, { op: "change", ref: rowNo(live, 9).ref, cells: { Status: "In review" } }, { op: "add", cells: { Problem: "Two" } }], O);
  assert.deepEqual(out.map((r) => [r.op, r.row, r.no]), [["add", 6, 13], ["change", 3, 9], ["add", 7, 14]]);
  assert.equal(w.writes, 1, "one request");
  const book = backlog();
  book.tabs[0].rows.push(["", "", "", "", "", "Pending", "", "13"], ["", "", "", "", "", "Pending", "", "14"]);
  const pre = world(book);
  const [r] = await write(pre, await open(pre, ID, { now: NOW }), [{ op: "add", cells: { Problem: "Numbered beforehand" } }], O);
  assert.deepEqual([r.row, r.no, r.changed.map((c) => c.column)], [6, 13, ["Problem", "Date (filled in automatically)"]]);
});

test("change: only the cells that change, and what they said before", async () => {
  const w = world();
  const live = await open(w, ID, { now: NOW });
  const [r] = await write(w, live, [{ op: "change", ref: rowNo(live, 8).ref, cells: { Status: "Approved", Problem: "The total is wrong when a discount is set" } }], O);
  assert.deepEqual([r.no, r.tab, r.changed], [8, "Quote portal", [{ column: "Status", from: "Pending", to: "Approved" }]]);
  // Its new ref is good for the next change; the old one isn't.
  const again = await open(w, ID, { now: NOW });
  await assert.rejects(write(w, again, [{ op: "change", ref: rowNo(live, 8).ref, cells: { Answer: "Yes" } }], O), says(/changed since it was looked up, so nothing was written\. It now says .*Status: Approved/));
  assert.equal((await write(w, again, [{ op: "change", ref: r.ref, cells: { Answer: "Yes" } }], O))[0].changed[0].to, "Yes");
  await assert.rejects(write(w, again, [{ op: "change", ref: r.ref, cells: { No: "99" } }], O), says(/row's own number/));
});

test("no cell is written over that changed under Mana, that holds a formula, or in a row someone just began", async () => {
  const w = world();
  const live = await open(w, ID, { now: NOW });
  const tab = w.tab(ID, "Quote portal");
  w.before = () => { tab.rows[1][6] = "Looking at it"; };
  await assert.rejects(write(w, live, [{ op: "change", ref: rowNo(live, 8).ref, cells: { Answer: "Done" } }], O), says(/It now says Answer: Looking at it/));
  tab.rows[2][6] = { f: "=B3", v: "24.11.2026" };
  const second = await open(w, ID, { now: NOW });
  await assert.rejects(write(w, second, [{ op: "change", ref: rowNo(second, 9).ref, cells: { Answer: "Done" } }], O), says(/^Answer is worked out by a formula/));
  w.before = () => { tab.rows.push(["", "", "", "Someone is typing"]); };
  await assert.rejects(write(w, second, [{ op: "add", cells: { Problem: "x" } }], O), (e) => { assert.equal(e.again, true); return says(/Someone just wrote in the next free row/)(e); });
  w.before = () => { for (const r of tab.rows) r.splice(1, 0, ""); };
  await assert.rejects(write(w, second, [{ op: "change", ref: rowNo(second, 9).ref, cells: { Status: "Approved" } }], O), says(/columns moved just now/));
  assert.equal(w.writes, 0);
});

test("a sheet shared to read can't be written, and one that's full gets rows at its end", async () => {
  const w = world();
  await assert.rejects(write(w, await open(w, "prices", { canEdit: false }), [{ op: "add", cells: { Item: "Sofa" } }], O), says(/^Mana can only read "Price list 2027"/));
  w.tab(ID, "Quote portal").gridRows = 5;
  const [r] = await write(w, await open(w, ID, { now: NOW }), [{ op: "add", cells: { Problem: "One more" } }], O);
  assert.deepEqual([r.row, w.tab(ID, "Quote portal").gridRows], [6, 26]);
});

test("a write Google didn't confirm: the cells say whether it went in", async () => {
  const w = world();
  const live = await open(w, ID, { now: NOW });
  w.fail = "late";
  assert.equal((await write(w, live, [{ op: "add", cells: { Problem: "Went in all the same" } }], O))[0].no, 13);
  w.fail = "down";
  await assert.rejects(write(w, await open(w, ID, { now: NOW }), [{ op: "add", cells: { Problem: "Didn't" } }], O), /HTTP 503/);
  w.fail = "refused";
  await assert.rejects(write(w, await open(w, ID, { now: NOW }), [{ op: "add", cells: { Problem: "Didn't" } }], O), /HTTP 403/);
  assert.equal(w.rows(ID, "Quote portal").length, 6);
  const last = await open(w, ID, { now: NOW });
  w.fail = "late and gone";
  await assert.rejects(write(w, last, [{ op: "add", cells: { Problem: "Nobody knows" } }], O), (e) => { assert.equal(e.unsure, true); return says(/may be in the sheet or not/)(e); });
});

test("undo: a change's old words come back, an added row is emptied and stays, and nobody else's words are touched", async () => {
  const w = world();
  const entry = (r) => ({ op: r.op, gid: r.gid, row: r.row, no: r.no, changed: r.changed });
  let live = await open(w, ID, { now: NOW });
  const before = w.rows(ID, "Quote portal");
  const [change] = await write(w, live, [{ op: "change", ref: rowNo(live, 9).ref, cells: { Status: "Approved", Date: "2026-11-25" } }], O);
  live = await open(w, ID, { now: NOW });
  const back = await undo(w, live, entry(change));
  assert.deepEqual(back.changed, [{ column: "Status", from: "Approved", to: "Pending" }, { column: "Date (filled in automatically)", from: "25.11.2026", to: "24.11.2026" }]);
  assert.deepEqual(w.rows(ID, "Quote portal"), before);
  const [add] = await write(w, await open(w, ID, { now: NOW }), [{ op: "add", cells: { Problem: "By mistake" } }], O);
  // A row above it came in: the number finds it.
  w.tab(ID, "Quote portal").rows.splice(1, 0, ["", "01.11.2026", "Ben", "Older", "", "Pending", "", "1"]);
  await undo(w, await open(w, ID, { now: NOW }), entry(add));
  assert.deepEqual([w.rows(ID, "Quote portal")[6], w.tab(ID, "Quote portal").rows.length], [[], 7]);
  const [other] = await write(w, await open(w, ID, { now: NOW }), [{ op: "add", cells: { Problem: "Kept" } }], O);
  w.tab(ID, "Quote portal").rows[other.row - 1][6] = "Working on it";
  await assert.rejects(undo(w, await open(w, ID, { now: NOW }), entry(other)), says(/^Someone changed No 13 since, so nothing was taken back\. It now says Answer: Working on it\.$/));
});

test("the saved layout is used while the sheet is the same, and worked out again when it isn't", async () => {
  const w = world();
  const first = await open(w, ID, { now: NOW });
  assert.deepEqual(first.fresh.length, 7, "every header is new");
  first.layout.tabs[0].columns[2].use = "what goes wrong";
  const same = await open(w, ID, { saved: first.layout, now: NOW + 1 });
  assert.deepEqual([same.news, same.fresh, same.layout.at], [null, [], NOW]);
  assert.equal(same.tabs[0].columns[2].use, "what goes wrong");
  // Rows come and go without a word.
  w.tab(ID, "Quote portal").rows.push(["", "03.12.2026", "Ben", "New", "", "Pending", "", "13"]);
  assert.equal((await open(w, ID, { saved: first.layout })).news, null);
  const tab = w.tab(ID, "Quote portal");
  for (const [i, r] of tab.rows.entries()) { r.splice(4, 0, i ? "" : "Owner"); r[4 - 2] = i ? r[2] : "Who"; }
  tab.title = "Portal";
  tab.rules = { G: { type: "ONE_OF_LIST", values: ["Pending", "Approved", "Parked"] } };
  tab.hiddenCols = ["J"];
  const next = await open(w, ID, { saved: first.layout, now: NOW + 2 });
  assert.deepEqual(next.news, ["tab Quote portal is now called Portal", "column Reported by is now called Who in Portal", "column Owner is new in Portal", "Link moved from E to F in Portal",
    "Status moved from F to G in Portal", "Status can now be Pending, Approved, Parked in Portal", "Answer moved from G to H in Portal", "No moved from H to I in Portal"]);
  assert.deepEqual([next.fresh, next.layout.at], [["Who", "Owner"], NOW + 2]);
  assert.equal(next.tabs[0].columns.find((c) => c.name === "Problem").use, "what goes wrong", "its use stays");
});

test("a layout learned from a few rows is worked out again once there are enough", async () => {
  const book = { name: "New list", tabs: [{ gid: "0", title: "Requests", rows: [["Request", "Status", "Date"]] }] };
  const w = world(book);
  const empty = await open(w, ID, { now: NOW });
  assert.deepEqual(empty.tabs[0].columns.map((c) => c.kind), ["text", "text", "date"]);
  for (let i = 0; i < 6; i++) book.tabs[0].rows.push([`Request ${i} with some words`, i % 2 ? "Open" : "Done", "03.12.2026"]);
  const full = await open(w, ID, { saved: empty.layout, now: NOW });
  assert.deepEqual([full.tabs[0].columns[1].kind, full.tabs[0].columns[1].options, full.news, full.fresh], ["choice", ["Done", "Open"], [], []]);
  assert.equal((await open(w, ID, { saved: full.layout })).news, null);
});

test("the rows filing shows: open ones, and finished ones of any age, by shared words when there are many", async () => {
  const live = await open(world(), ID, { now: NOW });
  const r = rowsFor(live, live.tabs[0], { now: NOW, timeZone: "Asia/Singapore" });
  assert.deepEqual([r.open.map((x) => x.r.no), r.finished.map((x) => [x.r.no, x.state])], [[12, 11, 9, 8], [[10, "Approved"], [7, "Approved"]]]);
  const few = rowsFor(live, live.tabs[0], { now: NOW, timeZone: "Asia/Singapore", maxFinished: 1, words: "the price has no vat on it" });
  assert.deepEqual(few.finished.map((x) => x.r.no), [7]);
  // No state column: the last two weeks count as open.
  const w = world({ name: "Notes", tabs: [{ gid: "0", title: "Bugs", rows: [["No", "Date", "Problem"], ["1", "01.10.2026", "Old"], ["2", "30.11.2026", "Recent"]] }] });
  const plain = await open(w, ID, { now: NOW });
  const p = rowsFor(plain, plain.tabs[0], { now: NOW, timeZone: "Asia/Singapore" });
  assert.deepEqual([p.open.map((x) => x.r.no), p.finished.map((x) => x.r.no)], [[2], [1]]);
});
