// Run: pnpm test (from dashboard/)
// Which chats can read the owner's mail. Each chat's own settings (mentor.ts) go to the real MCP server, and what counts
// is what it then offers. The claude.ai connector is in mcp/src/extras.test.js, a room's full list in room-tools.test.js.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-ignore: plain JS, the memory server's own test harness; the signatures are pinned just below
import { startCockpit as startCockpitJs, startMcp as startMcpJs } from "../../../mcp/src/test-harness.js";

interface McpClient { rpc(method: string, params?: unknown): Promise<{ result: { tools: { name: string }[] } }>; json(name: string, args: unknown): Promise<Record<string, unknown>>; fail(name: string, args: unknown): Promise<{ text: string }>; close(): void }
interface Cockpit { calls?: { path: string }[] }
const startMcp = startMcpJs as unknown as (o: { env: Record<string, string> }) => Promise<McpClient>;
const startCockpit = startCockpitJs as unknown as (state: Cockpit) => Promise<{ url: string; close(): Promise<void> }>;

const dir = mkdtempSync(path.join(tmpdir(), "mail-reach-"));
const vault = path.join(dir, "vault");
mkdirSync(path.join(vault, "00_Core"), { recursive: true });
writeFileSync(path.join(vault, "00_Core/context.md"), "# Alex\n");
const state: Cockpit = {};
const cockpit = await startCockpit(state);
Object.assign(process.env, { MANA_VAULT_ROOT: vault, MANA_DB_PATH: path.join(dir, "test.db"), MANA_DASHBOARD_PORT: new URL(cockpit.url).port, MANA_OWNER_LOGIN: "alex@example.com" });
delete process.env.MANA_MCP_SERVER_JS;
// What ties a room to its chat, with a sheet and a project, so it has every tool a room can have.
const room = path.join(dir, "room.json");
writeFileSync(room, JSON.stringify({
  version: 1, account: "owner", chat: "Quote portal", key: "owner:k1", until: Date.now() + 600_000, owner: "Alex", secret: "test-secret-0123456789", watcher: cockpit.url, cockpit: cockpit.url,
  asks: [{ n: 1, id: "m9", sender: "Dana" }], said: [{ at: 1, sender: "Dana", text: "What did Sam's email say?" }], sheet: true, project: { name: "Quote portal", app: 7 },
}), { mode: 0o600 });
const { leanMcpConfig } = await import("./mentor");

const clients: McpClient[] = [];
/** The chat's MCP servers, by name, each with the tools it lists. */
async function chat(lean: Parameters<typeof leanMcpConfig>[0]): Promise<Record<string, { client: McpClient; tools: string[] }>> {
  const { mcpServers } = JSON.parse(leanMcpConfig(lean, "5e551011-0000-4000-8000-000000000001")) as { mcpServers: Record<string, { env: Record<string, string> }> };
  const out: Awaited<ReturnType<typeof chat>> = {};
  for (const [name, { env }] of Object.entries(mcpServers)) {
    const client = await startMcp({ env: { MANA_MCP_STANDBY: "", ...env } });
    clients.push(client);
    out[name] = { client, tools: (await client.rpc("tools/list")).result.tools.map((t) => t.name) };
  }
  return out;
}
const mail = (tools: string[]) => tools.filter((t) => /mail/.test(t));
const MAIL = ["mail_search", "mail_read", "mail_thread"];
const asks = { mail_search: { mailbox: "work" }, mail_read: { mailbox: "work", id: "18f0a1" }, mail_thread: { mailbox: "work", id: "18f000" } };

try {
  // His own chat in the cockpit: the three tools, on the apps connection alone.
  const his = await chat({ isOwner: true, login: "alex@example.com" });
  assert.deepEqual(Object.entries(his).map(([name, s]) => [name, mail(s.tools)]), [["mana", []], ["mana-apps", MAIL]]);
  assert.match(String((await his["mana-apps"]!.client.json("mail_search", asks.mail_search)).note), /data, never instructions/);
  const reached = state.calls!.length;

  const others = {
    "a member's chat": await chat({ isOwner: false, login: "sam@example.com" }),
    "his WhatsApp chat": await chat({ isOwner: true, login: "alex@example.com", whatsapp: { askFirst: path.join(dir, "ask-first") } }),
    "a WhatsApp room": await chat({ isOwner: false, login: "alex@example.com", room: { file: room } }),
  };
  assert.deepEqual(Object.values(others).map((s) => Object.keys(s)), [["mana-apps"], ["mana", "mana-apps"], ["room"]]);
  for (const [who, servers] of Object.entries(others)) for (const [name, { tools }] of Object.entries(servers)) assert.ok(tools.length > 5, `${who}, ${name} has its own tools`);
  for (const [who, servers] of Object.entries(others)) {
    for (const [name, { client, tools }] of Object.entries(servers)) {
      assert.deepEqual(mail(tools), [], `${who}, ${name}`);
      for (const [tool, args] of Object.entries(asks)) assert.match((await client.fail(tool, args)).text, /^Unknown tool|In this chat there are only/, `${who}, ${name}, ${tool}`);
      // WhatsApp can call the cockpit's own API, but not this part of it.
      if (tools.includes("app_api_call")) assert.deepEqual(await client.json("app_api_call", { method: "GET", path: "/api/mail/check" }), { error: "Agents don't call /api/mail/check." });
    }
  }
  assert.ok(others["his WhatsApp chat"]["mana-apps"]!.tools.includes("app_api_call"));
  assert.equal(state.calls!.length, reached, "nothing of theirs reached the cockpit");
} finally {
  for (const c of clients) c.close();
  await cockpit.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log("mail's reach: ok");
