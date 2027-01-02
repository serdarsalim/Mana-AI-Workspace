// Run: pnpm test (from dashboard/)
// Every OpenAI request Mana sends, captured from the real call sites with a fake fetch: on the
// ChatGPT login each is today's request exactly (URL, headers in order, body), on a key the
// public-API request, and with OpenAI off a plain error. A chat that isn't the owner's is sent without tools, and a
// call the model makes all the same is never run. No real OpenAI call is made. The office desks' requests:
// extensions/newsroom/server/newsroom-openai-requests.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mana-ai-requests-"));
const loginPayload = Buffer.from(JSON.stringify({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-test" } })).toString("base64url");
const TOKEN = `test.${loginPayload}.test`;
process.env.MANA_OPENAI_AUTH_PATH = path.join(tmp, "auth.json");
fs.writeFileSync(process.env.MANA_OPENAI_AUTH_PATH, JSON.stringify({ tokens: { access_token: TOKEN, account_id: "acct-file" } }), { mode: 0o600 });
process.env.MANA_DB_PATH = path.join(tmp, "test.db");
process.env.MANA_DASHBOARD_ROOT ||= process.cwd();
const vault = path.join(tmp, "vault");
fs.mkdirSync(vault);

const ai = await import("./index");
const { streamGroupMember, streamOpenAI } = await import("../mentor");
const { generateImage } = await import("../publisher-images");
const { getAccessToken, getAccountId } = await import("../openai-auth");

const KEY = "sk-proj-requests-test-0123456789abcdef";
/** Whose chat a turn is. The requests below are the owner's unless they say otherwise. */
const HIS = { isOwner: true };
const LOGIN_HEADERS = { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}`, "chatgpt-account-id": "acct-test", originator: "pi", "OpenAI-Beta": "responses=experimental", accept: "text/event-stream" };
const KEY_HEADERS = { "Content-Type": "application/json", Authorization: `Bearer ${KEY}`, accept: "text/event-stream" };

type Sent = { url: string; headers: Record<string, string>; body: any };
let sent: Sent | null = null;
let reply: () => Response = () => new Response("");
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  sent = { url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) };
  return reply();
}) as typeof fetch;
const sse = (...events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
const take = () => { const s = sent!; sent = null; return s; };

async function chatTurn() {
  reply = () => new Response(sse({ type: "response.output_text.delta", delta: "Hi" }, { type: "response.completed", response: { usage: { input_tokens: 7, output_tokens: 1 } } }));
  const events = [];
  for await (const ev of streamOpenAI("SYSTEM", "hello", "gpt-6.1-sol", vault, HIS, [{ role: "user", content: "before" }, { role: "assistant", content: "earlier answer" }])) events.push(ev);
  return events;
}
const png = Buffer.from("fake-png");

try {
  // ── ChatGPT login (no "ai" block): today's requests ──────────────────────
  ai.setAiConfig(ai.makeAiConfig({ claude: "subscription", openai: "chatgpt-login" }));

  // Chat (a GPT model in Mana's chat).
  const events = await chatTurn();
  let s = take();
  assert.equal(s.url, "https://chatgpt.com/backend-api/codex/responses");
  assert.deepEqual(Object.entries(s.headers), Object.entries(LOGIN_HEADERS));
  assert.deepEqual(Object.keys(s.body), ["model", "store", "stream", "instructions", "input", "tools", "tool_choice", "parallel_tool_calls", "text"]);
  assert.deepEqual({ ...s.body, tools: undefined }, {
    model: "gpt-6.1-sol", store: false, stream: true, instructions: "SYSTEM",
    input: [{ role: "user", content: "before" }, { role: "assistant", content: "earlier answer" }, { role: "user", content: "hello" }],
    tools: undefined, tool_choice: "auto", parallel_tool_calls: true, text: { verbosity: "low" },
  });
  assert.deepEqual(s.body.tools.map((t: { name: string }) => t.name), ["read_file", "write_file", "edit_file", "list_files", "search_files", "run_bash"]);
  assert.deepEqual(events.map((e) => e.type), ["text", "done"]);
  const chatBody = s.body;

  // A chat that isn't the owner's (a member's, or one with no word whose it is): no tools in the request, and a call
  // the model makes all the same is never run.
  const ranFile = path.join(tmp, "ran");
  const asksForAShell = () => new Response(sse(
    { type: "response.output_item.done", item: { type: "function_call", name: "run_bash", call_id: "c1", arguments: JSON.stringify({ command: `touch ${JSON.stringify(ranFile)}` }) } },
    { type: "response.completed", response: { usage: { input_tokens: 7, output_tokens: 1 } } },
  ));
  for (const operator of [{ isOwner: false, login: "sam@example.com" }, undefined, null, {}, { isOwner: "true" }]) {
    let requests = 0;
    reply = () => { requests++; return asksForAShell(); };
    const theirs = [];
    for await (const ev of streamOpenAI("SYSTEM", "hello", "gpt-6.1-sol", vault, operator, [{ role: "user", content: "before" }])) theirs.push(ev);
    s = take();
    assert.deepEqual(Object.keys(s.body), ["model", "store", "stream", "instructions", "input", "tools", "text"], JSON.stringify(operator));
    assert.deepEqual(s.body, { model: "gpt-6.1-sol", store: false, stream: true, instructions: "SYSTEM", input: [{ role: "user", content: "before" }, { role: "user", content: "hello" }], tools: [], text: { verbosity: "low" } });
    assert.deepEqual(theirs.map((e) => e.type), ["done"], "the turn ends there");
    assert.equal(requests, 1, "nothing goes back to the model");
    assert.ok(!fs.existsSync(ranFile), "and the command never ran");
  }
  // The GPT model in a group chat: a web search, the chat's pictures under their names, and no other tool.
  reply = () => new Response(sse({ type: "response.output_text.delta", delta: "Hi" }, { type: "response.completed", response: { usage: { input_tokens: 7, output_tokens: 1 } } }));
  const inGroup = [];
  for await (const ev of streamGroupMember({ model: "gpt-6.3-astra", systemPrompt: "SYSTEM", userMessage: "the chat", images: [{ name: "Picture 1", type: "image/webp", data: "QUJD" }], signal: new AbortController().signal })) inGroup.push(ev);
  s = take();
  assert.deepEqual([s.body.model, s.body.tools], ["gpt-6.3-astra", [{ type: "web_search" }]]);
  assert.deepEqual(s.body.input, [{ role: "user", content: [
    { type: "input_text", text: "Picture 1:" }, { type: "input_image", image_url: "data:image/webp;base64,QUJD" }, { type: "input_text", text: "the chat" },
  ] }]);
  assert.deepEqual(inGroup.map((e) => e.type), ["text", "done"]);
  // An answer that breaks off says why.
  reply = () => new Response(sse({ type: "response.output_text.delta", delta: "Hal" }, { type: "response.failed", response: { error: { message: "usage limit reached" } } }));
  const broke = [];
  for await (const ev of streamOpenAI("SYSTEM", "hello", "gpt-6.1-sol", vault, HIS)) broke.push(ev);
  take();
  assert.deepEqual(broke, [{ type: "text", text: "Hal" }, { type: "error", error: "OpenAI failed: usage limit reached" }]);

  // The same answer in the owner's own chat does run, so what holds it back above is the code.
  let rounds = 0;
  reply = () => (++rounds === 1 ? asksForAShell() : new Response(sse({ type: "response.output_text.delta", delta: "Done" }, { type: "response.completed", response: { usage: { input_tokens: 9, output_tokens: 1 } } })));
  const his = [];
  for await (const ev of streamOpenAI("SYSTEM", "hello", "gpt-6.1-sol", vault, HIS)) his.push(ev);
  assert.deepEqual([fs.existsSync(ranFile), rounds, his.map((e) => e.type)], [true, 2, ["text", "done"]]);
  assert.deepEqual(take().body.input.slice(-1), [{ type: "function_call_output", call_id: "c1", output: "(no output)" }]);

  // Publisher images.
  reply = () => new Response(sse({ type: "response.output_item.done", item: { type: "image_generation_call", result: png.toString("base64"), revised_prompt: "revised" } }));
  assert.deepEqual((await generateImage({ post: "A tree", purpose: "library" })).png, png);
  s = take();
  assert.equal(s.url, "https://chatgpt.com/backend-api/codex/responses");
  assert.deepEqual(Object.entries(s.headers), Object.entries(LOGIN_HEADERS));
  assert.deepEqual(Object.keys(s.body), ["model", "store", "stream", "instructions", "input", "tools", "tool_choice"]);
  assert.deepEqual([s.body.model, s.body.store, s.body.stream, s.body.tools, s.body.tool_choice], ["gpt-6-luna", false, true, [{ type: "image_generation", output_format: "png" }], "auto"]);
  const imageBody = s.body;

  // ── An OpenAI key: the public API, the same bodies ───────────────────────
  ai.setAiConfig(ai.makeAiConfig({ claude: "subscription", openai: "api-key" }, { openaiApiKey: KEY }));
  await chatTurn();
  s = take();
  assert.equal(s.url, "https://api.openai.com/v1/responses");
  assert.deepEqual(Object.entries(s.headers), Object.entries(KEY_HEADERS));
  assert.deepEqual(s.body, chatBody);

  // The public API also lists the finished image in response.completed: either place works.
  reply = () => new Response(sse({ type: "response.completed", response: { output: [{ type: "image_generation_call", result: png.toString("base64"), revised_prompt: "from completed" }] } }));
  assert.deepEqual(await generateImage({ post: "A tree", purpose: "library" }), { png, prompt: "from completed" });
  s = take();
  assert.equal(s.url, "https://api.openai.com/v1/responses");
  assert.deepEqual(Object.entries(s.headers), Object.entries(KEY_HEADERS));
  assert.deepEqual(s.body, imageBody);

  // A refused key: the person reads why, never the key.
  reply = () => new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }), { status: 401 });
  await assert.rejects(generateImage({ post: "A tree", purpose: "library" }), (e: Error) => /OpenAI image API 401/.test(e.message) && !e.message.includes(KEY));
  const { imageErrorText } = await import("../publisher-images");
  assert.match(imageErrorText("OpenAI image API 401: {}"), /OpenAI key was refused/);
  const refused = [];
  for await (const ev of streamOpenAI("S", "hi", "gpt-6.1-sol", vault, HIS)) refused.push(ev);
  assert.ok(refused[0]?.type === "error" && /OpenAI error 401/.test(refused[0].error) && !refused[0].error.includes(KEY));

  // ── OpenAI off: plain errors, no request ─────────────────────────────────
  ai.setAiConfig(ai.makeAiConfig({ claude: "subscription", openai: "off" }));
  sent = null;
  await assert.rejects(generateImage({ post: "A tree", purpose: "library" }), (e: Error) => e instanceof ai.AiProviderOffError && /^Image generation needs an OpenAI key\./.test(e.message));
  assert.match(imageErrorText("Image generation needs an OpenAI key. This Mana has no OpenAI connection (ai.openai is off in the owner file)."), /^Image generation needs an OpenAI key/);
  const offChat = [];
  for await (const ev of streamOpenAI("S", "hi", "gpt-6.1-sol", vault, HIS)) offChat.push(ev);
  assert.ok(offChat[0]?.type === "error" && /GPT models need an OpenAI connection/.test(offChat[0].error));
  assert.equal(sent, null, "nothing was sent");
} finally {
  globalThis.fetch = realFetch;
  ai.setAiConfig(null);
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("ai/requests: ok");
