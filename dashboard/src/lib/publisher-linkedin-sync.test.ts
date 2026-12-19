// Run: pnpm test (from dashboard/)
// The clipper's LinkedIn sync against a throwaway database: what it matches (LinkedIn id first, then the opening),
// what it creates (only his posts, under the right topic, dated by LinkedIn), that numbers only go up, and that the same
// page read twice changes nothing. The clipper's route to it has its own test in the clipper's extension.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = process.env.MANA_DASHBOARD_ROOT || process.cwd();
assert.ok(fs.existsSync(path.join(root, "db", "schema.sql")), "run from dashboard/ (or set MANA_DASHBOARD_ROOT)");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "publisher-li-test-"));
process.env.MANA_DASHBOARD_ROOT = root;
process.env.MANA_DB_PATH = path.join(tmp, "test.db");
process.env.MANA_CLIP_HOME = tmp;

const db = await import("./db");
const sync = await import("./publisher-linkedin-sync");

db.db.exec(fs.readFileSync(path.join(root, "..", "tools", "publisher", "schema.sql"), "utf8"));
const login = "owner@test";
const as = <T>(fn: () => T): T => db.runAsUser(login, fn);

// ── LinkedIn ids carry their time
assert.equal(new Date(sync.urnTime("urn:li:activity:7532457670528651264")! * 1000).toISOString().slice(0, 10), "2026-11-28");
assert.equal(sync.urnTime("urn:li:activity:12"), null);

// ── the input is checked: no LinkedIn id, no post; one post seen twice keeps the higher numbers
const cleaned = sync.cleanPosts([
  { urn: "urn:li:activity:7532457670528651264", text: "short", impressions: 10, reactions: 2, comments: "1" },
  { urn: "urn:li:activity:7532457670528651264", text: "the longer text of it", impressions: 12, reactions: 1, comments: null },
  { urn: "https://evil.example/", text: "x", impressions: 5 },
  { urn: "urn:li:activity:7531617911086596096", impressions: -3, reactions: "n/a" },
  "junk",
]);
assert.equal(cleaned.length, 2);
assert.deepEqual([cleaned[0]!.text, cleaned[0]!.impressions, cleaned[0]!.reactions, cleaned[0]!.comments], ["the longer text of it", 12, 2, 1]);
assert.equal(cleaned[0]!.url, "https://www.linkedin.com/feed/update/urn:li:activity:7532457670528651264/");
assert.equal(cleaned[1]!.impressions, null);
assert.equal(cleaned[1]!.reactions, null);
assert.deepEqual(sync.cleanPosts("nope"), []);

// ── openings: punctuation, quotes and line breaks don't count; a different post doesn't match
assert.ok(sync.sameOpening("I switched off Claude's built-in memory.\n\nMy AI agent still remembers", "I switched off Claude’s built in memory!\nMy AI agent still remembers everything"));
assert.ok(!sync.sameOpening("I switched off Claude's built-in memory.", "I switched on the lights."));
assert.ok(sync.sameOpening("My 10 rules for working with AI:\n\nDrafted wording here", "My 10 rules for working with AI:\n\nwhat I actually posted"), "the first line alone is enough");
assert.ok(!sync.sameOpening("Hi\nsomething", "Hi\nelse entirely"), "a short first line alone isn't");

// ── topics: the one its text names, else the first
const automation = as(() => db.createPublisherVertical({ name: "Automation", language: "en" }));
const voice = as(() => db.createPublisherVertical({ name: "Voice agents", language: "en" }));
const topics = as(() => db.listPublisherVerticals());
assert.equal(sync.topicFor("I switched all my voice agents to Retell", topics), voice);
assert.equal(sync.topicFor("My 10 rules for working with AI", topics), automation);
assert.equal(sync.topicFor("anything", []), null);

// ── Mana's own items: one posted by Mana (share URN), one he pasted into LinkedIn himself (still a draft), one discarded
const viaApi = as(() => db.createPublisherDraft({ verticalId: automation, pillar: "story", body: "I built a CRM.\n\nIt took a weekend.", language: "en" }));
as(() => db.patchPublisherDraft(viaApi, { status: "posted", post_urn: "urn:li:share:7521576528418336768", post_url: "https://www.linkedin.com/feed/update/urn%3Ali%3Ashare%3A7521576528418336768/", impressions: 350 }));
const pasted = as(() => db.createPublisherDraft({ verticalId: automation, pillar: "story", body: "I switched off Claude's built-in memory.\n\nMy AI agent still remembers everything about me.", language: "en" }));
const binned = as(() => db.createPublisherDraft({ verticalId: automation, pillar: "take", body: "My 10 rules for working with AI:\n\nan old version", language: "en" }));
as(() => db.patchPublisherDraft(binned, { status: "discarded" }));

