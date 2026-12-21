// Run: pnpm test (from dashboard/)
// The posting path against a fake LinkedIn and a throwaway database: the
// table rebuild that allows 'posting', what the gate lets out, and what a
// refused, failed or interrupted post leaves behind. Never touches the real
// account or the cockpit's database.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = process.env.MANA_DASHBOARD_ROOT || process.cwd();
assert.ok(fs.existsSync(path.join(root, "db", "schema.sql")), "run from dashboard/ (or set MANA_DASHBOARD_ROOT)");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "publisher-test-"));
process.env.MANA_DASHBOARD_ROOT = root;
process.env.MANA_DB_PATH = path.join(tmp, "test.db");

const db = await import("./db");
const lib = await import("./publisher-library");
const pub = await import("./publisher-publish");
const { textHash } = await import("./publisher-lint");

const login = "owner@test";
const as = <T>(fn: () => T): T => db.runAsUser(login, fn);

// The cockpit's table predates 'posting': build it the old way, with a row
// and an id sequence ahead of the highest id (a deleted draft).
const schema = fs.readFileSync(path.join(root, "..", "tools", "publisher", "schema.sql"), "utf8");
assert.ok(schema.includes("'posting', "));
db.db.exec(schema.replace("'posting', ", ""));
db.db.prepare(`INSERT INTO publisher_drafts (id, user_login, pillar, body, status) VALUES (5, ?, 'take', 'An old post', 'posted')`).run(login);
db.db.prepare(`UPDATE sqlite_sequence SET seq = 9 WHERE name = 'publisher_drafts'`).run();

// The first publisher call rebuilds it.
const topic = as(() => db.createPublisherVertical({ name: "Voice agents", language: "en" }));
{
  const sql = (db.db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'publisher_drafts'`).get() as { sql: string }).sql;
  assert.ok(sql.includes("'posting'") && sql.includes("posting_started_at"));
  assert.ok(db.db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_publisher_drafts_user'`).get());
  assert.equal(as(() => db.getPublisherDraft(5))?.body, "An old post");
  assert.equal(as(() => db.getPublisherDraft(5))?.status, "posted");
  assert.equal(as(() => db.createPublisherDraft({ pillar: "take", body: "x" })), 10); // the sequence survived
  as(() => db.deletePublisherDraft(10));
}

const sent: string[] = [];
const comments: Array<[string, string]> = [];
const seenWhilePosting: Array<{ status: string; started: number | null }> = [];
let postImpl: (text: string) => Promise<{ urn: string | null; url: string | null }> = async () => ({ urn: "urn:li:share:7", url: "https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A7/" });
let commentImpl: () => Promise<void> = async () => {};
pub.setPublishDeps({
  linkedInConnected: () => true,
  post: async (text) => { sent.push(text); return postImpl(text); },
  comment: async (urn, text) => { comments.push([urn, text]); return commentImpl(); },
  loadImage: async () => null,
  fetch: async () => { throw new Error("no network in tests"); },
});

const proof = as(() => lib.createProof({ title: "Latency went from 2.4s to 0.9s", status: "active" }));
const clean = "Latency went from 2.4s to 0.9s.\n\nThe pause matters more than the voice.";
const judged = (text: string) => JSON.stringify({ at: 1, hash: textHash(text.trim()), unsupported: [] });
const draft = (body: string, extra: { claimCheck?: string | null } = {}) => as(() => db.createPublisherDraft({
  verticalId: topic, pillar: "proof", body, proofIds: JSON.stringify([proof]), claimCheck: extra.claimCheck ?? null,
}));
const row = (id: number) => as(() => db.getPublisherDraft(id))!;
const titles = () => as(() => db.listNotifications()).map((n) => n.title);

// 1. Text over LinkedIn's cap: refused, nothing sent, status kept.
{
  const id = draft("word ".repeat(700));
  const r = await pub.publishDraft(id, login);
  assert.equal(r.outcome, "blocked");
  assert.ok(r.outcome === "blocked" && r.reasons.some((x) => x.includes("over LinkedIn's 3000")));
  assert.equal(sent.length, 0);
  assert.equal(row(id).status, "draft");
  assert.ok(titles().includes("Not posted: some checks still fail"));
}

