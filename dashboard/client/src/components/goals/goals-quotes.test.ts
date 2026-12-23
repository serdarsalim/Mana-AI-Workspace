// Run with pnpm exec unrun client/src/components/goals/goals-quotes.test.ts from dashboard/.
// The half of the proof that needs no internet; `pnpm quotes:check` reads the hadith books too.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gradeProblem, partProblem, plainArabic, sourceFits, verseFrom, type QuoteCite, type QuoteEvidence } from "../../../../src/lib/quote-evidence";
import { parseTanzilText } from "../../../../src/lib/quran-meta";
import { QUOTES } from "./goals-quotes";

const read = (file: string): string => readFileSync(new URL(file, import.meta.url), "utf8");
const evidence = JSON.parse(read("./goals-quotes-evidence.json")) as QuoteEvidence[];
const arabic = parseTanzilText(read("../../../../data/quran/quran-uthmani.txt")).ayahs;
const english = parseTanzilText(read("../../../../data/quran/en.sahih.txt")).ayahs;
const reports = evidence.flatMap((e, i) => (e.kind === "quran" ? [] : [{ e, i, quote: QUOTES[i]! }]));

test("444 quotes, each with its own proof in the same place", () => {
  assert.equal(QUOTES.length, 444);
  assert.deepEqual(evidence.map(e => e.text), QUOTES.map(q => q.text));
  const count = (kind: string): number => evidence.filter(e => e.kind === kind).length;
  assert.deepEqual([count("quran"), count("prophet"), count("companion")], [195, 185, 64]);
});

test("a verse is letter for letter from the Quran files, whole or a line that says it is one", () => {
  evidence.forEach((e, i) => {
    if (e.kind !== "quran") return assert.equal(QUOTES[i]!.ar, undefined, `${QUOTES[i]!.source} is no verse but has an ayah`);
    assert.ok(e.last - e.first <= 1, `${QUOTES[i]!.source} is more than two ayahs`);
    assert.deepEqual({ ...QUOTES[i] }, verseFrom(e, arabic, english));
  });
});

test("a line from a longer verse starts and ends where a reader may pause", () => {
  const verse = verseFrom({ surah: 2, first: 216, last: 216 }, arabic, english);
  const words = verse.ar.split(" "), from = words.indexOf("\u06d6") + 1, to = words.length;
  const line = (a: number, b: number): string => words.slice(a, b).join(" ");
  const good = { ar: line(from, to), text: verse.text.slice(verse.text.indexOf("But perhaps")) };
  assert.ok(evidence.some(e => e.kind === "quran" && e.part === good.ar), "it is one of the quotes");
  assert.equal(partProblem(good, verse), null);
  assert.ok(partProblem({ ...good, ar: line(from + 1, to) }, verse), "a word late");
  assert.ok(partProblem({ ...good, ar: line(from, to - 1) }, verse), "a word short");
  assert.ok(partProblem({ ...good, ar: line(from, to).split(" ").reverse().join(" ") }, verse), "another order");
  assert.ok(partProblem({ ...good, text: "perhaps you love a thing" }, verse), "half a sentence");
  assert.ok(partProblem({ ...good, text: "You may hate a thing and it is good for you." }, verse), "other English");
});

test("the first ayah of a surah comes without the basmala, al-Fatiha's with it", () => {
  const first = (surah: number): string => plainArabic(verseFrom({ surah, first: 1, last: 1 }, arabic, english).ar);
  assert.ok(first(1).startsWith("بسم"));
  for (let surah = 2; surah <= 114; surah++) assert.ok(!first(surah).startsWith("بسم ٱلله"), `surah ${surah}`);
});

