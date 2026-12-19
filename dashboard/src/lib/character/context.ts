// What goes into the prompt for an incoming message, within a token budget:
//
//   1. values                 always (2-3 lines)
//   2. its self-description   always, framed as its own record, not a role
//   3. points already raised  that bear on this message, each with what its
//                             history means now ("let it go unless...")
//   4. memories of itself     recalled by relevance x retention x importance
//   5. about him              Mana's recall for the message, labelled as his
//                             facts, last and with whatever budget is left
//
// No goals, tasks or reminders: the live goals snapshot Mana adds for the
// other personas is what turned the advisor into a nag. Building a context
// counts as remembering: recalled memories are reinforced (pass
// reinforce: false to look without touching).
import { recall, Relevance, type Scored } from "./retrieve";
import { reinforce } from "./memory";
import { guidance, historyGuidance } from "./points";
import type { Ctx } from "./ctx";
import type { MemoryRecord, PointStatus } from "./types";

export interface ContextOptions {
  message: string;
  /** The last few turns, for continuity on short follow-ups. */
  recent?: string[] | string;
  /** Total budget for the whole block, in tokens (estimated at 4 characters each). */
  budgetTokens?: number;
  /** Context about him from Mana's memory, or a function that fetches it for the message. */
  about?: string | ((message: string) => Promise<string>);
  reinforce?: boolean;
  maxMemories?: number;
  /** App results are factual action history, not conversation starters. */
  includeAppActions?: boolean;
  /** Leave the writes (reinforcing what came back, saving new vectors) to
   * the caller as result.writes, so a live turn doesn't wait on them. */
  deferWrites?: boolean;
}

export interface ContextPoint { id: string; text: string; status: PointStatus; mayRaise: boolean; guidance: string; relevance: number }
export interface ContextMemory { id: string; type: MemoryRecord["type"]; kind: MemoryRecord["kind"]; text: string; date: string; landed: string | null; relevance: number; retention: number; score: number }

export interface ContextResult {
  text: string;
  tokens: number;
  sections: { values: string; self: string; selfVersion: number; points: ContextPoint[]; memories: ContextMemory[]; about: string };
  /** Ids of the memories this context recalled, listed or summed up by a
   * point line (and, unless reinforce was false, reinforced). */
  recalled: string[];
  /** With deferWrites: the writes still to run. */
  writes?: () => Promise<void>;
}

export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

/** Mana's facts about him, labelled as his, not the character's views. */
export function aboutBlock(about: string): string {
  return ["<about-him source=\"Mana's memory of him\">", "His facts and context, not your views. Agreeing with him isn't the same as remembering him.", about.trim(), "</about-him>"].join("\n");
}

/** Cuts text to a token budget at a sentence or line end when it can. */
export function truncateTokens(text: string, maxTokens: number): string {
  return truncate(text, maxTokens);
}
const SELF_MAX_TOKENS = 400;
const POINTS_SHARE = 0.25;
const MEMORIES_SHARE = 0.45;

const LABEL: Record<string, string> = {
  said: "you said",
  correction: "you were wrong",
  shift: "you changed your mind",
  noticed: "you noticed",
  exchange: "between you",
  lesson: "your lesson",
  opinion: "your view",
  pattern: "your pattern",
  stance: "where you stand",
};
const LANDED_NOTE: Record<string, string> = { landed: "it landed", missed: "it didn't land", pushed_back: "he pushed back" };

function truncate(text: string, maxTokens: number): string {
  if (estimateTokens(text) <= maxTokens) return text;
  const cut = text.slice(0, maxTokens * 4);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("\n"));
  return `${(end > cut.length / 2 ? cut.slice(0, end + 1) : cut).trim()} [...]`;
}

/** Keeps items in order while they fit. */
function fit<T>(items: T[], render: (x: T) => string, budgetTokens: number): { kept: T[]; used: number } {
  const kept: T[] = [];
  let used = 0;
  for (const x of items) {
    const cost = estimateTokens(render(x)) + 1;
    if (used + cost > budgetTokens) continue;
    kept.push(x);
    used += cost;
  }
  return { kept, used };
}

const renderPoint = (p: ContextPoint) => `- "${p.text}" ${p.guidance}`;
const renderMemory = (m: ContextMemory) => `- ${m.date} · ${LABEL[m.kind] ?? m.kind}${m.landed && LANDED_NOTE[m.landed] ? ` (${LANDED_NOTE[m.landed]})` : ""}: ${m.text}`;

/** A question about an earlier exchange needs its evidence, even when the
 * current point summary already names the subject. */
export const asksPast = (message: string) => /\b(?:remember|recall)\b(?!\s+to\b)|\bremind me (?:what|when|why|how)\b|\b(?:did|had) (?:you|we|I)\b|\b(?:what|how) have (?:you|we|I)\b|\byou (?:said|told|thought)\b/i.test(message);

