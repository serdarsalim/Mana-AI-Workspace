// Every claude CLI call the cockpit and its scripts make starts here: which binary, the env it runs
// with, and where the call goes when Claude is off.
//
// The CLI runs in every mode, so prompts and flags stay as they are. What changes is its env:
//   subscription  no ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN reaches it, so it runs on its own login
//                 and a stray key in the environment can never bill the owner;
//   api-key       ANTHROPIC_API_KEY is the owner's key (the CLI always uses it in -p mode);
//   off           nothing starts. A one-shot call runs on OpenAI instead when OpenAI is on (standin.ts);
//                 anything else gets a child that fails with one plain error, which callers already
//                 handle the way they handle a missing binary.
//
// runClaude below pins the model (MANA_PUBLISHER_MODEL, default claude-opus-5-6, which needs CLI
// 2.1.354 or later), so an eval result still means the same thing after a CLI upgrade, and asks for the CLI's JSON
// envelope, so a failure carries its real cause instead of an empty string.
import { spawn, execFile, type ChildProcessWithoutNullStreams, type ExecFileOptions, type SpawnOptions, type StdioOptions } from "node:child_process";
import { accessSync, constants, mkdtempSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEV, DEV_MODEL_OFF } from "../dev-mode";
import { AI_KEY_ENV } from "./config";
import { AiProviderOffError, aiConfig, claudeUnavailable, openaiUnavailable, redactSecrets } from "./state";
import { failedChild, scriptedChild } from "./child";
import { standInEnvelope, standInFor, type StandIn } from "./standin";
import { runResponses } from "./openai";
import type { AiConfig } from "./config";

const executable = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** Where an installed claude usually lives, after PATH. */
export const CLAUDE_INSTALL_PLACES = (): string[] => [
  path.join(os.homedir(), ".npm-global/bin/claude"),
  "/usr/local/bin/claude",
  "/opt/homebrew/bin/claude",
  path.join(os.homedir(), ".local/bin/claude"),
  path.join(os.homedir(), ".claude/local/claude"),
];

/** MANA_CLAUDE_BIN, else the first claude on `searchPath` (what `which claude` finds), else the usual
 * install places, else plain "claude", which fails cleanly with ENOENT if it isn't there. The tools'
 * twin (mcp/src/ai.js) finds it the same way. */
export function findClaudeBin({ env = process.env, searchPath = env.PATH }: { env?: NodeJS.ProcessEnv; searchPath?: string } = {}): string {
  if (env.MANA_CLAUDE_BIN?.trim()) return env.MANA_CLAUDE_BIN;
  for (const dir of String(searchPath || "").split(path.delimiter)) {
    if (dir && executable(path.join(dir, "claude"))) return path.join(dir, "claude");
  }
  for (const c of CLAUDE_INSTALL_PLACES()) if (executable(c)) return c;
  return "claude";
}
export const CLAUDE_BIN = findClaudeBin();

/** Claude Code switches that route calls to a cloud provider; no mode uses them. */
export const CLOUD_PROVIDER_ENV = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"] as const;

export const PUBLISHER_MODEL = (process.env.MANA_PUBLISHER_MODEL || "claude-opus-5-6").trim();

/** The env a claude child gets: `base` (the caller's, process.env by default) with the Anthropic
 * credentials set for this mode and Mana's own key variables removed. */
export function claudeChildEnv(base: NodeJS.ProcessEnv = process.env, cfg: AiConfig = aiConfig()): NodeJS.ProcessEnv {
  const env = { ...base };
  for (const k of AI_KEY_ENV) delete env[k];
  delete env.ANTHROPIC_AUTH_TOKEN; // it outranks ANTHROPIC_API_KEY, so it goes in both modes
  // A cloud-provider switch would send the call to Bedrock, Vertex or Foundry instead of either mode.
  for (const k of CLOUD_PROVIDER_ENV) delete env[k];
  if (cfg.claude === "api-key" && cfg.anthropicApiKey) env.ANTHROPIC_API_KEY = cfg.anthropicApiKey;
  else delete env.ANTHROPIC_API_KEY;
  return env;
}

/** How a claude call runs right now: the CLI, its stand-in on OpenAI, or not at all. */
export type ClaudeRoute = { kind: "claude" } | { kind: "stand-in"; standIn: StandIn } | { kind: "off"; error: AiProviderOffError };

