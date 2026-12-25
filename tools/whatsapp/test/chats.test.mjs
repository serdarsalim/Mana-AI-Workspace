// lib/chats.mjs: the cockpit page's list and one chat's messages, with what Mana did about each batch, from what
// the watcher keeps. test/watcher.test.mjs drives the same through the HTTP routes.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendArchive, readArchive } from "../lib/archive.mjs";
import { batchIndex, chatList, chatPage, raisedKey, raisedLine, readTail, splitQuote, writtenRow, RECENT } from "../lib/chats.mjs";

const G = "Automation Check";
const NOW = Date.UTC(2026, 11, 7, 12, 0);
const MIN = 60_000;
const QUIET = 15 * MIN;
const group = (extra = {}) => ({ name: G, project: "Acme Booking", ...extra });
const msg = (id, ago, extra = {}) => ({ id, group: G, sender: "Elif", ts: NOW - ago * MIN, text: `text ${id}`, links: [], out: false, seenAt: NOW - ago * MIN, triagedAt: null, ...extra });
const page = (o) => chatPage({ name: G, groups: [group()], quietMs: QUIET, voiceWaitMs: 20 * MIN, now: NOW, index: batchIndex(), ...o });
const outcomeOf = (p, id) => p.batches[p.messages.find((m) => m.id === id).batch];

test("the batch index: which triage handled which message, from the logs' lines", () => {
  const ix = batchIndex();
  const at = new Date(NOW - 60 * MIN).toISOString();
  assert.ok(ix.add("triage", { at, group: G, ids: ["a", "b"], items: [{ kind: "issue", no: "12" }, { kind: "issue", no: "" }, { kind: "skip", reason: "thanks" }], range: "'Tab 2'!B25:K26" }));
  assert.deepEqual(ix.get(G, "b"), { kind: "filed", at: NOW - 60 * MIN, key: "", range: "'Tab 2'!B25:K26", rows: [{ no: 12, row: 25 }, { no: null, row: 26 }] });
  ix.add("triage", { at, group: G, ids: ["c"], items: [{ kind: "skip", reason: " a  thank-you " }, { kind: "skip", reason: "" }], range: "" });
  assert.deepEqual(ix.get(G, "c"), { kind: "not-issue", at: NOW - 60 * MIN, reasons: ["a thank-you"] });
  ix.add("skipped", { at, group: G, ids: ["d"], who: "", reason: "sheet off for this chat" });
  ix.add("skipped", { at, group: G, ids: ["e"], who: "Alex", reason: "only Alex's own messages" });
  assert.deepEqual([ix.get(G, "d").kind, ix.get(G, "e").kind], ["sheet-off", "own"]);
  assert.equal(ix.add("skipped", { at, group: G, who: "Murat", reason: "thanks" }), null, "a triage's skip line names no ids: nothing to add");
  assert.equal(ix.add("triage", { at: "not a time", group: G, ids: ["x"] }), null);
  assert.equal(ix.get("Other", "a"), null);
  const small = batchIndex({ perGroup: 3 });
  for (const id of ["1", "2", "3", "4"]) small.add("skipped", { at, group: G, ids: [id], reason: "x" });
  assert.deepEqual([small.size(G), small.get(G, "1"), !!small.get(G, "4")], [3, null, true], "the oldest go first");
  assert.equal(small.load("triage", `${JSON.stringify({ at, group: G, ids: ["5"], items: [] })}\nnot json\n\n`), 1);
});

