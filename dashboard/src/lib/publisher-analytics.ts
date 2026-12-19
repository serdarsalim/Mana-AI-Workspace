// Publisher metrics auto-sync — pulls REAL impressions/reactions/comments for
// the owner's own LinkedIn posts from the Member Post Analytics API
// (`memberCreatorPostAnalytics`, scope r_member_postAnalytics), launched by
// LinkedIn in July 2025. This closes the loop the metrics editor opened: instead
// of hand-typing numbers off LinkedIn's UI, the cockpit fetches them by post URN.
//
// DORMANT BY DEFAULT. Everything here no-ops unless `publisher.linkedin_token`
// is set. To activate (Path A in the design notes):
//   1. On your LinkedIn developer app, request Community Management API access
//      (free approval form) — this unlocks the r_member_postAnalytics scope.
//   2. Run the 3-legged OAuth consent for that scope, and paste the resulting
//      access token into the Publisher panel's posting setup (linkedin_token).
//   3. Post via the n8n webhook so the post URN is captured (publishDraft stores
//      whatever URN the webhook returns), or paste the post URL at mark-posted.
// Once a token + a post_urn exist, sync fills impressions/reactions/comments and
// the feedback loop in publisher-fill.ts starts learning from real numbers.
//
// `leads` is never touched here — only the owner knows which DM a post produced.

import {
  runAsUser,
  listPublisherDrafts,
  getPublisherDraft,
  patchPublisherDraft,
  getSetting,
  notify,
  type PublisherDraftRow,
} from "./db";
import { retireNotifications } from "./notifications";

const API_BASE = "https://api.linkedin.com/rest/memberCreatorPostAnalytics";
// LinkedIn's versioned API needs a YYYYMM header; overridable via setting as they roll versions.
const DEFAULT_VERSION = "202606";

export function hasLinkedInToken(): boolean {
  return !!(getSetting("publisher.linkedin_token") || "").trim();
}

// Pull a ugcPost / share / activity URN out of a raw URN string or a LinkedIn
// post URL. The analytics `entity` finder wants a ugcPost or share URN — a URN
// captured from the posting webhook is already the right type; an activity URN
// parsed from a public URL may not resolve and will surface an error on sync.
export function parsePostUrn(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = input.trim();
  const direct = s.match(/urn:li:(ugcPost|share|activity):(\d+)/i);
  if (direct) return `urn:li:${direct[1]}:${direct[2]}`;
  // Public URLs embed the id as urn%3Ali%3Aactivity%3A<id> or activity-<id>-.
  const enc = s.match(/urn%3Ali%3A(ugcPost|share|activity)%3A(\d+)/i);
  if (enc) return `urn:li:${enc[1]}:${enc[2]}`;
  const slug = s.match(/(?:activity[:-])(\d{15,})/i);
  if (slug) return `urn:li:activity:${slug[1]}`;
  return null;
}

// Encode a URN for the entity query param per LinkedIn's rest.li 2.0 format:
//   ugcPost → (ugc:urn%3Ali%3AugcPost%3A<id>)   share → (share:urn%3Ali%3Ashare%3A<id>)
function entityParam(urn: string): string | null {
  const m = urn.match(/urn:li:(ugcPost|share):(\d+)/);
  if (!m) return null; // activity URNs aren't accepted by the entity finder
  const key = m[1] === "ugcPost" ? "ugc" : "share";
  return `(${key}:${encodeURIComponent(urn)})`;
}

type Metric = "IMPRESSION" | "REACTION" | "COMMENT";

