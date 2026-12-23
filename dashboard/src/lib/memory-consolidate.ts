// The Sunday memory consolidation (the gardener job, owner vault). It takes
// over the gardener's owner path, which rewrote profile.md wholesale and was
// switched off when memory moved to sourced facts.
//
//   1. classify  kind and junk for facts not yet classified. Kind decides
//                what can replace what; junk is flagged, never deleted.
//   2. review    each fact recorded or confirmed since the last run, with its
//                nearest older facts. A quick pass suspects duplicates,
//                replaced facts and conflicts; a second look by a stronger
//                model reads each suspicion with the memories and notes
//                closest to it. Only a fact the evidence replaces as a whole
//                leaves recall (merge, supersede). A partly wrong or disputed
//                one is put in doubt (needs_check): it stays in recall with
//                a note saying what is in doubt.
//   3. passages  hand-written vault passages that newer evidence shows are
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
import { generateCarefully, generateMemoryResponse, type ResponseContract } from "./memory-provider";
import { appendLog, factFile, readAllFacts, readFact, readRunLog, saveFact, type Fact, type FactKind } from "./memory-facts";
import { indexedPoints, isIndexReady, neighbours, reconcileIndex, reindexFiles, type Neighbour } from "./memory-index";
import { anchorGroups, CLASSIFY_CONTRACT, classifyPrompt, GROUP_CONTRACT, groupPrompt, PASSAGE_CONTRACT, passagePrompt, pickPassagePairs, planChanges, planClassify, planGroups, planPassages, planSecondLook, SECOND_LOOK_CONTRACT, secondLookPrompt, suspicionOf, when, type Change, type Evidence, type Known, type PassagePair, type PassageSuggestion, type Suspect, type Verdict } from "./memory-judge";
import { OWNER } from "./owner";
import { CANDIDATE_FLOOR, CANDIDATES, serial, toKnown } from "./memory-service";

const BY = "consolidation";
const CLASSIFY_BATCH = 40;
const GROUP_BATCH = 6;
const GROUP_SIZE = 6;
const PASSAGE_BATCH = 10;
const SECOND_LOOK_BATCH = 5;
const SECOND_LOOK_AT_ONCE = 5;
const EVIDENCE = { newer: 6, notes: 4, older: 2 };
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
  /** Still in recall, marked with what is in doubt. */
  doubts: Array<{ id: string; text: string; note: string }>;
  /** Suspected by the quick pass and cleared by the second look. */
  cleared: number;
  reclassified: Array<{ id: string; from: FactKind; to: FactKind }>;
  /** An empty replacement takes the passage out of recall. A dated passage's file keeps it as history either way. */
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

export type Generate = (messages: Array<{ role: string; content: string }>, contract: ResponseContract) => Promise<string>;
async function ask<T>(errors: string[], what: string, messages: Array<{ role: string; content: string }>, contract: ResponseContract, read: (json: string) => T, generate: Generate = generateMemoryResponse): Promise<T | null> {
  try { return read(await generate(messages, contract)); }
  catch (error) { errors.push(`${what}: ${error instanceof Error ? error.message : String(error)}`); return null; }
}
const asEvidence = (f: Known): Evidence => ({ id: f.id, ref: "fact", text: f.text, source: "memory", observed_at: f.observed_at || f.recorded_at });
const batches = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** What a suspected memory is judged against: the one it was suspected over, then the memories and
 * notes nearest in meaning. Newer ones first, since only those can replace it; a few older ones show
 * what it was part of. */
export function evidenceFrom(fact: Known, near: Neighbour[], partner?: Known): Evidence[] {
  const all = near.filter(n => n.id !== fact.id && n.id !== partner?.id).map(n => ({ id: n.id, ref: n.payload.ref, text: n.payload.text, source: n.payload.source, observed_at: n.payload.observed_at || n.payload.recorded_at }));
  const newer = (e: Evidence) => !e.observed_at || e.observed_at.slice(0, 10) >= (fact.observed_at || fact.recorded_at || "").slice(0, 10);
  const facts = all.filter(e => e.ref === "fact"), notes = all.filter(e => e.ref === "chunk");
  return [...(partner ? [asEvidence(partner)] : []), ...facts.filter(newer).slice(0, EVIDENCE.newer), ...notes.filter(newer).slice(0, EVIDENCE.notes), ...facts.filter(e => !newer(e)).slice(0, EVIDENCE.older)];
}

