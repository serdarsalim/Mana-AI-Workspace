// Judging memories against each other. Two callers share it:
//
//   capture        a freshly extracted statement is compared with the stored
//                  facts nearest in meaning: is it new (ADD), a repeat
//                  (DUPLICATE), a correction or a change (SUPERSEDE), or not
//                  worth keeping (SKIP)? (memory-service.ts)
//   consolidation  the weekly pass reviews groups of near-identical facts,
//                  classifies each fact's kind, and checks hand-written vault
//                  passages against newer evidence. (memory-consolidate.ts)
//
// e5 can't make these calls alone: unrelated facts about the same person
// score 0.85-0.93 against each other, as high as true duplicates. Similarity
// only picks the candidates and a model reads them. Everything here is pure:
// the prompts, the response contracts, and the rules that turn an answer
// into operations. Those rules distrust the answer: unknown labels are
// dropped, a fact changes at most once per answer, and dates, not the model,
// decide which of two conflicting facts is the newer one.
import type { ResponseContract } from "./memory-provider";
import type { FactKind, FactStatus } from "./memory-facts";

/** A stored fact as the judge sees it. */
export interface Known { id: string; text: string; kind: FactKind; status: FactStatus; observed_at: string | null; recorded_at: string | null; last_confirmed_at: string | null }
type Message = { role: string; content: string };

// ── shared ───────────────────────────────────────────────────────────────────
const S = { type: "string" };
const B = { type: "boolean" };
// Codex enforces these with --output-schema, whose strict mode wants every
// property required and nothing extra.
const obj = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const arr = (items: unknown) => ({ type: "array", items });
const str = (v: unknown): v is string => typeof v === "string";
function parse(text: string): any {
  return JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
}
function contract(schema: Record<string, unknown>, valid: (value: any) => boolean): ResponseContract {
  return { schema, validate(text) { const value = parse(text); if (!valid(value)) throw new Error("Invalid memory judgement."); return JSON.stringify(value); } };
}

/** When a fact was true: its observed date, else when it was recorded. */
export const when = (f: { observed_at: string | null; recorded_at?: string | null }) => Date.parse(f.observed_at || f.recorded_at || "") || 0;
const day = (iso: string | null | undefined) => (iso || "").slice(0, 10) || "undated";
const key = (label: string) => label.trim().toLowerCase();
// Two facts from the same day are ordered by when they were captured, not by
// when they became true, so dates only overrule the model across days.
const sameDay = (a: { observed_at: string | null; recorded_at?: string | null }, b: { observed_at: string | null; recorded_at?: string | null }) => day(a.observed_at || a.recorded_at) === day(b.observed_at || b.recorded_at);
// What can replace what, whatever the model says. An event happened and
// stays true: a later event adds to it ("the pilot worked" doesn't erase
// "the first QR attempt hit a bug"). A decision stands until another
// decision changes it, not because a status update came in.
export function replaceable(old: Pick<Known, "kind">, by?: Pick<Known, "kind">): boolean {
  if (old.kind === "event") return false;
  if (old.kind === "decision" && by && by.kind !== "decision") return false;
  return true;
}

/** Label every fact in the prompt m1, m2, ... and remember which id each label stands for. */
function labeller() {
  const labels = new Map<string, string>();
  return { labels, line(f: Known) { const label = `m${labels.size + 1}`; labels.set(label, f.id); return `${label} (${f.kind}, observed ${day(f.observed_at || f.recorded_at)}): ${f.text}`; } };
}
function picker<T extends { id: string }>(labels: Map<string, string>, pool: T[]) {
  return (label: string) => { const id = labels.get(key(label)); return pool.find(f => f.id === id) ?? null; };
}

// ── capture: is a new statement new? ─────────────────────────────────────────
export const CAPTURE_ACTIONS = ["ADD", "DUPLICATE", "SUPERSEDE", "SKIP"] as const;
export type CaptureAction = typeof CAPTURE_ACTIONS[number];

export const CAPTURE_CONTRACT = contract(
  obj({ decisions: arr(obj({ statement: S, action: { type: "string", enum: [...CAPTURE_ACTIONS] }, target: S, reason: S })) }),
  v => Array.isArray(v?.decisions) && v.decisions.every((d: any) => d && str(d.statement) && CAPTURE_ACTIONS.includes(d.action) && str(d.target) && str(d.reason)),
);

