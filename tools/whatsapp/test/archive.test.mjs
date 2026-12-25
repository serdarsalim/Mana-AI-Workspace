// lib/archive.mjs: every message that has left state.json, kept for good, a file a month. What the watcher does with it
// is in test/watcher.test.mjs.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendArchive, nameNow, readArchive, when } from "../lib/archive.mjs";

const G = "Quote portal";
const DAY = 86_400_000;
const NOW = Date.UTC(2027, 0, 10, 12, 0);
const msg = (id, ts, extra = {}) => ({ id, group: G, sender: "Elif", ts, text: `text ${id}`, links: [], out: false, seenAt: ts + 5_000, triagedAt: ts + 60_000, ...extra });
const ids = (list) => [...list].map((m) => m.id);

/** A test with an archive folder that isn't there yet. */
const kept = (name, fn) => test(name, () => {
  const home = mkdtempSync(join(tmpdir(), "wa-archive-"));
  try { return fn(join(home, "archive")); } finally { rmSync(home, { recursive: true, force: true }); }
});

kept("a message goes into its month's file, whole, and only the owner can read it", (dir) => {
  const m = msg("a", Date.UTC(2026, 11, 7, 9), { text: "Şu düğme çalışmıyor\nbakar mısın?", links: ["https://example.com"], attachment: { type: "photo", key: "a.jpg" }, triage: { kind: "issue" } });
  appendArchive(dir, [], NOW);
  assert.equal(ids(readArchive(dir, G)).length, 0, "no folder yet, and nothing in it");
  appendArchive(dir, [m, msg("nye", Date.UTC(2026, 11, 31, 23, 59)), msg("ny", Date.UTC(2027, 0, 1)), msg("untimed", 0, { seenAt: Date.UTC(2026, 10, 3) })], NOW);
  assert.deepEqual(readdirSync(dir).sort(), ["2026-11.jsonl", "2026-12.jsonl", "2027-01.jsonl"], "by its own time in UTC, or when it was seen");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "2026-12.jsonl"), "utf8").split("\n")[0]), { ...m, archivedAt: NOW });
  assert.deepEqual([statSync(dir).mode & 0o777, statSync(join(dir, "2026-12.jsonl")).mode & 0o777], [0o700, 0o600]);
  assert.deepEqual(ids(readArchive(dir, G)), ["ny", "nye", "a", "untimed"]);
});

kept("a chat's messages come newest first, its own only; those of one minute in the order they came", (dir) => {
  const t = Date.UTC(2026, 11, 7, 9);
  appendArchive(dir, [msg("a", t), msg("x", t, { group: "Ops", sender: G }), msg("b", t + 60_000), msg("c", t + 60_000)], NOW);
  appendArchive(dir, [msg("late", t - 60_000), msg("d", t + 60_000), msg("next", t + 31 * DAY)], NOW + 1);
  assert.deepEqual(ids(readArchive(dir, G)), ["next", "d", "c", "b", "a", "late"]);
  assert.deepEqual(ids(readArchive(dir, "Ops")), ["x"], "a sender called like a chat isn't one");
  assert.deepEqual(ids(readArchive(dir, "Nobody")), []);
});

kept("it starts at a message, stops at a time, and leaves out what the caller has", (dir) => {
  const t = Date.UTC(2026, 11, 7, 9);
  appendArchive(dir, [0, 1, 2, 40, 41].map((d) => msg(`d${d}`, t + d * DAY)), NOW);
  assert.deepEqual(ids(readArchive(dir, G, { from: "d40" })), ["d40", "d2", "d1", "d0"], "the message itself, and what's before it");
  assert.deepEqual(ids(readArchive(dir, G, { from: "gone" })), [], "nothing before a message it doesn't have");
  assert.deepEqual(ids(readArchive(dir, G, { since: t + 2 * DAY })), ["d41", "d40", "d2"]);
  assert.deepEqual(ids(readArchive(dir, G, { skip: new Set(["d41", "d1"]) })), ["d40", "d2", "d0"]);
});

