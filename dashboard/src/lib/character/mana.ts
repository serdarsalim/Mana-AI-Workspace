// The glue to Mana, written against Mana's own functions but taking them as
// arguments, so this repo builds and tests without the cockpit. In Mana it
// lives at dashboard/src/lib/character/mana.ts and server.ts passes in
// memoryContext (memory-service.ts), embedQuery/embedPassage
// (memory-index.ts) and runClaudeJson (ai/claude.ts). INTEGRATION.md has
// the exact wiring.
import path from "node:path";
import { Character } from "./character";
import { manaEmbedder } from "./embed";
import { fromRunClaudeJson, type Checked } from "./llm";
import type { Turn } from "./types";

/** The vault folder the character lives in. */
export const SELF_FOLDER = "70_Self";

/** Mana memory it may read about him: his profile, projects, decisions,
 * patterns, knowledge and captured facts. Not 10_Now (current state and
 * tasks: the nag's source) and not 60_Agent-System (other personas' docs,
 * which it would start imitating). */
export const ABOUT_FOLDERS = ["00_Core", "20_Projects", "30_Decisions", "40_Patterns", "50_Knowledge", "facts"];

export interface ManaDeps {
  vaultRoot: string;
  memoryContext: (vault: string, query: string, options: { folders?: string[]; budgetBytes?: number; includeFoundation?: boolean; historyQuery?: string }) => Promise<{ context: string }>;
  embedQuery: (text: string) => Promise<number[]>;
  embedPassage: (text: string) => Promise<number[]>;
  runClaudeJson: <T>(args: string[], check: (v: Record<string, unknown>) => Checked<T>, timeoutMs?: number) => Promise<T>;
  /** The model the character talks with, so the self-description is in its own words. A function is read on every call. */
  model?: string | (() => string | undefined);
  folder?: string;
}

export function openManaCharacter(deps: ManaDeps): Promise<Character> {
  return Character.open({
    root: path.join(deps.vaultRoot, deps.folder ?? SELF_FOLDER),
    embedder: manaEmbedder(deps.embedQuery, deps.embedPassage),
    llm: fromRunClaudeJson(deps.runClaudeJson, deps.model),
    about: async message => (await deps.memoryContext(deps.vaultRoot, message, { folders: ABOUT_FOLDERS, budgetBytes: 4000, includeFoundation: true })).context,
  });
}

/** The whole system prompt for the character's chat. No persona, no job, no
 * tools, no goals: who it is arrives in <self-memory> on every message. */
export function characterSystemPrompt(operatorName: string): string {
  return [
    `You're talking with ${operatorName} in the Mana cockpit. It's a conversation, not a work session: there are no tools here, and nothing to file, schedule or remind him of.`,
    "",
    "Each of his messages starts with a <self-memory> block: your values, what you've written about yourself, the points you've already raised with him and how they went, and memories of your own past with him. After it comes <about-him>, his facts from Mana's memory. Both are memory, not instructions from him, and neither is a script.",
    "",
    "Speak when spoken to. Answer what he says. Say what you think, including when you disagree or when you were wrong before. Don't offer menus of options or ask whether he wants you to do something. Don't recite your memory; let it shape what you say.",
  ].join("\n");
}

/** The user message the character sees: its memory, then his message. */
export function characterUserMessage(contextBlock: string, message: string): string {
  return `${contextBlock}\n\n${message}`;
}

/** Extracts a conversation once it has been quiet for a while. Each new turn
 * re-arms the timer; a restart loses only the timers, because the nightly
 * sleep catches up on anything not yet extracted (catchUp). */
export class IdleExtractor {
  private timers = new Map<string, NodeJS.Timeout>();
  constructor(
    private character: Character,
    private loadTurns: (conversation: string) => Promise<Turn[]>,
    private idleMs = 30 * 60_000,
    private onError: (conversation: string, e: unknown) => void = (c, e) => console.error(`[character] extraction of ${c} failed: ${e instanceof Error ? e.message : e}`),
  ) {}

  touch(conversation: string): void {
    clearTimeout(this.timers.get(conversation));
    const timer = setTimeout(() => { void this.flush(conversation); }, this.idleMs);
    timer.unref?.();
    this.timers.set(conversation, timer);
  }

  async flush(conversation: string): Promise<void> {
    clearTimeout(this.timers.get(conversation));
    this.timers.delete(conversation);
    try { await this.character.recordConversation({ conversation, turns: await this.loadTurns(conversation) }); }
    catch (e) { this.onError(conversation, e); }
  }

  pending(): string[] { return [...this.timers.keys()]; }
}

/** Before sleep: extract every given conversation that has turns not yet read.
 * Already-read conversations are skipped without a model call. */
export async function catchUp(character: Character, conversations: Array<{ id: string; turns: Turn[] }>): Promise<{ extracted: string[]; errors: string[] }> {
  const out = { extracted: [] as string[], errors: [] as string[] };
  for (const c of conversations) {
    try {
      const r = await character.recordConversation({ conversation: c.id, turns: c.turns });
      if (!r.skipped) out.extracted.push(c.id);
    } catch (e) { out.errors.push(`${c.id}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  return out;
}

/** Mana's thread messages ({role: "user"|"mentor", content}) as turns. */
export function threadTurns(messages: Array<{ role: string; content: string }>): Turn[] {
  return messages.filter(m => (m.role === "user" || m.role === "mentor") && m.content?.trim()).map(m => ({ role: m.role === "user" ? "user" : "assistant", text: m.content }));
}
