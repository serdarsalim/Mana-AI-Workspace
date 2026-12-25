// node --test mcp/src/ask-first.test.js
// MANA_MCP_ASK_FIRST: deleting, sending and spending wait for the owner's yes in a later message. The rules, then the
// two servers his WhatsApp chat runs, as real processes that live across turns, against a cockpit that only counts what
// reaches it.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { startMcp } from "./test-harness.js";
import { HARMLESS, RISKY, askFirst, callKey, riskOf } from "./ask-first.js";

const ID = "0b6c1b9e-1111-4222-8333-944455556666";
const SESSION = "5e551011-0000-4000-8000-000000000001";

let home, recorder, memory, apps, open;
const folder = () => path.join(home, "ask-first");
/** The next message from him. Unless told otherwise he had read every answer before it. */
const turn = (n, session = SESSION, read = [n - 4, n - 3, n - 2, n - 1].filter((t) => t > 0)) => writeFileSync(path.join(folder(), "turn.json"), JSON.stringify({ turn: n, session, read }));
const holds = () => readdirSync(folder()).filter((n) => n.startsWith("held-"));

/** The cockpit and the WhatsApp watcher in one: it answers everything and keeps what reached it. */
async function startRecorder() {
  const reached = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const p = new URL(req.url, "http://x").pathname;
    reached.push({ method: req.method, path: req.url, body: raw ? JSON.parse(raw) : undefined });
    const send = (code, value) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    if (p === "/drafts") return send(201, { draft: { id: 1, chat: "Sam", status: "sending", from: "mcp:test" } });
    if (p === "/api/goals") return send(200, { goals: [{ id: 4, title: "Ship it", status: "active", keyResults: [] }] });
    if (p.startsWith("/api/commitments/")) return send(200, { commitment: { id: 3, title: "Write tests", week: "2026-W51" } });
    if (p === "/api/live/ui") return send(200, { result: { clicked: "Delete" } });
    if (p.startsWith("/api/publisher/drafts/")) return send(200, { id: 9, status: "draft", image: { attached: true } });
    return send(200, { ok: true });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  // What an act looks like from here: a request that isn't a read, and not a tab being told about one.
  const acts = () => reached.filter((c) => c.method !== "GET" && c.path !== "/api/live/agent").map((c) => `${c.method} ${c.path}`);
  return { reached, acts, port, url: `http://127.0.0.1:${port}`, close: () => { server.close(); server.closeAllConnections(); } };
}

const env = (more = {}) => ({ MANA_VAULT_ROOT: path.join(home, "vault"), MANA_COCKPIT_URL: recorder.url, WA_PORT: String(recorder.port), MANA_MCP_STANDBY: "", ...more });
const asking = (more = {}) => env({ MANA_MCP_ASK_FIRST: folder(), MANA_MCP_ASK_FIRST_SESSION: SESSION, ...more });

before(async () => {
  home = mkdtempSync(path.join(os.tmpdir(), "mana-ask-first-"));
  mkdirSync(path.join(home, "vault/00_Core"), { recursive: true });
  mkdirSync(path.join(home, "vault/Notes"), { recursive: true });
  writeFileSync(path.join(home, "vault/00_Core/context.md"), "# Core\n");
  mkdirSync(folder());
  recorder = await startRecorder();
  // One pair for the whole file: a server lives as long as its chat's Claude does, across turns.
  memory = await startMcp({ env: asking() });
  apps = await startMcp({ env: asking({ MANA_MCP_SURFACE: "cockpit" }) });
  open = { memory: await startMcp({ env: env() }), apps: await startMcp({ env: env({ MANA_MCP_SURFACE: "cockpit" }) }) };
  for (const c of [memory, apps, open.memory, open.apps]) await c.init();
});
after(() => {
  for (const c of [memory, apps, open?.memory, open?.apps]) c?.close();
  recorder?.close();
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  rmSync(folder(), { recursive: true, force: true });
  mkdirSync(folder());
  recorder.reached.length = 0;
});

