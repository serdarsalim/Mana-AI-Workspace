// Dev mode (MANA_ENV=dev): the cockpit on the owner's Mac, running the dev
// clone's code against a sandboxed copy of production data
// (scripts/dev/pull-prod-data.sh). Off unless MANA_ENV=dev, so production
// behaves exactly as before.
//
// When it's on, nothing leaves the machine and nothing runs on its own:
//   - no timers or background loops: every start site asks devSkip() first
//   - fetch and every node socket (http, https, tls, net, undici) refuse
//     non-loopback hosts with a logged error
//   - external CLIs (claude, codex, ssh, node scripts, ...) don't start; only
//     `which`, `unzip` and read-only git do
//   - git commits are logged no-ops (git-history.ts)
//   - the server binds 127.0.0.1 and refuses to boot unless MANA_DATA_ROOT
//     names a sandbox and every data path is outside the code checkout
//
// server.ts imports this module FIRST, so the guards are in place before any
// other module captures child_process or fetch (mentor.ts runs
// promisify(exec) at import time).

import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { manaPaths } from "./paths";

export const DEV = process.env.MANA_ENV === "dev";

const skipped: string[] = [];
let bannerShown = false;

/** True in dev mode, after noting that `what` stays off (in the banner, or
 * as a log line once the banner is out). Call it where a timer, loop or
 * background job would start: `if (devSkip("…")) return;` */
export function devSkip(what: string): boolean {
  if (!DEV) return false;
  skipped.push(what);
  if (bannerShown) console.log(`[dev] off: ${what}`);
  return true;
}

/** What devSkip has turned off so far, for the startup banner. */
export function devSkipped(): readonly string[] {
  return skipped;
}

/** The message a dev-mode stub gives instead of a model's answer. */
export const DEV_MODEL_OFF = "Dev mode: Claude is off here. This is the local dev copy of Mana with a snapshot of production data, so chat, the companion and every other model call stay off. Test the conversation on production after shipping.";

// ── loopback ────────────────────────────────────────────────────────────────

export function isLoopbackHost(host: string | null | undefined): boolean {
  if (!host) return true; // node connects to localhost when no host is given
  let h = host.trim().toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h === "::1" || h === "0:0:0:0:0:0:0:1" || h === "::" || h === "0.0.0.0") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) || /^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

function blockedNetwork(target: string): Error {
  return Object.assign(new Error(`dev mode: outbound connection to ${target} blocked (MANA_ENV=dev)`), { code: "EDEVBLOCKED" });
}

// ── external commands ───────────────────────────────────────────────────────

const READ_ONLY_GIT = new Set(["rev-parse", "log", "show", "status", "diff", "ls-files", "cat-file", "blame", "rev-list", "for-each-ref", "describe"]);

interface Command { name: string; args: readonly string[]; opaque?: boolean }

/** Which commands dev mode lets through: nothing that talks to a model, the
 * network or another machine, and nothing that writes to git. */
export function commandAllowed(cmd: Command): boolean {
  if (cmd.opaque) return false;
  if (cmd.name === "which" || cmd.name === "unzip") return true;
  if (cmd.name !== "git") return false;
  for (let i = 0; i < cmd.args.length; i++) {
    const a = cmd.args[i]!;
    if (a === "-C" || a === "-c") { i++; continue; }
    if (a.startsWith("-")) continue;
    return READ_ONLY_GIT.has(a);
  }
  return false;
}

