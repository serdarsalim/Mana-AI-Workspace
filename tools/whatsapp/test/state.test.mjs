import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, statSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  emptyState, normalizeState, loadState, saveState, mergeRead, leaving, prune, markTriaged, groupCounts, historyCutoff, renameChat, noteAdded,
  canTriage, noteFailure, noteSuccess, cachedAnswer, rememberAnswer, noteIssues, recentIssues, notePause, KEEP_IDS, KEEP_MS, HISTORY_MARGIN_MS, PAUSE_MS,
} from "../lib/state.mjs";

const G = "Automation Check";
const NOW = Date.UTC(2026, 11, 7, 3, 0);
const row = (id, ts = NOW - 60_000, extra = {}) => ({ id, ts, sender: "Elif", text: `text ${id}`, links: [], out: false, ...extra });
const PENDING = "[voice note, transcribing]";
const loadStateRoundTrip = (s) => normalizeState(JSON.parse(JSON.stringify(s)));

test("a group's first read is a baseline: what's on screen is kept as history, never news", () => {
  const s = emptyState();
  const r = mergeRead(s, G, [row("a"), row("b"), row("c")], NOW);
  assert.deepEqual([r.fresh.length, r.baseline, r.onScreen], [0, 3, 3]);
  assert.deepEqual(s.ids[G], ["a", "b", "c"]);
  assert.deepEqual(s.messages.map((m) => [m.id, m.history, m.firstRead, m.triagedAt, m.seenAt]), [["a", true, true, NOW, NOW], ["b", true, true, NOW, NOW], ["c", true, true, NOW, NOW]]);
  assert.deepEqual(s.messages[0], { id: "a", group: G, sender: "Elif", ts: NOW - 60_000, text: "text a", links: [], out: false, seenAt: NOW, triagedAt: NOW, history: true, firstRead: true });
  assert.deepEqual(groupCounts(s, G), { messages: 0, waiting: 0, voicePending: 0 }, "the counts are news only");
});

test("a baseline's voice note is kept with its length, never fetched; times run in screen order", () => {
  const s = emptyState();
  const days = 3 * 86_400_000;
  mergeRead(s, G, [
    { id: "lead", ts: 0, sender: "Elif", text: "[media]", links: [], out: false },
    row("t1", NOW - days),
    { id: "v", ts: NOW - 60_000, sender: "Murat", text: "[voice note]", links: [], out: false, voice: true, duration: "0:42" },
    row("t2", NOW - days + 60_000),
  ], NOW);
  const v = s.messages.find((m) => m.id === "v");
  assert.deepEqual([v.voice, v.text, v.history, v.firstRead], [{ status: "skipped", seconds: 42 }, "[voice note]", true, true]);
  assert.deepEqual(s.messages.map((m) => m.ts), [NOW - days, NOW - days, NOW - days + 60_000, NOW - days + 60_000], "a row is never later than the one under it; one with no time takes the first known");
  assert.deepEqual(groupCounts(s, G).voicePending, 0);
});

test("a first read: what was sent since the chat was added is news, a voice note is transcribed", () => {
  const s = emptyState();
  const added = NOW - 120_000 + 31_000; // half a minute past the minute
  assert.equal(noteAdded(s, [{ name: G }], added), true);
  assert.equal(noteAdded(s, [{ name: G }], NOW), false, "the first time counts");
  assert.equal(loadStateRoundTrip(s).added[G], added, "kept over a restart");
  const note = (id, ts) => ({ id, ts, sender: "", text: "[voice note]", links: [], out: true, voice: true, duration: "1:06" });
  const rows = [row("old", NOW - 3_600_000), note("oldnote", NOW - 180_000), note("new", NOW - 60_000), row("newer", NOW - 60_000)];
  const r = mergeRead(s, G, rows, NOW, { since: s.added[G] });
  assert.deepEqual([r.baseline, r.fresh.map((m) => m.id)], [2, ["new", "newer"]]);
  assert.deepEqual(s.messages.map((m) => [m.id, m.history, m.triagedAt === null, m.voice?.status]), [["old", true, false, undefined], ["oldnote", true, false, "skipped"], ["new", undefined, true, "pending"], ["newer", undefined, true, undefined]]);
  assert.deepEqual(s.ids[G], ["old", "oldnote", "new", "newer"]);
  assert.equal(mergeRead(s, G, rows, NOW + 1000, { since: s.added[G] }).fresh.length, 0, "read again: nothing new");
  noteAdded(s, [{ name: G }], NOW);
  assert.deepEqual(s.added, {}, "forgotten once it's read");
});

