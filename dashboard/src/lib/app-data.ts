// The owner's app data lives in the vault, out of the code folders (lib/paths.ts APP_DATA,
// docs/decisions/0049). moveAppData runs on every cockpit start, before it serves: each piece still in
// its old place inside tools/, dashboard/ or mcp/ moves to its new place.
//
//   - Data the vault repo tracks (apps/) moves the way git mv moves it: the files git tracked under the
//     old place are committed under the new one, in one commit in the vault repo. Files git didn't track
//     move along and stay untracked.
//   - Private data (.mana/, gitignored) is renamed. If git tracked it in its old place, the commit
//     records that file as gone.
//   - When the new place already exists it is kept, and the old one stays where it is, with a line in the
//     log on every start until someone looks at it. An old place that is an empty folder is removed.
//
// A second run finds nothing to move. A commit that failed (git busy) is made on the next start: the
// tracked files still missing from their old place, with their counterpart in the new one, are the move.
// No commit in dev mode, outside a git repo, or when the vault is only a folder inside another repo.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { APP_DATA, LEGACY_APP_DATA, isTrackedAppData, type AppDataKey } from "./paths";

export interface AppDataPlace { key: AppDataKey; from: string; to: string }
export interface AppDataResult {
  /** vault-relative moves made in this run */
  moved: Array<{ from: string; to: string }>;
  /** old places left as they are because the new one exists */
  leftovers: string[];
  /** the vault commit recording the move, if one was made */
  commit: string | null;
  errors: string[];
}

export const APP_DATA_COMMIT = "Move app data out of the code folders";

/** Every piece of app data with its old and new place, vault-relative: the owner's, then each member's
 * canvas (members keep only their canvas in users/<slug>/). */
export function appDataPlaces(vault: string): AppDataPlace[] {
  const out: AppDataPlace[] = (Object.keys(APP_DATA) as AppDataKey[]).map((key) => ({ key, from: LEGACY_APP_DATA[key], to: APP_DATA[key] }));
  let members: string[] = [];
  try {
    members = fs.readdirSync(path.join(vault, "users"), { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name).sort();
  } catch { /* no members */ }
  for (const slug of members) out.push({ key: "canvas", from: `users/${slug}/${LEGACY_APP_DATA.canvas}`, to: `users/${slug}/${APP_DATA.canvas}` });
  return out;
}

const exists = (abs: string): boolean => { try { fs.lstatSync(abs); return true; } catch { return false; } };
const emptyDir = (abs: string): boolean => { try { return fs.statSync(abs).isDirectory() && fs.readdirSync(abs).length === 0; } catch { return false; } };

/** Remove the folders a move emptied, up to (never including) the vault itself. */
function pruneEmpty(vault: string, dir: string): void {
  const root = path.resolve(vault);
  for (let d = path.resolve(dir); d !== root && d.startsWith(root + path.sep) && emptyDir(d); d = path.dirname(d)) {
    try { fs.rmdirSync(d); } catch { return; }
  }
}

const git = (vault: string, args: string[]): string =>
  execFileSync("git", args, { cwd: vault, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** The vault is a git repo's top folder (never a folder inside the code's or any other repo). */
export function isVaultRepo(vault: string): boolean {
  try { return fs.realpathSync(git(vault, ["rev-parse", "--show-toplevel"]).trim()) === fs.realpathSync(vault); } catch { return false; }
}

const tracked = (vault: string, rel: string): string[] =>
  git(vault, ["ls-files", "-z", "--", rel]).split("\0").filter(Boolean);

export function moveAppData(vault: string, opts: { git: boolean; log?: (line: string) => void }): AppDataResult {
  const log = opts.log ?? ((line: string) => console.log(line));
  const result: AppDataResult = { moved: [], leftovers: [], commit: null, errors: [] };
  const places = appDataPlaces(vault);
  const repo = opts.git && isVaultRepo(vault);
  // What git tracks under each old place, read before anything moves.
  const before = new Map<string, string[]>();
  if (repo) {
    for (const p of places) {
      try { before.set(p.from, tracked(vault, p.from)); } catch (e) { result.errors.push(`git ls-files ${p.from}: ${(e as Error).message}`); }
    }
  }

  for (const p of places) {
    const from = path.join(vault, p.from), to = path.join(vault, p.to);
    if (!exists(from)) continue;
    if (exists(to)) {
      if (emptyDir(from)) {
        try { fs.rmdirSync(from); pruneEmpty(vault, path.dirname(from)); log(`[app-data] removed the empty ${p.from}: ${p.to} holds it`); } catch { /* leave it */ }
        continue;
      }
      result.leftovers.push(p.from);
      log(`[app-data] left ${p.from} where it is: ${p.to} already exists. Look at both and remove the one not wanted.`);
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true, ...(isTrackedAppData(p.key) ? {} : { mode: 0o700 }) });
      fs.renameSync(from, to);
      pruneEmpty(vault, path.dirname(from));
      result.moved.push({ from: p.from, to: p.to });
      log(`[app-data] moved ${p.from} to ${p.to}`);
    } catch (e) {
      result.errors.push(`${p.from}: ${(e as Error).message}`);
      log(`[app-data] could not move ${p.from} to ${p.to}: ${(e as Error).message}`);
    }
  }

  if (!repo) return result;
  // The commit: each file git tracked in an old place that is gone from there and has its counterpart in the
  // new place. Tracked data joins the index under its new name; private data is only recorded as gone.
  const paths: string[] = [], added: string[] = [];
  for (const p of places) {
    for (const file of before.get(p.from) ?? []) {
      const now = path.join(p.to, path.relative(p.from, file));
      if (exists(path.join(vault, file)) || !exists(path.join(vault, now))) continue;
      paths.push(file);
      if (isTrackedAppData(p.key)) added.push(now);
    }
  }
  if (!paths.length) return result;
  try {
    if (added.length) git(vault, ["add", "--", ...added]);
    git(vault, ["commit", "-q", "-m", APP_DATA_COMMIT, "--", ...paths, ...added]);
    result.commit = git(vault, ["rev-parse", "HEAD"]).trim();
    log(`[app-data] committed the move in the vault repo (${result.commit.slice(0, 8)}, ${paths.length} file${paths.length === 1 ? "" : "s"})`);
  } catch (e) {
    const why = (e as { stderr?: string }).stderr?.trim() || (e as Error).message;
    result.errors.push(`commit: ${why}`);
    log(`[app-data] the move is on disk, but its commit failed; the next start tries again: ${why}`);
  }
  return result;
}