const say = async (client, name, args) => {
  const r = await client.call(name, args);
  assert.ok(r.result, `${name}: ${r.error?.message}`);
  assert.notEqual(r.result.isError, true, `${name}: ${r.result.content[0].text}`);
  return r.result.content[0].text;
};
const HELD = /^Not done yet: /;
const STILL = /^Still not done: /;
const CANT = /^Not done, and it can't be done from this chat right now: /;

// ── the rules ──

/** Every risky tool with a call that has to wait. */
const SAMPLES = {
  forget_memory: { id: ID, authorization: "forget that" },
  save_memory: { kind: "note", target: "Notes/trip.md", section: "Packing", text: " " },
  whatsapp_draft: { chat: "Sam", text: "On my way", authorization: "send it to Sam" },
  goals_delete_commitment: { id: 3 },
  goals_edit: { id: 4, status: "archived" },
  calendar_schedule: { account: "work", title: "Call", start: "2026-12-24T10:00", end: "2026-12-24T10:30", guests: ["sam@example.com"] },
  calendar_move: { ref: "work/abc", start: "2026-12-24T11:00" },
  calendar_cancel: { ref: "work/abc" },
  calendar_answer_invite: { ref: "work/abc", answer: "declined" },
  grocery_remove: { id: 1 },
  apps_remove: { id: 2 },
  finance_remove_transaction: { id: 5 },
  publisher_generate_image: { draftId: 9 },
  character_consolidate: {},
  app_click: { target: "Delete" },
  app_type: { field: "Message", text: "hello", submit: true },
  app_api_call: { method: "DELETE", path: "/api/grocery/3" },
};

test("every tool that deletes or reaches outside is in one of the two lists, and nothing else is", async () => {
  const all = [];
  for (const c of [open.memory, open.apps]) all.push(...(await c.rpc("tools/list")).result.tools);
  const names = new Set(all.map((t) => t.name));
  for (const t of all) {
    if (!t.annotations?.destructiveHint && !t.annotations?.openWorldHint) continue;
    assert.ok(Object.hasOwn(RISKY, t.name) || HARMLESS.has(t.name), `${t.name} deletes or reaches outside Mana: put it in RISKY or HARMLESS (ask-first.js)`);
  }
  for (const name of [...Object.keys(RISKY), ...HARMLESS]) assert.ok(names.has(name), `${name} isn't a tool any more`);
  for (const name of HARMLESS) assert.ok(!Object.hasOwn(RISKY, name), `${name} is in both lists`);
  assert.deepEqual(Object.keys(SAMPLES).sort(), Object.keys(RISKY).sort(), "every risky tool has a call to test it with");
  // A tool marked as deleting waits whatever its arguments say, but for the API call, whose method and path decide.
  for (const t of all.filter((x) => x.annotations?.destructiveHint && x.name !== "app_api_call")) assert.ok(riskOf(t, {}), t.name);
});

test("a tool in neither list runs only when it says it's harmless", () => {
  const tool = (annotations) => ({ name: "brand_new", annotations });
  assert.equal(riskOf(tool({ readOnlyHint: true, openWorldHint: false }), {}), null);
  assert.equal(riskOf(tool({ readOnlyHint: false, destructiveHint: false, openWorldHint: false }), {}), null);
  for (const a of [undefined, {}, { readOnlyHint: true }, { readOnlyHint: false, openWorldHint: false }, { destructiveHint: true, openWorldHint: false }, { destructiveHint: false, openWorldHint: true }]) {
    assert.ok(riskOf(tool(a), {}), JSON.stringify(a));
  }
  assert.ok(riskOf({ name: "toString", annotations: {} }, {}), "a name that's on every object isn't a rule");
});