test("every other quote has a book, a number, the Arabic and verdicts that hold", () => {
  for (const { e, quote } of reports) {
    assert.ok(e.cites.length > 0, quote.text);
    for (const cite of e.cites) {
      assert.ok(Number.isInteger(cite.number) && cite.number > 0, quote.text);
      assert.match(plainArabic(cite.arabic), /[\u0621-\u064a]{2,}/, quote.text);
      assert.equal(gradeProblem(e.kind, cite), null, `${quote.source}: ${quote.text}`);
    }
    assert.ok(sourceFits(e, quote.source), `${quote.source} doesn't fit its proof`);
  }
});

test("weak, disputed and single verdicts are no proof", () => {
  const says = (...grades: string[]): Pick<QuoteCite, "book" | "grades"> => ({ book: "tirmidhi", grades: grades.map(grade => ({ by: "a scholar", grade })) });
  assert.equal(gradeProblem("prophet", says("Sahih", "Isnaad Hasan")), null);
  assert.ok(gradeProblem("prophet", says("Sahih")));
  assert.ok(gradeProblem("prophet", says("Sahih", "Hasan", "Isnaad Daif")));
  assert.ok(gradeProblem("prophet", says("Sahih", "Sahih Isnaad Mursal", "Hasan")));
  assert.ok(gradeProblem("prophet", { book: "bukhari-chapter" }));
  assert.ok(gradeProblem("prophet", { book: "adab", grades: [{ by: "Al-Albani", grade: "صحيح" }] }));
  assert.equal(gradeProblem("companion", { book: "adab", grades: [{ by: "Al-Albani", grade: "صحيح" }] }), null);
  assert.ok(gradeProblem("companion", { book: "adab", grades: [{ by: "Al-Albani", grade: "ضعيف" }] }));
});

test("nothing comes twice", () => {
  assert.equal(new Set(QUOTES.map(q => q.text)).size, QUOTES.length);
  // Two lines of one verse are fine as long as they share no words.
  const verses = evidence.flatMap(e => (e.kind === "quran" ? [{ ...e, ar: verseFrom(e, arabic, english).ar }] : []));
  verses.forEach((a, i) => verses.slice(i + 1).forEach(b => {
    if (a.surah !== b.surah || a.last < b.first || b.last < a.first) return;
    assert.ok(a.part && b.part && !a.ar.includes(b.ar) && !b.ar.includes(a.ar), `${a.surah}:${a.first} comes twice`);
  }));
  const phrases = reports.flatMap(({ e, i }) => e.cites.map(c => ({ i, letters: plainArabic(c.arabic).replace(/[^\u0621-\u064a ]/g, "") })));
  for (const a of phrases) for (const b of phrases) if (a.i !== b.i) assert.ok(!a.letters.includes(b.letters), `${QUOTES[a.i]!.text}\nis also in\n${QUOTES[b.i]!.text}`);
  // The same saying in other words: most of the longer words shared.
  const words = QUOTES.map(q => new Set(q.text.toLowerCase().match(/[a-z']{4,}/g) ?? []));
  words.forEach((a, i) => words.slice(i + 1).forEach((b, k) => {
    const shared = [...a].filter(w => b.has(w)).length;
    assert.ok(shared / (a.size + b.size - shared) < 0.6, `${QUOTES[i]!.text}\nis close to\n${QUOTES[i + 1 + k]!.text}`);
  }));
});

test("short enough for the frame, and no long dashes", () => {
  QUOTES.forEach((quote, i) => {
    assert.ok(quote.text.length <= (evidence[i]!.kind === "quran" ? 150 : 140), `${quote.text.length} characters: ${quote.text}`);
    if (quote.ar) assert.ok(plainArabic(quote.ar).length <= 90, quote.source);
    assert.doesNotMatch(quote.text + quote.source, /[—–]/);
    assert.equal(quote.text, quote.text.trim());
  });
});

test("the kinds are mixed: never three days of one kind, from the last quote to the first too", () => {
  evidence.forEach((e, i) => {
    const next = [evidence[(i + 1) % evidence.length]!.kind, evidence[(i + 2) % evidence.length]!.kind];
    assert.ok(next.some(kind => kind !== e.kind), `three in a row from quote ${i + 1}`);
  });
});
