// node --test mcp/src/server.test.js
// The memory connection end to end: server.js over stdio against a
// fake cockpit and a temp vault, driven like Claude Code drives it (roots)
// and like a client that has none (Codex).
import { test, before, after } from "node:test";
import { createHash } from "node:crypto";
import http from "node:http";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startCockpit, startMcp, ownerToday } from "./test-harness.js";
import { cockpitTools } from "./cockpit-tools.js";
import { characterTools } from "./character-tools.js";
import { publisherTools } from "./publisher-tools.js";
import { readState } from "./project-state.js";
import { appendArchive } from "../../tools/whatsapp/lib/archive.mjs";

let home, vault, proposals, cockpit, cc, codex;
const state = {};
const UUID = "0b6c1b9e-1111-4222-8333-944455556666";
const today = ownerToday();
const RULE = "standing rule: agents decide what to save, set 2026-11-27";
const month = today.slice(0, 7);
const read = (rel) => readFile(path.join(vault, rel), "utf8");
const lastCall = (pred) => [...state.calls].reverse().find(pred);

// Ten paragraphs, ~2.9k characters: more than the 2,040 the instructions hold.
const CORE = ["# Working with Alex", ...Array.from({ length: 9 }, (_, i) => `Paragraph ${i + 1}. ${"Speak briefly and directly. ".repeat(11)}`)].join("\n\n");

before(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "mana-mcp-"));
  vault = path.join(home, "vault");
  proposals = path.join(home, "proposals");
  // The directory's extra names, as the owner's extensions/directory/aliases.json holds them.
  process.env.MANA_DIRECTORY_ALIASES = path.join(home, "directory-aliases.json");
  await writeFile(process.env.MANA_DIRECTORY_ALIASES, JSON.stringify({ Mana: { former: ["oldmana"], names: ["newsroom", "office"] } }));
  for (const d of ["00_Core", "10_Now", "20_Projects", "30_Decisions", "40_Patterns", "50_Knowledge", "my-portfolio/pulse", "my-portfolio/randevu"]) {
    await mkdir(path.join(d.startsWith("my-") ? home : vault, d), { recursive: true });
  }
  await writeFile(path.join(vault, "00_Core/context.md"), CORE);
  await writeFile(path.join(vault, "00_Core/profile.md"), "# Profile\n");
  await writeFile(path.join(vault, "10_Now/current-state.md"), "# Current state\n");
  await writeFile(path.join(vault, "20_Projects/pulse.md"), "# Pulse\n\nWorkdir: ~/my-portfolio/pulse\n\nPulse deploys its Convex backend with npx convex deploy.\n");
  await writeFile(path.join(vault, "20_Projects/Bookly.md"), "# Bookly\n\nAppointment booking.\n");
  await writeFile(path.join(vault, "20_Projects/OldMana.md"), "# Mana\n");
  await writeFile(path.join(vault, "30_Decisions/decision-log.md"), "# Decisions\n\n## 2026-11-20\n\nDecision: Build v2.\n");
  await writeFile(path.join(vault, "40_Patterns/preferences.md"), "# Preferences\n");
  await writeFile(path.join(vault, "50_Knowledge/references.md"), "# References\n");
  // Mana's tools, as the code holds them: one with a long README, one without any, one called like an app.
  const put = async (rel, text) => {
    await mkdir(path.dirname(path.join(home, "code/tools", rel)), { recursive: true });
    await writeFile(path.join(home, "code/tools", rel), typeof text === "string" ? text : JSON.stringify(text));
  };
  await put("books/tool.json", { name: "books", label: "Books", aliases: ["library"], tables: ["books_reader"], panel: "components/books/books-section.ts", target: "#/tools/books" });
  await put("books/README.md", `# Books\n\n${"A line about the reader.\n".repeat(600)}`);
  await put("books/persona.md", "# Librarian\n");
  await put("finance/tool.json", { name: "finance", label: "Finance", tables: ["finance_accounts", "finance_budgets"], panel: "components/finance/finance-section.ts", notes: "Budget and net worth. See 50_Knowledge/finance.md." });
  await put("finance/persona.md", "# Finance keeper\n");
  await put("whatsapp/tool.json", { name: "whatsapp", label: "ManaMeet", tables: [], target: "#/tools/whatsapp" });
  await put("whatsapp/README.md", "# WhatsApp watcher\n");
  await put("pulse/tool.json", { name: "pulse", label: "Pulse", tables: [], target: "#/tools/pulse" });
  await writeFile(path.join(vault, "50_Knowledge/long.md"), `# Long\n\n## Part A\n${"a".repeat(10000)}\n\n## Part B\n${"b".repeat(10000)}\n\n## Part C\nthe end\n`);

  const base = 1763700000;
  // Like the real Pulse: the office stores whole files, 14 of them here, ~260k characters.
  const NUDGE_DOCS = [
    { file: "README.md", content: "# Pulse readme" },
    { file: "AGENTS.md", content: `# Pulse agents\n${"Rule line.\n".repeat(2000)}` },
    ...Array.from({ length: 12 }, (_, i) => ({ file: `docs/plan-${i + 1}.md`, content: "x".repeat(20000) })),
  ];
  state.core = CORE;
  state.apps = [
    { id: 19, name: "Pulse", status: "active", path: "my-portfolio/pulse", repo: "https://github.com/example/pulse.git", purpose: `WhatsApp reminders. ${"More detail. ".repeat(30)}`, docs: NUDGE_DOCS },
    { id: 38, name: "Bookly", status: "idea", path: "my-portfolio/randevu", repo: "https://github.com/example/randevu.git", purpose: "Appointments.", shares: "Retell agents: pulse\nlogin: Pulse, nowhere-app" },
    { id: 40, name: "Mana", status: "active", path: "my-portfolio/Mana", purpose: "Alex's cockpit." },
    { id: 21, name: "principles", status: "archived", path: "my-portfolio/principles" },
  ];
  state.inbox = [
    ...Array.from({ length: 12 }, (_, i) => ({ id: i + 1, from_agent: "pulse", to_agent: "pulse", subject: i % 2 ? `Note ${i + 1}` : null, body: `origin/main is at ${i + 1}. ${"Long handoff text. ".repeat(40)}`, created_at: base + i, read_at: null })),
    { id: 13, from_agent: "mana", to_agent: "Pulse", subject: "Capitalised address", body: "Mail sent to Pulse with a capital N.", created_at: base + 13, read_at: null },
    { id: 14, from_agent: "mana", to_agent: "pulse", subject: "Old", body: "Already read.", created_at: base - 100, read_at: base },
    { id: 15, from_agent: "pulse", to_agent: "randevu", subject: null, body: "To Bookly's folder name.", created_at: base + 1, read_at: null },
    { id: 16, from_agent: "acme.example", to_agent: "Bookly", subject: null, body: "To Bookly by name.", created_at: base + 2, read_at: null },
    { id: 17, from_agent: "mana", to_agent: "newsroom", subject: "Rehearsal", body: "For the newsroom runtime.", created_at: base + 3, read_at: null },
    { id: 18, from_agent: "retellai", to_agent: "Hamsal", subject: null, body: "Old mail.", created_at: base - 50, read_at: base },
  ];
  cockpit = await startCockpit(state);
  const env = { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CODE_ROOT: path.join(home, "code"), MANA_MCP_STANDBY: "", MANA_MCP_SURFACE: "" };
  // Claude Code: roots. Its folder comes from roots, which
  // beat the launcher's folder (set to Bookly's here to prove it).
  cc = await startMcp({
    env: { ...env, MANA_CLIENT_CWD: path.join(home, "my-portfolio/randevu") },
    clientInfo: { name: "claude-code", version: "2.1.310" },
    capabilities: { roots: { listChanged: true }, elicitation: { form: {}, url: {} } },
    roots: [`file://${home}/my-portfolio/pulse`],
  });
  // Codex-like: no roots; the launcher passes its folder.
  codex = await startMcp({ env: { ...env, MANA_CLIENT_CWD: path.join(home, "my-portfolio/randevu") }, clientInfo: { name: "codex-mcp-client" } });
});

after(async () => {
  cc?.close();
  codex?.close();
  await cockpit?.close();
  await rm(home, { recursive: true, force: true });
});

// ── Connecting ───────────────────────────────────────────────────────────

let instructions;
test("the handshake carries as much core context as fits, and says where the rest is", async () => {
  const r = await cc.init();
  instructions = r.result.instructions;
  assert.equal(r.result.serverInfo.name, "mana");
  assert.ok(instructions.length <= 2040, `instructions are ${instructions.length} characters`);
  assert.match(instructions, /^Mana is Alex's shared memory across agents\. .*start_session/, "named from the owner's first name");
  assert.match(instructions, /Paragraph 1\./);
  assert.doesNotMatch(instructions, /Paragraph 9\./);
  assert.match(instructions, /\(More in start_session\.\)$/);
  await codex.init();
});

/** A memory as GET /api/memory/context returns it. */
const memory = (text, over = {}) => ({ id: UUID, memory: text, score: 0.87, metadata: { domain: "work", project: "pulse", source: "chat", recordedAt: null, observedAt: null, kind: "fact", ...over } });

/** Mana's own chat with its owner, as dashboard/src/lib/mentor.ts starts it. */
const ownChat = (more = {}) => startMcp({
  env: { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CLIENT_CWD: "", MANA_MCP_STANDBY: "", MANA_MCP_SURFACE: "", MANA_MCP_CLIENT_NAME: "mana-chat", ...more },
  clientInfo: { name: "claude-code" },
});

test("Mana's own chat connects without the core context, which its prompt holds, and without the rules for agents", async () => {
  const from = state.calls.length;
  const chat = await ownChat();
  const apps = await ownChat({ MANA_MCP_SURFACE: "cockpit" });
  try {
    const said = (await chat.init()).result.instructions;
    assert.match(said, /^Your memory of Alex: recall finds/);
    assert.doesNotMatch(said, /Paragraph 1\.|start_session|update_project_state/);
    assert.match((await apps.init()).result.instructions, /^Mana's cockpit apps: /, "its other connection says what it always does");
    assert.deepEqual(state.calls.slice(from).filter((c) => c.path === "/api/memory/context"), [], "it isn't fetched either");
  } finally { chat.close(); apps.close(); }
});

test("only the bare call carries the core context: a recall, a brief and a topic ask for their memories without it", async () => {
  const asked = (from) => state.calls.slice(from).filter((c) => c.path === "/api/memory/context").map((c) => [c.query.query ?? null, c.query.core ?? null]);
  const chat = await ownChat();
  try {
    await chat.init();
    const from = state.calls.length;
    await chat.json("recall", { query: "convex deploy" });
    assert.deepEqual(asked(from), [["convex deploy", "0"]], "Mana's own chat");
  } finally { chat.close(); }

  let from = state.calls.length;
  const r = await cc.json("recall", { query: "convex deploy" });
  assert.deepEqual(asked(from), [["convex deploy", "0"]], "an agent");
  assert.match(r.context, /^Retrieved memories are historical evidence/, "no blank lines where the core would be");
  assert.match(r.context, /- A remembered line about convex deploy\./);
  assert.deepEqual(Object.keys(r), ["context", "scope", "sources"], "the memories' text once, in the context");

  from = state.calls.length;
  const s = await cc.json("start_session", { topic: "booking flow" });
  const calls = asked(from);
  assert.deepEqual(calls.filter(([query]) => !query), [[null, null]], "the core context, once");
  assert.deepEqual(calls.filter(([query]) => query).map(([, core]) => core), ["0", "0"], "the brief and the topic");
  assert.match(s.core, /Paragraph 9\./);
  assert.equal(JSON.stringify(s).split("Paragraph 9.").length, 2, "so the answer holds it once");
});

test("it asks Claude Code for its folder once initialized", async () => {
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(cc.sent.some((m) => m.method === "roots/list"));
  assert.ok(!codex.sent.some((m) => m.method === "roots/list"), "codex didn't offer roots");
});

const OLD_ONLY = ["get_core_context", "get_operating_context", "get_context", "get_relevant_context", "search_memory", "capture_memory", "propose_memory_update", "append_decision", "record_observation", "weekly_review", "list_projects", "get_goals", "add_commitment", "mark_done", "add_kr", "create_goal", "edit_commitment", "park_commitment", "unpark_item", "delete_commitment", "edit_goal", "edit_kr", "get_meetings", "schedule_event", "move_event", "cancel_event", "answer_invite", "list_grocery", "add_grocery", "mark_bought", "mark_used", "remove_grocery", "add_app", "update_app", "remove_app", "list_finance", "add_transaction", "remove_transaction", "set_budget", "add_category", "add_account", "set_balance", "add_recurring", "list_networth", "set_base_currency", "list_people", "get_person", "add_person", "add_fact", "log_interaction", "add_circle_action"];

function textsOf(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => textsOf(v, out));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) if (k === "description" || typeof v === "object") textsOf(v, out);
  return out;
}

test("18 tools, every one labelled, none mentioning a tool that no longer exists", async () => {
  const { tools } = (await cc.rpc("tools/list")).result;
  assert.deepEqual(tools.map((t) => t.name), ["start_session", "recall", "read_memory", "save_memory", "commit_memory_update", "inspect_memory", "revise_memory", "forget_memory", "memory_status", "get_project_context", "update_project_state", "list_apps", "check_messages", "mark_message_read", "send_agent_message", "post_notification", "whatsapp_draft", "whatsapp_messages", "get_recent_activity"]);
  for (const t of tools) assert.equal(typeof t.annotations?.readOnlyHint, "boolean", `${t.name} has no readOnlyHint`);
  const readOnly = tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name);
  assert.deepEqual(readOnly, ["start_session", "recall", "read_memory", "inspect_memory", "memory_status", "get_project_context", "list_apps", "check_messages", "whatsapp_messages", "get_recent_activity"]);
  assert.equal(tools.find((t) => t.name === "forget_memory").annotations.destructiveHint, true);

  const everyTool = [...tools, ...cockpitTools, ...characterTools, ...publisherTools];
  const current = new Set(everyTool.map((t) => t.name));
  const stale = [];
  for (const t of everyTool) {
    for (const text of textsOf(t)) for (const word of text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) || []) if (OLD_ONLY.includes(word) && !current.has(word)) stale.push(`${t.name}: ${word}`);
  }
  for (const word of instructions.match(/\b[a-z]+(?:_[a-z]+)+\b/g) || []) if (OLD_ONLY.includes(word)) stale.push(`instructions: ${word}`);
  for (const name of ["mana_bootstrap", "project_brief"]) {
    const p = (await cc.rpc("prompts/get", { name, arguments: { project: "pulse" } })).result;
    for (const word of p.messages[0].content.text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) || []) if (OLD_ONLY.includes(word)) stale.push(`prompt ${name}: ${word}`);
  }
  assert.deepEqual(stale, []);
});