const page = [
  // Mana's API post: LinkedIn's activity id isn't the share id Mana kept, so it's found by its opening
  { urn: "urn:li:activity:7521576593178267648", text: "I built a CRM.\n\nIt took a weekend, edited on LinkedIn.", impressions: 349, reactions: 9, comments: 2 },
  // a reshare of that post: it carries the post's share id, but it's its own post with its own words
  { urn: "urn:li:activity:7521600000000000000", urns: ["urn:li:share:7521576528418336768"], text: "Still my favourite build of the year.", impressions: 50, reactions: 1, comments: 0 },
  // pasted by hand: found by its opening
  { urn: "urn:li:activity:7529934766968594433", text: "I switched off Claude’s built-in memory.\n\nMy AI agent still remembers everything about me. I asked it many times.", impressions: 238, reactions: 10, comments: 3 },
  // straight on LinkedIn: new
  { urn: "urn:li:activity:7531617911086596096", text: "I switched all my voice agents to Retell's Tell 1 model.\n\nRetell used to be only the orchestration layer.", impressions: 156, reactions: 4, comments: 0 },
  { urn: "urn:li:activity:7532457670528651264", text: "My 10 rules for working with AI:\n\n1 Use only Claude Code.", impressions: 5836, reactions: 10, comments: 7 },
  // no impressions: maybe not his, so never created
  { urn: "urn:li:activity:7533846856871874561", text: "Someone else's post he scrolled past", impressions: null, reactions: 40, comments: 5 },
];
const now = 1_765_000_000;
const r1 = as(() => sync.syncLinkedInPosts(sync.cleanPosts(page), now));
assert.deepEqual([r1.created, r1.updated, r1.unchanged, r1.skipped], [3, 2, 0, 1]);

const api = as(() => db.getPublisherDraft(viaApi))!;
assert.deepEqual([api.impressions, api.reactions, api.comments], [349, 9, 2], "the first reading replaces his hand-typed 350");
assert.equal(api.li_activity_urn, "urn:li:activity:7521576593178267648");
assert.equal(api.post_urn, "urn:li:share:7521576528418336768", "the share URN the analytics API needs is kept");
assert.match(api.post_url!, /share/, "his link stays");
assert.equal(api.body, "I built a CRM.\n\nIt took a weekend.", "Mana never rewrites a post's text");

const p = as(() => db.getPublisherDraft(pasted))!;
assert.equal(p.status, "posted");
assert.equal(p.posted_at, sync.urnTime("urn:li:activity:7529934766968594433"), "dated when LinkedIn says it went out");
assert.deepEqual([p.impressions, p.reactions, p.comments, p.metrics_synced_at], [238, 10, 3, now]);
assert.equal(p.hook_used, "I switched off Claude’s built-in memory.", "the first line as it went out on LinkedIn");
assert.equal(p.post_url, "https://www.linkedin.com/feed/update/urn:li:activity:7529934766968594433/");

const all = as(() => db.listPublisherDrafts());
const retell = all.find((d) => d.li_activity_urn === "urn:li:activity:7531617911086596096")!;
assert.equal(retell.status, "posted");
assert.equal(retell.vertical_id, voice);
assert.equal(retell.body, "I switched all my voice agents to Retell's Tell 1 model.\n\nRetell used to be only the orchestration layer.");
assert.equal(retell.posted_at, sync.urnTime("urn:li:activity:7531617911086596096"));
assert.deepEqual([retell.impressions, retell.reactions, retell.comments], [156, 4, 0]);
assert.match(retell.source_note!, /straight on LinkedIn/);
const rules = all.find((d) => d.li_activity_urn === "urn:li:activity:7532457670528651264")!;
assert.notEqual(rules.id, binned, "a discarded draft is never brought back");
assert.equal(rules.vertical_id, automation);
assert.equal(as(() => db.getPublisherDraft(binned))!.status, "discarded");
assert.ok(!all.some((d) => d.body.startsWith("Someone else")));
const reshare = all.find((d) => d.li_activity_urn === "urn:li:activity:7521600000000000000")!;
assert.notEqual(reshare.id, viaApi, "a reshare is its own post, not the one it shares");
assert.equal(reshare.impressions, 50);

// ── the same page again: nothing changes, nothing doubles
const count = all.length;
const r2 = as(() => sync.syncLinkedInPosts(sync.cleanPosts(page), now + 60));
assert.deepEqual([r2.created, r2.updated, r2.unchanged], [0, 0, 5]);
assert.equal(as(() => db.listPublisherDrafts()).length, count);

// ── a day later: new numbers land; one he edited on LinkedIn is still found by its id; a lower reading is ignored
const r3 = as(() => sync.syncLinkedInPosts(sync.cleanPosts([
  { urn: "urn:li:activity:7531617911086596096", text: "Totally rewritten opening on LinkedIn", impressions: 201, reactions: 5, comments: 1 },
  { urn: "urn:li:activity:7532457670528651264", text: "My 10 rules for working with AI:", impressions: 5836, reactions: 9, comments: 8 },
]), now + 86400));
assert.deepEqual([r3.created, r3.updated], [0, 2]);
const retell2 = as(() => db.getPublisherDraft(retell.id))!;
assert.deepEqual([retell2.impressions, retell2.reactions, retell2.comments, retell2.metrics_synced_at], [201, 5, 1, now + 86400]);
assert.equal(retell2.body, retell.body);
const rules2 = as(() => db.getPublisherDraft(rules.id))!;
assert.deepEqual([rules2.reactions, rules2.comments], [10, 8]);
assert.equal(as(() => db.listPublisherDrafts()).length, count);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("publisher-linkedin-sync: ok");
