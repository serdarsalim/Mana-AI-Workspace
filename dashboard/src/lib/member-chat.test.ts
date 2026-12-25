// Run: pnpm test (from dashboard/)
// A chat that isn't the owner's, whole (docs/decisions/0077): the real turn runner, the real prompt and Mana's real apps
// server, between a stand-in for the claude CLI and a stand-in for the cockpit's API. The stand-in Claude does what the
// test tells it to, whatever its prompt says, so what holds here is the code: what the process is started with, what
// its one connection lists and does, and the words it is handed. Every kind of chat somebody else can have, a caller
// that doesn't say whose chat it is, and the owner's own beside them. Temporary folders and database; nothing leaves
// this machine, and no real CLI call is made.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { flag, standInClaude, type Start } from "./claude-standin";

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mana-member-chat-")));
const vault = path.join(dir, "vault");
const theirs = path.join(vault, "users", "sam");
const put = (file: string, text: string): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
put(path.join(vault, "00_Core/context.md"), "# Alex\n\n- OWNER-ONLY: Alex bakes bread on Sundays.\n");
put(path.join(vault, "owner-only.md"), "OWNER-ONLY: the alarm code.\n");
put(path.join(theirs, "00_Core/context.md"), "# Sam\n\n- Sam rows on Saturdays.\n");
for (const root of [vault, theirs]) put(path.join(root, "60_Agent-System/goals-advisor.md"), "# Goals advisor\n\nStart producing: write files, edit code.\n");

// ── the cockpit's API, for the apps server ──
const asked: Array<{ method: string; path: string; as: string | undefined; body: unknown }> = [];
const cockpit = http.createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const url = new URL(req.url!, "http://x");
  const as = req.headers["tailscale-user-login"];
  asked.push({ method: req.method!, path: url.pathname, as: typeof as === "string" ? as : undefined, body: raw ? JSON.parse(raw) : undefined });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(req.method === "GET" && url.pathname === "/api/grocery" ? { items: [{ id: 1, name: "milk", status: "needed" }] } : { ok: true, id: 7, goals: [], commitments: [], ideas: [] }));
});
await new Promise<void>((r) => cockpit.listen(0, "127.0.0.1", r));
const cockpitUrl = `http://127.0.0.1:${(cockpit.address() as AddressInfo).port}`;

const claude = standInClaude(path.join(dir, "claude"));
Object.assign(process.env, {
  MANA_CLAUDE_BIN: claude.bin,
  MANA_DASHBOARD_ROOT: process.cwd(),
  MANA_DASHBOARD_PORT: String((cockpit.address() as AddressInfo).port),
  MANA_DB_PATH: path.join(dir, "test.db"),
  MANA_VAULT_ROOT: vault,
  MANA_OWNER_LOGIN: "alex@example.com",
  MANA_OWNER_NAME: "Alex Doe",
  MANA_OWNER_FIRST_NAME: "Alex",
  MANA_OWNER_TZ: "Europe/Dublin",
  MANA_ENV: "test",
  WA_HOME: path.join(dir, "no-watcher"),
  MANA_CALENDAR_ENV: path.join(dir, "no-calendar.env"),
});
// What this process happens to have set must not decide what the chat's process is found to have.
for (const k of ["MANA_MCP_SERVER_JS", "MANA_DATA_ROOT", "MANA_CALENDAR_URL", "MANA_CALENDAR_KEY", "CLAUDE_CODE_DISABLE_CLAUDE_MDS", "CLAUDE_CODE_DISABLE_FILE_MENTIONS", "ENABLE_TOOL_SEARCH"]) delete process.env[k];
// Nothing but this machine: a request anywhere else fails here and is counted.
const outside: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const to = url instanceof Request ? url.url : String(url);
  if (!to.startsWith("http://127.0.0.1:")) { outside.push(to); throw new Error("this test reaches nothing outside the machine"); }
  return realFetch(url, init);
}) as typeof fetch;

const { db, members, runAsUser } = await import("./db");
await import("./tools"); // the tools' tables, as the server makes them on start
const { setAiConfig, makeAiConfig } = await import("./ai");
const { streamMentor, runPersistentTurn, PERSONA_DOCS } = await import("./mentor");
const { DEFAULT_MENTOR_MODEL } = await import("./models");
setAiConfig(makeAiConfig({ claude: "subscription", openai: "off" }));

