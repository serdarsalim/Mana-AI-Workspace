// Publisher's numbers from LinkedIn's own pages (2026-12-06: typing metrics by hand is "too much work").
//
// LinkedIn's API gives a personal account neither its posts nor their numbers (Mana holds only w_member_social), so the
// clipper extension reads them off the LinkedIn pages he opens anyway: his activity list, a single post, a post's
// analytics. It sends what it saw to POST /api/clip/linkedin-posts (clip.ts), and this file files it:
//
//   - a post Mana already has is found by its LinkedIn id first (li_activity_urn, post_urn, post_url), else by its
//     opening text; its impressions, reactions and comments are updated, and a draft he pasted into LinkedIn himself
//     becomes posted, dated when LinkedIn says it went out.
//   - a post Mana doesn't have (written straight on LinkedIn) becomes a posted item in the topic whose name its text
//     mentions, else the first topic.
//
// Only three numbers (his call: a small account learns nothing from finer ones): impressions, reactions, comments. The
// first reading of a post replaces numbers he typed by hand; after that a number never goes down: pages round and
// disagree (the analytics page counts replies as comments, the post doesn't), and a reading that drops is likelier a
// misread than a lost like. Only the author sees a post's impressions, so a post
// with none is never created (it may not be his); it can still update one Mana already has.
import {
  createPublisherDraft,
  hookOf,
  listPublisherDrafts,
  listPublisherVerticals,
  patchPublisherDraft,
  setPublisherPostedAt,
  type PublisherDraftRow,
} from "./db";
import { higher, sameOpening, topicFor, type LinkedInPost, type SyncResult } from "./publisher-linkedin-read";

export { cleanPosts, norm, sameOpening, topicFor, urnTime, type LinkedInPost, type SyncResult } from "./publisher-linkedin-read";

const RANK: Record<string, number> = { posted: 0, posting: 1, approved: 2, draft: 3 };

function findDraft(p: LinkedInPost, drafts: PublisherDraftRow[]): PublisherDraftRow | null {
  // only the post's own id: the other URNs on a card belong to what it reshares (a page's post, an older post of his)
  const byId = drafts.find((d) => d.li_activity_urn === p.urn || d.post_urn === p.urn || (d.post_url ?? "").includes(p.urn));
  if (byId) return byId;
  if (!p.text) return null;
  // by text, only a draft not already tied to another LinkedIn post; posted ones first, then the newest
  const free = drafts.filter((d) => !d.li_activity_urn && (d.format ?? "post") === "post" && sameOpening(d.body, p.text));
  free.sort((a, b) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || b.created_at - a.created_at);
  return free[0] ?? null;
}

/** Files the posts. Run as the owner (Publisher is his). */
export function syncLinkedInPosts(posts: LinkedInPost[], nowSec = Math.floor(Date.now() / 1000)): SyncResult {
  const res: SyncResult = { created: 0, updated: 0, unchanged: 0, skipped: 0, posts: [] };
  const drafts = listPublisherDrafts().filter((d) => d.status !== "discarded");
  const topics = listPublisherVerticals().map((v) => ({ id: v.id, name: v.name, language: v.language }));
  for (const p of posts) {
    const d = findDraft(p, drafts);
    if (!d) {
      if (p.impressions === null || !p.text) { res.skipped++; res.posts.push({ urn: p.urn, id: null, action: "skipped" }); continue; }
      const verticalId = topicFor(p.text, topics);
      const id = createPublisherDraft({
        verticalId, pillar: "take", body: p.text,
        language: topics.find((t) => t.id === verticalId)?.language || "en",
        sourceNote: "Posted straight on LinkedIn; the clipper found it there.",
      });
      patchPublisherDraft(id, {
        status: "posted", post_url: p.url, li_activity_urn: p.urn, hook_used: hookOf(p.text),
        impressions: p.impressions, reactions: p.reactions, comments: p.comments, metrics_synced_at: nowSec,
      });
      if (p.postedAt) setPublisherPostedAt(id, p.postedAt);
      drafts.push({ id, body: p.text, li_activity_urn: p.urn, status: "posted", format: null, created_at: nowSec } as PublisherDraftRow);
      res.created++; res.posts.push({ urn: p.urn, id, action: "created" });
      continue;
    }
    const patch: Parameters<typeof patchPublisherDraft>[1] = {};
    // the first reading replaces what he typed by hand (LinkedIn's count is the real one); after that, never down
    const firstRead = d.metrics_synced_at == null;
    for (const k of ["impressions", "reactions", "comments"] as const) {
      const v = firstRead ? p[k] ?? d[k] : higher(d[k], p[k]);
      if (v !== d[k]) patch[k] = v;
    }
    if (d.li_activity_urn !== p.urn) patch.li_activity_urn = p.urn;
    if (!d.post_url) patch.post_url = p.url;
    const goesPosted = d.status !== "posted";
    if (goesPosted) { patch.status = "posted"; patch.hook_used = d.hook_used ?? hookOf(p.text || d.body); }
    if (!Object.keys(patch).length) { res.unchanged++; res.posts.push({ urn: p.urn, id: d.id, action: "unchanged" }); continue; }
    patch.metrics_synced_at = nowSec;
    patchPublisherDraft(d.id, patch);
    if (goesPosted && p.postedAt) setPublisherPostedAt(d.id, p.postedAt);
    Object.assign(d, patch, goesPosted ? { status: "posted" } : {});
    res.updated++; res.posts.push({ urn: p.urn, id: d.id, action: "updated" });
  }
  return res;
}
