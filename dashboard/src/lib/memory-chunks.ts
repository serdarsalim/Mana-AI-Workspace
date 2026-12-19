// Section chunker for authored vault markdown. Pure, so it is unit-tested
// (memory-chunks.test.ts) and the index stays a function of the files.
//
// One chunk = the text directly under one heading, prefixed with its heading
// path, so a bullet like "Public name: Bookly" keeps the context that makes
// it findable. Oversized sections split only between paragraphs (or between
// top-level list items when one list is too long), never mid-sentence.
// "Rationale:" and "Authorization:" paragraphs stay glued to the fact they
// justify: on their own they were 18% of the old index and answered nothing.

export interface Chunk {
  /** Heading path, outermost first, e.g. ["Acme", "Decisions"]. */
  path: string[];
  /** Body text only, without the heading path. */
  body: string;
  /** 1-based line of the chunk's first body line in the source file. */
  line: number;
  /** YYYY-MM-DD from the nearest dated heading, if any. */
  date?: string;
}

// Target body size. Recall fits about 6 KB of memories next to the
// foundation, and many sections are lists of independent dated entries
// (the decision log): packing more of them into one chunk blurs its
// embedding. ~500 bytes keeps chunks focused while the heading path keeps
// their context.
export const MAX_CHUNK_BYTES = 500;
// A single paragraph bigger than this is a table or code dump, not a memory.
export const MAX_UNIT_BYTES = 4000;
const CONTINUATION = /^(?:[-*]\s+)?\**(?:rationale|authorization|authorisation|why|how to apply)\**\s*:/i;
const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s/;
const FENCE = /^\s*(```|~~~)/;
const bytes = (s: string) => Buffer.byteLength(s, "utf8");

interface Unit { text: string; line: number }

/** Heading path rendered for the chunk text and the embedding. */
export function chunkText(chunk: Pick<Chunk, "path" | "body">): string {
  return chunk.path.length ? `${chunk.path.join(" > ")}\n${chunk.body}` : chunk.body;
}

export function chunkDocument(raw: string, fallbackTitle = ""): Chunk[] {
  const lines = raw.split(/\r?\n/);
  let start = 0;
  // YAML frontmatter is metadata, not memory.
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end > 0) start = end + 1;
  }
  const out: Chunk[] = [];
  const stack: Array<{ level: number; title: string; date?: string }> = [];
  let section: Array<{ text: string; line: number }> = [];
  let inFence = false;
  let sawTitle = false;

  const headingPath = () => {
    const titles = stack.map(h => h.title);
    // A file without an H1 still says what it is about.
    if (fallbackTitle && stack[0]?.level !== 1) titles.unshift(fallbackTitle);
    return titles;
  };
  const flush = () => {
    const units = toUnits(section);
    section = [];
    if (!units.length) return;
    const date = [...stack].reverse().find(h => h.date)?.date;
    const path = headingPath();
    for (const group of pack(units)) {
      const body = group.map(u => u.text).join("\n\n");
      out.push({ path, body, line: group[0]!.line, ...(date ? { date } : {}) });
    }
  };

  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE.test(line)) inFence = !inFence;
    const heading = !inFence && line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flush();
      // Only the first H1 titles the file. Appended blocks sometimes carry
      // their own H1, which would otherwise swallow every later entry.
      let level = heading[1]!.length;
      if (level === 1 && sawTitle) level = 2;
      if (level === 1) sawTitle = true;
      const title = heading[2]!.replace(/\*\*/g, "").trim();
      while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
      // "## 2026-09-17 — ..." and "## Session wrap-up (2026-06-11)" both
      // date their section. Undated, a stale section can't be matched
      // against newer evidence (memory-consolidate.ts).
      const date = title.match(/\b(\d{4}-\d{2}-\d{2})\b/)?.[1];
      stack.push({ level, title, ...(date ? { date } : {}) });
      continue;
    }
    section.push({ text: line, line: i + 1 });
  }
  flush();
  return out;
}

// Lines of one section → paragraphs. A fenced block is one paragraph even
// with blank lines inside. Horizontal rules and HTML comments are dropped.
function toUnits(lines: Array<{ text: string; line: number }>): Unit[] {
  const paragraphs: Array<Array<{ text: string; line: number }>> = [];
  let current: Array<{ text: string; line: number }> = [];
  let inFence = false;
  const end = () => { if (current.length) paragraphs.push(current); current = []; };
  for (const l of lines) {
    const text = l.text.replace(/\s+$/, "");
    if (FENCE.test(text)) { inFence = !inFence; current.push({ text, line: l.line }); if (!inFence) end(); continue; }
    if (inFence) { current.push({ text, line: l.line }); continue; }
    if (!text.trim() || /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(text) || /^\s*<!--.*-->\s*$/.test(text)) { end(); continue; }
    current.push({ text, line: l.line });
  }
  end();

  const units: Unit[] = [];
  for (const p of paragraphs) {
    const text = p.map(l => l.text).join("\n");
    if (text.trim().length < 3) continue;
    if (bytes(text) <= MAX_CHUNK_BYTES || !LIST_ITEM.test(p[0]!.text)) { units.push({ text, line: p[0]!.line }); continue; }
    // An oversized list splits between top-level items; continuation lines
    // and nested items stay with their parent.
    let item: Array<{ text: string; line: number }> = [];
    for (const l of p) {
      if (LIST_ITEM.test(l.text) && item.length) { units.push({ text: item.map(x => x.text).join("\n"), line: item[0]!.line }); item = []; }
      item.push(l);
    }
    if (item.length) units.push({ text: item.map(x => x.text).join("\n"), line: item[0]!.line });
  }
  // Glue justification paragraphs to the fact before them.
  const glued: Unit[] = [];
  for (const u of units) {
    const prev = glued[glued.length - 1];
    if (prev && CONTINUATION.test(u.text.trim())) prev.text += `\n\n${u.text}`;
    else glued.push({ ...u });
  }
  return glued.filter(u => bytes(u.text) <= MAX_UNIT_BYTES && !u.text.startsWith("Workdir:"));
}

// Greedy packing: consecutive units share a chunk while they fit.
function pack(units: Unit[]): Unit[][] {
  const groups: Unit[][] = [];
  let group: Unit[] = [];
  let size = 0;
  for (const u of units) {
    const s = bytes(u.text) + 2;
    if (group.length && size + s > MAX_CHUNK_BYTES) { groups.push(group); group = []; size = 0; }
    group.push(u);
    size += s;
  }
  if (group.length) groups.push(group);
  return groups;
}