test("a note is created or edited at once; every other write to the API waits", () => {
  const api = (method, to, body) => riskOf({ name: "app_api_call" }, { method, path: to, body });
  const text = { content: "# Packing\n\nsocks", baseVersion: "v1" };
  assert.equal(api("GET", "/api/notes/search?q=packing"), null);
  assert.equal(api("POST", "/api/notes/files", { content: "# Packing" }), null);
  assert.equal(api("PUT", "/api/notes/files/packing.md", text), null);
  assert.equal(api("PUT", "/api/notes/files/%C3%A7anta.md", text), null);
  assert.match(api("PUT", "/api/notes/files/packing.md", { content: "# Packing" }), /baseVersion/, "it never read the note it writes over");
  assert.match(api("PUT", "/api/notes/files/packing.md", { ...text, baseVersion: " " }), /baseVersion/);
  for (const content of ["", " \n ", undefined, null]) {
    assert.match(api("PUT", "/api/notes/files/packing.md", { ...text, content }), /empty/);
    assert.match(api("POST", "/api/notes/files", { content }), /empty/);
  }
  assert.match(api("PUT", "/api/notes/files/packing.md"), /empty/);
  for (const [method, to] of [
    ["DELETE", "/api/notes/files/packing.md"], ["PATCH", "/api/notes/files/packing.md"], ["POST", "/api/notes/files/packing.md"],
    ["PUT", "/api/notes/files"], ["POST", "/api/notes/files?x=1"], ["PUT", "/api/notes/files/packing.md?x=1"], ["PUT", "/api/notes/files/packing.md#x"],
    ["PUT", "/api/notes/files/a/b.md"], ["PUT", "/api/notes/files/a\\b.md"], ["PUT", "/api/notes/files/packing.html"], ["PUT", "/api/notes/pins"],
    ["POST", "/api/notes/retitle"], ["POST", "/api/notes/restore"], ["POST", "/api/notes/blog/publish"], ["POST", "/api/grocery"],
    ["PUT", "/api/canvas/files/x.html"], ["PATCH", "/api/settings"], ["POST", " /api/notes/files"],
  ]) assert.ok(api(method, to, text), `${method} ${to}`);
});

test("the rest that runs at once: no guests, only queued, no goal archived, only typed", () => {
  const risk = (name, args) => riskOf({ name, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } }, args);
  const { guests: _g, ...alone } = SAMPLES.calendar_schedule;
  assert.equal(risk("calendar_schedule", alone), null);
  assert.equal(risk("calendar_schedule", { ...alone, guests: [] }), null);
  assert.equal(risk("whatsapp_draft", { chat: "Sam", text: "hi" }), null);
  assert.equal(risk("whatsapp_draft", { chat: "Sam", text: "hi", authorization: "  " }), null);
  assert.equal(risk("whatsapp_draft", { chat: "Sam", text: "hi", account: "alex" }), null, "a draft from his own account waits for him too");
  assert.equal(risk("goals_edit", { id: 4, text: "Ship it well", status: "paused" }), null);
  assert.equal(risk("app_type", { field: "Search", text: "x" }), null);
  assert.equal(risk("save_memory", { kind: "note", target: "Notes/trip.md", text: "socks" }), null);
  assert.equal(risk("save_memory", { kind: "note", target: "Notes/trip.md", section: "Packing", text: "## Packing\n\nsocks" }), null);
});

test("the same call is the tool and its arguments, in any order, without the two that say he agreed", () => {
  const a = { method: "POST", path: "/api/x", body: { one: 1, two: { b: [1, 2], a: null } } };
  const same = { body: { two: { a: null, b: [1, 2] }, one: 1 }, path: "/api/x", method: "POST" };
  assert.equal(callKey("app_api_call", a), callKey("app_api_call", same));
  assert.equal(callKey("app_api_call", a), callKey("app_api_call", { ...same, confirmed: true }));
  assert.equal(callKey("forget_memory", { id: ID, authorization: "forget it" }), callKey("forget_memory", { id: ID, authorization: "yes" }));
  for (const other of [
    { ...a, body: { one: 1, two: { b: [2, 1], a: null } } }, { ...a, body: { one: "1", two: a.body.two } }, { ...a, body: { one: 1, two: { b: [1, 2] } } },
    { ...a, path: "/api/y" }, { ...a, method: "PUT" }, { ...a, extra: 1 }, {},
  ]) assert.notEqual(callKey("app_api_call", a), callKey("app_api_call", other), JSON.stringify(other));
  assert.notEqual(callKey("grocery_remove", { id: 1 }), callKey("apps_remove", { id: 1 }));
});

