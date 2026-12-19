// The memory server's owner: the owner file, env overrides, the cockpit URL
// and token, and the defaults it falls back to instead of refusing to start.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cockpitAuthHeaders, publicOwner, readOwner } from "./owner.js";

const ownerScript = fileURLToPath(new URL("./owner.js", import.meta.url));

const quiet = () => {};

async function vaultWith(owner) {
  const vault = await mkdtemp(path.join(os.tmpdir(), "mana-owner-"));
  await mkdir(path.join(vault, ".mana"));
  if (owner !== undefined) await writeFile(path.join(vault, ".mana/owner.json"), typeof owner === "string" ? owner : JSON.stringify(owner));
  return vault;
}

test("reads the owner file under the vault root", async () => {
  const vault = await vaultWith({ login: "Alex@Example.com", name: "Alex Doe", timeZone: "Pacific/Auckland", household: "Alex and Sam", calendarGuide: "Acme work goes on work.", cockpitToken: "t".repeat(32), cockpitUrl: "http://cockpit.test:9000/" });
  try {
    const o = readOwner({ env: {}, vaultRoot: vault, warn: quiet });
    assert.deepEqual(o, {
      login: "alex@example.com", name: "Alex Doe", firstName: "Alex", timeZone: "Pacific/Auckland", household: "Alex and Sam", memoryServer: "mana", calendarGuide: "Acme work goes on work.",
      cockpitToken: "t".repeat(32), cockpitUrl: "http://cockpit.test:9000", file: path.join(vault, ".mana/owner.json"),
    });
    assert.deepEqual(cockpitAuthHeaders(o), { "x-mana-token": "t".repeat(32) });
  } finally {
    await rm(vault, { recursive: true, force: true });
  }
});

test("env overrides the file, field by field", async () => {
  const vault = await vaultWith({ login: "alex@example.com", name: "Alex Doe", timeZone: "Pacific/Auckland", cockpitToken: "t".repeat(32) });
  try {
    const o = readOwner({
      env: { MANA_OWNER_FIRST_NAME: "Al", MANA_OWNER_TZ: "Europe/Istanbul", MANA_COCKPIT_TOKEN: "e".repeat(32), MANA_COCKPIT_URL: "http://127.0.0.1:7417", MANA_OWNER_NAME: " " },
      vaultRoot: vault, warn: quiet,
    });
    assert.equal(o.name, "Alex Doe", "an empty env value doesn't blank the file's");
    assert.equal(o.firstName, "Al");
    assert.equal(o.timeZone, "Europe/Istanbul");
    assert.equal(o.household, "Al's household");
    assert.equal(o.cockpitToken, "e".repeat(32));
    assert.equal(o.cockpitUrl, "http://127.0.0.1:7417");
  } finally {
    await rm(vault, { recursive: true, force: true });
  }
});

test("with no owner file it still starts: generic names, the machine's zone, the cockpit on this machine, no token", async () => {
  const vault = await vaultWith(undefined);
  const warnings = [];
  try {
    const o = readOwner({ env: { MANA_DASHBOARD_PORT: "7400" }, vaultRoot: vault, warn: (m) => warnings.push(m) });
    assert.equal(o.login, "");
    assert.equal(o.firstName, "the owner");
    assert.ok(o.timeZone, "some zone");
    assert.equal(o.cockpitUrl, "http://127.0.0.1:7400");
    assert.equal(o.cockpitToken, "");
    assert.deepEqual(cockpitAuthHeaders(o), {}, "no token, no header");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /no owner timeZone in .*owner\.json; dates use this machine's zone/);
    assert.equal(readOwner({ env: {}, vaultRoot: vault, warn: quiet }).cockpitUrl, "http://127.0.0.1:7317");
  } finally {
    await rm(vault, { recursive: true, force: true });
  }
});

test("a broken owner file or a bad zone warns and falls back", async () => {
  const vault = await vaultWith("{ not json");
  const warnings = [];
  try {
    const o = readOwner({ env: { MANA_OWNER_LOGIN: "sam@example.com", MANA_OWNER_TZ: "Mars/Olympus" }, vaultRoot: vault, warn: (m) => warnings.push(m) });
    assert.equal(o.login, "sam@example.com");
    assert.equal(o.name, "sam", "the login's local part");
    assert.match(warnings[0], /can't read the owner file/);
    assert.match(warnings[1], /"Mars\/Olympus" isn't an IANA zone/);
    assert.notEqual(o.timeZone, "Mars/Olympus");
  } finally {
    await rm(vault, { recursive: true, force: true });
  }
});

test("MANA_OWNER_FILE points somewhere else", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mana-owner-"));
  try {
    const file = path.join(dir, "owner.json");
    await writeFile(file, JSON.stringify({ login: "kim@example.com", name: "Kim Lee", timeZone: "Asia/Tokyo" }));
    const o = readOwner({ env: { MANA_OWNER_FILE: file }, vaultRoot: "/nowhere", warn: quiet });
    assert.deepEqual([o.firstName, o.timeZone, o.file], ["Kim", "Asia/Tokyo", file]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the public copy for standby leaves the token, the AI keys and cockpit settings out", async () => {
  const ai = { claude: "api-key", anthropicApiKey: "sk-ant-secret-0123456789", openai: "api-key", openaiApiKey: "sk-secret-0123456789" };
  const vault = await vaultWith({ login: "alex@example.com", name: "Alex Doe", firstName: "Alex", timeZone: "Pacific/Auckland", household: " ", calendarGuide: "Acme work goes on work.", cockpitToken: "t".repeat(32), requireCockpitToken: true, cockpitUrl: "http://x", ai, _note: "hi" });
  const file = path.join(vault, ".mana/owner.json");
  try {
    const expected = { login: "alex@example.com", name: "Alex Doe", firstName: "Alex", timeZone: "Pacific/Auckland", calendarGuide: "Acme work goes on work." };
    assert.deepEqual(publicOwner(file), expected);
    const { stdout } = await promisify(execFile)(process.execPath, [ownerScript, "--public", file]);
    assert.deepEqual(JSON.parse(stdout), expected);
    assert.ok(!stdout.includes("t".repeat(32)));
    assert.ok(!stdout.includes(ai.anthropicApiKey) && !stdout.includes(ai.openaiApiKey));
    await assert.rejects(promisify(execFile)(process.execPath, [ownerScript, "--public", path.join(vault, "missing.json")]), /no owner file to copy/);
  } finally {
    await rm(vault, { recursive: true, force: true });
  }
});
