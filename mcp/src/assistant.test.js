// node --test mcp/src/assistant.test.js
// MANA_MCP_CLIENT_KIND=assistant: how the instructions open for a chat
// assistant, whose only memory is Mana. Every other client reads what it always did.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startCockpit, startMcp } from "./test-harness.js";

const AGENT = "Mana is Alex's shared memory across agents. Core context below. Call start_session at the start of work: the rest of this, the brief for the app you're in and its handoffs, in one call. recall looks things up; save_memory saves. Before you finish, update_project_state.";
const ASSISTANT = "Mana is Alex's only memory, so don't keep one of your own. At the start of every conversation with him, call start_session before you answer: it tells you who he is and how to work with him. Look things up with recall instead of guessing. When he tells you something worth keeping about himself or his work, save it with save_memory and tell him in one line what you saved. Use update_project_state only if the conversation changed where a project stands.";
const TASKS = " His tasks are here too (the goals_ tools): when he says delete, hide the task.";
// Paragraphs as long as the real core context's, so this shows whether an opening is long enough to push one out.
const CORE = ["# Working with Alex", ...[611, 417, 320, 400, 295].map((length, i) => `Paragraph ${i + 1}. `.padEnd(length, "speak briefly "))].map((p) => p.trim()).join("\n\n");

let home, cockpit;
const state = { core: CORE, apps: [], inbox: [] };

before(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "mana-assistant-"));
  await mkdir(path.join(home, "vault/00_Core"), { recursive: true });
  await writeFile(path.join(home, "vault/00_Core/context.md"), CORE);
  cockpit = await startCockpit(state);
});
after(async () => { await cockpit?.close(); await rm(home, { recursive: true, force: true }); });

/** The instructions a client gets when it connects, by paragraph. */
async function instructions(env = {}) {
  const client = await startMcp({ env: { MANA_VAULT_ROOT: path.join(home, "vault"), MANA_COCKPIT_URL: cockpit.url, MANA_MCP_SURFACE: "", MANA_MCP_STANDBY: "", MANA_MCP_EXTRAS: "", MANA_MCP_CLIENT_KIND: "", ...env } });
  try {
    const text = (await client.init()).result.instructions;
    assert.ok(text.length <= 2040, `the instructions are ${text.length} characters`);
    return text.split("\n\n");
  } finally { client.close(); }
}

test("a chat assistant is told to open Mana in every conversation and what to save; the core context under it stays the same", async () => {
  const agent = await instructions();
  const assistant = await instructions({ MANA_MCP_CLIENT_KIND: "assistant" });
  assert.equal(agent[0], AGENT);
  assert.equal(assistant[0], ASSISTANT);
  assert.deepEqual(assistant.slice(1), agent.slice(1));
  assert.deepEqual(agent.slice(1).map((p) => p.slice(0, 12)), ["# Working wi", "Paragraph 1.", "Paragraph 2.", "Paragraph 3.", "(More in sta"]);
});

test("with his tasks on the connection it also says so, and that deleting one means hiding it", async () => {
  const agent = await instructions({ MANA_MCP_EXTRAS: "goals,usage,grocery" });
  const assistant = await instructions({ MANA_MCP_CLIENT_KIND: "assistant", MANA_MCP_EXTRAS: "goals,usage,grocery" });
  assert.equal(agent[0], AGENT, "an agent's opening doesn't change with its tools");
  assert.equal(assistant[0], ASSISTANT + TASKS);
  assert.deepEqual(assistant.slice(1), agent.slice(1));
  assert.equal((await instructions({ MANA_MCP_CLIENT_KIND: "assistant", MANA_MCP_EXTRAS: "usage,grocery" }))[0], ASSISTANT);
});

test("any other kind is an agent", async () => {
  for (const kind of ["agent", "Assistant", "1"]) assert.equal((await instructions({ MANA_MCP_CLIENT_KIND: kind }))[0], AGENT, kind);
});

test("with no core context to give, an assistant still hears when to open Mana", async () => {
  state.contextFails = true;
  try {
    assert.deepEqual(await instructions({ MANA_MCP_CLIENT_KIND: "assistant", MANA_VAULT_ROOT: path.join(home, "nothing-here") }), [ASSISTANT]);
  } finally { state.contextFails = false; }
});