export function claudeRoute(args: string[], what?: string): ClaudeRoute {
  if (DEV) return { kind: "off", error: new AiProviderOffError(DEV_MODEL_OFF) };
  const off = claudeUnavailable(what);
  if (!off) return { kind: "claude" };
  const standIn = openaiUnavailable("fill") ? null : standInFor(args);
  return standIn ? { kind: "stand-in", standIn } : { kind: "off", error: off };
}

export interface ClaudeSpawnOptions extends Omit<SpawnOptions, "env"> {
  /** The env to start from; claudeChildEnv sets the credentials on top. Default process.env. */
  env?: NodeJS.ProcessEnv;
  /** A binary other than CLAUDE_BIN (a test's stub, a caller's own setting). */
  bin?: string;
  /** The feature, for the "Claude is off" message: "Mana's chat runs on Claude, and …". */
  what?: string;
}

const STAND_IN_TIMEOUT_MS = 10 * 60 * 1000;
const stdinPiped = (stdio: StdioOptions | undefined) => {
  const first = Array.isArray(stdio) ? stdio[0] : stdio;
  return first === undefined || first === null || first === "pipe" || first === "overlapped";
};

function standInChild(s: StandIn, piped: boolean): ChildProcessWithoutNullStreams {
  return scriptedChild(async ({ stdin, signal }) => {
    const started = Date.now();
    const fail = (msg: string) => ({
      stdout: s.output === "json" ? `${standInEnvelope({ result: msg, isError: true, ms: Date.now() - started })}\n` : "",
      stderr: `${msg}\n`,
      code: 1,
    });
    const prompt = s.prompt ?? (piped ? await stdin() : "");
    if (!prompt.trim()) return fail("no prompt was given");
    try {
      const { text } = await runResponses({
        call: "fill", model: s.model, instructions: s.instructions, input: prompt,
        // Claude's schemas weren't written for OpenAI's strict mode, so the schema guides without being enforced.
        schema: s.schema ? { name: "answer", schema: s.schema, strict: false } : null,
        webSearch: s.webSearch, effort: s.effort, timeoutMs: STAND_IN_TIMEOUT_MS, signal,
      });
      if (s.output === "text") return { stdout: `${text}\n`, code: 0 };
      let structured: unknown;
      if (s.schema) { try { structured = JSON.parse(text); } catch { /* the caller finds the JSON in result */ } }
      return { stdout: `${standInEnvelope({ result: text, isError: false, structured, ms: Date.now() - started })}\n`, code: 0 };
    } catch (e) {
      return fail(redactSecrets(e instanceof Error ? e.message : String(e)));
    }
  });
}

function launch(route: ClaudeRoute, args: string[], o: ClaudeSpawnOptions): ChildProcessWithoutNullStreams {
  const { env, bin, what: _what, ...options } = o;
  if (route.kind === "off") return failedChild(route.error);
  if (route.kind === "stand-in") return standInChild(route.standIn, stdinPiped(options.stdio));
  return spawn(bin ?? CLAUDE_BIN, args, { ...options, env: claudeChildEnv(env ?? process.env) }) as ChildProcessWithoutNullStreams;
}

/** Starts `claude <args>` the way this Mana runs Claude. Typed with all three streams; one set to
 * "ignore" is null at runtime, as with spawn. When Claude is off the child fails with the reason as its
 * `error` event, or (a one-shot call, OpenAI on) answers through the stand-in. */
export function spawnClaude(args: string[], o: ClaudeSpawnOptions = {}): ChildProcessWithoutNullStreams {
  return launch(claudeRoute(args, o.what), args, o);
}

/** execFile for a short claude command (`auth status`): the same env, no stand-in. Rejects like a
 * promisified execFile, with stdout and stderr on the error. */
export function execFileClaude(args: string[], o: ExecFileOptions & { bin?: string; what?: string } = {}): Promise<{ stdout: string; stderr: string }> {
  const { bin, what, env, ...options } = o;
  if (DEV) return Promise.reject(new AiProviderOffError(DEV_MODEL_OFF));
  const off = claudeUnavailable(what);
  if (off) return Promise.reject(off);
  return new Promise((resolve, reject) => {
    execFile(bin ?? CLAUDE_BIN, args, { ...options, env: claudeChildEnv(env ?? process.env), encoding: "utf8" }, (err, stdout, stderr) => {
      if (err) return reject(Object.assign(err, { stdout, stderr }));
      resolve({ stdout, stderr });
    });
  });
}

export class ClaudeCliError extends Error {
  override name = "ClaudeCliError";
}

