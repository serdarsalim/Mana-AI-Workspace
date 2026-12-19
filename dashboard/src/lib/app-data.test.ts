// Run: pnpm test (from dashboard/)
// Moving app data out of the code folders on start (app-data.ts): tracked data moves in one vault commit,
// private data by rename, a second run does nothing, the new place wins when both exist, and a commit that
// didn't happen is made on the next start.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP_DATA_COMMIT, moveAppData } from "./app-data";
import { APP_DATA, LEGACY_APP_DATA } from "./paths";

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mana-app-data-")));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const put = (root: string, rel: string, body: string) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), body); };
const read = (root: string, rel: string) => readFileSync(path.join(root, rel), "utf8");
const repo = (name: string) => {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Mana test"); git(dir, "config", "user.email", "test@example.com"); git(dir, "config", "commit.gpgsign", "false");
  return dir;
};
// Production's one folder: code and data in one repo, the app data in its old places.
const seed = (vault: string) => {
  put(vault, ".gitignore", "/.mana/\ntools/newsroom/.staff/\ntools/newsroom/shifts/\ntools/inbox/dispatch-state.json\ntools/inbox/dispatch.log\nmcp/proposals/*.json\n");
  put(vault, "tools/newsroom/bible.md", "## front_row\n");               // code, stays
  put(vault, "tools/inbox/dispatch.mjs", "// code\n");                    // code, stays
  put(vault, "dashboard/package.json", "{}\n");                            // code, stays
  put(vault, "00_Core/context.md", "# context\n");                         // vault, stays
  put(vault, LEGACY_APP_DATA.floorPlan, '{"rev":7}\n');                   // tracked
  put(vault, `${LEGACY_APP_DATA.canvas}/castle.html`, "<div>castle</div>\n"); // tracked
  put(vault, "users/dana/dashboard/companion/canvas/sketch.html", "<div>dana</div>\n"); // a member's, tracked
  put(vault, LEGACY_APP_DATA.inboxPaused, "paused\n");                    // tracked in its old place, private now
  git(vault, "add", "-A"); git(vault, "commit", "-q", "-m", "seed");
  put(vault, `${LEGACY_APP_DATA.canvas}/baloon.html`, "<div>untracked</div>\n"); // never committed
  put(vault, LEGACY_APP_DATA.officeSettings, '{"rev":3}\n');              // untracked
  put(vault, `${LEGACY_APP_DATA.officeStaff}/writer_one/self.md`, "me\n"); // ignored
  put(vault, `${LEGACY_APP_DATA.officeShifts}/2026-10-20.jsonl`, "{}\n"); // ignored
  put(vault, LEGACY_APP_DATA.inboxState, '{"spawns":[]}\n');              // ignored
  put(vault, LEGACY_APP_DATA.inboxLog, "SPAWN\n");                        // ignored
  put(vault, `${LEGACY_APP_DATA.proposals}/p1.json`, "{}\n");             // ignored
  mkdirSync(path.join(vault, "users/bo/dashboard/companion/canvas"), { recursive: true }); // a member with an empty canvas
};

