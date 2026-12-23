// Score the recall reader (lib/memory-reader.ts) on the recall eval.
//
//   pnpm memory:reader               (on the Pro, cockpit running)
//   MANA_READER_MODEL=… MANA_READER_EFFORT=… MANA_READER_READ=…  other settings
//
// Searches through the live cockpit (/api/memory/context?explain=1) and runs
// the reader here, so prompts and settings can be tried before a deploy.
// Prints recall by the ranking rules alone next to the reader's. Nothing is
// saved. Two runs differ by up to 10 points, since the model words and picks
// differently each time: compare averages of several runs. The ChatGPT
// connection allows about 250 calls a minute and a run makes 96.
import { promises as fs } from "node:fs";
import path from "node:path";
import { runResponses } from "../lib/ai";
import { readRecall, READER_TUNING, withRules, type Readable } from "../lib/memory-reader";
import { manaPaths } from "../lib/paths";

const scorer = await import(process.env.MANA_EVAL_SCORER || path.join(manaPaths().tools, "memory/eval/score.mjs"));
const BASE = (process.env.MANA_COCKPIT_URL || "http://127.0.0.1:7317").replace(/\/$/, "");
const dataset = process.env.MANA_EVAL_DATASET || path.join(manaPaths().extensions, "memory-eval/questions.json");
const only = process.env.MANA_EVAL_ONLY?.split(",");
const questions = (JSON.parse(await fs.readFile(dataset, "utf8")).questions as any[]).filter(q => !only || only.includes(q.id));
const model = process.env.MANA_READER_MODEL || "gpt-6-luna", effort = process.env.MANA_READER_EFFORT || "none";
const tuning = { ...READER_TUNING, rephraseMs: 20_000, pickMs: 20_000, ...(process.env.MANA_READER_READ ? { read: Number(process.env.MANA_READER_READ) } : {}) };

type Hit = Readable & { memory: string; metadata: { source: string } };
async function context(q: any, query: string) {
  const params = new URLSearchParams({ query, explain: "1", core: "0" });
  for (const k of ["project", "domain"]) if (q[k]) params.set(k, q[k]);
  const r = await fetch(`${BASE}/api/memory/context?${params}`, { signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`context returned ${r.status}`);
  return await r.json() as any;
}
const hitsOf = (body: any): Hit[] => (body.candidates || []).map((c: any) => ({ ...c, text: c.memory, source: c.metadata.source, domain: c.metadata.domain, project: c.metadata.project, observedAt: c.metadata.observedAt }));

// MANA_READER_REPHRASE=0 reads only what the question itself finds.
const rephrase = process.env.MANA_READER_REPHRASE !== "0";
const rows: any[] = [];
let next = 0, failed = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (next < questions.length) {
    const q = questions[next++], base = { id: q.id, group: q.group, variant: q.variant || "original" };
    const ruled = (await context(q, q.query)).matches as Hit[], before = scorer.scoreQuestion(q, ruled);
    try {
      const t = Date.now();
      let input = "";
      const r = await readRecall<Hit>(q.query, 5, { search: async s => hitsOf(await context(q, s)), ask: async a => { if (a.name === "memory_pick") input = a.input; else if (!rephrase) return '{"queries":[]}'; return (await runResponses({ call: "memory", model, effort, instructions: a.instructions, input: a.input, schema: { name: a.name, schema: a.schema, strict: true }, timeoutMs: a.timeoutMs })).text; } }, tuning);
      rows.push({ ...base, before: { ...base, latencyMs: 0, score: before }, after: { ...base, latencyMs: Date.now() - t, score: scorer.scoreQuestion(q, withRules<{ id: string }>(r.hits, ruled, 5)) }, ms: r.ms, queries: r.queries.length, detail: { query: q.query, answer: q.answer, expected: q.expected, forbidden: q.forbidden, rephrased: r.queries, picked: r.hits.map(h => `${h.source}: ${h.text}`), input } });
    } catch (e) { failed++; console.error(q.id, e instanceof Error ? e.message : e); }
  }
}));
const mid = (v: number[], p = 0.5) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * p))];
console.log(`${model} effort ${effort}, reads ${tuning.read}, ${rows.length} questions, ${failed} failed, ${rows.filter(r => !r.queries).length} without rephrasings`);
console.log("rules ", JSON.stringify(scorer.aggregate(rows.map(r => r.before))));
console.log("reader", JSON.stringify(scorer.aggregate(rows.map(r => r.after))));
console.log("ms p50", JSON.stringify(Object.fromEntries(["rephrase", "search", "pick"].map(k => [k, mid(rows.map(r => r.ms[k]))]))), "total p90", mid(rows.map(r => r.after.latencyMs), 0.9));
for (const r of rows.sort((a, b) => a.id.localeCompare(b.id))) { const s = r.after.score; if ((s.recallAtK ?? 1) < 1 || s.wrong || s.correctAbstention === false) console.log(" ", r.id, r.variant, "recall", r.before.score.recallAtK, "->", s.recallAtK, s.wrong ? "WRONG" : "", s.correctAbstention === false ? "SHOULD ABSTAIN" : ""); }
// MANA_READER_DETAIL=1 prints each miss with what the model read. It quotes memories.
if (process.env.MANA_READER_DETAIL === "1") for (const r of rows) if ((r.after.score.recallAtK ?? 1) < 1 || r.after.score.wrong) console.log("DETAIL " + JSON.stringify({ id: r.id, ...r.detail }));