async function fetchMetric(token: string, version: string, entity: string, queryType: Metric): Promise<number | null> {
  const url = `${API_BASE}?q=entity&entity=${entity}&queryType=${queryType}&aggregation=TOTAL`;
  try {
    const r = await fetch(url, {
      headers: {
        "Authorization": `Bearer ${token}`,
        "X-Restli-Protocol-Version": "2.0.0",
        "Linkedin-Version": version,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(30_000), // a hung call returns null like any other failure
    });
    if (!r.ok) return null;
    const json = (await r.json()) as { elements?: Array<{ count?: number }> };
    const total = (json.elements ?? []).reduce((sum, e) => sum + (Number(e.count) || 0), 0);
    return Number.isFinite(total) ? total : null;
  } catch {
    return null;
  }
}

export interface SyncResult { ok: boolean; reason?: string; impressions?: number | null; reactions?: number | null; comments?: number | null; }

// Sync one draft's metrics. Caller wraps in runAsUser for owner scoping.
export async function syncDraftMetrics(id: number): Promise<SyncResult> {
  const token = (getSetting("publisher.linkedin_token") || "").trim();
  if (!token) return { ok: false, reason: "no LinkedIn token set (Publisher → posting setup)" };
  const version = (getSetting("publisher.linkedin_version") || DEFAULT_VERSION).trim();
  const draft = getPublisherDraft(id);
  if (!draft) return { ok: false, reason: "draft not found" };
  const urn = draft.post_urn || parsePostUrn(draft.post_url);
  if (!urn) return { ok: false, reason: "no post URN — paste the post URL first" };
  const entity = entityParam(urn);
  if (!entity) return { ok: false, reason: `URN ${urn} isn't a ugcPost/share — the entity finder can't read it` };
  const [impressions, reactions, comments] = await Promise.all([
    fetchMetric(token, version, entity, "IMPRESSION"),
    fetchMetric(token, version, entity, "REACTION"),
    fetchMetric(token, version, entity, "COMMENT"),
  ]);
  if (impressions == null && reactions == null && comments == null) {
    return { ok: false, reason: "API returned nothing (token expired, scope missing, or URN unreadable)" };
  }
  const patch: Parameters<typeof patchPublisherDraft>[1] = { metrics_synced_at: Math.floor(Date.now() / 1000) };
  if (impressions != null) patch.impressions = impressions;
  if (reactions != null) patch.reactions = reactions;
  if (comments != null) patch.comments = comments;
  patchPublisherDraft(id, patch);
  return { ok: true, impressions, reactions, comments };
}

// Sync every recently-posted draft that carries a URN. Metrics keep moving for
// ~2 weeks after posting, then settle — so we only refresh posts from the last
// 21 days to stay well under the ~100 calls/day member rate limit.
export async function syncAllPublisherMetrics(login: string): Promise<{ synced: number; failed: number }> {
  if (!hasLinkedInToken()) return { synced: 0, failed: 0 };
  const cutoff = Math.floor(Date.now() / 1000) - 21 * 86400;
  const targets = runAsUser(login, () => listPublisherDrafts())
    .filter((d: PublisherDraftRow) => d.status === "posted" && (d.posted_at ?? 0) >= cutoff && (d.post_urn || d.post_url));
  let synced = 0, failed = 0;
  for (const d of targets) {
    const r = await runAsUser(login, () => syncDraftMetrics(d.id));
    if (r.ok) synced++; else failed++;
  }
  return { synced, failed };
}

// Every 6h, refresh recent posts' metrics if a token is configured. Also runs
// shortly after boot so a restart never leaves numbers stale for long.
export function startPublisherMetricsTick(ownerLogin: string): void {
  const run = (): void => {
    if (!hasLinkedInToken()) return;
    void syncAllPublisherMetrics(ownerLogin)
      .then(({ synced, failed }) => {
        // A sync that worked is no news; a card only when numbers are missing,
        // at most one a week, cleared by the next full sync (2026-11-22).
        if (failed > 0) {
          const monday = new Date();
          monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
          runAsUser(ownerLogin, () => notify({
            source: "publisher", kind: "publisher-metrics",
            title: `LinkedIn wouldn't share numbers for ${failed} post${failed === 1 ? "" : "s"}, so their stats in Publisher are out of date.`,
            body: "Usually that means the LinkedIn token has expired.",
            dedupKey: `publisher-metrics-unreadable:${monday.toISOString().slice(0, 10)}`,
          }));
        } else if (synced > 0) {
          runAsUser(ownerLogin, () => retireNotifications(["publisher-metrics-unreadable:"]));
        }
      })
      .catch((e) => console.error("[publisher] metrics tick failed:", e instanceof Error ? e.message : String(e)));
  };
  setInterval(run, 6 * 60 * 60 * 1000);
  setTimeout(run, 45_000);
}