// 2. A scheduled attempt that's refused loses its time (no retry every minute) but stays approved.
{
  const id = draft("word ".repeat(700));
  as(() => db.patchPublisherDraft(id, { status: "approved", scheduled_at: 1000 }));
  assert.deepEqual(as(() => db.listDuePublisherDrafts(2000)), [id]);
  const r = await pub.publishDraft(id, login, { scheduled: true });
  assert.equal(r.outcome, "blocked");
  assert.equal(sent.length, 0);
  assert.equal(row(id).status, "approved");
  assert.equal(row(id).scheduled_at, null);
  assert.deepEqual(as(() => db.listDuePublisherDrafts(2000)), []);
  assert.ok(titles().includes("A scheduled post didn't go out"));
}

// 3. Clean, judged text goes out once. It's 'posting' in the database while
// LinkedIn has it, then posted.
{
  const id = draft(clean, { claimCheck: judged(clean) });
  postImpl = async () => {
    const d = row(id);
    seenWhilePosting.push({ status: d.status, started: d.posting_started_at });
    return { urn: "urn:li:share:7", url: "https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A7/" };
  };
  const r = await pub.publishDraft(id, login);
  assert.deepEqual(r, { outcome: "posted", url: "https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A7/" });
  assert.deepEqual(sent, [clean]);
  assert.equal(seenWhilePosting[0]?.status, "posting");
  assert.ok((seenWhilePosting[0]?.started ?? 0) > 0);
  assert.equal(row(id).status, "posted");
  assert.equal(row(id).posting_started_at, null);
  assert.equal(row(id).post_urn, "urn:li:share:7");
  assert.equal(row(id).hook_used, "Latency went from 2.4s to 0.9s."); // the hook as it went out
  // Posting it again is a no-op, not a second post.
  assert.equal((await pub.publishDraft(id, login)).outcome, "busy");
  assert.equal(sent.length, 1);
}

// 4. A click and the scheduler at the same moment send it once.
{
  const id = draft(clean, { claimCheck: judged(clean) });
  as(() => db.patchPublisherDraft(id, { status: "approved", scheduled_at: 1000 }));
  let release!: () => void;
  postImpl = () => new Promise((resolve) => { release = () => resolve({ urn: "urn:li:share:8", url: null }); });
  const first = pub.publishDraft(id, login);
  await new Promise((r) => setTimeout(r, 10));
  // Mid-post: the scheduler doesn't list it, and a second attempt is refused.
  assert.deepEqual(as(() => db.listDuePublisherDrafts(2000)), []);
  assert.equal((await pub.publishDraft(id, login, { scheduled: true })).outcome, "busy");
  release();
  assert.equal((await first).outcome, "posted");
  assert.equal(sent.length, 2);
}

// 5. LinkedIn refusing the post puts it back in Drafts with the error.
{
  const id = draft(clean, { claimCheck: judged(clean) });
  postImpl = async () => { throw new Error("LinkedIn post failed (422): bad request"); };
  const r = await pub.publishDraft(id, login);
  assert.deepEqual(r, { outcome: "failed", error: "LinkedIn post failed (422): bad request" });
  assert.equal(row(id).status, "approved");
  assert.equal(row(id).posting_started_at, null);
  assert.ok(titles().includes("LinkedIn post failed. It's back in Drafts"));
}

