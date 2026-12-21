// Recite to find: which ayah do these recited words come from? The words are
// what Tarteel's Quran-trained Whisper heard (tools/quran/README.md), which
// is close but rarely exact: it drops or doubles a letter, spells a hamza or
// a long vowel its own way, and mishears a word in a slow recital. So the
// match is on letters, not words: both sides lose their diacritics and the
// spellings Uthmani script and Whisper disagree on, lose their spaces, and
// the recited letters are fitted anywhere inside an ayah and across the
// following ayahs in the same surah at the
// fewest letter edits. A trigram index picks the candidates first, so a
// search reads a few dozen ayahs, not 6,236.

import type { QuranFind as FindResult } from "../types";

/** Letters only: no harakat, Quranic marks or tatweel; one alef, ya, ha and waw. */
export function normalizeArabic(text: string): string {
  return text
    .replace(/[ؐ-ًؚ-ٰٟۖ-ۭـ]/g, "")
    .replace(/[آأإٱٲٳ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    // A lone hamza is written, dropped or carried on a letter by turns.
    .replace(/ء/g, "")
    .replace(/[^ا-ي]/g, "");
}

const BASMALA = normalizeArabic("بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ");
/** Fewer letters than this is a word or two, which too many ayahs share to say which. */
export const MIN_LETTERS = 8;
/** Below this share of letters right, it heard something else. */
export const MIN_SCORE = 0.6;
/** Ayahs within this of the best all stay in the running: a near-tie is his to pick. */
export const TIE = 0.06;
/** A pick list longer than this is no help. */
export const MAX_CHOICES = 4;

/** After a bismillah, how far behind the best a surah's first ayah may score and still win. */
export const OPENING_EDGE = 0.15;
/** Following along: the ayahs past where he is that the words may reach. */
export const FOLLOW_AHEAD = 4;
/** Following along: how many ayahs back he may go, to repeat one or start it over. */
export const FOLLOW_BACK = 2;
/** A step back needs this share of letters right: going back on a mishearing loses his place. */
export const FOLLOW_BACK_SCORE = 0.65;
/** Following along needs fewer letters right: the place is known, only the step is asked. */
export const FOLLOW_MIN_SCORE = 0.5;

export type { QuranFind as FindResult } from "../types";

interface Entry { surah: number; ayah: number; text: string }

export class AyahFinder {
  private entries: Entry[] = [];
  private index = new Map<string, number[]>();

  /** `arabic` maps "surah:ayah" to Tanzil's text, in mushaf order. */
  constructor(arabic: Map<string, string>) {
    for (const [key, raw] of arabic) {
      const [surah, ayah] = key.split(":").map(Number) as [number, number];
      let text = normalizeArabic(raw);
      // Tanzil's first ayah carries the bismillah that opens the surah; it
      // isn't that ayah's words, and would match 112 ayahs at once.
      if (ayah === 1 && surah !== 1 && text.startsWith(BASMALA)) text = text.slice(BASMALA.length);
      this.entries.push({ surah, ayah, text });
    }
    this.entries.forEach((e, i) => {
      for (const g of trigrams(e.text)) {
        const list = this.index.get(g);
        if (list) { if (list[list.length - 1] !== i) list.push(i); } else this.index.set(g, [i]);
      }
    });
  }

  /** The ayah(s) these words come from. `near` orders a tie: the reading spot first. */
  find(heard: string, near?: { surah: number; ayah: number }): FindResult {
    const q = normalizeArabic(heard);
    const full = this.match(q, near);
    // He often opens with the bismillah, which the surah's first ayah doesn't
    // hold (see the constructor). Without it is tried too; it wins only on a
    // better score, so Al-Fatiha, whose first ayah is the bismillah, keeps it.
    const rest = afterBasmala(q);
    if (rest === null || rest.length < MIN_LETTERS) return full;
    const bare = this.match(rest, near, true);
    return (bare.matches[0]?.score ?? -1) > (full.matches[0]?.score ?? -1) ? bare : full;
  }

  /** `opening`: a bismillah came first, so a surah's first ayah wins anything close to it. */
  private match(q: string, near?: { surah: number; ayah: number }, opening = false): FindResult {
    if (q.length < MIN_LETTERS) return { status: "short", matches: [] };
    // Each window has enough letters after its first ayah to fit a take
    // starting near the end of that ayah, including room for missed letters.
    const budget = q.length + Math.ceil(q.length * (1 - MIN_SCORE));
    const hits = new Uint16Array(this.entries.length);
    for (const g of trigrams(q)) for (const i of this.index.get(g) ?? []) hits[i]!++;
    const order = this.entries.map((e, i) => {
      let end = i + 1, letters = 0, shared = hits[i]!;
      while (letters < budget && this.entries[end]?.surah === e.surah) {
        letters += this.entries[end]!.text.length;
        shared += hits[end++]!;
      }
      return { i, end, shared };
    }).filter(w => w.shared > 0).sort((a, b) => b.shared - a.shared).slice(0, 60);
    // Anchor the match where the take began. For a fit across just two ayahs,
    // keep the existing preference for the second if it carries most of a
    // fragment that didn't begin at the first ayah's opening.
    const best = new Map<number, number>();
    for (const w of order) {
      const ayahs = this.entries.slice(w.i, w.end);
      const { cost, start, end } = fit(q, ayahs.map(e => e.text).join(""));
      let owner = 0, offset = 0;
      while (owner + 1 < ayahs.length && start >= offset + ayahs[owner]!.text.length) offset += ayahs[owner++]!.text.length;
      const boundary = offset + ayahs[owner]!.text.length;
      const next = ayahs[owner + 1];
      if (next && start - offset > 1 && end <= boundary + next.text.length && end - boundary > boundary - start) owner++;
      const score = 1 - cost / q.length;
      const index = w.i + owner;
      if (score > (best.get(index) ?? -1)) best.set(index, score);
    }
    const ranked = [...best].map(([i, score]) => ({ surah: this.entries[i]!.surah, ayah: this.entries[i]!.ayah, score: Math.round(score * 100) / 100 }))
      .sort((a, b) => b.score - a.score || distance(a, near) - distance(b, near));
    const top = ranked[0];
    const first = opening ? ranked.find(m => m.ayah === 1) : undefined;
    if (first && top && first.score >= Math.max(top.score - OPENING_EDGE, MIN_SCORE - OPENING_EDGE)) return { status: "found", matches: [first] };
    if (!top || top.score < MIN_SCORE) return { status: "none", matches: [] };
    // A near-tie with the ayah next door is the same place: the better one stands.
    const close = ranked.filter(m => m.score >= top.score - TIE)
      .filter((m, i, all) => !all.slice(0, i).some(o => o.surah === m.surah && Math.abs(o.ayah - m.ayah) === 1));
    if (close.length === 1) return { status: "found", matches: [top] };
    // A tie lists the ones nearest his reading first: a phrase the Quran
    // repeats is most likely the one in the surah he's in.
    const shown = close.sort((a, b) => distance(a, near) - distance(b, near) || b.score - a.score).slice(0, MAX_CHOICES);
    return { status: "choose", matches: shown };
  }
  /** Following along from `at`: the ayah the words he just said end in.
   *  Only `at`, the few after it and the two before it are in the running.
   *  Back needs a clear hearing (he repeats an ayah or starts it over); a
   *  match equally good here and earlier (a refrain) stays here. */
  follow(heard: string, at: { surah: number; ayah: number }): FindResult {
    const q = normalizeArabic(heard);
    if (q.length < 6) return { status: "short", matches: [] };
    const cur = this.entries.findIndex(e => e.surah === at.surah && e.ayah === at.ayah);
    if (cur < 0) return { status: "none", matches: [] };
    const from = Math.max(0, cur - FOLLOW_BACK), to = Math.min(this.entries.length, cur + FOLLOW_AHEAD + 1);
    let t = "";
    const ends: number[] = [];
    for (let i = from; i < to; i++) {
      const e = this.entries[i]!;
      // Into a new surah he says the bismillah before its first ayah.
      if (i > from && e.ayah === 1 && e.surah !== 9) t += BASMALA;
      t += e.text;
      ends.push(t.length);
    }
    const { cost, start, end } = fit(q, t, ends[cur - from]);
    const score = 1 - cost / q.length;
    if (score < FOLLOW_MIN_SCORE) return { status: "none", matches: [] };
    // Where the words end, a few letters back, so a stray sound doesn't step him on early.
    const pos = Math.max(0, end - 3);
    let k = from + Math.max(0, ends.findIndex(x => x > pos));
    if (k < cur && (score < FOLLOW_BACK_SCORE || q.length < 10)) k = cur;
    // A step needs the way in: the words cross into that ayah or start at its
    // first letter. A misheard stretch that fits the middle of a later ayah
    // is a guess, so he stays.
    const opens = k === from ? 0 : ends[k - from - 1]!;
    if (k > cur && start >= opens + 3) k = cur;
    const e = this.entries[k]!;
    return { status: "found", matches: [{ surah: e.surah, ayah: e.ayah, score: Math.round(score * 100) / 100 }] };
  }
}

/** The words after an opening bismillah, or null when it doesn't open with one.
 *  Heard loosely: the model drops or bends a letter or two of it. */
function afterBasmala(q: string): string | null {
  if (editDistance(BASMALA.slice(0, 7), q.slice(0, 7)) > 1) return null;
  let best = Infinity, cut = 0;
  for (let j = 7; j <= Math.min(q.length, BASMALA.length + 6); j++) {
    const d = editDistance(BASMALA, q.slice(0, j));
    if (d < best) { best = d; cut = j; }
  }
  return best <= BASMALA.length / 2 ? q.slice(cut) : null;
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

function trigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + 3 <= s.length; i++) out.add(s.slice(i, i + 3));
  return out;
}

/** How far apart two ayahs are in the mushaf, roughly: a surah counts as 1000 ayahs. */
function distance(a: { surah: number; ayah: number }, near?: { surah: number; ayah: number }): number {
  if (!near) return 0;
  return Math.abs((a.surah - near.surah) * 1000 + a.ayah - near.ayah);
}

/** The fewest letter edits that turn `q` into some stretch of `t`, and where that stretch starts and ends.
 *  Equally good stretches go to the first, or with `prefer` to the one ending nearest it. */
export function fit(q: string, t: string, prefer?: number): { cost: number; start: number; end: number } {
  const m = t.length;
  let cost = new Int32Array(m + 1), from = new Int32Array(m + 1);
  // The stretch may start anywhere in t at no cost.
  for (let j = 0; j <= m; j++) from[j] = j;
  for (let i = 1; i <= q.length; i++) {
    const nextCost = new Int32Array(m + 1), nextFrom = new Int32Array(m + 1);
    nextCost[0] = i; nextFrom[0] = 0;
    for (let j = 1; j <= m; j++) {
      const sub = cost[j - 1]! + (q[i - 1] === t[j - 1] ? 0 : 1);
      const del = cost[j]! + 1;
      const ins = nextCost[j - 1]! + 1;
      if (sub <= del && sub <= ins) { nextCost[j] = sub; nextFrom[j] = from[j - 1]!; }
      else if (del <= ins) { nextCost[j] = del; nextFrom[j] = from[j]!; }
      else { nextCost[j] = ins; nextFrom[j] = nextFrom[j - 1]!; }
    }
    cost = nextCost; from = nextFrom;
  }
  let bestJ = 0;
  for (let j = 1; j <= m; j++) {
    if (cost[j]! < cost[bestJ]! || (prefer !== undefined && cost[j] === cost[bestJ] && Math.abs(j - prefer) < Math.abs(bestJ - prefer))) bestJ = j;
  }
  return { cost: cost[bestJ]!, start: from[bestJ]!, end: bestJ };
}
