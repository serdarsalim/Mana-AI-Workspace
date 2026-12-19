// The one seam to a language model. Recording (extraction), sleep
// (reconsolidation, reflection) and the self-description rewrite each ask
// for JSON and check its shape; nothing in the hot path (context building,
// recall) calls a model.
//
// In Mana, plug in the cockpit's own runner (fromRunClaudeJson with
// ai/claude.ts runClaudeJson) so the self-description is written by the
// same model the character talks with. claudeCliLlm is a standalone copy of
// that runner for the simulation's --live mode.
import { spawnClaude } from "../ai";

export type Checked<T> = { value: T } | { problem: string };

export interface JsonContract<T> {
  name: string;
  /** JSON schema of the answer. Sent to providers that enforce one; the check is what counts. */
  schema: Record<string, unknown>;
  check(v: Record<string, unknown>): Checked<T>;
}

export interface Llm {
  json<T>(task: { system: string; user: string }, contract: JsonContract<T>): Promise<T>;
}

export class LlmError extends Error {
  override name = "LlmError";
}

/** The JSON object in a model answer: the whole text, a fenced block, or the
 * first balanced {...} that parses (same rules as ai/claude.ts). */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const tryParse = (s: string) => { try { const v: unknown = JSON.parse(s); return isObject(v) ? v : null; } catch { return null; } };
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1];
  const whole = tryParse(fenced ?? trimmed);
  if (whole) return whole;
  for (let start = trimmed.indexOf("{"), tries = 0; start >= 0 && tries < 20; start = trimmed.indexOf("{", start + 1), tries++) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < trimmed.length; i++) {
      const c = trimmed[i];
      if (inString) {
        if (c === "\\") i++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        const found = tryParse(trimmed.slice(start, i + 1));
        if (found) return found;
        break;
      }
    }
  }
  return null;
}

/** Asks twice when the answer has no JSON or the wrong shape; models sometimes wrap or cut it off. */
export async function askJson<T>(ask: () => Promise<string>, contract: JsonContract<T>): Promise<T> {
  let problem = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const answer = await ask();
    const json = extractJsonObject(answer);
    if (!json) { problem = `no JSON in the answer: "${answer.trim().slice(0, 160)}"`; continue; }
    const r = contract.check(json);
    if ("value" in r) return r.value;
    problem = `the ${contract.name} JSON didn't fit: ${r.problem}`;
  }
  throw new LlmError(`${problem} (asked twice)`);
}

/** Flags that keep the character's model calls to the prompt they're given.
 * Without --setting-sources "", the CLI adds the user's hooks and plugins and
 * any CLAUDE.md above the working directory (in Mana, the vault's: the
 * workshop's instructions), all of which the character would read as context.
 * No tools and no MCP servers either. */
export const ISOLATED_ARGS = ["--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands"];

/** Mana's cockpit runner: dashboard/src/lib/ai/claude.ts runClaudeJson. A
 * model given as a function is read on every call, so a settings change applies. */
export function fromRunClaudeJson(
  runClaudeJson: <T>(args: string[], check: (v: Record<string, unknown>) => Checked<T>, timeoutMs?: number) => Promise<T>,
  model?: string | (() => string | undefined),
): Llm {
  return {
    json: (task, contract) => {
      const m = typeof model === "function" ? model() : model;
      return runClaudeJson(["-p", task.user, "--system-prompt", withSchema(task.system, contract), ...ISOLATED_ARGS, "--no-session-persistence", ...(m ? ["--model", m] : [])], v => contract.check(v));
    },
  };
}

/** The Claude CLI doesn't enforce a schema, so it's stated in the prompt as well. */
function withSchema(system: string, contract: JsonContract<unknown>): string {
  return `${system}

The answer must be one JSON object matching this JSON schema:
${JSON.stringify(contract.schema)}`;
}

/** Mana's memory providers (memory-provider.ts generateMemoryResponse), which
 * fall back from Codex to Claude. Fine for extraction; prefer
 * fromRunClaudeJson for the self-description so it's in the chat model's words. */
export function fromMemoryProvider(
  generate: (messages: Array<{ role: string; content: string }>, contract: { schema: Record<string, unknown>; validate(text: string): string }) => Promise<string>,
): Llm {
  return {
    async json(task, contract) {
      const raw = await generate([{ role: "system", content: task.system }, { role: "user", content: task.user }], {
        schema: contract.schema,
        validate(text) {
          const json = extractJsonObject(text);
          if (!json) throw new Error("no JSON");
          const r = contract.check(json);
          if ("problem" in r) throw new Error(r.problem);
          return JSON.stringify(r.value);
        },
      });
      return JSON.parse(raw);
    },
  };
}

/** A standalone `claude -p` runner, on the account this Mana runs Claude on (ai/claude.ts). */
export function claudeCliLlm({ bin, model = process.env.MANA_CHARACTER_MODEL, timeoutMs = 4 * 60_000 }: { bin?: string; model?: string; timeoutMs?: number } = {}): Llm {
  const run = (system: string, user: string) => new Promise<string>((resolve, reject) => {
    const args = ["-p", "--output-format", "json", ...ISOLATED_ARGS, "--no-session-persistence", "--system-prompt", system, ...(model ? ["--model", model] : [])];
    const child = spawnClaude(args, { bin, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, FORCE_COLOR: "0", CLAUDECODE: "" } });
    let out = "", err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    child.stderr.on("data", (b: Buffer) => { err = (err + b.toString()).slice(-2000); });
    child.on("error", e => { clearTimeout(timer); reject(new LlmError(`couldn't start ${bin ?? "claude"}: ${e.message}`)); });
    child.on("close", code => {
      clearTimeout(timer);
      try {
        const env = JSON.parse(out.trim()) as { result?: unknown; is_error?: boolean };
        if (env.is_error || code !== 0) return reject(new LlmError(`claude failed: ${String(env.result ?? `exit ${code}`)}`));
        resolve(typeof env.result === "string" ? env.result : JSON.stringify(env.result));
      } catch { reject(new LlmError(`claude exited ${code} with no answer: ${(err || out).slice(-300)}`)); }
    });
    child.stdin.end(user);
  });
  return { json: (task, contract) => askJson(() => run(withSchema(task.system, contract), task.user), contract) };
}