test("readTail: the end of a log from its first whole line; nothing when there's no log", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-chats-"));
  try {
    const file = join(dir, "triage.jsonl");
    writeFileSync(file, "first line\nsecond line\nthird\n");
    assert.equal(readTail(file), "first line\nsecond line\nthird\n");
    assert.equal(readTail(file, 14), "third\n", "a cut line is dropped");
    assert.equal(readTail(join(dir, "none.jsonl")), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(writtenRow("Issues!$B$7:$K$9"), 7);
  assert.equal(writtenRow("Issues"), null);
});

test("splitQuote: a quoted reply's quote and its own text", () => {
  assert.deepEqual(splitQuote("(reply to: Elif (ES): ok) Bakıyorum"), { quote: "Elif (ES): ok", text: "Bakıyorum" });
  assert.deepEqual(splitQuote("(reply to: cut at 200 (no end) Tamam"), { quote: "cut at 200 (no end", text: "Tamam" });
  assert.deepEqual(splitQuote("Plain (text) here"), { quote: "", text: "Plain (text) here" });
  assert.deepEqual(splitQuote(undefined), { quote: "", text: "" });
});

test("what Mana did: filed, not an issue, skipped, checked, and why the rest waits", () => {
  const ix = batchIndex();
  ix.add("triage", { at: new Date(NOW - 50 * MIN).toISOString(), group: G, ids: ["f1", "f2"], items: [{ kind: "issue", no: 47 }], range: "Issues!B48:K48" });
  const messages = [
    msg("b1", 600, { history: true, firstRead: true, triagedAt: NOW - 590 * MIN }),
    msg("h1", 500, { history: true, triagedAt: NOW - 100 * MIN }),
    msg("f1", 60, { triagedAt: NOW - 50 * MIN }),
    msg("f2", 59, { triagedAt: NOW - 50 * MIN }),
    msg("lost", 55, { triagedAt: NOW - 54 * MIN }),
    msg("w1", 10),
    msg("w2", 5, { out: true }),
  ];
  const p = page({ messages, index: ix }).page;
  assert.deepEqual(outcomeOf(p, "b1"), { kind: "baseline" });
  assert.deepEqual(outcomeOf(p, "h1"), { kind: "history" });
  assert.equal(p.messages.find((m) => m.id === "f1").batch, p.messages.find((m) => m.id === "f2").batch, "one batch, one line");
  assert.deepEqual(outcomeOf(p, "f2"), { kind: "filed", range: "Issues!B48:K48", rows: [{ no: 47, row: 48 }] });
  assert.deepEqual(outcomeOf(p, "lost"), { kind: "checked" }, "its log line is gone: no guess");
  assert.deepEqual(outcomeOf(p, "w1"), { kind: "waiting", after: NOW - 5 * MIN + QUIET }, "the thread's newest message, Alex's included, plus the quiet window");
  assert.equal(p.messages.find((m) => m.id === "w2").batch, undefined);

  const failing = page({ messages, index: ix, failures: { [G]: { count: 3, nextAt: NOW + 40 * MIN, says: "Google Sheets isn't answering right now." } } }).page;
  assert.deepEqual(outcomeOf(failing, "w1"), { kind: "retry", at: NOW + 40 * MIN, error: "Google Sheets isn't answering right now." });
  const voice = page({ messages: [...messages, msg("v1", 3, { voice: { status: "pending", since: NOW - 3 * MIN } })], index: ix }).page;
  assert.deepEqual(outcomeOf(voice, "w1"), { kind: "waiting-voice", until: NOW - 3 * MIN + 20 * MIN });
  const off = page({ sorts: () => false, messages, index: ix }).page;
  assert.deepEqual(outcomeOf(off, "w1"), { kind: "sheet-off" });
});

test("filed: an updated row is named by its own row; new rows by theirs, else counted from the range", () => {
  const ix = batchIndex();
  const at = (i) => new Date(NOW - (50 - i) * MIN).toISOString();
  ix.add("triage", { at: at(0), group: G, ids: ["u1"], items: [{ kind: "issue", no: 13, row: 4 }, { kind: "issue", no: 12, row: 3, updated: true }, { kind: "skip" }], range: "Issues!B4:K4" });
  ix.add("triage", { at: at(1), group: G, ids: ["u2"], items: [{ kind: "issue", no: 12, updated: true, row: 3 }, { kind: "issue", no: 14 }], range: "Issues!B5:K5" });
  ix.add("triage", { at: at(2), group: G, ids: ["o1"], items: [{ kind: "issue", no: 47 }, { kind: "issue", no: 48 }], range: "Issues!B48:K49" });
  const messages = ["u1", "u2", "o1"].map((id, i) => msg(id, 60 - i, { triagedAt: Date.parse(at(i)) }));
  const p = page({ messages, index: ix }).page;
  assert.deepEqual(outcomeOf(p, "u1").rows, [{ no: 13, row: 4 }, { no: 12, row: 3, updated: true }]);
  assert.deepEqual(outcomeOf(p, "u2").rows, [{ no: 12, row: 3, updated: true }, { no: 14, row: 5 }]);
  assert.deepEqual(outcomeOf(p, "o1").rows, [{ no: 47, row: 48 }, { no: 48, row: 49 }], "an older line: one new row after another");
});

test("what Claude did for a chat besides its sheet: the issue's task and note; with the sheet off, Mana's own numbers", () => {
  const ix = batchIndex();
  const at = (i) => new Date(NOW - (50 - i) * MIN).toISOString();
  ix.add("triage", { at: at(0), group: G, ids: ["t1"], range: "Issues!B7:K7", tasks: 1, notes: 1, items: [
    { kind: "issue", no: 6, row: 7, task: { id: 500, added: true, title: "Fix the emails" }, note: { name: "whatsapp-fix-the-emails.md", added: true } },
    { kind: "issue", no: 3, row: 4, updated: true, task: { id: 400 }, note: { error: "the cockpit said 500" } },
    { kind: "issue", no: 8, row: 9, task: { error: "the cockpit didn't answer (ECONNREFUSED)" } },
  ] });
  ix.add("triage", { at: at(1), group: G, ids: ["n1"], range: "", sheet: false, tasks: 1, notes: 0, items: [
    { kind: "issue", no: 2, task: { id: 501, added: true, title: "Answer Elif" } },
    { kind: "issue", no: 1, updated: true, note: { name: "whatsapp-plan.md", appended: true } },
    { kind: "skip", reason: "thanks" },
  ] });
  ix.add("skipped", { at: at(2), group: G, ids: ["s1"], who: "", reason: "nothing switched on for this chat" });
  const messages = ["t1", "n1", "s1"].map((id, i) => msg(id, 60 - i, { triagedAt: Date.parse(at(i)) }));
  const p = page({ messages, index: ix }).page;
  assert.deepEqual(outcomeOf(p, "t1").rows, [
    { no: 6, row: 7, task: true, note: "whatsapp-fix-the-emails.md" },
    { no: 3, row: 4, updated: true, task: true },
    { no: 8, row: 9 },
  ], "a failed task or note shows nothing here; the log and the ping say it");
  assert.deepEqual(outcomeOf(p, "n1"), { kind: "noted", issues: [{ no: 2, task: true }, { no: 1, updated: true, note: "whatsapp-plan.md" }] });
  assert.deepEqual(outcomeOf(p, "s1"), { kind: "sheet-off" });
});

const LONG = "söz ".repeat(80).trim(); // long enough for a summary (lib/voice.mjs shortNote)

test("a voice note: its length, transcript or reason, its summary or why there is none, and what became of its reply", () => {
  const drafts = [
    { id: "rply0001", chat: G, text: "Kısa özet", from: "transcribe", status: "pending", createdAt: NOW - 2 * MIN, expiresAt: NOW + 60 * MIN, kind: "summary", replyTo: "v1" },
  ];
  const messages = [
    msg("v1", 5, { text: `[voice, transcribed] ${LONG}`, voice: { status: "done", seconds: 95.4, summary: { text: " Kısa özet \n", at: NOW }, reply: { kind: "summary", draft: "rply0001" } } }),
    msg("v2", 4, { text: "[voice note, not transcribed: whisper not installed]", voice: { status: "failed", error: "whisper not installed" } }),
    msg("v3", 3, { text: `[voice, transcribed] ${LONG}`, voice: { status: "done", summary: { error: "claude reached the $0.15 cap before answering", at: NOW }, reply: { kind: "summary", error: "no summary: claude reached the $0.15 cap before answering" } } }),
    msg("v4", 2, { text: "[voice, transcribed] y", voice: { status: "done", summary: { text: "As long as y", at: NOW }, reply: { kind: "transcript", draft: "gone0001" } } }),
    msg("v5", 1, { text: "[voice note]", voice: { status: "skipped", seconds: 7 }, history: true, firstRead: true, triagedAt: NOW }),
  ];
  const p = page({ messages, drafts, groups: [group()] }).page;
  const v = Object.fromEntries(p.messages.map((m) => [m.id, m]));
  assert.deepEqual([v.v1.text, v.v1.voice], ["", { status: "done", seconds: 95, transcript: LONG, summary: "Kısa özet", reply: { kind: "summary", status: "pending", draft: "rply0001" } }]);
  assert.deepEqual(v.v2.voice, { status: "failed", error: "whisper not installed" });
  assert.deepEqual(v.v3.voice.reply, { kind: "summary", status: "error", error: "no summary: claude reached the $0.15 cap before answering" });
  assert.deepEqual([v.v3.voice.summary, v.v3.voice.summaryError], [undefined, "claude reached the $0.15 cap before answering"]);
  assert.equal("summary" in v.v4.voice || "summaryError" in v.v4.voice, false, "a short note: neither, though one was made for it once");
  assert.equal(v.v4.voice.reply, undefined, "a reply whose draft is gone says nothing more");
  assert.deepEqual(v.v5.voice, { status: "skipped", seconds: 7 });
  assert.deepEqual(p.drafts.map((d) => [d.id, d.kind, d.replyTo, "key" in d]), [["rply0001", "summary", "v1", false]]);
});

test("a transcript posted into the chat is marked, so the page shows its text once; another reply names its note apart", () => {
  const said = "Yarın saat on gibi geliyorum";
  const messages = [
    msg("v1", 9, { text: `[voice, transcribed] ${said}`, voice: { status: "done", seconds: 64 } }),
    msg("t1", 8, { text: `Re voice note (1:04)\n${said}`, out: true }),
    msg("t2", 7, { text: `(reply to: Voice message) ${said}`, out: true }),
    msg("t3", 6, { text: `Re voice note 14:05: ${said}`, sender: "Mana" }),
    msg("a1", 5, { text: "Re voice note (1:04)\nTamam, bekliyorum", out: true }),
    msg("p1", 4, { text: said }),
  ];
  const of = (o) => Object.fromEntries(page({ messages, ...o }).page.messages.map((m) => [m.id, m]));
  const p = of({ fromMana: (m) => m.sender === "Mana" });
  assert.deepEqual(["v1", "t1", "t2", "t3", "a1", "p1"].map((id) => p[id].posted), [undefined, true, true, true, undefined, undefined]);
  assert.deepEqual([p.a1.quote, p.a1.text], ["Voice note 1:04", "Tamam, bekliyorum"]);
  assert.equal(p.t1.text, said, "Copy still has it");
  assert.equal(of({}).t3.posted, undefined, "somebody else's message is their own words");
  assert.equal(chatList({ groups: [group()], messages: messages.slice(0, 2) }).chats[0].last.text, said);
});

test("a voice note in the list: its summary, else its text", () => {
  const of = (summary) => chatList({ groups: [group()], messages: [msg("v1", 1, { text: `[voice, transcribed] ${LONG}`, voice: { status: "done", ...(summary ? { summary } : {}) } })] }).chats[0].last.text;
  assert.equal(of({ text: " Short " }), "Short");
  for (const none of [null, { error: "x" }, { text: LONG }]) assert.match(of(none), /^söz söz söz/, "its text");
});

test("a batch in more than one sheet: each row says its own; what Mana found out joins it, running until then", () => {
  const ix = batchIndex();
  const at = (i) => new Date(NOW - (50 - i) * MIN).toISOString();
  const line = { at: at(0), key: "k1", group: G, ids: ["m1", "m2"], range: "x", sheets: [{ id: "s1", name: "Portal", gid: "1" }, { id: "s2", name: "Bookings", gid: "5" }], items: [
    { kind: "issue", no: 13, row: 6, gid: "1", sheet: "s1" }, { kind: "issue", row: 9, gid: "5", sheet: "s2", updated: true }, { kind: "issue", no: 7, row: 2, gid: "77", sheet: "s1", known: true },
    { kind: "issue", no: 1 }, { kind: "issue", asked: true, problem: "x" },
  ] };
  ix.add("triage", line);
  const messages = [msg("m1", 60, { triagedAt: Date.parse(at(0)) }), msg("m2", 59, { triagedAt: Date.parse(at(0)) })];
  const looks = { "k1:1": { chat: G, batch: "k1", app: { id: 1, name: "Portal" } }, "k1:2": { chat: G, batch: "k1", app: { id: 2, name: "Bookings" } }, "k9:1": { chat: G, batch: "k9", app: { id: 1, name: "Portal" } } };
  const got = () => outcomeOf(page({ messages, index: ix, looks, log: { id: "other", name: "Other", gid: "0" } }).page, "m2");
  assert.deepEqual(got(), { kind: "filed", range: "x", sheets: line.sheets, rows: [
    { no: 13, row: 6, sheet: "s1", gid: "1" }, { no: null, row: 9, sheet: "s2", gid: "5", updated: true }, { no: 7, row: 2, sheet: "s1", gid: "77", known: true }, { no: 1, row: null }, { no: null, row: null, asked: true, i: 4, problem: "x" },
  ], key: "k1", look: [{ project: "Portal", running: true }, { project: "Bookings", running: true }] });
  // Their lines come later, each with a time of its own. The batch stays the same one.
  assert.equal(ix.load("triage", [
    { at: at(3), group: G, ids: ["m1", "m2"], key: "k1", look: { project: "Portal", at: 5, text: "There already.", reply: "See Settings.", items: [{ n: 1 }] } },
    { at: at(4), group: G, ids: ["m1", "m2"], key: "nobody", look: { project: "Portal", error: "x" } },
  ].map((l) => JSON.stringify(l)).join("\n")), 1);
  delete looks["k1:1"];
  assert.deepEqual(got().look, [{ project: "Portal", at: 5, text: "There already.", items: [{ n: 1 }] }, { project: "Bookings", running: true }], "the reply is no part of what was found");
  ix.add("triage", { at: at(5), group: G, ids: ["m1", "m2"], key: "k1", look: { project: "Bookings", at: 6, error: "The code couldn't be read." } });
  assert.deepEqual(got().look[1], { project: "Bookings", error: "The code couldn't be read." });
  assert.deepEqual(Object.keys(page({ messages, index: ix }).page.batches).length, 1);
});

test("an issue the owner placed changes its batch: filed where he said, or left out, and the others keep their places", () => {
  const ix = batchIndex();
  const at = new Date(NOW - 50 * MIN).toISOString();
  const asked = (problem) => ({ kind: "issue", asked: true, problem });
  ix.add("triage", { at, key: "k1", group: G, ids: ["m1", "m2"], sheet: false, items: [{ kind: "skip", who: "Ben" }, asked("first"), asked("second"), asked("third")] });
  const messages = ["m1", "m2"].map((id) => msg(id, 60, { triagedAt: Date.parse(at) }));
  const got = () => outcomeOf(page({ messages, index: ix }).page, "m2");
  assert.deepEqual(got().issues.map((i) => [i.i, i.problem]), [[0, "first"], [1, "second"], [2, "third"]]);
  assert.deepEqual([got().kind, got().key], ["noted", "k1"]);
  const later = { at: new Date(NOW - MIN).toISOString(), key: "k1", group: G, ids: ["m1", "m2"], costUsd: 0 };
  ix.add("triage", { ...later, placed: 0, items: [{ kind: "skip", reason: "nothing to file" }], sheet: false });
  assert.deepEqual(got().issues.map((i) => i.i), [1, 2]);
  ix.add("triage", { ...later, placed: 1, items: [{ kind: "issue", problem: "second", sure: true, no: 14, row: 15, sheet: "s1", gid: "1" }], sheets: [{ id: "s1", name: "Portal", gid: "1" }] });
  ix.add("triage", { ...later, look: { project: "Portal", of: 1, at: 5, text: "There already." } });
  assert.deepEqual(got(), { kind: "filed", key: "k1", range: "", sheets: [{ id: "s1", name: "Portal", gid: "1" }], rows: [{ no: 14, row: 15, sheet: "s1", gid: "1" }, { no: null, row: null, asked: true, i: 2, problem: "third" }], look: [{ project: "Portal", at: 5, text: "There already.", items: [], of: 1 }] });
  assert.equal(ix.line(G, "k1").items.filter((x) => x.kind === "issue")[2].problem, "third");
  assert.equal(ix.line(G, "nobody"), null);
  // One whose batch is no longer in the part of the file that's read says nothing.
  assert.equal(ix.add("triage", { ...later, key: "gone", ids: ["m9"], placed: 0, items: [{ kind: "skip" }] }), null);
});

test("a reply Mana got ready is the owner's to use or discard: on the first page until he's done with it, and a new look brings a new one", () => {
  const ix = batchIndex();
  const at = (m) => new Date(NOW - m * MIN).toISOString();
  const issue = { kind: "issue", project: "Portal", sure: true, no: 1, problem: "The export is empty" };
  ix.add("triage", { at: at(50), key: "k1", group: G, ids: ["m1", "m2"], items: [issue], sheet: false });
  ix.add("triage", { at: at(30), key: "k2", group: G, ids: ["m3"], items: [issue], sheet: false });
  const messages = ["m1", "m2", "m3"].map((id, i) => msg(id, 60 - i, { triagedAt: NOW - 50 * MIN }));
  const got = (o = {}) => page({ messages, index: ix, ...o }).page.suggested;
  assert.equal(got(), undefined, "nothing ready, nothing sent to the page");
  ix.add("triage", { at: at(20), group: G, ids: ["m3"], key: "k2", look: { project: "Portal", at: NOW - 20 * MIN, text: "b", reply: "Second." } });
  ix.add("triage", { at: at(25), group: G, ids: ["m1", "m2"], key: "k1", look: { project: "Portal", at: NOW - 25 * MIN, text: "a", reply: "First." } });
  ix.add("triage", { at: at(24), group: G, ids: ["m1", "m2"], key: "k1", look: { project: "Bookings", at: NOW - 24 * MIN, text: "no reply" } });
  assert.deepEqual(got().map((s) => [s.project, s.at, s.text]), [["Portal", NOW - 25 * MIN, "First."], ["Portal", NOW - 20 * MIN, "Second."]], "oldest first, once per batch");
  assert.equal(got({ before: "m3" }), undefined, "older pages carry none");
  assert.equal(got({ n: 1 }).length, 2, "however far back its messages are");
  const [first, second] = got();
  assert.deepEqual(got({ suggested: { [first.id]: NOW } }), [second]);
  assert.equal(got({ suggested: { [first.id]: NOW, [second.id]: NOW } }), undefined);
  ix.add("triage", { at: at(1), group: G, ids: ["m1", "m2"], key: "k1", look: { project: "Portal", at: NOW - MIN, text: "a", reply: "Better." } });
  assert.deepEqual(got({ suggested: { [first.id]: NOW - 2 * MIN } }).map((s) => s.text), ["Second.", "Better."]);
});

test("File as issue: a message Mana called no issue becomes one the owner is asked about, under that message, and is placed like any other", () => {
  const ix = batchIndex();
  const at = new Date(NOW - 50 * MIN).toISOString();
  ix.add("triage", { at, key: "k1", group: G, ids: ["m1", "m2"], items: [{ kind: "skip", who: "Ben", reason: "small talk" }] });
  const messages = ["m1", "m2"].map((id) => msg(id, 60, { triagedAt: Date.parse(at) }));
  const got = (id) => outcomeOf(page({ messages, index: ix }).page, id);
  assert.equal(got("m2").kind, "not-issue");
  const now = new Date(NOW - MIN).toISOString();
  const line = raisedLine({ group: G, m: { id: "m1", sender: "Ben", text: "The export is empty" }, at: now });
  assert.deepEqual([line.key, raisedKey("m1"), line.ids, line.sheet], ["raised:m1", "raised:m1", ["m1"], false]);
  ix.add("triage", line);
  assert.deepEqual([got("m1").kind, got("m1").key, got("m1").issues], ["noted", "raised:m1", [{ no: null, asked: true, i: 0, problem: "The export is empty" }]]);
  assert.equal(got("m2").kind, "not-issue", "the rest of its old batch stays as Mana sorted it");
  assert.equal(ix.get(G, "m1").key, "raised:m1", "what tells the watcher it's raised already");
  // He says where it goes: the same line a placed issue writes.
  ix.add("triage", { at: now, key: "raised:m1", group: G, ids: ["m1"], placed: 0, items: [{ kind: "issue", problem: "Export is empty", sure: true, no: 3 }], sheet: false });
  assert.deepEqual(got("m1").issues, [{ no: 3 }]);
});

test("a line from before a line named its sheet: the chat's log, else no sheet", () => {
  const ix = batchIndex();
  const at = NOW - 50 * MIN;
  ix.add("triage", { at: new Date(at).toISOString(), group: G, ids: ["o"], items: [{ kind: "issue", no: 47 }], range: "Issues!B48:K48" });
  const messages = [msg("o", 60, { triagedAt: at })];
  const log = { id: "s1", name: "Backlog", gid: "7" };
  assert.deepEqual(outcomeOf(page({ messages, index: ix, log }).page, "o"), { kind: "filed", range: "Issues!B48:K48", sheets: [log], rows: [{ no: 47, row: 48, sheet: "s1" }] });
  assert.equal("sheets" in outcomeOf(page({ messages, index: ix }).page, "o"), false);
});

test("a chat Mana's own account is in says so, with its name there", () => {
  const mana = (g) => (g.name === G ? { name: "Automation Check (Mana)", access: "held" } : null);
  assert.deepEqual(page({ mana }).page.chat.manaHere, { name: "Automation Check (Mana)", access: "held" });
  assert.deepEqual(chatList({ mana, groups: [group(), { name: "Ops" }] }).chats.map((c) => c.manaHere?.access), ["held", undefined]);
});

test("paging: the last n before an id, and each page's own stretch of decided drafts", () => {
  const messages = Array.from({ length: 6 }, (_, i) => msg(`m${i}`, 60 - i * 10));
  const d = (id, minutesAgo, status, extra = {}) => ({ id, chat: G, text: id, from: "e2e", status, createdAt: NOW - minutesAgo * MIN, decidedAt: NOW - minutesAgo * MIN, ...extra });
  const drafts = [d("old00001", 55, "rejected"), d("mid00001", 25, "expired"), d("pend0001", 70, "pending", { decidedAt: null }), d("sent0001", 15, "sent", { waId: "m4", sentAt: NOW - 15 * MIN })];
  const first = page({ messages, drafts, n: 2 }).page;
  assert.deepEqual([first.messages.map((m) => m.id), first.more], [["m4", "m5"], true]);
  assert.deepEqual(first.drafts.map((x) => x.id), ["pend0001"], "open drafts on the first page; the sent one is m4 now");
  assert.equal(first.messages.find((m) => m.id === "m4").sent.by, "mana");
  const second = page({ messages, drafts, n: 2, before: "m4" }).page;
  assert.deepEqual([second.messages.map((m) => m.id), second.more, second.drafts.map((x) => x.id)], [["m2", "m3"], true, ["mid00001"]]);
  const third = page({ messages, drafts, n: 2, before: "m2" }).page;
  assert.deepEqual([third.messages.map((m) => m.id), third.more, third.drafts.map((x) => x.id)], [["m0", "m1"], false, ["old00001"]], "the oldest page takes everything older too");
  assert.deepEqual(page({ messages, drafts, before: "gone" }).page, { chat: { name: G, kind: "watched", title: null, jid: null, phone: null, type: null }, messages: [], batches: {}, drafts: [], more: false });
  assert.equal(page({ messages, n: 999 }).page.messages.length, 6);
  assert.deepEqual(chatPage({ name: "Nobody", groups: [group()], now: NOW }), { code: 404, error: "no such chat" });
  const direct = page({ messages, drafts: [d("own00001", 1, "sent", { waId: "m5", direct: true, from: "owner", by: "cockpit:slm" })] }).page;
  assert.deepEqual(direct.messages.find((m) => m.id === "m5").sent, { by: "owner", draft: "own00001", from: "owner" });
  // A dev copy's send says so, on its message and as a draft.
  const dev = page({ messages, drafts: [d("dev00001", 1, "sent", { waId: "m5", direct: true, from: "owner", dev: true }), d("dev00002", 1, "pending", { decidedAt: null, dev: true })] }).page;
  assert.equal(dev.messages.find((m) => m.id === "m5").sent.dev, true);
  assert.equal(dev.drafts.find((x) => x.id === "dev00002").dev, true);
});

// A chat with four messages in state.json (s0 to s3, the last hours) and seven in the archive (a0 to a6, one a week, the
// newest five weeks back), read by the real reader.
const DAY = 24 * 60 * MIN;
function archivedChat(fn) {
  const home = mkdtempSync(join(tmpdir(), "wa-chats-"));
  try {
    const old = Array.from({ length: 7 }, (_, i) => msg(`a${i}`, (35 + (6 - i) * 7) * 24 * 60, { triagedAt: NOW - 30 * DAY }));
    appendArchive(join(home, "archive"), [...old, msg("elsewhere", 40 * 24 * 60, { group: "Ops" })], NOW);
    const messages = Array.from({ length: 4 }, (_, i) => msg(`s${i}`, 60 - i * 10));
    const archive = (o) => readArchive(join(home, "archive"), G, o);
    return fn({ messages, archive, dir: join(home, "archive"), old });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("paging goes on into the archive, and opens it only when the page gets there", () => archivedChat(({ messages, archive }) => {
  const never = () => { throw new Error("the archive was read"); };
  assert.deepEqual(page({ messages, archive: never, n: 3 }).page.messages.map((m) => m.id), ["s1", "s2", "s3"]);
  assert.equal(page({ messages, archive: never, n: 3 }).page.more, true);
  const walk = (n) => {
    const got = [];
    for (let before, p; !p || p.more; before = p.messages[0].id) got.push((p = page({ messages, archive, n, before }).page).messages.map((m) => m.id));
    return got;
  };
  assert.deepEqual(walk(3), [["s1", "s2", "s3"], ["a5", "a6", "s0"], ["a2", "a3", "a4"], ["a0", "a1"]]);
  assert.deepEqual(walk(4), [["s0", "s1", "s2", "s3"], ["a3", "a4", "a5", "a6"], ["a0", "a1", "a2"]], "a page that ends where state.json does");
  assert.deepEqual(walk(100), [["a0", "a1", "a2", "a3", "a4", "a5", "a6", "s0", "s1", "s2", "s3"]], "a first page shorter than a page fills from it");
  assert.deepEqual(page({ messages: [], archive, n: 2 }).page.messages.map((m) => m.id), ["a5", "a6"], "a chat that has been quiet for 30 days");
  assert.deepEqual([page({ messages, archive, before: "a0" }).page, page({ messages, archive, before: "gone" }).page].map((p) => [p.messages, p.more]), [[[], false], [[], false]]);
}));

test("a message that's archived while he reads, or in both places, still comes once", () => archivedChat(({ messages, archive, dir }) => {
  const first = page({ messages, archive, n: 2 }).page;
  assert.deepEqual(first.messages.map((m) => m.id), ["s2", "s3"]);
  // s0, s1 and s2 are archived before he asks for more; the watcher stopped before it could save that s2 had left.
  appendArchive(dir, messages.slice(0, 3), NOW);
  const left = messages.slice(2);
  assert.deepEqual(page({ messages: left, archive, n: 3, before: "s2" }).page.messages.map((m) => m.id), ["a6", "s0", "s1"]);
  assert.deepEqual(page({ messages: messages.slice(3), archive, n: 3, before: "s2" }).page.messages.map((m) => m.id), ["a6", "s0", "s1"]);
  assert.deepEqual(page({ messages: left, archive, n: 5 }).page.messages.map((m) => m.id), ["a6", "s0", "s1", "s2", "s3"]);
}));

test("what Mana did about an archived message: what the logs still say, and nothing made up", () => archivedChat(({ messages, archive, dir }) => {
  const at = (days) => NOW - days * DAY;
  const ix = batchIndex();
  ix.add("triage", { at: new Date(at(70)).toISOString(), group: G, ids: ["filed"], items: [{ kind: "issue", no: 12 }], range: "Issues!B13:K13" });
  appendArchive(dir, [
    msg("first", 75 * 24 * 60, { history: true, firstRead: true, triagedAt: at(75) }),
    msg("filed", 74 * 24 * 60, { triagedAt: at(70) }),
    msg("lost", 73 * 24 * 60, { triagedAt: at(70) }),
    msg("open", 72 * 24 * 60),
    msg("raised", 71.5 * 24 * 60),
    msg("mine", 71 * 24 * 60, { out: true, sender: "" }),
  ], NOW);
  ix.add("triage", raisedLine({ group: G, m: { id: "raised", sender: "Elif", text: "text raised" }, at: new Date(at(1)).toISOString() }));
  const drafts = [{ id: "sent0001", chat: G, text: "text mine", from: "e2e", status: "sent", createdAt: at(71), decidedAt: at(71), sentAt: at(71), waId: "mine" }];
  const p = page({ messages, archive, index: ix, drafts }).page;
  const of = (id) => p.messages.find((m) => m.id === id);
  assert.deepEqual(["first", "filed", "lost"].map((id) => outcomeOf(p, id)), [{ kind: "baseline" }, { kind: "filed", range: "Issues!B13:K13", rows: [{ no: 12, row: 13 }] }, { kind: "checked" }]);
  assert.equal(of("open").batch, undefined, "it left with no triage, and none is coming");
  assert.equal(outcomeOf(p, "raised").key, "raised:raised", "until he says himself that it's an issue");
  assert.equal(outcomeOf(p, "s3").kind, "waiting", "while one in state.json still waits for its own");
  assert.deepEqual([of("mine").sent.by, p.drafts], ["mana", []], "the draft that became it isn't shown a second time");
}));

test("decided drafts come with their own stretch of time in the archive too", () => archivedChat(({ messages, archive }) => {
  const d = (id, days) => ({ id, chat: G, text: id, from: "e2e", status: "rejected", createdAt: NOW - days * DAY, decidedAt: NOW - days * DAY });
  const drafts = [d("ancient1", 200), d("betwe001", 45), d("recent01", 10)];
  const [a, b, c] = [undefined, "s0", "a4"].map((before) => page({ messages, archive, drafts, n: before ? 3 : 4, before }).page);
  assert.deepEqual([a, b, c].map((p) => [p.messages[0].id, p.drafts.map((x) => x.id)]), [["s0", []], ["a4", ["betwe001", "recent01"]], ["a1", []]]);
  assert.deepEqual(page({ messages, archive, drafts, n: 3, before: "a1" }).page.drafts.map((x) => x.id), ["ancient1"], "the oldest page takes everything older");
}));

test("who a chat is: its title, WhatsApp id, number and type, from groups.json", () => {
  const groups = [group({ title: "Automation Check (old)", jid: "120363041234567890@g.us" })];
  const sendTo = [{ name: "Ahmet", jid: "6591234567@c.us" }, { name: "Begüm", phone: "+44 7700 900412" }];
  const l = chatList({ groups, sendTo, messages: [], drafts: [] });
  assert.deepEqual([l.chats[0].title, l.chats[0].jid, l.chats[0].phone, l.chats[0].type], ["Automation Check (old)", "120363041234567890@g.us", null, "group"]);
  assert.deepEqual(l.sendOnly.map((c) => [c.name, c.jid, c.phone, c.type]), [["Ahmet", "6591234567@c.us", "+6591234567", "contact"], ["Begüm", null, "+447700900412", "contact"]], "a number makes a contact");
  const p = chatPage({ name: "Ahmet", groups, sendTo, messages: [], drafts: [], now: NOW }).page;
  assert.deepEqual(p.chat, { name: "Ahmet", kind: "send-only", title: null, jid: "6591234567@c.us", phone: "+6591234567", type: "contact" });
});

test("the list: watched chats and send-only ones, newest activity first, previews only", () => {
  const messages = [
    msg("a1", 30, { text: "x".repeat(300) }),
    msg("a2", 20, { out: true, text: "(reply to: Elif x) Bakıyorum" }),
    msg("b0", 600, { group: "Ops", history: true, firstRead: true, triagedAt: NOW }),
    msg("b1", 5, { group: "Ops", text: "[voice, transcribed] Merhaba", voice: { status: "done", seconds: 12 } }),
    msg("gone", 1, { group: "Not Watched" }),
    ...Array.from({ length: RECENT + 5 }, (_, i) => msg(`r${i}`, 700 + i, { group: "Ops" })),
  ];
  const drafts = [
    { id: "p1", chat: G, text: "Draft", status: "pending", createdAt: NOW - 2 * MIN },
    { id: "s1", chat: "Begüm", text: "Akşam görüşelim", status: "sent", createdAt: NOW - 90 * MIN, sentAt: NOW - 89 * MIN },
    { id: "r1", chat: "Someone Else", text: "Merhaba", status: "refused", createdAt: NOW - 3 * MIN, decidedAt: NOW - 3 * MIN },
  ];
  const l = chatList({ groups: [group(), { name: "Ops", project: "Ops" }], sendTo: [{ name: G }, { name: "Begüm" }, { name: "Empty" }], messages, drafts, failures: { Ops: { count: 1 } } });
  assert.deepEqual(l.chats.map((c) => c.name), ["Automation Check", "Ops"], "the pending draft makes Automation Check the newest");
  const [ac, ops] = l.chats;
  assert.deepEqual([ac.last.id, ac.last.text, ac.pending, ac.recent], ["a2", "Bakıyorum", 1, [NOW - 30 * MIN]]);
  assert.deepEqual([ops.last.voice, ops.last.text, ops.failing], [{ status: "done", seconds: 12 }, "Merhaba", true]);
  assert.equal(ops.recent.length, RECENT, "the last 50 incoming, never the baseline");
  assert.equal(ops.recent.at(-1), NOW - 5 * MIN);
  assert.deepEqual(l.sendOnly.map((c) => [c.name, c.allowed, c.last?.draft ?? null]), [["Someone Else", false, "refused"], ["Begüm", true, "sent"], ["Empty", true, null]]);
  assert.equal(l.chats[0].last.text.length <= 80, true);
  assert.ok(!JSON.stringify(l).includes("x".repeat(100)), "a preview, never a whole message");
});

test("a paused chat: what came in while it was paused, or waited when it was paused, says it wasn't acted on", () => {
  const ix = batchIndex();
  const at = new Date(NOW - 30 * MIN).toISOString();
  ix.add("skipped", { at, group: G, ids: ["b"], who: "", reason: "the chat was paused" });
  assert.deepEqual(ix.get(G, "b"), { kind: "paused", at: NOW - 30 * MIN });
  const messages = [
    msg("a", 60, { triagedAt: NOW - 59 * MIN, history: true, firstRead: true }),
    msg("b", 40, { triagedAt: NOW - 30 * MIN, paused: true }),
    msg("c", 20, { triagedAt: NOW - 5 * MIN, history: true, paused: true }),
    msg("d", 2),
  ];
  const p = page({ messages, index: ix, groups: [group({ paused: true })] }).page;
  assert.deepEqual(["a", "b", "c", "d"].map((id) => outcomeOf(p, id).kind), ["baseline", "paused", "paused", "paused"]);
  assert.equal(p.chat.paused, true);
  const resumed = page({ messages, index: ix }).page;
  assert.equal(outcomeOf(resumed, "d").kind, "waiting", "resumed, a message after it waits as any does");
  assert.equal(resumed.chat.paused, undefined);
  const list = chatList({ groups: [group({ paused: true }), { name: "Other" }], messages });
  assert.deepEqual(list.chats.map((c) => [c.name, c.paused ?? false]), [[G, true], ["Other", false]]);
});

test("a chat's Replies: Mana's answer to @mana and its caption, what wasn't answered and why, who a draft answers", () => {
  const drafts = [
    { id: "dm1", chat: G, text: "Mana: 40 EUR", from: "mana", by: "auto:mana", status: "sent", createdAt: NOW - 9 * MIN, decidedAt: NOW - 9 * MIN, sentAt: NOW - 8 * MIN, waId: "out1", auto: true, mana: true, answers: "a1" },
    { id: "da1", chat: G, text: "Evet, yarın.", from: "mana", by: null, status: "pending", createdAt: NOW - 2 * MIN, expiresAt: NOW + 60 * MIN, answers: "q1" },
  ];
  const messages = [
    msg("a1", 10, { text: "@mana fiyat?", triagedAt: NOW - MIN, mana: { at: NOW - 9 * MIN, draft: "dm1", costUsd: 0.02 } }),
    msg("out1", 8, { out: true, sender: "", text: "Mana: 40 EUR", triagedAt: NOW - MIN }),
    msg("a2", 6, { text: "@mana again", triagedAt: NOW - MIN, mana: { at: NOW - 5 * MIN, skipped: "off" } }),
    msg("a3", 5, { text: "@mana 👍", triagedAt: NOW - MIN, mana: { at: NOW - 4 * MIN, none: true } }),
    msg("a4", 4, { text: "@mana x", triagedAt: NOW - MIN, mana: { at: NOW - 3 * MIN, error: "claude failed", tries: 1 } }),
    msg("q1", 3, { sender: "Murat", text: "Alex, yarın mı?", triagedAt: NOW - MIN, ask: { at: NOW - 2 * MIN, draft: "da1" } }),
    msg("q2", 2, { text: "Alex?", triagedAt: NOW - MIN, ask: { at: NOW - MIN, error: "claude failed", tries: 2, final: true } }),
  ];
  const p = page({ messages, drafts }).page;
  const of = (id) => p.messages.find((m) => m.id === id);
  assert.deepEqual(of("out1").sent, { by: "mana", draft: "dm1", from: "mana", mana: true, answers: "a1" });
  assert.deepEqual([of("a1").reply, of("a2").reply, of("a3").reply, of("a4").reply], [undefined, undefined, { kind: "mana", status: "none" }, undefined]);
  assert.deepEqual([of("q1").reply, of("q2").reply], [undefined, { kind: "ask", status: "error", error: "claude failed" }]);
  assert.deepEqual(p.drafts.map((d) => [d.id, d.answers, d.asker, d.mana]), [["da1", "q1", "Murat", undefined]], "the sent answer is its message; the waiting draft says whom it answers");
});
