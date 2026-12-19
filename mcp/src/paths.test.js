// Where the memory server finds code and data (paths.js). The cockpit's paths.test.ts checks the
// two paths modules agree; this checks paths.js on its own and its command line for shell scripts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_DATA, LEGACY_APP_DATA, currentAppDataPath, manaPaths } from "./paths.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const code = path.resolve(here, "../..");

test("with no data folder, the vault is the code root and the DB sits in dashboard/", () => {
  const p = manaPaths({});
  assert.equal(p.code, code);
  assert.equal(p.vault, code);
  assert.equal(p.data, null);
  assert.equal(p.db, path.join(code, "dashboard/db/mana.db"));
  assert.equal(p.proposals, path.join(code, ".mana/memory/proposals"));
});

test("MANA_DATA_ROOT puts the vault, DB, uploads, books and OpenAI login in the data folder", () => {
  const p = manaPaths({ MANA_DATA_ROOT: "/data" });
  assert.deepEqual([p.vault, p.db, p.uploads, p.privateBooks, p.openaiAuth, p.proposals],
    ["/data/vault", "/data/db/mana.db", "/data/uploads", "/data/books", "/data/openai-auth.json", "/data/vault/.mana/memory/proposals"]);
  assert.equal(p.tools, path.join(code, "tools"), "tools still load from the code");
  assert.equal(manaPaths({ MANA_DATA_ROOT: "/data", MANA_PROPOSAL_DIR: "/p" }).proposals, "/p");
});

test("code without the cockpit reads the old place until the cockpit has moved it", () => {
  const vault = mkdtempSync(path.join(os.tmpdir(), "mcp-paths-"));
  try {
    mkdirSync(path.join(vault, LEGACY_APP_DATA.proposals), { recursive: true });
    assert.equal(currentAppDataPath(vault, "proposals"), path.join(vault, LEGACY_APP_DATA.proposals));
    mkdirSync(path.join(vault, APP_DATA.proposals), { recursive: true });
    assert.equal(currentAppDataPath(vault, "proposals"), path.join(vault, APP_DATA.proposals));
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test("node paths.js <key> prints one path for shell scripts, --app <key> where app data is now", () => {
  const data = mkdtempSync(path.join(os.tmpdir(), "mcp-paths-cli-"));
  const run = (...args) => execFileSync(process.execPath, [path.join(here, "paths.js"), ...args], { env: { PATH: process.env.PATH, MANA_DATA_ROOT: data }, encoding: "utf8" }).trim();
  try {
    assert.equal(run("db"), path.join(data, "db/mana.db"));
    assert.equal(JSON.parse(run()).vault, path.join(data, "vault"));
    assert.equal(run("--app", "officeStaff"), path.join(data, "vault", APP_DATA.officeStaff));
    mkdirSync(path.join(data, "vault", LEGACY_APP_DATA.officeStaff), { recursive: true });
    assert.equal(run("--app", "officeStaff"), path.join(data, "vault", LEGACY_APP_DATA.officeStaff), "the old place until the cockpit moves it");
    assert.throws(() => execFileSync(process.execPath, [path.join(here, "paths.js"), "--app", "nothing"], { stdio: "pipe" }));
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});
