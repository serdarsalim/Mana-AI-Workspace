// Close matches for a remembered line: passages holding most of the words he
// typed near each other, forgiving spelling, dialect and contractions
// ("we did not have trusted him" finds "We didn't ought to 'ave trusted
// 'em"). Rare words count for more than common ones, so "trusted" decides
// more than "we". Pure functions: the reader builds the word list from the
// book's chapters and turns a hit back into a spot on the page.

export interface Word { text: string; start: number; end: number }
export interface Hit { from: number; to: number; score: number }

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase();

/** Words with their character offsets; apostrophes inside a word drop ("didn't" → "didnt", "'ave" → "ave"). */
export function words(text: string): Word[] {
  const out: Word[] = [];
  const re = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*|['’][\p{L}]+/gu;
  for (const m of text.matchAll(re)) {
    const w = fold(m[0]).replace(/['’]/g, "");
    if (w) out.push({ text: w, start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, row[j]!);
    }
    if (best > max) return false;
    prev = row;
  }
  return prev[b.length]! <= max;
}

/** Whether a word in the book answers a word he typed. */
export function like(typed: string, word: string): boolean {
  if (typed === word) return true;
  if (typed.length >= 3 && word.startsWith(typed)) return true;          // did → didnt
  if (word.length >= 4 && typed.startsWith(word)) return true;           // trusted → trust
  if (typed.length >= 4) return within(typed, word, typed.length >= 7 ? 2 : 1); // have → ave
  return false;
}

/**
 * The best passages in one run of words: windows a little longer than the
 * query where the matched words carry at least half the query's weight.
 * `weight(word)` is how much a query word counts (rarer is heavier).
 */
export function closeMatches(book: Word[], query: string[], weight: (w: string) => number, limit = 8): Hit[] {
  const q = [...new Set(query)];
  if (!q.length || !book.length) return [];
  const total = q.reduce((sum, w) => sum + weight(w), 0);
  // Which query words each distinct book word answers, worked out once.
  const masks = new Map<string, number>();
  const mask = (w: string) => {
    let m = masks.get(w);
    if (m === undefined) { m = 0; q.forEach((t, i) => { if (like(t, w)) m! |= 1 << i; }); masks.set(w, m); }
    return m;
  };
  const span = Math.max(q.length + 4, Math.ceil(q.length * 2));
  const counts = new Array<number>(q.length).fill(0);
  const hits: Hit[] = [];
  const score = () => q.reduce((sum, w, i) => sum + (counts[i]! > 0 ? weight(w) : 0), 0) / total;
  for (let i = 0; i < book.length; i++) {
    const add = mask(book[i]!.text);
    for (let k = 0; k < q.length; k++) if (add & (1 << k)) counts[k]!++;
    const out = i - span;
    if (out >= 0) { const rm = mask(book[out]!.text); for (let k = 0; k < q.length; k++) if (rm & (1 << k)) counts[k]!--; }
    if (!add) continue;
    const s = score();
    if (s < 0.5) continue;
    // Trim the window to the words that matched, so the hit is the passage itself.
    let from = Math.max(0, i - span + 1);
    while (from < i && !mask(book[from]!.text)) from++;
    hits.push({ from, to: i, score: s });
  }
  hits.sort((a, b) => b.score - a.score || (a.to - a.from) - (b.to - b.from));
  const picked: Hit[] = [];
  for (const h of hits) {
    if (picked.some(p => h.from <= p.to + span && h.to >= p.from - span)) continue;
    picked.push(h);
    if (picked.length >= limit) break;
  }
  return picked;
}
