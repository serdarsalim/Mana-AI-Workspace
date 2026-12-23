import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backlog, fakeSheets, priceList } from "./fake-sheet.mjs";
import { link } from "../lib/sheet-links.mjs";
import { UNDO_MS, changeLog, sheetDoor, sheetWhy, takeUses, usesPrompt } from "../lib/sheet-door.mjs";
import { open } from "../lib/sheet-live.mjs";

const PORTAL = { account: "owner", name: "Quote portal" };
const OPS = { account: "owner", name: "Ops" };

// The backlog and the price list are the portal's; Ops has a sheet of its own.
async function world() {
  const dir = mkdtempSync(join(tmpdir(), "wa-door-"));
  const w = { dir, file: join(dir, "sheet-changes.jsonl"), now: Date.UTC(2026, 11, 3, 6), logs: [], saves: 0, asked: 0, uses: "{}",
    client: fakeSheets({ backlog: backlog(), prices: priceList(), theirs: { name: "Ops list", tabs: [{ gid: "3", title: "Ops", rows: [["No", "Task", "Status"], ["1", "Order chairs for the office", "Open"]] }] } }) };
  const doc = { version: 1, sheets: Object.fromEntries((await w.client.listShared()).map((s) => [s.id, { name: s.name, canEdit: s.canEdit, tabs: [], chats: [], projects: [], maybe: [], no: [] }])) };
  link(doc, "backlog", PORTAL, { gid: "1328", how: "settings", why: "it was set up for the chat", now: 1 });
  link(doc, "prices", PORTAL, { how: "linked", why: "a link to it was sent in the chat", now: 2 });
  link(doc, "theirs", OPS, { how: "linked", why: "a link to it was sent in the chat", now: 3 });
  Object.assign(w, { doc, changes: changeLog(w.file) });
  w.door = sheetDoor({
    client: () => w.client, doc: () => doc, save: () => { w.saves++; }, changes: w.changes, now: () => w.now, timeZone: "Asia/Singapore", log: (l) => w.logs.push(l),
    rooms: () => [PORTAL, OPS].map((r) => ({ ...r, group: true, trusted: true, project: "", context: "", links: [] })), ask: async () => { w.asked++; return { answer: w.uses }; },
  });
  // The first look settles what each is good for.
  for (const id of Object.keys(doc.sheets)) await w.door.read(id, { learn: "wait" });
  w.run = (room, body) => w.door.run(room, body);
  w.lines = () => readFileSync(w.file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  w.done = () => rmSync(dir, { recursive: true, force: true });
  return w;
}
const says = (re) => (e) => { assert.match(sheetWhy(e), re); return true; };

test("look: the chat's sheets with their columns and nothing of the sheet's own bookkeeping; rows when asked for", async () => {
  const w = await world();
  try {
    const all = await w.run(PORTAL, { op: "look" });
    assert.deepEqual(all.sheets.map((s) => [s.name, s.canEdit, s.job, s.tabs.map((t) => [t.title, t.rowCount])]), [
      ["Quote portal backlog", true, "log", [["Quote portal", 4], ["Approved", 2]]], ["Price list 2027", false, "reference", [["Prices", 3]]],
    ]);
    assert.deepEqual(all.sheets[0].tabs[0].columns[4], { name: "Status", kind: "choice", options: ["New", "Pending", "In review", "Approved"], strict: true, usual: "Pending", use: "" });
    assert.equal("rows" in all, false);
    const chair = await w.run(PORTAL, { op: "look", find: "chair" });
    assert.deepEqual(chair.rows.map((r) => [r.sheet, r.tab, r.cells]), [["Price list 2027", "Prices", { Item: "Chair", Description: "Grey", Price: "£95.00" }]]);
    assert.equal((await w.run(PORTAL, { op: "look", tab: "Quote portal", limit: 2 })).more, 2);
    w.client.tab("backlog", "Quote portal").rows[1][3] = "x".repeat(500);
    assert.match((await w.run(PORTAL, { op: "look", no: 8 })).rows[0].cells.Problem, /^x{300} \[cut here, 500 characters in all\]$/);
    await assert.rejects(w.run(PORTAL, { op: "look", sheet: "Ops list" }), says(/This chat has no sheet "Ops list"\. It has: Quote portal backlog, Price list 2027\./));
    await assert.rejects(w.run({ account: "owner", name: "Dana" }, { op: "look" }), says(/^This chat has no sheet\.$/));
    await assert.rejects(w.run(null, { op: "look" }), says(/^This chat has no sheet\.$/));
    await assert.rejects(async () => w.run(PORTAL, { op: "constructor" }), says(/op must be/));
  } finally { w.done(); }
});

test("add, change, undo: what the chat hears, the log's lines, and never another chat's row", async () => {
  const w = await world();
  try {
    const added = await w.run(PORTAL, { op: "add", cells: { Problem: "The search is slow" }, by: "Dana", from: ["m1"], id: "theirs", chat: "Ops" });
    assert.deepEqual([added.sheet, added.tab, added.no, added.link], ["Quote portal backlog", "Quote portal", 13, "https://docs.google.com/spreadsheets/d/backlog/edit#gid=1328&range=B6:H6"]);
    assert.equal(statSync(w.file).mode & 0o777, 0o600);
    assert.deepEqual((({ changed: _c, key: _k, ...l }) => l)(w.lines()[0]), { at: w.now, chat: "Quote portal", id: "backlog", gid: "1328", tab: "Quote portal", row: 6, no: 13, op: "add", by: "Dana", from: ["m1"] });
    // The same request from someone who didn't hear the answer.
    assert.equal((await w.run(PORTAL, { op: "add", cells: { Problem: "The search is slow" }, by: "Dana", from: ["m1"] })).no, 13);
    assert.equal(w.client.rows("backlog", "Quote portal").length, 6);
    const [row] = (await w.run(PORTAL, { op: "look", no: 9 })).rows;
    const changed = await w.run(PORTAL, { op: "change", ref: row.ref, cells: { Status: "in review" }, by: "Ben", from: ["m2"] });
    assert.deepEqual(changed.changed, [{ column: "Status", from: "Pending", to: "In review" }]);
    const [theirs] = (await w.run(OPS, { op: "look", no: 1 })).rows;
    await assert.rejects(w.run(PORTAL, { op: "change", ref: theirs.ref, cells: { Status: "Done" } }), says(/^That row isn't in a sheet of this chat\.$/));
    await assert.rejects(w.run(OPS, { op: "undo" }), says(/nothing to take back/));
    // Undo goes back one at a time: the change, then the row.
    assert.deepEqual((await w.run(PORTAL, { op: "undo", by: "Dana", from: ["m3"] })).changed, [{ column: "Status", from: "In review", to: "Pending" }]);
    assert.equal((await w.run(PORTAL, { op: "undo", by: "Dana", from: ["m4"] })).no, 13);
    assert.deepEqual(w.client.rows("backlog", "Quote portal")[5], []);
    await assert.rejects(w.run(PORTAL, { op: "undo" }), says(/nothing to take back/));
    assert.deepEqual([...w.door.handled(PORTAL)], ["m1", "m2", "m3", "m4"]);
    const seen = w.door.view(PORTAL);
    assert.deepEqual(seen.changes.map((c) => [c.op, c.no, c.by]), [["undo", 13, "Dana"], ["undo", 9, "Dana"], ["change", 9, "Ben"], ["add", 13, "Dana"]]);
    assert.deepEqual(seen.sheets.map((s) => [s.id, s.gid, s.job, s.how, s.url]), [["backlog", "1328", "log", "settings", "https://docs.google.com/spreadsheets/d/backlog/edit#gid=1328"], ["prices", null, "reference", "linked", "https://docs.google.com/spreadsheets/d/prices/edit"]]);
    // The log is read back after a restart.
    assert.equal(changeLog(w.file).lines().length, 4);
  } finally { w.done(); }
});

test("what's older than a day, or was filed by Mana itself, isn't taken back on request", async () => {
  const w = await world();
  try {
    await w.run(PORTAL, { op: "add", cells: { Problem: "Yesterday's" }, by: "Dana", from: ["m1"] });
    const { live, results } = await w.door.change("backlog", () => [{ op: "add", cells: { Problem: "Filed" } }], { gid: "1328" });
    w.door.filed(PORTAL, "backlog", live, results, [{ by: "Maya", from: ["m9"] }]);
    assert.equal(w.lines()[1].filed, true);
    assert.ok(!w.door.handled(PORTAL).has("m9"), "a filed message went through filing already");
    assert.equal((await w.run(PORTAL, { op: "undo" })).no, 13, "the one asked for, not the one filed after it");
    w.now += UNDO_MS + 1;
    await assert.rejects(w.run(PORTAL, { op: "undo" }), says(/in the last day/));
  } finally { w.done(); }
});

test("one write at a time per sheet: two at once get two rows and two numbers", async () => {
  const w = await world();
  try {
    const many = await Promise.all(["a", "b", "c"].map((x) => w.run(PORTAL, { op: "add", cells: { Problem: `Problem ${x}` }, by: "Dana", from: [x] })));
    assert.deepEqual(many.map((r) => r.no), [13, 14, 15]);
    assert.deepEqual(w.client.rows("backlog", "Quote portal").slice(5).map((r) => r[3]), ["Problem a", "Problem b", "Problem c"]);
    // Someone types into the next row just before the write: it goes under theirs.
    w.client.before = () => w.client.tab("backlog", "Quote portal").rows.push(["", "", "Ben", "By hand", "", "", "", "16"]);
    const r = await w.run(PORTAL, { op: "add", cells: { Problem: "After it" }, by: "Dana", from: ["d"] });
    assert.deepEqual([r.no, w.client.rows("backlog", "Quote portal")[9][3]], [17, "After it"]);
  } finally { w.done(); }
});

test("a sheet that changed: said in the log, and what a new column is for is asked once", async () => {
  const w = await world();
  try {
    const tab = w.client.tab("backlog", "Quote portal");
    tab.rows[0][7] = "Ticket";
    w.uses = JSON.stringify({ columns: { ticket: "the ticket's number in the help desk", Nobody: "x" } });
    const asked = w.asked;
    await w.door.read("backlog", { learn: "wait" });
    assert.ok(w.logs.includes("sheets: Quote portal backlog: column No is now called Ticket in Quote portal"));
    assert.equal(w.doc.sheets.backlog.layout.tabs[0].columns.at(-1).use, "the ticket's number in the help desk");
    await w.door.read("backlog", { learn: "wait" });
    assert.equal(w.asked, asked + 1);
    tab.rows[0][7] = "Help desk no";
    w.uses = "sorry";
    const live = await w.door.read("backlog", { learn: "wait" });
    assert.equal(live.tabs[0].columns.at(-1).use, "", "it couldn't say: the name does");
  } finally { w.done(); }
});

test("the question about the columns: headers and three rows, each list once", async () => {
  const live = await open(fakeSheets({ b: backlog() }), "b", {});
  const p = usesPrompt(live);
  assert.match(p, /^Columns: "Date \(filled in automatically\)", "Reported by", "Problem", "Link", "Status", "Answer", "No"$/m);
  assert.equal(p.match(/^Columns:/gm).length, 1);
  assert.equal(p.match(/ \| Problem: /g).length, 3);
  assert.equal(takeUses(live, '{"columns":{"PROBLEM":"what goes wrong"}}'), 2, "in both tabs");
});

test("why it didn't work, for a person", async () => {
  const w = await world();
  try {
    w.client.fail = "refused";
    await assert.rejects(w.run(PORTAL, { op: "add", cells: { Problem: "x" }, from: ["z"] }), says(/^Mana can only read "Quote portal backlog", so it can't write in it\.$/));
    await assert.rejects(w.run(PORTAL, { op: "add", sheet: "price list 2027", cells: { Item: "Sofa" } }), says(/can only read "Price list 2027"/));
    // Gone or down: no id, no range, and the address to share it with is the owner's to hear, not the chat's.
    const { meta } = w.client;
    for (const [status, words] of [[404, /^Mana can't open "Quote portal backlog" any more\.$/], [503, /^Google Sheets isn't answering right now\.$/]]) {
      w.client.meta = async (id) => { if (id !== "backlog") return meta(id); throw Object.assign(new Error(`sheets GET 1AbC/values/X!B:K: HTTP ${status} {"error":{}}`), { status }); };
      await assert.rejects(w.run(PORTAL, { op: "look", sheet: "Quote portal backlog" }), says(words));
    }
    w.client = null;
    await assert.rejects(w.run(PORTAL, { op: "look" }), says(/^Mana can't open Google Sheets: its Google key is missing or can't be read\.$/));
  } finally { w.done(); }
});
