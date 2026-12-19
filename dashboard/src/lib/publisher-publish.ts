// Publisher's posting path: one draft goes out through the owner's LinkedIn
// app, or through the n8n webhook when LinkedIn isn't connected, or parks in
// Drafts with a copy-and-post notification when neither exists. The
// scheduler posts due drafts every minute and warns before the LinkedIn
// connection runs out.
//
// Before any network call the draft is claimed as 'posting' in the database
// (claimForPosting), and only then sent. A crash between LinkedIn's answer and
// the status write leaves it 'posting', not 'approved', so the scheduler can't
// send it again; reconcileStuckPosts hands it back with a "check LinkedIn"
// notification once it's 10 minutes old. The in-memory set stays as a second
// guard against a click and the scheduler racing inside one process.
//
// Nothing goes out while publishBlockers (publisher-lint.ts) lists a reason:
// a failing check (too long, an unfilled gap). Post now, the scheduler and the chat verb all come through here; only
// "I posted it" (copy and paste by hand) skips it, since nothing is sent.
//
// Lives outside server.ts so the path can be tested with a fake LinkedIn
// (publisher-publish.test.ts): the network calls go through `deps`.

import { promises as fs } from "node:fs";
import path from "node:path";
import {
  runAsUser, getPublisherDraft, patchPublisherDraft, listDuePublisherDrafts, getSetting, notify,
  claimForPosting, listStuckPosting, hookOf, listPostsAwaitingNumbers,
  type PublisherDraftRow,
} from "./db";
import { linkedInStatus, postToLinkedIn, commentOnLinkedIn } from "./publisher-linkedin";
import { parsePostUrn } from "./publisher-analytics";
import { publishBlockers, textHash } from "./publisher-lint";

export interface PostImage { jpeg: Buffer; alt: string | null }

export interface PublishDeps {
  linkedInConnected: () => boolean;
  post: (text: string, image: PostImage | null) => Promise<{ urn: string | null; url: string | null }>;
  comment: (postUrn: string, text: string) => Promise<void>;
  loadImage: (draft: PublisherDraftRow) => Promise<PostImage | null>;
  fetch: typeof fetch;
}

let uploadDir = "";

const defaultDeps: PublishDeps = {
  linkedInConnected: () => linkedInStatus().connected,
  post: (text, image) => postToLinkedIn(text, image),
  comment: (postUrn, text) => commentOnLinkedIn(postUrn, text),
  // The library WebP goes up as a JPEG; alt text is the image prompt's first sentence.
  loadImage: async (draft) => {
    const file = draft.image_url?.match(/^\/api\/uploads\/([a-f0-9-]{36}\.(?:webp|png|jpe?g))$/i)?.[1];
    if (!file || !uploadDir) return null;
    const { default: sharp } = await import("sharp");
    const jpeg = await sharp(await fs.readFile(path.join(uploadDir, file))).jpeg({ quality: 90 }).toBuffer();
    return { jpeg, alt: draft.image_prompt ? draft.image_prompt.split(/(?<=\.)\s/)[0]!.slice(0, 300) : null };
  },
  fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(30_000) }),
};
let deps: PublishDeps = defaultDeps;

/** Tests swap in fakes; no argument restores the real calls. */
export function setPublishDeps(next?: Partial<PublishDeps>): void {
  deps = next ? { ...defaultDeps, ...next } : defaultDeps;
}

export type PublishResult =
  | { outcome: "posted"; url: string | null; commentError?: string }
  | { outcome: "parked" } // no LinkedIn and no webhook: approved, to copy and post by hand
  | { outcome: "blocked"; reasons: string[] }
  | { outcome: "failed"; error: string }
  | { outcome: "busy" } // already posted, or going out right now
  | { outcome: "missing" };

/** What stops this draft from posting, judged on its stored text. Call inside runAsUser. */
export function blockersForDraft(draft: PublisherDraftRow): string[] {
  return publishBlockers(draft.body, draft.first_comment);
}

