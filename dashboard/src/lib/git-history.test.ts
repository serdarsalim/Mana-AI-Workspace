// Run: pnpm test (from dashboard/)
// Vault commits land in the vault's own repo (git-history.ts). With code and data apart, saving an app's
// data file commits in the vault repo and the code repo gets nothing; a vault that is only a folder inside the
// code checkout gets no commit and no history from the repo around it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { commitFile, fileAt, fileHistory } from "./git-history";
import { APP_DATA, manaPaths } from "./paths";

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mana-two-repos-")));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const put = (root: string, rel: string, body: string) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), body); };
const repo = (dir: string, files: Record<string, string>) => {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Mana test"); git(dir, "config", "user.email", "test@example.com"); git(dir, "config", "commit.gpgsign", "false");
  for (const [rel, body] of Object.entries(files)) put(dir, rel, body);
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "seed");
  return dir;
};
const FILE = APP_DATA.floorPlan; // any app data file in the vault
// An app saving its data: write the file, commit it with the vault's history.
const save = async (vault: string, body: string) => { put(vault, FILE, body); return commitFile(vault, FILE, "App: save data"); };

try {
  // Two repos: the code checkout and, in the data folder next to it, the vault.
  const code = repo(path.join(tmp, "code"), { "dashboard/package.json": "{}\n", "tools/example/notes.md": "# notes\n" });
  const data = path.join(tmp, "data");
  const vault = repo(path.join(data, "vault"), { "00_Core/context.md": "# context\n" });
  const apart = manaPaths({ MANA_CODE_ROOT: code, MANA_DATA_ROOT: data });
  assert.equal(apart.vault, vault);
  const codeHead = git(code, "rev-parse", "HEAD"), vaultHead = git(vault, "rev-parse", "HEAD");

  assert.ok(await save(apart.vault, "{\"rev\":1}\n"));
  assert.equal(git(vault, "rev-list", "--count", `${vaultHead}..HEAD`), "1", "the save is one commit in the vault repo");
  assert.equal(git(vault, "log", "-1", "--format=%s"), "App: save data");
  assert.equal(git(vault, "show", "--name-only", "--format=", "HEAD"), FILE);
  assert.equal(git(code, "rev-parse", "HEAD"), codeHead, "the code repo gets no commit");
  assert.equal(git(code, "status", "--porcelain"), "", "and no changed file");
  assert.equal((await fileHistory(vault, FILE)).length, 1);

  // A data folder inside the code checkout whose vault is no repo of its own: the save is on disk, gets no
  // commit, and the code repo around it gets nothing, not even a staged file.
  const inside = manaPaths({ MANA_CODE_ROOT: code, MANA_DATA_ROOT: path.join(code, "data") }).vault;
  mkdirSync(inside, { recursive: true });
  assert.equal(await save(inside, "{\"rev\":1}\n"), null, "no commit");
  assert.ok(existsSync(path.join(inside, FILE)), "the save itself is on disk");
  assert.equal(git(code, "rev-parse", "HEAD"), codeHead, "the code repo around it gets no commit");
  assert.equal(git(code, "diff", "--cached", "--name-only"), "", "and nothing staged");
  assert.deepEqual(await fileHistory(inside, FILE), [], "no history borrowed from the code repo");
  assert.equal(await fileAt(inside, "tools/example/notes.md", codeHead), null, "no code file read through the vault");

  // The same folder as a repo of its own: its saves commit there, still nothing in the code repo.
  repo(inside, {});
  assert.ok(await save(inside, "{\"rev\":2}\n"));
  assert.equal(git(inside, "log", "-1", "--format=%s"), "App: save data");
  assert.equal(git(code, "rev-parse", "HEAD"), codeHead);

  // A path that leaves its root is refused before git runs.
  put(tmp, "outside.md", "outside\n");
  assert.equal(await commitFile(vault, "../outside.md", "escape"), null);
  assert.equal(await commitFile(vault, path.join(tmp, "outside.md"), "escape"), null);
  assert.equal(git(vault, "log", "-1", "--format=%s"), "App: save data");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log("git history: vault saves commit in the vault repo, never in the code repo; a vault inside the checkout gets no commit.");
