// The AI layer for Mana's standalone tools (the office, the WhatsApp watcher, the bus dispatcher): the
// plain-JS twin of dashboard/src/lib/ai/. Same owner-file "ai" block, same env overrides, same claude
// binary lookup, same child env. The tools only run the claude CLI, so this has no OpenAI half and no
// stand-in: with Claude off, a claude call fails with one plain error. ai-parity.test.ts in the
// dashboard checks both layers give the same answers.
//
// Unlike the cockpit it never refuses to start (as owner.js): a bad mode turns that provider off, with a
// warning on stderr. Keys never appear in a warning or an error.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { spawn, execFile } from "node:child_process";
import { manaPaths } from "./paths.js";

export const CLAUDE_MODES = ["subscription", "api-key", "off"];
export const OPENAI_MODES = ["chatgpt-login", "api-key", "off"];
export const AI_DEFAULTS = Object.freeze({ claude: "subscription", openai: "chatgpt-login" });
export const AI_ENV = Object.freeze({ claude: "MANA_AI_CLAUDE", anthropicApiKey: "MANA_ANTHROPIC_API_KEY", openai: "MANA_AI_OPENAI", openaiApiKey: "MANA_OPENAI_API_KEY" });
export const AI_KEY_ENV = [AI_ENV.anthropicApiKey, AI_ENV.openaiApiKey];
/** Claude Code switches that route calls to a cloud provider (Bedrock, Vertex, Foundry); no mode uses them. */
export const CLOUD_PROVIDER_ENV = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];

const text = (v) => (typeof v === "string" ? v.trim() : "");
/** A bad mode value as a message shows it: a key pasted into the mode field stays hidden. */
export const shownMode = (v) => (/^sk-/i.test(v) ? "(a key, not a mode)" : `"${v}"`);

/** A config whose keys never leave it by accident: not enumerable, not in JSON, not in console.log. */
export function makeAiConfig(modes, keys = {}) {
  const cfg = { claude: modes.claude, openai: modes.openai };
  const describe = () => ({ claude: cfg.claude, openai: cfg.openai });
  Object.defineProperties(cfg, {
    anthropicApiKey: { value: modes.claude === "api-key" ? keys.anthropicApiKey || null : null, enumerable: false },
    openaiApiKey: { value: modes.openai === "api-key" ? keys.openaiApiKey || null : null, enumerable: false },
    toJSON: { value: describe, enumerable: false },
    [Symbol.for("nodejs.util.inspect.custom")]: { value: () => `AiConfig ${JSON.stringify(describe())}`, enumerable: false },
  });
  return Object.freeze(cfg);
}

/** The AI config from the owner file's "ai" block and the env. Never throws. */
export function readAiConfig({ env = process.env, file = text(env.MANA_OWNER_FILE) || path.join(manaPaths(env).vault, ".mana", "owner.json"), warn = (m) => console.error(m) } = {}) {
  let block = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const ai = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.ai : undefined;
    if (ai !== undefined && ai !== null) {
      if (typeof ai !== "object" || Array.isArray(ai)) {
        warn(`mana: "ai" in ${file} isn't an object; Claude and OpenAI are off until it's fixed`);
        return makeAiConfig({ claude: "off", openai: "off" });
      }
      block = ai;
    }
  } catch (e) {
    if (e?.code !== "ENOENT") warn(`mana: can't read the owner file ${file} (${e.message}); the AI accounts are the defaults`);
  }
  const pick = (key) => text(env[AI_ENV[key]]) || text(block[key]);
  const mode = (key, allowed, fallback) => {
    const v = pick(key);
    if (!v) return fallback;
    if (allowed.includes(v)) return v;
    warn(`mana: ai.${key} ${shownMode(v)} (or ${AI_ENV[key]}) isn't one of ${allowed.join(", ")}; it's off until that's fixed`);
    return "off";
  };
  return makeAiConfig(
    { claude: mode("claude", CLAUDE_MODES, AI_DEFAULTS.claude), openai: mode("openai", OPENAI_MODES, AI_DEFAULTS.openai) },
    { anthropicApiKey: pick("anthropicApiKey"), openaiApiKey: pick("openaiApiKey") },
  );
}

let current = null;
/** This process's AI config, read once. The key variables then leave process.env, so no other child
 * process (git, a shell, an MCP server) inherits them. */
export function aiConfig() {
  if (!current) {
    current = readAiConfig();
    for (const k of AI_KEY_ENV) delete process.env[k];
  }
  return current;
}
/** Tests only: run on this config; null reads the owner's again. */
export function setAiConfig(cfg) {
  current = cfg;
}

/** The modes alone: safe to log or send anywhere. */
export function aiModes(cfg = aiConfig()) {
  return { claude: cfg.claude, openai: cfg.openai };
}