/** The first comment, for notifications on the paths where Mana can't post it. */
const commentNote = (draft: PublisherDraftRow) => {
  const c = (draft.first_comment || "").trim();
  return c ? `\nThen add this as the first comment:\n${c}` : "";
};

const firstLine = (body: string) => (body.split("\n").find((l) => l.trim()) || "").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

const publishing = new Set<number>(); // a click and the scheduler must not post the same draft twice

/** Posts one draft now. `scheduled` marks the scheduler's attempt: a refused
 * scheduled post loses its time, so it doesn't retry every minute. */
export async function publishDraft(id: number, login: string, opts: { scheduled?: boolean } = {}): Promise<PublishResult> {
  if (publishing.has(id)) return { outcome: "busy" };
  publishing.add(id);
  try {
    return await publishDraftOnce(id, login, !!opts.scheduled);
  } finally {
    publishing.delete(id);
  }
}

async function publishDraftOnce(id: number, login: string, scheduled: boolean): Promise<PublishResult> {
  const draft = runAsUser(login, () => getPublisherDraft(id));
  if (!draft) return { outcome: "missing" };
  if (draft.status === "posted" || draft.status === "posting") return { outcome: "busy" };
  if (draft.status === "discarded") return { outcome: "blocked", reasons: ["It's discarded. Reopen it first."] };
  // YouTube scripts never hit the posting webhook — approving one just parks it
  // as ready-to-record; recording/uploading is the owner's manual leg.
  if (draft.format === "yt_script") {
    runAsUser(login, () => patchPublisherDraft(id, { status: "approved" }));
    return { outcome: "parked" };
  }
  const reasons = runAsUser(login, () => blockersForDraft(draft));
  if (reasons.length) {
    runAsUser(login, () => {
      if (scheduled) patchPublisherDraft(id, { scheduled_at: null });
      notify({
        source: "publisher", kind: "publisher-post",
        title: scheduled ? "A scheduled post didn't go out" : "Not posted: some checks still fail",
        body: `"${clip(firstLine(draft.body), 80)}"\n${reasons.map((r) => `- ${r}`).join("\n")}\n${scheduled ? "It's back in Drafts without a time. Fix these in the editor, then schedule it again." : "Fix these in the editor, then post again."}`,
        dedupKey: `publisher-blocked-${id}-${textHash(draft.body)}-${scheduled ? draft.scheduled_at ?? 0 : "now"}`,
      });
    });
    return { outcome: "blocked", reasons };
  }
  // Direct to LinkedIn when the owner's app is connected (phase 5); the n8n
  // webhook below stays as the fallback.
  const webhook = (getSetting("publisher.webhook_url") || "").trim();
  const viaLinkedIn = deps.linkedInConnected();
  if (viaLinkedIn || webhook) {
    let claimed = false;
    try { claimed = runAsUser(login, () => claimForPosting(id)); } catch (e) {
      // Fail closed: without the stored 'posting' mark, nothing goes out.
      return { outcome: "failed", error: `Couldn't mark the post as going out: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (!claimed) return { outcome: "busy" };
  }
  if (viaLinkedIn) {
    let sent: { urn: string | null; url: string | null };
    try {
      const image = await deps.loadImage(draft);
      sent = await deps.post(draft.body, image);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      runAsUser(login, () => {
        patchPublisherDraft(id, { status: "approved", scheduled_at: null });
        notify({
          source: "publisher", kind: "publisher-post",
          title: "LinkedIn post failed. It's back in Drafts",
          body: error,
          dedupKey: `publisher-postfail-${id}-${Date.now()}`,
        });
      });
      return { outcome: "failed", error };
    }
    // The post exists on LinkedIn from here on. If this write fails, the draft
    // stays 'posting' and the stuck check reports it; it never goes back to
    // Drafts as if nothing happened.
    const { urn, url } = sent;
    runAsUser(login, () => {
      patchPublisherDraft(id, { status: "posted", scheduled_at: null, hook_used: hookOf(draft.body), ...(urn ? { post_urn: urn } : {}), ...(url ? { post_url: url } : {}) });
      notify({
        source: "publisher", kind: "publisher-post",
        title: "Posted to LinkedIn. Now the first hour",
        body: "Reply to every comment in the next hour; replies lift reach more than anything else you do today.",
        dedupKey: `publisher-posted-${id}`,
      });
    });
    // The first comment goes up after the post is recorded. Its failure never fails the post.
    const comment = (draft.first_comment || "").trim();
    if (!comment) return { outcome: "posted", url };
    let commentError = "";
    try {
      if (!urn) throw new Error("LinkedIn didn't return the post's id");
      await deps.comment(urn, comment);
    } catch (e) {
      commentError = e instanceof Error ? e.message : String(e);
      runAsUser(login, () => notify({
        source: "publisher", kind: "publisher-post",
        title: "Posted, but the first comment failed",
        body: `${commentError}\nAdd it by hand:\n${comment}`,
        dedupKey: `publisher-commentfail-${id}`,
      }));
    }
    return { outcome: "posted", url, ...(commentError ? { commentError } : {}) };
  }
  if (!webhook) {
    runAsUser(login, () => {
      patchPublisherDraft(id, { status: "approved", ...(scheduled ? { scheduled_at: null } : {}) });
      notify({
        source: "publisher", kind: "publisher-post",
        title: "Copy this post to LinkedIn",
        body: `LinkedIn isn't connected and there's no n8n webhook, so Mana can't post it. Copy it from Drafts, post it on LinkedIn, then tap I posted it.${commentNote(draft)}`,
        dedupKey: `publisher-approved-${id}`,
      });
    });
    return { outcome: "parked" };
  }
  let echo: Record<string, unknown> | null = null;
  try {
    const secret = (getSetting("publisher.webhook_secret") || "").trim();
    const r = await deps.fetch(webhook, {
      method: "POST",
      headers: { "content-type": "application/json", ...(secret ? { "x-publisher-secret": secret } : {}) },
      body: JSON.stringify({ text: draft.body, pillar: draft.pillar, draftId: draft.id, firstComment: (draft.first_comment || "").trim() || null }),
    });
    if (!r.ok) throw new Error(`webhook responded ${r.status}`);
    try { echo = (await r.json()) as Record<string, unknown>; } catch { /* no or invalid JSON: posted without a URN */ }
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    runAsUser(login, () => {
      patchPublisherDraft(id, { status: "approved", ...(scheduled ? { scheduled_at: null } : {}) });
      notify({
        source: "publisher", kind: "publisher-post",
        title: "Posting failed. It's back in Drafts",
        body: `n8n webhook error: ${error}. Fix the workflow, or copy the post to LinkedIn by hand.`,
        dedupKey: `publisher-postfail-${id}-${Date.now()}`,
      });
    });
    return { outcome: "failed", error };
  }
  // If the n8n LinkedIn node echoes the post back, keep its URN and URL so
  // the analytics sync can read real impressions later. Any of these shapes
  // works: {urn|postUrn|id} and {url|postUrl|permalink}.
  let postUrn = echo ? parsePostUrn(String(echo.urn ?? echo.postUrn ?? echo.id ?? "")) : null;
  const u = echo ? String(echo.url ?? echo.postUrl ?? echo.permalink ?? "").trim() : "";
  const postUrl = u.startsWith("http") ? u : null;
  if (!postUrn && postUrl) postUrn = parsePostUrn(postUrl);
  runAsUser(login, () => {
    patchPublisherDraft(id, { status: "posted", scheduled_at: null, hook_used: hookOf(draft.body), ...(postUrn ? { post_urn: postUrn } : {}), ...(postUrl ? { post_url: postUrl } : {}) });
    notify({
      source: "publisher", kind: "publisher-post",
      title: "Posted. Now the first hour",
      body: `Reach is decided in the first 60 to 90 minutes: reply to every comment fast, comment on 5 or 6 posts from people you want to reach, and tomorrow morning message today's commenters (mention their comment, ask, don't pitch).${commentNote(draft)}`,
      dedupKey: `publisher-posted-${id}`,
    });
  });
  return { outcome: "posted", url: postUrl };
}

