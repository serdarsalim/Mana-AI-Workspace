// Run: pnpm test (from dashboard/)
// The memory server's HTTPS address: who gets in, and what each caller gets (~/.config/mana/mcp-access.json).
// The second half goes through the real endpoint, with a real worker per request, against a fake cockpit.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { cloudflareMcp, mcpAccess, type McpAccess } from "./cf-mcp";
// @ts-ignore: plain JS shared with the MCP (no types); the signatures are pinned just below
import { EXTRAS as extrasJs } from "../../../mcp/src/extras.js";
// @ts-ignore: plain JS, the memory server's own test harness; the signatures are pinned just below
import { startCockpit as startCockpitJs, startMcp as startMcpJs, TEST_OWNER as testOwnerJs } from "../../../mcp/src/test-harness.js";

const EXTRAS: Record<string, string[]> = extrasJs;
const TEST_OWNER: Record<string, string> = testOwnerJs;
interface Cockpit { calls?: { path: string; body?: Record<string, unknown> }[]; [data: string]: unknown }
const startCockpit: (state: Cockpit) => Promise<{ url: string; close: () => Promise<void> }> = startCockpitJs;
interface Rpc { result: any; error?: { message: string } }
const startMcp: (opts: { env: Record<string, string> }) => Promise<{ rpc: (method: string) => Promise<Rpc>; init: () => Promise<Rpc>; close: () => void }> = startMcpJs;

const AUD = "a".repeat(64);
const PORTAL = "0a1b2c.access", CODEX = "3d4e5f.access", STRANGER = "99aabb.access";
const ALL = Object.keys(EXTRAS);

// ── The settings file ─────────────────────────────────────────────────────
let warned: string[] = [];
const read = (file: unknown): McpAccess | null => { warned = []; return mcpAccess(file, (line) => warned.push(line)); };
/** One caller's settings, out of a file that lets the portal and Codex in. */
const settings = (entry: unknown, id = PORTAL) => {
  const access = read({ aud: AUD, clientIds: [PORTAL, CODEX], clients: { [id]: entry } });
  assert.deepEqual(access?.clientIds, [PORTAL, CODEX], "settings never change who gets in");
  for (const line of warned) assert.doesNotMatch(line, /0a1b2c|3d4e5f|99aabb|aaaa|\n/, "a warning is one line and names no id");
  return access!.callers.get(id) ?? null;
};

// Who gets in is the list, or the single id. No clients is fine.
assert.deepEqual(read({ aud: AUD, clientIds: [PORTAL, CODEX] }), { aud: AUD, clientIds: [PORTAL, CODEX], callers: new Map() });
assert.deepEqual(read({ aud: AUD, clientId: CODEX }), { aud: AUD, clientIds: [CODEX], callers: new Map() });
assert.deepEqual(read({ aud: AUD, clientId: CODEX, clients: { [CODEX]: { extras: ["usage"] } } })?.callers.get(CODEX), { name: "codex", kind: "", extras: ["usage"] });
assert.deepEqual(warned, []);
for (const file of [null, "x", [], {}, { aud: AUD }, { aud: AUD, clientIds: [] }, { aud: AUD, clientIds: [PORTAL, 7] }, { aud: AUD, clientIds: [PORTAL, "nope"] }, { aud: "short", clientId: CODEX }, { clientId: CODEX }]) {
  assert.equal(read(file), null, JSON.stringify(file));
}

// Settings that can be read, whole or in part.
assert.deepEqual(settings({ name: "connector", kind: "assistant", extras: ["goals", "usage", "grocery"] }), { name: "connector", kind: "assistant", extras: ["goals", "usage", "grocery"] });
assert.deepEqual(settings({}), { name: "codex", kind: "", extras: [] }, "what's left out is what a caller without settings gets");
assert.deepEqual(settings({ name: " My phone " }), { name: "My phone", kind: "", extras: [] });
assert.deepEqual(settings({ extras: ["grocery", "goals", "goals"] }), { name: "codex", kind: "", extras: ["goals", "grocery"] });
assert.deepEqual(warned, []);

