// Which AI accounts this Mana runs on: the owner file's "ai" block (owner.ts reads the file), each
// field with an env override. mcp/src/ai.js reads the same block for the standalone tools.
//
//   "ai": {
//     "claude": "subscription",        the claude CLI's own login (default), "api-key" or "off" (MANA_AI_CLAUDE)
//     "anthropicApiKey": "sk-ant-…",   used when claude is "api-key" (MANA_ANTHROPIC_API_KEY)
//     "openai": "chatgpt-login",       the cockpit's ChatGPT login (default), "api-key" or "off" (MANA_AI_OPENAI)
//     "openaiApiKey": "sk-…"           used when openai is "api-key" (MANA_OPENAI_API_KEY)
//   }
//
// No block is the owner's setup: his Claude subscription and his ChatGPT login. Keys are secrets: the
// config holds them as non-enumerable properties, so JSON.stringify, console.log and every API
// response leave them out, and a key for a mode that doesn't use it isn't kept at all.

export const CLAUDE_MODES = ["subscription", "api-key", "off"] as const;
export const OPENAI_MODES = ["chatgpt-login", "api-key", "off"] as const;
export type ClaudeMode = (typeof CLAUDE_MODES)[number];
export type OpenAIMode = (typeof OPENAI_MODES)[number];

/** The modes alone: safe to log, return from the API and send to the client. */
export interface AiModes {
  claude: ClaudeMode;
  openai: OpenAIMode;
}

export interface AiConfig extends AiModes {
  /** The Anthropic key when claude is "api-key", else null. Never enumerable. */
  readonly anthropicApiKey: string | null;
  /** The OpenAI key when openai is "api-key", else null. Never enumerable. */
  readonly openaiApiKey: string | null;
}

export const AI_DEFAULTS: Readonly<AiModes> = Object.freeze({ claude: "subscription", openai: "chatgpt-login" });

export const AI_ENV = {
  claude: "MANA_AI_CLAUDE",
  anthropicApiKey: "MANA_ANTHROPIC_API_KEY",
  openai: "MANA_AI_OPENAI",
  openaiApiKey: "MANA_OPENAI_API_KEY",
} as const;

export class AiConfigError extends Error {
  override name = "AiConfigError";
}

/** A config whose keys never leave it by accident: not enumerable, not in toJSON, not in console.log. */
export function makeAiConfig(modes: AiModes, keys: { anthropicApiKey?: string | null; openaiApiKey?: string | null } = {}): AiConfig {
  const cfg = { claude: modes.claude, openai: modes.openai };
  const describe = () => ({ claude: cfg.claude, openai: cfg.openai });
  Object.defineProperties(cfg, {
    anthropicApiKey: { value: modes.claude === "api-key" ? keys.anthropicApiKey || null : null, enumerable: false },
    openaiApiKey: { value: modes.openai === "api-key" ? keys.openaiApiKey || null : null, enumerable: false },
    toJSON: { value: describe, enumerable: false },
    [Symbol.for("nodejs.util.inspect.custom")]: { value: () => `AiConfig ${JSON.stringify(describe())}`, enumerable: false },
  });
  return Object.freeze(cfg) as AiConfig;
}

type Env = Record<string, string | undefined>;
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
/** A bad mode value as a message shows it: a key pasted into the mode field stays hidden. */
export const shownMode = (v: string): string => (/^sk-/i.test(v) ? "(a key, not a mode)" : `"${v}"`);

export interface ResolveAiOptions {
  /** The owner file's "ai" value, undefined when the file has none. */
  block: unknown;
  env?: Env;
  /** The file, for messages. */
  where: string;
  /** False in dev: a missing key is a warning there, since dev runs no model and never gets production's keys. */
  strict: boolean;
  warn?: (message: string) => void;
}

/** The AI config from the owner file's block and the env. Throws AiConfigError on a bad mode, and on an
 * "api-key" mode with no key unless strict is off. */
export function resolveAiConfig(o: ResolveAiOptions): AiConfig {
  const env = o.env ?? {};
  const warn = o.warn ?? (() => {});
  if (o.block !== undefined && o.block !== null && (typeof o.block !== "object" || Array.isArray(o.block))) {
    throw new AiConfigError(`"ai" in ${o.where} must be an object like {"claude": "subscription", "openai": "chatgpt-login"}.`);
  }
  const block = (o.block ?? {}) as Record<string, unknown>;
  const pick = (key: keyof typeof AI_ENV): string => text(env[AI_ENV[key]]) || text(block[key]);

  const mode = <M extends string>(key: "claude" | "openai", allowed: readonly M[], fallback: M): M => {
    const v = pick(key);
    if (!v) return fallback;
    if (!(allowed as readonly string[]).includes(v)) {
      throw new AiConfigError(`ai.${key} ${shownMode(v)} in ${o.where} (or ${AI_ENV[key]}) isn't one of ${allowed.join(", ")}.`);
    }
    return v as M;
  };
  const claude = mode("claude", CLAUDE_MODES, AI_DEFAULTS.claude);
  const openai = mode("openai", OPENAI_MODES, AI_DEFAULTS.openai);
  const anthropicApiKey = pick("anthropicApiKey");
  const openaiApiKey = pick("openaiApiKey");

  const needKey = (provider: "claude" | "openai", keyField: "anthropicApiKey" | "openaiApiKey") => {
    const message = `ai.${provider} is "api-key" but there's no key: set ai.${keyField} in ${o.where} or ${AI_ENV[keyField]}.`;
    if (o.strict) throw new AiConfigError(message);
    warn(`dev: ${message} Dev runs no model, so it starts anyway.`);
  };
  if (claude === "api-key" && !anthropicApiKey) needKey("claude", "anthropicApiKey");
  if (openai === "api-key" && !openaiApiKey) needKey("openai", "openaiApiKey");
  if (claude !== "api-key" && anthropicApiKey) warn(`An Anthropic key is set but ai.claude is "${claude}", so Mana doesn't use it. Set ai.claude to "api-key" to run Claude on it.`);
  if (openai !== "api-key" && openaiApiKey) warn(`An OpenAI key is set but ai.openai is "${openai}", so Mana doesn't use it. Set ai.openai to "api-key" to run OpenAI on it.`);

  return makeAiConfig({ claude, openai }, { anthropicApiKey, openaiApiKey });
}

/** The env vars that carry keys. The cockpit drops them from its own env once read, so no child process
 * inherits them; the claude CLI gets the Anthropic key explicitly, and only in "api-key" mode. */
export const AI_KEY_ENV: readonly string[] = [AI_ENV.anthropicApiKey, AI_ENV.openaiApiKey];
