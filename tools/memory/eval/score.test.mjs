// node --test tools/memory/eval/score.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregate, compare, matchesRef, normalize, percentile, scoreQuestion, validateQuestions } from "./score.mjs";

const mem = (memory, source = "20_Projects/acme.md:10") => ({ memory, metadata: { source } });

test("normalize folds case, accents and Turkish dotless i", () => {
  assert.equal(normalize("Kızımın ADI  Şeyma"), "kizimin adi seyma");
  assert.equal(normalize("İstanbul"), "istanbul");
});

test("matchesRef needs the source prefix and every needle", () => {
  const m = mem("DocuSeal runs on :8444 now", "00_Core/profile.md:101");
  assert.ok(matchesRef(m, { source: "00_Core/profile.md", text: ["docuseal", "8444"] }));
  assert.ok(!matchesRef(m, { source: "30_Decisions/", text: ["docuseal"] }));
  assert.ok(!matchesRef(m, { text: ["docuseal", "8443"] }));
  assert.ok(matchesRef(m, { anyOf: [{ text: ["8443"] }, { source: "00_Core/" }] }));
});

test("scoreQuestion: recall at k, forbidden anywhere, abstention", () => {
  const q = { group: "knowledge-update", expected: [{ text: ["new"] }, { text: ["also"] }], forbidden: [{ text: ["old"] }] };
  const ranked = [mem("x"), mem("the new fact"), mem("y"), mem("z"), mem("w"), mem("also relevant"), mem("old fact")];
  const s = scoreQuestion(q, ranked);
  assert.equal(s.recallAtK, 0.5);
  assert.equal(s.recallAll, 1);
  assert.equal(s.wrong, true);
  const a = scoreQuestion({ group: "abstention", expected: [] }, []);
  assert.equal(a.correctAbstention, true);
  assert.equal(a.recallAtK, null);
});

test("aggregate separates answerable, forbidden and abstention questions", () => {
  const rows = [
    { group: "direct", latencyMs: 100, score: scoreQuestion({ group: "direct", expected: [{ text: ["a"] }] }, [mem("a")]) },
    { group: "knowledge-update", latencyMs: 300, score: scoreQuestion({ group: "knowledge-update", expected: [{ text: ["b"] }], forbidden: [{ text: ["c"] }] }, [mem("c")]) },
    { group: "abstention", latencyMs: 200, score: scoreQuestion({ group: "abstention", expected: [] }, [mem("z")]) },
  ];
  const m = aggregate(rows);
  assert.equal(m.recallAt5, 0.5);
  assert.equal(m.wrongMemoryRate, 1);
  assert.equal(m.abstentionAccuracy, 0);
  assert.equal(m.latencyP50Ms, 200);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10);
});

test("compare only uses unchanged questions and flags regressions", () => {
  const row = (id, hash, recall) => ({ id, hash, group: "direct", latencyMs: 100, score: { recallAtK: recall, recallAll: recall, wrong: null, abstained: false, correctAbstention: null } });
  const base = [row("a", "1", 1), row("b", "1", 1), row("c", "1", 1)];
  assert.equal(compare(base, [row("a", "1", 1), row("b", "1", 1), row("c", "2", 0)]).regressions.length, 0);
  const r = compare(base, [row("a", "1", 0), row("b", "1", 1), row("c", "1", 1)]);
  assert.equal(r.compared, 3);
  assert.deepEqual(r.regressions.map((x) => x.metric), ["recallAt5"]);
});

test("validateQuestions catches malformed questions", () => {
  assert.deepEqual(validateQuestions([{ id: "x", group: "direct", query: "q", expected: [{ text: ["a"] }] }]), []);
  assert.equal(validateQuestions([{ id: "x", group: "abstention", query: "q", expected: [{ text: ["a"] }] }]).length, 1);
  assert.equal(validateQuestions([{ id: "x", group: "direct", query: "q", expected: [{}] }]).length, 1);
});
