// Reads again the text of a source the consent hold kept only a pointer to,
// so retryCaptures can save it. Two kinds of source can be read back: a
// message the owner wrote in the cockpit chat, and a batch of his prompts in a
// session digest. A save an agent made from its own session left no text
// anywhere, so it can't.
import { promises as fs } from "node:fs";
import path from "node:path";

const DIGEST_BATCH = 8;

/** The owner's own prompts in a session digest (.transcripts/<day>/<file>.md). */
export function digestPrompts(digest: string): string[] {
  return [...digest.matchAll(/^\[user\] ([\s\S]*?)(?=^\[(?:user|assistant)\] |(?![\s\S]))/gm)]
    .map(m => m[1]?.trim() || "")
    .filter(t => t.length >= 30 && !t.includes("<private>"));
}

/** The nightly capture's batches of those prompts, each with its number. */
export function digestBatches(prompts: string[]): Array<{ batch: number; text: string }> {
  const out: Array<{ batch: number; text: string }> = [];
  for (let i = 0; i < prompts.length; i += DIGEST_BATCH) out.push({ batch: i / DIGEST_BATCH, text: prompts.slice(i, i + DIGEST_BATCH).join("\n\n").slice(0, 16_000) });
  return out;
}

export async function heldSourceText(vault: string, source: string, chatMessage: (id: number) => string | null): Promise<string | null> {
  const chat = source.match(/^cockpit:thread:\d+:user:(\d+)$/);
  if (chat) {
    const text = chatMessage(Number(chat[1]));
    return text && !/<private>[\s\S]*<\/private>/i.test(text) ? text : null;
  }
  const digest = source.match(/^\.transcripts\/(\d{4}-\d{2}-\d{2}\/[^/:]+\.md):batch:(\d+)$/);
  if (digest) {
    const body = await fs.readFile(path.join(vault, ".transcripts", digest[1]!), "utf8").catch(() => "");
    return digestBatches(digestPrompts(body)).find(b => b.batch === Number(digest[2]))?.text || null;
  }
  return null;
}