kept("a month is read only when somebody gets that far", (dir) => {
  const t = Date.UTC(2026, 11, 7, 9);
  appendArchive(dir, [msg("new", t), msg("newer", t + DAY)], NOW);
  mkdirSync(join(dir, "2026-11.jsonl")); // no file: reading it fails
  mkdirSync(join(dir, "attachments"));
  const list = readArchive(dir, G);
  assert.deepEqual([list.next().value.id, list.next().value.id], ["newer", "new"]);
  assert.throws(() => list.next(), { code: "EISDIR" });
  assert.deepEqual(ids(readArchive(dir, G, { since: Date.UTC(2026, 11, 1) })), ["newer", "new"], "nor is one from before the time asked for");
});

kept("a message that's there twice comes once, as it was the first time", (dir) => {
  const t = Date.UTC(2026, 11, 7, 9);
  appendArchive(dir, [msg("a", t), msg("b", t + 60_000)], NOW);
  appendArchive(dir, [msg("a", t), msg("b", t + 60_000)], NOW + DAY); // state.json wasn't saved after the first time
  appendArchive(dir, [msg("a", t, { history: true, triagedAt: null })], NOW + 90 * DAY); // shown by WhatsApp again, long after
  assert.deepEqual([...readArchive(dir, G)].map((m) => [m.id, m.triagedAt, m.history]), [["b", t + 120_000, undefined], ["a", t + 60_000, undefined]]);
});

kept("a line that was cut off costs only itself", (dir) => {
  const t = Date.UTC(2026, 11, 7, 9);
  appendArchive(dir, [msg("a", t)], NOW);
  appendFileSync(join(dir, "2026-12.jsonl"), JSON.stringify(msg("b", t + 60_000)).slice(0, 80));
  appendArchive(dir, [msg("b", t + 60_000), msg("c", t + 120_000)], NOW + 1);
  assert.deepEqual(ids(readArchive(dir, G)), ["c", "b", "a"]);
  assert.equal(readFileSync(join(dir, "2026-12.jsonl"), "utf8").split("\n").length, 5, "four lines, the cut one among them");
});

kept("what can't be written throws, and a time that makes no sense doesn't", (dir) => {
  appendArchive(dir, [msg("far", 1e15), msg("before", -1e15)], NOW);
  assert.deepEqual(ids(readArchive(dir, G)), ["far", "before"]);
  writeFileSync(`${dir}-file`, "");
  assert.throws(() => appendArchive(`${dir}-file`, [msg("a", 1)], NOW));
  rmSync(`${dir}-file`);
});

kept("a renamed chat finds its messages, and another that took its old name doesn't", (dir) => {
  const t = Date.UTC(2026, 11, 7, 9);
  // "Quote portal" is archived, renamed twice, and then a new chat gets its first name and is archived too.
  const renames = [{ from: G, to: "Quotes", at: NOW + DAY }, { from: "Quotes", to: "Quotes 2027", at: NOW + 2 * DAY }];
  appendArchive(dir, [msg("a", t)], NOW);
  appendArchive(dir, [msg("b", t + 60_000, { group: "Quotes" })], NOW + DAY + 1);
  appendArchive(dir, [msg("c", t + 120_000, { group: "Quotes 2027" }), msg("other", t + 60_000)], NOW + 3 * DAY);
  assert.deepEqual([...readArchive(dir, "Quotes 2027", { renames })].map((m) => [m.id, m.group]), [["c", "Quotes 2027"], ["b", "Quotes 2027"], ["a", "Quotes 2027"]]);
  assert.deepEqual(ids(readArchive(dir, G, { renames })), ["other"]);
  assert.deepEqual(ids(readArchive(dir, "Quotes", { renames })), []);
});

test("a name is followed from the time it was written down", () => {
  // Two chats change places: "A" becomes "B" after "B" became "C".
  const renames = [{ from: "B", to: "C", at: 10 }, { from: "A", to: "B", at: 20 }];
  assert.deepEqual(["A", "B", "C"].map((n) => nameNow(renames, n, 5)), ["B", "C", "C"]);
  assert.deepEqual(["B", "C"].map((n) => nameNow(renames, n, 30)), ["B", "C"], "written after both, it's what they're called now");
  assert.equal(nameNow([], "A", 0), "A");
});

test("when: a message's own time, or when it was seen", () => {
  assert.deepEqual([when({ ts: 5, seenAt: 9 }), when({ ts: 0, seenAt: 9 }), when({})], [5, 9, 0]);
});