/** A provider this call needs is off (or has no key). */
export class AiProviderOffError extends Error {
  name = "AiProviderOffError";
  status = 503;
  code = "ai-off";
}

const BOTH_OFF = "Mana's AI is off: the owner file turns off both Claude and OpenAI (its ai block).";

/** Why a claude call can't run, or null when it can. Same words as the cockpit's. */
export function claudeUnavailable(what = "This", cfg = aiConfig()) {
  if (cfg.claude === "off") {
    return new AiProviderOffError(cfg.openai === "off" ? BOTH_OFF : `${what} runs on Claude, and Claude is off in this Mana (ai.claude in the owner file).`);
  }
  if (cfg.claude === "api-key" && !cfg.anthropicApiKey) {
    return new AiProviderOffError("Claude is set to run on an API key, but the owner file has none (ai.anthropicApiKey).");
  }
  return null;
}

/** Error or log text with every key taken out. */
export function redactSecrets(s, cfg = aiConfig()) {
  let out = String(s);
  for (const key of [cfg.anthropicApiKey, cfg.openaiApiKey]) if (key) out = out.split(key).join("[key]");
  return out.replace(/\bsk-ant-[A-Za-z0-9_*-]{6,}/g, "sk-ant-[key]").replace(/\bsk-(?!ant-)[A-Za-z0-9_*-]{12,}/g, "sk-[key]");
}

const executable = (file) => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** Where an installed claude usually lives, after PATH. */
export const CLAUDE_INSTALL_PLACES = () => [
  path.join(os.homedir(), ".npm-global/bin/claude"),
  "/usr/local/bin/claude",
  "/opt/homebrew/bin/claude",
  path.join(os.homedir(), ".local/bin/claude"),
  path.join(os.homedir(), ".claude/local/claude"),
];

/** MANA_CLAUDE_BIN, else the first claude on `searchPath` (the PATH the child runs with, which is
 * what spawning plain "claude" would find), else the usual install places, else plain "claude". */
export function findClaudeBin({ env = process.env, searchPath = env.PATH } = {}) {
  if (text(env.MANA_CLAUDE_BIN)) return env.MANA_CLAUDE_BIN;
  for (const dir of String(searchPath || "").split(path.delimiter)) {
    if (dir && executable(path.join(dir, "claude"))) return path.join(dir, "claude");
  }
  for (const c of CLAUDE_INSTALL_PLACES()) if (executable(c)) return c;
  return "claude";
}

/** The env a claude child gets: `base` with the Anthropic credentials set for this mode and Mana's own
 * key variables removed. Subscription: no ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN, so a stray key can
 * never bill the owner. api-key: the owner's key, and no auth token to outrank it. */
export function claudeChildEnv(base = process.env, cfg = aiConfig()) {
  const env = { ...base };
  for (const k of AI_KEY_ENV) delete env[k];
  delete env.ANTHROPIC_AUTH_TOKEN;
  for (const k of CLOUD_PROVIDER_ENV) delete env[k];
  if (cfg.claude === "api-key" && cfg.anthropicApiKey) env.ANTHROPIC_API_KEY = cfg.anthropicApiKey;
  else delete env.ANTHROPIC_API_KEY;
  return env;
}

/** A child that never started: `error` with this reason, then `close`, as a missing binary gives. */
export function failedChild(error) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new Writable({ write: (_c, _e, cb) => cb() });
  child.stdin.on("error", () => {});
  child.pid = undefined;
  child.exitCode = null;
  child.killed = false;
  child.kill = () => false;
  child.ref = () => child;
  child.unref = () => child;
  process.nextTick(() => {
    child.emit("error", error);
    child.stdout.end();
    child.stderr.end();
    setImmediate(() => child.emit("close", -2, null));
  });
  return child;
}

/** Starts `claude <args>` the way this Mana runs Claude. `bin` overrides the binary (a tool's own
 * setting or a test's stub); otherwise it's found on the child's PATH. With Claude off the child fails
 * with the reason as its `error` event, which callers already handle like a missing binary. */
export function spawnClaude(args, { bin, env = process.env, what, ...options } = {}) {
  const off = claudeUnavailable(what);
  if (off) return failedChild(off);
  return spawn(bin || findClaudeBin({ env, searchPath: env.PATH }), args, { ...options, env: claudeChildEnv(env) });
}

/** execFile for claude, with the callback execFile takes. */
export function execFileClaude(args, { bin, env = process.env, what, ...options } = {}, callback = () => {}) {
  const off = claudeUnavailable(what);
  if (off) {
    process.nextTick(() => callback(off, "", off.message));
    // The callback gets the error, as execFile's does; the child's own error event stays handled.
    return failedChild(off).on("error", () => {});
  }
  return execFile(bin || findClaudeBin({ env, searchPath: env.PATH }), args, { ...options, env: claudeChildEnv(env) }, callback);
}