export async function buildContext(ctx: Ctx, opts: ContextOptions): Promise<ContextResult> {
  const { store, t } = ctx;
  const now = ctx.now();
  const message = String(opts.message || "").trim();
  const history = asksPast(message);
  const recent = Array.isArray(opts.recent) ? opts.recent.slice(-3).join("\n") : String(opts.recent || "");
  const budget = Math.max(300, Math.min(Math.round(opts.budgetTokens || 1800), 12000));
  const maxMemories = Math.max(1, Math.min(opts.maxMemories || 8, 20));

  const self = store.self.text.trim();
  const hasPast = store.memories.size > 0;
  const selfBlock = self
    ? `What you've written about yourself (version ${store.self.version}, ${store.self.written_at?.slice(0, 10)}). It describes you; it isn't a part to play:\n${truncate(self, SELF_MAX_TOKENS)}`
    : hasPast
      ? "You haven't written a description of yourself yet. What you remember is below."
      : "You have no history with him yet. This is the first conversation you'll remember.";
  const head = [
    "<self-memory>",
    "This is your own memory, carried between conversations. Use it the way a person uses what they remember: it informs what you say, you don't recite it.",
    ...(history ? ["He's asking about an earlier exchange. Use the dated memories to say what you said then, without replacing it with a current view or a new critique. A point's current status may describe a later outcome, not why you stopped pushing it earlier."] : []),
    "",
    `Your values:\n${store.values}`,
    "",
    selfBlock,
  ].join("\n");
  const rest = budget - estimateTokens(head) - 20;

  let points: ContextPoint[] = [];
  let memories: ContextMemory[] = [];
  let scored: Scored[] = [];
  let scoredAll: Scored[] = [];
  let used = 0;
  if (message && rest > 0) {
    const rel = new Relevance(ctx.cache, t, message, recent);
    const eligible = [...store.memories.values()].filter(m => opts.includeAppActions !== false || !/^He had me do this in the app:/.test(m.text));
    const all = scoredAll = await recall(eligible, rel, now, t);
    // A point bears on the message if it does, or any time it was raised
    // does: the episodes carry the context the one-line point lacks.
    const viaEpisodes = new Map<string, number>();
    for (const s of all) if (s.memory.point) viaEpisodes.set(s.memory.point, Math.max(viaEpisodes.get(s.memory.point) ?? 0, s.relevance));
    const candidates: ContextPoint[] = [];
    for (const p of store.points.values()) {
      const relevance = Math.max(await rel.of(p.text), viaEpisodes.get(p.id) ?? 0);
      if (relevance >= t.minRelevance) candidates.push({ id: p.id, text: p.text, status: p.status, mayRaise: p.status === "open", guidance: history ? historyGuidance(p, t) : guidance(p), relevance });
    }
    candidates.sort((a, b) => b.relevance - a.relevance);
    const fp = fit(candidates, renderPoint, Math.floor(rest * POINTS_SHARE));
    points = fp.kept;
    used += fp.used;

    // For ordinary conversation the point summary avoids repeating its
    // episodes. A history question needs those dated exchanges: a summary
    // cannot preserve the reply, his reaction, or an earlier reason to stop.
    const shown = new Set(points.map(p => p.id));
    scored = all.filter(s => history || !(s.memory.point && shown.has(s.memory.point))).slice(0, maxMemories * 2);
    const asContext = (s: Scored): ContextMemory => ({ id: s.memory.id, type: s.memory.type, kind: s.memory.kind, text: s.memory.text, date: s.memory.created_at.slice(0, 10), landed: s.memory.landed, relevance: s.relevance, retention: s.retention, score: s.score });
    const fm = fit(scored.map(asContext), renderMemory, Math.floor(rest * POINTS_SHARE) - fp.used + Math.floor(rest * MEMORIES_SHARE));
    memories = fm.kept.slice(0, maxMemories);
    used += memories.reduce((n, m) => n + estimateTokens(renderMemory(m)) + 1, 0);
  }

  let about = "";
  if (opts.about && message) {
    const raw = typeof opts.about === "function" ? await opts.about(message).catch(() => "") : opts.about;
    about = truncate(String(raw || "").trim(), Math.max(0, rest - used - 30));
  }

  const parts = [head];
  if (points.length) parts.push("", "Things you've already raised with him that bear on this:", ...points.map(renderPoint));
  if (memories.length) parts.push("", "What comes back to you:", ...memories.map(renderMemory));
  parts.push("</self-memory>");
  if (about) parts.push("", aboutBlock(about));
  const text = parts.join("\n");

  // Said episodes summed up by a point line came to mind too.
  const shownPoints = new Set(points.map(p => p.id));
  const viaPoints = scoredAll.filter(s => s.memory.point && shownPoints.has(s.memory.point)).map(s => s.memory.id);
  const recalled = [...memories.map(m => m.id), ...viaPoints];
  const writes = async () => {
    if (opts.reinforce !== false && recalled.length) {
      for (const id of recalled) {
        // By id at write time: a deferred write must not undo a change made since.
        const m = store.memories.get(id);
        if (m) await store.saveMemory(reinforce(m, now, t));
      }
      await store.log(recalled.map(id => ({ at: new Date(now).toISOString(), op: "recall" as const, id })));
    }
    await ctx.cache.persist();
  };

  const result: ContextResult = { text, tokens: estimateTokens(text), sections: { values: store.values, self, selfVersion: store.self.version, points, memories, about }, recalled };
  if (opts.deferWrites) return { ...result, writes };
  await writes();
  return result;
}