const CAPTURE_RULES = `You keep a store of memories about one user. Each NEW statement below comes with the stored memories closest to it in meaning. Choose one action per statement:
- ADD: it says something none of its listed memories says. Being about the same topic is not enough for anything else.
- DUPLICATE: a listed memory already says the same thing and the statement adds nothing that matters. target = that memory's label.
- SUPERSEDE: the statement replaces a listed memory as a whole: it corrects it, the situation changed so both can't be true now (moved, switched tools, renamed, finished, decided otherwise), or it says the same thing more completely. target = the replaced memory's label. A progress update that leaves the rest of a memory true is ADD, and so is a later event: earlier events stay true.
- SKIP: not worth keeping on its own: a fragment that means nothing alone, a question, a passing mood, or a one-off instruction to the assistant (a lasting rule for how agents should work is worth keeping).
Use the dates: a memory observed later describes a later situation. When unsure between ADD and SUPERSEDE, choose ADD. target is "" for ADD and SKIP. reason: a few words.
Return {"decisions": [...]}, one per NEW statement, statement = its label (s1, s2, ...).`;

export interface CaptureItem { text: string; candidates: Known[] }
export interface CaptureDecision { action: CaptureAction; target: Known | null; reason: string }

export function capturePrompt(items: CaptureItem[], observedAt: string): { messages: Message[]; labels: Map<string, string> } {
  const l = labeller();
  const blocks = items.map((item, i) => [`NEW s${i + 1} (observed ${day(observedAt)}): ${item.text}`, ...item.candidates.map(c => `  ${l.line(c)}`)].join("\n"));
  return { messages: [{ role: "system", content: CAPTURE_RULES }, { role: "user", content: blocks.join("\n\n") }], labels: l.labels };
}

/** One decision per item (undefined when the model skipped it). A target must be one of that item's own candidates. */
export function readCaptureDecisions(json: string, items: CaptureItem[], labels: Map<string, string>): Array<CaptureDecision | undefined> {
  const decisions = (JSON.parse(json) as { decisions: Array<{ statement: string; action: CaptureAction; target: string; reason: string }> }).decisions;
  return items.map((item, i) => {
    const d = decisions.find(x => key(x.statement) === `s${i + 1}`);
    return d && { action: d.action, target: picker(labels, item.candidates)(d.target), reason: d.reason };
  });
}

export type CaptureOp =
  | { op: "add" }
  /** Older news than the memory it conflicts with: kept as history, already replaced. */
  | { op: "add-superseded"; by: Known }
  | { op: "supersede"; target: Known }
  | { op: "confirm"; target: Known }
  | { op: "skip"; reason: string };

/**
 * What to do with one statement. No decision (the model failed or left it
 * out) means ADD, which is what capture did before it had a judge; the
 * weekly consolidation catches what slips through. An explicitly authorized
 * memory is never skipped.
 */
export function planCapture(decision: CaptureDecision | undefined, observedAt: string, { explicit = false } = {}): CaptureOp {
  if (!decision) return { op: "add" };
  if (decision.action === "DUPLICATE") return decision.target ? { op: "confirm", target: decision.target } : { op: "add" };
  if (decision.action === "SUPERSEDE") {
    if (!decision.target || !replaceable(decision.target)) return { op: "add" };
    // A harvested transcript can be weeks old: a statement observed before
    // the memory it "replaces" is the older news, not the correction.
    const incoming = { observed_at: observedAt };
    return when(incoming) < when(decision.target) && !sameDay(incoming, decision.target) ? { op: "add-superseded", by: decision.target } : { op: "supersede", target: decision.target };
  }
  if (decision.action === "SKIP" && !explicit) return { op: "skip", reason: decision.reason };
  return { op: "add" };
}

// ── consolidation: groups of near-identical facts ───────────────────────────
/**
 * Groups for review: each fact with its nearest older neighbours, newest
 * fact first, so every close pair is seen once from its newer side. `near`
 * must already hold only neighbours not newer than the fact. A group inside
 * one already formed adds nothing and is dropped.
 */
