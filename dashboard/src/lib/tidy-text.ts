// "Fix wording" on a task or parked item. He types and dictates fast, so his
// tasks carry typos, lowercase starts and dropped words. A small model fixes
// spelling, grammar and capitals and keeps his words, tone and meaning. The
// client saves the answer like any edit and offers Undo.
//
// Dev mode calls no model: it gets a stand-in that only fixes capitals and
// spacing, so the flow can be tried without a model.

import { runOneShot } from "./ai";
import { DEV } from "./dev-mode";
import { TITLE_MODEL } from "./chat-title";

const MAX = 2000;

export function tidyPrompt(text: string): string {
  return [
    "Fix the spelling, grammar and capitalization of the to-do item below.",
    "Keep the writer's own words, tone and meaning. Don't add details, don't make it formal, don't shorten it.",
    "Keep names, links, numbers and markdown as they are. Keep it one paragraph.",
    "Reply with the fixed text only, no quotes, no comments. If nothing needs fixing, reply with it unchanged.",
    "",
    "Item:",
    text.slice(0, MAX),
  ].join("\n");
}

/** The model's answer as the new text, or null when it isn't one (empty, a
 *  comment about the text, far longer than the original). */
export function readTidy(raw: string, original: string): string | null {
  let t = raw.trim().replace(/^(fixed( text)?|item):\s*/i, "");
  // A model that wraps the whole answer in quotes when the original had none.
  if (/^["“].*["”]$/s.test(t) && !/^["“]/.test(original.trim())) t = t.slice(1, -1).trim();
  t = t.replace(/\s*\n+\s*/g, " ").replace(/[ \t]{2,}/g, " ").trim();
  if (!t) return null;
  if (t.length > Math.max(original.length * 1.6, original.length + 60)) return null;
  return t;
}

/** Dev's stand-in: capital first letter, single spaces, nothing else. */
export function devTidy(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** The fixed text. Throws with a message he can read when the model fails. owner: the caller knows the text is the
 *  owner's own. Anybody else's goes to a sealed call, which has no tool and opens no file (lib/ai/claude.ts). */
export async function tidyText(text: string, owner: boolean): Promise<string> {
  const original = text.trim();
  if (!original) throw new Error("Nothing to fix.");
  if (DEV) return devTidy(original);
  const answer = await runOneShot(owner, ["-p", "--model", TITLE_MODEL, "--max-budget-usd", "0.05", tidyPrompt(original)], 60_000);
  const fixed = readTidy(answer, original);
  if (!fixed) throw new Error("Couldn't fix the wording this time. Try again.");
  return fixed;
}