// ── both servers, across turns ──

test("no risky call runs in the turn it's first asked for, however often; the next turn runs it once", async () => {
  for (const [name, args] of Object.entries(SAMPLES)) {
    if (name === "save_memory" || name === "app_type") continue; // below, and refused by the screen without a tab
    const client = ["forget_memory", "whatsapp_draft"].includes(name) ? memory : apps;
    rmSync(folder(), { recursive: true, force: true });
    mkdirSync(folder());
    recorder.reached.length = 0;
    turn(7);
    const first = await say(client, name, args);
    assert.match(first, HELD, name);
    assert.match(first, new RegExp(`call ${name} again with the same arguments`));
    for (let i = 0; i < 3; i++) assert.match(await say(client, name, args), STILL, name);
    assert.match(await say(client, name, { ...args, ...(name.startsWith("app_") ? { confirmed: true } : {}) }), STILL, `${name}: saying it's confirmed doesn't help`);
    assert.deepEqual(recorder.acts(), [], `${name} reached the cockpit in the turn it was asked in`);
    turn(8);
    assert.doesNotMatch(await say(client, name, args), HELD, name);
    assert.equal(recorder.acts().length, 1, `${name}: ${recorder.acts()}`);
    assert.match(await say(client, name, args), HELD, `${name}: the yes is used up`);
    assert.equal(recorder.acts().length, 1, name);
  }
});

test("in another key order it's the same call; with one argument changed it isn't", async () => {
  turn(1);
  await say(apps, "calendar_schedule", SAMPLES.calendar_schedule);
  turn(2);
  const { account, title, start, end, guests } = SAMPLES.calendar_schedule;
  assert.match(await say(apps, "calendar_schedule", { ...SAMPLES.calendar_schedule, guests: [...guests, "kim@example.com"] }), HELD, "one more guest");
  assert.match(await say(apps, "calendar_schedule", { ...SAMPLES.calendar_schedule, end: "2026-12-24T11:30" }), HELD, "another end");
  assert.deepEqual(recorder.acts(), []);
  await say(apps, "calendar_schedule", { guests, end, start, title, account });
  assert.deepEqual(recorder.acts(), ["POST /api/calendar/events"]);
  assert.deepEqual(recorder.reached.at(-1).body.guests, guests);
});

test("a yes counts for three turns, not four", async () => {
  turn(11);
  await say(apps, "grocery_remove", { id: 1 });
  await say(apps, "grocery_remove", { id: 2 });
  turn(14);
  await say(apps, "grocery_remove", { id: 1 });
  assert.deepEqual(recorder.acts(), ["DELETE /api/grocery/1"]);
  turn(15);
  assert.match(await say(apps, "grocery_remove", { id: 2 }), HELD, "four turns ago is asked again");
  assert.match(await say(apps, "grocery_remove", { id: 2 }), STILL);
  assert.equal(recorder.acts().length, 1);
  turn(16);
  await say(apps, "grocery_remove", { id: 2 });
  assert.deepEqual(recorder.acts(), ["DELETE /api/grocery/1", "DELETE /api/grocery/2"]);
});

test("a question he hadn't read when he wrote is no question: written too early, or in a turn that never answered him", async () => {
  turn(5);
  await say(apps, "grocery_remove", { id: 1 });
  await say(apps, "grocery_remove", { id: 2 });
  turn(6, SESSION, [3, 4]); // he wrote this while Mana was still at the last one
  assert.match(await say(apps, "grocery_remove", { id: 1 }), HELD);
  assert.match(await say(apps, "grocery_remove", { id: 1 }), STILL);
  assert.deepEqual(recorder.acts(), []);
  turn(7, SESSION, [3, 4, 5, 6]);
  await say(apps, "grocery_remove", { id: 1 });
  await say(apps, "grocery_remove", { id: 2 });
  assert.deepEqual(recorder.acts(), ["DELETE /api/grocery/1", "DELETE /api/grocery/2"], "his next message comes after both");
  // The turn it was asked in failed, and the one after it was about something else.
  turn(8);
  await say(apps, "grocery_remove", { id: 3 });
  turn(10, SESSION, [6, 7, 9]);
  assert.match(await say(apps, "grocery_remove", { id: 3 }), HELD);
  assert.equal(recorder.acts().length, 2);
});

