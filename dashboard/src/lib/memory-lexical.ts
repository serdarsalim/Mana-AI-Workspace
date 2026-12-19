// The keyword half of hybrid recall: BM25 sparse vectors. Pure, so it is
// unit-tested (memory-lexical.test.ts).
//
// A stored vector holds only the term-frequency part of BM25. Qdrant applies
// IDF at query time (the sparse vector's "idf" modifier), so a chunk's vector
// depends on its own text alone: adding a file never re-weights what is
// already stored, and rare words ("Kufstein") outrank common ones (the owner's name)
// without the hand-kept common-term list the old keyword gate needed.
import { stemmer } from "stemmer";

const K1 = 1.2;
const B = 0.75;
// Typical chunk length in kept tokens (~500-byte sections after stopwords).
// Fixed instead of measured, so vectors never depend on the rest of the index.
const AVG_TOKENS = 45;

const STOPWORDS = new Set([
  // English
  "a", "about", "after", "all", "also", "am", "an", "and", "any", "are", "as", "at", "be", "been", "before", "being", "but", "by",
  "can", "could", "did", "do", "does", "doing", "done", "for", "from", "had", "has", "have", "he", "her", "here", "him", "his",
  "how", "i", "if", "in", "into", "is", "it", "its", "just", "me", "more", "my", "no", "not", "now", "of", "on", "or", "our",
  "out", "over", "own", "same", "she", "should", "so", "some", "than", "that", "the", "their", "them", "then", "there", "these",
  "they", "this", "those", "to", "too", "up", "us", "very", "was", "we", "were", "what", "when", "where", "which", "while", "who",
  "whom", "why", "will", "with", "would", "you", "your", "s", "t", "re", "ve", "ll", "d", "m",
  // Turkish, after folding (ı → i, ş → s, ...)
  "ve", "veya", "bir", "bu", "su", "o", "ne", "mi", "mu", "da", "de", "ile", "icin", "gibi", "ama", "cok", "daha", "en", "olarak",
  "olan", "var", "yok", "nedir", "nasil", "hangi", "kim", "nerede", "neden", "ki", "ben", "sen", "biz", "siz", "onlar", "ise",
]);

/** Lowercase and strip diacritics: "Sünni" → "sunni", "İstanbul"/"ıstanbul" → "istanbul". */
export function fold(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "").replace(/ı/g, "i").normalize("NFC");
}

/** Folded, stopword-free, Porter-stemmed terms in text order. */
export function terms(text: string): string[] {
  const out: string[] = [];
  for (const word of fold(text).split(/[^\p{L}\p{N}]+/u)) {
    if (!word || STOPWORDS.has(word)) continue;
    // Stemming numbers and codes only damages them ("2025", "e5").
    out.push(/^[a-z]{3,}$/.test(word) ? stemmer(word) : word);
  }
  return out;
}

// FNV-1a: a stable 32-bit index per term. Collisions just merge two rare
// terms' weights; at this vault's size they are vanishingly rare.
export function termIndex(term: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < term.length; i++) {
    h ^= term.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export interface SparseVector { indices: number[]; values: number[] }

function toSparse(weights: Map<number, number>): SparseVector {
  const entries = [...weights].sort((a, b) => a[0] - b[0]);
  return { indices: entries.map(e => e[0]), values: entries.map(e => e[1]) };
}

/** Stored side: BM25 term-frequency weight per term, length-normalised. */
export function documentVector(text: string): SparseVector {
  const all = terms(text);
  const tf = new Map<number, number>();
  for (const t of all) { const i = termIndex(t); tf.set(i, (tf.get(i) || 0) + 1); }
  const norm = K1 * (1 - B + B * all.length / AVG_TOKENS);
  for (const [i, n] of tf) tf.set(i, (n * (K1 + 1)) / (n + norm));
  return toSparse(tf);
}

/** Query side: each distinct term once; Qdrant multiplies in its IDF. */
export function queryVector(text: string): SparseVector {
  return toSparse(new Map(terms(text).map(t => [termIndex(t), 1])));
}

// ── keyword evidence for the recall gate ─────────────────────────────────────
// e5 cosines bunch together (0.75-0.9 for related and unrelated alike), so a
// cosine floor alone can't tell "nothing relevant" from a moderate match.
// A moderate match also needs the question's rare words: coverage is the
// share of the question's IDF mass a memory contains, so the owner's name (in most
// memories) counts for little and "DocuSeal" for a lot.

export interface TermStats { docs: number; df: Map<string, number> }

export function termStats(texts: Iterable<string>): TermStats {
  const df = new Map<string, number>();
  let docs = 0;
  for (const text of texts) {
    docs++;
    for (const t of new Set(terms(text))) df.set(t, (df.get(t) || 0) + 1);
  }
  return { docs, df };
}

/** BM25 inverse document frequency. */
export function idf(term: string, stats: TermStats): number {
  const n = stats.df.get(term) || 0;
  return Math.log(1 + (stats.docs - n + 0.5) / (n + 0.5));
}

/** Share (0-1) of the question's IDF mass whose terms appear in text. */
export function coverage(queryTerms: string[], text: string, stats: TermStats): number {
  const unique = [...new Set(queryTerms)];
  const total = unique.reduce((s, t) => s + idf(t, stats), 0);
  if (!total) return 0;
  const have = new Set(terms(text));
  return unique.filter(t => have.has(t)).reduce((s, t) => s + idf(t, stats), 0) / total;
}

/**
 * Most of the question's words never occur in the vault: it is asked in
 * another language (the vault is English). Such questions can't show
 * keyword evidence, and e5 scores cross-language matches lower.
 */
export function isForeign(queryTerms: string[], stats: TermStats): boolean {
  const unique = [...new Set(queryTerms)];
  return unique.length > 0 && unique.filter(t => !stats.df.has(t)).length / unique.length >= 0.5;
}
