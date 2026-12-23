// Run with pnpm exec unrun src/lib/notifications.test.ts. The notification
// contract: cards are gone after 30 days on read alone (dev has no timers),
// each has one labelled action, a broken job is one card per outage that
// clears when it runs ok, and handing a card to an agent lands in its inbox
// once. Uses a temporary SQLite database, never Mana's dev or production data.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "mana-notifications-"));
process.env.MANA_DASHBOARD_ROOT = process.cwd();
process.env.MANA_DB_PATH = path.join(dir, "test.db");
const OWNER = "notifications-test@example.com";
process.env.MANA_OWNER_LOGIN = OWNER;

const { db, notify, runAsUser, listNotifications, countUnreadNotifications, dismissNotification } = await import("./db");
db.exec(readFileSync(path.join(process.cwd(), "..", "tools", "inbox", "schema.sql"), "utf8"));
const { actOnNotification, notifyConsolidation, retireNotifications, runProducers } = await import("./notifications");
const { sendAgentMessage, markAgentMessageRead } = await import("./db");
const { recordJobRun } = await import("./jobs");
const { parseNotificationAction, presentNotification, shapeCard, NOTIFICATION_TTL_SECONDS } = await import("./notification-kinds");

const as = <T>(fn: () => T): T => runAsUser(OWNER, fn);
const live = () => as(() => listNotifications());
const now = () => Math.floor(Date.now() / 1000);

