// The chat models Mana can run on. Shared by the server (normalizing the
// stored `cockpit.mentor_model` and `cockpit.companion_model` settings before
// they reach the CLI) and the client (composer pill, usage panel picker,
// Settings, /model). One list, so
// the picker, the settings page and the server can't disagree about what a
// stored id means.
//
// Pure data, no Node imports: the client bundles this via @shared/lib/models.

import type { AiModes } from "./ai/config";

export type ModelProvider = "anthropic" | "openai";

export interface ChatModel {
  id: string;          // exact id passed to `claude --model` / the Responses API
  label: string;       // dropdown text
  short: string;       // composer pill text
  provider: ModelProvider;
  // Fallback context window, used only until a turn reports the real one
  // (claude's result.modelUsage[model].contextWindow). OpenAI's endpoint doesn't
  // report it; these are what Codex's models_cache.json lists per GPT model.
  contextWindow: number;
  note?: string;       // Settings hint
  // GPT only: the public OpenAI API serves this id too, so it runs on an
  // OpenAI API key as well as on the ChatGPT login.
  publicApi?: boolean;
}

// Checked 2026-12-22. Claude ids: Anthropic's model list; 5.6 needs Claude Code
// 2.1.354 or later, the first release that knows it. GPT ids: Codex's
// server-fetched model list, each answered through `codex exec -m <id>` on the
// ChatGPT login; publicApi against OpenAI's public model pages (Responses API).
export const CHAT_MODELS: readonly ChatModel[] = [
  { id: "claude-opus-5-6", label: "Opus 5.6", short: "Opus", provider: "anthropic", contextWindow: 1_000_000, note: "default" },
  { id: "claude-fable-5-2", label: "Fable 5.2", short: "Fable", provider: "anthropic", contextWindow: 1_000_000, note: "deepest" },
  { id: "claude-sonnet-5-6", label: "Sonnet 5.6", short: "Sonnet", provider: "anthropic", contextWindow: 1_000_000 },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", short: "Haiku", provider: "anthropic", contextWindow: 1_000_000, note: "fastest" },
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", short: "GPT Astra", provider: "openai", contextWindow: 272_000, note: "deepest GPT", publicApi: true },
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", short: "GPT Sol", provider: "openai", contextWindow: 500_000, publicApi: true },
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", short: "GPT Terra", provider: "openai", contextWindow: 500_000, publicApi: true },
  { id: "gpt-6-luna", label: "GPT-6 Luna", short: "GPT Luna", provider: "openai", contextWindow: 272_000, note: "fast", publicApi: true },
];

export const DEFAULT_MENTOR_MODEL = "claude-opus-5-6";
/** The chat's model when Claude is off and OpenAI is on. */
export const DEFAULT_GPT_MODEL = "gpt-6.2-sol";

// Retired ids still sitting in someone's saved setting, mapped to their
// successor. Without this the picker renders with the wrong row checked and
// the server keeps calling an old model. Drop an entry once the stored value
// can't plausibly be that old.
const LEGACY_MODEL_IDS: Record<string, string> = {
  "claude-opus-4-8": "claude-opus-5-6",
  "claude-opus-5": "claude-opus-5-6",
  "claude-opus-5-5": "claude-opus-5-6",
  "claude-sonnet-5": "claude-sonnet-5-6",
  "claude-sonnet-5-5": "claude-sonnet-5-6",
  "claude-fable-5": "claude-fable-5-2",
  "claude-fable-5-1": "claude-fable-5-2",
  "claude-haiku-4-5": "claude-haiku-5-5",
  "claude-haiku-4-5-20251001": "claude-haiku-5-5",
  "gpt-5.6-sol": "gpt-6.2-sol",
  "gpt-6.1-sol": "gpt-6.2-sol",
  "gpt-5.6-terra": "gpt-6.1-terra",
  "gpt-6-astra": "gpt-6.3-astra",
};

export function normalizeModelId(id: string | undefined | null): string {
  if (!id) return DEFAULT_MENTOR_MODEL;
  return LEGACY_MODEL_IDS[id] || id;
}

export function findChatModel(id: string | undefined | null): ChatModel | undefined {
  const norm = normalizeModelId(id);
  return CHAT_MODELS.find((m) => m.id === norm);
}

