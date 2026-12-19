// The surah table from Tanzil's quran-data.js, kept free of server-only imports
// so the client's Quran search test can use it in the website build too.
import type { QuranSurahMeta } from "../types";

// quran-data.js is a script (`QuranData.Sura = [[start, ayas, order, rukus,
// name, tname, ename, type], ...]`); read its rows as data instead of running it.
const STRING = String.raw`(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")`;
const SURA_ROW = new RegExp(String.raw`^\s*\[\s*\d+\s*,\s*(\d+)\s*,\s*\d+\s*,\s*\d+\s*,\s*${STRING}\s*,\s*${STRING}\s*,\s*${STRING}\s*,\s*'(Meccan|Medinan)'\s*\]`);
export function parseSurahMeta(js: string): QuranSurahMeta[] {
  const start = js.indexOf("QuranData.Sura = [");
  const end = js.indexOf("];", start);
  if (start < 0 || end < 0) throw new Error("quran-data.js has no Sura table");
  const surahs: QuranSurahMeta[] = [];
  for (const line of js.slice(start, end).split(/\r?\n/)) {
    const m = SURA_ROW.exec(line);
    if (!m) continue;
    const str = (a?: string, b?: string) => (a ?? b ?? "").replace(/\\(.)/g, "$1");
    surahs.push({ n: surahs.length + 1, ayahs: Number(m[1]), arabic: str(m[2], m[3]), name: str(m[4], m[5]), english: str(m[6], m[7]), type: m[8] as "Meccan" | "Medinan" });
  }
  return surahs;
}