test("a first read: a chat whose first message comes after it was added, and an old voice note dated today", () => {
  const s = emptyState();
  assert.deepEqual(mergeRead(s, G, [row("a", NOW)], NOW, { since: NOW - 30_000 }).fresh.map((m) => m.id), ["a"]);
  // A voice note from days ago has today's date with its own HH:MM: still to come, so it's old.
  const old = { id: "v", ts: NOW + 600_000, sender: "Murat", text: "[voice note]", links: [], out: false, voice: true, duration: "0:42" };
  const r = mergeRead(s, "Other", [row("t", NOW - 86_400_000), old], NOW, { since: NOW - 60_000 });
  assert.deepEqual([r.baseline, r.fresh.length], [2, 0]);
  noteAdded(s, [{ name: "Third" }], NOW);
  noteAdded(s, [], NOW);
  assert.deepEqual(s.added, {}, "a chat taken off the list before its first read is forgotten");
});

test("an empty first read doesn't count as the baseline", () => {
  const s = emptyState();
  mergeRead(s, G, [], NOW);
  assert.equal(s.ids[G], undefined);
  assert.equal(mergeRead(s, G, [row("a")], NOW).baseline, 1, "the next read with rows is the baseline");
});

test("re-reads don't duplicate: only new ids become messages", () => {
  const s = emptyState();
  mergeRead(s, G, [row("a"), row("b")], NOW);
  const r1 = mergeRead(s, G, [row("a"), row("b"), row("c"), row("d")], NOW + 90_000);
  assert.deepEqual(r1.fresh.map((m) => m.id), ["c", "d"]);
  const r2 = mergeRead(s, G, [row("b"), row("c"), row("d")], NOW + 180_000);
  assert.equal(r2.fresh.length, 0);
  assert.deepEqual(s.messages.map((m) => [m.id, !!m.history]), [["a", true], ["b", true], ["c", false], ["d", false]]);
  assert.deepEqual(s.messages[2], { id: "c", group: G, sender: "Elif", ts: NOW - 60_000, text: "text c", links: [], out: false, seenAt: NOW + 90_000, triagedAt: null });
});

test("a forwarded message stays marked: in the history, as news, seen late, and when a later read misses the mark", () => {
  const s = emptyState();
  mergeRead(s, G, [row("a", undefined, { forwarded: true }), row("b")], NOW);
  mergeRead(s, G, [row("a"), row("b"), row("c", undefined, { forwarded: true }), row("d"), row("e", undefined, { forwarded: "yes" })], NOW + 90_000);
  mergeRead(s, G, [row("c"), row("d", undefined, { forwarded: true })], NOW + 180_000);
  assert.deepEqual(loadStateRoundTrip(s).messages.map((m) => [m.id, m.forwarded]), [["a", true], ["b", undefined], ["c", true], ["d", true], ["e", undefined]]);
});