// ── A one-shot call that carries somebody else's words ──────────────────────
// A title, a fixed sentence, a fill: a prompt goes in and one answer comes out. Started as the caller wrote it,
// `claude -p` still has Claude Code's built-in tools, the machine's settings, hooks, plugins, connections and
// CLAUDE.md files, the folder it starts in, and the file behind every @path in the prompt. When the words in the
// prompt aren't the owner's own (a member's task, a shared grocery list, what a WhatsApp chat said), the call runs
// sealed: no tool, no connection, none of the machine's settings, an empty folder, no file for an @path, no session
// kept. Why: docs/decisions/0077-a-members-chat-has-nothing-of-the-machine.md.

/** The flags of a sealed call. */
export const SEALED_FLAGS: readonly string[] = ["--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence"];
/** What a sealed call's env gets on top of the caller's: no CLAUDE.md is loaded, no @path attaches a file. */
export const SEALED_ENV: Readonly<Record<string, string>> = { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1" };
// What a sealed call may still set for itself: the model, a budget, the shape of the answer.
const SEALED_MAY_SET = new Set(["--model", "--max-budget-usd", "--max-turns", "--effort", "--output-format", "--json-schema", "--system-prompt", "--append-system-prompt"]);
const SEALED_VALUE = new Map([["--tools", ""], ["--setting-sources", ""]]);
const SEALED_SWITCH = new Set(["--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]);

/** The caller's args as a sealed call's: the sealed flags right after -p, then the model, budget and format it set,
 *  the prompt last. Throws on anything else, since every other flag hands the call a tool, a folder, a connection,
 *  a session or a permission. */
export function sealedArgs(args: string[]): string[] {
  const kept: string[] = [];
  const prompt: string[] = [];
  let print = false;
  const no = (what: string): never => { throw new ClaudeCliError(`a sealed claude call can't take ${what}`); };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-p" || a === "--print") { print = true; continue; }
    if (SEALED_SWITCH.has(a)) continue;
    if (SEALED_VALUE.has(a)) {
      if (args[++i] !== SEALED_VALUE.get(a)) no(`${a} with a value of its own`);
      continue;
    }
    if (SEALED_MAY_SET.has(a)) {
      if (i + 1 >= args.length) no(`${a} without a value`);
      kept.push(a, args[++i]!);
      continue;
    }
    if (a.startsWith("-")) no(/^--[a-z][a-z-]*$/i.test(a) ? a : "a flag it doesn't know");
    prompt.push(a);
  }
  if (!print) no("a start without -p");
  if (prompt.length > 1) no("more than one prompt");
  return ["-p", ...SEALED_FLAGS, ...kept, ...prompt];
}

let sealedDir: string | null = null;
/** The empty folder sealed calls start in: one a process, made again when it is gone or no longer empty. */
export function sealedFolder(): string {
  const empty = (dir: string) => { try { return readdirSync(dir).length === 0; } catch { return false; } };
  if (!sealedDir || !empty(sealedDir)) sealedDir = mkdtempSync(path.join(os.tmpdir(), "mana-sealed-"));
  return sealedDir;
}

/** How a one-shot call starts. `owner` is true only when the caller knows the words in the prompt are the owner's
 *  own: then it starts as the caller wrote it. Anything else starts sealed. */
export function oneShotStart(owner: unknown, args: string[], env: NodeJS.ProcessEnv = process.env): { args: string[]; env: NodeJS.ProcessEnv; cwd?: string } {
  if (owner === true) return { args, env };
  return { args: sealedArgs(args), env: { ...env, ...SEALED_ENV }, cwd: sealedFolder() };
}

/** spawnClaude for a one-shot call, sealed unless `owner` is true (oneShotStart). */
export function spawnOneShot(owner: unknown, args: string[], o: ClaudeSpawnOptions = {}): ChildProcessWithoutNullStreams {
  if (owner === true) return spawnClaude(args, o);
  const start = oneShotStart(owner, args, o.env ?? process.env);
  return spawnClaude(start.args, { ...o, env: start.env, cwd: start.cwd });
}

type Envelope = { result?: unknown; is_error?: unknown; subtype?: unknown };

const tail = (s: string, n = 300) => {
  const t = redactSecrets(s.trim());
  return t ? ` [stderr: ${t.length > n ? `…${t.slice(-n)}` : t}]` : "";
};

/** Adds --output-format json and --model unless the caller set them. */
function withDefaults(args: string[]): string[] {
  const extra: string[] = [];
  if (!args.includes("--output-format")) extra.push("--output-format", "json");
  if (!args.includes("--model")) extra.push("--model", PUBLISHER_MODEL);
  const at = Math.max(args.indexOf("-p"), args.indexOf("--print"));
  return at >= 0 ? [...args.slice(0, at + 1), ...extra, ...args.slice(at + 1)] : [...extra, ...args];
}

/** Runs the CLI with these args and resolves to the model's final answer (the envelope's `result`).
 * Rejects with the AiProviderOffError when Claude is off and the call has no stand-in, else with a
 * ClaudeCliError naming the cause: the CLI's error (not logged in, budget, API error), a timeout, or a
 * crash, with the last 300 characters of stderr. */
export function runClaude(args: string[], timeoutMs = 8 * 60 * 1000): Promise<string> {
  return runOneShot(true, args, timeoutMs);
}

/** runClaude for a one-shot call, sealed unless `owner` is true (oneShotStart). */
export function runOneShot(owner: unknown, args: string[], timeoutMs = 8 * 60 * 1000): Promise<string> {
  let start: ReturnType<typeof oneShotStart>;
  try { start = oneShotStart(owner, args, { ...process.env, FORCE_COLOR: "0" }); } catch (e) { return Promise.reject(e); }
  const full = withDefaults(start.args);
  const route = claudeRoute(full);
  if (route.kind === "off") return Promise.reject(route.error);
  return new Promise((resolve, reject) => {
    let out = "";
    let err = "";
    let timedOut = false;
    const child = launch(route, full, { stdio: ["ignore", "pipe", "pipe"], env: start.env, ...(start.cwd ? { cwd: start.cwd } : {}) });
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    child.stderr.on("data", (b: Buffer) => { err = (err + b.toString()).slice(-4000); });
    child.on("error", (e) => { clearTimeout(timer); reject(new ClaudeCliError(`couldn't start the claude CLI: ${e.message}`)); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new ClaudeCliError(`claude took longer than ${Math.round(timeoutMs / 1000)}s and was stopped${tail(err)}`));
      let envelope: Envelope | null = null;
      try { envelope = JSON.parse(out.trim()) as Envelope; } catch {}
      if (envelope && typeof envelope === "object" && "result" in envelope) {
        const failed = envelope.is_error === true || code !== 0 || (typeof envelope.subtype === "string" && envelope.subtype.startsWith("error"));
        if (failed) return reject(new ClaudeCliError(`claude failed: ${redactSecrets(String(envelope.result || envelope.subtype || `exit ${code}`))}${tail(err)}`));
        return resolve(typeof envelope.result === "string" ? envelope.result : JSON.stringify(envelope.result));
      }
      reject(new ClaudeCliError(`claude exited with code ${code} and no answer${tail(err || out)}`));
    });
  });
}

/** The JSON object in a model answer: the whole text, a fenced block, or the
 * first balanced {...} that parses. Null when there is none. */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  const tryParse = (s: string) => { try { const v: unknown = JSON.parse(s); return isObject(v) ? v : null; } catch { return null; } };
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1];
  const whole = tryParse(fenced ?? trimmed);
  if (whole) return whole;
  // Scan for balanced braces, ignoring braces inside strings.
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

