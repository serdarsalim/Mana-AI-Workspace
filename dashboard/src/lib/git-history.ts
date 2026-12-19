// Thin wrapper around `git` for the agent-doc version-control feature and
// the floor plan's history. Every call names a root (the vault, or the code
// root for a tool persona in the one-folder layout) and a path relative to it.
// A root must be the top folder of its own git repo: a vault edit commits in
// the vault's repo and never in an enclosing one, such as the code checkout
// when a data folder sits inside it (lib/paths.ts).
//
// Designed to fail gracefully: if git isn't installed or the root isn't its
// own repo, every function returns null/[] instead of throwing — the
// settings panel just hides the history UI in that case.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DEV } from "./dev-mode";

import type { FileHistoryEntry } from "@/types";

interface RunOptions {
  cwd: string;
  input?: string;
  captureStderr?: boolean;
  timeoutMs?: number;
}

interface RunResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
}

function run(args: readonly string[], opts: RunOptions): Promise<RunResult> {
  const { cwd, input, captureStderr = false, timeoutMs = 8000 } = opts;
  return new Promise<RunResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let done = false;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn("git", [...args], { cwd, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      resolve({ ok: false, code: -1, stdout: "", stderr: msg });
      return;
    }
    const timer = setTimeout(() => {
      if (done) return;
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      resolve({ ok: false, code: -1, stdout, stderr: stderr + "\n[git timed out]" });
      done = true;
    }, timeoutMs);

    // stdio shape ["pipe","pipe","pipe"] guarantees these streams exist,
    // but guard for the type-level `| null` just in case.
    child.stdout?.on("data", (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on("data", (d: Buffer) => { if (captureStderr) stderr += d.toString(); });
    child.on("error", (e: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok: false, code: -1, stdout, stderr: e.message });
    });
    child.on("close", (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const exit = code ?? -1;
      resolve({ ok: exit === 0, code: exit, stdout, stderr });
    });

    if (input != null) {
      try {
        child.stdin?.write(input);
        child.stdin?.end();
      } catch { /* ignore */ }
    } else {
      child.stdin?.end();
    }
  });
}

/** root is the top folder of its own repo and relPath stays inside it. Checked before every call, so no
 * path or folder layout can send a vault commit (or a history read) to another repo. */
async function ownRepo(root: string, relPath: string, why: string): Promise<boolean> {
  const rel = path.normalize(relPath);
  if (path.isAbsolute(rel) || rel === ".." || rel.startsWith(`..${path.sep}`)) return false;
  const top = await run(["rev-parse", "--show-toplevel"], { cwd: root });
  if (!top.ok) return false;
  let same = false;
  try { same = fs.realpathSync(top.stdout.trim()) === fs.realpathSync(root); } catch { /* gone */ }
  if (!same && why === "commit") console.error(`[git] no commit for ${relPath}: ${root} is not its own repo (it sits in ${top.stdout.trim()})`);
  return same;
}

// Idempotently commit changes to a specific file. Returns the resulting
// sha (or null if nothing was changed or git failed).
export async function commitFile(
  vaultRoot: string,
  relPath: string,
  message: string,
): Promise<string | null> {
  // Dev mode never writes to git: the edit stays in the sandbox, uncommitted.
  if (DEV) {
    console.log(`[dev] git commit skipped: ${relPath} ("${message}")`);
    return null;
  }
  // Only in the root's own repo; no noisy errors when there is none.
  if (!await ownRepo(vaultRoot, relPath, "commit")) return null;

  // Skip the commit if the working tree is clean for this file.
  const status = await run(["status", "--porcelain", "--", relPath], { cwd: vaultRoot });
  if (!status.ok) return null;
  if (!status.stdout.trim()) return null; // no change

  const add = await run(["add", "--", relPath], { cwd: vaultRoot });
  if (!add.ok) return null;

  // Use --no-verify NOT enabled — let hooks run normally. Caller's env may
  // configure signing; we don't override either way.
  const commit = await run(
    ["commit", "-m", message, "--", relPath],
    { cwd: vaultRoot, captureStderr: true },
  );
  if (!commit.ok) return null;

  const sha = await run(["rev-parse", "HEAD"], { cwd: vaultRoot });
  return sha.ok ? sha.stdout.trim() : null;
}

// Return the last N commits touching the file, newest first.
export async function fileHistory(
  vaultRoot: string,
  relPath: string,
  limit: number = 30,
): Promise<FileHistoryEntry[]> {
  if (!await ownRepo(vaultRoot, relPath, "history")) return [];
  const SEP = "\x1f"; // unit separator — unlikely to appear in messages
  const fmt = `%H${SEP}%h${SEP}%ct${SEP}%s`;
  const res = await run(
    ["log", "-n", String(limit), `--pretty=format:${fmt}`, "--", relPath],
    { cwd: vaultRoot },
  );
  if (!res.ok) return [];
  const out: FileHistoryEntry[] = [];
  for (const line of res.stdout.split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split(SEP);
    const sha = parts[0];
    const shortSha = parts[1];
    const ts = parts[2];
    if (sha == null || shortSha == null || ts == null) continue;
    const message = parts.slice(3).join(SEP);
    out.push({ sha, shortSha, timestamp: Number(ts) || 0, message });
  }
  return out;
}

// Return the file content at a given sha. Null if not found.
export async function fileAt(
  vaultRoot: string,
  relPath: string,
  sha: string,
): Promise<string | null> {
  if (!/^[a-f0-9]{7,40}$/i.test(sha)) return null;
  if (!await ownRepo(vaultRoot, relPath, "read")) return null;
  const res = await run(["show", `${sha}:${relPath}`], { cwd: vaultRoot });
  if (!res.ok) return null;
  return res.stdout;
}