// 6. The first comment goes up on the new post. If LinkedIn refuses it, the
// post still counts as posted and a notification carries the text to add by hand.
{
  postImpl = async () => ({ urn: "urn:li:share:9", url: null });
  const id = draft(clean, { claimCheck: judged(clean) });
  as(() => db.patchPublisherDraft(id, { first_comment: "Full write-up: https://example.com/latency" }));
  assert.deepEqual(await pub.publishDraft(id, login), { outcome: "posted", url: null });
  assert.deepEqual(comments, [["urn:li:share:9", "Full write-up: https://example.com/latency"]]);

  const id2 = draft(clean, { claimCheck: judged(clean) });
  as(() => db.patchPublisherDraft(id2, { first_comment: "Link: https://example.com" }));
  commentImpl = async () => { throw new Error("LinkedIn comment failed (403): no access"); };
  const r = await pub.publishDraft(id2, login);
  assert.equal(r.outcome, "posted");
  assert.ok(r.outcome === "posted" && r.commentError?.includes("403"));
  assert.equal(row(id2).status, "posted");
  const n = as(() => db.listNotifications()).find((x) => x.title === "Posted, but the first comment failed");
  assert.ok(n?.body?.includes("Link: https://example.com"));
  // A first comment over LinkedIn's cap blocks the post.
  const id3 = draft(clean, { claimCheck: judged(clean) });
  as(() => db.patchPublisherDraft(id3, { first_comment: "x".repeat(1300) }));
  assert.equal((await pub.publishDraft(id3, login)).outcome, "blocked");
}

// 7. A post stuck in 'posting' (the process died mid-call) comes back after
// 10 minutes, without its time and with a "check LinkedIn" notification. A
// younger one is left alone.
{
  const now = 1_800_000_000;
  const old = draft(clean, { claimCheck: judged(clean) });
  as(() => db.patchPublisherDraft(old, { status: "approved", scheduled_at: now - 900 }));
  assert.ok(as(() => db.claimForPosting(old, now - 11 * 60)));
  assert.ok(!as(() => db.claimForPosting(old, now)), "a second claim fails");
  const young = draft(clean, { claimCheck: judged(clean) });
  assert.ok(as(() => db.claimForPosting(young, now - 60)));
  assert.deepEqual(pub.reconcileStuckPosts(login, now), [old]);
  assert.equal(row(old).status, "approved");
  assert.equal(row(old).scheduled_at, null);
  assert.equal(row(young).status, "posting");
  assert.ok(titles().includes("A post may or may not have gone out"));
  // patchPublisherDraft never sets 'posting' by itself.
  assert.throws(() => as(() => db.patchPublisherDraft(young, { status: "posting" })));
}

// 8. The numbers reminder: 48 hours after a post with no impressions, once per post ever.
{
  const now = 1_900_000_000;
  const postedAt = (id: number, at: number) => db.db.prepare(`UPDATE publisher_drafts SET status = 'posted', posted_at = ? WHERE id = ?`).run(at, id);
  // Earlier tests posted drafts "now" (real time); park them so only these count.
  db.db.prepare(`UPDATE publisher_drafts SET metrics_nudged_at = 1 WHERE status = 'posted'`).run();
  const due = draft("Due for numbers\n\nBody");
  postedAt(due, now - 49 * 3600);
  const tooSoon = draft("Too soon\n\nBody");
  postedAt(tooSoon, now - 47 * 3600);
  const measured = draft("Already measured\n\nBody");
  postedAt(measured, now - 72 * 3600);
  as(() => db.patchPublisherDraft(measured, { impressions: 900 }));
  const old = draft("Long ago\n\nBody");
  postedAt(old, now - 30 * 86400);
  assert.deepEqual(pub.nudgeForMetrics(login, now), [due]);
  assert.equal(row(due).metrics_nudged_at, now);
  const n = as(() => db.listNotifications()).find((x) => x.title === `How did "Due for numbers" do?`);
  assert.ok(n);
  assert.deepEqual(JSON.parse(n.action!), { type: "mode", mode: "publisher", label: "Open Publisher" });
  // Never twice, even days later.
  assert.deepEqual(pub.nudgeForMetrics(login, now + 5 * 86400).includes(due), false);
}