function fromShell(line: string): Command {
  const words = String(line).trim().split(/\s+/);
  // Pipes, redirects, substitutions: can't vouch for what runs, so block.
  return { name: path.basename(words[0] || ""), args: words.slice(1), opaque: /[;&|`$<>()\n]/.test(line) };
}

function fromArgv(file: string, args: unknown, shell: unknown): Command {
  const argv = Array.isArray(args) ? args.map(String) : [];
  return shell ? fromShell([file, ...argv].join(" ")) : { name: path.basename(String(file)), args: argv };
}

// A command that can't exist: running it instead of the blocked one gives
// callers a real ENOENT failure through their usual error paths.
const blockedBin = (name: string) => `dev-mode-blocked:${name || "command"}`;

function logBlocked(cmd: Command): void {
  console.warn(`[dev] blocked command: ${cmd.name}${cmd.args.length ? ` (+${cmd.args.length} args)` : ""} (external CLIs are off in dev mode)`);
}

type Opts = Record<string, unknown> | undefined;
const optsOf = (v: unknown): Opts => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
// Only the options that shape the result; cwd/env/shell/detached could change how the stub fails.
const stubOpts = (o: Opts) => (o ? { stdio: o.stdio, encoding: o.encoding } : {}) as never;

/* eslint-disable @typescript-eslint/no-explicit-any */
function installCommandGuard(): void {
  const cp = childProcess as any;
  const real = { spawn: cp.spawn, spawnSync: cp.spawnSync, exec: cp.exec, execSync: cp.execSync, execFile: cp.execFile, execFileSync: cp.execFileSync, fork: cp.fork };

  cp.spawn = function spawn(file: string, args?: unknown, options?: unknown) {
    const opts = optsOf(Array.isArray(args) ? options : args);
    const cmd = fromArgv(file, args, opts?.shell);
    if (commandAllowed(cmd)) return real.spawn.apply(this, arguments as any);
    logBlocked(cmd);
    return real.spawn(blockedBin(cmd.name), [], stubOpts(opts));
  };
  cp.spawnSync = function spawnSync(file: string, args?: unknown, options?: unknown) {
    const opts = optsOf(Array.isArray(args) ? options : args);
    const cmd = fromArgv(file, args, opts?.shell);
    if (commandAllowed(cmd)) return real.spawnSync.apply(this, arguments as any);
    logBlocked(cmd);
    return real.spawnSync(blockedBin(cmd.name), [], stubOpts(opts));
  };
  cp.execSync = function execSync(command: string, options?: unknown) {
    const cmd = fromShell(command);
    if (commandAllowed(cmd)) return real.execSync.apply(this, arguments as any);
    logBlocked(cmd);
    return real.execFileSync(blockedBin(cmd.name), [], stubOpts(optsOf(options)));
  };
  cp.execFileSync = function execFileSync(file: string, args?: unknown, options?: unknown) {
    const opts = optsOf(Array.isArray(args) ? options : args);
    const cmd = fromArgv(file, args, opts?.shell);
    if (commandAllowed(cmd)) return real.execFileSync.apply(this, arguments as any);
    logBlocked(cmd);
    return real.execFileSync(blockedBin(cmd.name), [], stubOpts(opts));
  };
  const exec = function exec(this: unknown, command: string, ...rest: unknown[]) {
    const cmd = fromShell(command);
    if (commandAllowed(cmd)) return real.exec.call(this, command, ...rest);
    logBlocked(cmd);
    const cb = typeof rest[rest.length - 1] === "function" ? rest.pop() : undefined;
    return real.execFile(blockedBin(cmd.name), [], stubOpts(optsOf(rest[0])), cb);
  };
  const execFile = function execFile(this: unknown, file: string, ...rest: unknown[]) {
    const args = Array.isArray(rest[0]) ? rest[0] : undefined;
    const opts = optsOf(args ? rest[1] : rest[0]);
    const cmd = fromArgv(file, args, opts?.shell);
    if (commandAllowed(cmd)) return real.execFile.call(this, file, ...rest);
    logBlocked(cmd);
    const cb = typeof rest[rest.length - 1] === "function" ? rest[rest.length - 1] : undefined;
    return real.execFile(blockedBin(cmd.name), [], stubOpts(opts), cb);
  };
  // promisify(exec) resolves to { stdout, stderr } through this symbol; keep it.
  for (const fn of [exec, execFile] as any[]) {
    fn[promisify.custom] = (...args: unknown[]) => new Promise((resolve, reject) => {
      fn(...args, (err: any, stdout: unknown, stderr: unknown) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr })));
    });
  }
  cp.exec = exec;
  cp.execFile = execFile;
  cp.fork = function fork(modulePath: string) {
    logBlocked({ name: `node ${path.basename(String(modulePath))}`, args: [] });
    return real.spawn(blockedBin("node"), [], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  };
}

// ── network ─────────────────────────────────────────────────────────────────

function installNetworkGuard(): void {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async function fetch(input: any, init?: any) {
    let url: URL | null = null;
    try { url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input?.url); } catch { /* let fetch report it */ }
    if (url && !isLoopbackHost(url.hostname)) {
      console.warn(`[dev] blocked fetch: ${url.protocol}//${url.host}${url.pathname}`);
      throw new TypeError(`dev mode: outbound request to ${url.host} blocked (MANA_ENV=dev)`, { cause: blockedNetwork(url.host) });
    }
    return realFetch(input, init);
  } as typeof fetch;

  // Every node socket goes through Socket#connect: http, https, tls, net and
  // undici (which also backs fetch and WebSocket). net.connect() passes its
  // arguments pre-normalized as [options, callback].
  const proto = net.Socket.prototype as any;
  const realConnect = proto.connect;
  proto.connect = function connect(...args: any[]) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    let host: string | undefined;
    let port: unknown;
    if (first && typeof first === "object") {
      if (first.path) return realConnect.apply(this, args); // unix socket
      host = first.host;
      port = first.port;
    } else if (typeof first === "string" && !/^\d+$/.test(first)) {
      return realConnect.apply(this, args); // unix socket path
    } else {
      port = first;
      host = typeof args[1] === "string" ? args[1] : undefined;
    }
    if (isLoopbackHost(host)) return realConnect.apply(this, args);
    const target = `${host}:${port}`;
    console.warn(`[dev] blocked outbound connection: ${target}`);
    process.nextTick(() => this.destroy(blockedNetwork(target)));
    return this;
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ── sandbox check ───────────────────────────────────────────────────────────

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** The data folder must be set, and every data path outside the code checkout
 * and off the production mount, or dev would write into tracked files or production. */
function sandboxProblems(): string[] {
  const p = manaPaths();
  const problems: string[] = [];
  if (!p.data) problems.push("MANA_DATA_ROOT is not set");
  const data = { vault: p.vault, db: p.db, uploads: p.uploads, books: p.privateBooks, "OpenAI login": p.openaiAuth, proposals: p.proposals };
  for (const [name, value] of Object.entries(data)) {
    const abs = path.resolve(value);
    if (inside(abs, p.code)) problems.push(`the ${name} (${abs}) is inside the code checkout (${p.code})`);
    if (inside(abs, "/Volumes")) problems.push(`the ${name} points at a mounted volume (${abs}); production lives there`);
  }
  if (process.env.MANA_PUBLIC_MODE === "1") problems.push("MANA_PUBLIC_MODE=1 makes no sense on a local dev server");
  return problems;
}

if (DEV) {
  const problems = sandboxProblems();
  if (problems.length) {
    console.error(`[dev] refusing to start: ${problems.join("; ")}.\n[dev] Start dev mode with scripts/dev/server.sh (or start-dev.command), which points MANA_DATA_ROOT at the sandbox.`);
    process.exit(1);
  }
  installCommandGuard();
  installNetworkGuard();
  syncBuiltinESMExports();
}

/** The startup banner: where dev reads and writes, and what's off. */
export function devBanner(o: { url: string; vault: string; db: string; uploads: string; code: string }): string {
  bannerShown = true;
  const line = "─".repeat(72);
  return [
    line,
    `  MANA DEV MODE  ·  ${o.url}  ·  local only, not production`,
    `  code     ${o.code}`,
    `  vault    ${o.vault}`,
    `  db       ${o.db}`,
    `  uploads  ${o.uploads}`,
    "  off:",
    ...skipped.map(s => `    - ${s}`),
    "  guards:",
    "    - outbound network: fetch and every node socket refuse non-loopback hosts",
    "    - external CLIs: claude, codex, ssh, node scripts and the rest don't start (which, unzip, read-only git do)",
    "    - models: chat and the companion answer with a dev-mode notice; ChatGPT OAuth and the embedding model are off",
    "    - git: commits from the cockpit are logged no-ops",
    line,
  ].join("\n");
}