// A bundle Mana doesn't have is dropped and the rest stays.
assert.deepEqual(settings({ name: "connector", extras: ["goals", "finance", "goals_delete_commitment", 7, null] }), { name: "connector", kind: "", extras: ["goals"] });
assert.deepEqual(warned, [`[mcp] Dropped 4 of a caller's extras: the bundles are ${ALL.join(", ")}`]);

// An entry that can't be read is ignored whole, with one warning.
for (const entry of [null, "goals", ["goals"], { name: "" }, { name: 7 }, { name: "x".repeat(41) }, { name: "a\nb" }, { name: "a:b" }, { name: "mana-chat" }, { kind: "Assistant" }, { kind: true }, { extras: "goals" }, { extras: { goals: true } }]) {
  assert.equal(settings(entry), null, JSON.stringify(entry));
  assert.equal(warned.length, 1, JSON.stringify(entry));
}
// One bad entry leaves the others alone, and settings for an id that isn't let in are ignored.
const mixed = read({ aud: AUD, clientIds: [PORTAL, CODEX], clients: { [CODEX]: { name: 7 }, [PORTAL]: { extras: ["goals"] }, [STRANGER]: { extras: ["goals"] } } });
assert.deepEqual([...mixed!.callers], [[PORTAL, { name: "codex", kind: "", extras: ["goals"] }]]);
assert.equal(warned.length, 2);
assert.equal(settings({ extras: ["goals"] }, STRANGER), null);
for (const clients of [null, [], "x"]) {
  assert.deepEqual(read({ aud: AUD, clientIds: [PORTAL], clients }), { aud: AUD, clientIds: [PORTAL], callers: new Map() });
  assert.equal(warned.length, 1);
}

