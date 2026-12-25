// node --test mcp/src/extras.test.js
// MANA_MCP_EXTRAS: bundles of the cockpit's tools on the memory connection
// (extras.js), for a client that has no mana-cockpit connection. A bundle
// brings its own tools and nothing else, and without the variable nothing changes.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startCockpit, startMcp } from "./test-harness.js";
import { EXTRAS } from "./extras.js";

// Written out here too, so a tool is in a bundle only when somebody meant it to be.
const GOALS = ["goals_get", "goals_add_commitment", "goals_mark_done", "goals_add_kr", "goals_create", "goals_edit_commitment", "goals_park_commitment", "goals_unpark", "goals_hide_commitment", "goals_edit", "goals_edit_kr"];
const USAGE = ["usage_get"];
const GROCERY = ["grocery_list", "grocery_add", "grocery_mark_bought", "grocery_mark_used", "grocery_remove"];

let home, cockpit;
const clients = [];
const state = { core: "# Core", apps: [], inbox: [], commitments: [] };

before(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "mana-extras-"));
  await mkdir(path.join(home, "vault/00_Core"), { recursive: true });
  await writeFile(path.join(home, "vault/00_Core/context.md"), "# Core\n");
  await writeFile(path.join(home, "STANDBY.json"), JSON.stringify({ syncedAt: new Date().toISOString() }));
  cockpit = await startCockpit(state);
});
after(async () => { for (const c of clients) c.close(); await cockpit?.close(); await rm(home, { recursive: true, force: true }); });

/** A memory connection with these bundles, and its tools as listed. */
async function connect(extras, env = {}) {
  const client = await startMcp({ env: { MANA_VAULT_ROOT: path.join(home, "vault"), MANA_COCKPIT_URL: cockpit.url, MANA_MCP_SURFACE: "", MANA_MCP_STANDBY: "", MANA_MCP_EXTRAS: extras, ...env } });
  clients.push(client);
  await client.init();
  client.tools = (await client.rpc("tools/list")).result.tools;
  client.names = client.tools.map((t) => t.name);
  return client;
}

test("a bundle adds its own tools to the memory tools, and nothing else", async () => {
  const plain = await connect("");
  for (const [extras, added] of [["goals", GOALS], ["usage", USAGE], ["grocery", GROCERY], ["goals,usage,grocery", [...GOALS, ...USAGE, ...GROCERY]]]) {
    const client = await connect(extras);
    assert.deepEqual(client.tools.slice(0, plain.tools.length), plain.tools, `${extras}: the memory tools stay as they are`);
    assert.deepEqual(client.names.slice(plain.tools.length).sort(), [...added].sort(), extras);
    // Its descriptions send an agent only to tools it has here.
    for (const t of client.tools.slice(plain.tools.length)) {
      for (const word of JSON.stringify(t).match(/\b(?:goals|usage|grocery|calendar|mail|finance|people|apps?|character|publisher)_[a-z_]+\b/g) || []) assert.ok(client.names.includes(word), `${extras}: ${t.name} names ${word}`);
    }
  }
});

test("no bundle deletes a task, or opens finance, the calendar, mail, people or anything else of the cockpit", async () => {
  const all = await connect(Object.keys(EXTRAS).join(","));
  for (const name of all.names) assert.doesNotMatch(name, /^(finance|calendar|mail|people|apps?|character|publisher)_|^goals_delete_/);
  const since = state.calls.length;
  for (const name of ["mail_search", "mail_read", "mail_thread"]) assert.equal((await all.fail(name, { mailbox: "work", id: "18f0a1" })).text, `Unknown tool: ${name}. It's on the mana-cockpit connection.`);
  assert.equal(state.calls.length, since);
});

test("a name that isn't a bundle changes nothing", async () => {
  const plain = await connect("");
  for (const extras of ["finance", "mail", "mail_search", "constructor", "Goals", "goals_get", " , "]) assert.deepEqual((await connect(extras)).tools, plain.tools, JSON.stringify(extras));
  assert.deepEqual((await connect("nope, usage ,finance")).names, [...plain.names, ...USAGE]);
});

