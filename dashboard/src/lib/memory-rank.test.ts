// Run: pnpm test
// Recall ranking: strong match or moderate match with keyword evidence,
// keep near the best, boost scope and freshness.
import assert from "node:assert/strict";
import { rankRecall, type RecallTuning } from "./memory-rank";

const tuning: RecallTuning = { strongScore: 0.85, foreignStrongScore: 0.77, strongMinLexical: 0.25, foreignFactMinLexical: 0.05, minScore: 0.74, minLexical: 0.5, window: 0.05, maxResults: 5, scopeBoost: 0.004, curatedBoost: 0.004, recencyBoost: 0.002 };
const now = Date.parse("2026-10-08T00:00:00Z");
const general = { scope: { domain: "general" as const }, foreign: false };
const hit = (id: string, dense: number, fused: number, extra: Partial<{ lexical: number; domain: string; project: string | null; observedAt: string | null; curated: boolean }> = {}) =>
  ({ id, dense, fused, lexical: 0, domain: "general", project: null, observedAt: null, ...extra });
const ids = (xs: Array<{ id: string }>) => xs.map(x => x.id);

// Nothing strong and no keyword evidence: abstain.
assert.deepEqual(rankRecall([hit("a", 0.84, 0.03), hit("b", 0.8, 0.02, { lexical: 0.3 })], general, tuning, now), []);

// A moderate match needs the question's rare words; below minScore nothing counts.
assert.deepEqual(ids(rankRecall([hit("a", 0.8, 0.03, { lexical: 0.6 }), hit("b", 0.72, 0.03, { lexical: 1 })], general, tuning, now)), ["a"]);

// A high same-subject cosine still needs some literal support. This keeps an
// unrelated Mana infrastructure decision from answering an AWS Lambda query.
assert.deepEqual(rankRecall([hit("unrelated", 0.86, 0.03, { lexical: 0.2 })], general, tuning, now), []);
assert.deepEqual(ids(rankRecall([hit("supported", 0.86, 0.03, { lexical: 0.25 })], general, tuning, now)), ["supported"]);

// Foreign-language questions get a lower strong bar.
{
  const hits = [hit("tr", 0.78, 0.02, { curated: true })];
  assert.deepEqual(rankRecall(hits, general, tuning, now), []);
  assert.deepEqual(ids(rankRecall(hits, { ...general, foreign: true }, tuning, now)), ["tr"]);
}

// A captured fact cannot answer a foreign-language query from cosine alone;
// it needs a shared proper name/code. Reviewed notes may match semantically.
{
  const foreign = { ...general, foreign: true };
  assert.deepEqual(rankRecall([hit("fact", 0.79, 0.02, { lexical: 0.04 })], foreign, tuning, now), []);
  assert.deepEqual(ids(rankRecall([hit("named-fact", 0.79, 0.02, { lexical: 0.05 })], foreign, tuning, now)), ["named-fact"]);
  assert.deepEqual(ids(rankRecall([hit("note", 0.79, 0.02, { curated: true })], foreign, tuning, now)), ["note"]);
}

// Only memories within the window of the best one survive; order is by fused score.
assert.deepEqual(ids(rankRecall([hit("a", 0.92, 0.01, { lexical: 0.3 }), hit("b", 0.88, 0.03, { lexical: 0.3 }), hit("c", 0.86, 0.03, { lexical: 0.3 })], general, tuning, now)), ["b", "a"]);

// A family memory doesn't surface on word overlap outside a family question.
{
  const hits = [hit("w", 0.86, 0.02, { lexical: 0.3 }), hit("f", 0.83, 0.03, { domain: "family", lexical: 0.9 })];
  assert.deepEqual(ids(rankRecall(hits, general, tuning, now)), ["w"]);
  assert.deepEqual(ids(rankRecall(hits, { scope: { domain: "family" }, foreign: false }, tuning, now)), ["f", "w"]);
}

// The inferred project lifts its own memories without filtering others.
{
  const hits = [hit("other", 0.86, 0.03, { lexical: 0.3 }), hit("acme", 0.86, 0.028, { domain: "work", project: "acme", lexical: 0.3 })];
  assert.deepEqual(ids(rankRecall(hits, general, tuning, now)), ["other", "acme"]);
  assert.deepEqual(ids(rankRecall(hits, { scope: { domain: "work", project: "acme" }, foreign: false }, tuning, now)), ["acme", "other"]);
}

// A vault note beats a captured fact that edges it on fused score alone.
{
  const hits = [hit("fact", 0.86, 0.03, { lexical: 0.3 }), hit("note", 0.86, 0.028, { curated: true, lexical: 0.3 })];
  assert.deepEqual(ids(rankRecall(hits, general, { ...tuning, curatedBoost: 0 }, now)), ["fact", "note"]);
  assert.deepEqual(ids(rankRecall(hits, general, tuning, now)), ["note", "fact"]);
}

// Fresher memories win near-ties; a year-old date adds nothing.
{
  const hits = [hit("old", 0.86, 0.02, { observedAt: "2025-10-01", lexical: 0.3 }), hit("new", 0.86, 0.0185, { observedAt: "2026-10-07", lexical: 0.3 })];
  assert.deepEqual(ids(rankRecall(hits, general, tuning, now)), ["new", "old"]);
}

// A captured fact with the top cosine doesn't narrow the window for vault
// notes: they're kept near the best note (tmp-07, 2026-10-28).
{
  const hits = [hit("fact", 0.88, 0.033, { lexical: 1 }), hit("note", 0.858, 0.033, { curated: true, lexical: 1 }), hit("answer", 0.84, 0.03, { curated: true, lexical: 0.66 }), hit("otherFact", 0.84, 0.03, { lexical: 0.66 })];
  const narrow = { ...tuning, window: 0.03 };
  assert.deepEqual(ids(rankRecall(hits, general, narrow, now)).sort(), ["answer", "fact", "note"]);
}

console.log("memory-rank: ok");
