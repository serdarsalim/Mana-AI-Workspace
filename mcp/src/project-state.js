// The State block at the top of each project note: its format, shared by the
// MCP (update_project_state writes it, start_session shows it) and the cockpit
// (the Projects page reads it). One parser, so a block reads the same
// everywhere. Moved out of server.js 2026-11-22 for the Projects page.

// Small on purpose: every session start on the project reads it.
export const STATE_LIMITS = { text: 160, why: 120, impact: 100, details: 160, date: 10, proof: 80 };
export const STATE_SECTIONS = [
  { key: "decided", label: "Decided", max: 5, why: true },
  { key: "ruled_out", label: "Ruled out", max: 5, why: true },
  { key: "blockers", label: "Blockers", max: 3 },
  { key: "in_progress", label: "In progress", max: 3 },
  { key: "next", label: "Next", max: 3 }
];
export const STATE_HEAD = /^##\s+State\s*$/i;
// Older than this, a brief tells the agent to check the block against the repo.
export const STATE_STALE_DAYS = 14;

export function isDecisionDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(value);
  return Number.isFinite(day.valueOf()) && day.toISOString().slice(0, 10) === value;
}

// Which lines are Markdown headings. A "#" line inside a fenced code block is
// a shell comment, not a heading, and must not end or start a section.
// "```npm test```" is inline code, not a fence: a backtick fence's info string
// can't hold a backtick (CommonMark).
export function scanMarkdown(lines) {
  let fence = null;
  const heading = [];
  const inFence = []; // a code block is still open after this line
  for (const l of lines) {
    const f = l.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (f && !(!fence && f[1][0] === "`" && f[2].includes("`"))) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
      heading.push(false);
    } else heading.push(!fence && /^#{1,6}\s/.test(l));
    inFence.push(!!fence);
  }
  return { heading, inFence };
}
export const headingFlags = (lines) => scanMarkdown(lines).heading;

/** Where the State block is: its heading line and the line after its last (the next # or ## heading). */
export function findStateBlock(lines) {
  const flags = headingFlags(lines);
  const start = lines.findIndex((l, i) => flags[i] && STATE_HEAD.test(l));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !(flags[end] && /^#{1,2}\s/.test(lines[end]))) end++;
  return { start, end };
}

/**
 * The block as segments in the order they're written: the goal, each
 * section, and text of someone's own (anything before the first label, and a
 * ### heading with what follows it). An update changes only the goal line and
 * the sections it passes; every other line stays as written, blank lines and
 * code included.
 */
export function parseState(body) {
  const segments = [];
  let updated = null;
  let stamp = null;
  let into = null;
  const { heading, inFence } = scanMarkdown(body);
  body.forEach((line, i) => {
    if (!(inFence[i] || (i > 0 && inFence[i - 1]))) {
      const dated = line.match(/^_Updated (\d{4}-\d{2}-\d{2})\b.*_\s*$/);
      if (dated) { updated = dated[1]; stamp = line.trim(); into = null; return; }
      if (/^\*\*Goal:\*\*/.test(line)) { into = { type: "goal", line, lines: [] }; segments.push(into); return; }
      const label = line.match(/^\*\*([^*]+?):?\*\*:?\s*$/)?.[1]?.trim().toLowerCase();
      const section = label && STATE_SECTIONS.find((s) => s.label.toLowerCase() === label);
      if (section) { into = { type: "section", key: section.key, lines: [] }; segments.push(into); return; }
    }
    if (!into || heading[i]) { into = { type: "text", lines: [] }; segments.push(into); }
    into.lines.push(line);
  });
  for (const s of segments) {
    while (s.lines.length && !s.lines.at(-1).trim()) s.lines.pop();
    // The goal keeps the blank line between it and text written under it.
    while (s.type !== "goal" && s.lines.length && !s.lines[0].trim()) s.lines.shift();
  }
  return { updated, stamp, segments: segments.filter((s) => s.type !== "text" || s.lines.length) };
}

/**
 * One item as update_project_state writes it, "- Text. Why: why (verified:
 * proof)" or "(intended)", back into its parts. A hand-written item without
 * the mark has status null: nobody said whether it's checked.
 */
export function parseStateItem(raw) {
  let rest = String(raw ?? "").replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
  let status = null;
  let proof = null;
  const mark = rest.match(/\s*\((?:verified:\s*(.+)|intended)\)\s*$/);
  if (mark) {
    status = mark[1] !== undefined ? "verified" : "intended";
    if (mark[1] !== undefined) proof = mark[1].trim();
    rest = rest.slice(0, mark.index).trim();
  }
  const meta = {};
  for (const [label, key] of [["Details", "details"], ["Affects", "impact"], ["Decided", "date"]]) {
    const separator = " | " + label + ": ";
    const at = rest.lastIndexOf(separator);
    if (at < 0) continue;
    const value = rest.slice(at + separator.length).trim();
    if (!value || (key === "date" && !isDecisionDate(value))) continue;
    meta[key] = value;
    rest = rest.slice(0, at).trim();
  }
  let why = null;
  const reason = rest.match(/^(.*?[^\s])(?:\.\s+|\s+)Why:\s+(.+)$/);
  if (reason) { rest = reason[1]; why = reason[2].trim(); }
  return { text: rest, ...(why ? { why } : {}), ...meta, ...(proof ? { proof } : {}), status };
}

/** A section's list lines as items: a line that doesn't start a list item continues the one before. */
function sectionItems(lines) {
  const items = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line) || !items.length) items.push(line.trim());
    else items[items.length - 1] += ` ${line.trim()}`;
  }
  return items.map(parseStateItem).filter((i) => i.text);
}

/**
 * The whole block, read for showing: when it was updated and by whom, the
 * goal, each section's items, and text someone wrote by hand. null when the
 * note has no block.
 */
export function readState(noteText) {
  const lines = String(noteText ?? "").replace(/\r\n?/g, "\n").split("\n");
  const found = findStateBlock(lines);
  if (!found) return null;
  const { updated, stamp, segments } = parseState(lines.slice(found.start + 1, found.end));
  const who = stamp?.match(/^_Updated \d{4}-\d{2}-\d{2}(?: by (.+?))?(?: in (.+?))?\.?_$/);
  const out = { updated, by: who?.[1] || null, where: who?.[2] || null, goal: null, notes: [] };
  for (const s of STATE_SECTIONS) out[s.key] = [];
  for (const s of segments) {
    if (s.type === "goal") {
      if (s.line) out.goal = s.line.replace(/^\*\*Goal:\*\*\s*/, "").trim() || null;
      const own = s.lines.join("\n").trim();
      if (own) out.notes.push(own);
    } else if (s.type === "section") out[s.key].push(...sectionItems(s.lines));
    else out.notes.push(s.lines.join("\n").trim());
  }
  return out;
}
