import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_THREAD, batchKey, placeAsked, triageReady } from "../lib/pipeline.mjs";
import { PAUSE_MS, canTriage, emptyState, mergeRead, normalizeState } from "../lib/state.mjs";
import { link } from "../lib/sheet-links.mjs";
import { changeLog, sheetDoor } from "../lib/sheet-door.mjs";
import { addLooks } from "../lib/looks.mjs";
import { contextHash } from "../lib/chat-entry.mjs";
import { plainOf } from "../lib/telegram.mjs";
import { triageKey } from "../lib/notices.mjs";
import { backlog, fakeSheets } from "./fake-sheet.mjs";

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 3, 2, 0); // 10:00 in Singapore
const PORTAL = { name: "Quote portal", context: "They write English." };
const OPS = { name: "Ops chat" };
const APPS = [
  { id: 1, name: "Quote portal", about: "Quotes for customers", aliases: [] },
  { id: 2, name: "Booking site", about: "Where rooms are booked", aliases: ["Bookings"] },
  { id: 3, name: "Voice agent", about: "Answers the phone", aliases: [] },
];

/** Another team's log: English states, the problem under another word, no number column. */
const bookings = () => ({ name: "Booking site", locale: "en_GB", tabs: [{ gid: "5", title: "Issues", rules: { D: { type: "ONE_OF_LIST", values: ["Open", "Done"] } }, rows: [
  ["Date", "From", "Issue", "Status"], ["01/12/2026", "Ben", "The calendar shows last year", "Open"], ["02/12/2026", "Dana", "Deposit isn't taken", "Open"], ["13/11/2026", "Ben", "Emails come twice", "Done"],
] }] });

/** The cockpit as dashboard/src/lib/whatsapp-actions.ts keeps it: one task and one note per issue key. */
function fakeCockpit(w) {
  const keys = new Map();
  const answer = (kind, body) => {
    w.cockpitCalls.push({ kind, body });
    if (w.cockpitFail > 0) { w.cockpitFail--; throw Object.assign(new Error("the cockpit didn't answer (ECONNREFUSED)"), { retry: true }); }
    if (w.cockpitFail === "always") throw Object.assign(new Error("the cockpit said 403: only the WhatsApp watcher"), { retry: false });
    const k = `${kind} ${body.key}`;
    const had = keys.get(k);
    if (!had) keys.set(k, kind === "task" ? 500 + keys.size : `note-${keys.size}.md`);
    return kind === "task" ? { ok: true, id: keys.get(k), added: !had } : { ok: true, name: keys.get(k), added: !had, appended: !!had && !!body.section };
  };
  return { task: async (b) => answer("task", b), note: async (b) => answer("note", b) };
}

const issue = (o) => ({ kind: "issue", project: "Quote portal", sure: true, row: "new", state: "", problem: "The export button does nothing", who: "Dana", link: "", cells: {}, task: "", plan: null, ...o });

