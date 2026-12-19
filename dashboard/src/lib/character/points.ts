// The ledger of what it has raised with him. This is the part of memory that
// stops the nagging: a person doesn't say "your tasks are still waiting"
// every morning because they remember having said it, and that it didn't
// work. Each point keeps every time it came up and how it went, and the
// rules below turn that history into a status. They're deterministic on
// purpose: whether to repeat yourself shouldn't depend on a model's mood.
import type { EmbeddingCache } from "./embed";
import { Relevance } from "./retrieve";
import type { CharacterTuning, Point, PointStatus } from "./types";

const day = (iso: string) => iso.slice(0, 10);

/** Raises that count: the ones since the point last started fresh, when he
 * reopened it or it took it back and later argued it again. */
function current(p: Point): Point["raised"] {
  const since = [p.reopened_at, p.withdrawn_at].filter((x): x is string => !!x).sort().at(-1);
  return since ? p.raised.filter(r => r.at >= since) : p.raised;
}

export function pointStatus(p: Point, t: CharacterTuning): PointStatus {
  // Changing its own mind outranks how the point went, unless it has since
  // argued the point again.
  if (p.withdrawn_at && !p.raised.some(r => r.by !== "him" && r.at > p.withdrawn_at!)) return "withdrawn";
  if (p.raised.some(r => r.landed === "landed")) return "landed";
  const mine = current(p).filter(r => r.by !== "him");
  const misses = mine.filter(r => r.landed === "missed").length;
  const pushbacks = mine.filter(r => r.landed === "pushed_back").length;
  if (pushbacks >= t.holdAfterPushbacks) return "held";
  if (misses >= 1 && misses + pushbacks >= t.dropAfterMisses) return "dropped";
  return "open";
}

/** Whether it should bring this point up unprompted. */
export function mayRaise(p: Point): boolean {
  return p.status === "open";
}

const timesOf = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

/** The one line shown beside a point in the context: what its history means for now.
 * It keeps the count of times it raised the point even after he took it up or
 * reopened it: asked "how often did you suggest that?", the count is the answer. */
export function guidance(p: Point): string {
  const mine = current(p).filter(r => r.by !== "him");
  const times = timesOf(mine.length);
  const ever = p.raised.filter(r => r.by !== "him").length;
  const last = mine[mine.length - 1];
  const landedAt = p.raised.find(r => r.landed === "landed");
  switch (p.status) {
    case "landed":
      return `${ever ? `You raised this ${timesOf(ever)}; he` : "He"} took it up (${day(landedAt!.at)}). No need to say it again; build on it if it matters.`;
    case "dropped":
      return `You've raised this ${times} and it didn't land. Let it go unless he brings it up or something material has changed.`;
    case "held":
      return `He pushed back ${times}. You can still think it, but don't keep pushing. If he asks, say where you stand.`;
    case "withdrawn":
      return `You no longer think this: you changed your mind on ${day(p.withdrawn_at!)}. Don't argue it any more; if it comes up, say where you stand now.`;
    case "open":
      if (!last) return p.reopened_at ? `He brought this up himself (${day(p.reopened_at)}).${ever ? ` Before that you'd raised it ${timesOf(ever)}.` : ""}` : "Not raised yet.";
      if (last.landed === "pushed_back") return `He pushed back on ${day(last.at)}. Don't repeat it without a new reason.`;
      if (last.landed === "missed") return `You said this ${times} (last ${day(last.at)}) and it didn't land. Say it again only with something new.`;
      return `You said this ${times} (last ${day(last.at)}).`;
  }
}

/** Current status alone loses why it stopped raising a point before he later
 * took it up. History questions need both ends of that chronology. */
export function historyGuidance(p: Point, t: CharacterTuning): string {
  const raises = [...p.raised].sort((a,b) => a.at.localeCompare(b.at));
  const dropped = raises.find((r, index) => r.by !== "him" && pointStatus({
    ...p, raised: raises.slice(0, index + 1),
    reopened_at: p.reopened_at && p.reopened_at <= r.at ? p.reopened_at : null,
    withdrawn_at: p.withdrawn_at && p.withdrawn_at <= r.at ? p.withdrawn_at : null,
  }, t) === "dropped");
  const outcomes = raises.map(r => `${day(r.at)}: ${r.by === "him" ? "he took it up himself" : r.landed === "missed" ? "you raised it; it didn't land" : r.landed === "pushed_back" ? "you raised it; he pushed back" : "you raised it"}`).join("; ");
  return `${guidance(p)}${dropped ? ` You let it go on ${day(dropped.at)} after it didn't land, before any later outcome.` : ""}${outcomes ? ` History: ${outcomes}.` : ""}`;
}

/** The existing point a new statement repeats, if any. */
export async function matchPoint(text: string, points: Iterable<Point>, cache: EmbeddingCache, t: CharacterTuning): Promise<Point | null> {
  const rel = new Relevance(cache, t, text);
  let best: { p: Point; r: number } | null = null;
  for (const p of points) {
    const r = await rel.of(p.text);
    if (r >= t.pointMatch && (!best || r > best.r)) best = { p, r };
  }
  return best?.p ?? null;
}
