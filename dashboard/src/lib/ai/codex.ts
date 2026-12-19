// The codex CLI: memory extraction's first choice when OpenAI runs on the ChatGPT login. It signs in with
// that login on its own (`codex login`), so it only runs in "chatgpt-login" mode, with no OpenAI key in
// its env that could take the login's place.
import { spawn, execFile, type ChildProcessWithoutNullStreams, type ExecFileOptions, type SpawnOptions } from "node:child_process";
import { DEV, DEV_MODEL_OFF } from "../dev-mode";
import { AI_KEY_ENV, type AiConfig } from "./config";
import { AiProviderOffError, aiConfig } from "./state";
import { failedChild } from "./child";

export const CODEX_BIN = process.env.MANA_CODEX_BIN || "/usr/local/bin/codex";

/** Why codex can't run now, or null when it can. */
export function codexUnavailable(cfg: AiConfig = aiConfig()): AiProviderOffError | null {
  if (DEV) return new AiProviderOffError(DEV_MODEL_OFF);
  if (cfg.openai !== "chatgpt-login") return new AiProviderOffError(`Codex runs on the ChatGPT login, and this Mana's OpenAI is ${cfg.openai === "off" ? "off" : "on an API key"}.`);
  return null;
}

/** The env a codex child gets: `base` without Mana's key variables or an OpenAI key. */
export function codexChildEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  for (const k of [...AI_KEY_ENV, "OPENAI_API_KEY"]) delete env[k];
  return env;
}

export function spawnCodex(args: string[], o: Omit<SpawnOptions, "env"> & { env?: NodeJS.ProcessEnv } = {}): ChildProcessWithoutNullStreams {
  const { env, ...options } = o;
  const off = codexUnavailable();
  if (off) return failedChild(off);
  return spawn(CODEX_BIN, args, { ...options, env: codexChildEnv(env ?? process.env) }) as ChildProcessWithoutNullStreams;
}

export function execFileCodex(args: string[], o: ExecFileOptions = {}): Promise<{ stdout: string; stderr: string }> {
  const { env, ...options } = o;
  const off = codexUnavailable();
  if (off) return Promise.reject(off);
  return new Promise((resolve, reject) => {
    execFile(CODEX_BIN, args, { ...options, env: codexChildEnv(env ?? process.env), encoding: "utf8" }, (err, stdout, stderr) => {
      if (err) return reject(Object.assign(err, { stdout, stderr }));
      resolve({ stdout, stderr });
    });
  });
}
