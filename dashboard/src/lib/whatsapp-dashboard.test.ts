// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
  DISMISSED_KEEP_MS, DRAFTS_SHOWN, FAILED_SHOWN, PREVIEW_CHARS, buildDashboard, dismissFailed, emptyCounts, failedSends, readDismissed,
  routeWhatsappDashboard, sentKind, sentTicks, stateTicks, tally, waitingDrafts, type Tick,
} from "./whatsapp-dashboard";
import type { WhatsappDashboard } from "./whatsapp-dashboard-types";

const TZ = "Asia/Singapore"; // UTC+8, no summer time
const at = (local: string) => Date.parse(`${local}+08:00`);
const NOW = at("2026-12-09T10:00:00");
const HOUR = 3_600_000;
const iso = (t: number) => new Date(t).toISOString();
const YESTERDAY = at("2026-12-08T23:30:00");
const KEY = "0123456789abcdef0123456789abcdef";

const HOME = mkdtempSync(join(tmpdir(), "wa-dashboard-"));
process.on("exit", () => rmSync(HOME, { recursive: true, force: true }));

test("today is the calendar day in the zone; the past week is its last 7 days, today included", () => {
  const ticks: Tick[] = [
    { at: NOW - HOUR, key: "read" },
    { at: NOW + 5 * 60_000, key: "read" }, // a clock a little ahead: today
    { at: YESTERDAY, key: "read" },
    { at: at("2026-12-03T00:30:00"), key: "read" }, // 6 days ago
    { at: at("2026-12-02T23:59:00"), key: "read" }, // 7 days ago: out
    { at: Number.NaN, key: "read" },
    { at: NOW - HOUR, key: "rows", n: 3 },
    { at: NOW - HOUR, key: "costUsd", n: 0 },
  ];
  const c = tally(ticks, NOW, TZ);
  assert.equal(c.today.read, 2);
  assert.equal(c.week.read, 4);
  assert.equal(c.today.rows, 3);
  assert.equal(c.week.costUsd, 0);
  // The same moments seen from London: yesterday 23:30 in Singapore is 15:30 yesterday there too, but NOW is 02:00.
  assert.equal(tally(ticks, NOW, "Europe/London").today.read, 2);
});

test("a message read counts once, from another person, and never a chat's history", () => {
  const ticks = stateTicks({
    messages: [
      { id: "a", group: "Ops", out: false, seenAt: NOW - HOUR, ts: NOW - 2 * HOUR },
      { id: "b", group: "Ops", out: true, seenAt: NOW - HOUR },
      { id: "c", group: "Ops", out: false, history: true, firstRead: true, seenAt: NOW - HOUR },
      { id: "d", group: "Ops", out: false, seenAt: YESTERDAY, voice: { status: "done", since: NOW - HOUR / 2 } },
      { id: "e", group: "Ops", out: false, seenAt: NOW - 2 * HOUR, voice: { status: "pending", since: NOW - 2 * HOUR } },
      { id: "f", group: "Ops", out: false, history: true, voice: { status: "skipped" }, ts: NOW - HOUR },
      { id: "g", group: "Ops", out: true, seenAt: NOW - HOUR, voice: { status: "done", since: NOW - 600_000 } }, // his own note
      { id: "h", group: "Ops", ts: NOW - HOUR }, // no seenAt: its time
      "junk", null,
    ],
  });
  const c = tally(ticks, NOW, TZ);
  assert.equal(c.today.read, 3, "a, e and h");
  assert.equal(c.week.read, 4, "and d, read yesterday");
  assert.equal(c.today.voice, 2, "d's transcript came today, and his own note counts");
  assert.deepEqual(stateTicks(null), []);
  assert.deepEqual(stateTicks({ messages: "nope" }), []);
});

