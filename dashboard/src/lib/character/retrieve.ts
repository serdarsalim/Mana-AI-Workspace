// Which of its memories come to mind for a message.
//
//   score = w_rel * relevance + w_ret * retention + w_imp * importance / 10
//
// Park et al. 2023 sum recency, importance and relevance with equal weights
// after min-max normalizing each over the candidates. Two changes here:
//   - No min-max: with a handful of candidates it turns tiny differences
//     into 0-vs-1 swings. Each term already lives on 0-1.
//   - A relevance floor. The paper's agents surface important memories
//     unprompted (they're simulating a day). In a conversation, an important
//     but unrelated memory is noise, and "remembering" his old problems
//     without being asked is how the advisor became a nag. The
//     self-description carries what is always relevant.
// Retention replaces Park's recency: it's recency scaled by how well the
// memory is held (memory.ts). And a strong cue wins over retention: asked
// about something directly, the old memory comes back first, rather than
// losing its place to fresher ones that are only loosely related. Faded
// memories still drop out, by status.
import { contentTerms, cosine, type EmbeddingCache } from "./embed";
import { retention } from "./memory";
import type { CharacterTuning, MemoryRecord } from "./types";

/** Share of the query's distinct content words that the text contains. */
export function lexicalCoverage(queryTerms: string[], text: string): number {
  const q = new Set(queryTerms);
  if (!q.size) return 0;
  const have = new Set(contentTerms(text));
  let hit = 0;
  for (const w of q) if (have.has(w)) hit++;
  return hit / q.size;
}

export function calibrate(cos: number, calibration: { floor: number; ceil: number }): number {
  return Math.min(1, Math.max(0, (cos - calibration.floor) / (calibration.ceil - calibration.floor)));
}

/** Relevance of any text to the current message (and, more weakly, the last few turns). */
export class Relevance {
  private vectors: Promise<{ message: number[]; recent: number[] | null }>;
  private terms: { message: string[]; recent: string[] };
  constructor(private cache: EmbeddingCache, private t: CharacterTuning, message: string, recent = "") {
    this.terms = { message: contentTerms(message), recent: contentTerms(recent) };
    this.vectors = Promise.all([cache.query(message), recent.trim() ? cache.query(recent) : null]).then(([message, recent]) => ({ message, recent }));
    this.vectors.catch(() => {}); // awaited by of(); a failure surfaces there, not as an unhandled rejection
  }

  async of(text: string): Promise<number> {
    const { message, recent } = await this.vectors;
    const v = await this.cache.passage(text);
    const blend = (vec: number[], terms: string[]) => (1 - this.t.lexicalShare) * calibrate(cosine(vec, v), this.cache.calibration) + this.t.lexicalShare * lexicalCoverage(terms, text);
    const now = blend(message, this.terms.message);
    // Recent turns give continuity to a short follow-up ("and the pricing?")
    // but never outrank the message itself.
    return recent ? Math.max(now, 0.6 * blend(recent, this.terms.recent)) : now;
  }
}

export interface Scored {
  memory: MemoryRecord;
  relevance: number;
  retention: number;
  score: number;
}

export function score(memory: MemoryRecord, relevance: number, now: number, t: CharacterTuning): Scored {
  const r = retention(memory, now);
  const w = t.weights;
  return { memory, relevance, retention: r, score: w.relevance * relevance + w.retention * r + w.importance * memory.importance / 10 };
}

/** Active memories relevant to the message, best first. Empty means nothing comes to mind. */
export async function recall(memories: Iterable<MemoryRecord>, rel: Relevance, now: number, t: CharacterTuning): Promise<Scored[]> {
  const out: Scored[] = [];
  for (const m of memories) {
    if (m.status !== "active") continue;
    const relevance = await rel.of(m.text);
    if (relevance < t.minRelevance) continue;
    out.push(score(m, relevance, now, t));
  }
  const cued = (s: Scored) => Number(s.relevance >= t.strongCue);
  return out.sort((a, b) => cued(b) - cued(a) || b.score - a.score || b.memory.created_at.localeCompare(a.memory.created_at));
}
