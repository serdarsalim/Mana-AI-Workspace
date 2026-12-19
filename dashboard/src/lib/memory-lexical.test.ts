// Run: pnpm test
// BM25 sparse vectors for hybrid recall.
import assert from "node:assert/strict";
import { coverage, documentVector, fold, isForeign, queryVector, termIndex, terms, termStats } from "./memory-lexical";

// Folding ignores case and Turkish diacritics, including both dotted and dotless i.
{
  assert.equal(fold("Sünni Müslüman"), "sunni musluman");
  assert.equal(fold("İstanbul ıstanbul ISTANBUL"), "istanbul istanbul istanbul");
  assert.equal(fold("Şişli Çağrı Göğüs"), "sisli cagri gogus");
}

// Inflections meet at one stem; stopwords and punctuation drop out.
{
  assert.deepEqual(terms("Where is Alex living?"), terms("Alex lives"));
  assert.deepEqual(terms("What's the daughter's name?"), ["daughter", "name"]);
  assert.deepEqual(terms("Alex'in kızının adı ne?"), ["alex", "kizinin", "adi"]);
  // Numbers and short codes are kept verbatim.
  assert.deepEqual(terms("e5 model 2025 v1"), ["e5", "model", "2025", "v1"]);
}

// Vectors are sorted, unique, and depend only on their own text.
{
  const v = documentVector("Deploy, deploy, deploy. Acme deploys Convex.");
  assert.equal(new Set(v.indices).size, v.indices.length);
  assert.deepEqual(v.indices, [...v.indices].sort((a, b) => a - b));
  assert.deepEqual(documentVector("Acme deploys Convex."), documentVector("Acme deploys Convex."));
  const deploy = v.values[v.indices.indexOf(termIndex("deploi"))]!;
  const convex = v.values[v.indices.indexOf(termIndex("convex"))]!;
  assert.ok(deploy > convex, "a repeated term weighs more");
  assert.ok(deploy < 2.2, "but term frequency saturates (k1 = 1.2)");
}

// A long chunk's terms weigh less than the same terms in a short one.
{
  const short = documentVector("Kufstein trip.");
  const long = documentVector(`Kufstein trip. ${"Other unrelated words fill this section. ".repeat(20)}`);
  const at = (v: { indices: number[]; values: number[] }) => v.values[v.indices.indexOf(termIndex("kufstein"))]!;
  assert.ok(at(short) > at(long));
}

// Queries weigh each distinct term once; empty text gives an empty vector.
{
  const q = queryVector("Kufstein Kufstein trip");
  assert.deepEqual(q.values, [1, 1]);
  assert.deepEqual(queryVector("what is the"), { indices: [], values: [] });
}

// Coverage weighs rare words; a word in every memory says almost nothing.
{
  const stats = termStats(["Alex uses DocuSeal on port 3000.", "Alex likes tea.", "Alex lives in Lisbon.", "Alex builds Acme."]);
  const q = terms("Which port does DocuSeal use for Alex?");
  assert.ok(coverage(q, "DocuSeal now uses port 3010.", stats) > 0.8);
  assert.ok(coverage(q, "Alex likes tea.", stats) < 0.2);
  assert.equal(coverage([], "anything", stats), 0);
  // Unknown words carry the most weight, so an unrelated memory can't cover them.
  assert.ok(coverage(terms("Alex futbol takımı"), "Alex likes tea.", stats) < 0.2);
}

// A question is foreign when most of its words never occur in the vault.
{
  const stats = termStats(["Alex's daughter is Mia.", "Globex was called Hooli."]);
  assert.equal(isForeign(terms("Alex'in kızının adı ne?"), stats), true);
  assert.equal(isForeign(terms("What is Alex's daughter called?"), stats), false);
  assert.equal(isForeign([], stats), false);
}

console.log("memory-lexical: ok");