test("a send is counted by how it was approved, and a failure apart", () => {
  assert.equal(sentKind({ status: "sent", direct: true, by: "cockpit:slm" }), "sentTyped");
  assert.equal(sentKind({ status: "sent", approval: "yes, send that", by: "chat:claude-code" }), "sentOnChat");
  assert.equal(sentKind({ status: "sent", approval: "  " }), "sentApproved", "empty words aren't an approval");
  assert.equal(sentKind({ status: "sent", auto: true, kind: "transcript", by: "auto:transcribe" }), "sentVoice");
  assert.equal(sentKind({ status: "sent", direct: true, kind: "summary", replyTo: "v1", by: "cockpit:slm" }), "sentVoice", "Send to chat under a note");
  assert.equal(sentKind({ status: "sent", kind: "summary", by: "telegram:12345" }), "sentVoice", "an older reply he approved");
  assert.equal(sentKind({ status: "sent", by: "telegram:12345" }), "sentApproved");
  const c = tally(sentTicks([
    { at: iso(NOW - HOUR), status: "sent", direct: true },
    { at: iso(NOW - HOUR), status: "sent", approval: "go", auto: false },
    { at: iso(NOW - HOUR), status: "sent", auto: true },
    { at: iso(NOW - HOUR), status: "sent", by: "cockpit:slm" },
    { at: iso(YESTERDAY), status: "sent", by: "telegram:1" },
    { at: iso(NOW - 3 * HOUR), status: "failed", error: "not seen as sent" },
    { at: iso(NOW - HOUR), status: "rejected" },
    { at: "not a time", status: "sent" },
    "junk",
  ]), NOW, TZ);
  assert.deepEqual(c.today, { ...emptyCounts(), sentTyped: 1, sentOnChat: 1, sentVoice: 1, sentApproved: 1, sendFailed: 1 });
  assert.equal(c.week.sentApproved, 2);
});

test("replies: a draft answer counts once, an @mana's answer once it's sent, and every reply call's cost", () => {
  const state = {
    messages: [
      // Two questions to Alex, one draft answering both; the call's cost is on the batch's first.
      { id: "q1", group: "Ops", out: false, seenAt: NOW - 2 * HOUR, ask: { at: NOW - HOUR, draft: "a1aaaaaa", costUsd: 0.05 } },
      { id: "q2", group: "Ops", out: false, seenAt: NOW - 2 * HOUR, ask: { at: NOW - HOUR, draft: "a1aaaaaa" } },
      // Yesterday Claude found nothing to answer: no draft, but the call cost.
      { id: "q3", group: "Ops", out: false, seenAt: YESTERDAY, ask: { at: YESTERDAY, none: true, costUsd: 0.02 } },
      // Alex answered himself before the draft: no call.
      { id: "q4", group: "Team", out: false, seenAt: NOW - HOUR, ask: { at: NOW - HOUR / 2, answered: true } },
      // Two replies he asked for with the button, both calls' cost together.
      { id: "q5", group: "Team", out: false, seenAt: NOW - HOUR, ask: { at: NOW - HOUR / 2, suggested: 2, costUsd: 0.04 } },
      // An @mana answered (its draft is the send, counted from sent.jsonl), and one that wasn't.
      { id: "m1", group: "Ops", out: false, seenAt: NOW - HOUR, mana: { at: NOW - HOUR, draft: "m1aaaaaa", costUsd: 0.03 } },
      { id: "m2", group: "Ops", out: false, seenAt: NOW - HOUR, mana: { at: NOW - HOUR, skipped: "off" } },
      { id: "m3", group: "Ops", out: false, seenAt: NOW - HOUR, mana: { at: NOW - HOUR, error: "timed out", tries: 1, costUsd: "lots" } },
    ],
  };
  const c = tally(stateTicks(state), NOW, TZ);
  assert.equal(c.today.drafted, 3, "one draft for q1 and q2, and the two he asked for");
  assert.equal(c.week.drafted, 3);
  assert.equal(c.today.sentMana, 0, "an @mana's answer counts once it's sent");
  assert.equal(Math.round(c.today.costUsd * 100) / 100, 0.12);
  assert.equal(Math.round(c.week.costUsd * 100) / 100, 0.14);

  assert.equal(sentKind({ status: "sent", mana: true, auto: true, by: "auto:mana" }), "sentMana", "it goes on its own, and isn't a voice note's");
  const d = buildDashboard({
    state,
    triage: [{ at: iso(NOW - HOUR), group: "Ops", items: [{ kind: "issue", problem: "x" }], costUsd: 0.1 }],
    sent: [
      { at: iso(NOW - HOUR + 60_000), id: "m1aaaaaa", status: "sent", mana: true, auto: true, by: "auto:mana", chat: "Ops", text: "Mana: Yes, on Friday." },
      { at: iso(NOW - 10 * 60_000), id: "a1aaaaaa", status: "sent", from: "mana", by: "cockpit:slm", chat: "Ops", text: "Tomorrow at ten." },
    ],
    drafts: [],
  }, { now: NOW, tz: TZ });
  assert.deepEqual(d.counts.today, { ...emptyCounts(), read: 7, rows: 1, drafted: 3, sentMana: 1, sentApproved: 1, costUsd: 0.22 },
    "the draft answer he sent counts as approved; the triage's cost and the replies' add up");
});

