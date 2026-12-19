// The writing playbook: how strong LinkedIn posts work, distilled on
// 2026-10-20 from about twenty writers (LinkedIn operators, essayists and
// technical writers) plus current evidence on hooks and the feed.
//
// It lives in the vault (50_Knowledge/publisher-playbook.md) so the owner and any
// agent can read and change it without a deploy. The writer and Fix it put
// the part above "## Sources" into every prompt. Read on use and cached by
// modification time; the short built-in copy below is only for when the file
// is missing (an eval run outside the vault, a bad mount).

import fs from "node:fs";
import path from "node:path";

export const PLAYBOOK_FILE = "50_Knowledge/publisher-playbook.md";
// Blog articles (Notes): its own playbook, which leans on the post one for voice and facts.
export const ARTICLE_PLAYBOOK_FILE = "50_Knowledge/article-playbook.md";
const MAX_CHARS = 16_000; // a prompt budget, not a style rule

const FALLBACK = [
  "- One post, one point. Know the sentence the reader should remember, and cut everything that doesn't serve it.",
  "- The first line earns the second: concrete, specific, under 100 characters, and it opens a question the post answers. The first three lines must work alone before \"...more\".",
  "- Specific beats general: a number, a moment, a named tool, what was actually said or done. Vague claims read as filler.",
  "- Show the work: the situation, what broke or surprised, what was done, what changed. Then what the reader can take from it in their own business.",
  "- Plain words, short sentences, varied rhythm. Paragraphs of one to three sentences with a blank line between them. No one-sentence-per-line poetry.",
  "- End on the most useful line or a specific question only this reader can answer. No slogan, no \"Agree?\", no motivational close.",
  "- Never: em dashes, hype words, \"here's the thing\", \"it's not X, it's Y\", lists of exactly three adjectives, links in the body.",
].join("\n");

const cache = new Map<string, { mtimeMs: number; text: string }>();

/** The prompt part of a playbook file: no front matter, nothing from "## Sources" on, capped. Exported for the tests. */
export function promptPart(md: string): string {
  let text = md.replace(/^---\n[\s\S]*?\n---\n/, "");
  const sources = text.search(/^## Sources\b/m);
  if (sources >= 0) text = text.slice(0, sources);
  text = text.replace(/<!--[\s\S]*?-->/g, "").replace(/\n{3,}/g, "\n\n").trim();
  return text.length > MAX_CHARS ? text.slice(0, MAX_CHARS).replace(/\n[^\n]*$/, "") : text;
}

/** The playbook for a prompt, from the vault at `vaultRoot` (the post playbook
 * unless `which` names another); the built-in copy when the file can't be read. */
export function loadPlaybook(vaultRoot: string, which: string = PLAYBOOK_FILE): string {
  const file = path.join(vaultRoot, which);
  try {
    const { mtimeMs } = fs.statSync(file);
    const hit = cache.get(file);
    if (hit && hit.mtimeMs === mtimeMs) return hit.text;
    const text = promptPart(fs.readFileSync(file, "utf8")) || FALLBACK;
    cache.set(file, { mtimeMs, text });
    return text;
  } catch {
    return FALLBACK;
  }
}

/** The "## " sections of a prompt part whose headings are in `names`, in file order. */
export function sectionsOf(text: string, names: string[]): string {
  return text.split(/^(?=## )/m).filter((sec) => names.some((n) => sec.startsWith(`## ${n}`))).map((sec) => sec.trim()).join("\n\n");
}