/** Hands back posts stuck in 'posting' for 10 minutes or more: the attempt
 * died with the process (every LinkedIn call gives up after 30 seconds, so a
 * live one never gets that old). Nobody knows if LinkedIn got it, so it goes
 * back to Drafts without its time, and a notification says to check. */
export function reconcileStuckPosts(login: string, nowSec = Math.floor(Date.now() / 1000)): number[] {
  const stuck = runAsUser(login, () => listStuckPosting(nowSec - 10 * 60)).filter((d) => !publishing.has(d.id));
  for (const d of stuck) {
    runAsUser(login, () => {
      patchPublisherDraft(d.id, { status: "approved", scheduled_at: null });
      notify({
        source: "publisher", kind: "publisher-post",
        title: "A post may or may not have gone out",
        body: `"${clip(firstLine(d.body), 80)}" was being posted when the cockpit stopped. Check your LinkedIn profile before posting it again. It's back in Drafts.`,
        dedupKey: `publisher-stuck-${d.id}-${d.posting_started_at ?? 0}`,
      });
    });
  }
  return stuck.map((d) => d.id);
}

/** Asks for a post's numbers 48 hours after it went out, once per post ever:
 * typing them in is the slow step of the whole loop until LinkedIn's
 * analytics API is approved. Posts older than 21 days are left alone (their
 * numbers have settled and a late ask is noise). The notification opens the
 * Publisher pane, whose home lists the posts waiting for numbers. */