test("drafts waiting: the last line per draft wins, expired ones go, oldest first, and never a key", () => {
  const lines = [
    { id: "d1aaaaaa", chat: "Ops", text: "first", status: "pending", createdAt: NOW - 2 * HOUR, expiresAt: NOW + 22 * HOUR, key: KEY },
    { id: "d2aaaaaa", chat: "Ops", text: `${"Merhaba ".repeat(30)}son`, status: "pending", from: "mcp:claude-code", createdAt: NOW - HOUR, expiresAt: NOW + 23 * HOUR, key: KEY },
    { id: "d3aaaaaa", chat: "Team", text: "Summary of the note", status: "pending", from: "transcribe", kind: "summary", createdAt: NOW - 3 * HOUR, expiresAt: NOW + 21 * HOUR, key: KEY },
    { id: "d4aaaaaa", chat: "Ops", text: "too late", status: "pending", createdAt: NOW - 30 * HOUR, expiresAt: NOW - 6 * HOUR, key: KEY },
    { id: "d1aaaaaa", chat: "Ops", text: "first", status: "sent", createdAt: NOW - 2 * HOUR, key: KEY },
    { id: "d5aaaaaa", chat: "Ops", text: "approved, on its way", status: "approved", createdAt: NOW - 60_000, key: KEY },
  ];
  const w = waitingDrafts(lines, NOW);
  assert.deepEqual(w.drafts.map((d) => d.chat), ["Team", "Ops"]);
  assert.equal(w.more, 0);
  assert.deepEqual(w.drafts[0], { chat: "Team", text: "Summary of the note", from: "transcribe", kind: "summary", at: NOW - 3 * HOUR });
  assert.equal(w.drafts[1]!.text.length, PREVIEW_CHARS);
  assert.ok(w.drafts[1]!.text.endsWith("…"));
  assert.equal(w.drafts[1]!.from, "mcp:claude-code");
  assert.ok(!JSON.stringify(w).includes(KEY), "a draft's key never leaves the Pro");
});

test("failed sends: the last 24 hours, newest first, with their draft's id", () => {
  const f = failedSends([
    { at: iso(NOW - 3 * HOUR), id: "f1aaaaaa", status: "failed", chat: "Ops", text: "Hello there", error: "not seen as sent" },
    { at: iso(NOW - HOUR), id: "f2aaaaaa", status: "failed", chat: "Team", text: "Yarın 10'da", error: "" },
    { at: iso(NOW - 30 * HOUR), id: "f3aaaaaa", status: "failed", chat: "Ops", text: "old", error: "chat not found" },
    { at: iso(NOW - HOUR), id: "f4aaaaaa", status: "sent", chat: "Ops", text: "fine" },
    { at: iso(NOW - 2 * HOUR), id: "../etc", status: "failed", chat: "Ops", text: "a foreign line" },
  ], NOW);
  assert.deepEqual(f, [
    { id: "f2aaaaaa", chat: "Team", text: "Yarın 10'da", error: "failed", at: NOW - HOUR },
    { id: "", chat: "Ops", text: "a foreign line", error: "failed", at: NOW - 2 * HOUR },
    { id: "f1aaaaaa", chat: "Ops", text: "Hello there", error: "not seen as sent", at: NOW - 3 * HOUR },
  ]);
});

