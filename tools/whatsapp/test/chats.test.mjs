// lib/chats.mjs: the cockpit page's list and one chat's messages, with what Mana did about each batch, from what
// the watcher keeps. test/watcher.test.mjs drives the same through the HTTP routes.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { batchIndex, chatList, chatPage, readTail, splitQuote, writtenRow, RECENT } from "../lib/chats.mjs";

const G = "Automation Check";
const NOW = Date.UTC(2026, 11, 7, 12, 0);
const MIN = 60_000;
const QUIET = 15 * MIN;
const group = (extra = {}) => ({ name: G, project: "Acme Booking", spreadsheetId: "s", range: "Issues!A:K", columns: { problem: "E" }, ...extra });
const msg = (id, ago, extra = {}) => ({ id, group: G, sender: "Elif", ts: NOW - ago * MIN, text: `text ${id}`, links: [], out: false, seenAt: NOW - ago * MIN, triagedAt: null, ...extra });
const page = (o) => chatPage({ name: G, groups: [group()], quietMs: QUIET, voiceWaitMs: 20 * MIN, now: NOW, index: batchIndex(), ...o });
const outcomeOf = (p, id) => p.batches[p.messages.find((m) => m.id === id).batch];

test("the batch index: which triage handled which message, from the logs' lines", () => {
  const ix = batchIndex();
  const at = new Date(NOW - 60 * MIN).toISOString();
  assert.ok(ix.add("triage", { at, group: G, ids: ["a", "b"], items: [{ kind: "issue", no: "12" }, { kind: "issue", no: "" }, { kind: "skip", reason: "thanks" }], range: "'Tab 2'!B25:K26" }));
  assert.deepEqual(ix.get(G, "b"), { kind: "filed", at: NOW - 60 * MIN, range: "'Tab 2'!B25:K26", rows: [{ no: 12, row: 25 }, { no: null, row: 26 }] });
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

  const failing = page({ messages, index: ix, failures: { [G]: { count: 3, nextAt: NOW + 40 * MIN, error: "sheet: 403 The caller does not have permission" } } }).page;
  assert.deepEqual(outcomeOf(failing, "w1"), { kind: "retry", at: NOW + 40 * MIN, error: "sheet: 403 The caller does not have permission" });
  const voice = page({ messages: [...messages, msg("v1", 3, { voice: { status: "pending", since: NOW - 3 * MIN } })], index: ix }).page;
  assert.deepEqual(outcomeOf(voice, "w1"), { kind: "waiting-voice", until: NOW - 3 * MIN + 20 * MIN });
  const off = page({ groups: [group({ sheetEnabled: false })], messages, index: ix }).page;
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
  // Waiting: a chat with only its task switch on is still triaged; one with nothing on never is.
  const waiting = [msg("w1", 10)];
  assert.equal(outcomeOf(page({ groups: [group({ sheetEnabled: false, tasksEnabled: true })], messages: waiting }).page, "w1").kind, "waiting");
  assert.deepEqual(outcomeOf(page({ groups: [group({ sheetEnabled: false, notesEnabled: false })], messages: waiting }).page, "w1"), { kind: "sheet-off" });
});

