// Run: pnpm test (from dashboard/)
// The cockpit's AI layer and the tools' twin (mcp/src/ai.js) give the same answers: the same modes
// from the same owner file and env, the same claude binary, the same child env in every mode, the
// same plain errors. Where they differ on purpose (a bad config refuses the cockpit's start, while the
// twin turns that provider off) the test says so.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as twin from "../../../../mcp/src/ai.js";
import * as ts from "./index";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mana-ai-parity-"));
const ANT = "sk-ant-parity-0123456789abcdef";
const OAI = "sk-parity-0123456789abcdef0123";
try {
  assert.deepEqual([...twin.CLAUDE_MODES], [...ts.CLAUDE_MODES]);
  assert.deepEqual([...twin.OPENAI_MODES], [...ts.OPENAI_MODES]);
  assert.deepEqual({ ...twin.AI_DEFAULTS }, { ...ts.AI_DEFAULTS });
  assert.deepEqual({ ...twin.AI_ENV }, { ...ts.AI_ENV });
  assert.deepEqual([...twin.AI_KEY_ENV], [...ts.AI_KEY_ENV]);

  // The same owner file and env give the same modes and keys.
  const file = path.join(tmp, "owner.json");
  const cases: Array<{ ai?: unknown; env?: Record<string, string> }> = [
    {},
    { ai: {} },
    { ai: { claude: "api-key", anthropicApiKey: ANT, openai: "off" } },
    { ai: { claude: "off", openai: "api-key", openaiApiKey: OAI } },
    { ai: { claude: "subscription", anthropicApiKey: ANT }, env: { MANA_AI_CLAUDE: "api-key" } },
    { ai: { openai: "api-key" }, env: { MANA_OPENAI_API_KEY: OAI } },
    { env: { MANA_AI_CLAUDE: "off", MANA_AI_OPENAI: "off" } },
  ];
  for (const c of cases) {
    fs.writeFileSync(file, JSON.stringify({ login: "alex@example.com", timeZone: "UTC", ...(c.ai !== undefined ? { ai: c.ai } : {}) }));
    const env = c.env ?? {};
    const fromTs = ts.resolveAiConfig({ block: c.ai, env, where: file, strict: true });
    const fromTwin = twin.readAiConfig({ env, file, warn: () => {} });
    const view = (x: ts.AiConfig) => [x.claude, x.openai, x.anthropicApiKey, x.openaiApiKey];
    assert.deepEqual(view(fromTwin), view(fromTs), JSON.stringify(c));
  }
  // On purpose apart: a bad mode refuses the cockpit's start; the twin turns that provider off.
  fs.writeFileSync(file, JSON.stringify({ login: "alex@example.com", ai: { claude: "max-plan" } }));
  assert.throws(() => ts.resolveAiConfig({ block: { claude: "max-plan" }, env: {}, where: file, strict: true }), /isn't one of/);
  assert.equal(twin.readAiConfig({ env: {}, file, warn: () => {} }).claude, "off");
  assert.equal(twin.shownMode(ANT), ts.shownMode(ANT));
  assert.ok(!twin.shownMode(ANT).includes("parity"), "a key in a mode field stays hidden");

  // The same child env in every mode, from the same base.
  const base = { PATH: "/bin", HOME: "/h", ANTHROPIC_API_KEY: "sk-ant-stray-000000", ANTHROPIC_AUTH_TOKEN: "stray", MANA_ANTHROPIC_API_KEY: ANT, MANA_OPENAI_API_KEY: OAI, CLAUDE_CODE_OAUTH_TOKEN: "oauth", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_USE_VERTEX: "1" };
  for (const claude of ts.CLAUDE_MODES) {
    for (const openai of ts.OPENAI_MODES) {
      const cfgTs = ts.makeAiConfig({ claude, openai }, { anthropicApiKey: ANT, openaiApiKey: OAI });
      const cfgTwin = twin.makeAiConfig({ claude, openai }, { anthropicApiKey: ANT, openaiApiKey: OAI });
      assert.deepEqual(twin.claudeChildEnv(base, cfgTwin), ts.claudeChildEnv(base, cfgTs), `${claude}/${openai}`);
      assert.equal(twin.claudeUnavailable("The office", cfgTwin)?.message ?? null, ts.claudeUnavailable("The office", cfgTs)?.message ?? null, `${claude}/${openai}`);
      assert.equal(twin.redactSecrets(`x ${ANT} ${OAI} sk-ant-other-key-123456`, cfgTwin), ts.redactSecrets(`x ${ANT} ${OAI} sk-ant-other-key-123456`, cfgTs));
    }
  }
  const sub = ts.claudeChildEnv(base, ts.makeAiConfig({ claude: "subscription", openai: "chatgpt-login" }));
  assert.deepEqual(sub, { PATH: "/bin", HOME: "/h", CLAUDE_CODE_OAUTH_TOKEN: "oauth" }, "a subscription child has no key, no Mana key variables and no cloud-provider switch");

  // The same claude binary: the override, then PATH, then the install places.
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  fs.writeFileSync(path.join(tmp, "claude"), "not executable", { mode: 0o644 });
  for (const o of [
    { env: { MANA_CLAUDE_BIN: "/opt/x/claude", PATH: bin } },
    { env: { PATH: `${tmp}${path.delimiter}${bin}` } },
    { env: { PATH: "" } },
    { env: { PATH: bin }, searchPath: "/nowhere" },
  ]) {
    assert.equal(twin.findClaudeBin(o), ts.findClaudeBin(o), JSON.stringify(o));
  }
  assert.equal(ts.findClaudeBin({ env: { PATH: `${tmp}${path.delimiter}${bin}` } }), path.join(bin, "claude"), "a file that can't run is skipped");
  assert.deepEqual(twin.CLAUDE_INSTALL_PLACES(), ts.CLAUDE_INSTALL_PLACES());
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("ai parity: ok");
