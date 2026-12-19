// The pure half of Publisher's LinkedIn sync (publisher-linkedin-sync.ts has the why): the posts as the clipper sends
// them, checked, and how two texts are judged the same post. No database here, so the clip route can load it.

/** The first non-empty line: the hook, as LinkedIn shows it above "see more" (db.ts hookOf, kept apart from the db). */
export function firstLine(body: string): string {
  return (body.split("\n").find((l) => l.trim()) || "").trim().slice(0, 300);
}

export type LinkedInPost = {
  /** urn:li:activity:<id>, the id LinkedIn's pages show */
  urn: string;
  /** other URNs on the card (urn:li:share:…, urn:li:ugcPost:…): usually what the post reshares, so never matched on */
  urns: string[];
  url: string;
  text: string;
  /** unix seconds */
  postedAt: number | null;
  impressions: number | null;
  reactions: number | null;
  comments: number | null;
};

export type SyncResult = { created: number; updated: number; unchanged: number; skipped: number; posts: { urn: string; id: number | null; action: "created" | "updated" | "unchanged" | "skipped" }[] };

const MAX_POSTS = 100;
const MAX_TEXT = 6000;
const URN = /^urn:li:(activity|share|ugcPost):\d{6,25}$/;

/** LinkedIn ids carry their own time: the top bits are milliseconds since 1970. */
export function urnTime(urn: string): number | null {
  const id = urn.match(/(\d{15,25})$/)?.[1];
  if (!id) return null;
  const ms = Number(BigInt(id) >> 22n);
  return ms > Date.UTC(2010, 0) && ms < Date.now() + 86_400_000 ? Math.floor(ms / 1000) : null;
}

function count(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n < 1e9 ? Math.floor(n) : null;
}

/** What the extension sent, checked: anything that isn't one of his posts with a LinkedIn id is dropped. */
export function cleanPosts(raw: unknown): LinkedInPost[] {
  if (!Array.isArray(raw)) return [];
  const out = new Map<string, LinkedInPost>();
  for (const r of raw.slice(0, MAX_POSTS)) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const urn = String(o.urn ?? "").trim();
    if (!URN.test(urn)) continue;
    const urns = Array.isArray(o.urns) ? o.urns.map((u) => String(u ?? "").trim()).filter((u) => URN.test(u) && u !== urn).slice(0, 5) : [];
    const at = count(o.postedAt);
    const p: LinkedInPost = {
      urn, urns,
      url: `https://www.linkedin.com/feed/update/${urn}/`,
      text: String(o.text ?? "").replace(/\r\n?/g, "\n").replace(/[ \t ]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_TEXT),
      postedAt: at && at > 1_262_304_000 ? at : urnTime(urn),
      impressions: count(o.impressions), reactions: count(o.reactions), comments: count(o.comments),
    };
    // one post seen twice in a batch (the list and the open post): keep the higher numbers and the longer text
    const had = out.get(urn);
    out.set(urn, had ? {
      ...had,
      text: p.text.length > had.text.length ? p.text : had.text,
      urns: [...new Set([...had.urns, ...p.urns])],
      impressions: higher(had.impressions, p.impressions), reactions: higher(had.reactions, p.reactions), comments: higher(had.comments, p.comments),
    } : p);
  }
  return [...out.values()];
}

export function higher(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : Math.max(a, b);
}

/** Text as compared: letters and digits, lowercase, single spaces. Quotes, dashes, emoji and line breaks don't count. */
export function norm(t: string): string {
  return t.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Same post: the first 80 characters agree (or all of the shorter, when it's at least 20), or the first line does. */
export function sameOpening(a: string, b: string): boolean {
  const x = norm(a), y = norm(b);
  const n = Math.min(80, x.length, y.length);
  if (n >= 20 && x.slice(0, n) === y.slice(0, n)) return true;
  const hx = norm(firstLine(a)), hy = norm(firstLine(b));
  return hx.length >= 15 && hx === hy;
}

/** The topic a post goes under: the one whose name its text mentions most, else the first. */
export function topicFor(text: string, topics: { id: number; name: string }[]): number | null {
  if (!topics.length) return null;
  const words = ` ${norm(text)} `;
  let best = topics[0]!, score = 0;
  for (const t of topics) {
    const s = norm(t.name).split(" ").filter((w) => w.length >= 3).reduce((n, w) => n + (words.split(` ${w} `).length - 1) + (words.split(` ${w}s `).length - 1), 0);
    if (s > score) { best = t; score = s; }
  }
  return best.id;
}