test("a message kept with only its start gets the rest once a read has it, and nothing else about it changes", () => {
  const s = emptyState();
  const start = `(reply to: Offer) ${"All my chats are in German. ".repeat(27)}`.trim();
  const whole = `${start}\nShould it be a new agent? https://a.example/plan`;
  mergeRead(s, G, [], NOW, { baseline: false });
  mergeRead(s, G, [row("cut", NOW, { text: `${start}…` }), row("list", NOW, { text: `${start}\n…` }), row("short", NOW, { text: "Well…" }), row("other", NOW, { text: `${start}…` })], NOW, { baseline: false });
  const m = Object.fromEntries(s.messages.map((x) => [x.id, x]));
  m.cut.triagedAt = NOW;
  const r = mergeRead(s, G, [row("cut", NOW, { text: whole, links: ["https://a.example/plan"] }), row("list", NOW, { text: whole }), row("short", NOW, { text: "Well… no." }), row("other", NOW, { text: `Something else ${whole}` })], NOW + 60_000, { baseline: false });
  assert.deepEqual([r.fresh.length, m.cut.text, m.cut.links, m.cut.triagedAt, m.list.text], [0, whole, ["https://a.example/plan"], NOW, whole], "no news of it, and it isn't sorted again");
  assert.deepEqual([m.short.text, m.other.text], ["Well…", `${start}…`], "a text that only ends so, and one that isn't the same");
  mergeRead(s, G, [row("cut", NOW, { text: `${start}…` })], NOW + 120_000, { baseline: false });
  assert.equal(m.cut.text, whole, "a later read that sees only the start takes nothing back");
});

test("a message without a time takes the time it was seen; fixture rows can bring seenAt", () => {
  const s = emptyState();
  const r = mergeRead(s, G, [row("a", 0), row("b", 5, { seenAt: 1234 }), { id: "c" }, { nope: 1 }, null], NOW, { baseline: false });
  assert.deepEqual(r.fresh.map((m) => [m.id, m.ts, m.seenAt]), [["a", NOW, NOW], ["b", 5, 1234], ["c", NOW, NOW]]);
  assert.equal(r.fresh[2].text, "");
  assert.deepEqual(r.fresh[2].links, []);
});

test("a suggested reply he's done with is remembered as long as its messages are kept", () => {
  const s = emptyState();
  Object.assign(s.suggested, { "k1:Portal::1": NOW, "k2:Portal::2": NOW - 31 * 86_400_000 });
  prune(s, NOW);
  assert.deepEqual(loadStateRoundTrip(s).suggested, { "k1:Portal::1": NOW });
  assert.deepEqual(normalizeState({ version: 1, suggested: { a: "yes", b: 0, c: 5 } }).suggested, { c: 5 });
});

test("the id list keeps the last 2000 per group", () => {
  const s = emptyState();
  mergeRead(s, G, [row("x0")], NOW);
  for (let batch = 0; batch < 5; batch++) mergeRead(s, G, Array.from({ length: 500 }, (_, i) => row(`m${batch * 500 + i}`)), NOW);
  assert.equal(s.ids[G].length, KEEP_IDS);
  assert.equal(s.ids[G].at(-1), "m2499");
  assert.ok(!s.ids[G].includes("x0") && !s.ids[G].includes("m0"));
});

test("history WhatsApp Web loads late is noted but isn't news", () => {
  const s = emptyState();
  mergeRead(s, G, [row("a")], NOW);
  s.lastRead[G] = NOW;
  assert.equal(historyCutoff(s, G), NOW - HISTORY_MARGIN_MS);
  assert.equal(historyCutoff(s, "never read"), 0);
  const r = mergeRead(s, G, [row("old", NOW - 2 * 86_400_000), row("new", NOW + 60_000), row("late", NOW - 30 * 60_000)], NOW + 90_000, { historyBefore: historyCutoff(s, G) });
  assert.deepEqual(r.fresh.map((m) => m.id), ["new", "late"], "a message sent half an hour before the last read can still be news");
  assert.equal(r.history, 1);
  assert.ok(s.ids[G].includes("old"));
  const old = s.messages.find((m) => m.id === "old");
  assert.deepEqual([old.history, old.firstRead, old.triagedAt, old.ts], [true, undefined, NOW + 90_000, NOW - 2 * 86_400_000], "kept as history, at its own time");
  assert.equal(mergeRead(s, G, [row("old", NOW - 2 * 86_400_000)], NOW + 180_000, { historyBefore: historyCutoff(s, G) }).history, 0, "and it isn't counted twice");
  assert.equal(s.messages.filter((m) => m.id === "old").length, 1);
});

