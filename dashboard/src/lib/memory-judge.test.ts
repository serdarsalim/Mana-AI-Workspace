// Run: pnpm test
// The rules that turn a model's judgement into memory operations: labels
// map back to ids, unknown labels are dropped, dates decide which fact is
// newer, and a fact changes at most once per answer.
import assert from "node:assert/strict";
import { CAPTURE_CONTRACT, capturePrompt, anchorGroups, groupPrompt, planCapture, planClassify, classifyPrompt, planGroups, pickPassagePairs, planChanges, planPassages, planSecondLook, readCaptureDecisions, SECOND_LOOK_CONTRACT, secondLookPrompt, suspicionOf, type Evidence, type Known, type PassagePair, type Suspect } from "./memory-judge";

const fact = (id: string, observed: string, extra: Partial<Known> = {}): Known =>
  ({ id, text: `fact ${id}`, kind: "fact", status: "active", observed_at: observed, recorded_at: observed, last_confirmed_at: null, ...extra });

// ── capture ──
{
  const old = fact("old", "2026-09-01T00:00:00Z");
  const other = fact("other", "2026-09-02T00:00:00Z");
  const items = [{ text: "uses a Mac mini now", candidates: [old] }, { text: "likes tea", candidates: [other] }, { text: "brand new", candidates: [] }];
  const { messages, labels } = capturePrompt(items, "2026-10-01T00:00:00Z");
  assert.match(messages[1]!.content, /NEW s1 \(observed 2026-10-01\): uses a Mac mini now\n {2}m1 \(fact, observed 2026-09-01\): fact old/);
  assert.equal(labels.get("m2"), "other");
  // s2 points at s1's candidate: not its own, so no target.
  const json = CAPTURE_CONTRACT.validate(JSON.stringify({ decisions: [
    { statement: "s1", action: "SUPERSEDE", target: "m1", reason: "switched machine" },
    { statement: "S2", action: "DUPLICATE", target: "m1", reason: "same" },
  ] }));
  const d = readCaptureDecisions(json, items, labels);
  assert.equal(d[0]!.target?.id, "old");
  assert.equal(d[1]!.target, null);
  assert.equal(d[2], undefined);
  assert.deepEqual(planCapture(d[0], "2026-10-01T00:00:00Z"), { op: "supersede", target: old });
  // A duplicate without a valid target, or no decision at all, is an add.
  assert.deepEqual(planCapture(d[1], "2026-10-01T00:00:00Z"), { op: "add" });
  assert.deepEqual(planCapture(undefined, "2026-10-01T00:00:00Z"), { op: "add" });
  // Older news than the memory it conflicts with is kept as history.
  assert.deepEqual(planCapture(d[0], "2026-08-01T00:00:00Z"), { op: "add-superseded", by: old });
  // Earlier the same day is capture order, not news order: the model decides.
  assert.deepEqual(planCapture(d[0], "2026-09-01T00:00:00Z").op, "supersede");
  assert.deepEqual(planCapture({ action: "SUPERSEDE", target: fact("noon", "2026-09-01T12:00:00Z"), reason: "" }, "2026-09-01T08:00:00Z").op, "supersede");
  // Skips apply to automatic capture, never to an authorized remember.
  const skip = { action: "SKIP" as const, target: null, reason: "fragment" };
  assert.deepEqual(planCapture(skip, "2026-10-01T00:00:00Z"), { op: "skip", reason: "fragment" });
  assert.deepEqual(planCapture(skip, "2026-10-01T00:00:00Z", { explicit: true }), { op: "add" });
  assert.deepEqual(planCapture({ action: "DUPLICATE", target: old, reason: "" }, "2026-10-01T00:00:00Z"), { op: "confirm", target: old });
  // Invalid answers fail the call instead of saving garbage.
  assert.throws(() => CAPTURE_CONTRACT.validate(JSON.stringify({ decisions: [{ statement: "s1", action: "MERGE", target: "", reason: "" }] })));
}