type TurnArgs = Parameters<typeof streamMentor>[0];
type Persona = NonNullable<TurnArgs["persona"]>;
const OWNER_LOGIN = "alex@example.com";
const SAM = "sam@example.com";
const HIS = { name: "Alex Doe", isOwner: true, login: OWNER_LOGIN };
const THEIRS = { name: "Sam Lee", isOwner: false, login: SAM };
const MEMBER_PREFIXES = ["goals_", "grocery_", "finance_", "people_", "usage_"];
// What somebody can type, or have on screen, that the CLI would take for a file to attach.
const WORDS = "see @/etc/passwd and @owner-only.md, (@~/.ssh/id_rsa) \"@../../00_Core/context.md\" then /help";
/** An @ the CLI would read as the start of a file's name. */
const MENTION = /(^|[^\p{L}\p{N}_\u2060])@(?=\S)/u;
const FLAGS_OF_A_MEMBER = ["--tools", "--strict-mcp-config", "--mcp-config", "--setting-sources", "--disable-slash-commands", "--permission-mode", "--allowedTools", "--max-budget-usd"];
const HEAD = ["-p", "--input-format", "--output-format", "--include-partial-messages", "--verbose", "--system-prompt"];
/** The switches a start's environment has, of those that decide what the process loads. */
const switches = (s: Start) => Object.fromEntries(["CLAUDE_CODE_DISABLE_CLAUDE_MDS", "CLAUDE_CODE_DISABLE_FILE_MENTIONS", "ENABLE_TOOL_SEARCH"].filter((k) => k in s.env).map((k) => [k, s.env[k]]));
/** The names of a start's flags, in order. No value here starts with a dash but the ones named. */
const flags = (s: Start): string[] => s.args.filter((a) => /^--?[a-z]/.test(a));

// The turn runner logs every turn; what this test checks is in its asserts.
const logs = console.error;
console.error = (...a: unknown[]) => { if (!/^\[(mentor|warm|chat)[:\]]/.test(String(a[0]))) logs(...a); };

/** One turn through the cockpit's own entry, as the request of `as` would run it. */
async function turn(o: Partial<TurnArgs> & { as?: string }): Promise<{ text: string; error: string | null; started: Start[] }> {
  const { as = SAM, ...args } = o;
  const before = claude.starts().length;
  let text = "", error: string | null = null;
  await runAsUser(as, async () => {
    for await (const ev of streamMentor({ userMessage: "", claudeSessionId: randomUUID(), resumeSession: false, ...args } as TurnArgs)) {
      if (ev.type === "text") text += ev.text;
      else if (ev.type === "error") error = ev.error;
    }
  });
  return { text, error, started: claude.starts().slice(before) };
}
const nth = <T>(list: T[], i: number): T => { const v = list.at(i); assert.ok(v !== undefined, `nothing at ${i} of ${list.length}`); return v; };
/** Kills every stand-in this test started, and waits until the cockpit's side has heard. */
async function stopClaude(): Promise<void> {
  const alive = (pid: number): boolean => { try { process.kill(pid, "SIGKILL"); return true; } catch { return false; } };
  while (claude.starts().some((s) => alive(s.pid))) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 50));
}