test("prune drops messages seen over 30 days ago, triaged or not, and day-old answers", () => {
  const s = emptyState();
  const m = (id, ageDays, triagedAt = null) => ({ id, group: G, ts: 1, text: "", links: [], seenAt: NOW - ageDays * 86_400_000, triagedAt });
  s.messages = [m("old-open", 31), m("old-done", 31, 5), m("young-open", 29), m("young-done", 1, 5)];
  s.ids[G] = Array.from({ length: KEEP_IDS + 10 }, (_, i) => `i${i}`);
  rememberAnswer(s, G, ["a"], [], 0, NOW - 25 * 3_600_000);
  rememberAnswer(s, "Other", ["b"], [], 0, NOW - 3_600_000);
  assert.deepEqual(leaving(s, NOW).map((x) => x.id), ["old-open", "old-done"], "what the archive gets first");
  assert.equal(s.messages.length, 4, "and nothing goes by asking");
  assert.equal(prune(s, NOW), 2);
  assert.deepEqual(s.messages.map((x) => x.id), ["young-open", "young-done"]);
  assert.deepEqual(leaving(s, NOW), []);
  assert.equal(s.ids[G].length, KEEP_IDS);
  assert.deepEqual(Object.keys(s.answers), ["Other"]);
  assert.equal(prune(s, NOW, KEEP_MS), 0);
});

test("prune drops history by its own time: a first read can hold month-old messages", () => {
  const s = emptyState();
  const day = 86_400_000;
  const m = (id, tsDays, seenDays, extra = {}) => ({ id, group: G, ts: NOW - tsDays * day, text: "", links: [], seenAt: NOW - seenDays * day, triagedAt: NOW - seenDays * day, ...extra });
  s.messages = [
    m("old-history", 31, 0, { history: true, firstRead: true }),
    m("young-history", 29, 0, { history: true }),
    m("old-news-seen-late", 31, 1),
  ];
  assert.deepEqual(leaving(s, NOW).map((x) => x.id), ["old-history"]);
  assert.equal(prune(s, NOW), 1);
  assert.deepEqual(s.messages.map((x) => x.id), ["young-history", "old-news-seen-late"], "news still goes by when it was seen");
});

test("markTriaged marks only that group's messages and clears its kept answer", () => {
  const s = emptyState();
  s.messages = [{ id: "a", group: G }, { id: "b", group: G }, { id: "a", group: "Other" }];
  rememberAnswer(s, G, ["a", "b"], [], 0, NOW);
  markTriaged(s, G, ["a"], NOW);
  assert.deepEqual(s.messages.map((x) => x.triagedAt ?? null), [NOW, null, null]);
  assert.equal(s.answers[G], undefined);
  assert.deepEqual(groupCounts(s, G), { messages: 2, waiting: 1, voicePending: 0 });
  assert.deepEqual(groupCounts(s, "nobody"), { messages: 0, waiting: 0, voicePending: 0 });
});

test("a voice note's row becomes a message with its voice field and marker", () => {
  const s = emptyState();
  mergeRead(s, G, [row("a")], NOW);
  const r = mergeRead(s, G, [row("a"), row("v", NOW, { text: "[voice note]", voice: true, duration: "2:48" }), row("t")], NOW + 90_000);
  assert.deepEqual(r.fresh.map((m) => m.text), [PENDING, "text t"]);
  assert.deepEqual(r.fresh[0].voice, { since: NOW + 90_000, attempts: 0, runs: 0, seconds: 168, status: "pending" });
  assert.equal(r.fresh[1].voice, undefined, "a text message has no voice field");
  assert.deepEqual(groupCounts(s, G), { messages: 2, waiting: 2, voicePending: 1 });
  const off = mergeRead(s, G, [row("w", NOW, { voice: true })], NOW + 180_000, { voiceOff: "transcription is off for this chat" });
  assert.deepEqual([off.fresh[0].voice.status, off.fresh[0].text], ["failed", "[voice note, not transcribed: transcription is off for this chat]"]);
  const fixture = mergeRead(s, G, [row("x", NOW, { voice: { status: "done" }, text: "[voice, transcribed] Merhaba" })], NOW + 270_000, { voiceOff: "whisper not installed" });
  assert.deepEqual([fixture.fresh[0].voice.status, fixture.fresh[0].text], ["done", "[voice, transcribed] Merhaba"]);
  assert.deepEqual(loadStateRoundTrip(s).messages.find((m) => m.id === "v").voice.status, "pending", "the voice field survives a save");
});