test("a dismissed failed send leaves Waiting for you, and still counts as failed", () => {
  const sent = [
    { at: iso(NOW - 3 * HOUR), id: "f1aaaaaa", status: "failed", chat: "Ops", text: "Hello there", error: "not seen as sent" },
    { at: iso(NOW - HOUR), id: "f2aaaaaa", status: "failed", chat: "Team", text: "Yarın 10'da", error: "chat not found" },
  ];
  const d = buildDashboard({ state: null, triage: [], sent, drafts: [], dismissed: { f1aaaaaa: NOW - 60_000 } }, { now: NOW, tz: TZ });
  assert.deepEqual(d.failed.map((x) => x.id), ["f2aaaaaa"]);
  assert.equal(d.counts.today.sendFailed, 2, "the tile keeps what happened");
});

test("dismissed sends are kept on disk, a week at most, and a bad file reads as none", () => {
  const home = join(HOME, "dismiss-store");
  assert.deepEqual(readDismissed(home), {}, "nothing yet");
  dismissFailed(home, "old0aaaa", NOW - DISMISSED_KEEP_MS - 1);
  dismissFailed(home, "f1aaaaaa", NOW - HOUR);
  dismissFailed(home, "f2aaaaaa", NOW);
  assert.deepEqual(readDismissed(home), { f1aaaaaa: NOW - HOUR, f2aaaaaa: NOW }, "the one past a week went on the next write");
  assert.equal(statSync(join(home, "work", "dismissed.json")).mode & 0o777, 0o600);
  assert.throws(() => dismissFailed(home, "../../x", NOW));
  writeFileSync(join(home, "work", "dismissed.json"), "{torn");
  assert.deepEqual(readDismissed(home), {});
  writeFileSync(join(home, "work", "dismissed.json"), JSON.stringify({ failed: { "f1aaaaaa": "soon", "no/good": NOW, f2aaaaaa: NOW } }));
  assert.deepEqual(readDismissed(home), { f2aaaaaa: NOW });
});

test("rows and cost come from the triage log as the activity model counts them", () => {
  const d = buildDashboard({
    state: null,
    triage: [
      { at: iso(NOW - HOUR), group: "Ops", ids: ["a"], items: [{ kind: "issue", no: 5, problem: "x" }, { kind: "issue", no: 6, problem: "y" }, { kind: "skip", who: "A", reason: "thanks" }], range: "Ops!B5:K6", costUsd: 0.12345 },
      { at: iso(YESTERDAY), group: "Ops", items: [{ kind: "issue", problem: "z" }], costUsd: 0.05 },
      { at: iso(NOW - 10 * 24 * HOUR), group: "Ops", items: [{ kind: "issue", problem: "old" }], costUsd: 1 },
    ],
    sent: [], drafts: [],
  }, { now: NOW, tz: TZ });
  assert.equal(d.today, "2026-12-09");
  assert.equal(d.tz, TZ);
  assert.equal(d.counts.today.rows, 2);
  assert.equal(d.counts.week.rows, 3);
  assert.equal(d.counts.today.costUsd, 0.1235);
  assert.equal(d.counts.week.costUsd, 0.1735);
  // A zone that isn't one falls back to the server's.
  assert.ok(buildDashboard({ state: null, triage: [], sent: [], drafts: [] }, { now: NOW, tz: "Mars/Olympus" }).tz);
});

test("rows updated, tasks added and notes written; a chat with its sheet off files no rows", () => {
  const d = buildDashboard({
    state: null,
    triage: [
      // A sheet chat with its switches on: a new row with a new task and note, an update with its task already there
      // and a section added to its note, and a note that failed.
      { at: iso(NOW - HOUR), group: "Ops", items: [
        { kind: "issue", no: 7, row: 8, task: { id: 500, added: true, title: "Fix it" }, note: { name: "a.md", added: true } },
        { kind: "issue", no: 3, row: 4, updated: true, task: { id: 400 }, note: { name: "b.md", appended: true } },
        { kind: "issue", no: 8, row: 9, note: { error: "the cockpit said 500" } },
      ], range: "Ops!B8:K9", costUsd: 0.5, tasks: 1, notes: 2 },
      // A chat with its sheet off: Mana's own numbers, a task, no rows.
      { at: iso(YESTERDAY), group: "Team", sheet: false, items: [{ kind: "issue", no: 1, task: { id: 501, added: true, title: "Answer" } }, { kind: "issue", no: 2, updated: true }], range: "", costUsd: 0.1 },
    ],
    sent: [], drafts: [],
  }, { now: NOW, tz: TZ });
  assert.deepEqual(d.counts.today, { ...emptyCounts(), rows: 2, updated: 1, tasks: 1, notes: 2, costUsd: 0.5 });
  assert.deepEqual(d.counts.week, { ...emptyCounts(), rows: 2, updated: 1, tasks: 2, notes: 2, costUsd: 0.6 });
});

