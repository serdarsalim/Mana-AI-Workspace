// node --test mcp/src/standby.test.js
// The MCP server in standby (MANA_MCP_STANDBY=1) against a small copy: reads
// come from the copy and say how old it is; every write is refused and leaves
// the copy untouched.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ageText, tokens } from "./standby.js";

const here = path.dirname(fileURLToPath(import.meta.url));
let home, vault, proc, buf = "", nextId = 1;
const waiting = new Map();

function rpc(method, params) {
  const id = nextId++;
  proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  return new Promise((resolve) => waiting.set(id, resolve));
}
const call = async (name, args = {}) => rpc("tools/call", { name, arguments: args });
const text = (r) => r.result?.content?.[0]?.text ?? "";

before(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "mana-standby-"));
  vault = path.join(home, "vault");
  for (const d of ["00_Core", "20_Projects", "30_Decisions", "10_Now", ".memory/facts"]) await mkdir(path.join(vault, d), { recursive: true });
  await writeFile(path.join(vault, "00_Core/context.md"), "# Working with Alex\n\nSpeak briefly.\n");
  await writeFile(path.join(vault, "20_Projects/pulse.md"), "# Pulse\n\nWorkdir: ~/my-portfolio/pulse\n\nPulse sends WhatsApp reminders through Convex and Resend.\n");
  await writeFile(path.join(vault, ".memory/facts/a.md"),
    '---\nid: "a"\nkind: "fact"\ndomain: "work"\nproject: "pulse"\nstatus: "active"\nvalid_to: null\nobserved_at: "2026-11-20T10:00:00.000Z"\nsource: "chat"\n---\nPulse deploys its Convex backend with npx convex deploy from the main branch.\n');
  await writeFile(path.join(vault, ".memory/facts/b.md"),
    '---\nid: "b"\nkind: "fact"\ndomain: "work"\nproject: "pulse"\nstatus: "superseded"\nvalid_to: "2026-01-01"\n---\nPulse deploys Convex by hand from the laptop.\n');
  await writeFile(path.join(home, "STANDBY.json"), JSON.stringify({ syncedAt: new Date(Date.now() - 20 * 60_000).toISOString(), prodHead: "abc123" }));
  await writeFile(path.join(home, "office.json"), JSON.stringify({ apps: [{ id: 1, name: "pulse", status: "active", path: "my-portfolio/pulse", docs: [] }, { id: 2, name: "old", status: "archived" }] }));
  await writeFile(path.join(home, "clients.json"), JSON.stringify({ clients: [{ id: 1, name: "Harbour Inn", legal_name: null, about: "A small hotel", address: null, contact: null, deal: null, signed: null, invoiced_by: null, paid: null, to_check: [], app_ids: [1], people: [] }] }));
  proc = spawn(process.execPath, [path.join(here, "server.js")], {
    // Its code sits in the copy too, without Mana's tools (scripts/standby/standby.rules).
    env: { ...process.env, MANA_MCP_STANDBY: "1", MANA_CODE_ROOT: vault, MANA_VAULT_ROOT: vault, MANA_PROPOSAL_DIR: path.join(home, "proposals"), MANA_COCKPIT_URL: "http://127.0.0.1:9" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  proc.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg); waiting.delete(msg.id);
    }
  });
});
after(async () => { proc?.kill(); await rm(home, { recursive: true, force: true }); });

test("age in words", () => {
  const now = Date.parse("2026-11-21T12:00:00Z");
  assert.equal(ageText("2026-11-21T11:45:00Z", now), "15 minutes old");
  assert.equal(ageText("2026-11-21T06:00:00Z", now), "6 hours old");
  assert.equal(ageText("2026-11-18T12:00:00Z", now), "3 days old");
  assert.equal(ageText(null, now), "of unknown age");
  assert.deepEqual(tokens("How does Pulse deploy?"), ["how", "does", "pulse", "deploy"]);
});

test("the handshake says it's the standby copy, and how old", async () => {
  const r = await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test" } });
  assert.match(r.result.instructions, /^STANDBY: Mana's server can't be reached/);
  assert.match(r.result.instructions, /20 minutes old/);
  assert.match(r.result.instructions, /Speak briefly/);
});

test("recall by keyword, current facts only", async () => {
  const t = text(await call("recall", { query: "how does pulse deploy convex" }));
  assert.match(t, /npx convex deploy/);
  assert.doesNotMatch(t, /by hand from the laptop/);
  assert.match(t, /read-only copy/);
});

test("session start, project context and the app directory come from the copy", async () => {
  const s = JSON.parse(text(await call("start_session", { app: "pulse" })));
  assert.match(s.standby, /^STANDBY: /);
  assert.match(s.core, /Speak briefly/);
  assert.doesNotMatch(s.core, /^STANDBY/, "the banner isn't repeated in the core");
  assert.equal(s.project.project, "pulse");
  assert.match(s.inbox.unavailable, /server, which is down/);
  const p = JSON.parse(text(await call("get_project_context", { project: "pulse" })));
  assert.equal(p.workdir, "~/my-portfolio/pulse");
  assert.equal(p.memory, "- Pulse deploys its Convex backend with npx convex deploy from the main branch. (chat; observed 2026-11-20)");
  assert.equal(s.project.memory, p.memory);
  assert.match(p.standby, /^STANDBY: .*20 minutes old/, "a brief on its own says it's the copy");
  assert.deepEqual(p.clients, [{ name: "Harbour Inn", about: "A small hotel" }], "who it's for comes from the copy too");
  assert.equal(JSON.parse(text(await call("get_project_context", { project: "harbour inn" }))).projects[0].name, "pulse");
  assert.equal(text(await call("get_project_context", { project: "library" })), 'No app or project called "library" in the directory. list_apps shows the apps.', "it can't tell about Mana's tools");
  const apps = text(await call("list_apps", { status: "active" }));
  assert.match(apps, /pulse/);
  assert.doesNotMatch(apps, /"old"/);
  assert.match(text(await call("read_memory", { path: "00_Core/context.md" })), /Speak briefly/);
});

test("every write is refused and the copy stays as it was", async () => {
  const before = (await readdir(vault, { recursive: true })).sort();
  for (const [name, args] of [
    ["save_memory", { kind: "context", text: "x" }], ["save_memory", { kind: "fact", text: "x", authorization: "yes" }],
    ["save_memory", { kind: "note", target: "20_Projects/pulse.md", text: "x" }], ["save_memory", { kind: "decision", text: "x", authorization: "yes" }],
    ["save_memory", { kind: "observation", text: "x", authorization: "yes" }], ["commit_memory_update", { proposalId: "x", authorization: "yes" }],
    ["revise_memory", { id: "0b6c1b9e-1111-4222-8333-944455556666", text: "x", authorization: "yes" }],
    ["forget_memory", { id: "0b6c1b9e-1111-4222-8333-944455556666", authorization: "yes" }],
    ["send_agent_message", { from: "a", to: "b", body: "c" }], ["check_messages", { to: "mana" }], ["mark_message_read", { ids: [1] }],
    ["post_notification", { title: "x" }], ["memory_status", {}], ["whatsapp_draft", { chat: "Automation Check", text: "x" }],
  ]) {
    const r = await call(name, args);
    assert.equal(r.result?.isError, true, name);
    assert.match(text(r), /read-only .* Nothing was written/, name);
  }
  assert.deepEqual((await readdir(vault, { recursive: true })).sort(), before);
});

test("the old names are gone here too", async () => {
  const r = await call("get_context", { query: "x" });
  assert.match(r.error?.message ?? "", /use recall/);
});