test("failures back off: 2 minutes, 5 minutes, then an hour with one ping", () => {
  const s = emptyState();
  assert.equal(canTriage(s, G, NOW), true);
  const f1 = noteFailure(s, G, "claude: down", NOW);
  assert.deepEqual([f1.count, f1.nextAt - NOW, f1.notify], [1, 2 * 60_000, false]);
  assert.equal(canTriage(s, G, NOW + 60_000), false);
  assert.equal(canTriage(s, G, NOW + 2 * 60_000), true);
  const f2 = noteFailure(s, G, "claude: down", NOW);
  assert.deepEqual([f2.count, f2.nextAt - NOW, f2.notify], [2, 5 * 60_000, false]);
  const f3 = noteFailure(s, G, "claude: down", NOW);
  assert.deepEqual([f3.count, f3.nextAt - NOW, f3.notify], [3, PAUSE_MS, true]);
  const f4 = noteFailure(s, G, "claude: down", NOW);
  assert.deepEqual([f4.count, f4.nextAt - NOW, f4.notify], [4, PAUSE_MS, false], "one ping per streak");
  assert.equal(canTriage(s, "Other", NOW), true, "another group isn't held up");
  noteSuccess(s, G);
  assert.equal(canTriage(s, G, NOW), true);
  assert.equal(noteFailure(s, G, "x", NOW).count, 1, "a success starts a new streak");
});

test("a kept answer is reused only for exactly the same messages, within a day", () => {
  const s = emptyState();
  rememberAnswer(s, G, ["a", "b"], [{ kind: "skip" }], 0.02, NOW);
  assert.equal(cachedAnswer(s, G, ["a", "b"], NOW + 3_600_000).costUsd, 0.02);
  assert.equal(cachedAnswer(s, G, ["a", "b", "c"], NOW), null);
  assert.equal(cachedAnswer(s, G, ["b", "a"], NOW), null);
  assert.equal(cachedAnswer(s, G, ["a", "b"], NOW + 25 * 3_600_000), null);
  assert.equal(cachedAnswer(s, "Other", ["a", "b"], NOW), null);
});