export function anchorGroups(order: string[], near: Map<string, Array<{ id: string; score: number }>>, floor: number, maxSize: number): string[][] {
  const groups: string[][] = [];
  for (const id of order) {
    const members = [...new Set([id, ...(near.get(id) || []).filter(n => n.score >= floor).map(n => n.id)])].slice(0, maxSize);
    if (members.length < 2 || groups.some(g => members.every(m => g.includes(m)))) continue;
    groups.push(members);
  }
  return groups;
}

export const GROUP_CONTRACT = contract(
  obj({ groups: arr(obj({ group: S, merges: arr(obj({ keep: S, drop: arr(S), reason: S })), supersedes: arr(obj({ old: S, new: S, reason: S })), unsure: arr(obj({ ids: arr(S), reason: S })) })) }),
  v => Array.isArray(v?.groups) && v.groups.every((g: any) => g && str(g.group) && Array.isArray(g.merges) && Array.isArray(g.supersedes) && Array.isArray(g.unsure)
    && g.merges.every((m: any) => m && str(m.keep) && Array.isArray(m.drop) && m.drop.every(str) && str(m.reason))
    && g.supersedes.every((s: any) => s && str(s.old) && str(s.new) && str(s.reason))
    && g.unsure.every((u: any) => u && Array.isArray(u.ids) && u.ids.every(str) && str(u.reason))),
);

const GROUP_RULES = `Each group below holds stored memories about one user that are close in meaning. Most groups need no change. For each group, find the memories that should not all stay current:
- merges: memories that say the same thing. keep = the clearest one that states the shared fact on its own (one topic, no unrelated details, no headings or formatting), the newest if equally clear; drop = the others. Merge only when keep carries everything that matters in the ones you drop.
- supersedes: an older memory that a newer one makes wrong as a whole, because the situation changed or it was corrected. old = the replaced memory, new = the one replacing it. A progress or status update doesn't replace a decision or anything else that is still true in it, and a later event doesn't replace an earlier one: both happened.
- unsure: memories that contradict each other where you can't tell which holds now.
Memories about different things stay, even when related: leave them out. Use the observed dates. Refer to memories by label.
Return {"groups": [...]}, one entry per group, group = its label (g1, g2, ...), with empty lists when nothing applies.`;

export function groupPrompt(groups: Known[][]): { messages: Message[]; labels: Map<string, string> } {
  const l = labeller();
  const blocks = groups.map((g, i) => [`GROUP g${i + 1}`, ...g.map(f => `  ${l.line(f)}`)].join("\n"));
  return { messages: [{ role: "system", content: GROUP_RULES }, { role: "user", content: blocks.join("\n\n") }], labels: l.labels };
}

export type ReviewOp =
  | { op: "merge"; keep: Known; drop: Known; reason: string }
  | { op: "supersede"; old: Known; by: Known; reason: string }
  | { op: "check"; fact: Known; reason: string };

export function planGroups(json: string, groups: Known[][], labels: Map<string, string>): ReviewOp[] {
  const reviews = (JSON.parse(json) as { groups: Array<{ group: string; merges: Array<{ keep: string; drop: string[]; reason: string }>; supersedes: Array<{ old: string; new: string; reason: string }>; unsure: Array<{ ids: string[]; reason: string }> }> }).groups;
  const ops: ReviewOp[] = [];
  // A fact leaves the active set at most once, and a fact that stays as the
  // survivor of one change can't be retired by another in the same answer.
  const retired = new Set<string>();
  const anchors = new Set<string>();
  const free = (f: Known | null): f is Known => !!f && !retired.has(f.id);
  const retire = (op: ReviewOp, out: Known, anchor?: Known) => {
    if (anchors.has(out.id)) return;
    retired.add(out.id);
    if (anchor) anchors.add(anchor.id);
    ops.push(op);
  };
  groups.forEach((group, i) => {
    const review = reviews.find(r => key(r.group) === `g${i + 1}`);
    if (!review) return;
    const pick = picker(labels, group);
    for (const m of review.merges) {
      const keep = pick(m.keep);
      if (!free(keep)) continue;
      for (const d of m.drop) {
        const drop = pick(d);
        if (free(drop) && drop.id !== keep.id) retire({ op: "merge", keep, drop, reason: m.reason }, drop, keep);
      }
    }
    for (const s of review.supersedes) {
      const old = pick(s.old), by = pick(s.new);
      if (!free(old) || !free(by) || old.id === by.id || !replaceable(old, by)) continue;
      // The model may have the direction backwards. Newer facts win, so when
      // the dates (a day or more apart) disagree with it, the dated-older one
      // is only flagged.
      if (when(old) > when(by) && !sameDay(old, by)) retire({ op: "check", fact: by, reason: `read as replaced by an older memory, so left for a check: ${s.reason}` }, by);
      else retire({ op: "supersede", old, by, reason: s.reason }, old, by);
    }
    for (const u of review.unsure) {
      // Unsure which holds: the newest stays current, the rest wait for a check.
      const facts = [...new Set(u.ids.map(pick).filter(free))].sort((a, b) => when(b) - when(a));
      if (facts.length < 2) continue;
      for (const f of facts.slice(1)) retire({ op: "check", fact: f, reason: `conflicts with a newer memory: ${u.reason}` }, f);
    }
  });
  return ops;
}

