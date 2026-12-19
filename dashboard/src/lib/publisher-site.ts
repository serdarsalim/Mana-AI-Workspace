// The owner's LinkedIn posts on his website's backend, for his website chat's AI assistant (2026-12-06:
// "add all my linkedin posts since they're public and it should automatically know new posts").
//
// Only what is already public on LinkedIn goes out: Publisher's posts marked posted (LinkedIn posts, not YouTube
// scripts) and the posts he imported from LinkedIn's data export. Never drafts. Mana sends the whole set; the site keeps
// exactly that set, so a post he deletes from Publisher leaves the site too. A timer sends it every 30 minutes when it
// changed, and the clipper's LinkedIn sync sends it right away.
import { createHash } from "node:crypto";
import { listPublisherDrafts, runAsUser } from "./db";
import { getSample, listSamples } from "./publisher-library";
import { sameOpening } from "./publisher-linkedin-read";
import { blogConfig } from "./notes-blog";
import { devSkip } from "./dev-mode";

export interface SitePost { key: string; url: string | null; text: string; date: number }

/** His public LinkedIn posts, newest first. Run as the owner. */
export function publicLinkedInPosts(): SitePost[] {
  const out: SitePost[] = [];
  for (const d of listPublisherDrafts()) {
    if (d.status !== "posted" || (d.format ?? "post") !== "post" || !d.body.trim()) continue;
    out.push({ key: d.li_activity_urn || d.post_urn || d.post_url || `draft:${d.id}`, url: d.post_url, text: d.body.trim(), date: (d.posted_at ?? d.created_at) * 1000 });
  }
  for (const s of listSamples()) {
    if (s.source !== "linkedin-export") continue;
    const body = getSample(s.id)?.body.trim();
    if (!body || out.some((p) => sameOpening(p.text, body))) continue;
    out.push({ key: s.url || `sample:${s.id}`, url: s.url, text: body, date: s.posted_on ? Date.parse(s.posted_on) || s.created_at * 1000 : s.created_at * 1000 });
  }
  const seen = new Set<string>();
  return out.filter((p) => !seen.has(p.key) && seen.add(p.key)).sort((a, b) => b.date - a.date);
}

let lastSent = "";
let fetchImpl: typeof fetch = (...a) => fetch(...a);
export function setSiteFetch(fn: typeof fetch): void { fetchImpl = fn; }

/** Sends the set to the website when it changed since the last send. Returns how many posts, or null when unchanged. */
export async function pushLinkedInToSite(ownerLogin: string): Promise<number | null> {
  const posts = runAsUser(ownerLogin, publicLinkedInPosts);
  const hash = createHash("sha256").update(JSON.stringify(posts)).digest("hex");
  if (hash === lastSent) return null;
  const { url, token } = await blogConfig();
  const res = await fetchImpl(`${url}/api/linkedin`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ posts }),
  });
  if (!res.ok) throw new Error(`The website refused the LinkedIn posts (${res.status}).`);
  lastSent = hash;
  return posts.length;
}

export function pushLinkedInSoon(ownerLogin: string): void {
  void pushLinkedInToSite(ownerLogin).catch((e) => console.error("[publisher] LinkedIn to website failed:", e instanceof Error ? e.message : String(e)));
}

export function startLinkedInSiteSync(ownerLogin: string): void {
  if (devSkip("LinkedIn posts to the website (30 min)")) return;
  setTimeout(() => pushLinkedInSoon(ownerLogin), 90_000);
  setInterval(() => pushLinkedInSoon(ownerLogin), 30 * 60_000);
}