test("goals: an agent lists the week's tasks with ids, adds one, rewords it, marks it done and hides it", async () => {
  state.commitments = [{ id: 11, week: "2026-W52", title: "Call the bank", done: 0, hidden: 0, owner: "you" }];
  const client = await connect("goals");
  const week = async () => (await client.json("goals_get")).thisWeekCommitments.map((t) => [t.id, t.title, t.done]);
  assert.deepEqual(await week(), [[11, "Call the bank", false]]);
  const { id } = await client.json("goals_add_commitment", { text: "Send the invoice" });
  await client.json("goals_edit_commitment", { id, text: "Send the invoice to Sam" });
  assert.deepEqual(await week(), [[11, "Call the bank", false], [id, "Send the invoice to Sam", false]]);
  await client.json("goals_mark_done", { kind: "commit", id });
  assert.deepEqual(await week(), [[11, "Call the bank", false], [id, "Send the invoice to Sam", true]]);
  await client.json("goals_hide_commitment", { id: 11 });
  assert.deepEqual(await week(), [[id, "Send the invoice to Sam", true]]);
});

test("usage and grocery reach the cockpit too", async () => {
  const client = await connect("usage,grocery");
  const since = state.calls.length;
  assert.equal((await client.json("usage_get", { app: "quran" })).usage.listening.minutes, 25);
  assert.deepEqual((await client.json("grocery_list")).map((item) => item.name), ["milk"]);
  assert.deepEqual(state.calls.slice(since).map((c) => [c.method, c.path, c.query]), [["GET", "/api/usage", { app: "quran" }], ["GET", "/api/grocery", {}]]);
});

test("a tool that isn't here says where to go, and nothing reaches the cockpit", async () => {
  const goals = await connect("goals");
  const grocery = await connect("grocery");
  const since = state.calls.length;
  const says = async (client, name) => (await client.fail(name, { id: 11 })).text;
  for (const name of ["goals_delete_commitment", "delete_commitment"]) {
    assert.equal(await says(goals, name), `Unknown tool: ${name}. Deleting isn't offered on this connection. Use goals_hide_commitment: the task moves to Hidden, and Alex deletes it for good in Goals.`);
  }
  assert.equal(await says(goals, "get_goals"), "Unknown tool: get_goals. It's goals_get on this connection now.");
  // What the connection doesn't carry is where it always was.
  assert.equal(await says(goals, "finance_budget"), "Unknown tool: finance_budget. It's on the mana-cockpit connection.");
  assert.equal(await says(goals, "list_grocery"), "Unknown tool: list_grocery. It's grocery_list on the mana-cockpit connection now.");
  assert.equal(await says(grocery, "goals_delete_commitment"), "Unknown tool: goals_delete_commitment. It's on the mana-cockpit connection.");
  assert.equal(state.calls.length, since);
});

test("the ask-first gate and the name prefixes hold for a bundle too", async () => {
  state.commitments = [{ id: 11, week: "2026-W52", title: "Call the bank", done: 0, hidden: 0, owner: "you" }];
  const folder = path.join(home, "ask-first");
  const session = "5e551011-0000-4000-8000-000000000001";
  await mkdir(folder);
  await writeFile(path.join(folder, "turn.json"), JSON.stringify({ turn: 1, session, read: [] }));
  const asking = await connect("goals,grocery", { MANA_MCP_ASK_FIRST: folder, MANA_MCP_ASK_FIRST_SESSION: session });
  const since = state.calls.length;
  assert.match((await asking.call("grocery_remove", { id: 1 })).result.content[0].text, /^Not done yet: /);
  assert.equal(state.calls.length, since, "the item is still on the list");
  assert.equal((await asking.json("goals_hide_commitment", { id: 11 })).hidden, true, "a hidden task can be put back, so hiding doesn't wait");
  assert.deepEqual((await connect("goals,grocery", { MANA_MCP_TOOL_PREFIXES: "grocery_" })).names, GROCERY);
});

test("only the memory connection takes bundles, and in standby they're refused like every other app tool", async () => {
  const cockpitTools = (await connect("", { MANA_MCP_SURFACE: "cockpit" })).tools;
  assert.deepEqual((await connect("goals", { MANA_MCP_SURFACE: "cockpit" })).tools, cockpitTools);
  const standby = await connect("goals", { MANA_MCP_STANDBY: "1" });
  const since = state.calls.length;
  assert.match((await standby.fail("goals_get")).text, /read-only .* Nothing was written/);
  assert.equal(state.calls.length, since);
});