/** Judge every suspect, a few at a time. A failed call leaves its suspects without a verdict. */
export async function secondLook(suspects: Suspect[], errors: string[], generate: Generate = generateCarefully): Promise<Array<Verdict | undefined>> {
  const out: Array<Verdict | undefined> = Array(suspects.length).fill(undefined);
  const work = batches(suspects.map((s, i) => ({ s, i })), SECOND_LOOK_BATCH);
  await Promise.all(Array.from({ length: SECOND_LOOK_AT_ONCE }, async () => {
    for (let batch = work.shift(); batch; batch = work.shift()) {
      const list = batch.map(b => b.s), { messages, labels } = secondLookPrompt(list, OWNER.firstName);
      const verdicts = await ask(errors, "second look", messages, SECOND_LOOK_CONTRACT, json => planSecondLook(json, list, labels), generate);
      batch.forEach((b, k) => { out[b.i] = verdicts?.[k]; });
    }
  }));
  return out;
}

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
  // A fact in doubt is still recalled, so newer facts are compared with it too.
  const active = new Map((await readAllFacts(vault)).filter(f => f.status === "active" || f.status === "needs_check").map(f => [f.id, toKnown(f)]));
  const counts = { active: active.size, classified: 0, reviewed: 0, groups: 0, passagePairs: 0 };
  const kinds: Array<{ fact: Known; from: FactKind; kind: FactKind }> = [];
  const changes: Change[] = [];
  const retired = new Set<string>();

  // 1. classify
  const classified = new Set(state.classified);
  for (const batch of batches([...active.values()].filter(f => !classified.has(f.id)), CLASSIFY_BATCH)) {
    const { messages, labels } = classifyPrompt(batch);
    const r = await ask(errors, "classify", messages, CLASSIFY_CONTRACT, json => planClassify(json, batch, labels));
    if (!r) continue;
    for (const k of r.kinds) { kinds.push({ ...k, from: k.fact.kind }); k.fact.kind = k.kind; }
    for (const j of r.junk) { retired.add(j.fact.id); changes.push({ op: "doubt", fact: j.fact, note: `Looks like a fragment, not a memory: ${j.reason}` }); }
    for (const f of r.seen) classified.add(f.id);
    counts.classified += r.seen.length;
  }

  // 2. review what changed since the last complete run against its nearest older facts
  // The first run reviews everything; later runs only what was recorded or
  // confirmed since, because older pairs were already reviewed.
  const fresh = (f: Known) => !reviewedThrough || Math.max(Date.parse(f.recorded_at || "") || 0, Date.parse(f.last_confirmed_at || "") || 0) > since;
  const anchors = [...active.values()].filter(f => f.status === "active" && !retired.has(f.id) && fresh(f)).sort((a, b) => when(b) - when(a));
  counts.reviewed = anchors.length;
  const near = new Map<string, Array<{ id: string; score: number }>>();
  const filter = { must: [{ key: "ref", match: { value: "fact" } }, { key: "status", match: { any: RECALLED } }] };
  for (const f of anchors) {
    try {
      near.set(f.id, (await neighbours(vault, f.id, filter, CANDIDATES))
        .filter(n => active.has(n.id) && !retired.has(n.id) && when(active.get(n.id)!) <= when(f))
        .map(n => ({ id: n.id, score: n.score })));
    } catch (error) { errors.push(`neighbours of ${f.id}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const groups = anchorGroups(anchors.map(f => f.id), near, CANDIDATE_FLOOR, GROUP_SIZE).map(g => g.map(id => active.get(id)!));
  counts.groups = groups.length;
  const suspected = new Map<string, ReturnType<typeof suspicionOf>>();
  for (const batch of batches(groups, GROUP_BATCH)) {
    const { messages, labels } = groupPrompt(batch, OWNER.firstName);
    const planned = await ask(errors, "review", messages, GROUP_CONTRACT, json => planGroups(json, batch, labels));
    for (const op of planned || []) { const s = suspicionOf(op); if (!suspected.has(s.fact.id)) suspected.set(s.fact.id, s); }
  }
  const suspects: Suspect[] = [];
  for (const { partner, ...s } of suspected.values()) {
    try { suspects.push({ ...s, evidence: evidenceFrom(s.fact, (await neighbours(vault, s.fact.id, { must: [{ key: "status", match: { any: RECALLED } }] }, 40)).filter(n => !retired.has(n.id)), partner) }); }
    catch (error) { errors.push(`evidence for ${s.fact.id}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const verdicts = await secondLook(suspects, errors);
  for (const c of planChanges(suspects, verdicts, id => active.get(id))) {
    changes.push(c);
    retired.add(c.op === "merge" ? c.drop.id : c.op === "supersede" ? c.old.id : c.fact.id);
  }

  // 3. hand-written passages vs newer evidence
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
    suggestions.push(...(await ask(errors, "passages", passagePrompt(batch), PASSAGE_CONTRACT, json => planPassages(json, batch), generateCarefully) || []));
  }

  if (!dryRun) await apply(vault, run, kinds, changes);

  const at = new Date(now).toISOString();
  const report: ConsolidationReport = {
    run, at, dryRun, durationMs: Date.now() - started, counts,
    merged: changes.flatMap(o => o.op === "merge" ? [{ kept: o.keep.id, dropped: o.drop.id, text: o.drop.text, reason: o.reason }] : []),
    superseded: changes.flatMap(o => o.op === "supersede" ? [{ old: o.old.id, by: o.by.id, text: o.old.text, now: o.by.text, reason: o.reason }] : []),
    doubts: changes.flatMap(o => o.op === "doubt" ? [{ id: o.fact.id, text: o.fact.text, note: o.note }] : []),
    cleared: verdicts.filter(v => v?.verdict === "keep").length,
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

const RECALLED = ["active", "needs_check"];
const recalled = (f: Fact) => RECALLED.includes(f.status);

// Apply under the capture queue, re-reading each fact: a capture may have
// changed it while the model was thinking, and then it's left alone.
async function apply(vault: string, run: string, kinds: Array<{ fact: Known; kind: FactKind }>, changes: Change[]): Promise<void> {
  await serial(vault, async () => {
    const changed = new Set<string>();
    const update = async (id: string, change: Partial<Fact>, entry: Record<string, unknown> & { op: Parameters<typeof appendLog>[1]["op"] }, accept: (f: Fact) => boolean = recalled) => {
      const fact = await readFact(vault, id);
      if (!fact || !accept(fact)) return false;
      const prev = Object.fromEntries(Object.keys(change).map(k => [k, fact[k as keyof Fact]]));
      await saveFact(vault, { ...fact, ...change });
      await appendLog(vault, { ...entry, id, by: BY, run, prev });
      changed.add(factFile(id));
      return true;
    };
    for (const k of kinds) await update(k.fact.id, { kind: k.kind }, { op: "classify", kind: k.kind });
    for (const op of changes) {
      if (op.op === "doubt") await update(op.fact.id, { status: "needs_check", doubt: op.note }, { op: "check", reason: op.note });
      if (op.op === "merge") {
        const keep = await readFact(vault, op.keep.id);
        if (!keep || !recalled(keep)) continue;
        if (await update(op.drop.id, { status: "superseded", superseded_by: keep.id }, { op: "merge", superseded_by: keep.id, reason: op.reason })) {
          const seen = new Date(Math.max(when(op.drop), Date.parse(keep.last_confirmed_at || "") || 0)).toISOString();
          await update(keep.id, { last_confirmed_at: seen }, { op: "confirm", merged: op.drop.id });
        }
      }
      if (op.op === "supersede") {
        // Replaced by a passage of a note: it has no fact file, and the note isn't touched.
        const by = op.by.ref === "fact" ? await readFact(vault, op.by.id) : null;
        if (op.by.ref === "fact" && !(by && recalled(by))) continue;
        const since = by?.valid_from || op.by.observed_at || new Date().toISOString();
        if (await update(op.old.id, { status: "superseded", valid_to: since, superseded_by: op.by.id }, { op: "supersede", superseded_by: op.by.id, reason: op.reason }) && by && !by.supersedes) {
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
    `Run \`${r.run}\`, ${Math.round(r.durationMs / 1000)} s. ${r.counts.active} active facts, ${r.counts.classified} classified, ${r.counts.reviewed} reviewed in ${r.counts.groups} groups, ${r.counts.passagePairs} note passages checked. ${r.cleared} suspected facts turned out fine.`,
    r.dryRun ? "" : `Undo the whole run: \`POST /api/memory/consolidate/revert {"run": "${r.run}"}\`.`,
    "",
  ];
  const section = (title: string, items: string[]) => { if (items.length) lines.push(`## ${title}`, "", ...items, ""); };
  section("Merged duplicates", r.merged.map(m => `- ${q(m.text)}\n  Kept ${m.kept}. ${m.reason}`));
  section("Replaced by newer facts", r.superseded.map(s => `- ${q(s.text)}\n  Now: ${q(s.now)}\n  ${s.reason}`));
  section("In doubt (still recalled, with this note)", r.doubts.length ? [
    "Settle one by checking the project itself, then revise_memory: its own text confirms it, new text corrects it.",
    "",
    ...r.doubts.map(d => `- ${q(d.text)}\n  ${d.id}: ${d.note}`),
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
    s.replacement ? s.dated ? `Apply with revise_memory ${s.chunk} and the suggested text: recall gets it, the file keeps the entry as history.` : `Apply by editing the file, or revise_memory ${s.chunk} with the suggested text.` : s.dated ? `Apply with forget_memory ${s.chunk}.` : `Apply by deleting it from the file, or forget_memory ${s.chunk}.`,
  ].join("\n")));
  if (r.reclassified.length) lines.push(`## Kinds`, "", ...Object.entries(r.reclassified.reduce<Record<string, number>>((n, k) => { n[k.to] = (n[k.to] || 0) + 1; return n; }, {})).map(([k, n]) => `- ${n} classified as ${k}`), "");
  section("Errors", r.errors.map(e => `- ${e}`));
  if (!r.merged.length && !r.superseded.length && !r.doubts.length && !r.suggestions.length) lines.push("Nothing to change.");
  return lines.join("\n") + "\n";
}