test("one hold lets one call through, also when two arrive together", async () => {
  turn(1);
  await say(apps, "grocery_remove", { id: 1 });
  turn(2);
  const answers = await Promise.all([1, 2, 3, 4].map(() => say(apps, "grocery_remove", { id: 1 })));
  assert.equal(answers.filter((a) => HELD.test(a)).length + answers.filter((a) => STILL.test(a)).length, 3);
  assert.deepEqual(recorder.acts(), ["DELETE /api/grocery/1"]);
  turn(3);
  await say(apps, "grocery_remove", { id: 1 }); // asked again in turn 2, so this is a new yes
  assert.equal(recorder.acts().length, 2);
});

test("the two servers share the turn and keep out of each other's holds", async () => {
  turn(4);
  const [a, b] = await Promise.all([say(memory, "forget_memory", SAMPLES.forget_memory), say(apps, "grocery_remove", { id: 1 })]);
  assert.match(a, HELD);
  assert.match(b, HELD);
  assert.equal(holds().length, 2);
  turn(5);
  await say(apps, "grocery_remove", { id: 1 });
  assert.equal(holds().length, 1, "the other server's hold is still there");
  assert.match(await say(memory, "forget_memory", { ...SAMPLES.forget_memory, id: ID.replace("0b", "0c") }), HELD, "another memory");
  await say(memory, "forget_memory", { ...SAMPLES.forget_memory, authorization: "yes, forget it" });
  assert.deepEqual(recorder.acts(), ["DELETE /api/grocery/1", `DELETE /api/memory/entries/${ID}`]);
  assert.equal(recorder.reached.at(-1).body.authorization, "yes, forget it", "his words are what goes on record");
});