// ── Through the endpoint ──────────────────────────────────────────────────
const ISS = "https://mana-test.cloudflareaccess.com";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const forged = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** What Cloudflare Access signs for a service token. */
function assertion(id: string, key: KeyObject = privateKey): string {
  const body = `${b64({ alg: "RS256", kid: "k1", typ: "JWT" })}.${b64({ aud: [AUD], iss: ISS, exp: Math.floor(Date.now() / 1000) + 3600, type: "app", sub: "", common_name: id })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
}

const realFetch = globalThis.fetch, realEnv = { ...process.env }, realWarn = console.warn;
const home = mkdtempSync(path.join(os.tmpdir(), "mana-cf-mcp-"));
const vault = path.join(home, "vault"), configFile = path.join(home, ".config/mana/mcp-access.json");
mkdirSync(path.join(vault, "00_Core"), { recursive: true });
mkdirSync(path.dirname(configFile), { recursive: true });
writeFileSync(path.join(vault, "00_Core/context.md"), "# Working with Alex\n");
const state: Cockpit = {
  core: "# Working with Alex\n\nSpeak briefly.", apps: [], inbox: [],
  commitments: [{ id: 11, week: "2026-W52", title: "Call the bank", done: 0, hidden: 0, owner: "you" }],
};
const cockpit = await startCockpit(state);
let door = null as http.Server | null;
try {
  const env = { ...TEST_OWNER, HOME: home, WA_HOME: path.join(home, "no-whatsapp"), MANA_PROPOSAL_DIR: path.join(home, "proposals"), MANA_PORTFOLIO_HOME: home };
  // The cockpit's own environment asks for everything here. A caller still gets only what the file gives it.
  Object.assign(process.env, env, { MANA_MCP_EXTRAS: "goals,usage,grocery", MANA_MCP_CLIENT_KIND: "assistant", MANA_MCP_CLIENT_NAME: "mana-chat" });
  globalThis.fetch = (async (url: string, init?: RequestInit) => url === `${ISS}/cdn-cgi/access/certs`
    ? new Response(JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1" }] }))
    : realFetch(url, init)) as typeof fetch;

  /** The endpoint's log: one line per call. */
  const logged: string[] = [];
  /** The lines since the last look, without the time each call took. */
  const lines = () => logged.splice(0).map((line) => { assert.match(line, /^\[mcp\] [^\n]*, \d+ms$/); return line.replace(/, \d+ms$/, ""); });
  /** Opens the endpoint on what the settings file says now, as a cockpit start does. */
  const open = async (file?: string) => {
    door?.close();
    if (file === undefined) rmSync(configFile, { force: true }); else writeFileSync(configFile, file);
    warned = [];
    console.warn = (line: string) => { warned.push(line); };
    const mcp = cloudflareMcp("mana-test", vault, Number(new URL(cockpit.url).port), (line) => logged.push(line));
    console.warn = realWarn;
    door = http.createServer((req, res) => void mcp(req, res));
    await new Promise<void>((resolve) => door!.listen(0, "127.0.0.1", resolve));
  };
  const post = (jwt: string | null, method: string, params: unknown = {}) => realFetch(`http://127.0.0.1:${(door!.address() as AddressInfo).port}/mcp`, {
    method: "POST", headers: { "content-type": "application/json", ...(jwt ? { "cf-access-jwt-assertion": jwt } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const rpc = async (id: string, method: string, params?: unknown): Promise<Rpc> => {
    const res = await post(assertion(id), method, params);
    assert.equal(res.status, 200, `${id} ${method}`);
    return (await res.json()) as Rpc;
  };
  const ask = async (id: string, method: string, params?: unknown) => (await rpc(id, method, params)).result;
  /** A tool's JSON answer. */
  const json = async (id: string, name: string, args: unknown = {}): Promise<any> => {
    const { result, error } = await rpc(id, "tools/call", { name, arguments: args });
    const text: string = error?.message ?? result.content[0].text;
    assert.ok(!error && !result.isError, `${name}: ${text}`);
    return JSON.parse(text);
  };

  await open(JSON.stringify({
    aud: AUD, clientIds: [CODEX, PORTAL],
    clients: { [PORTAL]: { name: "connector", kind: "assistant", extras: ALL }, [STRANGER]: { name: "connector", extras: ALL } },
  }));
  assert.equal(warned.length, 1, "the settings of an id that isn't let in");

  // Only an id in the list gets in, with Access's own signature.
  for (const [who, jwt] of [["no token", null], ["an id that only has settings", assertion(STRANGER)], ["an unknown id", assertion("ffffff.access")], ["a forged token", assertion(PORTAL, forged)]] as const) {
    assert.equal((await post(jwt, "tools/list")).status, 403, who);
  }
  assert.deepEqual(lines(), Array(4).fill("[mcp] nobody, protocol unnamed: 403"), "a call that doesn't get in is logged without a name");

  // Codex has no settings: it gets the memory connection as it is anywhere else, tools and instructions.
  const memory = await startMcp({ env: { ...env, MANA_VAULT_ROOT: vault, MANA_COCKPIT_URL: cockpit.url, MANA_MCP_SURFACE: "", MANA_MCP_STANDBY: "", MANA_MCP_EXTRAS: "", MANA_MCP_CLIENT_KIND: "", MANA_MCP_CLIENT_NAME: "" } });
  const plainTools = (await memory.rpc("tools/list")).result.tools as { name: string }[];
  const plainText = (await memory.init()).result.instructions as string;
  memory.close();
  assert.match(plainText, /^Mana is Alex's shared memory across agents\./);
  assert.deepEqual((await ask(CODEX, "tools/list")).tools, plainTools);
  assert.equal((await ask(CODEX, "initialize")).instructions, plainText);
  assert.match((await rpc(CODEX, "tools/call", { name: "goals_get", arguments: {} })).error!.message, /mana-cockpit/);

  // The connector has its bundles on top, and a chat assistant's instructions.
  const names = ((await ask(PORTAL, "tools/list")).tools as { name: string }[]).map((t) => t.name);
  assert.deepEqual([...names].sort(), [...plainTools.map((t) => t.name), ...Object.values(EXTRAS).flat()].sort());
  assert.deepEqual(lines().slice(-1), [`[mcp] connector tools/list, protocol unnamed: 200 ${names.length} tools`], "the log says how many tools the caller was handed");
  const hello = (await ask(PORTAL, "initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "portal" } })).instructions as string;
  assert.match(hello, /^Mana is Alex's only memory, .*call start_session before you answer.* when he says delete, hide the task\.\n\n# Working with Alex/);

  // It lists the week's tasks with their ids, adds one, rewords it and marks it done.
  const tasks = async () => (await json(PORTAL, "goals_get")).thisWeekCommitments.map((t: { id: number; title: string; done: boolean }) => [t.id, t.title, t.done]);
  assert.deepEqual(await tasks(), [[11, "Call the bank", false]]);
  const { id } = await json(PORTAL, "goals_add_commitment", { text: "Send the invoice" });
  await json(PORTAL, "goals_edit_commitment", { id, text: "Send the invoice to Sam" });
  await json(PORTAL, "goals_mark_done", { kind: "commit", id });
  assert.deepEqual(await tasks(), [[11, "Call the bank", false], [id, "Send the invoice to Sam", true]]);

  // Every call left one line: who, what and how it ended. No id, no argument.
  const week = lines();
  assert.equal(week[0], "[mcp] connector initialize, protocol unnamed: 200");
  assert.equal(week[2], "[mcp] connector tools/call goals_add_commitment, protocol unnamed: 200");
  for (const line of week) assert.doesNotMatch(line, /0a1b2c|3d4e5f|invoice|Sam/);
  await rpc(CODEX, "tools/call", { name: "goals_get", arguments: {} });
  await rpc(PORTAL, "tools/call", { name: "goals_get\n[mcp] forged", arguments: {} });
  assert.deepEqual(lines(), ["[mcp] codex tools/call goals_get, protocol unnamed: 200 rpc error", "[mcp] connector tools/call ?, protocol unnamed: 200 rpc error"]);
  // A protocol version the endpoint doesn't speak is refused, and the line names it.
  const newer = await realFetch(`http://127.0.0.1:${(door!.address() as AddressInfo).port}/mcp`, {
    method: "POST", headers: { "content-type": "application/json", "cf-access-jwt-assertion": assertion(PORTAL), "mcp-protocol-version": "2026-07-28" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(newer.status, 400);
  assert.deepEqual(lines(), ["[mcp] connector, protocol 2026-07-28: 400 unsupported protocol"]);

  // What each of them saves carries its own name.
  for (const [who, name] of [[PORTAL, "connector"], [CODEX, "codex"]] as const) {
    await json(who, "save_memory", { kind: "fact", text: `Alex met ${name} today.`, authorization: "he said so", source: "a test" });
    assert.equal(state.calls!.filter((c) => c.body?.writerAgent).at(-1)?.body?.writerAgent, name);
  }

  // No file, or one that can't be read, lets nobody in. Only the second is worth a warning.
  await open();
  assert.deepEqual([warned.length, (await post(assertion(PORTAL), "tools/list")).status], [0, 403]);
  for (const file of ["{", JSON.stringify({ aud: AUD, clientIds: [PORTAL, "typo"], clients: { [PORTAL]: { extras: ["goals"] } } })]) {
    await open(file);
    assert.deepEqual([warned, (await post(assertion(PORTAL), "tools/list")).status], [["[mcp] Invalid Access configuration"], 403]);
  }
} finally {
  console.warn = realWarn;
  globalThis.fetch = realFetch;
  for (const key of Object.keys(process.env)) if (!(key in realEnv)) delete process.env[key];
  Object.assign(process.env, realEnv);
  door?.close();
  await cockpit.close();
  rmSync(home, { recursive: true, force: true });
}

console.log("cf-mcp tests passed");
