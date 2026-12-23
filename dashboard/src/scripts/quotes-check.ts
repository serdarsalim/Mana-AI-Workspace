// Reads every source of the Goals page's quotes again and checks that the proof
// in goals-quotes-evidence.json stands: a verse against Tanzil's two files in
// this repo, every other quote against the hadith book it cites. The Arabic must
// be in the source under the number given, with the verdicts the source gives,
// and those must pass the rules in lib/quote-evidence.ts. The offline half also
// runs with the tests (goals-quotes.test.ts).
//
//   pnpm quotes:check      reads the internet for about a minute, writes nothing
import { readFileSync } from "node:fs";
import path from "node:path";
import { QUOTES } from "../../client/src/components/goals/goals-quotes";
import { gradeProblem, sourceFits, verseFrom, type QuoteCite, type QuoteEvidence } from "../lib/quote-evidence";
import { parseTanzilText } from "../lib/quran-meta";

const HADITH_API = "https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions";
// Two books the API lacks, as plain text from OpenITI: al-Adab al-Mufrad with
// al-Albani's verdict under each report, and Bukhari with its chapter headings.
const OPEN_ITI = "https://raw.githubusercontent.com/OpenITI/0275AH/master/data/0256Bukhari";
const ADAB = `${OPEN_ITI}/0256Bukhari.AdabMufrad/0256Bukhari.AdabMufrad.Shamela0012991-ara1`;
const BUKHARI = `${OPEN_ITI}/0256Bukhari.Sahih/0256Bukhari.Sahih.Shamela0001681-ara1`;

const root = path.join(import.meta.dirname, "../..");
const read = (file: string): string => readFileSync(path.join(root, file), "utf8");
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

async function load(url: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      if (attempt === 3) throw new Error(`${url}: ${err instanceof Error ? err.message : err}`);
      await new Promise(r => setTimeout(r, attempt * 1000));
    }
  }
}