// Monday midnight in Singapore. Include both edges of the week, and
// simulate the clipper correcting a publication date after it creates a row.
{
  const monday = Date.parse("2027-01-04T00:00:00+08:00") / 1000;
  const end = monday + 7 * 86400;
  const week = "2027-W01";
  const task = as(() => Number(db.createWeeklyCommitment({ week, title: "Post on Linkedin" })));
  const goal = as(() => db.createGoal({ title: "Reach readers", definition: "Publish" }));
  const kr = as(() => db.createKeyResult({ goalId: goal, title: "Share useful ideas" }));
  as(() => db.setKeyResultSource(kr, "publisher", 3));
  const inherited = as(() => Number(db.createWeeklyCommitment({ week, title: "Share useful ideas", keyResultId: kr })));
  const override = as(() => Number(db.createWeeklyCommitment({ week, title: "Manual follow-up", keyResultId: kr })));
  as(() => db.patchCommitment(override, { progressSource: "manual" }));
  const other = as(() => db.createWeeklyCommitment({ week, title: "Write a LinkedIn post about Mana" }));
  const named = as(() => db.createWeeklyCommitment({ week, title: "Post 3 times on LinkedIn" }));
  const recurring = as(() => db.createWeeklyCommitment({ week, title: "3 LinkedIn posts this week", recurring: true }));
  // Tracking is selected explicitly, independently of the task's wording.
  as(() => db.patchCommitment(task, { progressSource: "publisher" }));
  as(() => db.patchCommitment(recurring, { progressSource: "publisher" }));
  as(() => db.patchCommitment(named, { progressSource: "publisher" }));
  as(() => db.changeTaskProgress(Number(recurring), 0, 3));
  as(() => db.changeTaskProgress(Number(named), 0, 3));
  as(() => db.changeTaskProgress(task, 0, 3));
  const read = () => as(() => db.getCommitment(task)!);
  const post = (time: number, urn: string, format = "post") => as(() => {
    const id = db.createPublisherDraft({ body: urn, pillar: "take", format });
    db.patchPublisherDraft(id, { status: "posted", post_urn: urn });
    db.setPublisherPostedAt(id, time);
    return id;
  });
  let changes = 0;
  db.onPublishedPostsChanged(user => {
    if (user === login && db.syncPublisherProgress(week)) changes++;
  });
  post(monday - 1, "before");
  post(end, "after");
  post(monday, "video", "yt_script");
  const queued = draft("Scheduled");
  as(() => db.patchPublisherDraft(queued, { status: "approved", scheduled_at: monday }));
  db.runAsUser("another@test", () => {
    const id = db.createPublisherDraft({ body: "Unrelated", pillar: "take" });
    db.patchPublisherDraft(id, { status: "posted" });
    db.setPublisherPostedAt(id, monday);
  });
  post(monday, "first");
  post(monday + 1, "first");
  post(monday + 5, "second");
  await Promise.resolve();
  assert.equal(read().weekly_count, 2);
  assert.equal(as(() => db.getCommitment(inherited)?.weekly_count), 2);
  assert.equal(as(() => db.getCommitment(inherited)?.done), 0);
  assert.equal(as(() => db.getCommitment(override)?.weekly_count), 0);
  assert.equal(as(() => db.getCommitment(recurring)?.done), 0);
  assert.equal(as(() => db.getCommitment(named)?.done), 0);
  assert.equal(read().done, 0);
  assert.equal(changes, 1);
  assert.equal(as(() => db.syncPublisherProgress(week)), false);
  const last = post(end - 1, "third");
  await Promise.resolve();
  assert.equal(read().done, 1);
  assert.equal(read().completed_at, end - 1);
  assert.equal(as(() => db.getCommitment(inherited)?.done), 1);
  assert.equal(as(() => db.getCommitment(recurring)?.done), 1);
  assert.equal(as(() => db.getCommitment(named)?.done), 1);
  assert.equal(as(() => db.getCommitment(other)?.done), 0);
  as(() => db.deletePublisherDraft(last));
  await Promise.resolve();
  assert.equal(read().done, 0);
  assert.equal(read().completed_at, null);
  assert.equal(read().weekly_count, 2);
}

db.db.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log("publisher-publish: ok");
