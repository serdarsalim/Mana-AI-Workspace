// Publisher results, computed one way: what each topic's posts earned over
// the last 30 days, which format does best, and what to write next. Pure
// (drafts in, numbers out), so the Results view (GET /api/publisher/insights),
// the This week home and the writer can't disagree about a number or a
// ranking. Only LinkedIn posts count; YouTube scripts don't.

import { ownerWeekStart } from "./publisher-week";

// Self-contained types (no import from db.ts), so the cockpit can import them via @shared.
export type Format = "proof" | "teach" | "take" | "story"; // Format in db.ts
/** The fields insights read from a draft (InsightDraft has them all). */
export interface InsightDraft {
  id: number;
  vertical_id: number | null;
  pillar: Format;
  format: string | null;
  body: string;
  status: string;
  hook_used: string | null;
  posted_at: number | null;
  impressions: number | null;
  reactions: number | null;
  comments: number | null;
  leads: number | null;
}

export const FORMATS: Format[] = ["proof", "teach", "take", "story"]; // also the rotation order
export const FORMAT_LABEL: Record<Format, string> = { proof: "Case study", teach: "How-to", take: "Opinion", story: "Story" };
export const MIN_MEASURED = 3; // fewer measured posts than this: rotate formats, don't rank them

/** The one score for "did this post work" (the formula the Results view
 * already used). A lead counts like 20 comments or 10,000 views, since leads
 * are what a topic exists for; then comments (conversations, and reach),
 * reactions, views. */
export function postScore(d: Pick<InsightDraft, "leads" | "comments" | "reactions" | "impressions">): number {
  return (d.leads ?? 0) * 100 + (d.comments ?? 0) * 5 + (d.reactions ?? 0) + (d.impressions ?? 0) / 100;
}

export interface FormatStat { format: Format; posts: number; measured: number; avgImpressions: number | null }
export interface TopPost { id: number; hook: string; format: Format; impressions: number | null; comments: number | null; leads: number | null }
export interface TopicInsights {
  topicId: number;
  days: number;
  posts: number; // LinkedIn posts published in the window
  measured: number; // of those, with impressions logged
  unmeasured: number;
  avgImpressions: number | null;
  reactions: number;
  comments: number;
  leads: number;
  byFormat: FormatStat[]; // formats with a post in the window, best average first
  bestFormat: Format | null; // highest average impressions, among measured formats
  lastFormat: Format | null; // the latest post's format, any time
  top: TopPost[]; // up to three, by postScore
  nextFormat: Format; // the default format for the next draft
  writeNext: string; // one line for the This week view
  postedThisWeek: number; // in the owner's ISO week
}

const isLinkedInPost = (d: InsightDraft) => d.status === "posted" && (d.format == null || d.format === "post");
const hookOf = (d: InsightDraft) => (d.hook_used || (d.body.split("\n").find((l) => l.trim()) || "").trim()).slice(0, 300);
const article = (label: string) => (/^[aeiou]/i.test(label) ? "an" : "a");
const views = (n: number) => Math.round(n).toLocaleString("en-US");

/** The format after `last` in the rotation; a case study when there's no history. */
export function rotateFormat(last: Format | null): Format {
  return last ? FORMATS[(FORMATS.indexOf(last) + 1) % FORMATS.length]! : "proof";
}

/** The default format: the best average once there are enough numbers, but
 * never the same format twice in a row (back-to-back formats are reported to
 * cost reach). With fewer than MIN_MEASURED measured posts, rotation only. */
export function chooseFormat(byFormat: FormatStat[], measured: number, last: Format | null): Format {
  if (measured >= MIN_MEASURED) {
    const ranked = byFormat.filter((f) => f.avgImpressions != null).sort((a, b) => b.avgImpressions! - a.avgImpressions!);
    const pick = ranked.find((f) => f.format !== last);
    if (pick) return pick.format;
  }
  return rotateFormat(last);
}

function writeNextLine(i: Omit<TopicInsights, "writeNext">): string {
  const next = FORMAT_LABEL[i.nextFormat];
  const last = i.lastFormat ? FORMAT_LABEL[i.lastFormat] : null;
  const lastPart = last ? `last post was ${article(last)} ${last}` : "";
  if (i.measured >= MIN_MEASURED && i.bestFormat) {
    const best = i.byFormat.find((f) => f.format === i.bestFormat)!;
    return `${FORMAT_LABEL[i.bestFormat]} did best (avg ${views(best.avgImpressions!)} impressions)${lastPart ? `; ${lastPart}` : ""}. Next: ${next}.`;
  }
  if (!last) return `No posts yet. Start with ${article(next)} ${next}.`;
  return `${i.measured ? `Only ${i.measured} measured post${i.measured === 1 ? "" : "s"} so far, so formats rotate` : "No numbers logged yet, so formats rotate"}; ${lastPart}. Next: ${next}.`;
}

/** Per topic: the last `days` of results and what to write next. Topics in
 * `topicIds` get an entry even with no posts; others appear when they have drafts. */
export function publisherInsights(drafts: InsightDraft[], days = 30, opts: { now?: number; topicIds?: number[] } = {}): TopicInsights[] {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const since = now - days * 86400;
  const weekStart = ownerWeekStart(now);
  const ids = opts.topicIds ?? [...new Set(drafts.map((d) => d.vertical_id).filter((v): v is number => v != null))];
  return ids.map((topicId) => {
    const all = drafts.filter((d) => d.vertical_id === topicId && isLinkedInPost(d)).sort((a, b) => (b.posted_at ?? 0) - (a.posted_at ?? 0));
    const posts = all.filter((d) => (d.posted_at ?? 0) >= since);
    const measured = posts.filter((d) => d.impressions != null);
    const sum = (k: "impressions" | "reactions" | "comments" | "leads", list = posts) => list.reduce((n, d) => n + (d[k] ?? 0), 0);
    const byFormat: FormatStat[] = FORMATS.map((format) => {
      const inFormat = posts.filter((d) => d.pillar === format);
      const m = inFormat.filter((d) => d.impressions != null);
      return { format, posts: inFormat.length, measured: m.length, avgImpressions: m.length ? sum("impressions", m) / m.length : null };
    }).filter((f) => f.posts > 0).sort((a, b) => (b.avgImpressions ?? -1) - (a.avgImpressions ?? -1) || b.posts - a.posts);
    const bestFormat = byFormat.find((f) => f.avgImpressions != null)?.format ?? null;
    const lastFormat = all[0]?.pillar ?? null;
    const base = {
      topicId, days,
      posts: posts.length, measured: measured.length, unmeasured: posts.length - measured.length,
      avgImpressions: measured.length ? sum("impressions", measured) / measured.length : null,
      reactions: sum("reactions"), comments: sum("comments"), leads: sum("leads"),
      byFormat, bestFormat, lastFormat,
      top: posts.filter((d) => postScore(d) > 0).sort((a, b) => postScore(b) - postScore(a)).slice(0, 3)
        .map((d) => ({ id: d.id, hook: hookOf(d), format: d.pillar, impressions: d.impressions, comments: d.comments, leads: d.leads })),
      nextFormat: chooseFormat(byFormat, measured.length, lastFormat),
      postedThisWeek: all.filter((d) => (d.posted_at ?? 0) >= weekStart).length,
    };
    return { ...base, writeNext: writeNextLine(base) };
  });
}