// OpenITI's plain text: `~~` carries a line on, `### |` opens a heading or a
// numbered report, and page and milestone marks stand in the middle of sentences.
const openIti = (raw: string): string =>
  raw.split("#META#Header#End#")[1]!.replace(/#? ?PageV\d+P\d+/g, " ").replace(/ms\d+/g, "").replace(/\n~~/g, " ");
const prose = (s: string): string => oneLine(s.replace(/#+ ?\|?/g, " "));

interface Report { text: string; grades?: { by: string; grade: string }[]; standard?: string }

function adabReports(raw: string): Map<number, Report> {
  const reports = new Map<number, Report>();
  for (const part of openIti(raw).split(/\n### \| (?=\d+ - )/).slice(1)) {
    const [report = "", verdict = ""] = part.split(/\n### \| \[قال الشيخ الألباني\] :/);
    const grade = prose(verdict.split("\n### ")[0]!);
    reports.set(parseInt(part, 10), { text: prose(report), grades: [{ by: "Al-Albani", grade }] });
  }
  return reports;
}

/** Under each number, everything from the end of the report before it: the headings that lead to it, then the report. */
function bukhariChapters(raw: string): Map<number, Report> {
  const chapters = new Map<number, Report>();
  const parts = openIti(raw).split(/\n### \| (?=\d+ -)/);
  for (let i = 1; i < parts.length; i++) chapters.set(parseInt(parts[i]!, 10), { text: prose(`${parts[i - 1]} ${parts[i]}`) });
  return chapters;
}

async function apiReport(cite: QuoteCite): Promise<Report> {
  const { hadiths } = JSON.parse(await load(`${HADITH_API}/ara-${cite.book}/${cite.number}.json`)) as
    { hadiths: { hadithnumber: number; arabicnumber: string | number; text: string; grades: { name: string; grade: string }[] }[] };
  const hadith = hadiths.find(h => Number(h.hadithnumber) === cite.number);
  if (!hadith) throw new Error("the number is not in the book");
  return { text: oneLine(hadith.text), grades: hadith.grades.map(g => ({ by: g.name, grade: g.grade })), standard: String(hadith.arabicnumber) };
}

// "Haddathana", "akhbarana", "sami'tu": how a chain of narrators opens.
const CHAIN = /حدثنا|حدثني|أخبرنا|أخبرني|سمعت/;
const letters = (s: string): string => s.replace(/[\u064b-\u0652\u0670]/g, "");

const evidence = JSON.parse(read("client/src/components/goals/goals-quotes-evidence.json")) as QuoteEvidence[];
const problems: { i: number; why: string }[] = [];
const wrong = (i: number, why: string): void => void problems.push({ i, why });
if (QUOTES.length !== evidence.length) wrong(Math.min(QUOTES.length, evidence.length), `${QUOTES.length} quotes, but proof for ${evidence.length}`);

const arabic = parseTanzilText(read("data/quran/quran-uthmani.txt")).ayahs;
const english = parseTanzilText(read("data/quran/en.sahih.txt")).ayahs;
const kinds = { quran: 0, prophet: 0, companion: 0 };
const found = new Map<string, number>();
const cites: { i: number; kind: "prophet" | "companion"; cite: QuoteCite }[] = [];
evidence.forEach((e, i) => {
  const quote = QUOTES[i];
  if (!quote) return;
  kinds[e.kind]++;
  if (e.text !== quote.text) return wrong(i, "the proof in this place is for another quote");
  if (e.kind === "quran") {
    let verse: ReturnType<typeof verseFrom>;
    try { verse = verseFrom(e, arabic, english); } catch (err) { return wrong(i, err instanceof Error ? err.message : String(err)); }
    if (verse.text !== quote.text || verse.ar !== quote.ar || verse.source !== quote.source) wrong(i, "differs from Tanzil's text");
    else found.set("Quran", (found.get("Quran") ?? 0) + 1);
    return;
  }
  if (!sourceFits(e, quote.source)) wrong(i, "the line under it doesn't fit the proof");
  for (const cite of e.cites) cites.push({ i, kind: e.kind, cite });
});

const [adab, chapters] = await Promise.all([load(ADAB).then(adabReports), load(BUKHARI).then(bukhariChapters)]);
async function check({ i, kind, cite }: (typeof cites)[number]): Promise<void> {
  const where = `${cite.book} ${cite.number}`;
  try {
    const report = cite.book === "adab" ? adab.get(cite.number) : cite.book === "bukhari-chapter" ? chapters.get(cite.number) : await apiReport(cite);
    if (!report) return wrong(i, `${where} is not in the book`);
    if (!report.text.includes(cite.arabic)) return wrong(i, `${where} doesn't have the Arabic`);
    if (cite.standard && cite.standard !== report.standard) return wrong(i, `${where} is ${report.standard} in Abd al-Baqi's numbering, not ${cite.standard}`);
    if (cite.grades && JSON.stringify(cite.grades) !== JSON.stringify(report.grades)) return wrong(i, `${where} has other verdicts now: ${JSON.stringify(report.grades)}`);
    if ((cite.book === "bukhari" || cite.book === "muslim") && !CHAIN.test(letters(report.text).split(" ").slice(0, 12).join(" "))) return wrong(i, `${where} opens without a chain`);
    const weak = gradeProblem(kind, cite);
    if (weak) return wrong(i, `${where}: ${weak}`);
    found.set(cite.book, (found.get(cite.book) ?? 0) + 1);
  } catch (err) {
    wrong(i, `${where} could not be read (${err instanceof Error ? err.message : err})`);
  }
}
const queue = [...cites];
await Promise.all(Array.from({ length: 10 }, async () => { for (let next = queue.shift(); next; next = queue.shift()) await check(next); }));

console.log(`${QUOTES.length} quotes: ${kinds.quran} verses, ${kinds.prophet} from the Prophet ﷺ, ${kinds.companion} from companions`);
console.log(`Verses equal to Tanzil's files: ${found.get("Quran") ?? 0} of ${kinds.quran}`);
console.log(`Reports found under their numbers, verdicts holding: ${[...found].filter(([k]) => k !== "Quran").reduce((n, [, v]) => n + v, 0)} of ${cites.length}`);
for (const book of new Set(cites.map(c => c.cite.book))) console.log(`  ${book.padEnd(16)}${found.get(book) ?? 0} of ${cites.filter(c => c.cite.book === book).length}`);
if (problems.length) {
  const line = ({ i, why }: (typeof problems)[number]): string => `${i + 1}. ${QUOTES[i]?.source ?? "?"}: ${why}\n     ${QUOTES[i]?.text ?? evidence[i]?.text}`;
  console.error(`\n${problems.length} problems:\n${problems.sort((a, b) => a.i - b.i).map(line).join("\n")}`);
  process.exit(1);
}
console.log("Every quote has its proof.");
