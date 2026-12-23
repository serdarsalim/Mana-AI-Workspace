#!/usr/bin/env node
// Memory recall eval. Asks the live get_context endpoint every question in
// the owner's dataset (MANA_EVAL_DATASET, default <extensions>/memory-eval/questions.json), scores the ranked memories it returns (score.mjs) and saves
// a dated result under .memory/eval/ (private: results quote memories).
// Compared against the pinned baseline, a regression posts one Mana card, once.
//
// The baseline comparison scores recall by the ranking rules alone (reader=0):
// the same memories give the same score, so a drop means the store or the index
// got worse. The recall agents get goes through a model (memory-reader.ts) and
// moves by up to 10 points between runs, so it is scored in a second pass and
// only posts a card when the model isn't answering or does no better than the rules.
//
//   node tools/memory/eval/run.mjs              full run, save, compare, notify
//   node tools/memory/eval/run.mjs --pin        full run and pin it as the baseline
//   node tools/memory/eval/run.mjs --only ku-01,tmp-02 --verbose
//                                               probe a few, print what came back, save nothing
//   flags: --label "phase 2 candidate"  --no-notify  --no-reader  --dataset <file>
//   env:   MANA_COCKPIT_URL (default http://127.0.0.1:7317); MANA_EVAL_DATASET; the vault as mcp/src/paths.js finds it
//
// Exit 1 when the run itself fails (bad dataset, service down, degraded
// recall). A regression is not a failed run: it exits 0 and posts its own card.
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { aggregate, breakdown, compare, scoreQuestion, validateQuestions } from "./score.mjs";
import { manaPaths } from "../../../mcp/src/paths.js";
import { OWNER } from "../../../mcp/src/owner.js";

const VAULT = manaPaths().vault;
const BASE = (process.env.MANA_COCKPIT_URL || "http://127.0.0.1:7317").replace(/\/$/, "");
const OUT = path.join(VAULT, ".memory", "eval");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const only = option("--only")?.split(",").map((s) => s.trim()).filter(Boolean);
const probe = !!only; // a partial run is a probe: nothing saved, compared or posted
const verbose = flag("--verbose");

const fail = (message) => { console.error(`[memory-eval] FAILED: ${message}`); process.exit(1); };