test("two processes going for one hold at once: one of them gets it, every time", async () => {
  const twin = await startMcp({ env: asking({ MANA_MCP_SURFACE: "cockpit" }) });
  try {
    await twin.init();
    const ids = Array.from({ length: 200 }, (_, i) => i + 1);
    turn(1);
    for (const id of ids) assert.match(await say(apps, "grocery_remove", { id }), HELD);
    assert.match(await say(twin, "grocery_remove", { id: 1 }), STILL, "the other process sees it too");
    turn(2);
    for (const id of ids) {
      const answers = await Promise.all([say(apps, "grocery_remove", { id }), say(twin, "grocery_remove", { id })]);
      assert.equal(answers.filter((a) => /^\{"ok":true/.test(a)).length, 1, `${id}: ${answers.join(" | ")}`);
    }
    assert.deepEqual(recorder.acts(), ids.map((id) => `DELETE /api/grocery/${id}`));
  } finally { twin.close(); }
});

test("a WhatsApp message for a chat that can't be placed is refused before he's asked; a loose spelling is asked about and then sent", async () => {
  // The watchers' folders: his account's, and Mana's own with the recorder as its watcher.
  const wa = path.join(mkdtempSync(path.join(os.tmpdir(), "mana-ask-wa-")), "whatsapp");
  mkdirSync(wa);
  mkdirSync(`${wa}-mana`);
  writeFileSync(path.join(wa, "groups.json"), JSON.stringify({ groups: [{ name: "Automation Check" }] }));
  writeFileSync(path.join(`${wa}-mana`, "groups.json"), JSON.stringify({ groups: [{ name: "Alex ve Mana" }] }));
  writeFileSync(path.join(`${wa}-mana`, "env"), `WA_PORT=${recorder.port}\n`);
  const client = await startMcp({ env: asking({ WA_HOME: wa, WA_PORT: "1" }) });
  try {
    await client.init();
    turn(1);
    const no = await client.call("whatsapp_draft", { chat: "Sam", text: "On my way", authorization: "send it to Sam" });
    assert.equal(no.result.isError, true);
    assert.match(no.result.content[0].text, /^Refused: no chat like "Sam" that Mana's own account can write to\. It can write to: "Alex ve Mana"\./);
    assert.deepEqual(holds(), [], "nothing to say yes to");
    assert.match(await say(client, "whatsapp_draft", { chat: "alex and mana", text: "On my way", authorization: "send it" }), HELD);
    turn(2);
    assert.match(await say(client, "whatsapp_draft", { chat: "alex and mana", text: "On my way", authorization: "send it" }), /^\{"ok":true/);
    assert.deepEqual(recorder.acts(), ["POST /drafts"]);
    assert.deepEqual(recorder.reached.at(-1).body, { chat: "Alex ve Mana", text: "On my way", from: "mcp:test", approval: "send it" }, "to Mana's own watcher, by the chat's own name");
  } finally { client.close(); }
});

test("what he's asked about is what's sent: a WhatsApp message goes out only word for word", async () => {
  turn(1);
  assert.match(await say(memory, "whatsapp_draft", SAMPLES.whatsapp_draft), /it sends a WhatsApp message to someone, so it needs Alex's yes first/);
  assert.match(await say(memory, "whatsapp_draft", { ...SAMPLES.whatsapp_draft, account: "alex" }), /it sends a message in his name/, "from his own account");
  turn(2);
  assert.match(await say(memory, "whatsapp_draft", { ...SAMPLES.whatsapp_draft, text: "On my way!", authorization: "yes" }), HELD, "one character more");
  assert.match(await say(memory, "whatsapp_draft", { ...SAMPLES.whatsapp_draft, chat: "Sam Work", authorization: "yes" }), HELD, "another chat");
  assert.deepEqual(recorder.acts(), []);
  await say(memory, "whatsapp_draft", { chat: "Sam", text: "On my way", authorization: "yes send it" });
  assert.deepEqual(recorder.acts(), ["POST /drafts"]);
  assert.equal(recorder.reached.at(-1).body.approval, "yes send it");
  // Without his words it's a draft that waits in the cockpit for him: queued at once.
  await say(memory, "whatsapp_draft", { chat: "Sam", text: "Later then" });
  assert.equal(recorder.acts().length, 2);
  assert.equal(recorder.reached.at(-1).body.approval, undefined);
});

test("the API call's own confirmation doesn't ask him a second time", async () => {
  turn(1);
  const call = { method: "DELETE", path: "/api/been-to/cities/3" };
  assert.match(await say(apps, "app_api_call", { ...call, confirmed: true }), HELD, "it can't confirm for him");
  turn(2);
  const done = JSON.parse(await say(apps, "app_api_call", call));
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(recorder.acts(), ["DELETE /api/been-to/cities/3"]);
});

test("harmless things run at once, and leave no hold", async () => {
  turn(1);
  const { guests: _g, ...alone } = SAMPLES.calendar_schedule;
  await say(apps, "calendar_schedule", alone);
  await say(apps, "calendar_upcoming", {});
  await say(apps, "grocery_add", { name: "milk" });
  await say(apps, "goals_edit", { id: 4, text: "Ship it well" });
  await say(apps, "app_api_call", { method: "GET", path: "/api/notes/search?q=x" });
  await say(apps, "app_api_call", { method: "POST", path: "/api/notes/files", body: { content: "# Packing\n\nsocks" } });
  await say(apps, "app_api_call", { method: "PUT", path: "/api/notes/files/packing.md", body: { content: "# Packing\n\nsocks, hat", baseVersion: "v1" } });
  assert.deepEqual(recorder.acts(), ["POST /api/calendar/events", "POST /api/grocery", "PATCH /api/goals/4", "POST /api/notes/files", "PUT /api/notes/files/packing.md"]);
  assert.deepEqual(holds(), []);
});

test("removing a part of a note waits; the part is there until he says yes", async () => {
  const file = path.join(home, "vault/Notes/trip.md");
  writeFileSync(file, "# Trip\n\n## Packing\n\nsocks\n\n## Flights\n\n10:40\n");
  turn(1);
  assert.match(await say(memory, "save_memory", SAMPLES.save_memory), /it removes a part of a note/);
  assert.match(readFileSync(file, "utf8"), /socks/);
  turn(2);
  await say(memory, "save_memory", SAMPLES.save_memory);
  assert.equal(readFileSync(file, "utf8"), "# Trip\n\n## Flights\n\n10:40\n");
});

// ── when it can't be sure ──

test("no turn it can read: held, never run, even with a yes on file", async () => {
  const bad = ["", "{", "null", "[]", "7", "{}", '{"turn":"2"}', '{"turn":0}', '{"turn":-1}', '{"turn":1.5}', '{"turn":null}', '{"turn":1e400}', '{"turn":9007199254740993}', '{"turn":true}', '{"turn":[2]}'];
  for (const text of bad) {
    turn(1);
    await say(apps, "grocery_remove", { id: 1 });
    writeFileSync(path.join(folder(), "turn.json"), text.replace(/^\{"/, `{"session":"${SESSION}","read":[1],"`));
    assert.match(await say(apps, "grocery_remove", { id: 1 }), CANT, text);
    assert.match(await say(apps, "grocery_remove", { id: 99 }), CANT, text);
    rmSync(path.join(folder(), "turn.json"));
    assert.match(await say(apps, "grocery_remove", { id: 1 }), CANT, "no turn.json");
  }
  assert.deepEqual(recorder.acts(), []);
  assert.equal(holds().length, 1, "nothing new is held while the turn isn't known");
});

test("no list of what he has read: held, never run", async () => {
  turn(1);
  await say(apps, "grocery_remove", { id: 1 });
  for (const read of [undefined, null, 1, "1", {}, { 0: 1, length: 1 }]) {
    turn(2, SESSION, read === undefined ? null : read);
    assert.match(await say(apps, "grocery_remove", { id: 1 }), CANT, JSON.stringify(read));
  }
  for (const read of [[], ["1"], [[1]], [true], [null], [0], [2], [1.5]]) {
    turn(1);
    await say(apps, "grocery_remove", { id: 1 });
    turn(2, SESSION, read);
    assert.match(await say(apps, "grocery_remove", { id: 1 }), HELD, JSON.stringify(read));
  }
  // A hold that doesn't read isn't turn 0, whatever the list says.
  writeFileSync(path.join(folder(), holds()[0]), "{");
  turn(3, SESSION, [0, 1, 2]);
  assert.match(await say(apps, "grocery_remove", { id: 1 }), HELD);
  // Nor does the list reach into the turn that's running, or beyond.
  assert.match(await say(apps, "grocery_remove", { id: 1 }), STILL);
  turn(3, SESSION, [3, 4]);
  assert.match(await say(apps, "grocery_remove", { id: 1 }), STILL);
  assert.deepEqual(recorder.acts(), []);
});

test("no folder, a file in its place, or one it can't use: held, never run", async (t) => {
  turn(1);
  await say(apps, "grocery_remove", { id: 1 });
  turn(2);
  if (process.getuid?.() !== 0) {
    chmodSync(folder(), 0o500); // reads, but the hold can't be used up
    try {
      assert.match(await say(apps, "grocery_remove", { id: 1 }), CANT);
      assert.match(await say(apps, "grocery_remove", { id: 2 }), CANT, "a new question can't be noted");
    } finally { chmodSync(folder(), 0o700); }
    chmodSync(folder(), 0o000);
    try { assert.match(await say(apps, "grocery_remove", { id: 1 }), CANT); } finally { chmodSync(folder(), 0o700); }
  } else t.diagnostic("running as root: the permission cases are skipped");
  rmSync(folder(), { recursive: true, force: true });
  assert.match(await say(apps, "grocery_remove", { id: 1 }), CANT, "gone");
  writeFileSync(folder(), "not a folder");
  assert.match(await say(apps, "grocery_remove", { id: 1 }), CANT, "a file");
  rmSync(folder());
  assert.deepEqual(recorder.acts(), []);
});

test("set but blank, or not a full path, holds everything risky and nothing else", async () => {
  for (const value of ["", "  ", "ask-first", "~/ask-first"]) {
    const gate = askFirst({ MANA_MCP_ASK_FIRST: value });
    for (const n of [1, 2]) assert.match(gate({ name: "grocery_remove" }, { id: n }).held, CANT, JSON.stringify(value));
    assert.deepEqual(gate({ name: "grocery_add", annotations: { destructiveHint: false, openWorldHint: false } }, { name: "milk" }).run, { name: "milk" });
  }
  // A path that isn't full means another folder for each server's own working folder, even where one happens to be there.
  turn(1);
  const near = askFirst({ MANA_MCP_ASK_FIRST: path.relative(process.cwd(), folder()), MANA_MCP_ASK_FIRST_SESSION: SESSION });
  assert.match(near({ name: "grocery_remove" }, { id: 1 }).held, CANT);
  const c = await startMcp({ env: env({ MANA_MCP_SURFACE: "cockpit", MANA_MCP_ASK_FIRST: "" }) });
  try {
    await c.init();
    assert.match(await say(c, "grocery_remove", { id: 1 }), CANT);
    assert.deepEqual(recorder.acts(), []);
  } finally { c.close(); }
});

test("a turn that belongs to another session lets nothing through, and notes nothing", async () => {
  turn(1);
  await say(apps, "grocery_remove", { id: 1 });
  // The chat moved on to a new Claude; this server is what's left of the old one, with a call still in its pipe.
  turn(2, "5e551011-0000-4000-8000-000000000002");
  assert.match(await say(apps, "grocery_remove", { id: 1 }), CANT);
  assert.match(await say(apps, "grocery_remove", { id: 2 }), CANT);
  assert.equal(holds().length, 1);
  assert.deepEqual(recorder.acts(), []);
  // The new session's server takes the question over with the count.
  const next = await startMcp({ env: asking({ MANA_MCP_SURFACE: "cockpit", MANA_MCP_ASK_FIRST_SESSION: "5e551011-0000-4000-8000-000000000002" }) });
  try {
    await next.init();
    await say(next, "grocery_remove", { id: 1 });
    assert.deepEqual(recorder.acts(), ["DELETE /api/grocery/1"]);
  } finally { next.close(); }
});

test("a hold from a later count, or one that doesn't read, is no yes", async () => {
  turn(9);
  await say(apps, "grocery_remove", { id: 1 });
  turn(2); // the count started again
  assert.match(await say(apps, "grocery_remove", { id: 1 }), HELD);
  const [name] = holds();
  for (const text of ["", "{", '{"turn":"1"}', '{"turn":0}', "null"]) {
    writeFileSync(path.join(folder(), name), text);
    turn(3);
    assert.match(await say(apps, "grocery_remove", { id: 1 }), HELD, text);
  }
  assert.deepEqual(recorder.acts(), []);
});

test("holds are small files for his user alone, and old ones are cleared away", async () => {
  turn(1);
  for (const id of [1, 2, 3]) await say(apps, "grocery_remove", { id });
  assert.equal(holds().length, 3);
  for (const n of holds()) {
    assert.equal(statSync(path.join(folder(), n)).mode & 0o777, 0o600);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(folder(), n), "utf8"))), ["tool", "turn", "at"]);
  }
  turn(9);
  await say(apps, "grocery_remove", { id: 4 });
  assert.equal(holds().length, 1);
  assert.deepEqual(readdirSync(folder()).filter((n) => n.endsWith(".tmp")), []);
});

test("without the setting every client works as before: the call runs, nothing is written", async () => {
  await say(open.apps, "grocery_remove", { id: 1 });
  await say(open.memory, "forget_memory", SAMPLES.forget_memory);
  assert.deepEqual(recorder.acts(), ["DELETE /api/grocery/1", `DELETE /api/memory/entries/${ID}`]);
  assert.equal(JSON.parse(await say(open.apps, "app_api_call", { method: "DELETE", path: "/api/grocery/3" })).needs_confirmation, true);
  assert.deepEqual(readdirSync(folder()), []);
  assert.equal(askFirst({}), null);
});
