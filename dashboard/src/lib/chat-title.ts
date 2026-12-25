// Chat titles. A chat is named after its topic, not its greeting: while he only
// says hello ("hi bro", "you there?") it stays unnamed, and the first message
// with a real topic names it. That message gives a stand-in title right away
// (his own words, not a quoted note), then a short model-written one ("Review
// UI") replaces it, unless he renamed the chat in between.

import { runOneShot } from "./ai";
import { DEV } from "./dev-mode";

const MAX = 60;
/** Small and cheap: a title costs a fraction of a cent. */
export const TITLE_MODEL = (process.env.MANA_TITLE_MODEL || "claude-haiku-5-5").trim();

/** Cuts at a word boundary near the limit, without a dangling half word. */
function clip(s: string): string {
  if (s.length <= MAX) return s;
  const cut = s.slice(0, MAX);
  const space = cut.lastIndexOf(" ");
  return (space > MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "") + "…";
}

/** The stand-in title: his own words, skipping the "Selected in …" line and
 * the quoted lines the chat adds when he asks about a selection (in a note or
 * an earlier chat message).
 * When the message is only a quote, the quote itself. */
export function fallbackTitle(message: string): string {
  const lines = message.split("\n");
  const own = lines.filter((l) => !/^\s*>/.test(l) && !/^Selected in\b.*:\s*$/.test(l.trim()));
  const pick = own.join(" ").replace(/\s+/g, " ").trim()
    || lines.filter((l) => /^\s*>/.test(l)).map((l) => l.replace(/^\s*>\s?/, "")).join(" ").replace(/\s+/g, " ").trim();
  return clip(pick);
}

// Words that make up a greeting or a "you there?" check, not a topic.
const SMALL_TALK = new Set([
  "hi", "hey", "hello", "hallo", "yo", "sup", "salam", "selam", "merhaba", "selamun", "aleykum", "alaikum", "assalamu",
  "bro", "mana", "there", "you", "are", "u", "r", "how", "hows", "how's", "is", "it", "going", "whats", "what's", "up",
  "good", "morning", "evening", "afternoon", "night", "thanks", "thank", "ok", "okay", "test", "testing", "again",
]);

/** Whether a message is only a greeting or a check that Mana is there. */
export function isSmallTalk(message: string): boolean {
  const words = message.toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, " ").split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 5) return words.length === 0;
  return words.every((w) => SMALL_TALK.has(w) || /^h+e+l+o+$|^h+a+l+o+$|^h+i+$|^h+e+y+$|^y+o+$/.test(w));
}

/** Tidies a model answer into a title, or null when it isn't one. */
export function cleanTitle(raw: string): string | null {
  const line = raw.trim().split("\n")[0] ?? "";
  const t = line.replace(/^(title:\s*)/i, "").replace(/^["'“‘`*]+|["'”’`*]+$/g, "").replace(/[.!]+$/, "").replace(/\s+/g, " ").trim();
  if (!t || /^none$/i.test(t) || t.length > MAX || t.split(" ").length > 8) return null;
  return t;
}

/** A 2-6 word title for a chat's first message, or null if the model is
 * unavailable (dev mode, CLI error, odd answer). Never throws. owner: the caller
 * knows the message is the owner's own. Anybody else's goes to a sealed call,
 * which has no tool and opens no file (lib/ai/claude.ts). */
export async function suggestTitle(message: string, owner: boolean): Promise<string | null> {
  if (DEV) return null;
  const prompt = [
    "Write a title for a chat that starts with the message below.",
    "2 to 6 words, sentence case, no quotes, no ending punctuation. Name the topic or the task, like \"Review UI\", \"Fix office zoom\" or \"Plan Upwork outreach\".",
    "If the message is only a greeting or small talk with no topic yet, reply NONE.",
    "Reply with the title only.",
    "",
    "Message:",
    message.slice(0, 2000),
  ].join("\n");
  try {
    return cleanTitle(await runOneShot(owner, ["-p", "--model", TITLE_MODEL, "--max-budget-usd", "0.05", prompt], 60_000));
  } catch (e) {
    console.error("[chat-title] suggest failed:", e instanceof Error ? e.message : e);
    return null;
  }
}
