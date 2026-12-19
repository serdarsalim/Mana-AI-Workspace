// The tools' AI layer (ai.js): the owner file's "ai" block, the env a claude child gets in each mode, and
// one plain error when Claude is off. A stub claude records what it was started with; no model runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import util from "node:util";
import { aiConfig, execFileClaude, makeAiConfig, readAiConfig, setAiConfig, spawnClaude } from "./ai.js";

const ANT = "sk-ant-twin-test-0123456789";

async function tmpWith(owner) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mana-ai-twin-"));
  const file = path.join(dir, "owner.json");
  if (owner !== undefined) await writeFile(file, JSON.stringify(owner));
  const stub = path.join(dir, "claude");
  await writeFile(stub, `#!/bin/sh\necho "ANTHROPIC_API_KEY=\${ANTHROPIC_API_KEY-unset} ANTHROPIC_AUTH_TOKEN=\${ANTHROPIC_AUTH_TOKEN-unset}" > "$(dirname "$0")/env.txt"\necho ok\n`, { mode: 0o755 });
  return { dir, file, stub };
}
const run = (args, opts) => new Promise((resolve) => {
  const child = spawnClaude(args, opts);
  let out = "", error = null;
  child.stdout.on("data", (d) => { out += d; });
  child.on("error", (e) => { error = e; });
  child.on("close", (code) => resolve({ out, code, error }));
});

test("no ai block: the claude CLI's own login and the ChatGPT login", async () => {
  const { dir, file } = await tmpWith({ login: "alex@example.com" });
  try {
    const cfg = readAiConfig({ env: {}, file, warn: () => assert.fail("no warning") });
    assert.deepEqual({ ...cfg }, { claude: "subscription", openai: "chatgpt-login" });
    assert.deepEqual([cfg.anthropicApiKey, cfg.openaiApiKey], [null, null]);
    assert.deepEqual({ ...readAiConfig({ env: {}, file: path.join(dir, "none.json") }) }, { claude: "subscription", openai: "chatgpt-login" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the block and the env pick the modes; keys stay out of every printout", async () => {
  const { dir, file } = await tmpWith({ ai: { claude: "api-key", anthropicApiKey: ANT, openai: "off" } });
  try {
    const cfg = readAiConfig({ env: {}, file });
    assert.deepEqual([cfg.claude, cfg.openai, cfg.anthropicApiKey], ["api-key", "off", ANT]);
    assert.ok(!JSON.stringify(cfg).includes(ANT) && !util.inspect(cfg).includes(ANT));
    assert.equal(readAiConfig({ env: { MANA_AI_CLAUDE: "off" }, file }).claude, "off", "the env wins");
    const warnings = [];
    await writeFile(file, JSON.stringify({ ai: { claude: ANT } }));
    assert.equal(readAiConfig({ env: {}, file, warn: (m) => warnings.push(m) }).claude, "off", "a bad mode turns Claude off");
    assert.equal(warnings.length, 1);
    assert.ok(!warnings[0].includes(ANT), "a key pasted into the mode stays hidden");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a claude child runs on the mode's credentials, never a stray key", async () => {
  const { dir, stub } = await tmpWith();
  const env = { ...process.env, ANTHROPIC_API_KEY: "sk-ant-stray-000000", ANTHROPIC_AUTH_TOKEN: "stray" };
  try {
    setAiConfig(makeAiConfig({ claude: "subscription", openai: "chatgpt-login" }));
    assert.equal((await run(["-p", "x"], { bin: stub, env })).out, "ok\n");
    assert.equal((await readFile(path.join(dir, "env.txt"), "utf8")).trim(), "ANTHROPIC_API_KEY=unset ANTHROPIC_AUTH_TOKEN=unset");
    setAiConfig(makeAiConfig({ claude: "api-key", openai: "off" }, { anthropicApiKey: ANT }));
    await run(["-p", "x"], { bin: stub, env });
    assert.equal((await readFile(path.join(dir, "env.txt"), "utf8")).trim(), `ANTHROPIC_API_KEY=${ANT} ANTHROPIC_AUTH_TOKEN=unset`);
  } finally {
    setAiConfig(null);
    await rm(dir, { recursive: true, force: true });
  }
});

test("Claude off: one plain error, and nothing starts", async () => {
  const { dir, stub } = await tmpWith();
  try {
    setAiConfig(makeAiConfig({ claude: "off", openai: "chatgpt-login" }));
    const r = await run(["-p", "x"], { bin: stub, what: "The office" });
    assert.equal(r.error?.message, "The office runs on Claude, and Claude is off in this Mana (ai.claude in the owner file).");
    assert.equal(r.error?.status, 503);
    const viaExec = await new Promise((resolve) => execFileClaude(["-p", "x"], { bin: stub }, (err, stdout, stderr) => resolve({ err, stdout, stderr })));
    assert.match(viaExec.err.message, /Claude is off/);
    assert.match(viaExec.stderr, /Claude is off/, "the dispatcher's log tail says why");
    await assert.rejects(readFile(path.join(dir, "env.txt")), { code: "ENOENT" });
  } finally {
    setAiConfig(null);
    await rm(dir, { recursive: true, force: true });
  }
});

test("reading the config takes the key variables out of this process's env", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mana-ai-twin-"));
  const saved = { MANA_OWNER_FILE: process.env.MANA_OWNER_FILE, MANA_AI_CLAUDE: process.env.MANA_AI_CLAUDE };
  try {
    await mkdir(path.join(dir, ".mana"));
    process.env.MANA_OWNER_FILE = path.join(dir, ".mana", "owner.json");
    process.env.MANA_AI_CLAUDE = "api-key";
    process.env.MANA_ANTHROPIC_API_KEY = ANT;
    setAiConfig(null);
    assert.equal(aiConfig().anthropicApiKey, ANT);
    assert.equal(process.env.MANA_ANTHROPIC_API_KEY, undefined);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    setAiConfig(null);
    await rm(dir, { recursive: true, force: true });
  }
});
