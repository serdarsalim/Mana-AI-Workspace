// Which AI accounts this Mana runs on, from /api/me (the server reads them from the owner file's ai block;
// a key never reaches the browser). The model pickers offer only models that can run and show the one a
// chat turn really runs on. Until /api/me answers, today's defaults: Claude on its own login and OpenAI on
// the ChatGPT login, which offers every model.
// A relative path, as office/agent-config.ts takes it, so the test runs without the bundler's @shared alias.
import { chatModelsFor, findChatModel, normalizeModelId, runnableChatModel, type ChatModel } from "../../../src/lib/models";

export type ClaudeMode = "subscription" | "api-key" | "off";
export type OpenAIMode = "chatgpt-login" | "api-key" | "off";
export interface AiProviders { claude: ClaudeMode; openai: OpenAIMode }

const CLAUDE_MODES: readonly string[] = ["subscription", "api-key", "off"];
const OPENAI_MODES: readonly string[] = ["chatgpt-login", "api-key", "off"];
let current: AiProviders = { claude: "subscription", openai: "chatgpt-login" };
const listeners = new Set<() => void>();

export const aiProviders = (): AiProviders => current;

/** From /api/me. Anything that isn't a pair of known modes keeps what's there. */
export function setAiProviders(v: unknown): void {
  if (!v || typeof v !== "object") return;
  const { claude, openai } = v as Record<string, unknown>;
  if (typeof claude !== "string" || !CLAUDE_MODES.includes(claude)) return;
  if (typeof openai !== "string" || !OPENAI_MODES.includes(openai)) return;
  if (claude === current.claude && openai === current.openai) return;
  current = { claude: claude as ClaudeMode, openai: openai as OpenAIMode };
  for (const fn of listeners) fn();
}

export function onAiProvidersChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** The chat models this Mana can run. */
export const availableChatModels = (): readonly ChatModel[] => chatModelsFor(current);

/** The model a chat turn on `id` runs on, picked the way the server picks it: `id` itself when it can run. */
export function runningChatModel(id: string | null | undefined): string {
  const norm = normalizeModelId(id);
  return runnableChatModel(norm, current) ?? norm;
}

/** Whether a model can run here. Takes the office's short names too (opus, sonnet, haiku, fable). */
export function modelCanRun(id: string): boolean {
  if (findChatModel(id)) return availableChatModels().some((m) => m.id === normalizeModelId(id));
  return id.startsWith("gpt-") ? current.openai !== "off" : current.claude !== "off";
}

/** Why a model can't run here, as one sentence for the chat. */
export function whyModelCantRun(id: string): string {
  const model = findChatModel(id);
  if (model?.provider === "anthropic" || (!model && !id.startsWith("gpt-"))) {
    return "Claude is off in this Mana (ai.claude in the owner file), so its models can't run. Pick a GPT model.";
  }
  if (current.openai === "off") return "GPT models need an OpenAI connection, and this Mana has none (ai.openai is off in the owner file). Pick a Claude model.";
  return `${model?.label ?? id} isn't on OpenAI's public API, which this Mana's OpenAI key uses. Pick another model.`;
}

/** How the office's GPT models are paid for, for the office's model picker. */
export const gptBilling = (): string =>
  current.openai === "api-key" ? "Runs on the owner's OpenAI key, paid per call" : "Uses your connected ChatGPT account and its usage limits";