test("a voice note: its length, transcript or reason, its summary or why there is none, and what became of its reply", () => {
  const drafts = [
    { id: "rply0001", chat: G, text: "Kısa özet", from: "transcribe", status: "pending", createdAt: NOW - 2 * MIN, expiresAt: NOW + 60 * MIN, kind: "summary", replyTo: "v1" },
  ];
  const messages = [
    msg("v1", 5, { text: "[voice, transcribed] Yarın bakalım", voice: { status: "done", seconds: 95.4, summary: { text: " Kısa özet \n", at: NOW }, reply: { kind: "summary", draft: "rply0001" } } }),
    msg("v2", 4, { text: "[voice note, not transcribed: whisper not installed]", voice: { status: "failed", error: "whisper not installed" } }),
    msg("v3", 3, { text: "[voice, transcribed] x", voice: { status: "done", summary: { error: "claude reached the $0.15 cap before answering", at: NOW }, reply: { kind: "summary", error: "no summary: claude reached the $0.15 cap before answering" } } }),
    msg("v4", 2, { text: "[voice, transcribed] y", voice: { status: "done", reply: { kind: "transcript", draft: "gone0001" } } }),
    msg("v5", 1, { text: "[voice note]", voice: { status: "skipped", seconds: 7 }, history: true, firstRead: true, triagedAt: NOW }),
  ];
  const p = page({ messages, drafts, groups: [group({ transcribe: { transcript: true, summary: true } })] }).page;
  const v = Object.fromEntries(p.messages.map((m) => [m.id, m]));
  assert.deepEqual([v.v1.text, v.v1.voice], ["", { status: "done", seconds: 95, transcript: "Yarın bakalım", summary: "Kısa özet", reply: { kind: "summary", status: "pending", draft: "rply0001" } }]);
  assert.deepEqual(v.v2.voice, { status: "failed", error: "whisper not installed" });
  assert.deepEqual(v.v3.voice.reply, { kind: "summary", status: "error", error: "no summary: claude reached the $0.15 cap before answering" });
  assert.deepEqual([v.v3.voice.summary, v.v3.voice.summaryError], [undefined, "claude reached the $0.15 cap before answering"]);
  assert.equal("summary" in v.v4.voice || "summaryError" in v.v4.voice, false, "a chat without Summary: neither");
  assert.equal(v.v4.voice.reply, undefined, "a reply whose draft is gone says nothing more");
  assert.deepEqual(v.v5.voice, { status: "skipped", seconds: 7 });
  assert.deepEqual(p.drafts.map((d) => [d.id, d.kind, d.replyTo, "key" in d]), [["rply0001", "summary", "v1", false]]);
});

test("voice display switches apply to message text and list previews", () => {
  const note = msg("v1", 1, { text: "[voice, transcribed] Full transcript", voice: { status: "done", seconds: 95, summary: { text: "Short summary" } } });
  const read = (transcribe) => {
    const groups = [group({ transcribe })];
    const messages = [note];
    return [page({ groups, messages }).page.messages[0].voice, chatList({ groups, messages }).chats[0].last.text];
  };
  assert.deepEqual(read({ transcript: false, summary: true }), [{ status: "done", seconds: 95, summary: "Short summary" }, "Short summary"]);
  assert.deepEqual(read({ transcript: true, summary: false }), [{ status: "done", seconds: 95, transcript: "Full transcript" }, "Full transcript"]);
  assert.deepEqual(read({ transcript: false, summary: false, postBack: "auto", content: "summary" }), [{ status: "done", seconds: 95 }, ""]);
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
  const l = chatList({ groups: [group(), { name: "Ops", project: "Ops", transcribe: { transcript: true } }], sendTo: [{ name: G }, { name: "Begüm" }, { name: "Empty" }], messages, drafts, failures: { Ops: { count: 1 } } });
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
    msg("a2", 6, { text: "@mana again", triagedAt: NOW - MIN, mana: { at: NOW - 5 * MIN, skipped: "limit" } }),
    msg("a3", 5, { text: "@mana 👍", triagedAt: NOW - MIN, mana: { at: NOW - 4 * MIN, none: true } }),
    msg("a4", 4, { text: "@mana x", triagedAt: NOW - MIN, mana: { at: NOW - 3 * MIN, error: "claude failed", tries: 1 } }),
    msg("q1", 3, { sender: "Murat", text: "Alex, yarın mı?", triagedAt: NOW - MIN, ask: { at: NOW - 2 * MIN, draft: "da1" } }),
    msg("q2", 2, { text: "Alex?", triagedAt: NOW - MIN, ask: { at: NOW - MIN, error: "claude failed", tries: 2, final: true } }),
  ];
  const p = page({ messages, drafts }).page;
  const of = (id) => p.messages.find((m) => m.id === id);
  assert.deepEqual(of("out1").sent, { by: "mana", draft: "dm1", from: "mana", mana: true, answers: "a1" });
  assert.deepEqual([of("a1").reply, of("a2").reply, of("a3").reply, of("a4").reply], [undefined, { kind: "mana", status: "limit" }, { kind: "mana", status: "none" }, undefined]);
  assert.deepEqual([of("q1").reply, of("q2").reply], [undefined, { kind: "ask", status: "error", error: "claude failed" }]);
  assert.deepEqual(p.drafts.map((d) => [d.id, d.answers, d.asker, d.mana]), [["da1", "q1", "Murat", undefined]], "the sent answer is its message; the waiting draft says whom it answers");
});