// ── grouping: each fact with its older neighbours, no redundant groups ──
{
  const near = new Map([
    ["a", [{ id: "b", score: 0.95 }, { id: "c", score: 0.85 }, { id: "d", score: 0.8 }]],
    ["b", [{ id: "c", score: 0.9 }]],
    ["c", [{ id: "b", score: 0.9 }]],
    ["e", [{ id: "c", score: 0.96 }, { id: "f", score: 0.94 }]],
  ]);
  assert.deepEqual(anchorGroups(["a", "b", "c", "e"], near, 0.82, 6), [["a", "b", "c"], ["e", "c", "f"]]);
  assert.deepEqual(anchorGroups(["a"], near, 0.82, 2), [["a", "b"]]);
}

// ── group review ──
{
  const a = fact("a", "2026-10-01T00:00:00Z"), b = fact("b", "2026-09-01T00:00:00Z"), c = fact("c", "2026-08-01T00:00:00Z"), d = fact("d", "2026-07-01T00:00:00Z");
  const groups = [[a, b], [c, d]];
  const { messages, labels } = groupPrompt(groups, "Alex");
  assert.match(messages[1]!.content, /GROUP g1\n {2}m1 \(fact, observed 2026-10-01\): fact a\n {2}m2/);
  const review = (g1: object, g2: object = {}) => JSON.stringify({ groups: [
    { group: "g1", merges: [], supersedes: [], unsure: [], ...g1 },
    { group: "g2", merges: [], supersedes: [], unsure: [], ...g2 },
  ] });
  // Newer replaces older: applied.
  assert.deepEqual(planGroups(review({ supersedes: [{ old: "m2", new: "m1", reason: "moved" }] }), groups, labels), [{ op: "supersede", old: b, by: a, reason: "moved" }]);
  // Backwards by date: the dated-older one is only flagged.
  assert.deepEqual(planGroups(review({ supersedes: [{ old: "m1", new: "m2", reason: "x" }] }), groups, labels).map(o => [o.op, o.op === "check" ? o.fact.id : ""]), [["check", "b"]]);
  // Labels only resolve inside their own group, and a fact changes once.
  const ops = planGroups(review({ merges: [{ keep: "m1", drop: ["m2", "m3", "m1"], reason: "same" }], supersedes: [{ old: "m2", new: "m1", reason: "again" }] }), groups, labels);
  assert.deepEqual(ops.map(o => o.op === "merge" ? `${o.keep.id}<${o.drop.id}` : o.op), ["a<b"]);
  // A survivor can't be retired by a later op in the same answer.
  assert.deepEqual(planGroups(review({ merges: [{ keep: "m1", drop: ["m2"], reason: "" }], unsure: [{ ids: ["m1", "m2"], reason: "" }] }), groups, labels).length, 1);
  // Events are history and decisions only yield to decisions, whatever the model says.
  {
    const event = fact("ev", "2026-10-06T08:00:00Z", { kind: "event" }), report = fact("rep", "2026-10-06T20:00:00Z", { kind: "event" });
    const decision = fact("dec", "2026-10-06T07:00:00Z", { kind: "decision" }), newer = fact("dec2", "2026-10-09T07:00:00Z", { kind: "decision" });
    const groups2 = [[report, event, decision, newer]];
    const g = groupPrompt(groups2, "Alex");
    const sup = (pairs: Array<[string, string]>) => JSON.stringify({ groups: [{ group: "g1", merges: [], supersedes: pairs.map(([o, n]) => ({ old: o, new: n, reason: "" })), unsure: [] }] });
    // m1 report, m2 event, m3 decision, m4 newer decision
    assert.deepEqual(planGroups(sup([["m2", "m1"], ["m3", "m1"], ["m3", "m4"]]), groups2, g.labels).map(o => o.op === "supersede" ? `${o.old.id}<${o.by.id}` : o.op), ["dec<dec2"]);
    assert.deepEqual(planCapture({ action: "SUPERSEDE", target: event, reason: "" }, "2026-10-07T00:00:00Z"), { op: "add" });
  }
  // Same day: the model's direction stands.
  {
    const am = fact("am", "2026-10-07T08:00:00Z"), pm = fact("pm", "2026-10-07T20:00:00Z");
    const g = groupPrompt([[pm, am]], "Alex");
    const one = JSON.stringify({ groups: [{ group: "g1", merges: [], supersedes: [{ old: "m1", new: "m2", reason: "finished" }], unsure: [] }] });
    assert.deepEqual(planGroups(one, [[pm, am]], g.labels).map(o => o.op === "supersede" ? `${o.old.id}<${o.by.id}` : o.op), ["pm<am"]);
  }
  // Unsure: the newest stays, the rest get a second look, with the newest as evidence.
  assert.deepEqual(planGroups(review({}, { unsure: [{ ids: ["m4", "m3"], reason: "which?" }] }), groups, labels).map(o => o.op === "check" ? `${o.fact.id}/${o.with?.id}` : ""), ["d/c"]);
}