// The Claude models alone, for work that runs on the claude CLI and nothing else: WhatsApp's model pickers
// (Settings › General › WhatsApp, a chat's Model).
export const CLAUDE_MODELS: readonly ChatModel[] = CHAT_MODELS.filter((m) => m.provider === "anthropic");

/** A model's name for people: "Opus 5.6", or its id when the list doesn't know it. */
export function modelName(id: string): string {
  return findChatModel(id)?.label ?? id;
}

// Best known context window for a model id. Unknown ids (something set by hand
// or a model newer than this list) get a provider-shaped guess; the real value
// from the CLI replaces it after the first turn.
export function contextWindowFor(id: string | undefined | null): number {
  const m = findChatModel(id);
  if (m) return m.contextWindow;
  return normalizeModelId(id).startsWith("gpt") ? 272_000 : 200_000;
}

// Mana, the companion, runs on the Claude CLI, so it takes Claude models only;
// anything else stored falls back to the default. Its behaviour gate (the
// mana-self eval) passed on Sonnet 5.5, so it stays there, off the pickers'
// list, until the eval passes on a newer one.
export const DEFAULT_COMPANION_MODEL = "claude-sonnet-5-5";

export function companionModelId(id: string | undefined | null): string {
  if (!id || id === DEFAULT_COMPANION_MODEL) return DEFAULT_COMPANION_MODEL;
  const m = findChatModel(id);
  return m?.provider === "anthropic" ? m.id : DEFAULT_COMPANION_MODEL;
}

// Settings → Mana effort: how long the companion thinks before it answers, as
// the CLI's --effort. "normal" sends no flag, so the CLI's default applies: the
// only level that passed the mana-self eval. Low answered about a second sooner
// but failed it twice on 2026-10-20. Anything else stored reads as normal.
export const COMPANION_EFFORTS = ["normal", "low", "medium", "high"] as const;
export type CompanionEffort = typeof COMPANION_EFFORTS[number];
export const DEFAULT_COMPANION_EFFORT: CompanionEffort = "normal";

export function companionEffort(v: string | undefined | null): CompanionEffort {
  return (COMPANION_EFFORTS as readonly string[]).includes(v ?? "") ? (v as CompanionEffort) : DEFAULT_COMPANION_EFFORT;
}

/** The --effort to pass for a stored setting, or undefined for the CLI's default. */
export function companionEffortArg(v: string | undefined | null): string | undefined {
  const e = companionEffort(v);
  return e === DEFAULT_COMPANION_EFFORT ? undefined : e;
}

/** Which provider runs a model id: the list's, else a gpt- id is OpenAI's and anything else Claude's. */
export function providerOf(id: string | undefined | null): ModelProvider {
  const m = findChatModel(id);
  if (m) return m.provider;
  return normalizeModelId(id).startsWith("gpt") ? "openai" : "anthropic";
}

/** The chat models this Mana can run: none from a provider that's off, and on an OpenAI API key only
 * the GPT ids the public API serves. Every model when the modes are today's defaults. */
export function chatModelsFor(modes: AiModes): readonly ChatModel[] {
  return CHAT_MODELS.filter((m) => m.provider === "anthropic"
    ? modes.claude !== "off"
    : modes.openai === "chatgpt-login" || (modes.openai === "api-key" && m.publicApi === true));
}

/** The model a chat turn runs on: this one when this Mana can run it, else the default of a provider
 * that's on (Claude first); null when both are off. An id the list doesn't know keeps its provider's
 * answer, so a model set by hand still runs. */
export function runnableChatModel(id: string, modes: AiModes): string | null {
  const norm = normalizeModelId(id);
  const available = chatModelsFor(modes);
  if (available.some((m) => m.id === norm)) return norm;
  const on = providerOf(norm) === "anthropic" ? modes.claude !== "off" : modes.openai !== "off";
  if (!findChatModel(norm) && on) return norm;
  if (modes.claude !== "off") return DEFAULT_MENTOR_MODEL;
  return available.find((m) => m.id === DEFAULT_GPT_MODEL)?.id ?? available[0]?.id ?? null;
}