// ── the route ────────────────────────────────────────────────────────────────────────────────────────────────

const SIGNED_IN = { "tailscale-user-login": "alex@example.com" };
function call(o: { method?: string; role?: string; headers?: Record<string, string>; dev?: boolean; home?: string; query?: string } = {}) {
  let status = 0;
  let json: any;
  const head: Record<string, unknown> = {};
  const res = { setHeader: (k: string, v: unknown) => { head[k.toLowerCase()] = v; } };
  const req = { method: o.method ?? "GET", headers: o.headers ?? SIGNED_IN };
  // A GET answers before the route's first await: its answer is here when the call returns.
  void routeWhatsappDashboard(req as never, res as never, new URL(`http://x/api/whatsapp/dashboard${o.query ?? `?tz=${TZ}`}`), {
    role: o.role ?? "owner", dev: o.dev ?? false, home: o.home ?? HOME, now: () => NOW,
    sendJson: (_r, c, obj) => { status = c; json = obj; },
  });
  return { status, json, head };
}

/** POST /api/whatsapp/dashboard/dismiss with a body, as the panel sends it. */
async function dismiss(body: string, o: { headers?: Record<string, string>; home?: string; role?: string; method?: string } = {}) {
  let status = 0;
  let json: any;
  const req = Object.assign(Readable.from([Buffer.from(body)]), { method: o.method ?? "POST", headers: o.headers ?? SIGNED_IN });
  await routeWhatsappDashboard(req as never, { setHeader: () => {} } as never, new URL("http://x/api/whatsapp/dashboard/dismiss"), {
    role: o.role ?? "owner", dev: false, home: o.home ?? HOME, now: () => NOW,
    sendJson: (_r, c, obj) => { status = c; json = obj; },
  });
  return { status, json };
}
const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

test("only Alex, signed in, and only GET", () => {
  assert.equal(call({ role: "member", headers: { "tailscale-user-login": "friend@example.com" } }).status, 403);
  assert.equal(call({ headers: {} }).status, 403, "the loopback owner fallback has no login");
  assert.equal(call({ headers: {}, dev: true }).status, 200, "dev on this Mac has no doors");
  assert.equal(call({ method: "POST" }).status, 405);
  assert.equal(call().head["cache-control"], "no-store");
});

test("the folder as the watcher keeps it, and nothing there yet", () => {
  mkdirSync(join(HOME, "work"), { recursive: true });
  writeFileSync(join(HOME, "state.json"), JSON.stringify({ version: 1, messages: [{ id: "a", group: "Ops", out: false, seenAt: NOW - HOUR }] }));
  writeFileSync(join(HOME, "triage.jsonl"), jsonl([{ at: iso(NOW - HOUR), group: "Ops", items: [{ kind: "issue", problem: "x" }], costUsd: 0.1 }]) + "{torn");
  writeFileSync(join(HOME, "work", "sent.jsonl"), jsonl([{ at: iso(NOW - HOUR), status: "sent", auto: true, chat: "Ops", text: "t" }]));
  writeFileSync(join(HOME, "work", "drafts.jsonl"), jsonl([{ id: "d1aaaaaa", chat: "Ops", text: "Send?", status: "pending", createdAt: NOW - HOUR, expiresAt: NOW + HOUR, key: KEY }]));
  const r = call();
  assert.equal(r.status, 200);
  const d = r.json as WhatsappDashboard;
  assert.deepEqual(d.counts.today, { ...emptyCounts(), read: 1, rows: 1, sentVoice: 1, costUsd: 0.1 });
  assert.deepEqual(d.drafts.map((x) => x.text), ["Send?"]);
  assert.ok(!JSON.stringify(d).includes(KEY));

  const empty = call({ home: join(HOME, "nothing-here") });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json.counts, { today: emptyCounts(), week: emptyCounts() });
  assert.deepEqual([empty.json.drafts, empty.json.draftsMore, empty.json.failed], [[], 0, []]);
});

