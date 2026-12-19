// The Quran list's search, forgiving about how a surah's name is spelled:
// "baqarah ayah 75", "al baqara 75", "yasin", "imran 3", "ayatul kursi".
// Transliterations differ in articles (Al-, An-, Ash-), doubled letters
// (Aal-i-Imraan), a trailing h (Baqarah) and e/i, o/u (Yaseen, Yasin), so
// names and queries are reduced to one key before they're compared, and one or
// two typos still find the surah. It runs on every keystroke, offline.

export interface SearchSurah { n: number; name: string; english: string; arabic: string; ayahs: number }
export type SearchResult = {
  /** A verse to go to: "2:255", "baqarah 75". */
  ref: { s: number; a: number } | null;
  /** A page to go to: "page 108". */
  page: number | null;
  /** The surahs to list, best first. */
  surahs: SearchSurah[];
};

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase();

const letters = (s: string) => fold(s).replace(/[^a-z]/g, "");
const squeeze = (s: string) => s.replace(/e/g, "i").replace(/o/g, "u").replace(/(.)\1+/g, "$1").replace(/(.)h$/, "$1");
/** A name reduced to the letters that matter: no spaces, doubled letters or final h; e→i, o→u. */
export const nameKey = (s: string): string => squeeze(letters(s));
// The same name without its article, in both spellings: "Al-An'aam" is "alanam"
// and "anam", "An-Naas" is "anas" and "nas". The article goes before doubled
// letters merge, so An-Naas keeps its n.
const ARTICLE = /^(aal|adh|ash|al|an|ar|as|at|ad|az|el|ul)/;
function keys(s: string): string[] {
  const plain = letters(s), raw = squeeze(plain), bare = squeeze(plain.replace(ARTICLE, ""));
  return bare !== raw && bare.length >= 3 ? [raw, bare] : [raw];
}

// Names people use that aren't a surah's name.
const ALIASES: [string, { s: number; a: number }][] = [
  ["ayatul kursi", { s: 2, a: 255 }], ["ayat al kursi", { s: 2, a: 255 }], ["ayatulkursi", { s: 2, a: 255 }], ["kursi", { s: 2, a: 255 }],
  ["throne verse", { s: 2, a: 255 }], ["light verse", { s: 24, a: 35 }], ["ayatun nur", { s: 24, a: 35 }],
];

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length]!;
}

/** How well a query names a surah: 0 for no match, higher is better. */
function score(query: string, surah: SearchSurah): number {
  const qs = keys(query).filter(k => k.length >= 2);
  if (!qs.length) return 0;
  const names = [...keys(surah.name), ...keys(surah.english)];
  let best = 0;
  for (const q of qs) for (const k of names) {
    if (k === q) best = Math.max(best, 4);
    else if (k.startsWith(q)) best = Math.max(best, 3);
    else if (q.length >= 3 && k.includes(q)) best = Math.max(best, 2);
    else if (q.length >= 4) {
      // A typo or two: against the whole name, or its start as long as the query.
      const allowed = q.length >= 7 ? 2 : 1;
      if (Math.min(distance(q, k), distance(q, k.slice(0, q.length))) <= allowed) best = Math.max(best, 1);
    }
  }
  return best;
}

export function searchQuran(input: string, surahs: SearchSurah[]): SearchResult {
  const q = input.trim();
  const none: SearchResult = { ref: null, page: null, surahs };
  if (!q) return none;
  const page = /^(?:p|pg|page)\.?\s*(\d{1,3})$/i.exec(q);
  if (page) return { ref: null, page: Number(page[1]), surahs: [] };
  const numeric = /^(\d{1,3})\s*[:.\s]\s*(\d{1,3})$/.exec(q);
  if (numeric) return { ref: { s: Number(numeric[1]), a: Number(numeric[2]) }, page: null, surahs: surahs.filter(s => s.n === Number(numeric[1])) };
  if (/^\d{1,3}$/.test(q)) return { ref: null, page: null, surahs: surahs.filter(s => s.n === Number(q)) };
  const folded = fold(q).replace(/\s+/g, " ");
  const alias = ALIASES.find(([name]) => folded === name || nameKey(folded) === nameKey(name));
  if (alias) return { ref: alias[1], page: null, surahs: surahs.filter(s => s.n === alias[1].s) };
  if (surahs.some(s => s.arabic.includes(q))) return { ref: null, page: null, surahs: surahs.filter(s => s.arabic.includes(q)) };
  // "surah baqarah ayah 75", "al-baqara:75", "baqarah v75": a name, then a verse number.
  const named = /^(?:surah|surat|sura)?\s*(.*?)[\s:.,]*(?:ayah|ayat|aya|verse|v)?\.?\s*(\d{1,3})$/i.exec(q);
  const name = named ? named[1]! : q.replace(/^(?:surah|surat|sura)\s+/i, "");
  const ranked = surahs.map(s => ({ s, score: score(name, s) })).filter(r => r.score > 0).sort((a, b) => b.score - a.score || a.s.n - b.s.n);
  const list = ranked.map(r => r.s);
  // A verse only when the name points at one surah more clearly than any other.
  const top = ranked[0], clear = top && (ranked.length === 1 || top.score > ranked[1]!.score);
  const ref = named && clear ? { s: top.s.n, a: Number(named[2]) } : null;
  return { ref, page: null, surahs: list };
}