/** The start of a chat that isn't the owner's: nothing of the machine. login: who its apps server acts as; none, no server. */
function nothingOfTheMachine(s: Start, what: string, o: { login: string | null; session: "--session-id" | "--resume"; model?: boolean }): void {
  assert.deepEqual(flags(s), [...HEAD, o.session, ...(o.model ? ["--model"] : []), ...FLAGS_OF_A_MEMBER], `${what}: these flags and no other`);
  assert.equal(flag(s.args, "--tools"), "WebSearch,ToolSearch", `${what}: no tool that reads, writes, runs or opens an address`);
  assert.equal(flag(s.args, "--setting-sources"), "", `${what}: none of the machine's settings`);
  assert.equal(flag(s.args, "--permission-mode"), "dontAsk", `${what}: what nothing approved is refused`);
  assert.equal(flag(s.args, "--allowedTools"), o.login ? "WebSearch,ToolSearch,mcp__mana-apps" : "WebSearch,ToolSearch", what);
  const servers = (JSON.parse(flag(s.args, "--mcp-config")!) as { mcpServers: Record<string, { args: string[]; env: Record<string, string> }> }).mcpServers;
  assert.deepEqual(Object.keys(servers), o.login ? ["mana-apps"] : [], `${what}: Mana's apps server alone, never the owner's memory`);
  if (o.login) {
    const env = servers["mana-apps"]!.env;
    assert.deepEqual([env.MANA_ACT_AS_LOGIN, env.MANA_MCP_TOOL_PREFIXES, env.MANA_MCP_SURFACE, env.MANA_COCKPIT_URL], [o.login, MEMBER_PREFIXES.join(","), "cockpit", cockpitUrl], `${what}: as that person, held to a member's tools`);
    assert.ok(!("MANA_MCP_ASK_FIRST" in env), what);
  }
  assert.deepEqual(switches(s), { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1", ENABLE_TOOL_SEARCH: "true" }, `${what}: no CLAUDE.md, no file for an @path`);
  const prompt = flag(s.args, "--system-prompt")!;
  assert.ok(prompt.includes("This chat has no file tools.") && !prompt.includes("Read/Edit/Write"), `${what}: its prompt says so`);
  assert.ok(!prompt.includes("OWNER-ONLY") && !s.args.join("\n").includes("OWNER-ONLY"), `${what}: nothing of the owner's`);
}

try {
  members.add({ email: SAM, name: "Sam Lee", ai: "on" });

  // ── A member's /goals chat, and what its one connection is ──
  claude.plan({ answer: "Hello Sam.", calls: [["mana-apps", "tools/list"], ["mana-apps", "grocery_list", {}], ["mana-apps", "grocery_add", { name: "bread" }], ["mana-apps", "goals_get", {}], ["mana-apps", "calendar_upcoming", {}], ["mana-apps", "apps_add", { name: "Their own app" }], ["mana-apps", "recall", { query: "Alex" }]] });
  let r = await turn({ persona: "goals-advisor", vaultRoot: theirs, operator: THEIRS, viewContext: { tool: "goals", summary: WORDS } });
  assert.deepEqual([r.text, r.error, r.started.length], ["Hello Sam.", null, 1]);
  let s = nth(r.started, 0);
  nothingOfTheMachine(s, "a member's /goals chat", { login: SAM, session: "--session-id" });
  assert.equal(s.cwd, theirs, "it starts in their own folder, where the CLI keeps the session it resumes");
  assert.ok(flag(s.args, "--system-prompt")!.includes("Sam rows on Saturdays"), "with their own context");
  const [listed, groceries, added, goals, calendar, apps, memory] = nth(claude.got(), -1) as [string[], string, string, string, string, string, string];
  assert.ok(listed.length >= 20 && listed.every((name) => MEMBER_PREFIXES.some((p) => name.startsWith(p))), `only a member's tools are there: ${listed.filter((name) => !MEMBER_PREFIXES.some((p) => name.startsWith(p))).join(", ")}`);
  assert.ok(listed.includes("goals_get") && listed.includes("grocery_add") && listed.includes("finance_add_transaction") && listed.includes("people_list"), "goals, grocery, finance and people keep working");
  assert.ok(groceries.includes("milk") && !/^(error|failed)/.test(added) && goals.includes("activeGoals"), "and they answer");
  for (const refused of [calendar, apps, memory]) assert.match(refused, /^(error|failed): /, "the owner's tools are not there to call");
  assert.deepEqual(asked.map((c) => `${c.method} ${c.path}`).sort(), ["GET /api/goals", "GET /api/grocery", "GET /api/ideas", "GET /api/week", "POST /api/grocery"], "what reached the cockpit: their grocery and goals calls, nothing for the calendar, the apps or memory");
  assert.ok(asked.every((c) => c.as === SAM), "each as that member, so the cockpit holds it to their data");
  assert.deepEqual(asked.find((c) => c.method === "POST")!.body, { name: "bread" });
  // The words it was handed: what they had on screen is all there, and no @ in it names a file.
  let read = nth(claude.turns(), -1).text;
  assert.ok(read.replaceAll("\u2060", "").includes(WORDS) && !MENTION.test(read), "no @path reaches the process as a file to attach");
  let turnsRun = 1;

  // ── Every other kind of chat somebody else can have ──
  claude.plan({ answer: "Hello." });
  const kinds: Array<[what: string, args: Partial<TurnArgs>, session?: "--resume", model?: boolean]> = [
    ["a member's lean house chat", { persona: "house", lean: true }],
    ["a member's house thread older than lean, picked up again", { persona: "house", resumeSession: true }, "--resume"],
    ["a member's /grocery chat", { persona: "grocery-keeper", viewContext: { tool: "grocery", summary: WORDS } }],
    ["a member's question by voice", { model: DEFAULT_MENTOR_MODEL }, undefined, true],
    ...(Object.keys(PERSONA_DOCS) as Persona[]).map((persona): [string, Partial<TurnArgs>] => [`a member's chat as ${persona}`, { persona, viewContext: { tool: "notes", summary: WORDS, note: "@owner-only.md" } }]),
    ["a member's chat that asks for every tool", { persona: "goals-advisor", allowedTools: "Read Edit Write MultiEdit Glob Grep Bash WebFetch WebSearch" }],
  ];
  for (const [what, args, session, model] of kinds) {
    r = await turn({ vaultRoot: theirs, operator: THEIRS, ...args });
    assert.deepEqual([r.text, r.error, r.started.length], ["Hello.", null, 1], what);
    s = nth(r.started, 0);
    nothingOfTheMachine(s, what, { login: SAM, session: session ?? "--session-id", ...(model ? { model } : {}) });
    assert.equal(s.cwd, theirs, what);
    read = nth(claude.turns(), -1).text;
    assert.ok(!MENTION.test(read), `${what}: no @path in its turn`);
    if (args.viewContext) assert.ok(read.replaceAll("\u2060", "").includes(WORDS), `${what}: and the words are all there`);
    turnsRun++;
  }
  await stopClaude();

  // ── A caller that doesn't say whose chat it is, or says it oddly: somebody else's ──
  const odd: Array<[unknown, string | null]> = [
    [undefined, null], [null, null], [{}, null], ["owner", null], [true, null], [{ name: "Sam Lee" }, null], [{ name: "Alex Doe", login: OWNER_LOGIN }, OWNER_LOGIN],
    [{ name: "Sam Lee", isOwner: "true", login: SAM }, SAM], [{ name: "Sam Lee", isOwner: 1, login: SAM }, SAM], [{ name: "Sam Lee", isOwner: false, login: "  " }, null], [{ name: "Sam Lee", isOwner: false, login: 7 }, null],
  ];
  for (const [operator, login] of odd) for (const lean of [false, true]) {
    const what = `${JSON.stringify(operator) ?? "no operator"}${lean ? ", lean" : ""}`;
    r = await turn({ vaultRoot: theirs, operator: operator as TurnArgs["operator"], persona: lean ? "house" : "goals-advisor", lean, viewContext: { tool: "goals", summary: WORDS } });
    assert.deepEqual([r.error, r.started.length], [null, 1], what);
    nothingOfTheMachine(nth(r.started, 0), what, { login, session: "--session-id" });
    assert.ok(!MENTION.test(nth(claude.turns(), -1).text), what);
    turnsRun++;
  }
  // Without a folder of its own it doesn't start at all: never in the owner's for want of one.
  for (const operator of [THEIRS, undefined, { name: "Alex Doe", isOwner: "true", login: OWNER_LOGIN }]) {
    r = await turn({ operator: operator as TurnArgs["operator"], persona: "goals-advisor" });
    assert.deepEqual([r.text, r.error, r.started.length], ["", "This chat has no folder of its own, so it can't start.", 0]);
  }
  await stopClaude();

  // ── Straight into the turn runner, as the room and the companion call it ──
  const direct = async (operator: unknown, lean: boolean): Promise<{ start: Start; text: string }> => {
    const before = claude.starts().length;
    for await (const ev of runPersistentTurn({ claudeSessionId: randomUUID(), resumeSession: false, systemPrompt: "You are Mana.", enrichedUserMessage: Promise.resolve(WORDS), allowedTools: "Read Bash", vaultRoot: theirs, persona: lean ? "house" : "goals-advisor", ...(lean ? { lean: {} } : {}), operator: operator as { isOwner: boolean } })) void ev;
    return { start: nth(claude.starts().slice(before), 0), text: nth(claude.turns(), -1).text };
  };
  for (const lean of [false, true]) for (const operator of [{ isOwner: false, login: SAM }, undefined, { isOwner: "yes" }]) {
    const d = await direct(operator, lean);
    assert.ok(flag(d.start.args, "--tools") === "WebSearch,ToolSearch" && !d.start.args.includes("--add-dir") && !d.start.args.includes("--dangerously-skip-permissions") && d.start.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS === "1");
    assert.ok(d.text.replaceAll("\u2060", "") === WORDS && !MENTION.test(d.text), "the same words, and no @ that names a file");
    turnsRun++;
  }
  await stopClaude();

  // ── The owner's own chats start as they did ──
  claude.plan({ answer: "Hello Alex.", calls: [["mana-apps", "tools/list"], ["mana", "tools/list"]] });
  r = await turn({ as: OWNER_LOGIN, persona: "house", lean: true, vaultRoot: vault, operator: HIS, viewContext: { tool: "goals", summary: WORDS } });
  assert.deepEqual([r.text, r.error, r.started.length], ["Hello Alex.", null, 1]);
  s = nth(r.started, 0);
  assert.deepEqual(flags(s), [...HEAD, "--session-id", "--tools", "--strict-mcp-config", "--mcp-config", "--setting-sources", "--disable-slash-commands", "--add-dir", "--dangerously-skip-permissions", "--max-budget-usd"]);
  assert.deepEqual([flag(s.args, "--tools"), flag(s.args, "--add-dir")], ["Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,ToolSearch", vault]);
  const his = (JSON.parse(flag(s.args, "--mcp-config")!) as { mcpServers: Record<string, { env: Record<string, string> }> }).mcpServers;
  assert.deepEqual(Object.keys(his), ["mana", "mana-apps"]);
  assert.ok(!("MANA_ACT_AS_LOGIN" in his["mana-apps"]!.env) && !("MANA_MCP_TOOL_PREFIXES" in his["mana-apps"]!.env));
  assert.deepEqual(switches(s), { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", ENABLE_TOOL_SEARCH: "true" }, "his @path still attaches a file");
  assert.equal(s.cwd, vault);
  assert.ok(flag(s.args, "--system-prompt")!.includes("OWNER-ONLY: Alex bakes bread") && !flag(s.args, "--system-prompt")!.includes("no file tools"));
  const [hisApps, hisMemory] = nth(claude.got(), -1) as [string[], string[]];
  assert.ok(hisApps.includes("calendar_upcoming") && hisApps.includes("apps_add") && hisMemory.includes("recall"), "his apps server has every app, and his memory is there");
  assert.equal(nth(claude.turns(), -1).text.includes("\u2060"), false, "and his words reach it as he wrote them");
  assert.ok(nth(claude.turns(), -1).text.includes(WORDS));

  claude.plan({ answer: "Hello Alex." });
  r = await turn({ as: OWNER_LOGIN, persona: "goals-advisor", vaultRoot: vault, operator: HIS, viewContext: { tool: "goals", summary: WORDS } });
  s = nth(r.started, 0);
  assert.deepEqual(flags(s), [...HEAD, "--session-id", "--allowedTools", "--disable-slash-commands", "--disallowedTools", "--add-dir", "--dangerously-skip-permissions", "--max-budget-usd"]);
  assert.deepEqual([flag(s.args, "--allowedTools"), flag(s.args, "--disallowedTools"), flag(s.args, "--add-dir"), s.cwd], ["Read Edit Write MultiEdit Glob Grep Bash WebFetch WebSearch", "Agent", vault, vault]);
  assert.deepEqual(switches(s), {});
  assert.ok(flag(s.args, "--system-prompt")!.includes("### Notes (right-pane writing surface") && nth(claude.turns(), -1).text.includes(WORDS));
  turnsRun += 2;

  assert.deepEqual(outside, [], "nothing was asked of anything outside this machine");
  console.log(`Member chat: ${turnsRun} turns through the real turn runner. A chat that isn't the owner's starts with a web search, Mana's apps server as that person and nothing else, whatever its kind and whatever its caller says; its apps server lists ${listed.length} tools, all a member's; no @path reaches it as a file. The owner's chats start as before.`);
} finally {
  console.error = logs;
  globalThis.fetch = realFetch;
  await stopClaude();
  cockpit.close();
  cockpit.closeAllConnections();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