/** The first {...} object in a model answer, parsed, or null. */
export function parseJsonObject<T>(raw: string): T | null {
  return extractJsonObject(raw) as T | null;
}

/** A shape check: the cleaned value, or why the answer doesn't fit. */
export type Checked<T> = { value: T } | { problem: string };

/** Runs the CLI, finds the answer's JSON and checks its shape. A missing or
 * malformed answer is asked for once more (models sometimes wrap or cut off
 * JSON); a CLI failure isn't, since the second try would fail the same way. */
export function runClaudeJson<T>(args: string[], check: (v: Record<string, unknown>) => Checked<T>, timeoutMs?: number): Promise<T> {
  return runOneShotJson(true, args, check, timeoutMs);
}

/** runClaudeJson for a one-shot call, sealed unless `owner` is true (oneShotStart). */
export async function runOneShotJson<T>(owner: unknown, args: string[], check: (v: Record<string, unknown>) => Checked<T>, timeoutMs?: number): Promise<T> {
  let problem = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const answer = await runOneShot(owner, args, timeoutMs);
    const json = extractJsonObject(answer);
    if (!json) { problem = `the answer had no JSON in it: "${answer.trim().slice(0, 160)}"`; continue; }
    const r = check(json);
    if ("value" in r) return r.value;
    problem = `the answer's JSON didn't fit: ${r.problem}`;
  }
  throw new ClaudeCliError(`${problem} (asked twice)`);
}