// ── consolidation: kind and junk ─────────────────────────────────────────────
export const CLASSIFY_KINDS = ["fact", "state", "event", "preference", "decision"] as const;

export const CLASSIFY_CONTRACT = contract(
  obj({ facts: arr(obj({ memory: S, kind: { type: "string", enum: [...CLASSIFY_KINDS] }, junk: B, reason: S })) }),
  v => Array.isArray(v?.facts) && v.facts.every((f: any) => f && str(f.memory) && CLASSIFY_KINDS.includes(f.kind) && typeof f.junk === "boolean" && str(f.reason)),
);

const CLASSIFY_RULES = `Classify each stored memory about one user.
kind: fact (a stable truth about the user, their life or their work), state (a current situation that will change: where they are, what they are working on now, tools or setup in use, a problem they reported), event (a dated thing that happened and stays true), preference (how they like things done), decision (something they decided).
junk: true only for a fragment that means nothing on its own (a bare label, a half sentence), text that is not about the user, their life or their work, or a one-off instruction or test aimed at the assistant ("reply pong"). A lasting rule for how agents should work is a preference, not junk. Short is not junk; dull is not junk.
reason: a few words when junk, otherwise "".
Return {"facts": [...]}, one per memory, memory = its label.`;

export function classifyPrompt(facts: Known[]): { messages: Message[]; labels: Map<string, string> } {
  const l = labeller();
  return { messages: [{ role: "system", content: CLASSIFY_RULES }, { role: "user", content: facts.map(l.line).join("\n") }], labels: l.labels };
}

export function planClassify(json: string, facts: Known[], labels: Map<string, string>): { kinds: Array<{ fact: Known; kind: FactKind }>; junk: Array<{ fact: Known; reason: string }>; seen: Known[] } {
  const answers = (JSON.parse(json) as { facts: Array<{ memory: string; kind: FactKind; junk: boolean; reason: string }> }).facts;
  const pick = picker(labels, facts);
  const kinds: Array<{ fact: Known; kind: FactKind }> = [];
  const junk: Array<{ fact: Known; reason: string }> = [];
  const seen = new Map<string, Known>();
  for (const a of answers) {
    const fact = pick(a.memory);
    if (!fact || seen.has(fact.id)) continue;
    seen.set(fact.id, fact);
    // "pattern" is set by where a memory lives (40_Patterns), not by a model.
    if (a.kind !== fact.kind && fact.kind !== "pattern") kinds.push({ fact, kind: a.kind });
    if (a.junk) junk.push({ fact, reason: a.reason || "fragment" });
  }
  return { kinds, junk, seen: [...seen.values()] };
}

// ── consolidation: stale states ──────────────────────────────────────────────
// Only states go stale. A dated event stays true ("moved to Malaysia in
// August 2025"), and hiding it would break "what was it before" questions.
export const STALE_DAYS = 90;
export function staleStates<T extends Known>(facts: T[], now: number, days = STALE_DAYS): T[] {
  const cutoff = now - days * 86_400_000;
  return facts.filter(f => f.status === "active" && f.kind === "state" && Math.max(when(f), Date.parse(f.last_confirmed_at || "") || 0) < cutoff);
}