test("state files: atomic save, private, round trip; a broken file is moved aside", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-state-"));
  try {
    const file = join(dir, "sub", "state.json");
    assert.deepEqual(loadState(file), emptyState());
    const s = emptyState();
    mergeRead(s, G, [row("a")], NOW, { baseline: false });
    saveState(file, s);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(join(dir, "sub")), ["state.json"], "no temp file left behind");
    assert.deepEqual(loadState(file), s);
    writeFileSync(file, "{ not json");
    const logs = [];
    assert.deepEqual(loadState(file, (l) => logs.push(l)), emptyState());
    assert.match(logs[0], /didn't parse/);
    assert.ok(readdirSync(join(dir, "sub")).some((f) => f.startsWith("state.json.bad-")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("normalizeState drops what it can't use", () => {
  const s = normalizeState({ messages: [{ id: "a", group: G }, { id: 1 }, null], ids: { [G]: ["a", 2], bad: "x" }, lastRead: [], failures: null });
  assert.deepEqual(s, { ...emptyState(), messages: [{ id: "a", group: G }], ids: { [G]: ["a"] } });
  assert.deepEqual(normalizeState("x"), emptyState());
  assert.deepEqual(normalizeState({ chatIds: { [G]: "120363041234567890@g.us", bad: 3 }, renamed: { Old: G, x: null } }).chatIds, { [G]: "120363041234567890@g.us" });
  const t = normalizeState({ paused: { [G]: NOW, bad: "x", zero: 0 }, rebase: { [G]: NOW }, replies: { [G]: { mana: NOW, ask: "x" }, Empty: { ask: null }, bad: 3 } });
  assert.deepEqual([t.paused, t.rebase, t.replies], [{ [G]: NOW }, { [G]: NOW }, { [G]: { mana: NOW } }]);
});

test("a failure from an older version is tried again at once, and its kept answer asked for again", () => {
  const raw = "sheet: sheets GET 1Ab/values/Old%20tab!B:K: HTTP 400 {\"error\":{\"message\":\"Unable to parse range\"}}";
  const s = normalizeState({ failures: { [G]: { count: 31, nextAt: NOW + 50 * 60_000, error: raw, at: NOW, notified: true } }, answers: { [G]: { ids: ["a"], items: [{ kind: "issue", problem: "x", update: null }], costUsd: 0.1, at: NOW } } });
  assert.deepEqual([s.failures[G], canTriage(s, G, NOW), s.answers], [{ count: 31, nextAt: 0, says: "Mana is trying again now.", at: NOW, notified: true }, true, {}]);
  assert.deepEqual(normalizeState(JSON.parse(JSON.stringify(s))).failures, s.failures);
});

test("a chat renamed in groups.json keeps what the watcher knows about it", () => {
  const s = normalizeState({
    messages: [{ id: "a", group: "Old" }, { id: "b", group: "Old" }, { id: "c", group: "Other" }],
    ids: { Old: ["a", "b"], New: ["z"] }, lastRead: { Old: 5, New: 3 }, failures: { Old: { count: 2, says: "x" } }, answers: { Old: { version: 2, ids: ["a"] } }, renamed: { Older: "Old" },
    paused: { Old: 7 }, replies: { Old: { mana: 8 } },
  });
  assert.equal(renameChat(s, "Old", "New", NOW), 2);
  assert.deepEqual([s.paused, s.replies], [{ New: 7 }, { New: { mana: 8 } }], "a paused chat stays paused under its new name");
  assert.deepEqual(s.messages.map((m) => m.group), ["New", "New", "Other"]);
  assert.deepEqual([s.ids, s.lastRead, s.failures, s.answers], [{ New: ["z", "a", "b"] }, { New: 5 }, { New: { count: 2, says: "x" } }, { New: { version: 2, ids: ["a"] } }]);
  assert.deepEqual(s.renamed, { Older: "New", Old: "New" }, "an older name follows to the newest");
  assert.equal(renameChat(s, "New", "New"), 0);
  renameChat(s, "New", "Old", NOW + 5); // and back, as when he undoes it
  assert.deepEqual(loadStateRoundTrip(s).renames, [{ from: "Old", to: "New", at: NOW }, { from: "New", to: "Old", at: NOW + 5 }], "each rename and when, for the archived messages, which keep the name they had");
  assert.deepEqual(normalizeState({ renames: [{ from: "a", to: "b" }, null, { from: 3, to: "b", at: 1 }] }).renames, []);
  assert.equal(JSON.parse(readFileSync(new URL("../groups.example.json", import.meta.url), "utf8")).groups.length, 1);
});

test("a chat without a sheet: Mana numbers its issues, an update keeps its number, a number never comes back", () => {
  const s = emptyState();
  const DAY = 86_400_000;
  const first = noteIssues(s, G, [{ kind: "issue", who: "Elif", problem: "Takvim boş" }, { kind: "issue", who: "Murat", problem: "Form" }], { now: NOW, date: "07.12.2026" });
  assert.deepEqual(first.items.map((it) => [it.no, it.updated]), [[1, undefined], [2, undefined]]);
  assert.deepEqual(recentIssues(s, G, NOW), [
    { no: 1, date: "07.12.2026", who: "Elif", problem: "Takvim boş" },
    { no: 2, date: "07.12.2026", who: "Murat", problem: "Form" },
  ]);
  // Claude says one goes on, names one that isn't there, and finds one new.
  const later = noteIssues(s, G, [{ kind: "issue", update: 2, problem: "Yine" }, { kind: "issue", update: 9, problem: "x" }, { kind: "issue", problem: "Yeni" }], { now: NOW + DAY, date: "08.12.2026" });
  assert.deepEqual(later.items.map((it) => [it.no, it.updated ?? false, "update" in it]), [[2, true, false], [3, false, false], [4, false, false]]);
  assert.deepEqual(later.missing, [9]);
  assert.equal(s.issues[G].items.find((x) => x.no === 2).problem, "Form", "an update keeps the issue's first words");
  // Past two weeks it's not shown to Claude; past 30 days it's gone, and its number is never given again.
  assert.deepEqual(recentIssues(s, G, NOW + 15 * DAY).map((r) => r.no), [2, 3, 4], "1 was last touched 15 days ago");
  assert.deepEqual(recentIssues(s, G, NOW + 16 * DAY), []);
  prune(s, NOW + 31 * DAY);
  assert.deepEqual(s.issues[G].items, []);
  assert.deepEqual(noteIssues(s, G, [{ kind: "issue", problem: "Sonra" }], { now: NOW + 32 * DAY, date: "08.01.2027" }).items[0].no, 5);
  // Renamed, the book goes with the chat.
  renameChat(s, G, "Ops");
  assert.equal(s.issues.Ops.seq, 5);
  assert.equal(s.issues[G], undefined);
  assert.deepEqual(recentIssues(s, "Nobody", NOW), []);
});

test("Pause: what waited for a triage is marked done, never acted on; Resume keeps what came in meanwhile as read", () => {
  const s = emptyState();
  mergeRead(s, G, [row("a")], NOW - 10 * 60_000);
  const before = mergeRead(s, G, [row("a"), row("b", NOW - 4 * 60_000)], NOW - 3 * 60_000);
  assert.equal(before.fresh.length, 1);
  s.answers[G] = { ids: ["b"], at: NOW };
  const paused = notePause(s, [{ name: G, paused: true }, { name: "Other" }], NOW);
  assert.deepEqual(paused, { paused: [{ name: G, ids: ["b"] }], resumed: [] });
  const b = s.messages.find((m) => m.id === "b");
  assert.deepEqual([b.triagedAt, b.paused, s.paused[G], s.answers[G]], [NOW, true, NOW, undefined]);
  assert.deepEqual(notePause(s, [{ name: G, paused: true }], NOW + 1000), { paused: [], resumed: [] }, "seen paused again: nothing new");

  const resumedAt = NOW + 60 * 60_000;
  assert.deepEqual(notePause(s, [{ name: G }], resumedAt), { paused: [], resumed: [G] });
  assert.deepEqual([s.paused[G], s.rebase[G]], [undefined, resumedAt]);
  // The first read after it: what came in while the chat was paused is history, marked paused; a message after the
  // Resume is news.
  const r = mergeRead(s, G, [row("a"), row("b"), row("c", NOW + 30 * 60_000), row("d", 0), row("e", resumedAt + 60_000)], resumedAt + 2 * 60_000, { rebase: s.rebase[G] });
  assert.deepEqual([r.fresh.map((m) => m.id), r.paused], [["e"], 2]);
  const kept = s.messages.filter((m) => m.id === "c" || m.id === "d");
  assert.deepEqual(kept.map((m) => [m.id, m.history, m.paused, m.triagedAt != null]), [["c", true, true, true], ["d", true, true, true]]);
  assert.equal(kept[1].ts, resumedAt + 2 * 60_000, "a row with no time takes the read's");
  assert.deepEqual(groupCounts(s, G), { messages: 2, waiting: 1, voicePending: 0 }, "only the message after the Resume waits");
});

test("Pause: a chat gone from the list forgets it was paused; a pause before its first read changes nothing there", () => {
  const s = emptyState();
  notePause(s, [{ name: G, paused: true }], NOW);
  notePause(s, [{ name: G }], NOW + 1);
  assert.deepEqual([s.paused, s.rebase], [{}, { [G]: NOW + 1 }]);
  notePause(s, [], NOW + 2);
  assert.deepEqual([s.paused, s.rebase], [{}, {}]);
  // A chat never read before has its first read as a baseline, rebase or not.
  const r = mergeRead(s, G, [row("a"), row("b")], NOW + 3, { rebase: NOW + 1 });
  assert.deepEqual([r.baseline, r.paused, r.fresh.length], [2, 0, 0]);
});