export function nudgeForMetrics(login: string, nowSec = Math.floor(Date.now() / 1000)): number[] {
  const due = runAsUser(login, () => listPostsAwaitingNumbers(nowSec - 48 * 3600, nowSec - 21 * 86400));
  for (const d of due) {
    runAsUser(login, () => {
      patchPublisherDraft(d.id, { metrics_nudged_at: nowSec }); // first, so a failure can't repeat the ask
      notify({
        source: "publisher", kind: "publisher-metrics",
        title: `How did "${clip(d.hook_used || firstLine(d.body), 60)}" do?`,
        body: "Enter its impressions and comments from LinkedIn. They pick the next format and the openings the writer learns from.",
        action: { type: "mode", mode: "publisher" },
        dedupKey: `publisher-metrics-${d.id}`,
      });
    });
  }
  return due.map((d) => d.id);
}

// Every minute: post approved drafts whose time has come, hand back posts
// stuck in 'posting', ask for numbers 48 hours after a post, and five days
// before the LinkedIn connection runs out, say so once a day. The stuck
// check also runs once at boot.
export function startPublisherScheduler(ownerLogin: string, opts: { uploadDir: string }): void {
  uploadDir = opts.uploadDir;
  try { reconcileStuckPosts(ownerLogin); } catch (e) {
    console.error("[publisher] boot reconcile failed:", e instanceof Error ? e.message : String(e));
  }
  const tick = (): void => {
    try {
      reconcileStuckPosts(ownerLogin);
      nudgeForMetrics(ownerLogin);
      for (const id of runAsUser(ownerLogin, () => listDuePublisherDrafts(Math.floor(Date.now() / 1000)))) void publishDraft(id, ownerLogin, { scheduled: true });
      const li = linkedInStatus();
      const left = li.expiresAt ? li.expiresAt - Date.now() : null;
      if (li.hasApp && li.expiresAt && left !== null && left < 5 * 86400_000) {
        runAsUser(ownerLogin, () => notify({
          source: "publisher", kind: "publisher-post",
          title: left > 0 ? `LinkedIn connection ends in ${Math.max(1, Math.ceil(left / 86400_000))} day${left > 86400_000 ? "s" : ""}` : "LinkedIn connection ended",
          body: "Publisher → LinkedIn connection → Reconnect. Scheduled posts can't go out without it.",
          dedupKey: `publisher-li-expiry-${new Date().toISOString().slice(0, 10)}`,
        }));
      }
    } catch (e) {
      console.error("[publisher] scheduler tick failed:", e instanceof Error ? e.message : String(e));
    }
  };
  setInterval(tick, 60_000);
  setTimeout(tick, 20_000);
}