// ── second look ──
{
  const old = fact("old", "2026-09-01T00:00:00Z"), next = fact("next", "2026-10-01T00:00:00Z"), event = fact("event", "2026-09-01T00:00:00Z", { kind: "event" });
  const e = (id: string, observed: string | null, ref: Evidence["ref"] = "fact"): Evidence => ({ id, ref, text: `text ${id}`, source: `${id}.md:1`, observed_at: observed });
  const suspects: Suspect[] = [
    { ...suspicionOf({ op: "supersede", old, by: next, reason: "moved" }), evidence: [e("next", "2026-10-01"), e("before", "2026-08-01"), e("note", null, "chunk")] },
    { fact: event, suspicion: "?", evidence: [e("again", "2026-10-01")] },
    { ...suspicionOf({ op: "merge", keep: next, drop: event, reason: "same" }), evidence: [e("next", "2026-10-01")] },
  ];
  const { messages, labels } = secondLookPrompt(suspects, "Alex");
  assert.match(messages[0]!.content, /and Alex are all the same person/);
  assert.match(messages[1]!.content, /MEMORY s1 \(fact, observed 2026-09-01\): fact old\n {2}Suspicion: replaced by a newer memory: moved\n {2}e1 \(2026-10-01\): text next\n {2}e2 .*\n {2}e3 \(note note\.md:1, undated\)/);
  const plan = (...answers: Array<[string, string, string?, string?]>) => planSecondLook(SECOND_LOOK_CONTRACT.validate(JSON.stringify({ memories: answers.map(([memory, verdict, by = "", note = ""]) => ({ memory, verdict, by, note, still_true: "" })) })), suspects, labels);
  const short = (v: ReturnType<typeof plan>) => v.map(x => !x ? "none" : x.verdict === "replaced" ? `by ${x.by.id}` : x.verdict === "doubt" ? `doubt: ${x.note}` : "keep");
  assert.deepEqual(short(plan(["s1", "replaced", "e1"], ["s2", "keep"])), ["by next", "keep", "none"]);
  assert.deepEqual(short(plan(["s1", "replaced", "E3"])), ["by note", "none", "none"], "a passage of a note can replace a memory");
  // Older evidence, another memory's evidence, an unknown label, or an event replaced by a later one: only a doubt.
  assert.deepEqual(short(plan(["s1", "replaced", "e2"])), ["doubt: replaced by a newer memory: moved", "none", "none"]);
  assert.deepEqual(short(plan(["s1", "replaced", "e4", "Port changed."])), ["doubt: Port changed.", "none", "none"]);
  assert.deepEqual(short(plan(["s1", "replaced", "e99"], ["s2", "replaced", "e4"]))[1], "doubt: ?");
  // An event can still be the duplicate of one that says it all.
  assert.equal(short(plan(["s3", "replaced", "e5"]))[2], "by next");

  const known = (id: string) => [old, next, event].find(f => f.id === id);
  const ops = (v: ReturnType<typeof plan>, s = suspects) => planChanges(s, v, known).map(c => c.op === "merge" ? `${c.keep.id}<${c.drop.id}` : c.op === "supersede" ? `${c.old.id}>${c.by.id}` : `${c.fact.id}?`);
  assert.deepEqual(ops(plan(["s1", "replaced", "e1"], ["s2", "doubt", "", "x"], ["s3", "replaced", "e5"])), ["old>next", "event?", "next<event"]);
  assert.deepEqual(ops(plan(["s1", "keep"])), [], "no verdict and keep change nothing");
  // Two memories can't each be replaced by the other.
  const pair: Suspect[] = [{ fact: old, suspicion: "", evidence: [e("next", "2026-10-01")] }, { fact: next, suspicion: "", evidence: [e("old", null)] }];
  assert.deepEqual(ops([{ verdict: "replaced", by: pair[0]!.evidence[0]! }, { verdict: "replaced", by: pair[1]!.evidence[0]! }], pair), ["old>next"]);
}

