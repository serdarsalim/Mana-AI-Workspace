// The Sunday memory consolidation (the gardener job, owner vault). It takes
// over the gardener's owner path, which rewrote profile.md wholesale and was
// switched off when memory moved to sourced facts.
//
//   1. classify  kind and junk for facts not yet classified. Kind decides
//                staleness; junk is flagged, never deleted.
//   2. review    each fact recorded or confirmed since the last run, with its
//                nearest older facts: duplicates merge into one, a fact a
//                newer one replaced is superseded, unclear conflicts wait
//                for a check (needs_check).
//   3. stale     states not confirmed in 90 days wait for a check.
//   4. passages  hand-written vault passages that newer evidence shows are
//                out of date. Only suggested diffs: authored files change
//                through the owner.
//
// The judgements and their safety rules live in memory-judge.ts. Every
// change is a log entry with this run's id and the fields it overwrote, so
// revertConsolidation(run) undoes a whole run. A dry run plans everything,
// writes only its report, and changes nothing.
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { generateMemoryResponse, type ResponseContract } from "./memory-provider";
import { appendLog, factFile, readAllFacts, readFact, readRunLog, saveFact, type Fact, type FactKind } from "./memory-facts";
import { indexedPoints, isIndexReady, neighbours, reconcileIndex, reindexFiles } from "./memory-index";
import { anchorGroups, CLASSIFY_CONTRACT, classifyPrompt, GROUP_CONTRACT, groupPrompt, PASSAGE_CONTRACT, passagePrompt, pickPassagePairs, planClassify, planGroups, planPassages, staleStates, when, type Known, type PassagePair, type PassageSuggestion, type ReviewOp } from "./memory-judge";
import { CANDIDATE_FLOOR, CANDIDATES, serial, toKnown } from "./memory-service";

const BY = "consolidation";
const CLASSIFY_BATCH = 40;
const GROUP_BATCH = 6;
const GROUP_SIZE = 6;
const PASSAGE_BATCH = 10;
// Pairs a run sends to the model. The first run looks back further, so it gets more.
const PASSAGE_MAX = 40;
const FIRST_PASSAGE_MAX = 120;
// A fact and a hand-written section score lower than two facts: sections are
// longer and carry their heading path. Calibrated on the first dry run.
const PASSAGE_FLOOR = 0.85;
// The first run has no "since last run" and looks back this far for evidence.
// The stale Mahlas passages were replaced by a note from 2026-08-11.
const FIRST_LOOKBACK_DAYS = 180;

const dir = (vault: string) => path.join(vault, ".memory", "consolidation");
interface State { lastRun: string | null; lastReport: string | null; reviewedThrough?: string | null; classified: string[]; suggested: string[] }

// Older state advanced lastRun even on partial failures. Recover the last
// completed review from its reports before using that date as a cursor.
async function legacyReviewedThrough(vault: string, lastRun: string): Promise<string | null> {
  let latest: string | null = null;
  for (const file of await fs.readdir(dir(vault))) {
    if (!/^\d{4}-\d{2}-\d{2}-[a-f0-9]{8}\.json$/.test(file)) continue;
    const report = await fs.readFile(path.join(dir(vault), file), "utf8").then(JSON.parse).catch(() => null);
    if (report?.dryRun === false && Array.isArray(report.errors) && report.errors.length === 0
      && typeof report.at === "string" && report.at <= lastRun && (!latest || report.at > latest)) latest = report.at;
  }
  return latest;
}

async function readState(vault: string): Promise<State> {
  const s = await fs.readFile(path.join(dir(vault), "state.json"), "utf8").then(JSON.parse).catch(() => ({}));
  return { lastRun: s.lastRun ?? null, lastReport: s.lastReport ?? null, reviewedThrough: s.reviewedThrough, classified: s.classified ?? [], suggested: s.suggested ?? [] };
}
async function writeFile(file: string, data: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, data, { mode: 0o600 });
  await fs.rename(tmp, file);
}

