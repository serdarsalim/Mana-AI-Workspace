export interface PublisherReferenceMatch {
  start: number;
  end: number;
}

interface WordToken extends PublisherReferenceMatch {
  value: string;
}

const words = (text: string): WordToken[] => Array.from(text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu), (m) => ({
  value: m[0].toLowerCase(),
  start: m.index,
  end: m.index + m[0].length,
}));

const exact = (body: string, phrase: string): PublisherReferenceMatch | null => {
  const start = body.toLowerCase().indexOf(phrase.toLowerCase());
  return start < 0 ? null : { start, end: start + phrase.length };
};

/**
 * Resolve a short phrase from a Publisher review back to the draft.
 *
 * Exact matches win. A word-token fallback tolerates curly punctuation and
 * review shorthand such as a colon being written as a full stop. An ellipsis
 * means "match this visible part", so a review can quote a compact prefix
 * without repeating a whole paragraph.
 */
export function findPublisherReference(body: string, rawReference: string): PublisherReferenceMatch | null {
  if (!body.trim()) return null;
  const reference = rawReference.trim().replace(/^\s*["“]|["”]\s*$/g, "");
  if (reference.length < 4) return null;

  const pieces = reference
    .split(/(?:\.{3}|…)/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 4)
    .sort((a, b) => b.length - a.length);

  for (const piece of pieces.length ? pieces : [reference]) {
    const direct = exact(body, piece);
    if (direct) return direct;

    const needle = words(piece);
    if (needle.length < 2) continue;
    const haystack = words(body);
    for (let i = 0; i <= haystack.length - needle.length; i++) {
      let matches = true;
      for (let j = 0; j < needle.length; j++) {
        if (haystack[i + j]?.value !== needle[j]?.value) {
          matches = false;
          break;
        }
      }
      const first = haystack[i];
      const last = haystack[i + needle.length - 1];
      if (matches && first && last) return { start: first.start, end: last.end };
    }
  }
  return null;
}