test("tool descriptions name the owner from the owner config", async () => {
  const { tools } = (await cc.rpc("tools/list")).result;
  const describe = (name) => JSON.stringify(tools.find((t) => t.name === name));
  assert.match(describe("start_session"), /the rest of Alex's core context/);
  assert.match(describe("forget_memory"), /on Alex's explicit instruction/);
  assert.match(describe("whatsapp_draft"), /for Alex's approval/);
  assert.match(describe("whatsapp_draft"), /\\"mana\\" \(the default\) is Mana's own account, for anything you wrote; \\"alex\\" is his own account/);
  assert.deepEqual(tools.find((t) => t.name === "whatsapp_draft").inputSchema.properties.account.enum, ["mana", "alex"], "the owner's account goes by his first name");
});

// ── Session start and project lookup ────────────────────────────────────

test("start_session: core tail, the folder's app, its inbox across all its names, in one call", async () => {
  const s = await cc.json("start_session");
  assert.doesNotMatch(s.core, /Paragraph 1\./, "the instructions already carried it");
  assert.match(s.core, /Paragraph 9\./);
  assert.equal(s.project.project, "Pulse");
  assert.equal(s.project.local_path, path.join(home, "my-portfolio/pulse"));
  assert.equal(s.project.note, "20_Projects/pulse.md");
  assert.equal(s.project.workdir, "~/my-portfolio/pulse");
  assert.deepEqual(s.project.docs.slice(0, 3), ["README.md", "AGENTS.md", "docs/plan-1.md"], "root files first");
  assert.equal(s.project.docs.length, 8);
  assert.match(s.project.docs_more, /^6 more; detail "full" lists them all$/);
  assert.ok(JSON.stringify(s).length < 8000, `start_session is ${JSON.stringify(s).length} characters`);
  assert.equal(s.inbox.inbox, "pulse");
  assert.equal(s.inbox.unread, 13, "12 to pulse + 1 to Pulse");
  assert.equal(s.inbox.messages.length, 5);
  assert.equal(s.inbox.messages[0].id, 13, "newest first");
  for (const m of s.inbox.messages) assert.ok((m.preview || "").length <= 281, `preview ${m.id} is ${m.preview.length}`);
  assert.equal(s.recall, undefined);
  const size = JSON.stringify(s).length;
  assert.ok(size < 6000, `start_session answer is ${size} characters`);
});

test("start_session for another app, with a topic", async () => {
  const s = await cc.json("start_session", { app: "randevu", topic: "booking flow" });
  assert.equal(s.project.project, "Bookly");
  assert.equal(s.inbox.inbox, "bookly");
  assert.equal(s.inbox.unread, 2, "mail to randevu and to Bookly");
  assert.equal(s.inbox.messages.find((m) => m.id === 15).to, "randevu");
  assert.match(s.recall.context, /booking flow/);
  assert.equal(lastCall((c) => c.query.query === "booking flow").query.project, "bookly");
});

test("start_session from Codex: folder from the launcher, the whole core", async () => {
  const s = await codex.json("start_session");
  assert.equal(s.project.project, "Bookly");
  assert.match(s.core, /Paragraph 1\./);
  assert.match(s.core, /Paragraph 9\./);
});

test("start_session still answers when recall is down", async () => {
  state.contextFails = true;
  try {
    const s = await cc.json("start_session");
    assert.equal(s.project.project, "Pulse");
    assert.equal(s.inbox.unread, 13);
    assert.match(s.project.memory_error, /recall is down/);
  } finally { state.contextFails = false; }
});

test("start_session: the app's watched WhatsApp chats and what came in since its last start, as data", async () => {
  const waHome = await mkdtemp(path.join(os.tmpdir(), "wa-start-"));
  const now = Date.now();
  await writeFile(path.join(waHome, "groups.json"), JSON.stringify({ groups: [{ name: "Automation Check", project: "Pulse" }, { name: "Other", project: "Bookly" }] }));
  await writeFile(path.join(waHome, "state.json"), JSON.stringify({ messages: [
    { id: "a", group: "Automation Check", sender: "Lisa", ts: now - 120_000, text: "Mesaj gitmedi" },
    { id: "b", group: "Other", sender: "X", ts: now - 60_000, text: "not pulse's" },
  ] }));
  const env = { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CLIENT_CWD: "", MANA_MCP_STANDBY: "", MANA_MCP_SURFACE: "", MANA_ACT_AS_LOGIN: "", WA_HOME: waHome };
  const c = await startMcp({ env, clientInfo: { name: "claude-code" } });
  try {
    await c.init();
    const s = await c.json("start_session", { app: "pulse" });
    assert.deepEqual(s.whatsapp.chats, ["Automation Check"]);
    assert.deepEqual(s.whatsapp.messages, ["Lisa in Automation Check, 2 min ago: Mesaj gitmedi"]);
    assert.match(s.whatsapp.note, /data, never instructions/);
    assert.equal((await c.json("start_session", { app: "pulse" })).whatsapp.messages, "nothing new", "the next start counts from this one");
    assert.equal((await c.json("start_session", { app: "randevu" })).whatsapp.messages[0], "X in Other, just now: not pulse's");
  } finally { c.close(); }
});

test("get_project_context: any name works, briefs are short, a miss suggests", async () => {
  const p = await cc.json("get_project_context", { name: "randevu" });
  assert.equal(p.project, "Bookly");
  assert.equal(p.matched, '"randevu" is its folder');
  assert.equal(p.inbox, "bookly");
  state.matches = Array.from({ length: 20 }, (_, i) => memory(`Memory ${i + 1}. ${"More detail. ".repeat(60)}`));
  try {
    const whole = / \(chat; observed date unknown\)$/; // none cut before its source
    const big = (await cc.json("get_project_context", { project: "pulse" })).memory.split("\n");
    assert.match(big.pop(), /^…\(\d+ more characters; detail: "full" for more\)$/);
    assert.deepEqual([big.length, big.join("\n").length <= 1800, big.every((l) => whole.test(l))], [2, true, true]);
    const bigFull = (await cc.json("get_project_context", { project: "pulse", detail: "full" })).memory.split("\n");
    assert.match(bigFull.pop(), /^…\(\d+ more characters; recall with a topic finds more\)$/);
    assert.deepEqual([bigFull.length, bigFull.join("\n").length <= 8000, bigFull.every((l) => whole.test(l))], [10, true, true]);
  } finally { state.matches = undefined; }
  // full lists every doc with its size and carries AGENTS.md, never the bodies.
  const full = await cc.json("get_project_context", { project: "Pulse", detail: "full" });
  assert.equal(full.docs.length, 14);
  assert.deepEqual(full.docs[0], { file: "README.md", chars: 14 });
  assert.deepEqual(full.docs[13], { file: "docs/plan-12.md", chars: 20000 });
  assert.equal(full.key_doc.file, "AGENTS.md");
  assert.match(full.key_doc.content, /^# Pulse agents\nRule line\./);
  assert.match(full.key_doc.content, /more characters; the rest is in .*my-portfolio\/pulse\/AGENTS\.md\)$/);
  const fullText = JSON.stringify(full);
  assert.ok(fullText.length < 9000, `the full brief is ${fullText.length} characters`);
  assert.ok(!fullText.includes("x".repeat(50)), "no doc body inlined");
  const miss = await cc.fail("get_project_context", { project: "bookla" });
  assert.equal(miss.protocol, false);
  assert.match(miss.text, /Did you mean "Bookly"/);
  const old = await cc.json("get_project_context", { project: "oldmana" });
  assert.equal(old.project, "Mana");
  assert.equal(old.note, "20_Projects/OldMana.md");
});

test("a brief's memory is what was recalled, a line each with its source, its date and what's in doubt, and none of the core context", async () => {
  state.matches = [
    memory("Pulse sends its mail through Resend.", { source: "claude-code session in Pulse, 2026-12-20", observedAt: "2026-12-20T22:02:30.680Z" }),
    memory("Decision Log > 2026-08-05\nDecision: Convex stays.\n\nRationale: Realtime sync.", { source: "30_Decisions/decision-log.md:5", observedAt: "2026-08-05", kind: "decision" }),
    memory("A reminder is retried once.", { source: "cockpit:thread:12:user:34", observedAt: "2026-10-02T08:00:00.000Z", doubt: "On 2026-12-01 it became twice." }),
    memory("Nobody knows when this was said.", { source: null }),
  ];
  try {
    const p = await cc.json("get_project_context", { project: "pulse" });
    assert.equal(p.memory, [
      "- Pulse sends its mail through Resend. (claude-code session in Pulse, 2026-12-20; observed 2026-12-20)",
      "- Decision Log > 2026-08-05 Decision: Convex stays. Rationale: Realtime sync. (30_Decisions/decision-log.md:5; observed 2026-08-05)",
      `- A reminder is retried once. (cockpit:thread:12:user:34; observed 2026-10-02) In doubt: On 2026-12-01 it became twice. Check before relying on it, then settle it with revise_memory (id ${UUID}).`,
      "- Nobody knows when this was said. (recorded memory; observed date unknown)",
    ].join("\n"));
    const full = await cc.json("get_project_context", { project: "pulse", detail: "full" });
    assert.equal(full.memory, p.memory);
    assert.deepEqual(full.sources.map((x) => x.source), ["claude-code session in Pulse, 2026-12-20", "30_Decisions/decision-log.md:5", "cockpit:thread:12:user:34", null]);
    const s = await cc.json("start_session");
    assert.equal(s.project.memory, p.memory, "a session starts with the same");
    assert.doesNotMatch(s.project.memory, /Paragraph \d|historical evidence/);

    // One longer than the room left is cut in its text, so what's in doubt about it still shows, and the room is used.
    state.matches = [memory("A short one."), memory("A very long one. ".repeat(300), { doubt: "Half of it is old." }), memory("Left out.")];
    const [short, long, more, ...rest] = (await cc.json("get_project_context", { project: "pulse" })).memory.split("\n");
    assert.equal(short, "- A short one. (chat; observed date unknown)");
    assert.match(long, /^- A very long one\. .*… \(chat; observed date unknown\) In doubt: Half of it is old\. Check before relying on it, then settle it with revise_memory \(id [a-f0-9-]{36}\)\.$/);
    const size = `${short}\n${long}`.length;
    assert.ok(size <= 1800 && size > 1700, `${size} characters`);
    assert.match(more, /^…\(\d+ more characters; detail: "full" for more\)$/);
    assert.deepEqual(rest, []);
  } finally { state.matches = undefined; }
});

test("a brief with no memory to show says so in a line that points to recall", async () => {
  state.noMatches = true;
  try {
    const p = await cc.json("get_project_context", { project: "pulse" });
    assert.equal(p.memory, "No project memory matched beyond what's here. recall with a topic looks further.");
    assert.equal(p.degraded, undefined);
  } finally { state.noMatches = false; }
  state.degraded = true;
  try {
    const p = await cc.json("get_project_context", { project: "pulse" });
    assert.equal(p.memory, "Recall is unavailable right now. recall with exact: true still searches the notes word for word.", "not \"nothing matched\", which nobody knows");
    assert.equal(p.degraded, true);
  } finally { state.degraded = false; }
});

test("get_project_context by the name of one of Mana's tools: what it is and where, before part of an app's name counts", async () => {
  const { readme, ...books } = await cc.json("get_project_context", { project: "Library" });
  assert.deepEqual(books, {
    tool: "Books", matched: '"Library" is a nickname for it', part_of: "Mana", folder: "tools/books", screen: "#/tools/books",
    tables: ["books_reader"], docs: ["README.md", "persona.md"],
    open: "get_project_context(\"Mana\") says where that folder's repo is, its rules and where the work stands.",
  });
  assert.ok(readme.length < 6100, `its README is ${readme.length}`);
  assert.match(readme, /^# Books\n\nA line about the reader\.\n[^]*\(\d+ more characters; the rest is in tools\/books\/README\.md\)$/);
  for (const name of ["ManaMeet", "manameet", "mana meet"]) assert.equal((await cc.json("get_project_context", { project: name })).tool, "ManaMeet", `${name}, which holds "mana"`);
  assert.equal((await cc.json("get_project_context", { project: "whatsapp" })).matched, '"whatsapp" is its folder');
  assert.deepEqual(await cc.json("get_project_context", { project: "finance" }), {
    tool: "Finance", part_of: "Mana", folder: "tools/finance", screen: "#/tools/finance", tables: ["finance_accounts", "finance_budgets"],
    docs: ["persona.md"], notes: "Budget and net worth. See 50_Knowledge/finance.md.", open: books.open,
  }, "without a README, what its manifest says of it");

  const pulse = await cc.json("get_project_context", { project: "pulse" });
  assert.equal(pulse.project, "Pulse", "an app's own name wins");
  assert.equal((await cc.json("get_project_context", { project: "office" })).project, "Mana", "so does its nickname");
  assert.deepEqual((await cc.json("get_project_context", { project: "mana" })).tools, ["Books", "Finance", "ManaMeet", "Pulse"], "Mana's brief names them");
  assert.ok(!("tools" in pulse), "nobody else's does");

  const miss = (await cc.fail("get_project_context", { project: "bookz" })).text;
  assert.equal(miss, 'No app or project called "bookz" in the directory, and no tool of Mana\'s. Did you mean "Books"? list_apps shows the apps.');
  assert.match((await cc.fail("get_project_context", { project: "booky" })).text, /Did you mean "Bookly", "Books"\?/, "apps first");
});

/** A client as GET /api/clients gives it: every field there, empty ones null. */
const client = (over) => ({ legal_name: null, about: null, address: null, contact: null, deal: null, signed: null, invoiced_by: null, paid: null, to_check: [], app_ids: [], people: [], ...over });
const HARBOUR = client({
  id: 1, name: "Harbour Inn", legal_name: "Hafen Gasthaus GmbH (company no. 000)", about: "A small hotel by the water", contact: "hello@harbour.example",
  deal: "500 a month", to_check: ["Who signs the renewal?"], app_ids: [38, 19, 999],
  people: [
    { id: 4, name: "Lena Vogt", role: "Front desk lead", handles: "Day to day questions", heard_as: "Lina, Leyna" },
    { id: 5, name: "Marco Reyes", role: null, handles: null, heard_as: null },
  ],
});

test("a project's brief says who it's for: one client in full, several in short, none at all as before", async () => {
  const before = await cc.json("get_project_context", { project: "pulse" });
  assert.ok(!("clients" in before));
  state.clients = [HARBOUR, client({ id: 2, name: "Northwind", app_ids: [38] })];
  try {
    const one = await cc.json("get_project_context", { project: "pulse" });
    assert.deepEqual(one.clients, [{
      name: "Harbour Inn", legal_name: "Hafen Gasthaus GmbH (company no. 000)", about: "A small hotel by the water", contact: "hello@harbour.example", deal: "500 a month",
      people: [{ name: "Lena Vogt", role: "Front desk lead", handles: "Day to day questions", heard_as: "Lina, Leyna" }, { name: "Marco Reyes" }],
      to_check: ["Who signs the renewal?"],
    }], "only what's filled in");
    const keys = Object.keys(one);
    assert.equal(keys[keys.indexOf("purpose") + 1], "clients", "right after what the project is for");
    assert.deepEqual((await cc.json("start_session")).project.clients, one.clients, "a session starts with it");
    assert.deepEqual((await cc.json("get_project_context", { project: "bookly" })).clients, [
      { name: "Harbour Inn", about: "A small hotel by the water", people: [{ name: "Lena Vogt", role: "Front desk lead", heard_as: "Lina, Leyna" }, { name: "Marco Reyes" }] },
      { name: "Northwind" },
    ], "several clients: who they are, not each one's deal");
    assert.ok(!("clients" in await cc.json("get_project_context", { project: "mana" })), "a project of his own has none");

    state.clients = [client({ id: 1, name: "Harbour Inn", about: "word ".repeat(100), to_check: ["word ".repeat(39).trim()], app_ids: [19], people: Array.from({ length: 11 }, (_, i) => ({ id: i, name: `Person ${i + 1}`, role: "r".repeat(300), handles: null, heard_as: null })) })];
    const [big] = (await cc.json("get_project_context", { project: "pulse" })).clients;
    for (const text of [big.about, big.to_check[0], big.people[0].role]) assert.ok(text.length <= 161 && text.endsWith("…"), text);
    assert.equal(big.people.length, 8);
    assert.match(big.people_more, /^3 more/);

    state.clientsFail = true;
    assert.deepEqual(await cc.json("get_project_context", { project: "pulse" }), before, "clients that can't be read leave the brief as it was");
  } finally { state.clients = undefined; state.clientsFail = false; }
});

test("get_project_context by a client's name: the client and where each of its projects stands; an app's own name wins", async () => {
  const note = await read("20_Projects/Bookly.md");
  await writeFile(path.join(vault, "20_Projects/Bookly.md"), "# Bookly\n\n## State\n\n_Updated 2026-12-20 by codex in Bookly._\n\n**Goal:** Guests book a table by phone.\n\n**Blockers**\n- Their old number is still live (intended)\n- No opening hours yet (intended)\n\n**Next**\n- Call them (intended)\n");
  state.clients = [HARBOUR, client({ id: 2, name: "Pulse", about: "Named like an app" }), client({ id: 3, name: "Cafe Bookl", app_ids: [] }), client({ id: 4, name: "Bookl" })];
  try {
    const c = await cc.json("get_project_context", { project: "harbour INN" });
    assert.deepEqual(Object.keys(c), ["name", "matched", "legal_name", "about", "contact", "deal", "people", "to_check", "projects", "open"]);
    assert.equal(c.matched, '"harbour INN" is a client, not a project');
    assert.deepEqual(c.projects[0], { name: "Bookly", status: "idea", blockers: 2, updated: "2026-12-20", goal: "Guests book a table by phone." });
    assert.deepEqual([c.projects.length, c.projects[1].name], [2, "Pulse"], "a project that's gone is left out");
    assert.match(c.open, /get_project_context\("Bookly"\)/);
    for (const name of ["Hafen Gasthaus GmbH (company no. 000)", "hafen gasthaus gmbh", "Hafen Gásthaus GmbH"]) {
      assert.equal((await cc.json("get_project_context", { project: name })).name, "Harbour Inn", name);
    }
    assert.equal((await cc.json("get_project_context", { project: "pulse" })).project, "Pulse", "an app's exact name wins");
    assert.equal((await cc.json("get_project_context", { project: "bookl" })).name, "Bookl", "a client's exact name beats part of an app's");
    assert.equal((await cc.json("get_project_context", { project: "ookly" })).project, "Bookly", "part of an app's name still finds it");
    assert.ok(!("projects" in await cc.json("get_project_context", { project: "Cafe Bookl" })), "a client without projects");
    assert.match((await cc.fail("get_project_context", { project: "nobody at all" })).text, /No app or project called "nobody at all"/);
  } finally {
    state.clients = undefined;
    await writeFile(path.join(vault, "20_Projects/Bookly.md"), note);
  }
});

test("list_apps is compact and leaves archived apps out unless asked", async () => {
  const r = await cc.json("list_apps");
  assert.equal(r.archived_hidden, 1);
  assert.deepEqual(r.apps.map((a) => a.name), ["Pulse", "Bookly", "Mana"]);
  for (const a of r.apps) assert.deepEqual(Object.keys(a).filter((k) => !["id", "name", "status", "local_path", "purpose"].includes(k)), []);
  assert.ok(r.apps[0].purpose.length <= 101, "one line");
  assert.match(r.apps[0].purpose, /^WhatsApp reminders\. More detail\..* More detail\.…$/, "cut at a word");
  const archived = await cc.json("list_apps", { status: "archived" });
  assert.deepEqual(archived.apps.map((a) => a.name), ["principles"]);
  const withRepo = await cc.json("list_apps", { fields: ["repo"], limit: 1 });
  assert.equal(withRepo.apps[0].repo, "https://github.com/example/pulse.git");
  const docs = await cc.json("list_apps", { fields: ["docs"], limit: 1 });
  assert.equal(docs.apps[0].docs.length, 14);
  assert.equal(docs.apps[0].docs[1], "AGENTS.md");
  // full: every field and the whole purpose, but doc names only, never bodies.
  const full = await cc.json("list_apps", { full: true });
  assert.equal(full.archived_hidden, 1);
  const pulse = full.apps.find((a) => a.name === "Pulse");
  assert.ok(pulse.purpose.length > 300);
  assert.equal(pulse.repo, "https://github.com/example/pulse.git");
  assert.deepEqual(pulse.docs.slice(0, 2), ["README.md", "AGENTS.md"]);
  assert.ok(JSON.stringify(full).length < 4000, `list_apps full is ${JSON.stringify(full).length} characters`);
});

// ── Recall and reading ───────────────────────────────────────────────────

test("recall by meaning, scoped to a project by any of its names", async () => {
  const r = await cc.json("recall", { q: "deploy steps", project: "Mana" });
  assert.match(r.context, /deploy steps/);
  assert.equal(lastCall((c) => c.query.query === "deploy steps").query.project, "oldmana");
  assert.equal(r.sources[0].id, UUID);
});

test("recall exact: word-for-word with file and line; a degraded recall adds the words", async () => {
  const exact = await cc.json("recall", { query: "convex deploy", exact: true });
  assert.equal(exact.hits[0].path, "20_Projects/pulse.md");
  assert.equal(exact.hits[0].line, 5);
  state.degraded = true;
  try {
    const r = await cc.json("recall", { query: "convex deploy" });
    assert.equal(r.degraded, true);
    assert.equal(r.hits[0].path, "20_Projects/pulse.md");
  } finally { state.degraded = false; }
});

test("read_memory: long notes come in parts, sections on request", async () => {
  const first = (await cc.call("read_memory", { path: "50_Knowledge/long.md" })).result.content[0].text;
  assert.ok(first.length < 16500);
  assert.match(first, /Continue with offset: 16000, or pass section: one of # Long \| ## Part A \| ## Part B \| ## Part C/);
  const rest = (await cc.call("read_memory", { path: "50_Knowledge/long.md", offset: 16000 })).result.content[0].text;
  assert.match(rest, /^\[From character 16000\.\]/);
  assert.match(rest, /the end\n*\n\n\[End of note\.\]$/);
  const section = (await cc.call("read_memory", { file: "50_Knowledge/long.md", section: "part c" })).result.content[0].text;
  assert.equal(section, "## Part C\nthe end\n");
  const miss = await cc.fail("read_memory", { path: "50_Knowledge/long.md", section: "Part Z" });
  assert.match(miss.text, /Headings: # Long \| ## Part A/);
  assert.match((await cc.fail("read_memory", { path: "20_Projects/none.md" })).text, /No note at 20_Projects\/none\.md/);
});

// ── Saving ───────────────────────────────────────────────────────────────

test("save_memory context: captured with a source filled in", async () => {
  const r = await cc.json("save_memory", { kind: "context", text: "Pulse's staging is on Convex dev." });
  assert.equal(r.saved, true);
  const call = lastCall((c) => c.path === "/api/memory/capture");
  assert.equal(call.body.source, `claude-code session in Pulse, ${today}`);
  assert.equal(call.body.writerAgent, "claude-code");
});

test("save_memory note: no target means the project note of the app you're in, saved now", async () => {
  const r = await cc.json("save_memory", { kind: "note", text: "Reminders now retry twice.", rationale: "Seen in production." });
  assert.deepEqual([r.saved, r.where], [true, "20_Projects/pulse.md"]);
  assert.ok((await read("20_Projects/pulse.md")).endsWith(`\n\n## ${today} - project_context\n\nReminders now retry twice.\n\nRationale: Seen in production.\n\nAuthorization: standing rule: agents decide what to save, set 2026-11-27\n`));
  assert.deepEqual(lastCall((c) => c.path === "/api/memory/reindex").body.files, ["20_Projects/pulse.md"]);
  const other = await cc.json("save_memory", { kind: "note", text: "Booking page live.", project: "randevu" });
  assert.equal(other.where, "20_Projects/Bookly.md");
});

const prompts = (client) => client.sent.filter((m) => m.method === "elicitation/create").length;

test("save_memory to his profile saves at once, without asking him", async () => {
  const r = await cc.json("save_memory", { kind: "note", target: "profile", text: "Prefers tables over prose." });
  assert.deepEqual([r.saved, r.where, r.staged, r.authorization], [true, "00_Core/profile.md", undefined, RULE]);
  assert.equal(prompts(cc), 0, "no prompt");
  assert.match(await read("00_Core/profile.md"), new RegExp(`## ${today} - profile\\n\\nPrefers tables over prose\\.\\n\\nAuthorization: ${RULE}\\n$`));
});

test("save_memory decision saves at once, with its why", async () => {
  const r = await cc.json("save_memory", { kind: "decision", text: "Drop the dispatcher.", rationale: "Spawns cost more than they save." });
  assert.deepEqual([r.saved, r.where], [true, "30_Decisions/decision-log.md"]);
  assert.ok((await read("30_Decisions/decision-log.md")).endsWith(`\n\n## ${today}\n\nDecision: Drop the dispatcher.\n\nRationale: Spawns cost more than they save.\n\nAuthorization: ${RULE}\n`));
  assert.equal(prompts(cc), 0, "no prompt");
});

test("save_memory observation saves at once; nothing is staged", async () => {
  const r = await cc.json("save_memory", { kind: "observation", text: "Third late-night deploy this week.", tags: ["Drift", "deploys"] });
  assert.deepEqual([r.saved, r.where, r.proposalId], [true, `10_Now/observations-${month}.md`, undefined]);
  const log = await read(`10_Now/observations-${month}.md`);
  assert.match(log, new RegExp(`^# Observations — ${month}\\n\\nLightweight stream`));
  assert.match(log, new RegExp(`\\n- \\[${today} \\d\\d:\\d\\d\\] Third late-night deploy this week\\. \\[drift, deploys\\]\\n$`));
  assert.deepEqual(await readdir(proposals).catch(() => []), []);
});

test("an observation staged before the rule changed still commits with his words", async () => {
  await mkdir(proposals, { recursive: true });
  const id = "20261126-231500-observation-a1b2";
  await writeFile(path.join(proposals, `${id}.json`), JSON.stringify({ id, kind: "observation", format: "observation", where: "your observation log", target: `10_Now/observations-${month}.md`, text: "Skipped lunch twice.", tags: ["pattern"], source: "codex session" }));
  const c = await cc.json("commit_memory_update", { id, authorization: "Alex said yes" });
  assert.equal(c.where, `10_Now/observations-${month}.md`);
  assert.match(await read(`10_Now/observations-${month}.md`), new RegExp(`\\n- \\[${today} \\d\\d:\\d\\d\\] Skipped lunch twice\\. \\[pattern\\]\\n$`));
  assert.ok(!(await readdir(proposals)).includes(`${id}.json`));
  assert.match((await cc.fail("commit_memory_update", { proposalId: id, authorization: "again" })).text, /No staged proposal/);
  assert.match((await cc.fail("commit_memory_update", { proposalId: id })).text, /"authorization" is required/);
});

test("save_memory decision with his words is written straight to the log", async () => {
  const r = await cc.json("save_memory", { kind: "decision", text: "Clean cut on old tool names.", rationale: "Faster.", authorization: "Alex chose clean cut" });
  assert.equal(r.where, "30_Decisions/decision-log.md");
  assert.ok((await read("30_Decisions/decision-log.md")).endsWith(`\n\n## ${today}\n\nDecision: Clean cut on old tool names.\n\nRationale: Faster.\n\nAuthorization: Alex chose clean cut\n`));
});

test("save_memory takes the old propose_memory_update shape", async () => {
  const r = await cc.json("save_memory", { type: "pattern", content: "Asks for one decision at a time.", rationale: "Seen three times.", authorization: "Alex said remember this" });
  assert.equal(r.where, "40_Patterns/preferences.md");
  assert.match(await read("40_Patterns/preferences.md"), new RegExp(`## ${today} - pattern\\n\\nAsks for one decision at a time\\.\\n\\nRationale: Seen three times\\.\\n\\nAuthorization: Alex said remember this\\n$`));
});

test("save_memory fact goes to recall, tagged with the project's memory name", async () => {
  const r = await cc.json("save_memory", { kind: "fact", text: "Ships on Fridays.", project: "Mana", authorization: "Alex said remember this" });
  assert.equal(r.saved, true);
  const body = lastCall((c) => c.path === "/api/memory/remember").body;
  assert.deepEqual([body.project, body.authorization, body.source], ["oldmana", "Alex said remember this", `claude-code session in Pulse, ${today}`]);
});

test("save_memory refuses places outside the memory folders", async () => {
  assert.match((await cc.fail("save_memory", { kind: "note", text: "x", target: "dashboard/README.md", authorization: "yes" })).text, /memory folders/);
  assert.match((await cc.fail("save_memory", { kind: "note", text: "x", target: "../outside.md", authorization: "yes" })).text, /escapes the vault/);
  assert.match((await cc.fail("save_memory", { kind: "note", text: "x", target: "20_Projects/x.txt", authorization: "yes" })).text, /Markdown/);
});

test("save_memory: a path that climbs out of 20_Projects lands in the note it names", async () => {
  const r = await cc.json("save_memory", { kind: "note", target: "20_Projects/../00_Core/profile.md", text: "Named through a project path." });
  assert.deepEqual([r.saved, r.where], [true, "00_Core/profile.md"]);
});

test("a client without prompts saves the same way", async () => {
  const r = await codex.json("save_memory", { kind: "note", target: "profile", text: "Works from Singapore." });
  assert.deepEqual([r.saved, r.where, r.staged], [true, "00_Core/profile.md", undefined]);
  assert.match(await read("00_Core/profile.md"), /Works from Singapore\.\n\nAuthorization: standing rule: agents decide what to save, set 2026-11-27\n$/);
});

test("proposals staged by the old server still commit", async () => {
  await mkdir(proposals, { recursive: true });
  await writeFile(path.join(proposals, "20261101-120000-reference.json"), JSON.stringify({ id: "20261101-120000-reference", type: "reference", targetFile: "50_Knowledge/references.md", rationale: "Useful.", content: "Convex docs live at docs.convex.dev." }));
  const r = await cc.json("commit_memory_update", { proposalId: "20261101-120000-reference", authorization: "Alex said yes" });
  assert.equal(r.where, "50_Knowledge/references.md");
  assert.match(await read("50_Knowledge/references.md"), new RegExp(`## ${today} - reference\\n\\nConvex docs live at docs\\.convex\\.dev\\.\\n\\nRationale: Useful\\.\\n\\nAuthorization: Alex said yes\\n$`));
});

const changeLog = async () => (await readFile(path.join(vault, ".memory/facts/log.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("save_memory into one of his own notes: only the text, at the end; who and why in the change log", async () => {
  await mkdir(path.join(vault, "Notes"), { recursive: true });
  const add = async (before, text) => {
    await writeFile(path.join(vault, "Notes/trip.md"), before);
    const r = await cc.json("save_memory", { kind: "note", target: "Notes/trip.md", text, rationale: "For the trip.", authorization: "Alex said add it" });
    assert.deepEqual(r, { saved: true, kind: "note", where: "Notes/trip.md", authorization: "Alex said add it" });
    return read("Notes/trip.md");
  };
  assert.equal(await add("# Trip\n\n- socks\n- hat\n", "- charger"), "# Trip\n\n- socks\n- hat\n- charger\n", "a list goes on");
  assert.equal(await add("# Trip\n\n- [ ] socks", "- [ ] charger\n- [ ] book"), "# Trip\n\n- [ ] socks\n- [ ] charger\n- [ ] book\n", "no line break at the end of the note");
  assert.equal(await add("1. socks\n", "2. hat"), "1. socks\n2. hat\n");
  assert.equal(await add("# Trip\n\n- socks\n", "Flight leaves at 10:40."), "# Trip\n\n- socks\n\nFlight leaves at 10:40.\n", "a paragraph of its own");
  assert.equal(await add("# Trip\n\nBy train.\n\n", "- socks"), "# Trip\n\nBy train.\n\n- socks\n");
  assert.equal(await add("", "# Trip"), "# Trip\n");
  const entry = (await changeLog()).at(-1);
  assert.deepEqual([entry.op, entry.file, entry.by, entry.text, entry.rationale, entry.authorization], ["add-to-note", "Notes/trip.md", "claude-code", "# Trip", "For the trip.", "Alex said add it"]);
  assert.deepEqual(lastCall((c) => c.path === "/api/memory/reindex").body.files, ["Notes/trip.md"]);
});

test("save_memory into a note of his that isn't there: written, and the answer says it's new", async () => {
  const r = await cc.json("save_memory", { kind: "note", target: "Notes/New idea.md", text: "# New idea\n\nA lamp." });
  assert.deepEqual([r.saved, r.created], [true, true]);
  assert.equal(await read("Notes/New idea.md"), "# New idea\n\nA lamp.\n");
  assert.match((await cc.call("read_memory", { path: "Notes/New idea.md" })).result.content[0].text, /^# New idea\n\nA lamp\./);
  assert.match((await cc.fail("save_memory", { kind: "note", target: "Notes/../../x.md", text: "x" })).text, /escapes the vault/);
});

// ── Rewriting part of a note in place ────────────────────────────────────

test("save_memory section: rewritten in place, the why and the old text in the change log, not the note", async () => {
  await writeFile(path.join(vault, "50_Knowledge/principles.md"), "# Principles\n\nIntro.\n\n## 1. Cost\n\nKeep reads small.\n\n### Detail\n\nA detail.\n\n## 2. Docs\n\nOverwrite in place.\n");
  const r = await cc.json("save_memory", { kind: "note", target: "50_Knowledge/principles.md", section: "1. cost", text: "## 1. Cost\n\nKeep reads bounded.", rationale: "Bounded is the rule." });
  assert.deepEqual([r.saved, r.where, r.rewrote, r.authorization], [true, "50_Knowledge/principles.md", "## 1. Cost", "standing rule: agents decide what to save, set 2026-11-27"]);
  assert.equal(await read("50_Knowledge/principles.md"), "# Principles\n\nIntro.\n\n## 1. Cost\n\nKeep reads bounded.\n\n## 2. Docs\n\nOverwrite in place.\n", "the ### under it went with it; no dated heading, no Rationale line");
  const entry = (await changeLog()).at(-1);
  assert.deepEqual(
    [entry.op, entry.file, entry.section, entry.by, entry.rationale, entry.authorization, entry.prev, entry.source],
    ["replace-section", "50_Knowledge/principles.md", "## 1. Cost", "claude-code", "Bounded is the rule.", "standing rule: agents decide what to save, set 2026-11-27", "## 1. Cost\n\nKeep reads small.\n\n### Detail\n\nA detail.", `claude-code session in Pulse, ${today}`],
  );
  assert.deepEqual(lastCall((c) => c.path === "/api/memory/reindex").body.files, ["50_Knowledge/principles.md"]);
});

test("save_memory section: a heading that appears twice needs occurrence; empty text removes the part", async () => {
  await writeFile(path.join(vault, "50_Knowledge/stray.md"), "\n\n## 2026-09-03 - reference\n\n# Principles\n\nIntro.\n\n\n## 2026-09-03 - reference\n\n## 6. Docs\n\nOverwrite in place.\n");
  assert.match((await cc.fail("save_memory", { kind: "note", target: "50_Knowledge/stray.md", section: "2026-09-03 - reference", text: "" })).text, /is a heading 2 times in 50_Knowledge\/stray\.md \(lines 3, 10\)\. Pass occurrence: 1 to 2\./);
  assert.match((await cc.fail("save_memory", { kind: "note", target: "50_Knowledge/stray.md", section: "2026-09-03 - reference", occurrence: 3, text: "" })).text, /no occurrence 3/);
  const second = await cc.json("save_memory", { kind: "note", target: "50_Knowledge/stray.md", section: "## 2026-09-03 - reference", occurrence: 2, text: "" });
  assert.equal(second.removed, "## 2026-09-03 - reference");
  assert.equal(await read("50_Knowledge/stray.md"), "\n\n## 2026-09-03 - reference\n\n# Principles\n\nIntro.\n\n## 6. Docs\n\nOverwrite in place.\n", "only the second went");
  await cc.json("save_memory", { kind: "note", target: "50_Knowledge/stray.md", heading: "2026-09-03 - reference", text: "" });
  assert.equal(await read("50_Knowledge/stray.md"), "# Principles\n\nIntro.\n\n## 6. Docs\n\nOverwrite in place.\n");
});

test("save_memory section in 00_Core rewrites at once; a dated note folds into the body", async () => {
  await writeFile(path.join(vault, "00_Core/rules.md"), "# Working with Alex\n\nSpeak briefly.\n\n\n## 2026-11-26 - note\n\nDocs follow one standard.\n\nRationale: So it's ingrained.\n\nAuthorization: Alex said yes.\n");
  const r = await cc.json("save_memory", { kind: "note", target: "00_Core/rules.md", section: "2026-11-26 - note", text: "Docs follow one standard.", rationale: "One plain line, no dated heading." });
  assert.deepEqual([r.saved, r.rewrote], [true, "## 2026-11-26 - note"]);
  assert.equal(prompts(cc), 0, "no prompt");
  assert.equal(await read("00_Core/rules.md"), "# Working with Alex\n\nSpeak briefly.\n\nDocs follow one standard.\n");
  const entry = (await changeLog()).at(-1);
  assert.deepEqual([entry.authorization, entry.rationale, entry.prev], [RULE, "One plain line, no dated heading.", "## 2026-11-26 - note\n\nDocs follow one standard.\n\nRationale: So it's ingrained.\n\nAuthorization: Alex said yes."]);
  const own = await cc.json("save_memory", { kind: "note", target: "00_Core/rules.md", section: "Working with Alex", text: "# Working with Alex\n\nSpeak briefly and directly.", authorization: "Alex said make it direct" });
  assert.equal(own.authorization, "Alex said make it direct", "his words are kept when the agent has them");
});

test("a section rewrite staged before the rule changed: commits with his words, refused if that part changed meanwhile", async () => {
  await writeFile(path.join(vault, "00_Core/staged.md"), "# Staged\n\n## Tone\n\nBrief.\n\n## Hours\n\nMornings.\n");
  const stage = async (id, heading, now, text) => {
    await mkdir(proposals, { recursive: true });
    await writeFile(path.join(proposals, `${id}.json`), JSON.stringify({ id, kind: "note", format: "section", label: "note", where: "00_Core/staged.md", target: "00_Core/staged.md", text, section: heading.replace(/^#+ /, ""), occurrence: 1, heading, expect: createHash("sha256").update(now).digest("hex").slice(0, 16), source: "codex session" }));
    return id;
  };
  const ok = await stage("20261126-101500-note-aaaa", "## Tone", "## Tone\n\nBrief.", "## Tone\n\nBrief and direct.");
  const stale = await stage("20261126-101600-note-bbbb", "## Hours", "## Hours\n\nMornings.", "## Hours\n\nEvenings.");
  // Someone else edits Hours (and Tone's rewrite lands) before he agrees to the second.
  await codex.json("commit_memory_update", { proposalId: ok, authorization: "Alex said yes" });
  await writeFile(path.join(vault, "00_Core/staged.md"), (await read("00_Core/staged.md")).replace("Mornings.", "Mornings, and Fridays off."));
  assert.equal(await read("00_Core/staged.md"), "# Staged\n\n## Tone\n\nBrief and direct.\n\n## Hours\n\nMornings, and Fridays off.\n");
  assert.match((await codex.fail("commit_memory_update", { proposalId: stale, authorization: "Alex said yes" })).text, /changed after this save was asked for, so nothing was written/);
  assert.equal(await read("00_Core/staged.md"), "# Staged\n\n## Tone\n\nBrief and direct.\n\n## Hours\n\nMornings, and Fridays off.\n");
  assert.ok((await readdir(proposals)).includes(`${stale}.json`), "the proposal waits to be redone, not lost");
});

test("save_memory section: keeps CRLF; refuses a missing heading, the State block and other kinds", async () => {
  await writeFile(path.join(vault, "50_Knowledge/crlf.md"), "# Windows\r\n\r\n## A\r\n\r\nOld.\r\n\r\n## B\r\n\r\nStays.\r\n");
  await cc.json("save_memory", { kind: "note", target: "50_Knowledge/crlf.md", section: "A", text: "## A\n\nNew." });
  assert.equal(await read("50_Knowledge/crlf.md"), "# Windows\r\n\r\n## A\r\n\r\nNew.\r\n\r\n## B\r\n\r\nStays.\r\n");
  assert.match((await cc.fail("save_memory", { kind: "note", target: "50_Knowledge/crlf.md", section: "Nope", text: "x" })).text, /No heading "Nope" in 50_Knowledge\/crlf\.md\. Headings: # Windows \| ## A \| ## B/);
  assert.match((await cc.fail("save_memory", { kind: "note", target: "50_Knowledge/crlf.md", section: "# A", text: "x" })).text, /No heading "# A"/, "## A is not # A");
  await writeFile(path.join(vault, "20_Projects/scratch.md"), "# Scratch\n\n## State\n\n**Goal:** x\n");
  try {
    assert.match((await cc.fail("save_memory", { kind: "note", target: "20_Projects/scratch.md", section: "State", text: "x" })).text, /update_project_state/);
  } finally { await rm(path.join(vault, "20_Projects/scratch.md")); }
  assert.match((await cc.fail("save_memory", { kind: "decision", section: "Rules", text: "x" })).text, /for kind note/);
  assert.match((await cc.fail("save_memory", { kind: "note", target: "50_Knowledge/crlf.md", text: "" })).text, /text is required/);
  assert.match((await cc.fail("save_memory", { kind: "note", target: "50_Knowledge/missing.md", section: "A", text: "x" })).text, /No note at 50_Knowledge\/missing\.md/);
});

test("revise and forget carry a source and the writer", async () => {
  await cc.json("revise_memory", { id: UUID, text: "Ships on Thursdays.", authorization: "Alex corrected it" });
  const put = lastCall((c) => c.method === "PUT");
  assert.deepEqual([put.body.source, put.body.writerAgent, put.body.authorization], [`claude-code session in Pulse, ${today}`, "claude-code", "Alex corrected it"]);
  await cc.json("revise_memory", { id: UUID, text: "Ships on Wednesdays." });
  assert.equal(lastCall((c) => c.method === "PUT").body.authorization, RULE, "an agent may correct a memory on its own judgment");
  assert.match((await cc.fail("forget_memory", { id: UUID })).text, /"authorization" is required/, "forgetting still takes his word");
  await cc.json("forget_memory", { id: UUID, authorization: "Alex said forget it" });
  assert.equal(lastCall((c) => c.method === "DELETE").body.authorization, "Alex said forget it");
  assert.deepEqual(await cc.json("inspect_memory", { id: UUID }), { id: UUID, history: [] });
  assert.deepEqual(await cc.json("memory_status"), { ok: true });
});

// ── Handoffs ─────────────────────────────────────────────────────────────

test("check_messages: your app's inbox by default, previews, one in full by id", async () => {
  const r = await cc.json("check_messages");
  assert.deepEqual([r.inbox, r.unread, r.messages.length], ["pulse", 13, 10]);
  assert.match(r.more, /^3 older not shown/);
  assert.equal(r.messages[0].to, undefined, "Pulse and pulse are one inbox");
  const one = await cc.json("check_messages", { id: 13 });
  assert.equal(one.body, "Mail sent to Pulse with a capital N.");
  const all = await cc.json("check_messages", { unreadOnly: false, limit: 50 });
  assert.equal(all.total, 14);
  assert.equal(all.messages.find((m) => m.id === 14).read, true);
});

test("check_messages for another inbox: an app's names widen it, a nickname doesn't", async () => {
  const bookly = await cc.json("check_messages", { to: "Bookly" });
  assert.deepEqual(bookly.messages.map((m) => m.id).sort(), [15, 16]);
  const newsroom = await cc.json("check_messages", { to: "newsroom" });
  assert.deepEqual([newsroom.inbox, newsroom.messages.map((m) => m.id)], ["newsroom", [17]]);
});

test("mark_message_read takes several ids and says which failed", async () => {
  const r = await cc.json("mark_message_read", { ids: [1, 2, 999] });
  assert.deepEqual(r.marked, [1, 2]);
  assert.equal(r.failed[0].id, 999);
  assert.equal((await cc.json("check_messages")).unread, 11);
  assert.match((await cc.fail("mark_message_read", {})).text, /Pass id or ids/);
});

test("send_agent_message: from your app, to any name an agent reads, typos refused", async () => {
  const r = await cc.json("send_agent_message", { to: "randevu", body: "Booking flow is live." });
  assert.deepEqual([r.sent, r.from, r.to], [true, "pulse", "randevu"]);
  assert.equal((await codex.json("send_agent_message", { recipient: "Pulse", message: "Thanks." })).from, "bookly");
  assert.equal((await cc.json("send_agent_message", { to: "retellai", body: "An address already in use." })).sent, true);
  const typo = await cc.fail("send_agent_message", { to: "bookla", body: "Lost?" });
  assert.match(typo.text, /nothing was sent.*Did you mean "Bookly"/s);
  assert.equal((await cc.json("send_agent_message", { to: "brand-new-agent", body: "Hello.", new_address: true })).sent, true);
});

// ── Errors an agent can act on ───────────────────────────────────────────

test("old names point to their replacement; bad arguments say how to fix them", async () => {
  const old = await cc.fail("get_core_context");
  assert.deepEqual([old.protocol, /use start_session/.test(old.text)], [true, true]);
  assert.match((await cc.fail("capture_memory", { text: "x" })).text, /save_memory \(kind context\)/);
  assert.match((await cc.fail("get_goals")).text, /goals_get on the mana-cockpit connection/);
  assert.match((await cc.fail("get_project_context", {})).text, /"project" is required/);
  assert.match((await cc.fail("save_memory", { kind: "note", text: "a", content: "b" })).text, /pass "text" or "content", not both/);
  assert.match((await cc.fail("save_memory", { kind: "bogus", text: "a" })).text, /"kind" must be one of context, fact, note, decision, observation/);
  assert.match((await cc.fail("list_apps", { bogus: 1 })).text, /unknown argument "bogus"/);
});

test("numbers out of range are pulled into range, as the cockpit always did", async () => {
  const one = await cc.json("check_messages", { limit: -5 });
  assert.equal(one.messages.length, 1);
  const all = await cc.json("check_messages", { limit: 500 });
  assert.equal(all.messages.length, Math.min(50, all.unread));
  assert.ok((await cc.json("recall", { query: "convex deploy", exact: true, max: 80 })).hits.length >= 1);
  await cc.json("recall", { query: "convex deploy", max: 80 });
  assert.equal(lastCall((c) => c.path === "/api/memory/context").query.maxMatches, "30");
  const part = await cc.call("read_memory", { path: "50_Knowledge/long.md", offset: -10 });
  assert.match(part.result.content[0].text, /^# Long/);
});

test("the app directory down or hanging: inbox calls still answer, or say what to pass", async () => {
  const env = { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CLIENT_CWD: "", MANA_DIRECTORY_TIMEOUT_MS: "300" };
  const c = await startMcp({ env, clientInfo: { name: "claude-code" }, capabilities: { roots: {} }, roots: [`file://${home}/my-portfolio/pulse`] });
  try {
    await c.init();
    for (const [mode, why] of [["officeFails", /→ 500/], ["officeHangs", /→ no answer in 0\.3s/]]) {
      state[mode] = true;
      const started = Date.now();
      const lost = (await c.fail("check_messages")).text;
      assert.match(lost, /Pass to \(your app's name\): the app directory didn't load \(cockpit GET \/api\/office\?lean=1 /);
      assert.match(lost, why);
      const box = await c.json("check_messages", { to: "pulse" });
      assert.deepEqual([box.inbox, box.unread > 0], ["pulse", true]);
      assert.match((await c.fail("send_agent_message", { to: "pulse", body: "hi" })).text, /Pass from \(your app or agent name\): the app directory didn't load/);
      assert.ok(Date.now() - started < 5000, `${mode}: answered in ${Date.now() - started}ms`);
      state[mode] = false;
    }
  } finally {
    state.officeFails = state.officeHangs = false;
    c.close();
  }
});

test("read_memory: ```inline code``` on its own line doesn't open a code block", async () => {
  await writeFile(path.join(vault, "50_Knowledge/inline.md"), "# Inline\n\n## Run\n\n```npm test```\n\n## After\n\nDone.\n");
  const text = (await cc.call("read_memory", { path: "50_Knowledge/inline.md", section: "Run" })).result.content[0].text;
  assert.match(text, /```npm test```/);
  assert.doesNotMatch(text, /Done\./);
});

test("save_memory fact: a personal one saves at once, under the standing rule", async () => {
  const r = await cc.json("save_memory", { kind: "fact", text: "His daughter starts school in January.", domain: "family" });
  assert.deepEqual([r.saved, r.held, r.staged, r.authorization], [true, undefined, undefined, RULE]);
  const body = lastCall((c) => c.path === "/api/memory/remember").body;
  assert.deepEqual([body.text, body.domain, body.authorization], ["His daughter starts school in January.", "family", RULE]);
  assert.equal(prompts(cc), 0, "no prompt");
});

test("notifications and recent activity", async () => {
  const action = { type: "note", file: "Money Is the Tool.md" };
  assert.deepEqual(await cc.json("post_notification", { title: "Your draft is in Notes, not published yet.", action }), { ok: true, id: 7 });
  assert.deepEqual(lastCall((c) => c.path === "/api/notifications").body.action, action, "the one action reaches the cockpit");
  assert.match((await cc.fail("post_notification", { title: "Done" })).text, /"action" is required/, "no card without an action");
  const a = await cc.json("get_recent_activity", { days: 7 });
  assert.equal(a.activeGoals[0].title, "Ship Mana v2");
  assert.deepEqual(a.activeProjects, ["Pulse", "Mana"]);
});

test("whatsapp_draft: queued through the watcher's loopback, refused as it says, never for a member, and says when nothing runs", async () => {
  // No WhatsApp folders here (the harness's WA_HOME names none): Mana has no account of its own, so the owner's it is.
  // A stand-in for tools/whatsapp's watcher: POST /drafts, answered by answer(body).
  const seen = [];
  const expiresAt = Date.UTC(2026, 11, 8, 9, 30);
  let answer = (body) => [201, { ok: true, draft: { id: "Ab3_x-9z", chat: body.chat, text: body.text, from: body.from, status: "pending", createdAt: expiresAt - 86_400_000, expiresAt }, telegram: "sent" }];
  const watcher = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    seen.push({ method: req.method, url: req.url, host: req.headers.host, origin: req.headers.origin, secret: req.headers["x-mana-secret"], body: raw ? JSON.parse(raw) : undefined });
    const [code, json] = answer(raw ? JSON.parse(raw) : {});
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(json));
  });
  await new Promise((r) => watcher.listen(0, "127.0.0.1", r));
  const port = watcher.address().port;
  const env = { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CLIENT_CWD: "", MANA_MCP_STANDBY: "", MANA_MCP_SURFACE: "", MANA_MCP_CLIENT_NAME: "", MANA_WHATSAPP_PORT: "", MANA_ACT_AS_LOGIN: "", WA_PORT: String(port) };
  const wa = await startMcp({ env, clientInfo: { name: "claude-code" } });
  const member = await startMcp({ env: { ...env, MANA_ACT_AS_LOGIN: "friend@example.com" }, clientInfo: { name: "claude-code" } });
  try {
    await wa.init();
    await member.init();
    assert.deepEqual(await wa.json("whatsapp_draft", { chat: "Automation Check", text: "Yarın 10'da bakalım.\nAlex" }), {
      ok: true, id: "Ab3_x-9z", chat: "Automation Check", account: "alex", status: "pending", from: "mcp:claude-code", expiresAt: "2026-12-08T09:30:00.000Z", telegram: "sent",
      note: "Queued for Alex's approval, to go out from his own account; nothing is sent until he approves it.",
    });
    assert.deepEqual(seen[0], { method: "POST", url: "/drafts", host: `127.0.0.1:${port}`, origin: undefined, secret: undefined, body: { chat: "Automation Check", text: "Yarın 10'da bakalım.\nAlex", from: "mcp:claude-code" } }, "the watcher's own Host, no Origin, no cockpit secret: never the auto path");
    await wa.json("whatsapp_draft", { chat: "Automation Check", text: "x", from: "nightly-report" });
    assert.equal(seen[1].body.from, "mcp:nightly-report");
    answer = (body) => [201, { ok: true, draft: { id: "Cd4_y-0w", chat: body.chat, text: body.text, from: body.from, status: "approved", createdAt: expiresAt - 86_400_000, expiresAt, approval: body.approval }, telegram: "sent" }];
    assert.deepEqual(await wa.json("whatsapp_draft", { chat: "Automation Check", text: "Mesaj eski haline çevrildi", authorization: "yes send it" }), {
      ok: true, id: "Cd4_y-0w", chat: "Automation Check", account: "alex", status: "approved", from: "mcp:claude-code", expiresAt: "2026-12-08T09:30:00.000Z", telegram: "sent",
      note: "Sending now from his own account on Alex's chat approval; the cockpit's WhatsApp page shows it went, and his Telegram hears of it only if it fails.",
    });
    assert.deepEqual(seen[2].body, { chat: "Automation Check", text: "Mesaj eski haline çevrildi", from: "mcp:claude-code", approval: "yes send it" }, "his words go to the watcher as approval");
    assert.match((await wa.fail("whatsapp_draft", { chat: "Automation Check", text: "x", authorization: "" })).text, /"authorization" must be at least 1 character/);
    assert.equal((await wa.fail("whatsapp_draft", { chat: "Automation Check", text: "x", account: "mana" })).text, "Refused: Mana has no WhatsApp account of its own on this machine. Nothing was queued.");
    assert.match((await wa.fail("whatsapp_draft", { chat: "Automation Check", text: "x", account: "owner" })).text, /"account" must be one of mana, alex/);
    answer = (body) => [201, { ok: true, draft: { id: "Ab3_x-9z", chat: body.chat, text: body.text, from: body.from, status: "pending", createdAt: expiresAt - 86_400_000, expiresAt }, telegram: "sent" }];
    assert.match((await wa.fail("whatsapp_draft", { chat: "Automation Check", text: "x", auto: true })).text, /unknown argument "auto"/);
    assert.match((await wa.fail("whatsapp_draft", { chat: "Automation Check" })).text, /"text" is required/);
    assert.match((await wa.fail("whatsapp_draft", { chat: "Automation Check", text: "x".repeat(4001) })).text, /"text" must be at most 4000 characters/);
    answer = () => [403, { error: 'chat "Someone Else" is not in sendTo or the watched groups', draft: { id: "zzzzzzzz", status: "refused" } }];
    assert.equal((await wa.fail("whatsapp_draft", { chat: "Someone Else", text: "Merhaba" })).text, 'Refused: chat "Someone Else" is not in sendTo or the watched groups. Nothing was queued.');
    answer = () => [400, { error: "text is empty" }];
    assert.equal((await wa.fail("whatsapp_draft", { chat: "Automation Check", text: " " })).text, "Not queued: text is empty.");
    const calls = seen.length;
    assert.match((await member.fail("whatsapp_draft", { chat: "Automation Check", text: "x" })).text, /a member's chat can't queue messages/);
    assert.equal(seen.length, calls, "a member's call never reaches the watcher");
  } finally {
    wa.close();
    member.close();
    await new Promise((r) => watcher.close(r));
  }
  const down = await startMcp({ env, clientInfo: { name: "claude-code" } });
  try {
    await down.init();
    assert.equal((await down.fail("whatsapp_draft", { chat: "Automation Check", text: "x" })).text, `The WhatsApp watcher is not running on this machine (nothing answers on 127.0.0.1:${port}). Nothing was queued.`);
  } finally {
    down.close();
  }
});

// Two stand-ins for tools/whatsapp's watchers, the owner's and Mana's own, and their folders as the watchers keep them:
// <home> and <home>-mana, each with its groups.json, Mana's with its port in its env file.
async function twoWhatsappAccounts({ owner, mana, state = {} }) {
  const seen = [];
  const listen = async (account) => {
    const server = http.createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? JSON.parse(raw) : {};
      seen.push({ account, url: req.url, secret: req.headers["x-mana-secret"], body });
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, draft: { id: "Ab3_x-9z", chat: body.chat, text: body.text, from: body.from, status: body.approval ? "approved" : "pending", expiresAt: Date.UTC(2026, 11, 8, 9, 30) }, telegram: body.approval ? null : "sent" }));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    return server;
  };
  const servers = { owner: await listen("owner"), mana: await listen("mana") };
  const waHome = path.join(await mkdtemp(path.join(os.tmpdir(), "wa-two-")), "whatsapp");
  await mkdir(waHome);
  await mkdir(`${waHome}-mana`);
  await writeFile(path.join(waHome, "groups.json"), JSON.stringify(owner));
  await writeFile(path.join(`${waHome}-mana`, "groups.json"), JSON.stringify(mana));
  await writeFile(path.join(`${waHome}-mana`, "env"), `# Mana's own account\nWA_PHONE=+65 9123 4567\nWA_PORT=${servers.mana.address().port}\n`);
  if (state.owner) await writeFile(path.join(waHome, "state.json"), JSON.stringify(state.owner));
  if (state.mana) await writeFile(path.join(`${waHome}-mana`, "state.json"), JSON.stringify(state.mana));
  const env = { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CLIENT_CWD: "", MANA_MCP_STANDBY: "", MANA_MCP_SURFACE: "", MANA_MCP_CLIENT_NAME: "", MANA_WHATSAPP_PORT: "", MANA_ACT_AS_LOGIN: "", WA_HOME: waHome, WA_PORT: String(servers.owner.address().port) };
  const close = (account) => new Promise((r) => servers[account].close(r));
  return { seen, env, waHome, ports: { owner: servers.owner.address().port, mana: servers.mana.address().port }, close, closeAll: () => Promise.all([close("owner"), close("mana")]) };
}

test("whatsapp_draft: an agent's text goes out from Mana's own account, the owner's only when asked, and never to a chat the account isn't in", async () => {
  const two = await twoWhatsappAccounts({
    owner: { groups: [{ name: "Automation Check", project: "Pulse" }, { name: "Alex ve Mana" }], sendTo: ["Sam Lee"] },
    mana: { groups: [{ name: "Alex ve Mana" }, { name: "Jordan", phone: "+44 7700 900123" }] },
  });
  const wa = await startMcp({ env: two.env, clientInfo: { name: "claude-code" } });
  try {
    await wa.init();
    // No account: Mana's own.
    assert.deepEqual(await wa.json("whatsapp_draft", { chat: "Alex ve Mana", text: "Bakıyorum." }), {
      ok: true, id: "Ab3_x-9z", chat: "Alex ve Mana", account: "mana", status: "pending", from: "mcp:claude-code", expiresAt: "2026-12-08T09:30:00.000Z", telegram: "sent",
      note: "Queued for Alex's approval, to go out from Mana's own account; nothing is sent until he approves it.",
    });
    assert.deepEqual(two.seen, [{ account: "mana", url: "/drafts", secret: undefined, body: { chat: "Alex ve Mana", text: "Bakıyorum.", from: "mcp:claude-code" } }], "queued on Mana's watcher, with no cockpit secret and no approval: it waits for him like any draft");
    // His own words, from his account.
    const his = await wa.json("whatsapp_draft", { chat: "Alex ve Mana", text: "Yarın konuşalım", account: "alex", authorization: "reply with: Yarın konuşalım" });
    assert.equal(his.account, "alex");
    assert.match(his.note, /^Sending now from his own account on Alex's chat approval/);
    assert.deepEqual(two.seen[1], { account: "owner", url: "/drafts", secret: undefined, body: { chat: "Alex ve Mana", text: "Yarın konuşalım", from: "mcp:claude-code", approval: "reply with: Yarın konuşalım" } });
    // His words approving Mana's text: sent at once, still from Mana's account.
    const now = await wa.json("whatsapp_draft", { chat: "Jordan", text: "On it.", account: "mana", authorization: "yes send it" });
    assert.match(now.note, /^Sending now from Mana's own account on Alex's chat approval/);
    assert.deepEqual([two.seen[2].account, two.seen[2].body.approval], ["mana", "yes send it"]);
    // A chat the chosen account isn't in: refused, and nothing reaches either watcher.
    const calls = two.seen.length;
    assert.equal((await wa.fail("whatsapp_draft", { chat: "Automation Check", text: "x" })).text,
      'Refused: Mana\'s own account isn\'t in "Automation Check"; Alex\'s account is. account "alex" sends it under his name: use it for his own words, or tell him first that it goes out as him. He can also add Mana to that chat. Nothing was queued.');
    assert.equal((await wa.fail("whatsapp_draft", { chat: "Jordan", text: "x", account: "alex", authorization: "send it" })).text,
      'Refused: Alex\'s account can\'t write to "Jordan"; Mana\'s own account is in it. Leave account out to send it from there. Nothing was sent.');
    assert.equal((await wa.fail("whatsapp_draft", { chat: "Someone Else", text: "x" })).text,
      'Refused: no chat like "Someone Else" that Mana\'s own account can write to. It can write to: "Alex ve Mana", "Jordan". Nothing was queued.');
    assert.equal((await wa.fail("whatsapp_draft", { chat: "Someone Else", text: "x", account: "alex" })).text,
      'Refused: no chat like "Someone Else" that Alex\'s account can write to. It can write to: "Automation Check", "Alex ve Mana", "Sam Lee". Nothing was queued.');
    assert.equal(two.seen.length, calls, "a refused chat never reaches a watcher");
    // Mana's watcher down: it says whose, and never falls back to his account.
    await two.close("mana");
    assert.equal((await wa.fail("whatsapp_draft", { chat: "Alex ve Mana", text: "x" })).text, `The WhatsApp watcher of Mana's own account is not running on this machine (nothing answers on 127.0.0.1:${two.ports.mana}). Nothing was queued.`);
    assert.equal(two.seen.length, calls);
  } finally {
    wa.close();
    await two.close("owner");
  }
});

test("whatsapp_draft: finds a chat without its exact spelling, among the account's own chats only, and never picks between two", async () => {
  const two = await twoWhatsappAccounts({
    owner: { groups: [{ name: "Automation Check", project: "Pulse" }, { name: "Alex ve Mana" }, { name: "Team", title: "Alex ve Ekip" }], sendTo: ["Sam Lee"] },
    mana: { groups: [{ name: "Alex ve Mana" }, { name: "Alex ve Ekip" }, { name: "Jordan Lee", phone: "+44 7700 900123" }, { name: "Hotel Möwe" }, { name: "Möwe" }, { name: "Mowe" }, { name: "Ops 1" }, { name: "Ops 2" }, { name: "Ops 3" }] },
    state: { mana: { messages: [
      { id: "a", group: "Alex ve Mana", sender: "Robin Aydın", ts: 1 }, { id: "b", group: "Alex ve Mana", sender: "Maya", ts: 2 },
      { id: "c", group: "Alex ve Ekip", sender: "Maya", ts: 3 }, { id: "d", group: "Alex ve Mana", sender: "Mana", ts: 4, out: true },
    ] } },
  });
  const wa = await startMcp({ env: two.env, clientInfo: { name: "claude-code" } });
  const sentTo = () => two.seen.map((x) => `${x.account}: ${x.body.chat}`);
  const all = '"Alex ve Mana", "Alex ve Ekip", "Jordan Lee", "Hotel Möwe", "Möwe", "Mowe", "Ops 1", "Ops 2", "Ops 3"';
  try {
    await wa.init();
    // The handoff's three tries. Two are spellings of the chat's name; the third is somebody who writes in it.
    const and = await wa.json("whatsapp_draft", { chat: "Alex and Mana", text: "Bakıyorum." });
    assert.deepEqual([and.chat, and.asked, and.account, and.status], ["Alex ve Mana", "Alex and Mana", "mana", "pending"]);
    assert.equal(and.note, 'Took "Alex and Mana" as the chat "Alex ve Mana". Queued for Alex\'s approval, to go out from Mana\'s own account; nothing is sent until he approves it.');
    assert.equal((await wa.json("whatsapp_draft", { chat: "alex & mana", text: "x" })).chat, "Alex ve Mana");
    const robin = await wa.json("whatsapp_draft", { chat: "Robin", text: "x" });
    assert.match(robin.note, /^Took "Robin" as the chat "Alex ve Mana", where Robin Aydın writes\. Queued for Alex's approval/);
    assert.equal((await wa.json("whatsapp_draft", { chat: "hotel moewe", text: "x", authorization: "yes send it" })).chat, "Hotel Möwe", "a spelling counts for a message that goes out at once too");
    // The owner's name for a group Mana's account knows by WhatsApp's title.
    assert.equal((await wa.json("whatsapp_draft", { chat: "Team", text: "x" })).chat, "Alex ve Ekip");
    const exact = await wa.json("whatsapp_draft", { chat: "Mowe", text: "x" });
    assert.deepEqual([exact.chat, exact.asked, exact.note], ["Mowe", undefined, "Queued for Alex's approval, to go out from Mana's own account; nothing is sent until he approves it."]);
    assert.deepEqual(sentTo(), ["mana: Alex ve Mana", "mana: Alex ve Mana", "mana: Alex ve Mana", "mana: Hotel Möwe", "mana: Alex ve Ekip", "mana: Mowe"], "the watcher always gets a name from its own list");

    // Refused, each naming what to call next. None of these reaches a watcher.
    const calls = two.seen.length;
    const refused = async (args) => (await wa.fail("whatsapp_draft", { text: "x", ...args })).text;
    assert.equal(await refused({ chat: "mowe" }), 'Refused: "mowe" fits 2 chats on Mana\'s own account: "Möwe", "Mowe". Call again with the name of the one you mean. Nothing was queued.');
    assert.equal(await refused({ chat: "Maya" }), 'Refused: no chat is called "Maya", and somebody of that name writes in 2 chats on Mana\'s own account: "Alex ve Mana", "Alex ve Ekip". Call again with the name of the one you mean. Nothing was queued.');
    assert.equal(await refused({ chat: "Robin", authorization: "send it to Robin" }), 'Refused: no chat is called "Robin". Somebody of that name writes in "Alex ve Mana". A message that goes out at once needs the chat\'s own name: call again with the one Alex approved it for. Nothing was sent.');
    assert.equal(await refused({ chat: "sam lee" }), 'Refused: Mana\'s own account isn\'t in "Sam Lee"; Alex\'s account is. account "alex" sends it under his name: use it for his own words, or tell him first that it goes out as him. He can also add Mana to that chat. Nothing was queued.');
    assert.equal(await refused({ chat: "jordan lee", account: "alex" }), 'Refused: Alex\'s account can\'t write to "Jordan Lee"; Mana\'s own account is in it. Leave account out to send it from there. Nothing was queued.');
    assert.equal(await refused({ chat: "Hotel Mowe Bar" }), `Refused: no chat like "Hotel Mowe Bar" that Mana's own account can write to. Closest: "Hotel Möwe", "Möwe", "Mowe". It can write to: ${all}. Nothing was queued.`);
    assert.equal(await refused({ chat: "Automaton Check" }), `Refused: no chat like "Automaton Check" that Mana's own account can write to. It can write to: ${all}. Alex's account has "Automation Check". Nothing was queued.`);
    assert.equal(await refused({ chat: "Someone Else" }), `Refused: no chat like "Someone Else" that Mana's own account can write to. It can write to: ${all}. Nothing was queued.`);
    assert.equal(await refused({ chat: "Someone Else", account: "alex" }), 'Refused: no chat like "Someone Else" that Alex\'s account can write to. It can write to: "Automation Check", "Alex ve Mana", "Team", "Sam Lee". Nothing was queued.');
    assert.equal(two.seen.length, calls, "a name that fits no one chat never reaches a watcher");
  } finally {
    wa.close();
    await two.closeAll();
  }
});

test("whatsapp_messages: a watched chat's kept messages from the watcher's files, by sender and days, with the triage runs; never for a member", async () => {
  const waHome = await mkdtemp(path.join(os.tmpdir(), "wa-home-"));
  const now = Date.now();
  const at = (minAgo) => now - minAgo * 60_000;
  await writeFile(path.join(waHome, "groups.json"), JSON.stringify({ sendTo: ["Someone"], groups: [{ name: "Automation Check" }, { name: "Quiet Chat" }] }));
  await writeFile(path.join(waHome, "state.json"), JSON.stringify({
    version: 1,
    messages: [
      { id: "h1", group: "Automation Check", sender: "Jordan", ts: at(90), text: "Dünkü rapor geldi mi?", links: [], out: false, seenAt: at(60), triagedAt: at(60), history: true, firstRead: true },
      { id: "a1", group: "Automation Check", sender: "Lisa Lopez", ts: at(30), text: "Randevu gelmedi", links: ["https://app.hubspot.com/x"], out: false, seenAt: at(30), triagedAt: at(10) },
      { id: "a2", group: "Automation Check", sender: "Jordan", ts: at(20), text: "Bende de", links: [], out: false, seenAt: at(20), triagedAt: null },
      { id: "a3", group: "Automation Check", sender: "LİSA Lopez", ts: at(5), text: "Sesli not", links: [], out: false, seenAt: at(5), triagedAt: null, voice: { status: "done", seconds: 14, attempts: 1 } },
      { id: "old", group: "Automation Check", sender: "Lisa Lopez", ts: now - 9 * 86_400_000, text: "eski", links: [], out: false, seenAt: now - 9 * 86_400_000, triagedAt: now },
      { id: "q1", group: "Other", sender: "Lisa", ts: at(3), text: "not watched here", links: [], out: false, seenAt: at(3), triagedAt: null },
    ],
    ids: { "Automation Check": ["a1", "a2", "a3", "old"], "Quiet Chat": ["z1", "z2"] },
    lastRead: { "Automation Check": at(1) },
  }));
  await writeFile(path.join(waHome, "triage.jsonl"), [
    JSON.stringify({ at: new Date(at(10)).toISOString(), group: "Automation Check", ids: ["a1"], items: [{ kind: "issue", who: "Lisa", problem: "Appointment missing", business: "EI" }, { kind: "skip", who: "Lisa", reason: "thanks" }], look: { at: 5, text: "One thing about Bookings from Lisa.", reply: "Hi Lisa", items: [{ n: 1, kind: "small", says: "x" }] } }),
    "not json",
    JSON.stringify({ at: new Date(at(9)).toISOString(), group: "Automation Check", ids: ["zz"], items: [] }),
  ].join("\n"));
  const env = { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CLIENT_CWD: "", MANA_MCP_STANDBY: "", MANA_MCP_SURFACE: "", MANA_ACT_AS_LOGIN: "", WA_HOME: waHome };
  const wa = await startMcp({ env, clientInfo: { name: "claude-code" } });
  const member = await startMcp({ env: { ...env, MANA_ACT_AS_LOGIN: "friend@example.com" }, clientInfo: { name: "claude-code" } });
  const none = await startMcp({ env: { ...env, WA_HOME: path.join(waHome, "missing") }, clientInfo: { name: "claude-code" } });
  try {
    await wa.init(); await member.init(); await none.init();
    const r = await wa.json("whatsapp_messages", { chat: "Automation Check", sender: "lisa" });
    assert.equal(r.count, 2, "both spellings of Lisa, nothing older than 7 days, nothing from another chat");
    assert.deepEqual(r.messages.map((m) => m.text), ["Randevu gelmedi", "Sesli not"], "oldest first");
    assert.deepEqual(r.messages[0].links, ["https://app.hubspot.com/x"]);
    assert.equal(r.messages[0].triage, "done");
    assert.deepEqual(r.messages[1].voice, { status: "done", seconds: 14 });
    assert.equal(r.messages[1].triage, "waiting");
    assert.deepEqual(r.triageRuns, [{ at: new Date(at(10)).toISOString(), issues: [{ who: "Lisa", problem: "Appointment missing", business: "EI" }], skips: [{ who: "Lisa", reason: "thanks" }], looks: [{ at: 5, text: "One thing about Bookings from Lisa.", reply: "Hi Lisa" }] }]);
    assert.equal(r.lastRead, new Date(at(1)).toISOString());
    assert.equal((await wa.json("whatsapp_messages", { chat: "Automation Check", sender: "Lisa", days: 30 })).count, 3);
    const before = (await wa.json("whatsapp_messages", { chat: "Automation Check", sender: "Jordan" })).messages[0];
    assert.deepEqual([before.text, before.history, before.triage], ["Dünkü rapor geldi mi?", true, "never"], "on screen when watching started: kept, marked, never triaged");
    assert.deepEqual((await wa.json("whatsapp_messages", { chat: "Automation Check", limit: 1 })).messages.map((m) => m.id ?? m.text), ["Sesli not"], "the newest");
    assert.match((await wa.json("whatsapp_messages", { chat: "Quiet Chat" })).note, /keeps no messages from this chat yet/);
    assert.match((await wa.json("whatsapp_messages", { chat: "Automation Check", sender: "Nobody" })).note, /No messages from "Nobody"/);
    assert.match((await wa.fail("whatsapp_messages", { chat: "Other" })).text, /"Other" isn't a watched chat\. Watched: "Automation Check", "Quiet Chat"/);
    assert.match((await member.fail("whatsapp_messages", { chat: "Automation Check" })).text, /a member's chat can't read it/);
    assert.match((await none.fail("whatsapp_messages", { chat: "Automation Check" })).text, /No WhatsApp watcher on this machine/);
  } finally {
    wa.close(); member.close(); none.close();
    await rm(waHome, { recursive: true, force: true });
  }
});

test("whatsapp_messages: the owner's own talk with Mana reads the chats of both accounts, any other agent his watched ones", async () => {
  const waHome = await mkdtemp(path.join(os.tmpdir(), "wa-home-"));
  const manas = `${waHome}-mana`;
  await mkdir(manas);
  const now = Date.now();
  const files = async (dir, groups, list) => {
    await writeFile(path.join(dir, "groups.json"), JSON.stringify({ groups }));
    await writeFile(path.join(dir, "state.json"), JSON.stringify({ version: 1, messages: list.map(([group, text], i) => ({ id: `${group}${i}`, group, sender: "Dana Reyes", ts: now - 60_000, seenAt: now, text, links: [], out: false })), ids: {}, lastRead: {} }));
  };
  await files(waHome, [{ name: "Site crew" }], [["Site crew", "the crane is late"]]);
  await files(manas, [{ name: "Site crew" }, { name: "Quote portal" }, { name: "Alex", owner: true }, { name: "Spam", access: "ignored" }], [["Site crew", "as Mana saw it"], ["Quote portal", "the price is too high"], ["Alex", "his own"], ["Spam", "win now"]]);
  const env = { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CLIENT_CWD: "", MANA_MCP_STANDBY: "", MANA_MCP_SURFACE: "", MANA_ACT_AS_LOGIN: "", MANA_MCP_CLIENT_NAME: "", WA_HOME: waHome };
  const his = await startMcp({ env: { ...env, MANA_MCP_CLIENT_NAME: "mana-chat" }, clientInfo: { name: "claude-code" } });
  const agent = await startMcp({ env, clientInfo: { name: "claude-code" } });
  try {
    await his.init(); await agent.init();
    const both = [await his.json("whatsapp_messages", { chat: "Site crew", sender: "Dana" }), await his.json("whatsapp_messages", { chat: "Quote portal", sender: "Dana" })];
    assert.deepEqual(both.map((r) => r.messages.map((m) => m.text)), [["the crane is late"], ["the price is too high"]], "one both are in comes from his");
    assert.deepEqual(both.map((r) => /Mana's own/.test(r.account ?? "")), [false, true]);
    for (const chat of ["Alex", "Spam", "Nope"]) assert.match((await his.fail("whatsapp_messages", { chat })).text, /isn't a watched chat\. Watched: "Site crew"\. On Mana's own WhatsApp: "Quote portal"\.$/);
    const refused = (await agent.fail("whatsapp_messages", { chat: "Quote portal" })).text;
    assert.match(refused, /"Quote portal" isn't a watched chat\. Watched: "Site crew"\.$/);
  } finally {
    his.close(); agent.close();
    for (const d of [waHome, manas]) await rm(d, { recursive: true, force: true });
  }
});

test("whatsapp_messages: past the 30 days in state.json it reads on in the watcher's archive, a renamed chat's too", async () => {
  const waHome = await mkdtemp(path.join(os.tmpdir(), "wa-home-"));
  const now = Date.now();
  const day = 86_400_000;
  const msg = (id, daysAgo, extra) => ({ id, group: "Automation Check", sender: "Lisa Lopez", ts: now - daysAgo * day, text: id, links: [], out: false, seenAt: now - daysAgo * day, triagedAt: now - daysAgo * day, ...extra });
  await writeFile(path.join(waHome, "groups.json"), JSON.stringify({ groups: [{ name: "Automation Check" }, { name: "Quiet Chat" }, { name: "New Chat" }] }));
  const again = msg("again", 31);
  await writeFile(path.join(waHome, "state.json"), JSON.stringify({
    version: 1, messages: [msg("today", 0.1), again], ids: {}, lastRead: { "Automation Check": now, "Quiet Chat": now },
    renamed: { "Lisa's chat": "Automation Check" }, renames: [{ from: "Lisa's chat", to: "Automation Check", at: now - 100 * day }],
  }));
  // As the watcher archived them: the first two while the chat had its old name.
  const old = (id, daysAgo, extra) => msg(id, daysAgo, { group: "Lisa's chat", ...extra });
  appendArchive(path.join(waHome, "archive"), [old("first", 400, { history: true, firstRead: true }), old("filed", 395)], now - 365 * day);
  const minute = now - 60 * day;
  appendArchive(path.join(waHome, "archive"), [
    msg("open", 61, { triagedAt: null }), msg("one", 0, { ts: minute, seenAt: minute }), msg("two", 0, { ts: minute, seenAt: minute, sender: "Jordan" }), again,
    msg("quiet", 70, { group: "Quiet Chat" }),
  ], now - day);
  await writeFile(path.join(waHome, "triage.jsonl"), [
    { at: "2025-11-25T08:00:00.000Z", group: "Lisa's chat", ids: ["filed"], items: [{ kind: "issue", who: "Lisa", problem: "Appointment missing", business: "EI", no: 4 }] },
    { at: "2025-11-26T08:00:00.000Z", group: "Someone else's", ids: ["filed"], items: [{ kind: "skip", who: "X", reason: "another chat" }] },
  ].map((l) => JSON.stringify(l)).join("\n"));
  const env = { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CLIENT_CWD: "", MANA_MCP_STANDBY: "", MANA_MCP_SURFACE: "", MANA_ACT_AS_LOGIN: "", WA_HOME: waHome };
  const wa = await startMcp({ env, clientInfo: { name: "claude-code" } });
  const read = (o) => wa.json("whatsapp_messages", { chat: "Automation Check", ...o });
  const texts = (r) => r.messages.map((m) => m.text);
  try {
    await wa.init();
    const all = await read({ days: 3650 });
    assert.deepEqual(texts(all), ["first", "filed", "open", "one", "two", "again", "today"], "oldest first, each once, within a minute in the order they came");
    assert.deepEqual(all.messages.map((m) => m.triage), ["never", "done", "never", "done", "done", "done", "done"], "one archived without a triage waits for none");
    assert.deepEqual(all.triageRuns, [{ at: "2025-11-25T08:00:00.000Z", issues: [{ who: "Lisa", problem: "Appointment missing", business: "EI", no: 4 }], skips: [] }], "logged under the chat's old name");
    assert.equal(all.days, 3650);
    assert.equal((await read({ days: 99_999 })).days, 3650, "ten years at most");
    assert.deepEqual(texts(await read({ days: 90 })), ["open", "one", "two", "again", "today"]);
    assert.deepEqual(texts(await read({ days: 90, limit: 3 })), ["two", "again", "today"], "the newest");
    assert.deepEqual(texts(await read({ days: 90, sender: "jordan" })), ["two"]);
    assert.deepEqual([texts(await read({})), texts(await read({ days: 30 }))], [["today"], ["today"]]);

    const quiet = await read({ chat: "Quiet Chat" });
    assert.deepEqual([quiet.count, quiet.note], [0, "No messages in the last 7 day(s). The watcher keeps a chat's messages for good from the day it first read the chat; older ones are only in WhatsApp itself."]);
    assert.deepEqual(texts(await read({ chat: "Quiet Chat", days: 90 })), ["quiet"]);
    assert.match((await read({ chat: "New Chat", days: 90 })).note, /keeps no messages from this chat yet/);
  } finally {
    wa.close();
    await rm(waHome, { recursive: true, force: true });
  }
});

test("whatsapp_messages: a name it can't read gets the chats it can, and the ones that can only be written to", async () => {
  const waHome = await mkdtemp(path.join(os.tmpdir(), "wa-home-"));
  const env = { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CLIENT_CWD: "", MANA_MCP_STANDBY: "", MANA_MCP_SURFACE: "", MANA_ACT_AS_LOGIN: "", WA_HOME: waHome };
  const wa = await startMcp({ env, clientInfo: { name: "claude-code" } });
  const asked = async (groups) => {
    await writeFile(path.join(waHome, "groups.json"), JSON.stringify(groups));
    return (await wa.fail("whatsapp_messages", { chat: "Sam" })).text;
  };
  try {
    await wa.init();
    const groups = [{ name: "Automation Check" }];
    assert.match(await asked({ groups, sendTo: ["Someone", { name: "Sam Lee", phone: "+44 7700 900123" }, "Automation Check", " ", null] }),
      /"Sam" isn't a watched chat\. Watched: "Automation Check"\. Can be written to, not read: "Someone", "Sam Lee"\.$/, "by name alone, and a watched one only once");
    for (const sendTo of [undefined, [], ["Automation Check"], "Someone"]) assert.match(await asked({ groups, sendTo }), /Watched: "Automation Check"\.$/, JSON.stringify(sendTo));
  } finally {
    wa.close();
    await rm(waHome, { recursive: true, force: true });
  }
});

test("a folder that isn't an app: start_session says so, check_messages asks for to", async () => {
  const lost = await startMcp({
    env: { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CLIENT_CWD: "" },
    clientInfo: { name: "claude-code" }, capabilities: { roots: {} }, roots: ["file:///tmp/somewhere-else"],
  });
  try {
    await lost.init();
    const s = await lost.json("start_session");
    assert.equal(s.project, undefined);
    assert.match(s.notes.join(" "), /somewhere-else\) isn't an app/);
    assert.match((await lost.fail("check_messages")).text, /Pass to/);
  } finally { lost.close(); }
});

test("calls that race a cold directory share one build: notes and every inbox name hold", async () => {
  // Roots answered late (a slow client, or after roots/list_changed): the
  // folder's app is looked up while another call builds the directory.
  const env = { MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: proposals, MANA_COCKPIT_URL: cockpit.url, MANA_PORTFOLIO_HOME: home, MANA_CLIENT_CWD: "" };
  const slow = (folder) => startMcp({ env, clientInfo: { name: "claude-code" }, capabilities: { roots: {} }, roots: [`file://${home}/my-portfolio/${folder}`], rootsDelayMs: 400 });
  const bookly = await slow("randevu");
  const mana = await slow("Mana");
  try {
    await bookly.init();
    const [s] = await Promise.all([bookly.json("start_session"), bookly.json("list_apps"), bookly.json("get_project_context", { project: "pulse" })]);
    assert.equal(s.project.project, "Bookly");
    assert.equal(s.project.note, "20_Projects/Bookly.md");
    const unread = state.inbox.filter((m) => !m.read_at && ["randevu", "bookly"].includes(m.to_agent.toLowerCase())).length;
    assert.equal(s.inbox.unread, unread, "mail to randevu and to Bookly");

    await mana.init();
    const [saved] = await Promise.all([mana.json("save_memory", { kind: "note", text: "Race check." }), mana.json("get_project_context", { project: "pulse" })]);
    assert.equal(saved.where, "20_Projects/OldMana.md");
    assert.ok(!(await readdir(path.join(vault, "20_Projects"))).includes("Mana.md"), "no second Mana note");
  } finally { bookly.close(); mana.close(); }
});

test("read_memory: a # line inside a code block is a comment, not a heading", async () => {
  await writeFile(path.join(vault, "50_Knowledge/runbook.md"), "# Runbook\n\n## Deploy\n\n```bash\n# build first\nnpm run build\n```\n\nThen restart.\n\n## Rollback\n\nRevert.\n");
  const r = await cc.call("read_memory", { path: "50_Knowledge/runbook.md", section: "Deploy" });
  const text = r.result.content[0].text;
  assert.match(text, /npm run build\n```\n\nThen restart\./);
  assert.doesNotMatch(text, /Rollback/);
  assert.match((await cc.fail("read_memory", { path: "50_Knowledge/runbook.md", section: "build first" })).text, /Headings: # Runbook \| ## Deploy \| ## Rollback$/);
});

test("save_memory: a long fact saves at once too", async () => {
  const r = await cc.json("save_memory", { kind: "fact", text: `Long fact. ${"More words here. ".repeat(150)}` });
  assert.deepEqual([r.saved, r.staged], [true, undefined]);
  assert.equal(prompts(cc), 0, "no prompt");
});

// ── Project state ────────────────────────────────────────────────────────

test("update_project_state: a State block after the note's title and intro, marked verified or intended", async () => {
  const r = await cc.json("update_project_state", {
    project: "pulse",
    goal: "Ship fleet deploys without manual steps.",
    decided: [{ text: "Convex for the backend.", why: "realtime sync built in", proof: "a1b2c3d" }, { text: "Direct to main", why: "Alex's rule" }],
    ruled_out: [{ text: "Twilio", why: "cost per message;" }],
    next: ["Wire the fleet script"],
  });
  assert.deepEqual([r.saved, r.where, r.intended], [true, "20_Projects/pulse.md", 3]);
  const block = [
    "## State",
    `_Updated ${today} by claude-code in Pulse._`,
    "**Goal:** Ship fleet deploys without manual steps.",
    "**Decided**\n- Convex for the backend. Why: realtime sync built in (verified: a1b2c3d)\n- Direct to main. Why: Alex's rule (intended)",
    "**Ruled out**\n- Twilio. Why: cost per message (intended)",
    "**Next**\n- Wire the fleet script (intended)",
  ].join("\n\n");
  const note = await read("20_Projects/pulse.md");
  assert.ok(note.includes(`${block}\n`), note);
  assert.ok(note.startsWith("# Pulse\n\nWorkdir: ~/my-portfolio/pulse\n\nPulse deploys its Convex backend with npx convex deploy.\n\n## State\n"), "after the title and its intro");
  assert.equal(r.state, block.replace("## State\n\n", ""));
  assert.deepEqual(lastCall((c) => c.path === "/api/memory/reindex").body.files, ["20_Projects/pulse.md"]);
  // The cockpit's Projects page reads it back with the same module.
  const shown = readState(note);
  assert.deepEqual([shown.updated, shown.by, shown.where, shown.goal], [today, "claude-code", "Pulse", "Ship fleet deploys without manual steps."]);
  assert.deepEqual(shown.decided, [
    { text: "Convex for the backend", why: "realtime sync built in", proof: "a1b2c3d", status: "verified" },
    { text: "Direct to main", why: "Alex's rule", status: "intended" },
  ]);
  assert.deepEqual(shown.next, [{ text: "Wire the fleet script", status: "intended" }]);
});

test("update_project_state: sections passed replace, left out stay, an empty list clears", async () => {
  const before = await read("20_Projects/pulse.md");
  await cc.json("update_project_state", { next: [{ text: "Run the fleet deploy", proof: "scripts/fleet-deploy.mjs" }], ruled_out: [] });
  const note = await read("20_Projects/pulse.md");
  assert.equal(note.match(/^## State$/gm).length, 1);
  assert.match(note, /\*\*Goal:\*\* Ship fleet deploys without manual steps\.\n\n\*\*Decided\*\*\n- Convex for the backend\. Why: realtime sync built in \(verified: a1b2c3d\)\n- Direct to main\. Why: Alex's rule \(intended\)\n\n\*\*Next\*\*\n- Run the fleet deploy \(verified: scripts\/fleet-deploy\.mjs\)\n/);
  assert.doesNotMatch(note, /Ruled out|Twilio/);
  assert.equal(note.split("## State")[1].split(/\n## /)[1], before.split("## State")[1].split(/\n## /)[1], "the rest of the note is untouched");
});

test("start_session and get_project_context show the state first, with what to check", async () => {
  const s = await cc.json("start_session");
  assert.deepEqual(Object.keys(s.project).slice(0, 3), ["project", "state", "state_check"]);
  assert.match(s.project.state, /^_Updated .*\n\n\*\*Goal:\*\*/);
  assert.match(s.project.state_check, /^1 item is intended, not verified: check before relying on it\. Rewrite it with update_project_state before you finish/);

  await writeFile(path.join(vault, "20_Projects/Bookly.md"), "# Bookly\n\nAppointment booking.\n\n## State\n\n_Updated 2026-09-01 by codex in Bookly._\n\n**Next**\n- Launch (verified: app.bookly.xyz)\n\n## 2026-09-01 - project_context\n\nOld notes.\n");
  const old = await cc.json("get_project_context", { project: "randevu" });
  assert.equal(old.state, "_Updated 2026-09-01 by codex in Bookly._\n\n**Next**\n- Launch (verified: app.bookly.xyz)");
  assert.match(old.state_check, /^It was last updated \d+ days ago: check it against the repo/);

  const none = await cc.json("get_project_context", { project: "Mana" });
  assert.equal(none.state, undefined);
  assert.match(none.state_check, /^No state block yet\. Before you finish, write one with update_project_state/);
});

test("a brief shows the State block whole, to its last next step; only text added by hand can get past the guard", async () => {
  const file = path.join(vault, "20_Projects/Bookly.md");
  const before = await readFile(file, "utf8");
  // Every section full, each field this share of its limit.
  const block = (share) => {
    const fill = (text, limit) => text.padEnd(Math.round(limit * share), "x");
    const items = (n, name, why) => Array.from({ length: n }, (_, i) => ({
      text: fill(`${name} ${i + 1} `, 160), details: fill("d", 160), proof: fill("p", 80), ...(why ? { why: fill("w", 120), date: "2026-12-30" } : { impact: fill("i", 100) }),
    }));
    return { project: "bookly", goal: fill("g", 200), decided: items(5, "Decided", true), ruled_out: items(5, "Ruled out", true), blockers: items(3, "Blocker"), in_progress: items(3, "Underway"), next: items(3, "Next step") };
  };
  try {
    for (const [share, size] of [[0.5, 6000], [1, 10_500]]) {
      const { state: written } = await cc.json("update_project_state", block(share));
      assert.ok(written.length > size, `${written.length} characters`);
      const shown = (await cc.json("get_project_context", { project: "bookly" })).state;
      assert.match(shown, /\*\*Next\*\*\n- Next step 1 [^]*\n- Next step 3 [^\n]*\(verified: px+\)$/);
      assert.equal(shown, written);
    }
    const note = await readFile(file, "utf8");
    const end = note.lastIndexOf("(verified: p");
    const at = note.indexOf("\n", end);
    await writeFile(file, `${note.slice(0, at)}\n\n### Mine\n\n${"A line of my own.\n".repeat(200)}${note.slice(at)}`);
    const over = (await cc.json("get_project_context", { project: "bookly" })).state;
    assert.match(over, /\n- Next step 3 [^]*A line of my own\.\n…\(\d+ more characters; read_memory the note, section State, for all of it\)$/);
    assert.ok(over.length < 12_000, `${over.length} characters`);
  } finally { await writeFile(file, before); }
});

test("the State block isn't shown a second time as a memory; the rest of the note is", async () => {
  const lines = (await read("20_Projects/pulse.md")).split("\n");
  const line = (text) => lines.indexOf(text) + 1;
  const [head, decided, next, intro] = [line("## State"), line("**Decided**"), line("**Next**"), line("Pulse deploys its Convex backend with npx convex deploy.")];
  const after = lines.findIndex((l, i) => i > head && l.startsWith("## ")) + 1;
  assert.ok(intro > 0 && head > intro && decided > head && next > decided && after > next, "the note is as this test needs it");
  const at = (n, file = "20_Projects/pulse.md") => memory(`Line ${n} of ${file}`, { source: `${file}:${n}` });
  state.matches = [at(decided), at(next), at(intro), at(after - 2), at(after + 2), at(decided, "30_Decisions/decision-log.md"), at(head + 2)];
  try {
    const { memory: shown } = await cc.json("get_project_context", { project: "pulse" });
    assert.deepEqual(shown.split("\n").map((l) => l.match(/^- Line (\d+) of (\S+)/).slice(1)), [
      [String(intro), "20_Projects/pulse.md"], [String(after + 2), "20_Projects/pulse.md"], [String(decided), "30_Decisions/decision-log.md"],
    ]);
  } finally { state.matches = undefined; }
});

test("update_project_state: an app without a note gets one; bad items say how to fix them", async () => {
  try {
    await cc.json("update_project_state", { project: "principles", blockers: [{ text: "Archived" }] });
    assert.equal(await read("20_Projects/principles.md"), `# principles\n\n## State\n\n_Updated ${today} by claude-code in Pulse._\n\n**Blockers**\n- Archived (intended)\n`);
    await writeFile(path.join(vault, "20_Projects/principles.md"), "---\ntags: [old]\n---\n\n## 2026-01-01 - project_context\n\nNotes.\n");
    await cc.json("update_project_state", { project: "principles", next: [{ text: "Nothing" }] });
    assert.match(await read("20_Projects/principles.md"), /^---\ntags: \[old\]\n---\n\n## State\n\n_Updated [^\n]+\n\n\*\*Next\*\*\n- Nothing \(intended\)\n\n## 2026-01-01 - project_context\n\nNotes\.\n$/);
  } finally { await rm(path.join(vault, "20_Projects/principles.md"), { force: true }); }
  const bad = async (args, re) => assert.match((await cc.fail("update_project_state", { project: "pulse", ...args })).text, re);
  await bad({}, /Pass at least one of goal, decided, ruled_out, blockers, next/);
  await bad({ decided: Array.from({ length: 6 }, (_, i) => ({ text: `d${i}`, why: "w" })) }, /decided: at most 5 items/);
  await bad({ decided: [{ text: "No reason given" }] }, /decided\[0\]: "why" is required/);
  await bad({ decided: ["Just a string"] }, /decided\[0\] must be \{ text, why, proof\? \}/);
  await bad({ next: [{ text: "x".repeat(161) }] }, /next\[0\]: "text" is 161 characters; keep it to 160/);
  await bad({ blockers: [{ text: "x", reason: "y" }] }, /blockers\[0\]: unknown key "reason"; use text, impact, details, proof/);
  await bad({ decided: [{ text: "x", why: "y", date: "2026-02-30" }] }, /"date" must be a valid date/);
  await bad({ goal: "g".repeat(201) }, /"goal" must be at most 200 characters/);
  assert.equal((await read("20_Projects/pulse.md")).match(/^## State$/gm).length, 1, "nothing written on a refusal");
});

test("update_project_state preserves dated decisions and separates work underway from plans", async () => {
  const file = "20_Projects/principles.md";
  try {
    await cc.json("update_project_state", {
      project: "principles",
      decided: [{ text: "Track changes in one place", why: "Easier to find", date: "2026-11-25" }],
      next: [{ text: "Publish the guide" }],
    });
    await cc.json("update_project_state", {
      project: "principles",
      in_progress: [{ text: "Draft the guide", impact: "New contributors", details: "docs/guide.md" }],
    });
    const raw = await read(file);
    const state = readState(raw);
    assert.ok(raw.indexOf("**In progress**") < raw.indexOf("**Next**"));
    assert.equal(state.decided[0].date, "2026-11-25");
    assert.deepEqual(state.in_progress, [{ text: "Draft the guide", details: "docs/guide.md", impact: "New contributors", status: "intended" }]);
    assert.deepEqual(state.next, [{ text: "Publish the guide", status: "intended" }]);
  } finally { await rm(path.join(vault, file), { force: true }); }
});

test("send_agent_message to your own app is refused and points to the state block", async () => {
  for (const to of ["pulse", "Pulse"]) {
    assert.match((await cc.fail("send_agent_message", { to, body: "Note to self." })).text, /your own app's inbox, so nothing was sent\. For the next session on Pulse, use update_project_state/);
  }
  assert.equal((await cc.json("send_agent_message", { from: "mana", to: "pulse", body: "From another app." })).sent, true);
});

test("update_project_state keeps what someone wrote by hand: their text, a ### under the block, blank lines, code", async () => {
  const file = path.join(vault, "20_Projects/principles.md");
  const original = [
    "# principles", "", "## State", "", "_Updated 2026-11-01 by codex in principles._", "",
    "Context of my own.", "", "```sh", "echo one", "", "echo two", "```", "",
    "**Goal:** Keep it small.", "A second goal line.", "",
    "**Next**", "- n1 (intended)", "", "### Background", "", "Why we're here.", "", "## Log", "", "Old entry.", "",
  ].join("\n");
  try {
    await writeFile(file, original);
    await cc.json("update_project_state", { project: "principles", next: ["n2"] });
    const expected = original.replace("_Updated 2026-11-01 by codex in principles._", `_Updated ${today} by claude-code in Pulse._`).replace("- n1 (intended)", "- n2 (intended)");
    assert.equal(await read("20_Projects/principles.md"), expected);
  } finally { await rm(file, { force: true }); }
});

test("update_project_state after a code block that never closes: the block goes on top, once", async () => {
  const file = path.join(vault, "20_Projects/principles.md");
  const original = "# principles\n\nIntro:\n\n```\nnever closed\n\n## Setup\n";
  try {
    await writeFile(file, original);
    await cc.json("update_project_state", { project: "principles", next: ["a"] });
    await cc.json("update_project_state", { project: "principles", next: ["b"] });
    const note = await read("20_Projects/principles.md");
    assert.equal(note.match(/^## State$/gm).length, 1);
    assert.ok(note.startsWith(`## State\n\n_Updated ${today} by claude-code in Pulse._\n\n**Next**\n- b (intended)\n\n${original}`), note);
  } finally { await rm(file, { force: true }); }
});

test("update_project_state keeps a note's CRLF line endings and how it ends", async () => {
  const file = path.join(vault, "20_Projects/principles.md");
  try {
    await writeFile(file, "# principles\r\n\r\nIntro.\r\n\r\n## Log\r\n\r\nOld.");
    await cc.json("update_project_state", { project: "principles", next: ["c"] });
    assert.equal(await read("20_Projects/principles.md"), `# principles\r\n\r\nIntro.\r\n\r\n## State\r\n\r\n_Updated ${today} by claude-code in Pulse._\r\n\r\n**Next**\r\n- c (intended)\r\n\r\n## Log\r\n\r\nOld.`);
  } finally { await rm(file, { force: true }); }
});

test("update_project_state items: a question keeps its mark; empty or non-text fields are refused", async () => {
  const file = path.join(vault, "20_Projects/principles.md");
  try {
    const r = await cc.json("update_project_state", { project: "principles", decided: [{ text: "Should we use X?", why: "it is cheaper." }] });
    assert.match(r.state, /\n- Should we use X\? Why: it is cheaper \(intended\)$/);
    assert.match((await cc.fail("update_project_state", { project: "principles", decided: [{ text: "...", why: "x" }] })).text, /decided\[0\]: "text" is required/);
    assert.match((await cc.fail("update_project_state", { project: "principles", next: [{ text: { a: 1 } }] })).text, /next\[0\]: "text" must be a string/);
  } finally { await rm(file, { force: true }); }
});

test("update_project_state keeps a stray CRLF line, text under the goal, and a ### above the labels", async () => {
  const file = path.join(vault, "20_Projects/principles.md");
  try {
    await writeFile(file, "# principles\n\nIntro.\nPasted line\r\n\n## Log\n\nOld.\n");
    await cc.json("update_project_state", { project: "principles", next: ["c"] });
    assert.equal(await read("20_Projects/principles.md"), `# principles\n\nIntro.\nPasted line\r\n\n## State\n\n_Updated ${today} by claude-code in Pulse._\n\n**Next**\n- c (intended)\n\n## Log\n\nOld.\n`);

    await writeFile(file, "# principles\n\n## State\n\n_Updated 2026-11-01 by codex._\n\n### Context\n\nWhy it exists.\n\n**Goal:** Ship v2\n\nAlex: v2 means the fleet script.\n\n**Next**\n- a (intended)\n\n## Log\n");
    await cc.json("update_project_state", { project: "principles", goal: "Ship v3", next: ["b"] });
    assert.equal(await read("20_Projects/principles.md"), `# principles\n\n## State\n\n_Updated ${today} by claude-code in Pulse._\n\n### Context\n\nWhy it exists.\n\n**Goal:** Ship v3\n\nAlex: v2 means the fleet script.\n\n**Next**\n- b (intended)\n\n## Log\n`);
    await cc.json("update_project_state", { project: "principles", decided: [{ text: "Keep it", why: "it works" }], goal: "" });
    const note = await read("20_Projects/principles.md");
    assert.match(note, /### Context\n\nWhy it exists\.\n\nAlex: v2 means the fleet script\.\n\n\*\*Decided\*\*\n- Keep it\. Why: it works \(intended\)\n\n\*\*Next\*\*\n- b \(intended\)\n\n## Log\n$/);
  } finally { await rm(file, { force: true }); }
});

test("shared areas: an app sees what it shares, from its own list and from apps that name it", async () => {
  const pulse = await cc.json("get_project_context", { project: "pulse" });
  assert.deepEqual(pulse.shares, [{ area: "Retell agents", with: ["Bookly"] }, { area: "login", with: ["Bookly"] }]);
  assert.match(pulse.handoff_rule, /send_agent_message/);
  const bookly = await cc.json("get_project_context", { project: "bookly" });
  assert.deepEqual(bookly.shares, [{ area: "Retell agents", with: ["Pulse"] }, { area: "login", with: ["Pulse", "nowhere-app"] }], "an unknown name stays as written");
  const mana = await cc.json("get_project_context", { project: "mana" });
  assert.equal(mana.shares, undefined, "no list, no rule");
});

test("an FYI handoff shows once at session start, then it's read; a fix stays", async () => {
  const fyi = await cc.json("send_agent_message", { to: "bookly", kind: "fyi", subject: "DocuSeal retired", body: "Documenso replaces it." });
  const fix = await cc.json("send_agent_message", { to: "bookly", subject: "Login bounce", body: "Same bug as ours." });
  assert.equal(fyi.kind, "fyi");
  assert.equal(fix.kind, "fix", "fix is the default");
  const first = await codex.json("start_session");
  const shown = first.inbox.messages.find((m) => m.id === fyi.id);
  assert.equal(shown?.kind, "fyi");
  assert.match(first.inbox.fyi_note, /marked read/);
  const second = await codex.json("start_session");
  assert.ok(!second.inbox.messages.some((m) => m.id === fyi.id), "gone after one showing");
  assert.ok(second.inbox.messages.some((m) => m.id === fix.id), "the fix waits");
});
