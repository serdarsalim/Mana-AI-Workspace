// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.MANA_ENV = "test";
// This process's own owner runs Claude on a key from the env, to check the key leaves the env once read.
const ENV_KEY = "sk-ant-from-env-0123456789abcdef";
process.env.MANA_AI_CLAUDE = "api-key";
process.env.MANA_ANTHROPIC_API_KEY = ENV_KEY;
const { resolveOwner, OwnerConfigError, PLACEHOLDER_LOGIN, ownerFileFor, ownerModeFor, OWNER } = await import("./owner");

const dir = mkdtempSync(path.join(tmpdir(), "mana-owner-"));
const file = path.join(dir, "owner.json");
const write = (o: unknown) => writeFileSync(file, typeof o === "string" ? o : JSON.stringify(o));
const TOKEN = "t".repeat(32);

try {
  // The file holds the owner.
  write({ login: "Alex@Example.com ", name: "Alex Doe", timeZone: "Europe/Istanbul", household: "Alex and Sam", cockpitToken: TOKEN });
  const warnings: string[] = [];
  const a = resolveOwner({ file, mode: "production", machineTimeZone: "UTC", warn: (m) => warnings.push(m) });
  assert.deepEqual(a, {
    login: "alex@example.com", name: "Alex Doe", firstName: "Alex", timeZone: "Europe/Istanbul",
    household: "Alex and Sam", family: [], cockpitToken: TOKEN, requireCockpitToken: false,
    publicUrl: null, signInUrl: null, blogUrl: null, calendar: { work: null, personal: null }, mail: { work: null, personal: null },
    ai: { claude: "subscription", openai: "chatgpt-login" }, file,
  });
  assert.deepEqual(warnings, []);
  // No "ai" block is today's setup: the claude CLI's subscription login and the ChatGPT login, no keys.
  assert.deepEqual([a.ai.anthropicApiKey, a.ai.openaiApiKey], [null, null]);

  // Every field yields to its env var.
  const b = resolveOwner({
    file, mode: "production",
    env: {
      MANA_OWNER_LOGIN: "sam@example.com", MANA_OWNER_NAME: "Sam Roe", MANA_OWNER_FIRST_NAME: "Sammy", MANA_OWNER_TZ: "Asia/Tokyo",
      MANA_OWNER_HOUSEHOLD: "the Roes", MANA_COCKPIT_TOKEN: "u".repeat(30), MANA_REQUIRE_COCKPIT_TOKEN: "1",
    },
  });
  assert.deepEqual([b.login, b.name, b.firstName, b.timeZone, b.household, b.cockpitToken, b.requireCockpitToken],
    ["sam@example.com", "Sam Roe", "Sammy", "Asia/Tokyo", "the Roes", "u".repeat(30), true]);
  // Addresses and calendars: from the file, sign-in falls back to the public address, env wins.
  write({ login: "alex@example.com", timeZone: "UTC", publicUrl: "https://mana-server.example.ts.net:7443/", blogUrl: "https://blog.example.com",
    calendar: { work: "Alex@Acme.example", personal: "alex@example.com" } });
  const u = resolveOwner({ file, mode: "production" });
  assert.deepEqual([u.publicUrl, u.signInUrl, u.blogUrl, u.calendar], ["https://mana-server.example.ts.net:7443", "https://mana-server.example.ts.net:7443",
    "https://blog.example.com", { work: "alex@acme.example", personal: "alex@example.com" }]);
  const uEnv = resolveOwner({ file, mode: "production", env: { MANA_SIGN_IN_URL: "https://app.example.com", MANA_CALENDAR_PERSONAL: "sam@example.com" } });
  assert.deepEqual([uEnv.signInUrl, uEnv.calendar.personal], ["https://app.example.com", "sam@example.com"]);
  // Mail's accounts are their own block: the calendar's say nothing about them.
  assert.deepEqual(u.mail, { work: null, personal: null });
  write({ login: "alex@example.com", timeZone: "UTC", mail: { work: "Alex@Acme.example", personal: "alex@example.com" } });
  const m = resolveOwner({ file, mode: "production" });
  assert.deepEqual([m.mail, m.calendar], [{ work: "alex@acme.example", personal: "alex@example.com" }, { work: null, personal: null }]);
  assert.deepEqual(resolveOwner({ file, mode: "production", env: { MANA_MAIL_WORK: "sam@acme.example", MANA_MAIL_PERSONAL: "sam@example.com" } }).mail, { work: "sam@acme.example", personal: "sam@example.com" });
  write({ login: "alex@example.com", timeZone: "UTC", family: [" Sam ", "Mia", "Sam", 3] });
  assert.deepEqual(resolveOwner({ file, mode: "production" }).family, ["Sam", "Mia"]);
  assert.deepEqual(resolveOwner({ file, mode: "production", env: { MANA_OWNER_FAMILY: "Kim, Lee" } }).family, ["Kim", "Lee"]);
  write({ login: "alex@example.com", timeZone: "UTC", family: "Sam" });
  assert.throws(() => resolveOwner({ file, mode: "production" }), /family .* must be a list/);
  write({ login: "alex@example.com", timeZone: "UTC", publicUrl: "mana-server" });
  assert.throws(() => resolveOwner({ file, mode: "production" }), /isn't an http\(s\) address/);
  write({ login: "alex@example.com", timeZone: "UTC", calendar: { work: "nobody" } });
  assert.throws(() => resolveOwner({ file, mode: "production" }), /calendar.work "nobody"/);
  write({ login: "alex@example.com", timeZone: "UTC", mail: { personal: "nobody" } });
  assert.throws(() => resolveOwner({ file, mode: "production" }), /mail.personal "nobody"/);
  write({ login: "Alex@Example.com ", name: "Alex Doe", timeZone: "Europe/Istanbul", household: "Alex and Sam", cockpitToken: TOKEN });

  // An empty env var counts as unset.
  assert.equal(resolveOwner({ file, mode: "production", env: { MANA_OWNER_NAME: " " } }).name, "Alex Doe");
  // The switch can be forced off by env, and turned on in the file.
  write({ login: "alex@example.com", timeZone: "UTC", cockpitToken: TOKEN, requireCockpitToken: true });
  assert.equal(resolveOwner({ file, mode: "production" }).requireCockpitToken, true);
  assert.equal(resolveOwner({ file, mode: "production", env: { MANA_REQUIRE_COCKPIT_TOKEN: "0" } }).requireCockpitToken, false);

  // Defaults: name from the login, first name from the name, household from the first name.
  write({ login: "kim@example.com", timeZone: "UTC" });
  const c = resolveOwner({ file, mode: "production" });
  assert.deepEqual([c.name, c.firstName, c.household, c.cockpitToken, c.requireCockpitToken], ["kim", "kim", "kim's household", null, false]);

  // No login: production refuses with the file and the fields named; dev and tests run on a placeholder.
  write({ name: "Nobody" });
  assert.throws(() => resolveOwner({ file, mode: "production", machineTimeZone: "UTC" }),
    (e: unknown) => e instanceof OwnerConfigError && e.message.includes(file) && e.message.includes("login (required)") && e.message.includes("timeZone"));
  rmSync(file);
  assert.throws(() => resolveOwner({ file, mode: "production" }), OwnerConfigError, "a missing file is a missing login");
  const devWarnings: string[] = [];
  const d = resolveOwner({ file, mode: "dev", machineTimeZone: "Asia/Tokyo", warn: (m) => devWarnings.push(m) });
  assert.deepEqual([d.login, d.timeZone], [PLACEHOLDER_LOGIN, "Asia/Tokyo"]);
  assert.equal(devWarnings.length, 2, "dev warns about the login and the zone");
  const testWarnings: string[] = [];
  assert.equal(resolveOwner({ file: null, mode: "test", warn: (m) => testWarnings.push(m) }).login, PLACEHOLDER_LOGIN);
  assert.deepEqual(testWarnings, [], "tests stay quiet");

  // No timeZone: the machine's, with a warning that says so.
  write({ login: "kim@example.com" });
  const tzWarnings: string[] = [];
  assert.equal(resolveOwner({ file, mode: "production", machineTimeZone: "America/New_York", warn: (m) => tzWarnings.push(m) }).timeZone, "America/New_York");
  assert.equal(tzWarnings.length, 1);
  assert.match(tzWarnings[0]!, /no owner timeZone .*America\/New_York/);
  assert.equal(resolveOwner({ file, mode: "production", machineTimeZone: "Not/AZone" }).timeZone, "UTC", "an unknown machine zone falls back to UTC");

  // Bad values refuse in every mode.
  write({ login: "kim@example.com", timeZone: "Mars/Olympus" });
  assert.throws(() => resolveOwner({ file, mode: "dev" }), /isn't an IANA zone/);
  write({ login: "kim", timeZone: "UTC" });
  assert.throws(() => resolveOwner({ file, mode: "dev" }), /isn't an email/);
  write({ login: "kim@example.com", timeZone: "UTC", cockpitToken: "short" });
  assert.throws(() => resolveOwner({ file, mode: "production" }), /too short/);
  write({ login: "kim@example.com", timeZone: "UTC", requireCockpitToken: true });
  assert.throws(() => resolveOwner({ file, mode: "production" }), /requireCockpitToken is on but/);
  write("{ not json");
  assert.throws(() => resolveOwner({ file, mode: "production" }), /isn't valid JSON/);
  write(["login"]);
  assert.throws(() => resolveOwner({ file, mode: "production" }), /one JSON object/);

  // The "ai" block: modes and keys from the file, each field overridden by its env var.
  const ANT = "sk-ant-test-0123456789abcdef";
  const OAI = "sk-test-0123456789abcdef0123";
  write({ login: "kim@example.com", timeZone: "UTC", ai: { claude: "api-key", anthropicApiKey: ANT, openai: "off" } });
  const k = resolveOwner({ file, mode: "production" });
  assert.deepEqual({ ...k.ai }, { claude: "api-key", openai: "off" });
  assert.deepEqual([k.ai.anthropicApiKey, k.ai.openaiApiKey], [ANT, null]);
  const kEnv = resolveOwner({ file, mode: "production", env: { MANA_AI_CLAUDE: "off", MANA_AI_OPENAI: "api-key", MANA_OPENAI_API_KEY: OAI } });
  assert.deepEqual([kEnv.ai.claude, kEnv.ai.openai, kEnv.ai.anthropicApiKey, kEnv.ai.openaiApiKey], ["off", "api-key", null, OAI], "a key for a mode that doesn't use it isn't kept");
  // Keys never leave the config by accident: not in JSON, not in console.log, not among its fields.
  for (const shown of [JSON.stringify(k), JSON.stringify(k.ai), (await import("node:util")).inspect(k, { depth: 5, showHidden: false })]) {
    assert.ok(!shown.includes(ANT), `no key in ${shown.slice(0, 80)}`);
  }
  assert.deepEqual(Object.keys(k.ai), ["claude", "openai"]);
  // A bad mode refuses in every mode; "api-key" without a key refuses, except in dev, which only warns.
  write({ login: "kim@example.com", timeZone: "UTC", ai: { claude: "max-plan" } });
  assert.throws(() => resolveOwner({ file, mode: "dev" }), (e: unknown) => e instanceof OwnerConfigError && /ai\.claude "max-plan".*subscription, api-key, off/.test(e.message));
  write({ login: "kim@example.com", timeZone: "UTC", ai: "api-key" });
  assert.throws(() => resolveOwner({ file, mode: "production" }), /"ai" in .* must be an object/);
  write({ login: "kim@example.com", timeZone: "UTC", ai: { openai: "api-key" } });
  assert.throws(() => resolveOwner({ file, mode: "production" }), (e: unknown) => e instanceof OwnerConfigError && /ai\.openai is "api-key" but there's no key: set ai\.openaiApiKey .* or MANA_OPENAI_API_KEY/.test(e.message));
  const aiWarnings: string[] = [];
  const devAi = resolveOwner({ file, mode: "dev", warn: (m) => aiWarnings.push(m) });
  assert.deepEqual([devAi.ai.openai, devAi.ai.openaiApiKey], ["api-key", null]);
  assert.ok(aiWarnings.some((m) => /no key/.test(m)), "dev warns about the missing key");
  // A key with no "api-key" mode to use it says so.
  write({ login: "kim@example.com", timeZone: "UTC", ai: { anthropicApiKey: ANT } });
  const unusedWarnings: string[] = [];
  assert.equal(resolveOwner({ file, mode: "production", warn: (m) => unusedWarnings.push(m) }).ai.claude, "subscription");
  assert.ok(unusedWarnings.some((m) => /doesn't use it/.test(m) && !m.includes(ANT)), "the warning names no key");

  // Where the file lives.
  assert.equal(ownerFileFor({ MANA_VAULT_ROOT: "/v" }, "production"), "/v/.mana/owner.json");
  assert.equal(ownerFileFor({ MANA_VAULT_ROOT: "/v", MANA_OWNER_FILE: "/elsewhere/o.json" }, "production"), "/elsewhere/o.json");
  assert.equal(ownerFileFor({ MANA_VAULT_ROOT: "/v" }, "test"), null, "tests read no file unless one is named");
  assert.equal(ownerFileFor({ MANA_OWNER_FILE: "/t.json" }, "test"), "/t.json");
  assert.equal(ownerFileFor({ MANA_DASHBOARD_ROOT: "/srv/mana/dashboard" }, "production"), "/srv/mana/.mana/owner.json", "one folder: the code root's");
  assert.equal(ownerFileFor({ MANA_DATA_ROOT: "/data" }, "production"), "/data/vault/.mana/owner.json", "the data folder's vault");
  assert.deepEqual([ownerModeFor({ MANA_ENV: "dev" }), ownerModeFor({ MANA_ENV: "test" }), ownerModeFor({})], ["dev", "test", "production"]);

  // This process runs as a test: the placeholder, unless the env names someone.
  assert.equal(OWNER.login, (process.env.MANA_OWNER_LOGIN || PLACEHOLDER_LOGIN).toLowerCase());
  // Its key came from the env and left it: no child process inherits it.
  assert.deepEqual([OWNER.ai.claude, OWNER.ai.anthropicApiKey], ["api-key", ENV_KEY]);
  assert.equal(process.env.MANA_ANTHROPIC_API_KEY, undefined);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("owner: ok");