try {
  // ── Expiry on read: 30 days after posting, list and count alike ──
  const fresh = as(() => notify({ source: "agent", kind: "agent-report", title: "A fresh card.", action: { type: "mode", mode: "goals" } }));
  const old = as(() => notify({ source: "agent", kind: "agent-report", title: "An old card.", action: { type: "mode", mode: "goals" } }));
  db.prepare(`UPDATE notifications SET created_at = ?, expires_at = ? WHERE id = ?`).run(now() - 31 * 86400, now() - 86400, old);
  assert.deepEqual(live().map((n) => n.id), [fresh], "a card past its 30 days is gone from the list");
  assert.equal(as(() => countUnreadNotifications()), 1, "and from the count");
  const row = db.prepare(`SELECT created_at, expires_at FROM notifications WHERE id = ?`).get(fresh) as { created_at: number; expires_at: number };
  assert.equal(row.expires_at - row.created_at, NOTIFICATION_TTL_SECONDS, "a card lives 30 days");
  assert.equal(shapeCard({ kind: "x", title: "t", expiresAt: now() + 90 * 86400 }, now()).expiresAt, now() + NOTIFICATION_TTL_SECONDS, "never longer");

  // ── One action, labelled; a technical body goes with the hand-off ──
  const legacy = as(() => notify({ source: "memory-eval", kind: "memory-eval-regression", title: "Memory recall regressed", body: "recallAt5 51% to 46%. Details: results/x.json" }));
  const shown = presentNotification(live().find((n) => n.id === legacy)!);
  assert.equal(shown.body, null, "technical detail stays off the page");
  assert.deepEqual(JSON.parse(shown.action!), { type: "agent", to: "mana", label: "Hand to an agent" }, "and the brief stays on the server");
  assert.equal(shown.from, "Memory");
  assert.equal(JSON.parse(presentNotification(live().find((n) => n.id === fresh)!).action!).label, "Open Goals");
  assert.ok("error" in parseNotificationAction({ type: "url", href: "javascript:alert(1)" }), "only http(s) links");
  assert.ok("error" in parseNotificationAction({ type: "note", file: "../../etc/passwd" }), "only note names");
  assert.deepEqual(parseNotificationAction({ type: "agent", brief: "x" }), { action: { type: "agent", to: "mana", brief: "x" } });

  // ── A single kind keeps one live card: same sentence refreshes, new one replaces ──
  const again = as(() => notify({ source: "memory-eval", kind: "memory-eval-regression", title: "Memory recall regressed", body: "recallAt5 51% to 44%.", dedupKey: "memory-eval-regression:day-2" }));
  assert.equal(again, legacy, "the same news refreshes the live card instead of adding one");
  const brief1 = as(() => notify({ source: "morning-brief", kind: "morning-brief", title: "Top task Monday: the portal.", dedupKey: "morning-brief:1" }));
  const brief2 = as(() => notify({ source: "morning-brief", kind: "morning-brief", title: "Top task Tuesday: the demo.", dedupKey: "morning-brief:2" }));
  assert.ok(brief2 > brief1);
  assert.deepEqual(live().filter((n) => n.kind === "morning-brief").map((n) => n.id), [brief2], "today's brief replaces yesterday's");

  // ── A broken job: one card per outage, cleared when it runs ok ──
  const run = (status: "ok" | "failed", at: number) => recordJobRun({ job: "circle-harvest", host: "pro", status, exitCode: status === "ok" ? 0 : 1, startedAt: at - 60, finishedAt: at, summary: status === "ok" ? null : "claude exited 1" }, OWNER);
  const jobCards = () => live().filter((n) => n.source === "circle-harvest");
  run("ok", now() - 3 * 86400);
  run("failed", now() - 2 * 86400);
  run("failed", now() - 86400);
  assert.equal(jobCards().length, 1, "two failures in one outage are one card");
  assert.match(jobCards()[0]!.title, /^Circle harvest stopped working on \d+ \w+, so people you mention aren't reaching Circles\.$/);
  run("ok", now());
  assert.equal(jobCards().length, 0, "a success clears it");
  run("failed", now());
  assert.equal(jobCards().length, 1, "the next outage gets its own card");

  // ── Hand-off: the brief reaches the agent's inbox once, the card is done ──
  const card = jobCards()[0]!;
  assert.deepEqual(as(() => actOnNotification(card.id)), { ok: true, handedTo: "mana" });
  assert.deepEqual(as(() => actOnNotification(card.id)), { ok: false }, "pressing twice sends it once");
  const msgs = db.prepare(`SELECT * FROM agent_messages WHERE to_agent = 'mana'`).all() as Array<{ from_agent: string; subject: string; body: string }>;
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0]!.from_agent, "notifications");
  assert.equal(msgs[0]!.subject, card.title);
  assert.match(msgs[0]!.body, /Scheduled job: circle-harvest/);
  assert.match(msgs[0]!.body, /claude exited 1/);
  const acted = db.prepare(`SELECT acted_at, dismissed_at FROM notifications WHERE id = ?`).get(card.id) as { acted_at: number | null; dismissed_at: number | null };
  assert.ok(acted.acted_at && acted.dismissed_at, "acted on and cleared");
  assert.equal(jobCards().length, 0);
  run("failed", now());
  assert.equal(jobCards().length, 0, "still the same outage: no second card after the hand-off");

  // ── Navigation cards just clear; retire by key prefix ──
  assert.deepEqual(as(() => actOnNotification(fresh)), { ok: true });
  as(() => notify({ source: "x", kind: "agent-report", title: "Gone soon.", dedupKey: "thing:1:a" }));
  assert.equal(as(() => retireNotifications(["thing:1:"])), 1);

  // ── A place in a page: a WhatsApp card opens its chat; one card per failure, gone when it's over ──
  const chatAt = "#/app/whatsapp?chat=Alex%20Singapore%20%F0%9F%87%B8%F0%9F%87%AC";
  assert.deepEqual(parseNotificationAction({ type: "mode", mode: "whatsapp", hash: chatAt }), { action: { type: "mode", mode: "whatsapp", hash: chatAt } });
  assert.ok("error" in parseNotificationAction({ type: "mode", mode: "whatsapp", hash: "#/app/goals" }), "only a place in that page");
  assert.ok("error" in parseNotificationAction({ type: "mode", mode: "whatsapp", hash: "#/app/whatsapp?chat=Ops team" }), "an address, encoded");
  assert.ok("error" in parseNotificationAction({ type: "mode", mode: "whatsapp", hash: "javascript:alert(1)" }));
  const waCard = { source: "whatsapp", kind: "whatsapp", title: "Couldn't send to Alex Singapore: another chat was open in WhatsApp.", action: { type: "mode" as const, mode: "whatsapp", hash: chatAt, label: "Open the chat" }, dedupKey: "whatsapp:send:lusV10TK" };
  const wa = as(() => notify(waCard));
  const waShown = presentNotification(live().find((n) => n.id === wa)!);
  assert.equal(waShown.from, "WhatsApp");
  assert.deepEqual(JSON.parse(waShown.action!), { type: "mode", mode: "whatsapp", hash: chatAt, label: "Open the chat" });
  assert.equal(as(() => notify(waCard)), 0, "the same failure told twice is one card");
  const down = as(() => notify({ source: "whatsapp", kind: "whatsapp", title: "WhatsApp stopped reading at 14:38. Restart it in Mana.", dedupKey: "whatsapp:stopped:1" }));
  assert.deepEqual(JSON.parse(presentNotification(live().find((n) => n.id === down)!).action!), { type: "mode", mode: "whatsapp", hash: "#/app/whatsapp?view=dashboard", label: "Open WhatsApp" }, "no chat: the WhatsApp page's Dashboard");
  assert.equal(as(() => retireNotifications(["whatsapp:stopped:"])), 1, "reading again clears it");
  assert.deepEqual(live().filter((n) => n.kind === "whatsapp").map((n) => n.id), [wa]);
  as(() => dismissNotification(wa));

  // ── Memory tidy-up: a card only when something needs him ──
  const report = { run: "r1", at: "", dryRun: false, durationMs: 0, counts: { active: 0, classified: 0, reviewed: 0, groups: 0, passagePairs: 0 }, merged: [{ kept: "a", dropped: "b", text: "x", reason: "dup" }], superseded: [], doubts: [], cleared: 0, reclassified: [], suggestions: [], errors: [], report: "r.md" };
  as(() => notifyConsolidation(report));
  assert.equal(live().filter((n) => n.kind === "memory-consolidation").length, 0, "merges alone make no card");
  as(() => notifyConsolidation({ ...report, run: "r2", doubts: [{ id: "1", text: "Lives in Kufstein", note: "Moved in October." }] }));
  const tidy = live().filter((n) => n.kind === "memory-consolidation");
  assert.equal(tidy.length, 1);
  assert.equal(tidy[0]!.title, "This week's memory tidy-up left 1 memory in doubt.");

  as(() => dismissNotification(tidy[0]!.id));

  // ── A fix unread over 7 days: one card per project; FYIs and fresh ones don't count ──
  db.exec(readFileSync(path.join(process.cwd(), "..", "tools", "office", "schema.sql"), "utf8"));
  const stale = () => live().filter((n) => n.kind === "handoff-stale");
  const oldFix = as(() => sendAgentMessage({ from: "language-schools", to: "acme", subject: "Login bounce", body: "Same bug." }));
  const oldFix2 = as(() => sendAgentMessage({ from: "portal", to: "Acme", subject: "Contract view", body: "Match ours." }));
  const oldFyi = as(() => sendAgentMessage({ from: "portal", to: "bookly", subject: "DocuSeal retired", body: "FYI.", kind: "fyi" }));
  const freshFix = as(() => sendAgentMessage({ from: "portal", to: "globex", body: "New." }));
  db.prepare(`UPDATE agent_messages SET created_at = ? WHERE id IN (?, ?, ?)`).run(now() - 8 * 86400, oldFix, oldFix2, oldFyi);
  as(() => runProducers());
  assert.equal(stale().length, 1, "one card, for acme only: the FYI and the fresh fix make none");
  assert.match(stale()[0]!.title, /^acme has 2 fixes from other projects waiting 8 days/i);
  assert.match(stale()[0]!.body ?? "", /From language-schools: Login bounce/);
  as(() => runProducers());
  assert.equal(stale().length, 1, "rerunning adds nothing");
  as(() => { markAgentMessageRead(oldFix); markAgentMessageRead(oldFix2); });
  as(() => runProducers());
  assert.equal(stale().length, 0, "read them all and the card retires");
  assert.ok(freshFix);
  console.log("notifications: ok");
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
