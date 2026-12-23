// Run: pnpm test
// The recall reader: rephrase, merge, pick, and what happens when the model misbehaves.
import assert from "node:assert/strict";
import { candidateLine, isQuestion, mergeCandidates, parsePicks, parseQueries, readRecall, withRules, type Readable, type ReaderTask } from "./memory-reader";

const hit = (id: string, extra: Partial<Readable> = {}): Readable => ({ id, text: `memory ${id}`, source: `20_Projects/${id}.md:1`, dense: 0.8, lexical: 0, fused: 0.01, domain: "work", project: null, observedAt: null, ...extra });
const ids = (xs: Array<{ id: string }>) => xs.map(x => x.id);

// Merging: a memory several wordings found beats one found once, and repeated text shows once.
assert.deepEqual(ids(mergeCandidates([[hit("a"), hit("b")], [hit("c"), hit("b")], [hit("b")]])), ["b", "a", "c"]);
assert.deepEqual(ids(mergeCandidates([[hit("a", { text: "Same  text" })], [hit("b", { text: "same text" })]])), ["a"]);

// Rephrasings: at most 4, no repeats, never the question again.
assert.deepEqual(parseQueries('{"queries":["one","one"," Q ","two","three","four","five"]}', "q"), ["one", "two", "three", "four"]);
assert.throws(() => parseQueries('{"other":1}', "q"));

// Picks: from 1 in the prompt, from 0 here; numbers naming nothing are dropped.
assert.deepEqual(parsePicks('{"picks":[3,1,3,99,0]}', 5, 5), [2, 0]);
assert.deepEqual(parsePicks('```json\n{"picks":[2]}\n```', 5, 5), [1]);
assert.deepEqual(parsePicks('{"picks":[]}\n{"picks":[]}', 5, 5), []);
assert.deepEqual(parsePicks('{"picks":[1,2,3]}', 5, 2), [0, 1]);
// Only made-up numbers is a failure, not "nothing matched".
assert.throws(() => parsePicks('{"picks":[40]}', 5, 5));
assert.throws(() => parsePicks("sorry", 5, 5));

// Picks lead, the rules fill up; no pick means nothing.
assert.deepEqual(ids(withRules([hit("a")], [hit("b"), hit("a"), hit("c")], 2)), ["a", "b"]);
assert.deepEqual(withRules([], [hit("b")], 5), []);

assert.equal(isQuestion("portal current decisions working standards"), false);
assert.equal(isQuestion("Portal current state decisions deployment standards"), false);
assert.equal(isQuestion("which port does n8n use"), true);
assert.equal(isQuestion("  "), false);

assert.equal(candidateLine(hit("a", { curated: true, project: "portal", observedAt: "2026-10-01T00:00:00Z" }), 3), "[3] (2026-10-01, 20_Projects/a.md:1, project portal) memory a");
assert.equal(candidateLine(hit("a", { text: "x".repeat(50) }), 1, 10), "[1] (undated, said in a chat) xxxxxxxxxx");

// End to end with a scripted model.
const found: Record<string, Readable[]> = { q: [hit("a"), hit("b")], other: [hit("c")] };
const asked: ReaderTask[] = [];
const deps = (queries: () => string, picks: () => string) => ({
  search: async (query: string) => { if (!found[query]) throw new Error("search down"); return found[query]!; },
  ask: async (task: ReaderTask) => { asked.push(task); return task.name === "memory_rephrase" ? queries() : picks(); },
});
{
  const r = await readRecall("q", 5, deps(() => '{"queries":["other","broken"]}', () => '{"picks":[3]}'));
  assert.equal(r.read, 3);
  assert.deepEqual(ids(r.hits), ["c"]);
  assert.match(asked.at(-1)!.input, /^Question: q\n/);
}
// No rephrasings: it reads what the question itself found.
assert.deepEqual(ids((await readRecall("q", 5, deps(() => { throw new Error("down"); }, () => '{"picks":[1]}'))).hits), ["a"]);
// No pick, or a failed search for the question itself: the caller hears about it and uses the rules.
await assert.rejects(readRecall("q", 5, deps(() => '{"queries":[]}', () => { throw new Error("down"); })));
await assert.rejects(readRecall("missing", 5, deps(() => '{"queries":[]}', () => '{"picks":[1]}')));

console.log("memory-reader.test: ok");