async function api(method, pathname, body) {
  const response = await fetch(BASE + pathname, {
    method,
    headers: { "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`${method} ${pathname} returned ${response.status}`);
  return response.json();
}

// Editing a question's wording, refs or scope changes its hash; notes,
// answers and the confirmed flag do not. compare() skips changed questions.
const questionHash = (q) => createHash("sha256")
  .update(JSON.stringify([q.group, q.query, q.project ?? null, q.domain ?? null, q.expected ?? [], q.forbidden ?? []]))
  .digest("hex").slice(0, 12);

// The questions quote the owner's own memories, so they live with the owner's extensions.
const datasetFile = option("--dataset") || process.env.MANA_EVAL_DATASET || path.join(manaPaths().extensions, "memory-eval", "questions.json");
const dataset = JSON.parse(await fs.readFile(datasetFile, "utf8").catch(() => fail(`no dataset at ${datasetFile}: pass --dataset or set MANA_EVAL_DATASET`)));
const problems = validateQuestions(dataset.questions);
if (problems.length) fail(`invalid dataset:\n  ${problems.join("\n  ")}`);
const questions = only ? dataset.questions.filter((q) => only.includes(q.id)) : dataset.questions;
if (!questions.length) fail("no questions selected");

let system;
try {
  const s = await api("GET", "/api/memory/sentinel-status");
  system = { engine: s.engine, embeddings: s.embeddings, indexing: s.indexing, error: s.error, captures: s.captures };
} catch (error) {
  fail(`memory service unreachable at ${BASE}: ${error.message}`);
}

const contextUrl = (q, reader = false) => {
  const params = new URLSearchParams({ query: q.query });
  if (!reader) params.set("reader", "0");
  if (q.project) params.set("project", q.project);
  if (q.domain) params.set("domain", q.domain);
  return `/api/memory/context?${params}`;
};

// Warm up first: the embedding model loads lazily, and timing that load
// would make p95 measure cockpit restarts instead of recall.
await api("GET", contextUrl({ query: "warm up the memory index" })).catch(() => {});

async function ask(reader) {
  const rows = [];
  const broken = [];
  for (const q of questions) {
    const started = performance.now();
    let result;
    try {
      result = await api("GET", contextUrl(q, reader));
    } catch (error) {
      broken.push(`${q.id}: ${error.message}`);
      continue;
    }
    const latencyMs = Math.round(performance.now() - started);
    if (result.degraded) broken.push(`${q.id}: recall degraded`);
    const matches = result.matches || [];
    const score = scoreQuestion(q, matches);
    rows.push({
      id: q.id, hash: questionHash(q), group: q.group, variant: q.variant || "original", lang: q.lang || "en",
      latencyMs, score, ...(reader ? { read: result.reader === true } : {}),
      returned: matches.map((m, i) => ({ rank: i + 1, id: m.id, source: m.metadata?.source, score: m.score, text: String(m.memory).slice(0, 400) })),
    });
  }
  if (broken.length) fail(`${broken.length} of ${questions.length} queries failed, results not saved:\n  ${broken.join("\n  ")}`);
  return rows;
}
const rows = await ask(false);
const readerRows = flag("--no-reader") ? [] : await ask(true);

const metrics = { overall: aggregate(rows), byGroup: breakdown(rows, "group"), byVariant: breakdown(rows, "variant") };

// ── report ──────────────────────────────────────────────────────────────────
const pct = (x) => (x == null ? "  n/a" : `${(x * 100).toFixed(0).padStart(4)}%`);
const line = (name, m) => `${name.padEnd(18)} n=${String(m.questions).padStart(2)}  recall@5${pct(m.recallAt5)}  recall@all${pct(m.recallAll)}  wrong${pct(m.wrongMemoryRate)}  abstain${pct(m.abstentionAccuracy)}  p50 ${m.latencyP50Ms}ms  p95 ${m.latencyP95Ms}ms`;
console.log(`[memory-eval] ${new Date().toISOString()} engine=${system.engine} embeddings=${system.embeddings} dataset=${path.basename(datasetFile)} (${dataset.questions.filter((q) => q.confirmed).length}/${dataset.questions.length} confirmed)`);
console.log(line("overall", metrics.overall));
for (const [name, m] of Object.entries(metrics.byGroup)) console.log(line(`  ${name}`, m));
for (const [name, m] of Object.entries(metrics.byVariant)) console.log(line(`  [${name}]`, m));
// The recall agents get: its score, and how many questions the model answered.
const reader = readerRows.length ? { ...aggregate(readerRows), answeredByModel: readerRows.filter((r) => r.read).length } : null;
if (reader) console.log(line("with the reader", reader), ` read ${reader.answeredByModel}/${reader.questions}`);
for (const r of probe && readerRows.length ? readerRows : rows) {
  const s = r.score;
  const missed = s.recallAtK !== null && s.recallAtK < 1;
  if (!verbose && !missed && !s.wrong && s.correctAbstention !== false) continue;
  const why = [missed ? `recall@5 ${s.recallAtK.toFixed(2)}` : "", s.wrong ? "superseded memory returned" : "", s.correctAbstention === false ? `answered ${s.returned} memories` : ""].filter(Boolean).join(", ");
  console.log(`  - ${r.id}: ${why || "ok"} (${r.latencyMs}ms)`);
  if (verbose) for (const m of r.returned.slice(0, 8)) console.log(`      ${m.rank}. [${(m.score ?? 0).toFixed(2)}] ${m.source} :: ${m.text.replace(/\s+/g, " ").slice(0, 150)}`);
}

const o = metrics.overall;
const summary = `recall@5 ${pct(o.recallAt5).trim()}, wrong ${pct(o.wrongMemoryRate).trim()}, abstain ${pct(o.abstentionAccuracy).trim()}, p95 ${o.latencyP95Ms}ms`;
if (probe) { console.log(`[memory-eval] probe of ${rows.length} questions, nothing saved: ${summary}`); process.exit(0); }

// ── save, compare, notify ───────────────────────────────────────────────────
const stamp = new Date().toISOString().replace(/:/g, "").slice(0, 15) + "Z";
const result = {
  runAt: new Date().toISOString(),
  label: option("--label") || null,
  endpoint: BASE,
  system,
  dataset: { file: path.relative(VAULT, datasetFile), questions: rows.length, confirmed: dataset.questions.filter((q) => q.confirmed).length },
  metrics,
  questions: rows,
  ...(reader ? { reader: { metrics: reader, questions: readerRows } } : {}),
};
await fs.mkdir(path.join(OUT, "results"), { recursive: true, mode: 0o700 });
const file = path.join(OUT, "results", `${stamp}.json`);
await fs.writeFile(file, JSON.stringify(result, null, 1) + "\n", { mode: 0o600 });
await fs.writeFile(path.join(OUT, "latest.json"), JSON.stringify(result, null, 1) + "\n", { mode: 0o600 });

if (reader && !flag("--no-notify")) {
  const silent = reader.answeredByModel < reader.questions / 2;
  const noBetter = !silent && reader.recallAt5 <= o.recallAt5;
  if (silent || noBetter) await api("POST", "/api/notifications", {
    title: silent ? "Memory recall is running without its AI reader, so agents find fewer of the right memories." : "Memory recall's AI reader finds no more than plain search, so it only adds waiting time.",
    body: `The model answered ${reader.answeredByModel} of ${reader.questions} test questions. recall@5 with it ${pct(reader.recallAt5).trim()}, without ${pct(o.recallAt5).trim()}. ${silent ? 'Usually the OpenAI connection: look for "recall reader failed" in the cockpit log.' : `Details: .memory/eval/results/${path.basename(file)}.`}`,
    kind: "memory-eval-reader", source: "memory-eval", dedupKey: `memory-eval-reader:${silent ? "silent" : "no-better"}:${result.runAt.slice(0, 7)}`,
  }).catch((error) => console.error(`[memory-eval] could not post the reader card: ${error.message}`));
}

const baselineFile = path.join(OUT, "baseline.json");
if (flag("--pin")) {
  await fs.writeFile(baselineFile, JSON.stringify(result, null, 1) + "\n", { mode: 0o600 });
  console.log(`[memory-eval] pinned as baseline. ${summary}`);
  process.exit(0);
}
const baseline = await fs.readFile(baselineFile, "utf8").then(JSON.parse).catch(() => null);
if (!baseline) { console.log(`[memory-eval] saved ${path.basename(file)}, no baseline pinned yet (run with --pin). ${summary}`); process.exit(0); }

const diff = compare(baseline.questions, rows);
result.comparison = { baseline: baseline.runAt, ...diff };
await fs.writeFile(file, JSON.stringify(result, null, 1) + "\n", { mode: 0o600 });
await fs.writeFile(path.join(OUT, "latest.json"), JSON.stringify(result, null, 1) + "\n", { mode: 0o600 });
if (!diff.regressions.length) { console.log(`[memory-eval] no regression vs baseline ${baseline.runAt.slice(0, 10)} (${diff.compared} questions compared). ${summary}`); process.exit(0); }

const fmt = (r) => r.metric === "latencyP95Ms" ? `p95 latency ${r.before}ms to ${r.after}ms` : `${r.metric} ${pct(r.before).trim()} to ${pct(r.after).trim()}`;
const body = `Compared with the baseline from ${baseline.runAt.slice(0, 10)} on ${diff.compared} unchanged questions: ${diff.regressions.map(fmt).join("; ")}.\nDetails: .memory/eval/results/${path.basename(file)}. If the change is intended, pin a new baseline with tools/memory/eval/run.mjs --pin.`;
if (!flag("--no-notify")) {
  // One plain sentence with the why; the numbers go to the agent it's handed
  // to. One card per regression against a baseline, not one a day.
  const since = new Date(baseline.runAt).toLocaleDateString("en-GB", { timeZone: OWNER.timeZone, day: "numeric", month: "short" });
  const slower = diff.regressions.every((r) => r.metric === "latencyP95Ms");
  const title = slower
    ? `Memory recall got slower than on ${since}, so answers that lean on memory take longer.`
    : `Memory recall got worse than on ${since}, so agents may miss memories they used to find.`;
  const signature = diff.regressions.map((r) => r.metric).sort().join(",");
  await api("POST", "/api/notifications", { title, body, kind: "memory-eval-regression", source: "memory-eval", dedupKey: `memory-eval-regression:${baseline.runAt}:${signature}` })
    .catch((error) => console.error(`[memory-eval] could not post the regression card: ${error.message}`));
}
console.log(`[memory-eval] REGRESSION: ${diff.regressions.map(fmt).join("; ")}. ${summary}`);
