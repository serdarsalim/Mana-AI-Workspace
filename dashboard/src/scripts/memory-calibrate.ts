// Calibrate recall's tuning (lib/memory-rank.ts) on the recall eval.
//
//   pnpm memory:calibrate            (on the Pro, cockpit running)
//
// Asks the live cockpit once per eval question for every hybrid-search
// candidate with its scores (/api/memory/context?explain=1), then replays
// rankRecall over those candidates for a grid of settings and scores each
// with the eval's own scorer. Prints the settings no other setting beats on
// recall@5, wrong-memory and abstention at once, and the current one.
// Nothing is saved; copy a chosen setting into RECALL_TUNING and confirm
// with tools/memory/eval/run.mjs.
//
// 48 questions are few (8 abstention, 12 with a superseded memory), so one
// question moves a metric by 8-12 points. Prefer a setting whose neighbours
// score about the same over a lone best cell.
import { promises as fs } from "node:fs";
import path from "node:path";
import { rankRecall, RECALL_TUNING, type Candidate, type RecallTuning } from "../lib/memory-rank";
import type { MemoryScope } from "../lib/sentinel-policy";
import { manaPaths } from "../lib/paths";

interface Question { id: string; group: string; variant?: string; query: string; project?: string; domain?: string; expected?: unknown[]; forbidden?: unknown[] }
type Row = { id: string; group: string; variant: string; latencyMs: number; score: { recallAtK: number | null; wrong: boolean | null; correctAbstention: boolean | null; abstained: boolean } };
type Metrics = { recallAt5: number | null; wrongMemoryRate: number | null; abstentionAccuracy: number | null; falseAbstentionRate: number | null };
type Hit = Candidate & { id: string; memory: string; metadata: { source: string; domain: string; project: string | null; observedAt: string | null } };

const evalDir = path.join(manaPaths().tools, "memory/eval");
const scorer = await import(path.join(evalDir, "score.mjs")) as {
  scoreQuestion(q: Question, matches: unknown[]): Row["score"];
  aggregate(rows: Row[]): Metrics;
};
const BASE = (process.env.MANA_COCKPIT_URL || "http://127.0.0.1:7317").replace(/\/$/, "");
// The question set is the owner's own memory, so it lives in their extensions (or MANA_EVAL_DATASET).
const dataset = process.env.MANA_EVAL_DATASET || path.join(manaPaths().extensions, "memory-eval/questions.json");
const { questions } = JSON.parse(await fs.readFile(dataset, "utf8")) as { questions: Question[] };

