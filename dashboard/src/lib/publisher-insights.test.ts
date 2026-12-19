// Run: pnpm test (from dashboard/)
// Publisher insights: the owner's week (Singapore here), the one score, format rotation, and the
// per-topic numbers the Results view, This week and the writer share.
import assert from "node:assert/strict";
import { ownerWeekStart, ownerWeekday, defaultSlotDays, weekSlots, nextFreeSlot, setWeekZone } from "./publisher-week";
import { publisherInsights, postScore, rotateFormat, chooseFormat } from "./publisher-insights";
import type { PublisherDraftRow } from "./db";

setWeekZone("Asia/Singapore");

const utc = (y: number, m: number, d: number, h = 0, min = 0) => Date.UTC(y, m - 1, d, h, min) / 1000;

// The week starts Monday 00:00 in Singapore (16:00 UTC on Sunday).
const monday = utc(2026, 10, 4, 16); // Mon 5 Oct 2026, 00:00 KL
assert.equal(ownerWeekStart(utc(2026, 10, 10, 4)), monday); // Sat noon KL
assert.equal(ownerWeekStart(monday), monday);
assert.equal(ownerWeekStart(monday - 1), monday - 7 * 86400); // Sun 23:59:59 KL is last week
assert.equal(ownerWeekStart(utc(2026, 10, 11, 15, 59)), monday); // Sun 23:59 KL
assert.equal(ownerWeekStart(utc(2027, 1, 1, 0)), utc(2026, 12, 27, 16)); // Fri 1 Jan 2027, 08:00 KL

// Slots. Default days: Tue to Thu first, spread out.
assert.deepEqual(defaultSlotDays(1), [3]);
assert.deepEqual(defaultSlotDays(2), [2, 4]);
assert.deepEqual(defaultSlotDays(3), [2, 3, 4]);
assert.deepEqual(defaultSlotDays(4), [1, 2, 3, 4]);
assert.equal(ownerWeekday(monday), 1);
assert.equal(ownerWeekday(monday + 6 * 86400 + 3600), 7);
{
  const at = (day: number, hour = 9) => monday + (day - 1) * 86400 + hour * 3600; // KL wall time this week
  const sundayNight = monday - 3600; // Sun 23:00 KL, the week before: everything ahead
  const topic = { id: 1, posts_per_week: 3 };
  // Nothing scheduled: Tue, Wed, Thu at 09:00 KL.
  const empty = weekSlots(topic, [], monday + 60);
  assert.deepEqual(empty, [{ kind: "open", at: at(2) }, { kind: "open", at: at(3) }, { kind: "open", at: at(4) }]);
  assert.equal(weekSlots(topic, [], sundayNight).length, 3);
  // Posted Monday and scheduled Wednesday 10:30: one open slot, on Tuesday (Wednesday is used).
  const drafts = [
    { id: 11, vertical_id: 1, status: "posted", posted_at: at(1, 14), scheduled_at: null },
    { id: 12, vertical_id: 1, status: "approved", scheduled_at: at(3, 10.5), posted_at: null },
    { id: 13, vertical_id: 2, status: "approved", scheduled_at: at(2), posted_at: null }, // another topic
    { id: 14, vertical_id: 1, status: "draft", scheduled_at: null, posted_at: null },
  ];
  assert.deepEqual(weekSlots(topic, drafts, monday + 3600), [
    { kind: "posted", at: at(1, 14), draftId: 11 },
    { kind: "open", at: at(2) },
    { kind: "scheduled", at: at(3, 10.5), draftId: 12 },
  ]);
  // Another topic already posts Tuesday 09:00: this one moves to 12:00.
  assert.deepEqual(weekSlots(topic, drafts, monday + 3600, [at(2)])[1], { kind: "open", at: at(2, 12) });
  // Thursday afternoon: only Thu 15:00 and the weekend are left (Fri, then Sat).
  assert.deepEqual(weekSlots(topic, [], at(4, 13)).map((s) => s.at), [at(4, 15), at(5), at(6)]);
  // Sunday night with two to go: Sunday is gone, so they have no time this week.
  assert.deepEqual(weekSlots({ id: 1, posts_per_week: 2 }, [], at(7, 23)), [{ kind: "open", at: null }, { kind: "open", at: null }]);
  // Next free slot: this week's first open one, else next week's.
  assert.equal(nextFreeSlot(topic, drafts, monday + 3600), at(2));
  assert.equal(nextFreeSlot({ id: 1, posts_per_week: 1 }, drafts, monday + 3600), monday + 7 * 86400 + 2 * 86400 + 9 * 3600); // target met: next Wednesday
}

