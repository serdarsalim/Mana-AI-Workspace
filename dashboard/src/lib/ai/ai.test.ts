// Run: pnpm test (from dashboard/)
// The AI layer in each mode, against a stub claude, a stub codex and a fake fetch: which credentials
// a claude child gets, Claude's stand-in on OpenAI, plain errors when a provider is off, memory
// extraction's providers, and keys that never show up in an error, a log line or an API answer.
// No real CLI or OpenAI call is made, and no real key is used.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import util from "node:util";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mana-ai-test-"));
const stub = (name: string, body: string) => {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, `#!/bin/sh\ndir="$(dirname "$0")"\n${body}`, { mode: 0o755 });
  return file;
};
// The stub claude records its args and the credential variables it was started with.
const claudeStub = stub("claude", `printf '%s\\n' "$@" > "$dir/args.txt"
{ echo "ANTHROPIC_API_KEY=\${ANTHROPIC_API_KEY-unset}"; echo "ANTHROPIC_AUTH_TOKEN=\${ANTHROPIC_AUTH_TOKEN-unset}"; echo "MANA_ANTHROPIC_API_KEY=\${MANA_ANTHROPIC_API_KEY-unset}"; echo "MANA_OPENAI_API_KEY=\${MANA_OPENAI_API_KEY-unset}"; } > "$dir/env.txt"
if [ "$1" = "auth" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}'; exit 0; fi
cat "$dir/out"; cat "$dir/err" >&2 2>/dev/null
exit "$(cat "$dir/code" 2>/dev/null || echo 0)"
`);
const codexStub = stub("codex", `{ echo "OPENAI_API_KEY=\${OPENAI_API_KEY-unset}"; } > "$dir/codex-env.txt"
if [ "$1" = "login" ]; then echo "Logged in using ChatGPT"; exit 0; fi
exit 1
`);
process.env.MANA_CLAUDE_BIN = claudeStub;
process.env.MANA_CODEX_BIN = codexStub;
// A ChatGPT login for the chatgpt-login paths: a token whose claims carry an account id.
const loginPayload = Buffer.from(JSON.stringify({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-test" } })).toString("base64url");
const LOGIN_TOKEN = `test.${loginPayload}.test`;
process.env.MANA_OPENAI_AUTH_PATH = path.join(tmp, "auth.json");
fs.writeFileSync(process.env.MANA_OPENAI_AUTH_PATH, JSON.stringify({ tokens: { access_token: LOGIN_TOKEN } }), { mode: 0o600 });
// Stray credentials in the cockpit's own env, which a subscription child must never see.
process.env.ANTHROPIC_API_KEY = "sk-ant-stray-key-0000000000";
process.env.ANTHROPIC_AUTH_TOKEN = "stray-auth-token";
process.env.MANA_DB_PATH = path.join(tmp, "test.db");
process.env.MANA_DASHBOARD_ROOT ||= process.cwd();

const ai = await import("./index");
const { resolveOwner } = await import("../owner");

const ANT_KEY = "sk-ant-api03-owner-test-key-0123456789";
const OAI_KEY = "sk-proj-owner-test-key-0123456789abcdef";
const cfg = (claude: "subscription" | "api-key" | "off", openai: "chatgpt-login" | "api-key" | "off") =>
  ai.makeAiConfig({ claude, openai }, { anthropicApiKey: ANT_KEY, openaiApiKey: OAI_KEY });
const set = (out: string, code = 0, err = "") => {
  fs.writeFileSync(path.join(tmp, "out"), out);
  fs.writeFileSync(path.join(tmp, "code"), String(code));
  fs.writeFileSync(path.join(tmp, "err"), err);
  fs.rmSync(path.join(tmp, "args.txt"), { force: true });
  fs.rmSync(path.join(tmp, "env.txt"), { force: true });
};
const childEnv = () => Object.fromEntries(fs.readFileSync(path.join(tmp, "env.txt"), "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const envelope = (result: string, extra: Record<string, unknown> = {}) => JSON.stringify({ type: "result", subtype: "success", is_error: false, result, ...extra });
const login = { token: async () => LOGIN_TOKEN, account: async () => "acct-from-file" };

// Everything printed during the run: no key may appear in any of it.
const printed: string[] = [];
for (const level of ["log", "warn", "error", "info"] as const) {
  const real = console[level].bind(console);
  console[level] = (...args: unknown[]) => { printed.push(util.format(...args)); real(...args); };
}

// A fake OpenAI: records each request and streams back the answer it's given.
type Sent = { url: string; headers: Record<string, string>; body: any };
const sent: Sent[] = [];
const realFetch = globalThis.fetch;
const sse = (...events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
const answerWith = (text: string) => sse({ type: "response.output_text.delta", delta: text }, { type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5 }, output: [] } });
let reply: () => Response = () => new Response(answerWith("stand-in answer"));
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  sent.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
  return reply();
}) as typeof fetch;

const runChild = (args: string[], opts: Parameters<typeof ai.spawnClaude>[1] = {}, stdin?: string) => new Promise<{ out: string; err: string; code: number | null; error: Error | null }>((resolve) => {
  const child = ai.spawnClaude(args, opts);
  let out = "", err = "", error: Error | null = null;
  child.stdout?.on("data", (b: Buffer) => { out += b; });
  child.stderr?.on("data", (b: Buffer) => { err += b; });
  child.on("error", (e) => { error = e; });
  child.on("close", (code) => resolve({ out, err, code, error }));
  if (stdin !== undefined) child.stdin.end(stdin);
});

try {
  // ── No "ai" block: today's setup, binaries and URLs ──────────────────────
  const ownerFile = path.join(tmp, "owner.json");
  fs.writeFileSync(ownerFile, JSON.stringify({ login: "alex@example.com", timeZone: "UTC" }));
  const owner = resolveOwner({ file: ownerFile, mode: "production", env: {} });
  ai.setAiConfig(owner.ai);
  assert.deepEqual(ai.aiModes(), { claude: "subscription", openai: "chatgpt-login" });
  assert.equal(ai.CLAUDE_BIN, claudeStub, "MANA_CLAUDE_BIN wins, as before");
  assert.equal(ai.CODEX_BIN, codexStub);
  assert.equal(ai.CHATGPT_RESPONSES_URL, "https://chatgpt.com/backend-api/codex/responses");
  const chat = await ai.responsesEndpoint("chat", login);
  assert.equal(chat.url, "https://chatgpt.com/backend-api/codex/responses");
  assert.deepEqual(Object.entries(chat.headers), Object.entries({
    "Content-Type": "application/json", Authorization: `Bearer ${LOGIN_TOKEN}`, "chatgpt-account-id": "acct-test",
    originator: "pi", "OpenAI-Beta": "responses=experimental", accept: "text/event-stream",
  }), "the chat's headers, in today's order");
  assert.deepEqual((await ai.responsesEndpoint("images", login)).headers, chat.headers, "images send the chat's headers");
  assert.deepEqual(Object.entries((await ai.responsesEndpoint("office", login)).headers), Object.entries({
    "Content-Type": "application/json", Authorization: `Bearer ${LOGIN_TOKEN}`, "chatgpt-account-id": "acct-from-file",
    originator: "pi", "OpenAI-Beta": "responses=experimental", accept: "text/event-stream",
  }), "the office reads the account id from the auth file");
  assert.equal((await ai.responsesEndpoint("office", { ...login, account: async () => null })).headers["chatgpt-account-id"], undefined);
  const voice = await ai.realtimeEndpoint(login);
  assert.equal(voice.url, "https://api.openai.com/v1/realtime/client_secrets");
  assert.deepEqual(Object.entries(voice.headers), Object.entries({ authorization: `Bearer ${LOGIN_TOKEN}`, "content-type": "application/json" }));
  // The login's errors read as before.
  await assert.rejects(ai.responsesEndpoint("chat", { ...login, token: async () => { throw new Error("no refresh_token in auth file"); } }), /^Error: OpenAI auth failed: no refresh_token in auth file$/);
  await assert.rejects(ai.responsesEndpoint("chat", { ...login, token: async () => "not-a-jwt" }), /OpenAI token parse failed: bad JWT/);
  await assert.rejects(ai.responsesEndpoint("images", { ...login, token: async () => "not-a-jwt" }), /ChatGPT login has no account id; sign in to Codex again/);

  // ── Subscription: no Anthropic key or token reaches the CLI ──────────────
  process.env.MANA_OPENAI_API_KEY = "sk-should-never-reach-a-child-000000";
  set(envelope("hello"));
  assert.equal(await ai.runClaude(["-p", "x"]), "hello");
  assert.deepEqual(childEnv(), { ANTHROPIC_API_KEY: "unset", ANTHROPIC_AUTH_TOKEN: "unset", MANA_ANTHROPIC_API_KEY: "unset", MANA_OPENAI_API_KEY: "unset" });
  set("plain answer");
  const fill = await runChild(["-p", "--max-budget-usd", "0.10", "prompt"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, FORCE_COLOR: "0" } });
  assert.deepEqual([fill.out, fill.code], ["plain answer", 0]);
  assert.equal(childEnv().ANTHROPIC_API_KEY, "unset", "a caller's own env gets the same treatment");
  delete process.env.MANA_OPENAI_API_KEY;
  // The Settings card reads the subscription's login with the same env.
  const { claudeLoginStatus, startClaudeLogin } = await import("../claude-login");
  assert.deepEqual(await claudeLoginStatus(), { loggedIn: true, email: undefined, plan: "max", method: "claude.ai", pending: false, mode: "subscription" });
  assert.equal(childEnv().ANTHROPIC_API_KEY, "unset");

  // ── api-key: the owner's key, and nothing that outranks it ───────────────
  ai.setAiConfig(cfg("api-key", "chatgpt-login"));
  set(envelope("on the key"));
  assert.equal(await ai.runClaude(["-p", "x"]), "on the key");
  assert.deepEqual([childEnv().ANTHROPIC_API_KEY, childEnv().ANTHROPIC_AUTH_TOKEN], [ANT_KEY, "unset"]);
  assert.deepEqual(await claudeLoginStatus(), { loggedIn: false, pending: false, mode: "api-key" }, "no login to check, and no key in the answer");
  await assert.rejects(startClaudeLogin(), /runs on an API key here/);
  // A failure that quotes the key: the error names the failure, never the key.
  set(envelope(`Invalid API key: ${ANT_KEY}`, { is_error: true }), 1, `401 for ${ANT_KEY}`);
  await assert.rejects(ai.runClaude(["-p", "x"]), (e: Error) => e.message.includes("Invalid API key") && !e.message.includes(ANT_KEY) && !e.message.includes("owner-test-key"));

  // ── Both off: one plain error, nothing starts ─────────────────────────────
  ai.setAiConfig(cfg("off", "off"));
  set(envelope("should not run"));
  await assert.rejects(ai.runClaude(["-p", "x"]), (e: Error) => e instanceof ai.AiProviderOffError && (e as InstanceType<typeof ai.AiProviderOffError>).status === 503 && /turns off both Claude and OpenAI/.test(e.message));
  const offChild = await runChild(["-p", "--max-budget-usd", "0.10", "prompt"], { stdio: ["ignore", "pipe", "pipe"] });
  assert.ok(offChild.error instanceof ai.AiProviderOffError, "the child fails the way a missing binary does");
  assert.equal(offChild.code, -2);
  assert.ok(!fs.existsSync(path.join(tmp, "args.txt")), "no claude started");
  await assert.rejects(ai.execFileClaude(["auth", "status"]), /turns off both/);
  await assert.rejects(ai.responsesEndpoint("images", login), /needs an OpenAI key|turns off both/);
  await assert.rejects(ai.realtimeEndpoint(login), (e: Error) => e instanceof ai.AiProviderOffError);
  assert.equal(sent.length, 0, "no OpenAI request either");

  // ── Claude off, OpenAI on a key: one-shot calls run on the public API ────
  ai.setAiConfig(cfg("off", "api-key"));
  assert.equal(await ai.runClaude(["-p", "--model", "claude-haiku-4-5-20251001", "--tools", "", "--system-prompt", "SYS", "the prompt"]), "stand-in answer");
  let req = sent.at(-1)!;
  assert.equal(req.url, "https://api.openai.com/v1/responses");
  assert.deepEqual(req.headers, { "Content-Type": "application/json", Authorization: `Bearer ${OAI_KEY}`, accept: "text/event-stream" }, "no Codex backend headers on the public API");
  assert.deepEqual(req.body, { model: "gpt-6-luna", store: false, stream: true, instructions: "SYS", input: [{ role: "user", content: "the prompt" }], tools: [] });
  // A schema-bound call (the clip drafter's shape): structured_output comes back in the envelope.
  reply = () => new Response(answerWith('{"title":"Three words here"}'));
  const schema = { type: "object", properties: { title: { type: "string" } }, required: ["title"] };
  const drafted = await runChild(["-p", "the page", "--model", "claude-sonnet-5-5", "--output-format", "json", "--json-schema", JSON.stringify(schema), "--max-budget-usd", "0.5", "--max-turns", "3", "--system-prompt", "S", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--disable-slash-commands", "--effort", "xhigh"], { stdio: ["ignore", "pipe", "pipe"] });
  const env = JSON.parse(drafted.out);
  assert.deepEqual([drafted.code, env.is_error, env.structured_output], [0, false, { title: "Three words here" }]);
  req = sent.at(-1)!;
  assert.deepEqual([req.body.model, req.body.reasoning, req.body.text], ["gpt-6.2-sol", { effort: "high" }, { format: { type: "json_schema", name: "answer", strict: false, schema } }]);
  // Web search carries over; a prompt on stdin is read once stdin ends; a plain-text call answers in text.
  reply = () => new Response(answerWith("searched"));
  await ai.runClaude(["-p", "--tools", "WebSearch", "--allowedTools", "WebSearch", "find it"]);
  assert.deepEqual(sent.at(-1)!.body.tools, [{ type: "web_search" }]);
  const piped = await runChild(["-p", "--output-format", "json", "--tools", "", "--no-session-persistence"], { stdio: ["pipe", "pipe", "pipe"] }, "from stdin");
  assert.equal(JSON.parse(piped.out).result, "searched");
  assert.equal(sent.at(-1)!.body.input[0].content, "from stdin");
  assert.deepEqual((await runChild(["-p", "--max-budget-usd", "0.10", "emoji?"], { stdio: ["ignore", "pipe", "pipe"] })).out, "searched\n");
  // What needs Claude itself gets the plain error: a session, streamed JSON, file tools.
  for (const args of [["-p", "--input-format", "stream-json", "--output-format", "stream-json"], ["-p", "--resume", "abc", "x"], ["-p", "--allowedTools", "Read,Write", "x"], ["-p", "--tools", "Bash", "x"]]) {
    const r = await runChild(args, { stdio: ["ignore", "pipe", "pipe"], what: "Mana's chat" });
    assert.ok(r.error instanceof ai.AiProviderOffError && /Mana's chat runs on Claude, and Claude is off/.test(r.error.message), args.join(" "));
  }
  // OpenAI refusing the key: the error says so without the key (OpenAI quotes part of it).
  reply = () => new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${OAI_KEY.slice(0, 12)}********cdef` } }), { status: 401 });
  await assert.rejects(ai.runClaude(["-p", "x"]), (e: Error) => /OpenAI error 401/.test(e.message) && !e.message.includes(OAI_KEY.slice(0, 12)));
  reply = () => new Response(answerWith("stand-in answer"));

  // ── Claude off, OpenAI on the ChatGPT login: the stand-in uses the login ─
  ai.setAiConfig(cfg("off", "chatgpt-login"));
  assert.equal(await ai.runClaude(["-p", "x"]), "stand-in answer");
  req = sent.at(-1)!;
  assert.equal(req.url, "https://chatgpt.com/backend-api/codex/responses");
  assert.deepEqual([req.headers.Authorization, req.headers["chatgpt-account-id"], req.headers.originator], [`Bearer ${LOGIN_TOKEN}`, "acct-test", "pi"]);
  assert.equal(req.body.model, "gpt-6.2-sol");

  // ── codex: the ChatGPT login only, with no OpenAI key in its env ─────────
  assert.deepEqual(ai.codexChildEnv({ PATH: "/bin", OPENAI_API_KEY: "sk-x", MANA_OPENAI_API_KEY: "sk-y", HOME: "/h" }), { PATH: "/bin", HOME: "/h" });
  ai.setAiConfig(cfg("subscription", "api-key"));
  assert.match(ai.codexUnavailable()!.message, /on an API key/);

  // ── Memory extraction: the providers that are on, in order ───────────────
  const memory = await import("../memory-provider");
  const names = async () => (await memory.extractionStatus()).providers.map((p) => p.name);
  ai.setAiConfig(cfg("subscription", "chatgpt-login"));
  assert.deepEqual(await names(), ["codex", "claude"], "today's order");
  ai.setAiConfig(cfg("subscription", "api-key"));
  assert.deepEqual(await names(), ["openai", "claude"]);
  ai.setAiConfig(cfg("subscription", "off"));
  assert.deepEqual(await names(), ["claude"]);
  ai.setAiConfig(cfg("off", "off"));
  assert.deepEqual(await names(), []);
  await assert.rejects(memory.generateMemoryResponse([{ role: "user", content: "hi" }]), /No AI provider is on for memory extraction/);
  // A failed Codex call falls back to Claude's structured review. One invalid
  // batch must leave Claude available for the rest of the run.
  ai.setAiConfig(cfg("subscription", "chatgpt-login"));
  const { GROUP_CONTRACT } = await import("../memory-judge");
  const review = () => memory.generateMemoryResponse([{ role: "user", content: "Review the groups" }], GROUP_CONTRACT);
  set(envelope("missing required fields", { structured_output: { groups: [{}] } }));
  await assert.rejects(review(), /No AI provider completed extraction/);
  assert.equal((await memory.extractionStatus()).providers.find(p => p.name === "claude")?.cooldown, false);
  const groups = { groups: [{ group: "g1", merges: [], supersedes: [], unsure: [] }] };
  set(envelope("human-readable response", { structured_output: groups }));
  assert.equal(await review(), JSON.stringify(groups));
  const reviewArgs = fs.readFileSync(path.join(tmp, "args.txt"), "utf8").split("\n");
  assert.deepEqual(JSON.parse(reviewArgs[reviewArgs.indexOf("--json-schema") + 1]!), GROUP_CONTRACT.schema);
  // On a key: the public Responses API, with the same contract as a strict schema.
  ai.setAiConfig(cfg("off", "api-key"));
  const extraction = JSON.stringify({ memory: [{ id: "1", text: "Likes tea", attributed_to: "user", linked_memory_ids: [] }] });
  reply = () => new Response(answerWith(extraction));
  assert.equal(await memory.generateMemoryResponse([{ role: "user", content: "I like tea" }]), extraction);
  req = sent.at(-1)!;
  assert.equal(req.url, "https://api.openai.com/v1/responses");
  assert.equal(req.headers.Authorization, `Bearer ${OAI_KEY}`);
  assert.deepEqual([req.body.model, req.body.reasoning, req.body.text.format.strict, req.body.text.format.schema], ["gpt-6-luna", { effort: "low" }, true, memory.EXTRACTION_CONTRACT.schema]);
  assert.match(req.body.input[0].content, /I like tea/);

  // ── Keys in no answer, no serialization, no log line ─────────────────────
  ai.setAiConfig(cfg("api-key", "api-key"));
  for (const shown of [JSON.stringify(ai.aiModes()), JSON.stringify(ai.aiConfig()), util.inspect(ai.aiConfig(), { showHidden: false, depth: 4 }), JSON.stringify(await claudeLoginStatus()), JSON.stringify(await memory.extractionStatus()), printed.join("\n")]) {
    assert.ok(!shown.includes(ANT_KEY) && !shown.includes(OAI_KEY), `no key in: ${shown.slice(0, 120)}`);
  }
  assert.equal(ai.redactSecrets(`a ${ANT_KEY} b ${OAI_KEY} c sk-ant-other-key-abcdef d`), "a [key] b [key] c sk-ant-[key] d");
} finally {
  globalThis.fetch = realFetch;
  ai.setAiConfig(null);
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("ai: ok");