export interface ConsolidationReport {
  run: string;
  at: string;
  dryRun: boolean;
  durationMs: number;
  counts: { active: number; classified: number; reviewed: number; groups: number; passagePairs: number };
  merged: Array<{ kept: string; dropped: string; text: string; reason: string }>;
  superseded: Array<{ old: string; by: string; text: string; now: string; reason: string }>;
  checks: Array<{ id: string; text: string; reason: string }>;
  reclassified: Array<{ id: string; from: FactKind; to: FactKind }>;
  /** replacement "" with dated: true means "take it out of recall, the file keeps it as history". */
  suggestions: Array<{ chunk: string; source: string; dated: boolean; current: string; replacement: string; reason: string; evidence: string }>;
  errors: string[];
  report: string;
}

const running = new Set<string>();

export async function consolidateMemory(vault: string, { dryRun = false, now = Date.now() } = {}): Promise<ConsolidationReport> {
  const key = path.resolve(vault);
  if (running.has(key)) throw new Error("A consolidation is already running.");
  running.add(key);
  try { return await consolidate(vault, dryRun, now); }
  finally { running.delete(key); }
}

async function ask<T>(errors: string[], what: string, messages: Array<{ role: string; content: string }>, contract: ResponseContract, read: (json: string) => T): Promise<T | null> {
  try { return read(await generateMemoryResponse(messages, contract)); }
  catch (error) { errors.push(`${what}: ${error instanceof Error ? error.message : String(error)}`); return null; }
}
const batches = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function consolidate(vault: string, dryRun: boolean, now: number): Promise<ConsolidationReport> {
  const started = Date.now();
  const run = `${new Date(now).toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
  const errors: string[] = [];
  if (!isIndexReady(vault)) await reconcileIndex(vault);
  const state = await readState(vault);
  let reviewedThrough = state.reviewedThrough;
  if (reviewedThrough === undefined) reviewedThrough = state.lastRun ? await legacyReviewedThrough(vault, state.lastRun) : null;
  const since = reviewedThrough ? Date.parse(reviewedThrough) : now - FIRST_LOOKBACK_DAYS * 86_400_000;
  // Working copies: later steps see the kinds and flags earlier steps chose,
  // even in a dry run where nothing is written.
  const active = new Map((await readAllFacts(vault)).filter(f => f.status === "active").map(f => [f.id, toKnown(f)]));
  const counts = { active: active.size, classified: 0, reviewed: 0, groups: 0, passagePairs: 0 };
  const kinds: Array<{ fact: Known; from: FactKind; kind: FactKind }> = [];
  const ops: ReviewOp[] = [];
  const retired = new Set<string>();
  const retire = (op: ReviewOp) => {
    const out = op.op === "merge" ? op.drop : op.op === "supersede" ? op.old : op.fact;
    const anchor = op.op === "merge" ? op.keep : op.op === "supersede" ? op.by : null;
    if (retired.has(out.id) || (anchor && retired.has(anchor.id))) return;
    retired.add(out.id);
    ops.push(op);
  };

  // 1. classify
  const classified = new Set(state.classified);
  for (const batch of batches([...active.values()].filter(f => !classified.has(f.id)), CLASSIFY_BATCH)) {
    const { messages, labels } = classifyPrompt(batch);
    const r = await ask(errors, "classify", messages, CLASSIFY_CONTRACT, json => planClassify(json, batch, labels));
    if (!r) continue;
    for (const k of r.kinds) { kinds.push({ ...k, from: k.fact.kind }); k.fact.kind = k.kind; }
    for (const j of r.junk) retire({ op: "check", fact: j.fact, reason: `junk: ${j.reason}` });
    for (const f of r.seen) classified.add(f.id);
    counts.classified += r.seen.length;
  }

  // 2. review what changed since the last complete run against its nearest older facts
  // The first run reviews everything; later runs only what was recorded or
  // confirmed since, because older pairs were already reviewed.
  const fresh = (f: Known) => !reviewedThrough || Math.max(Date.parse(f.recorded_at || "") || 0, Date.parse(f.last_confirmed_at || "") || 0) > since;
  const anchors = [...active.values()].filter(f => !retired.has(f.id) && fresh(f)).sort((a, b) => when(b) - when(a));
  counts.reviewed = anchors.length;
  const near = new Map<string, Array<{ id: string; score: number }>>();
  const filter = { must: [{ key: "ref", match: { value: "fact" } }, { key: "status", match: { value: "active" } }] };
  for (const f of anchors) {
    try {
      near.set(f.id, (await neighbours(vault, f.id, filter, CANDIDATES))
        .filter(n => active.has(n.id) && !retired.has(n.id) && when(active.get(n.id)!) <= when(f))
        .map(n => ({ id: n.id, score: n.score })));
    } catch (error) { errors.push(`neighbours of ${f.id}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const groups = anchorGroups(anchors.map(f => f.id), near, CANDIDATE_FLOOR, GROUP_SIZE).map(g => g.map(id => active.get(id)!));
  counts.groups = groups.length;
  for (const batch of batches(groups, GROUP_BATCH)) {
    const { messages, labels } = groupPrompt(batch);
    const planned = await ask(errors, "review", messages, GROUP_CONTRACT, json => planGroups(json, batch, labels));
    for (const op of planned || []) retire(op);
  }

  // 3. stale states
  for (const f of staleStates([...active.values()].filter(f => !retired.has(f.id)), now)) retire({ op: "check", fact: f, reason: "state not confirmed in 90 days" });

  // 4. hand-written passages vs newer evidence
  const points = indexedPoints(vault);
  const evidence = [
    ...[...active.values()].filter(f => !retired.has(f.id) && when(f) >= since).map(f => ({ id: f.id, text: f.text, source: "captured fact", observed_at: f.observed_at || f.recorded_at })),
    ...points.filter(p => p.payload.ref === "chunk" && p.payload.status === "active" && p.payload.observed_at && Date.parse(p.payload.observed_at) >= since)
      .map(p => ({ id: p.id, text: p.payload.text, source: p.payload.source, observed_at: p.payload.observed_at })),
  ];
  const pairs: PassagePair[] = [];
  const chunkFilter = { must: [{ key: "ref", match: { value: "chunk" } }, { key: "status", match: { value: "active" } }] };
  for (const e of evidence) {
    try {
      for (const n of await neighbours(vault, e.id, chunkFilter, 5)) pairs.push({ evidence: e, passage: { id: n.id, text: n.payload.text, source: n.payload.source, observed_at: n.payload.observed_at }, score: n.score });
    } catch (error) { errors.push(`passages near ${e.id}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const picked = pickPassagePairs(pairs, { minScore: PASSAGE_FLOOR, max: reviewedThrough ? PASSAGE_MAX : FIRST_PASSAGE_MAX, skip: new Set(state.suggested) });
  counts.passagePairs = picked.length;
  const suggestions: PassageSuggestion[] = [];
  for (const batch of batches(picked, PASSAGE_BATCH)) {
    suggestions.push(...(await ask(errors, "passages", passagePrompt(batch), PASSAGE_CONTRACT, json => planPassages(json, batch)) || []));
  }

  if (!dryRun) await apply(vault, run, kinds, ops);

  const at = new Date(now).toISOString();
  const report: ConsolidationReport = {
    run, at, dryRun, durationMs: Date.now() - started, counts,
    merged: ops.flatMap(o => o.op === "merge" ? [{ kept: o.keep.id, dropped: o.drop.id, text: o.drop.text, reason: o.reason }] : []),
    superseded: ops.flatMap(o => o.op === "supersede" ? [{ old: o.old.id, by: o.by.id, text: o.old.text, now: o.by.text, reason: o.reason }] : []),
    checks: ops.flatMap(o => o.op === "check" ? [{ id: o.fact.id, text: o.fact.text, reason: o.reason }] : []),
    reclassified: kinds.map(k => ({ id: k.fact.id, from: k.from, to: k.kind })),
    suggestions: suggestions.map(s => ({ chunk: s.pair.passage.id, source: s.pair.passage.source, dated: !!s.pair.passage.observed_at, current: s.pair.passage.text, replacement: s.replacement, reason: s.reason, evidence: `${s.pair.evidence.source}, ${String(s.pair.evidence.observed_at || "").slice(0, 10)}: ${s.pair.evidence.text}` })),
    errors,
    report: `.memory/consolidation/${run}${dryRun ? "-dry" : ""}.md`,
  };
  await writeFile(path.join(vault, report.report), renderReport(report));
  await writeFile(path.join(vault, report.report.replace(/\.md$/, ".json")), JSON.stringify(report, null, 1) + "\n");
  if (!dryRun) {
    await writeFile(path.join(dir(vault), "state.json"), JSON.stringify({
      lastRun: at, lastReport: report.report, classified: [...classified],
      reviewedThrough: errors.length ? reviewedThrough : at,
      suggested: [...new Set([...state.suggested, ...report.suggestions.map(s => s.chunk)])],
    } satisfies State, null, 1) + "\n");
  }
  return report;
}

// Apply under the capture queue, re-reading each fact: a capture may have
// changed it while the model was thinking, and then it's left alone.
async function apply(vault: string, run: string, kinds: Array<{ fact: Known; kind: FactKind }>, ops: ReviewOp[]): Promise<void> {
  await serial(vault, async () => {
    const changed = new Set<string>();
    const update = async (id: string, change: Partial<Fact>, entry: Record<string, unknown> & { op: Parameters<typeof appendLog>[1]["op"] }, accept: (f: Fact) => boolean = f => f.status === "active") => {
      const fact = await readFact(vault, id);
      if (!fact || !accept(fact)) return false;
      const prev = Object.fromEntries(Object.keys(change).map(k => [k, fact[k as keyof Fact]]));
      await saveFact(vault, { ...fact, ...change });
      await appendLog(vault, { ...entry, id, by: BY, run, prev });
      changed.add(factFile(id));
      return true;
    };
    for (const k of kinds) await update(k.fact.id, { kind: k.kind }, { op: "classify", kind: k.kind }, f => f.status === "active" || f.status === "needs_check");
    for (const op of ops) {
      if (op.op === "check") await update(op.fact.id, { status: "needs_check" }, { op: "check", reason: op.reason });
      if (op.op === "merge") {
        const keep = await readFact(vault, op.keep.id);
        if (keep?.status !== "active") continue;
        if (await update(op.drop.id, { status: "superseded", superseded_by: keep.id }, { op: "merge", superseded_by: keep.id, reason: op.reason })) {
          const seen = new Date(Math.max(when(op.drop), Date.parse(keep.last_confirmed_at || "") || 0)).toISOString();
          await update(keep.id, { last_confirmed_at: seen }, { op: "confirm", merged: op.drop.id });
        }
      }
      if (op.op === "supersede") {
        const by = await readFact(vault, op.by.id);
        if (by?.status !== "active") continue;
        if (await update(op.old.id, { status: "superseded", valid_to: by.valid_from || by.observed_at || new Date().toISOString(), superseded_by: by.id }, { op: "supersede", superseded_by: by.id, reason: op.reason }) && !by.supersedes) {
          await update(by.id, { supersedes: op.old.id }, { op: "supersede", supersedes: op.old.id });
        }
      }
    }
    if (changed.size) await reindexFiles(vault, [...changed]);
  });
}

/**
 * Undo a whole run: restore every field it overwrote, newest change first.
 * Facts whose kind it set get classified again next run. The run's review
 * isn't repeated (the next run only looks at what changed since), so a
 * reverted judgement doesn't come straight back.
 */
export async function revertConsolidation(vault: string, run: string, by = "unknown"): Promise<{ reverted: number }> {
  if (!/^[\w-]{1,64}$/.test(run)) throw new Error("Unknown consolidation run.");
  return serial(vault, async () => {
    const entries = (await readRunLog(vault, run)).filter(e => e.prev).reverse();
    const changed = new Set<string>();
    for (const e of entries) {
      const fact = await readFact(vault, e.id);
      if (!fact) continue;
      await saveFact(vault, { ...fact, ...e.prev });
      await appendLog(vault, { op: "revert", id: e.id, by, reverted_run: run, reverted_op: e.op });
      changed.add(factFile(e.id));
    }
    if (changed.size) await reindexFiles(vault, [...changed]);
    const reclassify = new Set(entries.filter(e => e.op === "classify").map(e => e.id));
    if (reclassify.size) {
      const state = await readState(vault);
      await writeFile(path.join(dir(vault), "state.json"), JSON.stringify({ ...state, classified: state.classified.filter(id => !reclassify.has(id)) } satisfies State, null, 1) + "\n");
    }
    return { reverted: entries.length };
  });
}

export async function consolidationStatus(vault: string): Promise<{ lastRun: string | null; report: string | null }> {
  const s = await readState(vault);
  return { lastRun: s.lastRun, report: s.lastReport };
}

function renderReport(r: ConsolidationReport): string {
  const q = (t: string) => t.replace(/\s+/g, " ").trim();
  const lines = [
    `# Memory consolidation ${r.at.slice(0, 10)}${r.dryRun ? " (dry run, nothing changed)" : ""}`,
    "",
    `Run \`${r.run}\`, ${Math.round(r.durationMs / 1000)} s. ${r.counts.active} active facts, ${r.counts.classified} classified, ${r.counts.reviewed} reviewed in ${r.counts.groups} groups, ${r.counts.passagePairs} note passages checked.`,
    r.dryRun ? "" : `Undo the whole run: \`POST /api/memory/consolidate/revert {"run": "${r.run}"}\`.`,
    "",
  ];
  const section = (title: string, items: string[]) => { if (items.length) lines.push(`## ${title}`, "", ...items, ""); };
  section("Merged duplicates", r.merged.map(m => `- ${q(m.text)}\n  Kept ${m.kept}. ${m.reason}`));
  section("Replaced by newer facts", r.superseded.map(s => `- ${q(s.text)}\n  Now: ${q(s.now)}\n  ${s.reason}`));
  section("Waiting for a check (hidden from recall until confirmed)", r.checks.length ? [
    "Confirm one by revising it with its own text (revise_memory); drop it with forget_memory.",
    "",
    ...r.checks.map(c => `- ${q(c.text)}\n  ${c.id}: ${c.reason}`),
  ] : []);
  section("Suggested edits to your notes", r.suggestions.map(s => [
    `### ${s.source}`,
    "",
    `Now: ${q(s.current)}`,
    "",
    s.replacement ? `Suggested: ${q(s.replacement)}` : s.dated ? "Suggested: take it out of recall. It's a dated entry, so the file keeps it as history." : "Suggested: remove this passage.",
    "",
    `Why: ${s.reason}. Newer: ${q(s.evidence)}`,
    "",
    s.replacement ? `Apply by editing the file, or revise_memory ${s.chunk} with the suggested text.` : s.dated ? `Apply with forget_memory ${s.chunk}.` : `Apply by deleting it from the file, or forget_memory ${s.chunk}.`,
  ].join("\n")));
  if (r.reclassified.length) lines.push(`## Kinds`, "", ...Object.entries(r.reclassified.reduce<Record<string, number>>((n, k) => { n[k.to] = (n[k.to] || 0) + 1; return n; }, {})).map(([k, n]) => `- ${n} classified as ${k}`), "");
  section("Errors", r.errors.map(e => `- ${e}`));
  if (!r.merged.length && !r.superseded.length && !r.checks.length && !r.suggestions.length) lines.push("Nothing to change.");
  return lines.join("\n") + "\n";
}