test("small at the worst: long names, long texts, a pile of drafts and failures", () => {
  const big = join(HOME, "big");
  mkdirSync(join(big, "work"), { recursive: true });
  const name = (i: number) => `${String(i).padStart(2, "0")} ${"x".repeat(97)}`; // the longest chat a draft may name
  writeFileSync(join(big, "work", "drafts.jsonl"), jsonl(Array.from({ length: 50 }, (_, i) => ({
    id: `dr${String(i).padStart(6, "0")}`, chat: name(i), text: "ş".repeat(4000), from: "mcp:a-very-long-agent-name-that-goes-on-and-on", status: "pending",
    createdAt: NOW - (50 - i) * 60_000, expiresAt: NOW + HOUR, key: KEY,
  }))));
  writeFileSync(join(big, "work", "sent.jsonl"), jsonl(Array.from({ length: 30 }, (_, i) => ({
    at: iso(NOW - i * 60_000), status: "failed", chat: name(i), text: "ğ".repeat(4000), error: "e".repeat(300),
  }))));
  const r = call({ home: big });
  const d = r.json as WhatsappDashboard;
  assert.equal(d.drafts.length, DRAFTS_SHOWN);
  assert.equal(d.draftsMore, 50 - DRAFTS_SHOWN);
  assert.equal(d.failed.length, FAILED_SHOWN);
  assert.equal(d.counts.today.sendFailed, 30);
  const bytes = Buffer.byteLength(JSON.stringify(d));
  assert.ok(bytes < 5 * 1024, `the worst case is ${bytes} bytes`);
  // Every name in full: the page opens the chat by it.
  assert.equal(d.drafts[0]!.chat, name(0));
});

test("Dismiss: only Alex, signed in, same-origin, a draft's id; then the send is off the list after a reload", async () => {
  const home = join(HOME, "dismiss-route");
  mkdirSync(join(home, "work"), { recursive: true });
  writeFileSync(join(home, "work", "sent.jsonl"), jsonl([
    { at: iso(NOW - 2 * HOUR), id: "f1aaaaaa", status: "failed", chat: "Ops", text: "Hello there", error: "not seen as sent" },
    { at: iso(NOW - HOUR), id: "f2aaaaaa", status: "failed", chat: "Team", text: "Yarın", error: "chat not found" },
  ]));
  const file = join(home, "work", "dismissed.json");
  assert.equal((await dismiss(`{"id":"f1aaaaaa"}`, { headers: {} , home })).status, 403, "the loopback owner fallback");
  assert.equal((await dismiss(`{"id":"f1aaaaaa"}`, { role: "member", home })).status, 403);
  assert.equal((await dismiss(`{"id":"f1aaaaaa"}`, { headers: { ...SIGNED_IN, "sec-fetch-site": "cross-site" }, home })).status, 403);
  assert.equal((await dismiss(`{"id":"f1aaaaaa"}`, { method: "GET", home })).status, 405);
  assert.equal((await dismiss(`{"id":"../../etc"}`, { home })).status, 400);
  assert.equal((await dismiss("{torn", { home })).status, 400);
  assert.equal(existsSync(file), false, "nothing written for a refused call");

  const ok = await dismiss(`{"id":"f1aaaaaa"}`, { headers: { ...SIGNED_IN, "sec-fetch-site": "same-origin" }, home });
  assert.deepEqual([ok.status, ok.json], [200, { ok: true }]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf8")).failed), ["f1aaaaaa"]);
  const after = call({ home }).json as WhatsappDashboard;
  assert.deepEqual(after.failed.map((f) => f.id), ["f2aaaaaa"]);
  assert.equal(after.counts.today.sendFailed, 2);
});