// ── consolidation: hand-written passages vs newer evidence ──────────────────
export interface Passage { id: string; text: string; source: string; observed_at: string | null }
export interface PassagePair { evidence: Passage; passage: Passage; score: number }

// "20_Projects/infra.md:128" → file and line, for chunk sources.
const position = (source: string) => { const m = source.match(/^(.+\.md):(\d+)$/); return m ? { file: m[1]!, line: Number(m[2]) } : null; };

/**
 * The pairs worth a model's time: close in meaning, the passage older than
 * the evidence, each passage once. A dated passage is older when its date
 * is. An undated one counts as older, except below the evidence in the same
 * file: notes grow downwards, so it is probably the newer of the two.
 */
export function pickPassagePairs(pairs: PassagePair[], { minScore, max, skip = new Set<string>() }: { minScore: number; max: number; skip?: Set<string> }): PassagePair[] {
  const best = new Map<string, PassagePair>();
  for (const p of pairs) {
    if (p.score < minScore || skip.has(p.passage.id) || p.passage.id === p.evidence.id) continue;
    if (p.passage.observed_at && when(p.passage) >= when(p.evidence)) continue;
    const here = position(p.passage.source), there = position(p.evidence.source);
    if (!p.passage.observed_at && here && there && here.file === there.file && here.line > there.line) continue;
    const seen = best.get(p.passage.id);
    if (!seen || seen.score < p.score) best.set(p.passage.id, p);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, max);
}

export const PASSAGE_CONTRACT = contract(
  obj({ pairs: arr(obj({ pair: S, outdated: B, replacement: S, reason: S })) }),
  v => Array.isArray(v?.pairs) && v.pairs.every((p: any) => p && str(p.pair) && typeof p.outdated === "boolean" && str(p.replacement) && str(p.reason)),
);

const PASSAGE_RULES = `Each pair holds a NEWER statement about the user (dated) and an OLDER passage from their hand-written notes. Decide whether the newer statement shows the passage is out of date. A passage that is only related, or still true alongside the newer statement, is not outdated.
- An undated passage claims to be true now. It is outdated when the newer statement shows it no longer is: a situation that changed, an old name, a replaced convention, tool or path. Then write replacement: the passage rewritten so it is correct now, keeping everything still true, in its style, adding nothing the newer statement doesn't say. If the newer statement is itself from the notes and already says everything current, leave replacement "": the old passage only has to go.
- A dated passage (a log, journal or decision entry) records what was true on its date, and a later change doesn't make it wrong. It is outdated only when it is a standing reference or rule (a name, an account, a path, where to do something) that the newer statement explicitly replaces. Its replacement is always "": it leaves recall and the file keeps it as history.
reason: a few words. Return {"pairs": [...]}, one per pair, pair = its label (p1, p2, ...).`;

export function passagePrompt(pairs: PassagePair[]): Message[] {
  const blocks = pairs.map((p, i) => `PAIR p${i + 1}\n  NEWER (observed ${day(p.evidence.observed_at)}, ${p.evidence.source}): ${p.evidence.text}\n  OLDER (${p.passage.observed_at ? `dated ${day(p.passage.observed_at)}` : "undated"}, ${p.passage.source}): ${p.passage.text}`);
  return [{ role: "system", content: PASSAGE_RULES }, { role: "user", content: blocks.join("\n\n") }];
}

export interface PassageSuggestion { pair: PassagePair; replacement: string; reason: string }
export function planPassages(json: string, pairs: PassagePair[]): PassageSuggestion[] {
  const answers = (JSON.parse(json) as { pairs: Array<{ pair: string; outdated: boolean; replacement: string; reason: string }> }).pairs;
  const out = new Map<number, PassageSuggestion>();
  for (const a of answers) {
    const i = Number(key(a.pair).replace(/^p/, "")) - 1;
    const pair = pairs[i];
    if (!pair || !a.outdated || out.has(i)) continue;
    // History is never rewritten: a dated passage can only leave recall.
    out.set(i, { pair, replacement: pair.passage.observed_at ? "" : a.replacement.trim(), reason: a.reason });
  }
  return [...out.values()];
}
