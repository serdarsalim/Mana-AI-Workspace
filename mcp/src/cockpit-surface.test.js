// node --test mcp/src/cockpit-surface.test.js
// The opt-in connection (mana-cockpit, MANA_MCP_SURFACE=cockpit): goals,
// calendar, grocery, finance, people, directory edits, the office character
// and Publisher, each labelled; memory tools stay on the memory connection.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startCockpit, startMcp, TEST_OWNER } from "./test-harness.js";

let home, cockpit, client, standby, member;
const state = { core: "# Core", apps: [], inbox: [] };

before(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "mana-cockpit-"));
  await mkdir(path.join(home, "vault/00_Core"), { recursive: true });
  await writeFile(path.join(home, "vault/00_Core/context.md"), "# Core\n");
  await writeFile(path.join(home, "STANDBY.json"), JSON.stringify({ syncedAt: new Date().toISOString() }));
  cockpit = await startCockpit(state);
  const env = { MANA_VAULT_ROOT: path.join(home, "vault"), MANA_COCKPIT_URL: cockpit.url, MANA_MCP_SURFACE: "cockpit" };
  client = await startMcp({ env: { ...env, MANA_MCP_STANDBY: "" } });
  standby = await startMcp({ env: { ...env, MANA_MCP_STANDBY: "1" } });
  // A member's chat: acts as them, and only their tools.
  member = await startMcp({ env: { ...env, MANA_MCP_STANDBY: "", MANA_ACT_AS_LOGIN: "sam@example.com", MANA_MCP_TOOL_PREFIXES: "goals_,grocery_,finance_,people_" } });
});
after(async () => { client?.close(); standby?.close(); member?.close(); await cockpit?.close(); await rm(home, { recursive: true, force: true }); });

test("its own name and a short note on what's where", async () => {
  const r = await client.init();
  assert.equal(r.result.serverInfo.name, "mana-cockpit");
  assert.ok(r.result.instructions.length < 400);
  assert.match(r.result.instructions, /mana connection/);
  assert.deepEqual((await client.rpc("prompts/list")).result.prompts, []);
  assert.deepEqual((await client.rpc("resources/list")).result.resources, []);
});

test("57 tools, grouped by name, every one labelled, deletes marked", async () => {
  const { tools } = (await client.rpc("tools/list")).result;
  assert.equal(tools.length, 57);
  for (const t of tools) {
    assert.match(t.name, /^(goals|calendar|grocery|apps|finance|people|character|publisher|usage|app)_/);
    assert.equal(typeof t.annotations?.readOnlyHint, "boolean", `${t.name} has no readOnlyHint`);
  }
  const destructive = tools.filter((t) => t.annotations.destructiveHint).map((t) => t.name).sort();
  assert.deepEqual(destructive, ["app_api_call", "app_click", "apps_remove", "calendar_cancel", "calendar_move", "character_consolidate", "finance_remove_transaction", "goals_delete_commitment", "grocery_remove"]);
  const readOnly = tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name).sort();
  assert.deepEqual(readOnly, ["app_api_list", "app_look", "calendar_upcoming", "character_self", "finance_budget", "finance_networth", "goals_get", "grocery_list", "people_get", "people_list", "publisher_get_draft", "publisher_list_topics", "usage_get"]);
});

test("descriptions name the owner from the owner config", async () => {
  const { tools } = (await client.rpc("tools/list")).result;
  const describe = (name) => tools.find((t) => t.name === name).description;
  assert.match(describe("goals_get"), /^Alex's goals snapshot/);
  assert.match(describe("grocery_list"), /Shared by Alex's household: everyone sees and edits the same items\.$/);
  assert.match(describe("app_open"), /^Open a screen in Mana for Alex,/);
  assert.match(describe("calendar_schedule"), /Times are his clock \(Pacific\/Auckland\)/);
});

test("a tool runs against the cockpit; memory tools point to the memory connection", async () => {
  const r = (await client.call("grocery_list")).result;
  assert.deepEqual(JSON.parse(r.content[0].text), [{ id: 1, name: "milk", status: "needed" }]);
  const dated = (await client.call("grocery_list", { includeLastEdited: true })).result;
  assert.deepEqual(JSON.parse(dated.content[0].text), {
    items: [{ id: 1, name: "milk", status: "needed" }],
    lastEditedAt: "2026-12-22T06:00:00.000Z",
  });
  const recall = await client.call("recall", { query: "x" });
  assert.match(recall.error.message, /It's on the mana connection/);
  assert.match((await client.call("get_goals")).error.message, /goals_get on the mana-cockpit connection/);
  assert.match((await client.call("capture_memory")).error.message, /save_memory \(kind context\) on the mana connection/);
});

test("in standby every cockpit tool is refused, and nothing reaches the cockpit", async () => {
  await standby.init();
  const before = state.calls.length;
  for (const name of ["goals_get", "grocery_list", "publisher_create_draft", "character_self"]) {
    const r = await standby.call(name, {});
    assert.equal(r.result?.isError, true, name);
    assert.match(r.result.content[0].text, /read-only .* Nothing was written/, name);
  }
  assert.equal(state.calls.length, before);
});

test("a member's chat sees only their tools, and every call acts as them", async () => {
  await member.init();
  const { tools } = (await member.rpc("tools/list")).result;
  assert.ok(tools.length > 0);
  for (const t of tools) assert.match(t.name, /^(goals|grocery|finance|people)_/);
  const refused = await member.call("publisher_get_draft", { id: 1 });
  assert.ok(refused.error || refused.result?.isError, "an owner tool is not there for a member");
  const before = state.calls.length;
  await member.call("grocery_list", {});
  const sent = state.calls.slice(before);
  assert.ok(sent.length > 0);
  for (const c of sent) assert.equal(c.login, "sam@example.com");
  // The owner's connection sends no identity: the cockpit treats its own machine
  // as the owner, once the owner file's cockpit token proves it's the memory server.
  const ownerBefore = state.calls.length;
  await client.call("grocery_list", {});
  const owners = state.calls.slice(ownerBefore);
  assert.ok(owners.length > 0);
  for (const c of owners) assert.deepEqual([c.login, c.token], [undefined, TEST_OWNER.MANA_COCKPIT_TOKEN]);
});
