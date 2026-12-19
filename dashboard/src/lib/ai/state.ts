// The AI layer's shared state: the config every call reads (the owner's, or a test's), the error a
// call gets when its provider is off, and the scrub that keeps keys out of error text.
import { OWNER } from "../owner";
import type { AiConfig, AiModes } from "./config";

let override: AiConfig | null = null;

/** The AI config calls run on: the owner file's (owner.ts), unless a test set one. */
export function aiConfig(): AiConfig {
  return override ?? OWNER.ai;
}

/** Tests only: run on this config instead of the owner's; null goes back to the owner's. */
export function setAiConfig(cfg: AiConfig | null): void {
  override = cfg;
}

/** The modes alone, for the API and the client: never a key. */
export function aiModes(): AiModes {
  const c = aiConfig();
  return { claude: c.claude, openai: c.openai };
}

/** A provider this call needs is off (or has no key). Its message is the whole story, in plain words;
 * server routes answer with status 503. */
export class AiProviderOffError extends Error {
  override name = "AiProviderOffError";
  readonly status = 503;
  readonly code = "ai-off";
}

const BOTH_OFF = "Mana's AI is off: the owner file turns off both Claude and OpenAI (its ai block).";

/** Why a Claude call can't run, or null when it can. `what` names the feature, like "Mana's chat". */
export function claudeUnavailable(what = "This", cfg: AiConfig = aiConfig()): AiProviderOffError | null {
  if (cfg.claude === "off") {
    return new AiProviderOffError(cfg.openai === "off" ? BOTH_OFF : `${what} runs on Claude, and Claude is off in this Mana (ai.claude in the owner file).`);
  }
  if (cfg.claude === "api-key" && !cfg.anthropicApiKey) {
    return new AiProviderOffError("Claude is set to run on an API key, but the owner file has none (ai.anthropicApiKey).");
  }
  return null;
}

export type OpenAIFeature = "chat" | "voice" | "images" | "office" | "fill" | "memory";

const OPENAI_NEEDS: Record<OpenAIFeature, string> = {
  chat: "GPT models need an OpenAI connection. Pick a Claude model.",
  voice: "Voice needs an OpenAI key.",
  images: "Image generation needs an OpenAI key.",
  office: "This office desk runs on a GPT model and needs an OpenAI connection.",
  fill: "This needs Claude or an OpenAI connection.",
  memory: "Memory extraction needs Claude or an OpenAI connection.",
};

/** Why an OpenAI call can't run, or null when it can. */
export function openaiUnavailable(feature: OpenAIFeature, cfg: AiConfig = aiConfig()): AiProviderOffError | null {
  if (cfg.openai === "off") {
    return new AiProviderOffError(cfg.claude === "off" ? BOTH_OFF : `${OPENAI_NEEDS[feature]} This Mana has no OpenAI connection (ai.openai is off in the owner file).`);
  }
  if (cfg.openai === "api-key" && !cfg.openaiApiKey) {
    return new AiProviderOffError("OpenAI is set to run on an API key, but the owner file has none (ai.openaiApiKey).");
  }
  return null;
}

/** Error or log text with every key taken out: the configured keys, and anything shaped like an
 * Anthropic or OpenAI key (OpenAI's own errors quote part of a refused key). */
export function redactSecrets(text: string, cfg: AiConfig = aiConfig()): string {
  let out = String(text);
  for (const key of [cfg.anthropicApiKey, cfg.openaiApiKey]) if (key) out = out.split(key).join("[key]");
  return out.replace(/\bsk-ant-[A-Za-z0-9_*-]{6,}/g, "sk-ant-[key]").replace(/\bsk-(?!ant-)[A-Za-z0-9_*-]{12,}/g, "sk-[key]");
}
