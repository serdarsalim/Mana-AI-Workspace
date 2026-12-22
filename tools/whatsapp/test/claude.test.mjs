import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeArgs, runTriage, MEMORY_TOOLS, claudeFor, readAccountClaude, effortArgs, RETIRED, capFor, claudeText, EFFORTS, validModel } from "../lib/claude.mjs";
import { fakeClaude } from "./fake-claude.mjs";

const after = (name, args) => args[args.indexOf(name) + 1];

test("claudeArgs without memory: no tools, no MCP servers at all", () => {
  const a = claudeArgs({ model: "claude-opus-5-6", capUsd: 0.6, mcpConfig: "", prompt: "PROMPT" });
  assert.deepEqual(a.slice(0, 2), ["-p", "PROMPT"]);
  assert.equal(after("--model", a), "claude-opus-5-6");
  assert.equal(after("--output-format", a), "json");
  assert.equal(after("--max-budget-usd", a), "0.6");
  assert.equal(after("--setting-sources", a), "");
  assert.equal(after("--tools", a), "");
  for (const f of ["--no-session-persistence", "--disable-slash-commands", "--strict-mcp-config", "--system-prompt"]) assert.ok(a.includes(f), f);
  assert.ok(!a.includes("--mcp-config") && !a.includes("--allowedTools"));
});

test("claudeArgs with memory: Mana's two read-only tools and a turn cap", () => {
  const a = claudeArgs({ model: "m", capUsd: 1.234, mcpConfig: "/x/mcp.json", prompt: "P" });
  assert.equal(after("--mcp-config", a), "/x/mcp.json");
  assert.equal(after("--allowedTools", a), MEMORY_TOOLS);
  assert.equal(MEMORY_TOOLS, "mcp__mana__recall,mcp__mana__get_project_context");
  assert.equal(after("--max-turns", a), "8");
  assert.equal(after("--max-budget-usd", a), "1.23");
  assert.ok(a.includes("--strict-mcp-config"));
  assert.ok(!a.includes("--tools"));
  assert.equal(after("--max-budget-usd", claudeArgs({ model: "m", capUsd: 0.01, prompt: "P" })), "0.05");
});

test("claudeArgs for a voice note's summary: its own role, and no tools whatever else is set", () => {
  const a = claudeArgs({ model: "m", capUsd: 0.15, mcpConfig: "", prompt: "P", systemPrompt: "You summarise." });
  assert.equal(after("--system-prompt", a), "You summarise.");
  assert.equal(after("--tools", a), "");
  assert.ok(!a.includes("--mcp-config") && !a.includes("--allowedTools"));
  assert.match(after("--system-prompt", claudeArgs({ model: "m", capUsd: 0.6, prompt: "P" })), /^You sort messages from a work WhatsApp group/, "the triage keeps its own");
});

test("claudeFor: the chat's own pick, else Alex's default for all chats, else WA_MODEL; model and effort each on its own", () => {
  const account = { model: "claude-sonnet-5-6", effort: "high" };
  assert.deepEqual(claudeFor({ name: "Ops", model: "claude-fable-5-2", effort: "low" }, account, "claude-opus-5-6"), { model: "claude-fable-5-2", effort: "low" }, "the chat wins");
  assert.deepEqual(claudeFor({ name: "Ops" }, account, "claude-opus-5-6"), { model: "claude-sonnet-5-6", effort: "high" }, "then the default for all chats");
  assert.deepEqual(claudeFor({ name: "Ops" }, {}, "claude-opus-5-6"), { model: "claude-opus-5-6", effort: "normal" }, "then WA_MODEL, at the CLI's own effort");
  assert.deepEqual(claudeFor({ name: "Ops", effort: "medium" }, account, "e"), { model: "claude-sonnet-5-6", effort: "medium" }, "a chat may pick only its effort");
  assert.deepEqual(claudeFor({ name: "Ops", model: "claude-haiku-5-5" }, { effort: "low" }, "e"), { model: "claude-haiku-5-5", effort: "low" }, "or only its model");
  assert.deepEqual(claudeFor({ name: "Ops", model: "gpt-6-luna", effort: "max" }, account, "e"), account, "a pick the CLI can't run falls through");
  assert.equal(claudeFor({ name: "Ops", model: "claude-haiku-4-5-20251001" }, account, "e").model, "claude-haiku-5-5", "a retired pick runs its successor");
  assert.equal(claudeFor({}, {}, "claude-opus-5-5").model, "claude-opus-5-6", "WA_MODEL too");
  assert.deepEqual(claudeFor(undefined, undefined, "claude-opus-5-6"), { model: "claude-opus-5-6", effort: "normal" });
  assert.equal(claudeText({ model: "claude-sonnet-5-6", effort: "high" }), "claude-sonnet-5-6 at high effort");
  assert.equal(claudeText({ model: "claude-opus-5-6", effort: "normal" }), "claude-opus-5-6");
});