// ── classify ──
{
  const a = fact("a", "2026-10-01T00:00:00Z"), p = fact("p", "2026-10-01T00:00:00Z", { kind: "pattern" });
  const { labels } = classifyPrompt([a, p]);
  const r = planClassify(JSON.stringify({ facts: [{ memory: "m1", kind: "state", junk: true, reason: "half sentence" }, { memory: "m2", kind: "fact", junk: false, reason: "" }, { memory: "m9", kind: "fact", junk: true, reason: "" }] }), [a, p], labels);
  assert.deepEqual(r.kinds.map(k => [k.fact.id, k.kind]), [["a", "state"]]);
  assert.deepEqual(r.junk.map(j => j.fact.id), ["a"]);
  assert.deepEqual(r.seen.map(f => f.id), ["a", "p"]);
}

// ── passages ──
{
  const ev = (id: string, observed: string | null) => ({ id, text: id, source: `${id}.md:1`, observed_at: observed });
  const pairs: PassagePair[] = [
    { evidence: ev("new", "2026-09-17"), passage: ev("undated", null), score: 0.9 },
    { evidence: ev("new2", "2026-09-20"), passage: ev("undated", null), score: 0.93 },
    { evidence: ev("new", "2026-09-17"), passage: ev("later", "2026-09-30"), score: 0.95 },
    { evidence: ev("new", "2026-09-17"), passage: ev("weak", null), score: 0.8 },
    { evidence: ev("new", "2026-09-17"), passage: ev("done", null), score: 0.99 },
  ];
  const picked = pickPassagePairs(pairs, { minScore: 0.85, max: 5, skip: new Set(["done"]) });
  // An undated section below a dated one in the same file is the newer one.
  const at = (id: string, source: string, observed: string | null) => ({ id, text: id, source, observed_at: observed });
  assert.deepEqual(pickPassagePairs([
    { evidence: at("round1", "spec.md:263", "2026-05-29"), passage: at("round2", "spec.md:316", null), score: 0.9 },
    { evidence: at("round1", "spec.md:263", "2026-05-29"), passage: at("draft", "spec.md:39", null), score: 0.9 },
    { evidence: at("note", "other.md:500", "2026-05-29"), passage: at("elsewhere", "spec.md:900", null), score: 0.9 },
  ], { minScore: 0.85, max: 5 }).map(p => p.passage.id).sort(), ["draft", "elsewhere"]);
  assert.deepEqual(picked.map(p => `${p.evidence.id}>${p.passage.id}`), ["new2>undated"]);
  const s = planPassages(JSON.stringify({ pairs: [{ pair: "p1", outdated: true, replacement: " Works on the Air and the Pro. ", reason: "since Sept" }, { pair: "p2", outdated: true, replacement: "", reason: "" }] }), picked);
  assert.deepEqual(s.map(x => [x.pair.passage.id, x.replacement]), [["undated", "Works on the Air and the Pro."]]);
  // A dated passage can be corrected for recall; its file keeps the entry (memory-consolidate.ts).
  const dated = [{ evidence: ev("new", "2026-09-17"), passage: ev("log", "2026-08-05"), score: 0.9 }];
  assert.deepEqual(planPassages(JSON.stringify({ pairs: [{ pair: "p1", outdated: true, replacement: "rewritten", reason: "renamed" }] }), dated).map(x => x.replacement), ["rewritten"]);
}

console.log("memory-judge: ok");