// answers: what Claude says, one after the other: items, or a function of the prompt, or { error }.
function world({ answers = [], groups = [PORTAL, OPS], books = { backlog: backlog(), bookings: bookings() }, links = true, sheets = true, dry = false, does } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wa-pipe-"));
  const w = { dir, now: T0 + 60 * MIN, calls: [], pings: [], buttons: [], records: [], logs: [], cockpitCalls: [], cockpitFail: 0, waits: [], cards: [], did: [], answers: [...answers], client: fakeSheets(books), groups: groups.map((g) => ({ ...g, ...(does ? { does } : {}) })) };
  const state = emptyState();
  const rooms = () => w.groups.map((g) => ({ account: "owner", name: g.name, group: true, trusted: true, project: g.project ?? "", context: "", links: [], sheet: null }));
  const doc = { version: 1, sheets: Object.fromEntries(Object.entries(books).map(([id, b]) => [id, { name: b.name, canEdit: true, tabs: [], chats: [], projects: [], maybe: [], no: [] }])) };
  if (links) {
    link(doc, "backlog", { account: "owner", name: "Quote portal" }, { gid: "1328", how: "settings", why: "it was set up for the chat", now: 1 });
    doc.sheets.backlog.projects.push({ app: 1, name: "Quote portal", by: "chat", gid: "1328", how: "settings", why: "", job: "log", at: 1 });
    if (doc.sheets.bookings) doc.sheets.bookings.projects.push({ app: 2, name: "Booking site", by: "name", gid: "5", how: "name", why: "", job: "log", at: 1 });
  }
  const changes = changeLog(join(dir, "changes.jsonl"));
  const door = sheetDoor({ client: () => w.client, doc: () => doc, save: () => {}, rooms, changes, knownApps: () => APPS, ask: async () => ({ answer: "{}" }), now: () => w.now, timeZone: "Asia/Singapore", log: (l) => w.logs.push(l) });
  const cockpit = fakeCockpit(w);
  Object.assign(w, { doc, changes, state });
  w.ctx = {
    state, cockpit, noCockpit: "no WA_COCKPIT_SECRET", dry,
    cfg: { claudeBin: "claude", model: "m", capUsd: 0.6, notesCapUsd: 1.2, mcpConfig: "", quietMs: 15 * MIN, cockpitUrl: "https://app.example.com" },
    sorts: (g) => g.paused !== true, room: (g) => rooms().find((r) => r.name === g.name), apps: async () => APPS, door: sheets ? door : null, doc: () => doc, did: () => w.did,
    looks: { add: (g, o) => addLooks(state, g, o, w.now) },
    sleep: async (ms) => { w.waits.push(ms); }, now: () => w.now,
    runTriage: async (opts) => {
      w.calls.push(opts);
      let a = w.answers.length > 1 ? w.answers.shift() : w.answers[0];
      if (typeof a === "function") a = a(opts.prompt);
      return a?.error ? { error: a.error, costUsd: 0.01 } : { answer: typeof a === "string" ? a : JSON.stringify({ items: a ?? [] }), costUsd: 0.02 };
    },
    ping: async (msg) => { w.pings.push(plainOf(msg.html, { bold: "*" })); w.buttons.push(msg.buttons.flat().map((b) => [b.text, b.url])); return { ok: true }; },
    record: (kind, line) => w.records.push({ kind, line }), save: () => {}, log: (l) => w.logs.push(l),
    notices: { post: async (n) => { w.cards.push(n); }, clear: async (p) => { w.cards.push(`clear ${p}`); } }, stopping: () => false,
  };
  /** Messages as the watcher keeps them, read at T0 + minutes. */
  w.read = (chat, ...rows) => { for (const [id, minutes, extra] of rows) mergeRead(state, chat, [{ id, ts: T0 + minutes * MIN, sender: "Dana", text: `text ${id}`, links: [], out: false, ...extra }], T0 + minutes * MIN, { baseline: false }); return w; };
  w.go = (o) => triageReady(w.groups, w.ctx, o);
  w.waiting = () => state.messages.filter((m) => !m.triagedAt).map((m) => m.id);
  w.line = () => w.records.find((r) => r.kind === "triage")?.line;
  w.portal = () => w.client.rows("backlog", "Quote portal");
  w.done = () => rmSync(dir, { recursive: true, force: true });
  return w;
}
const run = (name, o, fn) => test(name, async () => { const w = world(o); try { await fn(w); } finally { w.done(); } });

run("a quiet thread becomes a row in the project's log, a Telegram message and a line", {
  answers: [[issue({ link: "https://quotes.example/b", cells: { Status: "Approved", Answer: "Use the menu", No: "99" } }), { kind: "skip", who: "Ben", reason: "thanks" }]],
}, async (w) => {
  w.read("Quote portal", ["m1", 2], ["m2", 4], ["m3", 11, { sender: "Ben", text: "Thanks" }]);
  const [r] = await w.go();
  assert.equal(r.status, "done");
  assert.equal(w.calls.length, 1);
  assert.match(w.calls[0].prompt, /Quote portal: Quotes for customers/);
  assert.match(w.calls[0].prompt, /They write English\./);
  // Its open rows are shown, newest first, and nothing of the hidden column.
  assert.match(w.calls[0].prompt, /r1 · No 12 · yesterday · Pending · Maya: Search finds nothing/);
  assert.doesNotMatch(w.calls[0].prompt, /Internal cost|900/);
  // Date, who, the first state and the number by code. The team's answer isn't Claude's to write; the state is,
  // since the chat has instructions.
  assert.deepEqual(w.portal().at(-1), ["", "03.12.2026", "Dana", "The export button does nothing", "https://quotes.example/b", "Approved", "", "13"]);
  assert.deepEqual(w.waiting(), []);
  const line = w.line();
  assert.deepEqual([line.key, line.ids, line.sheets, line.range], [batchKey(["m1", "m2", "m3"]), ["m1", "m2", "m3"], [{ id: "backlog", name: "Quote portal backlog", gid: "1328" }], "'Quote portal'!B6:H6"]);
  assert.deepEqual([line.items[0].no, line.items[0].row, line.items[0].sheet, line.items[0].gid, line.items[0].project, "cells" in line.items[0], "url" in line.items[0]], [13, 6, "backlog", "1328", "Quote portal", false, false]);
  assert.deepEqual(w.pings, ["*Dana · Quote portal*: The export button does nothing"]);
  assert.deepEqual(w.buttons[0], [["Sheet", "https://docs.google.com/spreadsheets/d/backlog/edit#gid=1328&range=B6:H6"]]);
  assert.match(w.logs.at(-1), /^triage Quote portal: 3 messages → Quote portal backlog: filed 13, 1 skip\(s\), \$0\.020 on m$/);
  assert.deepEqual(w.changes.lines().map((l) => [l.op, l.no, l.by, l.filed, l.from]), [["add", 13, "Dana", true, ["m1", "m2", "m3"]]]);
});