// One score: a lead counts like 20 comments or 10,000 views.
assert.equal(postScore({ leads: 1, comments: 0, reactions: 0, impressions: 0 }), postScore({ leads: 0, comments: 20, reactions: 0, impressions: 0 }));
assert.equal(postScore({ leads: 1, comments: 0, reactions: 0, impressions: 0 }), postScore({ leads: 0, comments: 0, reactions: 0, impressions: 10000 }));
assert.ok(postScore({ leads: 1, comments: 0, reactions: 0, impressions: 0 }) > postScore({ leads: 0, comments: 4, reactions: 20, impressions: 5000 }));
assert.equal(postScore({ leads: null, comments: null, reactions: null, impressions: null }), 0);

// Rotation, and the best format that isn't the last one.
assert.equal(rotateFormat(null), "proof");
assert.equal(rotateFormat("story"), "proof");
assert.equal(rotateFormat("teach"), "take");
const stats = [
  { format: "teach" as const, posts: 2, measured: 2, avgImpressions: 900 },
  { format: "proof" as const, posts: 2, measured: 2, avgImpressions: 1500 },
  { format: "take" as const, posts: 1, measured: 0, avgImpressions: null },
];
assert.equal(chooseFormat(stats, 4, "take"), "proof"); // best
assert.equal(chooseFormat(stats, 4, "proof"), "teach"); // best was the last one: second best
assert.equal(chooseFormat(stats, 2, "proof"), "teach"); // too few numbers: rotation (proof → teach)
assert.equal(chooseFormat([{ format: "proof", posts: 3, measured: 3, avgImpressions: 800 }], 3, "proof"), "teach"); // only the last format measured: rotate

// Per topic.
let nextId = 1;
const mk = (p: Partial<PublisherDraftRow>): PublisherDraftRow => ({
  id: nextId++, user_login: "o", vertical_id: 1, pillar: "proof", format: null, body: "Hook line\n\nBody", source_url: null, source_note: null,
  language: "en", status: "posted", research: null, hooks: null, proof_ids: null, claim_check: null, scheduled_at: null,
  posting_started_at: null, first_comment: null, hook_used: null, image_prompt: null, image_url: null, post_url: null, post_urn: null,
  metrics_synced_at: null, impressions: null, reactions: null, comments: null, leads: null, created_at: 0, posted_at: null, ...p,
} as PublisherDraftRow);
const now = utc(2026, 10, 10, 4);
const day = 86400;
const drafts = [
  mk({ pillar: "proof", impressions: 1200, comments: 4, posted_at: now - 2 * day, hook_used: "The pause cost them calls" }),
  mk({ pillar: "proof", impressions: 1800, posted_at: now - 9 * day }),
  mk({ pillar: "teach", impressions: 700, leads: 1, posted_at: now - 12 * day, body: "How we cut latency\n\n..." }),
  mk({ pillar: "take", posted_at: now - 1 * day }), // newest, not measured yet
  mk({ pillar: "story", impressions: 9000, posted_at: now - 40 * day }), // outside the window
  mk({ pillar: "proof", impressions: 5000, posted_at: now - 3 * day, format: "yt_script" }), // a script: never counts
  mk({ pillar: "proof", status: "draft" }), // not posted
  mk({ vertical_id: 2, pillar: "take", impressions: 100, posted_at: now - day }), // another topic
];
{
  const [t] = publisherInsights(drafts, 30, { now, topicIds: [1] });
  assert.ok(t);
  assert.equal(t.posts, 4);
  assert.equal(t.measured, 3);
  assert.equal(t.unmeasured, 1);
  assert.equal(t.avgImpressions, (1200 + 1800 + 700) / 3);
  assert.equal(t.comments, 4);
  assert.equal(t.leads, 1);
  assert.deepEqual(t.byFormat.map((f) => [f.format, f.avgImpressions]), [["proof", 1500], ["teach", 700], ["take", null]]);
  assert.equal(t.bestFormat, "proof");
  assert.equal(t.lastFormat, "take");
  // The lead post ranks first; the hook is what went out, or the first line.
  assert.deepEqual(t.top.map((p) => p.hook), ["How we cut latency", "The pause cost them calls", "Hook line"]);
  assert.equal(t.nextFormat, "proof");
  assert.equal(t.writeNext, "Case study did best (avg 1,500 impressions); last post was an Opinion. Next: Case study.");
  assert.equal(t.postedThisWeek, 2); // Thu and Fri of this KL week
}
{
  // Too few numbers: rotation, and the line says so.
  const few = [mk({ pillar: "teach", impressions: 300, posted_at: now - day })];
  const [t] = publisherInsights(few, 30, { now, topicIds: [1] });
  assert.equal(t!.nextFormat, "take");
  assert.equal(t!.writeNext, "Only 1 measured post so far, so formats rotate; last post was a How-to. Next: Opinion.");
  // A topic with nothing posted still gets a line.
  const [empty] = publisherInsights([], 30, { now, topicIds: [9] });
  assert.equal(empty!.posts, 0);
  assert.equal(empty!.writeNext, "No posts yet. Start with a Case study.");
}

console.log("publisher-insights: ok");