test("readAccountClaude: claude.json as the cockpit writes it; no file is no default; what doesn't read is said", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-claude-json-"));
  const file = join(dir, "claude.json");
  try {
    assert.deepEqual(readAccountClaude(file), {}, "no file yet");
    writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-6", effort: "high", updatedAt: "2026-12-09T10:00:00Z" }));
    assert.deepEqual(readAccountClaude(file), { model: "claude-sonnet-5-6", effort: "high" });
    writeFileSync(file, JSON.stringify({ effort: "low" }));
    assert.deepEqual(readAccountClaude(file), { effort: "low" }, "each key is optional");
    writeFileSync(file, JSON.stringify({ model: "gpt-6-luna", effort: "high" }));
    const half = readAccountClaude(file);
    assert.deepEqual([half.model, half.effort], [undefined, "high"], "the part that reads still counts");
    assert.match(half.problem, /model "gpt-6-luna" isn't a Claude model id/);
    writeFileSync(file, "{ not json");
    assert.match(readAccountClaude(file).problem, /doesn't parse/);
    writeFileSync(file, "[]");
    assert.match(readAccountClaude(file).problem, /isn't an object/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("effort: --effort as the chat panel passes it; none at normal, none on Haiku 4.5", () => {
  assert.deepEqual(effortArgs("claude-opus-5-6", "normal"), []);
  assert.deepEqual(effortArgs("claude-opus-5-6", undefined), []);
  assert.deepEqual(effortArgs("claude-opus-5-6", "high"), ["--effort", "high"]);
  assert.deepEqual(effortArgs("claude-sonnet-5-6", "low"), ["--effort", "low"]);
  assert.deepEqual(effortArgs("claude-fable-5-2", "medium"), ["--effort", "medium"]);
  assert.deepEqual(effortArgs("claude-haiku-4-5-20251001", "high"), [], "Haiku 4.5 takes no effort setting");
  assert.deepEqual(effortArgs("claude-haiku-5-5", "high"), ["--effort", "high"]);
  assert.deepEqual(effortArgs("claude-opus-5-6", "max"), [], "nothing the cockpit doesn't offer");
  const a = claudeArgs({ model: "claude-opus-5-6", effort: "high", capUsd: 0.6, prompt: "P" });
  assert.equal(after("--effort", a), "high");
  assert.equal(after("--model", a), "claude-opus-5-6");
  assert.ok(!claudeArgs({ model: "claude-opus-5-6", effort: "normal", capUsd: 0.6, prompt: "P" }).includes("--effort"));
  assert.ok(!claudeArgs({ model: "claude-opus-5-6", capUsd: 0.6, prompt: "P" }).includes("--effort"), "no effort given is normal");
});

test("the dollar guard: sized for Opus 5.6, 2.5 times higher on Fable, which costs 2.5 times as much per token", () => {
  assert.equal(capFor("claude-opus-5-6", 0.6), 0.6);
  assert.equal(capFor("claude-sonnet-5-6", 0.6), 0.6, "a cheaper model keeps the cap as set");
  assert.equal(capFor("claude-haiku-5-5", 0.25), 0.25);
  assert.equal(capFor("claude-fable-5-2", 0.6), 1.5);
  assert.equal(after("--max-budget-usd", claudeArgs({ model: "claude-fable-5-2", capUsd: 0.6, prompt: "P" })), "1.5");
  assert.equal(after("--max-budget-usd", claudeArgs({ model: "claude-fable-5-2", capUsd: 1.2, prompt: "P" })), "3");
  assert.equal(after("--max-budget-usd", claudeArgs({ model: "claude-opus-5-6", effort: "high", capUsd: 0.6, prompt: "P" })), "0.6", "effort doesn't move it");
});

// The cockpit checks a chat's pick and the default by the same rules when it saves them (dashboard/src/lib/
// whatsapp-model.ts), and shows what Use default means by them. Node strips the model's TypeScript types itself (Node
// 23.6 and later); an older Node skips this.
const cockpit = await import("../../../dashboard/src/lib/whatsapp-model.ts").catch(() => null);

test("the cockpit and the watcher agree on what a chat may pick and what runs", { skip: cockpit ? false : "this Node can't import the cockpit's TypeScript" }, () => {
  assert.deepEqual([...cockpit.WA_EFFORTS], EFFORTS);
  for (const v of ["claude-opus-5-6", " claude-sonnet-5-6 ", "claude-haiku-5-5", "gpt-6-luna", "claude-", "claude-opus-5-6; rm", "", 7, null, `claude-${"x".repeat(120)}`]) {
    assert.equal(cockpit.validWaModel(v), validModel(v), JSON.stringify(v));
  }
  assert.deepEqual({ ...cockpit.WA_RETIRED }, RETIRED);
  for (const m of ["claude-haiku-4-5-20251001", "claude-haiku-5-5", "claude-opus-5-6", "claude-fable-5-2"]) assert.equal(cockpit.takesEffort(m), effortArgs(m, "high").length > 0, m);
  const dflt = { model: "claude-sonnet-5-6", effort: "high" };
  for (const chat of [{}, { model: "claude-fable-5-2" }, { effort: "low" }, { model: "gpt-6-luna", effort: "max" }, { model: "claude-haiku-4-5-20251001" }, { model: " claude-opus-5-5 ", effort: "normal" }]) {
    assert.deepEqual(cockpit.chatClaude(chat, dflt), claudeFor(chat, dflt, "claude-opus-5-6"), JSON.stringify(chat));
  }
});

test("runTriage passes the chat's model and effort through to claude, and names the guard it reached", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-claude-"));
  const saved = { ...process.env };
  try {
    process.env.FAKE_CLAUDE_MODE = "ok";
    process.env.FAKE_CLAUDE_DUMP = join(dir, "dump.json");
    await runTriage({ claudeBin: fakeClaude(dir), model: "claude-sonnet-5-6", effort: "high", capUsd: 0.6, mcpConfig: "", prompt: "P", cwd: join(dir, "w") });
    const { args } = JSON.parse(readFileSync(join(dir, "dump.json"), "utf8"));
    assert.deepEqual([after("--model", args), after("--effort", args)], ["claude-sonnet-5-6", "high"]);
    process.env.FAKE_CLAUDE_MODE = "budget";
    const r = await runTriage({ claudeBin: fakeClaude(dir), model: "claude-fable-5-2", capUsd: 0.6, prompt: "P", cwd: dir });
    assert.match(r.error, /reached the \$1\.5 cap/);
  } finally {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runTriage passes a caller's role through to claude", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-claude-"));
  const saved = { ...process.env };
  try {
    process.env.FAKE_CLAUDE_MODE = "ok";
    process.env.FAKE_CLAUDE_DUMP = join(dir, "dump.json");
    await runTriage({ claudeBin: fakeClaude(dir), model: "m", capUsd: 0.15, mcpConfig: "", prompt: "P", systemPrompt: "You summarise.", cwd: join(dir, "w") });
    const { args } = JSON.parse(readFileSync(join(dir, "dump.json"), "utf8"));
    assert.equal(after("--system-prompt", args), "You summarise.");
    assert.equal(after("--tools", args), "");
  } finally {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runTriage: the answer, its cost, a made working folder, no CLAUDECODE", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-claude-"));
  const saved = { ...process.env };
  try {
    process.env.FAKE_CLAUDE_MODE = "ok";
    process.env.FAKE_CLAUDE_DUMP = join(dir, "dump.json");
    process.env.CLAUDECODE = "1";
    const cwd = join(dir, "work", "deeper");
    const r = await runTriage({ claudeBin: fakeClaude(dir), model: "m", capUsd: 0.6, mcpConfig: "", prompt: "PROMPT", cwd });
    assert.equal(r.error, null);
    assert.match(r.answer, /^Here is the triage:\n\{"items"/);
    assert.equal(r.costUsd, 0.0123);
    assert.equal(r.turns, 1);
    assert.ok(existsSync(cwd));
    const dump = JSON.parse(readFileSync(join(dir, "dump.json"), "utf8"));
    assert.equal(dump.cwd, realpathSync(cwd));
    assert.equal(dump.claudecode, null);
    assert.deepEqual(dump.args.slice(0, 2), ["-p", "PROMPT"]);
    assert.equal(after("--tools", dump.args), "", "the empty value arrives as an argument of its own");
  } finally {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runTriage: each failure becomes a sentence, with what it spent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-claude-"));
  const saved = { ...process.env };
  const run = (mode, extra = {}) => {
    process.env.FAKE_CLAUDE_MODE = mode;
    return runTriage({ claudeBin: fakeClaude(dir), model: "m", capUsd: 0.6, prompt: "P", cwd: dir, ...extra });
  };
  try {
    const budget = await run("budget");
    assert.match(budget.error, /reached the \$0\.6 cap/);
    assert.equal(budget.costUsd, 0.61);
    assert.match((await run("error")).error, /^claude failed: Invalid API key/);
    assert.match((await run("crash")).error, /^claude exited 3 without an answer \[boom: something broke\]$/);
    const slow = await run("slow", { timeoutMs: 400 });
    assert.match(slow.error, /took longer than/);
    assert.ok(slow.ms < 8000);
    const missing = await runTriage({ claudeBin: join(dir, "no-such-claude"), model: "m", capUsd: 0.6, prompt: "P", cwd: dir });
    assert.match(missing.error, /^couldn't start claude \(.*no-such-claude\): .*ENOENT/);
  } finally {
    process.env = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
