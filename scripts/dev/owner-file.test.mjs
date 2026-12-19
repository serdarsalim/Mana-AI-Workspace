// Dev's owner file (scripts/dev/owner-file.mjs) takes production's owner, never its secrets:
// no cockpit token and no "ai" block with its API keys. Run from mcp/: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./owner-file.mjs", import.meta.url));

test("dev gets production's owner without its token or AI keys", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mana-owner-file-"));
  try {
    const out = path.join(dir, "owner.json");
    const prodToken = "p".repeat(64);
    const prod = {
      login: "alex@example.com", name: "Alex Doe", timeZone: "Europe/Istanbul", cockpitToken: prodToken, requireCockpitToken: true,
      ai: { claude: "api-key", anthropicApiKey: "sk-ant-prod-secret-0123456789", openai: "api-key", openaiApiKey: "sk-prod-secret-0123456789" },
    };
    // Production's file arrives on stdin as a file or a pipe (ssh ... | node owner-file.mjs), never a socket.
    const prodFile = path.join(dir, "prod.json");
    writeFileSync(prodFile, JSON.stringify(prod));
    const stdin = openSync(prodFile, "r");
    const r = spawnSync(process.execPath, [script, out, path.join(dir, "none.db")], { stdio: [stdin, "pipe", "pipe"], encoding: "utf8" });
    closeSync(stdin);
    assert.equal(r.status, 0, r.stderr);
    const written = readFileSync(out, "utf8");
    const file = JSON.parse(written);
    assert.deepEqual([file.login, file.name, file.timeZone], ["alex@example.com", "Alex Doe", "Europe/Istanbul"]);
    assert.equal(file.ai, undefined, "no ai block: dev runs on the default accounts");
    assert.equal(file.requireCockpitToken, undefined);
    assert.notEqual(file.cockpitToken, prodToken);
    for (const secret of [prodToken, prod.ai.anthropicApiKey, prod.ai.openaiApiKey]) {
      assert.ok(!written.includes(secret) && !r.stdout.includes(secret) && !r.stderr.includes(secret));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The pull swaps in an online backup of production's WAL-mode DB with no -wal or -shm next to it.
test("without production's file, dev's owner is the login the pulled DB belongs to", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mana-owner-file-"));
  try {
    const db = path.join(dir, "mana.db"), out = path.join(dir, "owner.json");
    const made = spawnSync("/usr/bin/sqlite3", [db, `PRAGMA journal_mode=WAL;
      CREATE TABLE threads (user_login TEXT); CREATE TABLE weekly_commitments (user_login TEXT); CREATE TABLE goals (user_login TEXT);
      CREATE TABLE settings (key TEXT, value TEXT);
      INSERT INTO threads VALUES ('alex@example.com'), ('alex@example.com'), ('sam@example.com');
      INSERT INTO settings VALUES ('user:alex@example.com:display_name', 'Alex Doe');`], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    rmSync(`${db}-wal`, { force: true });
    rmSync(`${db}-shm`, { force: true });
    const r = spawnSync(process.execPath, [script, out, db], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const file = JSON.parse(readFileSync(out, "utf8"));
    assert.deepEqual([file.login, file.name], ["alex@example.com", "Alex Doe"]);
    assert.match(file._note, /^EXAMPLE/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
