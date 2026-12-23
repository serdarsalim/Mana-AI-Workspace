// What counts as proof for a quote on the Goals page. The quotes are in
// dashboard/client/src/components/goals/goals-quotes.ts, the proof beside them
// in goals-quotes-evidence.json. The offline test and `pnpm quotes:check` judge
// by the rules here, so a quote can't pass one and fail the other.

export type QuoteBook = "bukhari" | "bukhari-chapter" | "muslim" | "abudawud" | "tirmidhi" | "nasai" | "ibnmajah" | "malik" | "adab";

export interface QuoteCite {
  book: QuoteBook;
  /** The number under which the source has it. For a Bukhari chapter heading, the hadith the heading leads to. */
  number: number;
  /** Muslim only: the number in Abd al-Baqi's edition, the one people look up. `number` is the source's running count. */
  standard?: string;
  /** The verdicts as the source words them. Bukhari and Muslim need none. */
  grades?: { by: string; grade: string }[];
  /** The words the English was made from, as they stand in the source. */
  arabic: string;
}

export type QuoteEvidence =
  /** `part` is the Arabic of a line inside a longer verse, and `text` the same line in English. */
  | { kind: "quran"; text: string; surah: number; first: number; last: number; part?: string }
  | { kind: "prophet"; text: string; cites: QuoteCite[] }
  | { kind: "companion"; text: string; by: string; cites: QuoteCite[] };

const BOOK_NAMES: Record<QuoteBook, string> = {
  bukhari: "Bukhari", "bukhari-chapter": "Bukhari", muslim: "Muslim", abudawud: "Abu Dawud", tirmidhi: "Tirmidhi",
  nasai: "Nasa'i", ibnmajah: "Ibn Majah", malik: "Muwatta", adab: "al-Adab al-Mufrad",
};
const HONOURS = ["رضي الله عنه", "رضي الله عنها", "رضي الله عنهما"];

/** Arabic without its vowel signs and pause marks, to count or compare the letters. */
export const plainArabic = (s: string): string =>
  s.replace(/[\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06ed]/g, "").replace(/\s+/g, " ").trim();

/** The marks where a reader may stop inside a verse. Tanzil has each as a word of its own. */
const PAUSES = ["\u06d6", "\u06d7", "\u06da"];

/** Why this line can't stand without the rest of its verse, or null when it can. */
export function partProblem(line: { text: string; ar: string }, verse: { text: string; ar: string }): string | null {
  const words = verse.ar.split(" "), part = line.ar.split(" ");
  const start = words.findIndex((_, i) => part.every((word, k) => words[i + k] === word));
  if (start < 0) return "the Arabic is not in the verse";
  const at = verse.text.indexOf(line.text);
  if (at < 0) return "the English is not in the verse";
  const before = verse.text.slice(0, at), after = verse.text.slice(at + line.text.length);
  // Somebody's words begin where the quotation mark opens; the Arabic marks no pause there.
  const speech = /["']$/.test(before);
  if (start > 0 && !speech && !PAUSES.includes(words[start - 1]!)) return "it starts where the verse has no pause";
  if (before && !speech && !/[.;] $/.test(before)) return "the English starts inside a sentence";
  const next = words[start + part.length];
  if (next && !PAUSES.includes(next)) return "it ends where the verse has no pause";
  if (after && !/[.]$/.test(line.text) && !/^[;.]/.test(after)) return "the English ends inside a sentence";
  return null;
}

/** The verse, or the line of it, as the page shows it, from Tanzil's own files (`parseTanzilText` of each). */
export function verseFrom(e: { text?: string; surah: number; first: number; last: number; part?: string }, arabic: Map<string, string>, english: Map<string, string>): { text: string; ar: string; source: string } {
  const basmala = plainArabic(arabic.get("1:1")!).split(" ");
  const ar: string[] = [], text: string[] = [];
  for (let ayah = e.first; ayah <= e.last; ayah++) {
    const id = `${e.surah}:${ayah}`;
    const verse = arabic.get(id), meaning = english.get(id);
    if (!verse || !meaning) throw new Error(`no ayah ${id}`);
    const words = verse.split(" ");
    // Tanzil opens each surah's first ayah with the basmala, except in
    // al-Fatiha, where it is the ayah, and at-Tawbah, which has none. Two
    // surahs spell it with other marks, so the letters are compared.
    const opened = ayah === 1 && e.surah !== 1 && e.surah !== 9;
    if (opened && plainArabic(words.slice(0, 4).join(" ")) !== basmala.join(" ")) throw new Error(`no basmala to take off ${id}`);
    ar.push(opened ? words.slice(4).join(" ") : verse);
    text.push(meaning.replace(/[[\]]/g, "").trim());
  }
  const verse = { text: text.join(" "), ar: ar.join(" "), source: `Quran ${e.surah}:${e.first}${e.last > e.first ? `-${e.last}` : ""}` };
  if (e.part === undefined) return verse;
  const line = { text: e.text ?? "", ar: e.part, source: `from ${verse.source}` };
  const problem = partProblem(line, verse);
  if (problem) throw new Error(`${line.source}: ${problem}`);
  return line;
}

/** Whether the line under the quote names the right person and the right books. */
export function sourceFits(e: Exclude<QuoteEvidence, { kind: "quran" }>, source: string): boolean {
  const books = `(${[...new Set(e.cites.map(c => BOOK_NAMES[c.book]))].join(" & ")})`;
  return e.kind === "prophet" ? source === `Muhammad ﷺ ${books}` : HONOURS.some(h => source === `${e.by} ${h} ${books}`);
}

const WEAK = /da'?if|munkar|shadh|mawdu|batil|malool|mursal|maqtu|ضعيف|منكر|شاذ|موضوع|باطل|معلول|مرسل|مقطوع/i;
const SOUND = /sahih|hasan|صحيح|حسن/i;

/** Why this cite is no proof, or null when it is. */
export function gradeProblem(kind: "prophet" | "companion", cite: Pick<QuoteCite, "book" | "grades">): string | null {
  if (cite.book === "bukhari" || cite.book === "muslim") return null;
  // A heading has no chain. Only a companion's words may rest on one.
  if (cite.book === "bukhari-chapter") return kind === "companion" ? null : "a chapter heading is no proof for the Prophet's words";
  const grades = cite.grades ?? [];
  const weak = grades.find(g => WEAK.test(g.grade));
  if (weak) return `${weak.by} says ${weak.grade}`;
  const sound = grades.filter(g => SOUND.test(g.grade)).length;
  // The Muwatta and al-Adab al-Mufrad have one grader each in the sources.
  const single = cite.book === "malik" || cite.book === "adab";
  if (single && kind === "prophet") return "one scholar's verdict is not enough for the Prophet's words";
  const needed = single ? 1 : 2;
  return sound < needed ? `${sound} sound verdicts, needs ${needed}` : null;
}
