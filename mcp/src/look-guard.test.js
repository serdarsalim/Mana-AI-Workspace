// node --test mcp/src/look-guard.test.js
// What Claude may read while it looks into an app's code: the folder with the copy, and nothing a path, a pattern or a link
// leads to outside it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { refusal } from "./look-guard.js";

let dir, code, secret, log;
before(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "look-guard-"));
  code = path.join(dir, "code");
  secret = path.join(dir, "secret.txt");
  log = path.join(dir, "calls.jsonl");
  mkdirSync(path.join(code, "app/[...slug]"), { recursive: true });
  mkdirSync(path.join(dir, "code-of-another"));
  writeFileSync(path.join(code, "app/page.ts"), "x");
  writeFileSync(secret, "secret");
  writeFileSync(path.join(dir, "code-of-another/a.ts"), "x");
  symlinkSync(secret, path.join(code, "link.txt"));
  symlinkSync(dir, path.join(code, "up"));
  symlinkSync(path.join(dir, "gone"), path.join(code, "dangling"));
});
after(() => rmSync(dir, { recursive: true, force: true }));
const ok = (name, input) => assert.equal(refusal(code, name, input), "", JSON.stringify(input));
const no = (name, input) => assert.notEqual(refusal(code, name, input), "", JSON.stringify(input));

test("files of the folder can be read and searched", () => {
  for (const file_path of [path.join(code, "app/page.ts"), "app/page.ts", path.join(code, "app/not-there.ts"), "app/../app/page.ts"]) ok("Read", { file_path });
  ok("Grep", { pattern: "../..|/etc", glob: "**/*.{ts,tsx}" });
  ok("Grep", { pattern: "x", path: path.join(code, "app") });
  ok("Glob", { pattern: "app/[...slug]/*.ts" });
  ok("Glob", { pattern: "**/*", path: "app" });
});

test("nothing outside it, by path, by pattern or through a link", () => {
  for (const file_path of [secret, "../secret.txt", "app/../../secret.txt", "/etc/hosts", "~/.ssh/id_rsa", "link.txt", "up/secret.txt", "up/not-there", path.join(dir, "code-of-another/a.ts"), "a\0b", "", undefined, 3]) no("Read", { file_path });
  for (const p of [dir, "..", "up", "/", "~", ""]) { no("Grep", { pattern: "x", path: p }); no("Glob", { pattern: "*", path: p }); }
  for (const pattern of ["/etc/*", "../*", "app/../../*", "~/.ssh/*", "{../secret.txt,app/*}", "{a,/etc/hosts}", undefined]) no("Glob", { pattern });
  no("Grep", { pattern: "x", glob: "../*" });
  no("Read", null);
});

test("no other tool", () => {
  for (const name of ["Bash", "Write", "Edit", "WebFetch", "Agent", "mcp__x__y", undefined]) no(name, { file_path: path.join(code, "app/page.ts") });
});

test("as a program: 0 and a line in the log when it may run, 2 for everything else", () => {
  const run = (input, args = [code, log]) => spawnSync(process.execPath, [fileURLToPath(new URL("./look-guard.js", import.meta.url)), ...args], { input, encoding: "utf8" });
  const call = (tool_name, tool_input) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input, tool_use_id: "toolu_1" });
  assert.equal(run(call("Read", { file_path: "app/page.ts" })).status, 0);
  assert.equal(readFileSync(log, "utf8"), '{"id":"toolu_1","tool":"Read"}\n');
  const refused = run(call("Read", { file_path: secret }));
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /Only files in this folder/);
  assert.equal(run("not json").status, 2);
  assert.equal(run(call("Read", { file_path: "app/page.ts" }), [path.join(dir, "no-folder"), log]).status, 2);
  assert.equal(run(call("Read", { file_path: "app/page.ts" }), [code, path.join(dir, "no/log")]).status, 2, "a call it can't note doesn't run");
  assert.equal(run(call("Read", { file_path: "app/page.ts" }), []).status, 2);
  assert.equal(readFileSync(log, "utf8").split("\n").length, 2);
  assert.equal(existsSync(path.join(dir, "no")), false);
});
