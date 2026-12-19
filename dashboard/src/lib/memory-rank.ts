// Recall ranking: which hybrid-search hits reach the agent, and in what
// order. Pure, so it is unit-tested (memory-rank.test.ts) and the eval
// calibration (scripts/memory-calibrate.ts) can replay it over saved
// candidates with other settings.
//
//   relevance  e5 cosines bunch together (0.75-0.9 for related and unrelated
//              memories alike), so a memory must either match strongly or
//              match moderately AND contain the question's rare words
//              (memory-lexical.ts coverage). Nothing passing means abstain.
//   order      the RRF score from dense + BM25, plus small boosts for the
//              scope the question points at, for vault notes over facts
//              captured from conversations, and for fresher memories.
import type { MemoryScope } from "./sentinel-policy";

export interface Candidate {
  /** Cosine between question and memory (e5). */
  dense: number;
  /** Share of the question's rare-word weight the memory contains (0-1). */
  lexical: number;
  /** Reciprocal-rank fusion of the dense and BM25 rankings: the order signal. */
  fused: number;
  domain: string;
  project: string | null;
  observedAt: string | null;
  /** A chunk of a vault note (the reviewed record), not a fact captured from a conversation. */
  curated?: boolean;
}

export interface RecallQuery {
  /** Explicit or inferred scope; family, faith and wellbeing memories outside it must match strongly. */
  scope: MemoryScope;
  /** Asked in another language than the vault's (memory-lexical.ts isForeign). */
  foreign: boolean;
}

export interface RecallTuning {
  /** A cosine this high is relevant on its own. */
  strongScore: number;
  /** The same for a foreign-language question: cross-language cosines run lower. */
  foreignStrongScore: number;
  /** Even a strong same-language cosine needs some literal support. E5 gives
   *  unrelated memories about the same subject scores above the strong gate. */
  strongMinLexical: number;
  /** Cross-language captured facts need at least one shared name/code. Reviewed
   *  vault notes may pass on semantics alone because translated words will not overlap. */
  foreignFactMinLexical: number;
  /** Below this cosine nothing counts, whatever words it shares. */
  minScore: number;
  /** Between minScore and strongScore, the keyword coverage a memory needs. */
  minLexical: number;
  /** Keep only memories within this cosine of the best relevant one. */
  window: number;
  /** Default number of memories returned (get_context's maxMatches overrides). */
  maxResults: number;
  /** Added to the fused score when a memory's project (or domain) is the one the question points at. */
  scopeBoost: number;
  /** Added to the fused score for a vault note. Captured facts are one short sentence, so
   *  they top both the dense and the BM25 ranking on a shared word or two and push the
   *  note that answers the question out of the top 5. */
  curatedBoost: number;
  /** Added to the fused score for a memory observed today, fading to 0 over a year. */
  recencyBoost: number;
}

// Calibrated on the recall eval (pnpm memory:calibrate) on 2026-10-08.
// Fused scores are RRF with k = 60: ~0.016 for a first place in one
// ranking, so 0.004 is worth roughly ten places. curatedBoost added
// 2026-10-23: 0.012-0.017 brings back tmp-05 and tmp-07 with nothing lost,
// from 0.018 ku-07's newest fact falls out of the top 5; 0.014 sits mid-plateau.
export const RECALL_TUNING: RecallTuning = { strongScore: 0.85, foreignStrongScore: 0.77, strongMinLexical: 0.25, foreignFactMinLexical: 0.05, minScore: 0.74, minLexical: 0.5, window: 0.03, maxResults: 5, scopeBoost: 0.004, curatedBoost: 0.014, recencyBoost: 0 };

const SENSITIVE = new Set(["family", "faith", "wellbeing"]);

function inScope(c: Candidate, scope: MemoryScope): boolean {
  if (scope.project) return c.project === scope.project;
  return scope.domain !== "general" && c.domain === scope.domain;
}

function freshness(c: Candidate, now: number): number {
  const observed = Date.parse(String(c.observedAt || ""));
  if (!Number.isFinite(observed)) return 0;
  return Math.max(0, 1 - Math.max(0, now - observed) / (365 * 86_400_000));
}

/** Relevant candidates, best first. Empty means abstain. */
export function rankRecall<T extends Candidate>(hits: T[], query: RecallQuery, tuning: RecallTuning = RECALL_TUNING, now = Date.now()): T[] {
  const strong = query.foreign ? tuning.foreignStrongScore : tuning.strongScore;
  const relevant = hits.filter(h => {
    // Cosine alone is not evidence. Same-subject but unrelated facts routinely
    // score 0.85+, and a captured English fact can top a Turkish query only
    // because both mention the owner. Require a little literal support in English;
    // across languages, trust semantic-only matches only from reviewed notes.
    const supportedStrong = query.foreign
      ? h.curated || h.lexical >= tuning.foreignFactMinLexical
      : h.lexical >= tuning.strongMinLexical;
    if (h.dense >= strong && supportedStrong) return true;
    // Family, faith and wellbeing memories don't surface on word overlap
    // in a conversation about something else.
    if (SENSITIVE.has(h.domain) && h.domain !== query.scope.domain) return false;
    return h.dense >= tuning.minScore && h.lexical >= tuning.minLexical;
  });
  if (!relevant.length) return [];
  const best = Math.max(...relevant.map(h => h.dense));
  // A vault note is measured against the best vault note, not against a
  // one-sentence captured fact: those top the cosine on a shared name alone
  // and would otherwise squeeze the note that answers out of the window
  // (tmp-07, 2026-10-28: a project fact at 0.88 cut the name-history note at 0.84).
  const curatedOnly = relevant.filter(h => h.curated);
  const bestCurated = curatedOnly.length ? Math.max(...curatedOnly.map(h => h.dense)) : best;
  const score = (h: T) => h.fused + (inScope(h, query.scope) ? tuning.scopeBoost : 0) + (h.curated ? tuning.curatedBoost : 0) + tuning.recencyBoost * freshness(h, now);
  return relevant
    .filter(h => h.dense >= (h.curated ? bestCurated : best) - tuning.window)
    .map(h => ({ h, s: score(h) }))
    .sort((a, b) => b.s - a.s || String(b.h.observedAt || "").localeCompare(String(a.h.observedAt || "")))
    .map(x => x.h);
}