run("without instructions the state is the sheet's usual one", { groups: [{ name: "Quote portal" }], answers: [[issue({ cells: { Status: "Approved" } })]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  assert.equal(w.portal().at(-1)[5], "Pending");
});

run("an update adds a dated line to its row and a new link, and changes nothing else", { answers: [[issue({ row: "update r3", problem: "Now the whole calendar is empty", who: "Ben", link: "https://quotes.example/a https://quotes.example/c" })]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  assert.match((await w.go(), w.calls[0].prompt), /r3 · No 9 · 24\.11\.2026/);
  assert.deepEqual(w.portal()[2], ["", "24.11.2026", "Ben", "Customers can't pick a delivery day\n03.12.2026: Now the whole calendar is empty", "https://quotes.example/a https://quotes.example/c", "Pending", "", "9", "120"]);
  assert.equal(w.portal().length, 5, "no new row");
  assert.deepEqual([w.line().items[0].no, w.line().items[0].updated], [9, true]);
  assert.match(w.pings[0], /^\*Ben · Quote portal\*, more on #9: Now the whole/);
});

run("somebody says an open one is closed: more on that row, and its state is put to Alex", { answers: [[issue({ row: "update r3", state: "approved", problem: "This one is closed, it doesn't happen any more", who: "Ben" })]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  assert.match(w.calls[0].prompt, /says an open one is solved or no longer needed is an issue too/);
  assert.deepEqual([w.portal().length, w.portal()[2][3], w.portal()[2][5]], [5, "Customers can't pick a delivery day\n03.12.2026: This one is closed, it doesn't happen any more", "Pending"]);
  assert.equal(w.pings[0], "*Ben · Quote portal*, says #9 is done: This one is closed, it doesn't happen any more\nSet it to \"Approved\"? Its status hasn't changed.");
  assert.deepEqual([w.line().items[0].updated, w.line().items[0].closes, w.line().items[0].proposes], [true, true, "Approved"]);
  assert.deepEqual(w.state.looks, {}, "nothing to look into");
});

run("the same ask as a finished row: nothing's written, and Alex gets its answer", { answers: [(prompt) => [issue({ row: `known ${/(r\d+) · No 7 /.exec(prompt)[1]}`, problem: "Can prices be shown without VAT?" })]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  assert.match(w.calls[0].prompt, /No 7 .*Prices show without VAT · Answer: There is a switch in Settings/);
  assert.equal(w.client.writes, 0);
  assert.equal(w.pings[0], "*Dana · Quote portal*: Can prices be shown without VAT?\nAlready answered in #7: There is a switch in Settings");
  assert.match(w.buttons[0][0][1], /gid=77&range=B2:H2$/);
  assert.deepEqual([w.line().items[0].known, w.line().items[0].no, w.line().items[0].sheet, w.line().items[0].gid], [true, 7, "backlog", "77"]);
  assert.deepEqual(Object.values(w.state.looks)[0].issues[0].known, { no: "7", answer: "There is a switch in Settings" });
});

run("a finished one that came back is a new row that names it", { answers: [(prompt) => [issue({ row: `update ${/(r\d+) · No 10 /.exec(prompt)[1]}`, problem: "Logging in is slow again" })]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  assert.equal(w.portal().at(-1)[3], "Logging in is slow again (No 10)");
  assert.match(w.pings[0], /\nCame up before in #10\.$/);
});

run("one chat, three projects: each issue goes to its own", {
  answers: [
    [issue({}), issue({ project: "Booking site", who: "Ben", problem: "Two guests got the same room" }), issue({ project: "Voice agent", problem: "It hangs up", task: "Listen to the call" }), issue({ project: "Booking site", sure: false, problem: "The colours are odd" })],
    (prompt) => (/about Booking site/.test(prompt) ? [{ n: 1, row: "update r1", state: "", problem: "Two guests got the same room today", cells: {} }] : [{ n: 1, row: "new", problem: "", cells: {} }]),
  ],
}, async (w) => {
  w.read("Ops chat", ["m1", 2]);
  const [r] = await w.go();
  assert.equal(r.status, "done");
  // No log of its own: Claude wasn't shown one, so each project's is asked about apart.
  assert.doesNotMatch(w.calls[0].prompt, /Google Sheet/);
  assert.match(w.calls[2].prompt, /reported what follows about Booking site/);
  assert.match(w.calls[2].prompt, /r1 · 02\/12\/2026 · Open · Dana: Deposit isn't taken/);
  assert.equal(w.client.rows("bookings", "Issues")[2][2], "Deposit isn't taken\n03/12/2026: Two guests got the same room today");
  assert.match(w.pings[0], /\*Dana · Ops chat\*, for Quote portal: The export/);
  assert.match(w.pings[0], /for Voice agent: It hangs up\n\+ Task: Listen to the call/);
  assert.match(w.pings[0], /\*Dana · Ops chat\*: The colours are odd\nNot filed\. Which project is it, Booking site\?/);
  assert.deepEqual(w.line().sheets.map((s) => s.id), ["backlog", "bookings"]);
  assert.deepEqual(w.line().items.map((it) => [it.project, it.sheet ?? null, it.no ?? null, !!it.asked]), [["Quote portal", "backlog", 13, false], ["Booking site", "bookings", null, false], ["Voice agent", null, 1, false], ["Booking site", null, null, true]]);
  assert.deepEqual(Object.values(w.state.looks).map((l) => [l.app.name, l.issues.length]), [["Quote portal", 1], ["Booking site", 1], ["Voice agent", 1]]);
});

run("the same again: the row that says it already is left as it is, and Alex hears of it", {
  answers: [[issue({ row: "update r3", problem: "" }), issue({ project: "Booking site", problem: "The deposit isn't taken" })], [{ n: 1, row: "update r1", state: "", problem: "", cells: {} }]],
}, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  assert.equal((await w.go())[0].status, "done");
  assert.equal(w.client.writes, 0);
  assert.deepEqual(w.line().items.map((it) => [it.sheet, it.row, it.updated, "adds" in it]), [["backlog", 3, true, false], ["bookings", 3, true, false]]);
  assert.match(w.pings[0], /more on #9: the same again/);
  assert.match(w.pings[0], /for Booking site, more on an issue: The deposit isn't taken/);
  assert.deepEqual(Object.values(w.state.looks).map((l) => l.app.name), ["Booking site"], "nothing new to look into in the first");
});

run("one that goes on with a row it was shown belongs there, whatever project it was taken for", {
  answers: [[issue({ row: "update r3", sure: false, problem: "Same on the phone" }), issue({ row: "update r1", state: "Pending", project: "Booking site", problem: "Search is still being looked at" })]],
}, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  assert.equal(w.calls.length, 1, "nothing is asked about another sheet");
  assert.deepEqual(w.line().items.map((it) => [it.sheet, it.no, it.updated, !!it.asked, it.project]), [["backlog", 9, true, false, "Quote portal"], ["backlog", 12, true, false, "Booking site"]]);
  assert.match(w.portal()[2][3], /\n03\.12\.2026: Same on the phone$/);
  assert.deepEqual([w.line().items[1].already, w.line().items[1].proposes], [true, undefined]);
  assert.doesNotMatch(w.pings[0], /Set it to|status hasn't changed/, "it has that state already");
});

run("a project Claude makes up is nobody's: nothing is written and Alex is asked", { answers: [[issue({ project: "Payroll", task: "Pay Ben" })]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  assert.equal(w.client.writes, 0);
  assert.deepEqual([w.cockpitCalls.length, w.line().sheet, w.line().items[0].asked], [0, false, true]);
  assert.match(w.pings[0], /Not filed\. Which project is it\?/);
});

/** What the page sends for the first issue Mana asked about. */
const place = (w, to, chat = 0) => {
  const line = w.line();
  const items = line.items.filter((it) => it.kind === "issue");
  const index = items.findIndex((it) => it.asked);
  const messages = w.state.messages.filter((m) => line.ids.includes(m.id));
  return placeAsked(w.groups[chat], { key: line.key, ids: line.ids, messages, index, item: items[index], to }, w.ctx);
};
const UNSURE = [[issue({}), issue({ project: "Payroll", problem: "Ben wasn't paid", who: "Ben", task: "Pay Ben" })], [{ n: 1, row: "new", state: "", problem: "", cells: { Status: "Open" } }]];

run("one Mana wasn't sure about goes where Alex says, with its task and its look, and is his to say once", { answers: UNSURE }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  assert.deepEqual([w.line().items[1].asked, w.cockpitCalls.length, w.pings.length], [true, 0, 1]);
  const out = await place(w, { app: "2" });
  assert.match(w.calls[1].prompt, /Booking site/);
  assert.deepEqual(w.client.rows("bookings", "Issues").at(-1).slice(1, 3), ["Ben", "Ben wasn't paid"]);
  assert.deepEqual([out.placed, out.key, out.items[0].project, out.items[0].sheet, !!out.items[0].asked, out.sheets.map((s) => s.id)], [1, w.line().key, "Booking site", "bookings", false, ["bookings"]]);
  assert.deepEqual(w.cockpitCalls.map((c) => [c.kind, c.body.title ?? c.body.text]).map(([k, t]) => [k, /Pay Ben/.test(JSON.stringify(t) ?? "")]), [["task", true]]);
  assert.deepEqual(Object.values(w.state.looks).map((l) => [l.app.name, l.of ?? null]), [["Quote portal", null], ["Booking site", 1]]);
  assert.deepEqual([w.pings.length, Object.keys(w.state.answers)], [1, []], "he said it himself, so nobody tells him");
});

run("Alex says it goes nowhere: nothing is written, asked or made", { answers: UNSURE }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  const writes = w.client.writes;
  const out = await place(w, null);
  assert.deepEqual([out.items[0].kind, out.placed, out.sheet, w.client.writes - writes, w.calls.length, w.cockpitCalls.length], ["skip", 1, false, 0, 1, 0]);
});

run("into a sheet no project has, and into a project without one", { answers: UNSURE }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  w.doc.sheets.bookings.projects = [];
  await assert.rejects(place(w, { sheet: "bookings" }), /no tab for problems/);
  link(w.doc, "bookings", { account: "owner", name: "Ops chat" }, { gid: "5", how: "settings", why: "it was set up for the chat", now: 1 });
  await w.ctx.door.read("bookings", { learn: "wait" });
  assert.deepEqual((({ project, sheet }) => [project, sheet])((await place(w, { sheet: "bookings" })).items[0]), [null, "bookings"]);
  const noted = await place(w, { app: 3 });
  assert.deepEqual([noted.items[0].project, noted.items[0].noted, noted.items[0].no, noted.sheet], ["Voice agent", true, 1, false]);
  await assert.rejects(place(w, { app: 9 }), /isn't on Mana's list/);
});

run("filing one fails halfway: the next try finishes it, asks Claude nothing new and adds no second row", { answers: UNSURE }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  const rows = () => w.client.rows("bookings", "Issues").length;
  const before = rows();
  w.ctx.record = () => { throw new Error("disk full"); };
  await assert.rejects(place(w, { app: 2 }), /disk full/);
  assert.equal(rows(), before + 1);
  w.ctx.record = (kind, line) => w.records.push({ kind, line });
  const asked = w.calls.length;
  const out = await place(w, { app: 2 });
  assert.equal(w.calls.length, asked);
  assert.deepEqual([rows(), out.items[0].sheet], [before + 1, "bookings"], "the row of the first try");
});

run("two sheets, one of them down: the first keeps its row, the retry writes only the other", {
  answers: [[issue({}), issue({ project: "Booking site", problem: "Two guests got the same room" })], [{ n: 1, row: "new", problem: "", cells: {} }]],
}, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  const { write } = w.client;
  w.client.write = async (id, data) => { if (id === "bookings") throw Object.assign(new Error("sheets POST: HTTP 503"), { status: 503 }); return write(id, data); };
  assert.equal((await w.go())[0].status, "failed");
  assert.deepEqual([w.portal().length, w.waiting()], [6, ["m1"]]);
  assert.equal(w.pings.length, 0);
  w.client.write = write;
  // A message that came meanwhile is the next batch: the kept answer doesn't cover it.
  w.read("Quote portal", ["m2", 30]);
  w.now += 60 * MIN;
  const [r] = await w.go();
  assert.deepEqual([r.status, r.cached, w.calls.length], ["done", true, 2]);
  assert.equal(w.portal().length, 6, "not filed twice");
  assert.equal(w.client.rows("bookings", "Issues").length, 5);
  assert.deepEqual(w.line().ids, ["m1"]);
  assert.deepEqual(w.waiting(), ["m2"]);
});

for (const [how, fail] of [["the write went in and its answer was lost", "late and gone"], ["Google refused it", "refused"]]) {
  run(`never twice: ${how}`, { answers: [[issue({}), issue({ problem: "The logo is cut off", who: "Ben" })]] }, async (w) => {
    w.read("Quote portal", ["m1", 2]);
    w.client.fail = fail;
    assert.equal((await w.go())[0].status, "failed");
    w.client.gone = false;
    // Someone adds a row of their own in between.
    w.client.tab("backlog", "Quote portal").rows.push(["", "03.12.2026", "Maya", "Printing is slow", "", "Pending", "", "20", ""]);
    w.now += 60 * MIN;
    const [r] = await w.go();
    assert.deepEqual([r.status, w.calls.length], ["done", 1]);
    const said = w.portal().map((x) => x[3]);
    assert.equal(said.filter((x) => x === "The export button does nothing").length, 1);
    assert.equal(said.filter((x) => x === "The logo is cut off").length, 1);
    assert.deepEqual(w.line().items.map((it) => it.no), fail === "refused" ? [21, 22] : [13, 14]);
  });
}

run("an update isn't doubled by a retry either", { answers: [[issue({ row: "update r3", problem: "Still no delivery day" })]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  w.client.fail = "late and gone";
  await w.go();
  w.client.gone = false;
  w.now += 60 * MIN;
  assert.equal((await w.go())[0].status, "done");
  assert.equal(w.portal()[2][3], "Customers can't pick a delivery day\n03.12.2026: Still no delivery day");
});

run("a row moved to the other tab since Claude read it is found by its number", { answers: [(prompt) => {
  assert.match(prompt, /r3 · No 9 /);
  return [issue({ row: "update r3", problem: "Still no delivery day" })];
}] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  const { runTriage } = w.ctx;
  w.ctx.runTriage = async (o) => { const r = await runTriage(o); const t = w.client.tab("backlog", "Quote portal"); const [row] = t.rows.splice(2, 1); w.client.tab("backlog", "Approved").rows.push(row); return r; };
  await w.go();
  assert.match(w.client.rows("backlog", "Approved").at(-1)[3], /Still no delivery day$/);
  assert.equal(w.line().items[0].gid, "77");
});

run("what doesn't fit its column is left out; the issue is filed", { answers: [[issue({ cells: { Status: "Very bad", "Room": "12" } })]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  assert.equal(w.portal().at(-1)[5], "Pending");
  assert.match(w.logs.join("\n"), /left out while filing: "?Status"?/);
  assert.match(w.logs.join("\n"), /has no column "Room"/);
});

run("a cell with a formula in it is left alone, the rest of the update goes in", { answers: [[issue({ row: "update r3", problem: "Still no delivery day", link: "https://quotes.example/z" })]] }, async (w) => {
  w.client.tab("backlog", "Quote portal").rows[2][4] = { f: "=HYPERLINK(\"https://quotes.example/a\")", v: "https://quotes.example/a" };
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  assert.match(w.portal()[2][3], /Still no delivery day$/);
  assert.equal(w.client.tab("backlog", "Quote portal").rows[2][4].v, "https://quotes.example/a");
});

run("a sheet Mana can't read fails the thread before Claude is paid", { answers: [[issue({})]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  w.client.meta = async () => { throw Object.assign(new Error("sheets GET meta: HTTP 403 The caller does not have permission"), { status: 403 }); };
  const [r] = await w.go();
  assert.deepEqual([r.status, r.step, w.calls.length, w.waiting()], ["failed", "sheet", 0, ["m1"]]);
});

run("a tab renamed between two threads: its rows go on in it", { answers: [[issue({})]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  w.client.tab("backlog", "Quote portal").title = "Requests 2027";
  w.client.asked.length = 0;
  w.now += 60 * MIN;
  w.read("Quote portal", ["m2", 62]);
  assert.equal((await w.go())[0].status, "done");
  assert.deepEqual([w.client.rows("backlog", "Requests 2027").length, w.records.at(-1).line.range], [7, "'Requests 2027'!B7:H7"]);
  assert.ok(!w.client.asked.some((r) => r.startsWith("'Quote portal'")));
});

run("what Alex reads of a sheet that fails is a sentence; Google's words are in the log", { answers: [[issue({})]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  w.client.meta = async () => { throw Object.assign(new Error('sheets GET 1AbC/values/Old%20tab!B:K: HTTP 404 {"error":{"code":404,"message":"Requested entity was not found."}}'), { status: 404 }); };
  for (let i = 0; i < 3; i++) { await w.go(); w.now += PAUSE_MS + MIN; }
  const words = `Mana can't open "Quote portal backlog" any more. Share it again with claude@example.iam.gserviceaccount.com.`;
  assert.equal(w.state.failures["Quote portal"].says, words);
  assert.deepEqual([w.pings, w.cards.map((c) => c.title)], [[`What came in on Quote portal isn't filed yet. ${words}`], [`What came in on Quote portal isn't filed yet. ${words}`]]);
  assert.ok(w.logs.some((l) => l.includes("HTTP 404") && l.includes("Old%20tab")));
});

const RAW = 'sheet: sheets GET 1AbC/values/Old%20tab!B:K: HTTP 400 {"error":{"code":400,"message":"Unable to parse range: Old tab!B:K"}}';
const stuck = (w, more = {}) => { Object.assign(w.state, normalizeState({ ...w.state, failures: { "Quote portal": { count: 31, nextAt: w.now + 50 * MIN, error: RAW, at: w.now - 10 * MIN, notified: true } }, ...more })); };

run("a batch stuck on an older version's error clears itself on the first run: nothing to file, nothing failing, nothing waiting", { answers: [[{ kind: "skip", who: "Dana", reason: "only an answer" }]] }, async (w) => {
  w.read("Quote portal", ["m1", 2, { out: true, sender: "Alex", text: "It's live now" }], ["m2", 3, { text: "hi, that's fine" }]);
  stuck(w);
  const rows = w.portal();
  assert.equal((await w.go())[0].status, "done");
  assert.deepEqual([w.state.failures, w.waiting(), w.portal(), w.pings, w.cards], [{}, [], rows, [], [`clear ${triageKey("Quote portal")}`]]);
  assert.deepEqual([(await w.go()).length, w.calls.length], [0, 1]);
});

run("a stuck batch with a problem in it is filed once, whatever the older version kept of it", { answers: [[issue({})]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  stuck(w, { answers: { "Quote portal": { ids: ["m1"], items: [{ kind: "issue", no: null, update: null, problem: "Old words", steps: "", todo: "" }], costUsd: 0.1, at: w.now - 10 * MIN } } });
  await w.go();
  await w.go({ force: true });
  assert.deepEqual([w.state.failures, w.waiting(), w.portal().length, w.portal().at(-1)[3]], [{}, [], 6, "The export button does nothing"]);
});

run("a chat that failed and has nothing waiting, or only Alex's own words, fails no longer", { answers: [[]] }, async (w) => {
  stuck(w);
  await w.go();
  assert.deepEqual([w.state.failures, w.cards], [{}, [`clear ${triageKey("Quote portal")}`]]);
  w.read("Quote portal", ["m1", 2, { out: true, sender: "Alex" }]);
  stuck(w);
  assert.equal((await w.go())[0].status, "own");
  assert.deepEqual([w.state.failures, w.waiting(), w.calls.length], [{}, [], 0]);
});

run("Claude failing: messages wait, retries back off, the third failure tells Alex once and a success clears it", { answers: [{ error: "claude failed: boom" }] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  for (let i = 0; i < 4; i++) { await w.go(); assert.equal(canTriage(w.state, "Quote portal", w.now), false); w.now += PAUSE_MS + MIN; }
  assert.deepEqual([w.pings.length, w.cards.length, w.waiting()], [1, 1, ["m1"]]);
  w.answers = [[issue({})]];
  await w.go();
  assert.deepEqual([w.cards.at(-1), w.pings.length], [`clear ${triageKey("Quote portal")}`, 2]);
});

run("only Alex's own messages, or what Mana did already on request: no call, marked done", { answers: [[issue({})]] }, async (w) => {
  w.read("Ops chat", ["m1", 2, { out: true, sender: "Alex" }]);
  assert.equal((await w.go())[0].status, "own");
  w.did = ["m2"];
  w.read("Quote portal", ["m2", 2]);
  assert.equal((await w.go())[0].status, "handled");
  assert.deepEqual([w.calls.length, w.waiting(), w.records.map((r) => r.line.reason)], [0, [], ["only Alex's own messages", "Mana did it on request"]]);
  w.read("Quote portal", ["m3", 3]);
  w.did = ["m2"];
  await w.go();
  assert.equal(w.calls.length, 1);
});

run("what Mana's own account wrote in the group is no report, and a voice note's transcript there isn't read twice", { answers: [[issue({})]] }, async (w) => {
  w.ctx.fromMana = (m) => m.sender === "+44 7700 900123";
  const mana = { sender: "+44 7700 900123" };
  w.read("Quote portal", ["m1", 1, { ...mana, text: "It's on the list." }]);
  assert.equal((await w.go())[0].status, "own");
  assert.deepEqual([w.calls.length, w.records.at(-1).line.reason, w.records.at(-1).line.who], [0, "only Mana's own messages", "Mana"]);
  w.read("Quote portal", ["v1", 2, { voice: { status: "done" }, text: "The export button does nothing." }], ["m2", 3, { ...mana, text: "(reply to: Dana Voice message) The export button does nothing." }], ["m3", 4, { ...mana, text: "Noted, Dana." }]);
  assert.equal((await w.go())[0].status, "done");
  assert.equal(w.calls[0].prompt.match(/The export button does nothing\./g).length, 1);
  assert.match(w.calls[0].prompt, /\] Mana: Noted, Dana\./);
  assert.deepEqual([w.waiting(), w.line().ids], [[], ["v1", "m2", "m3"]]);
});

run("a paused chat isn't sorted; one that says not to file is noted with Mana's own numbers", {
  groups: [{ name: "Quote portal", paused: true }, { name: "Ops chat", project: "Quote portal", does: { of: contextHash("Only tell me."), file: "off" }, context: "Only tell me." }], answers: [[issue({ task: "Check the export" })], [issue({ row: "update m1", problem: "Now the PDF too" })]],
}, async (w) => {
  w.read("Quote portal", ["m1", 2]).read("Ops chat", ["m2", 2]);
  assert.deepEqual((await w.go()).map((r) => r.status), ["sheet-off", "done"]);
  assert.equal(w.client.writes, 0);
  const line = w.records.find((r) => r.kind === "triage").line;
  assert.deepEqual([line.sheet, line.items[0].no, line.tasks, w.cockpitCalls[0].body.key, w.cockpitCalls[0].body.from], [false, 1, 1, "Ops chat#m1", "Dana"]);
  w.read("Ops chat", ["m3", 61]);
  w.now += 60 * MIN;
  await w.go();
  assert.match(w.calls[1].prompt, /m1 · 2026-12-03 · Dana: The export button does nothing/);
  assert.match(w.pings[1], /, more on #1: Now the PDF too/);
});

run("a task and a plan: the task links the row; a plan for one of his projects waits for the look", {
  answers: [[issue({ task: "Send Dana the file", plan: { title: "Export", questions: "Which format?" } }), issue({ project: null, problem: "The office door sticks", plan: { title: "The door", steps: "1. Call someone" } })]],
}, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  await w.go();
  assert.deepEqual(w.cockpitCalls.map((c) => [c.kind, c.body.key]), [["task", "Quote portal#13"], ["note", "Quote portal#m1"]]);
  assert.deepEqual(w.cockpitCalls[0].body.links.map((l) => l.label), ["Quote portal", "No 13"]);
  const [look] = Object.values(w.state.looks);
  assert.deepEqual([look.issues[0].plan, look.issues[0].key, look.issues[0].sheet.no], [{ title: "Export", questions: "Which format?" }, "Quote portal#13", "13"]);
  assert.match(w.line().items[1].note.name, /\.md$/);
  assert.equal(w.line().items[0].plan, undefined, "the plan isn't in the log");
});

run("the cockpit away: tried again; for good: the row stays filed and Telegram says what's missing", { answers: [[issue({ task: "Send Dana the file" })]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  w.cockpitFail = 1;
  await w.go();
  assert.deepEqual([w.waits, w.line().tasks], [[1000], 1]);
  w.read("Quote portal", ["m2", 61]);
  w.now += 60 * MIN;
  w.cockpitFail = "always";
  await w.go();
  assert.match(w.pings[1], /Couldn't add the task: only the WhatsApp watcher\./);
  assert.deepEqual(w.waiting(), []);
});

run("dry run: Claude is asked, nothing is written, marked or sent", { dry: true, answers: [[issue({}), issue({ sure: false })]] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  const [r] = await w.go();
  assert.deepEqual([r.status, w.client.writes, w.waiting(), w.pings.length, w.records.length], ["dry", 0, ["m1"], 0, 0]);
  assert.match(w.logs.join("\n"), /would file it for Quote portal/);
});

run("a long backlog goes a hundred messages at a time, a stop leaves it, and no answer is no failure", { answers: [[{ kind: "skip", who: "Dana", reason: "chatter" }]] }, async (w) => {
  w.read("Quote portal", ...Array.from({ length: MAX_THREAD + 5 }, (_, i) => [`m${i}`, 2]));
  await w.go();
  assert.equal(w.waiting().length, 5);
  assert.deepEqual([w.pings.length, w.line().sheet], [0, false]);
  let stop = false;
  const { runTriage } = w.ctx;
  w.ctx.stopping = () => stop;
  w.ctx.runTriage = async (o) => { stop = true; return runTriage(o); };
  assert.equal((await w.go())[0].status, "stopped");
  assert.equal(w.waiting().length, 5);
});

run("an answer that isn't the JSON asked for is a failure, not an empty thread", { answers: ["I couldn't find anything."] }, async (w) => {
  w.read("Quote portal", ["m1", 2]);
  const [r] = await w.go();
  assert.deepEqual([r.status, r.step, w.waiting()], ["failed", "answer", ["m1"]]);
});