try {
  const vault = repo("vault");
  seed(vault);
  const head = git(vault, "rev-parse", "HEAD");
  const lines: string[] = [];
  const r = moveAppData(vault, { git: true, log: (l) => lines.push(l) });
  assert.deepEqual(r.errors, []);

  // Everything is in its new place, nothing in the old one, and the code and vault files stayed.
  assert.equal(read(vault, APP_DATA.floorPlan), '{"rev":7}\n');
  assert.equal(read(vault, `${APP_DATA.canvas}/castle.html`), "<div>castle</div>\n");
  assert.equal(read(vault, `${APP_DATA.canvas}/baloon.html`), "<div>untracked</div>\n");
  assert.equal(read(vault, `users/dana/${APP_DATA.canvas}/sketch.html`), "<div>dana</div>\n");
  assert.ok(existsSync(path.join(vault, `users/bo/${APP_DATA.canvas}`)), "an empty member canvas moves too");
  assert.equal(read(vault, APP_DATA.officeSettings), '{"rev":3}\n');
  assert.equal(read(vault, `${APP_DATA.officeStaff}/writer_one/self.md`), "me\n");
  assert.equal(read(vault, `${APP_DATA.officeShifts}/2026-10-20.jsonl`), "{}\n");
  assert.equal(read(vault, APP_DATA.inboxState), '{"spawns":[]}\n');
  assert.equal(read(vault, APP_DATA.inboxLog), "SPAWN\n");
  assert.equal(read(vault, APP_DATA.inboxPaused), "paused\n");
  assert.equal(read(vault, `${APP_DATA.proposals}/p1.json`), "{}\n");
  for (const rel of Object.values(LEGACY_APP_DATA)) assert.ok(!existsSync(path.join(vault, rel)), `${rel} is gone`);
  for (const rel of ["dashboard/companion", "users/dana/dashboard", "users/bo/dashboard", "mcp"]) assert.ok(!existsSync(path.join(vault, rel)), `the emptied ${rel} is removed`);
  for (const rel of ["tools/newsroom/bible.md", "tools/inbox/dispatch.mjs", "dashboard/package.json", "00_Core/context.md"]) assert.ok(existsSync(path.join(vault, rel)), `${rel} stays`);
  assert.equal(r.moved.length, 11, "nine of the owner's (the office kill switch is off) and two members' canvases");
  assert.equal(lines.filter((l) => l.startsWith("[app-data] moved ")).length, r.moved.length, "one log line per move");

  // One commit in the vault repo: the tracked files renamed, the tracked kill switch recorded as gone,
  // the untracked page left untracked, and a clean tree apart from it.
  assert.equal(git(vault, "rev-list", "--count", `${head}..HEAD`), "1");
  assert.equal(git(vault, "log", "-1", "--format=%s"), APP_DATA_COMMIT);
  assert.equal(r.commit, git(vault, "rev-parse", "HEAD"));
  const changes = git(vault, "show", "--name-status", "-M", "--format=", "HEAD").split("\n").sort();
  assert.deepEqual(changes, [
    `D\t${LEGACY_APP_DATA.inboxPaused}`,
    `R100\t${LEGACY_APP_DATA.canvas}/castle.html\t${APP_DATA.canvas}/castle.html`,
    `R100\t${LEGACY_APP_DATA.floorPlan}\t${APP_DATA.floorPlan}`,
    `R100\tusers/dana/${LEGACY_APP_DATA.canvas}/sketch.html\tusers/dana/${APP_DATA.canvas}/sketch.html`,
  ].sort());
  assert.equal(git(vault, "status", "--porcelain"), `?? ${APP_DATA.canvas}/baloon.html`);

  // A second start finds nothing to move and commits nothing.
  const again: string[] = [];
  const r2 = moveAppData(vault, { git: true, log: (l) => again.push(l) });
  assert.deepEqual([r2.moved, r2.leftovers, r2.commit, r2.errors, again], [[], [], null, [], []]);
  assert.equal(git(vault, "rev-list", "--count", `${head}..HEAD`), "1");

  // Both places: the new one is kept as it is, the old one stays, and the log says so.
  put(vault, LEGACY_APP_DATA.officeSettings, '{"rev":1}\n');
  mkdirSync(path.join(vault, "users/dana/dashboard/companion/canvas"), { recursive: true }); // an empty old folder
  const both: string[] = [];
  const r3 = moveAppData(vault, { git: true, log: (l) => both.push(l) });
  assert.equal(read(vault, APP_DATA.officeSettings), '{"rev":3}\n', "the new place wins");
  assert.equal(read(vault, LEGACY_APP_DATA.officeSettings), '{"rev":1}\n', "the old one is left, not deleted");
  assert.deepEqual(r3.leftovers, [LEGACY_APP_DATA.officeSettings]);
  assert.ok(both.some((l) => l.includes(`left ${LEGACY_APP_DATA.officeSettings} where it is`)));
  assert.ok(!existsSync(path.join(vault, "users/dana/dashboard")), "an empty old folder is removed");
  assert.equal(r3.commit, null);

  // A move whose commit didn't happen (git busy, or a start without git) is committed on the next start.
  const late = repo("late");
  seed(late);
  const lateHead = git(late, "rev-parse", "HEAD");
  assert.equal(moveAppData(late, { git: false, log: () => {} }).commit, null);
  assert.equal(git(late, "rev-parse", "HEAD"), lateHead, "no git, no commit");
  const healed = moveAppData(late, { git: true, log: () => {} });
  assert.deepEqual(healed.moved, [], "nothing left to move");
  assert.ok(healed.commit, "the move is committed now");
  assert.equal(git(late, "show", "--name-status", "-M", "--format=", "HEAD").split("\n").length, 4);

  // A vault that is only a folder inside another repo moves its data but commits nothing there.
  const outer = repo("outer");
  const inner = path.join(outer, "vault");
  put(inner, LEGACY_APP_DATA.floorPlan, '{"rev":1}\n');
  git(outer, "add", "-A"); git(outer, "commit", "-q", "-m", "seed");
  const outerHead = git(outer, "rev-parse", "HEAD");
  const nested = moveAppData(inner, { git: true, log: () => {} });
  assert.deepEqual(nested.moved, [{ from: LEGACY_APP_DATA.floorPlan, to: APP_DATA.floorPlan }]);
  assert.equal(nested.commit, null);
  assert.equal(git(outer, "rev-parse", "HEAD"), outerHead, "the enclosing repo gets no commit");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log("app data: moved on start, tracked data in one vault commit, idempotent, the new place wins, a late commit heals.");