const cases: Array<{ q: Question; scope: MemoryScope; foreign: boolean; hits: Hit[] }> = [];
for (const q of questions) {
  const params = new URLSearchParams({ query: q.query, explain: "1" });
  if (q.project) params.set("project", q.project);
  if (q.domain) params.set("domain", q.domain);
  const response = await fetch(`${BASE}/api/memory/context?${params}`, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${q.id}: context returned ${response.status}`);
  const body = await response.json() as { scope: MemoryScope; degraded: boolean; foreign?: boolean; candidates?: Hit[] };
  if (body.degraded || !body.candidates) throw new Error(`${q.id}: recall degraded or explain unsupported`);
  cases.push({ q, scope: body.scope, foreign: !!body.foreign, hits: body.candidates.map(c => ({ ...c, domain: c.metadata.domain, project: c.metadata.project, observedAt: c.metadata.observedAt })) });
}

// Mirrors memoryContext after ranking: drop repeated text, cap the count.
// The byte budget rarely bites before the cap and is left out.
function evaluate(tuning: RecallTuning) {
  const rows: Row[] = cases.map(({ q, scope, foreign, hits }) => {
    const seen = new Set<string>();
    const kept = rankRecall(hits, { scope, foreign }, tuning).filter(h => { const k = h.memory.toLowerCase().replace(/\s+/g, " "); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, tuning.maxResults);
    return { id: q.id, group: q.group, variant: q.variant || "original", latencyMs: 0, score: scorer.scoreQuestion(q, kept) };
  });
  return { tuning, m: scorer.aggregate(rows), turkish: scorer.aggregate(rows.filter(r => r.variant === "turkish")).recallAt5, rows };
}

const grid: RecallTuning[] = [];
for (const strongScore of [0.84, 0.85, 0.86])
  for (const foreignStrongScore of [0.76, 0.77, 0.78, 0.8])
    for (const minScore of [0.74, 0.76, 0.78])
      for (const minLexical of [0.4, 0.5, 0.6])
        for (const window of [0.02, 0.03, 0.05])
          for (const maxResults of [3, 5, 8])
            for (const scopeBoost of [0, 0.004])
              for (const curatedBoost of [0, 0.002, 0.004, 0.008])
                for (const recencyBoost of [0, 0.002])
                  grid.push({ strongScore, foreignStrongScore, strongMinLexical: 0.25, foreignFactMinLexical: 0.05, minScore, minLexical, window, maxResults, scopeBoost, curatedBoost, recencyBoost });

const pct = (x: number | null) => x == null ? " n/a" : `${(x * 100).toFixed(0).padStart(3)}%`;
type Result = ReturnType<typeof evaluate>;
const show = (r: Result) => `recall@5${pct(r.m.recallAt5)} wrong${pct(r.m.wrongMemoryRate)} abstain${pct(r.m.abstentionAccuracy)} falseAbstain${pct(r.m.falseAbstentionRate)} turkish${pct(r.turkish)}  ${JSON.stringify(r.tuning)}`;
const results = grid.map(evaluate);
const better = (b: Result, a: Result) => (b.m.recallAt5 ?? 0) >= (a.m.recallAt5 ?? 0) && (b.m.wrongMemoryRate ?? 0) <= (a.m.wrongMemoryRate ?? 0) && (b.m.abstentionAccuracy ?? 0) >= (a.m.abstentionAccuracy ?? 0)
  && ((b.m.recallAt5 ?? 0) > (a.m.recallAt5 ?? 0) || (b.m.wrongMemoryRate ?? 0) < (a.m.wrongMemoryRate ?? 0) || (b.m.abstentionAccuracy ?? 0) > (a.m.abstentionAccuracy ?? 0));
const frontier = results.filter(a => !results.some(b => better(b, a))).sort((a, b) => (b.m.recallAt5 ?? 0) - (a.m.recallAt5 ?? 0));
const seen = new Set<string>();
console.log(`[memory-calibrate] ${cases.length} questions, ${grid.length} settings; frontier (one setting per result):`);
for (const r of frontier) {
  const key = `${r.m.recallAt5}|${r.m.wrongMemoryRate}|${r.m.abstentionAccuracy}`;
  if (seen.has(key)) continue;
  seen.add(key);
  console.log("  " + show(r));
}
const current = evaluate(RECALL_TUNING);
console.log(`current RECALL_TUNING:\n  ${show(current)}`);
// Neighbours: the current setting with one value nudged, to check it sits on a plateau.
const nudges: Array<[keyof RecallTuning, number[]]> = [["strongScore", [-0.01, 0.01]], ["foreignStrongScore", [-0.01, 0.01]], ["strongMinLexical", [-0.05, 0.05]], ["foreignFactMinLexical", [-0.01, 0.01]], ["minScore", [-0.02, 0.02]], ["minLexical", [-0.1, 0.1]], ["window", [-0.01, 0.02]], ["curatedBoost", [0.002, 0.004, 0.008]]];
for (const [key, deltas] of nudges) for (const d of deltas) {
  const r = evaluate({ ...RECALL_TUNING, [key]: Math.round((RECALL_TUNING[key] + d) * 1000) / 1000 });
  console.log(`  ${key} ${d > 0 ? "+" : ""}${d}: recall@5${pct(r.m.recallAt5)} wrong${pct(r.m.wrongMemoryRate)} abstain${pct(r.m.abstentionAccuracy)} turkish${pct(r.turkish)}`);
}
for (const row of current.rows) {
  const s = row.score;
  const missed = s.recallAtK !== null && s.recallAtK < 1;
  if (missed || s.wrong || s.correctAbstention === false) console.log(`  - ${row.id}: ${[missed ? `recall@5 ${s.recallAtK!.toFixed(2)}` : "", s.wrong ? "superseded memory returned" : "", s.correctAbstention === false ? "answered" : ""].filter(Boolean).join(", ")}`);
}
