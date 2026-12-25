import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
// @ts-ignore: plain JS shared with the MCP (no types); the signatures are pinned just below
import { EXTRAS as extrasJs, knownExtras as knownExtrasJs } from "../../../mcp/src/extras.js";
import { AccessVerifier } from "./cf-access";
import { manaPaths } from "./paths";

const EXTRAS: Record<string, string[]> = extrasJs;
const knownExtras: (names: unknown[]) => string[] = knownExtrasJs;

export const MCP_PATH = "/mcp";
const MAX_BODY = 256 * 1024;
const PROTOCOLS = new Set(["2025-11-25", "2025-06-18", "2025-03-26"]);

/** What a caller gets: the name on what it saves, a chat assistant's instructions or an agent's (""), and the tool
 * bundles it has on top of the memory tools (mcp/src/extras.js). */
export interface McpCaller { name: string; kind: "" | "assistant"; extras: string[] }
export interface McpAccess { aud: string; clientIds: string[]; callers: Map<string, McpCaller> }

/** A caller with no settings of its own. */
const PLAIN: McpCaller = { name: "codex", kind: "", extras: [] };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function readCaller(entry: unknown, warn: (line: string) => void): McpCaller | null {
  const { name = PLAIN.name, kind = PLAIN.kind, extras = PLAIN.extras } = isObject(entry) ? entry : {};
  const label = typeof name === "string" ? name.trim() : "";
  const ignored = (why: string) => { warn(`[mcp] Ignored a caller's settings: ${why}`); return null; };
  if (!isObject(entry)) return ignored("they aren't an object");
  // mana-chat is Mana's own chat, which the memory server answers differently.
  if (!/^[A-Za-z0-9 _-]{1,40}$/.test(label) || label === "mana-chat") return ignored("name takes 1 to 40 letters, digits, spaces, _ and -, and can't be mana-chat");
  if (kind !== "" && kind !== "assistant") return ignored('kind is "assistant" or left out');
  if (!Array.isArray(extras)) return ignored("extras isn't a list");
  const bundles = knownExtras(extras);
  const unknown = extras.filter((bundle) => !bundles.includes(bundle)).length;
  if (unknown) warn(`[mcp] Dropped ${unknown} of a caller's extras: the bundles are ${Object.keys(EXTRAS).join(", ")}`);
  return { name: label, kind, extras: bundles };
}

/**
 * The parsed ~/.config/mana/mcp-access.json, or null when it can't let anyone in.
 *
 * clientIds are the Access service tokens let in (Codex, the MCP portal behind the Claude and ChatGPT connectors).
 * clientId, one token, is read too. clients holds settings for a caller, by its client id:
 *   { "<id>.access": { "name": "connector", "kind": "assistant", "extras": ["goals"] } }
 * Settings never let anyone in, and never keep anyone out: an entry that can't be read is ignored with a warning
 * that prints no id, and its caller gets what a caller without settings gets.
 */
export function mcpAccess(file: unknown, warn: (line: string) => void = (line) => console.warn(line)): McpAccess | null {
  if (!isObject(file)) return null;
  const { aud, clientId, clientIds, clients } = file;
  const ids: unknown[] = Array.isArray(clientIds) ? clientIds : [clientId];
  if (typeof aud !== "string" || !/^[a-f0-9]{64}$/i.test(aud) || ids.length === 0 ||
      !ids.every((id) => typeof id === "string" && /^[a-f0-9]+\.access$/i.test(id))) return null;
  const callers = new Map<string, McpCaller>();
  if (clients !== undefined && !isObject(clients)) warn("[mcp] Ignored clients: it isn't an object of settings by client id");
  for (const [id, entry] of Object.entries(isObject(clients) ? clients : {})) {
    if (!ids.includes(id)) { warn("[mcp] Ignored settings for a client id that isn't in clientIds"); continue; }
    const caller = readCaller(entry, warn);
    if (caller) callers.set(id, caller);
  }
  return { aud, clientIds: ids as string[], callers };
}

function config(): McpAccess | null {
  try {
    const access = mcpAccess(JSON.parse(readFileSync(join(homedir(), ".config/mana/mcp-access.json"), "utf8")));
    if (access) return access;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  }
  console.warn("[mcp] Invalid Access configuration");
  return null;
}

function reply(res: ServerResponse, status: number, body?: unknown): void {
  if (res.destroyed) return;
  if (body === undefined) res.writeHead(status).end();
  else res.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
}

function workspace(req: IncomingMessage): string {
  try {
    const header = req.headers["x-mana-workspace"];
    if (typeof header === "string" && header.length <= 2048) {
      const dir = decodeURIComponent(header);
      if (dir.startsWith("/") && !/[\x00-\x1f\x7f]/.test(dir)) return dir;
    }
  } catch { /* The caller can still provide the app in start_session. */ }
  return "";
}

/** A header or request field, fit for one log line: a short plain word, "?" for anything else, "" when absent. */
const word = (value: unknown): string => value === undefined ? "" : typeof value === "string" && /^[\w./-]{1,64}$/.test(value) ? value : "?";

/** How a worker's answer ended, for the log: the tools it listed, or that it carried an error. */
function outcome(method: string, answer: unknown): string {
  if (!isObject(answer)) return "";
  if (answer.error !== undefined) return "rpc error";
  const result = isObject(answer.result) ? answer.result : {};
  if (method === "tools/list" && Array.isArray(result.tools)) return `${result.tools.length} tools`;
  return result.isError === true ? "tool error" : "";
}

// One stdio worker per stateless request. The memory tools share the existing
// implementation. HTTP has no reverse requests, so writes that need a user
// decision follow Mana's existing proposal flow.
//
// Every call leaves one line in the cockpit's log: the caller's name, the method
// (and the tool), the protocol version it named, the status and what came back.
// A portal in front keeps its own copy of the tool list, so this line is the only
// record of what Mana itself was asked and what it answered. No ids, no arguments.
export function cloudflareMcp(team: string, vaultRoot: string, port: number, log: (line: string) => void = (line) => console.log(line)) {
  const service = config();
  const verifier = service ? new AccessVerifier({ team, aud: service.aud }) : null;
  // The memory server is code: it runs from the code root, against the vault.
  const server = join(manaPaths().code, "mcp/src/server.js");
  // Who is calling: the first token in clientIds that the signed assertion belongs to.
  const callerOf = async (jwt: unknown): Promise<McpCaller | null> => {
    if (!verifier || !service || typeof jwt !== "string") return null;
    for (const id of service.clientIds) if (await verifier.verifyService(jwt, id)) return service.callers.get(id) ?? PLAIN;
    return null;
  };
  let active = 0;
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const started = Date.now();
    const protocol = req.headers["mcp-protocol-version"];
    let who = "nobody", what = "";
    const end = (status: number, body?: unknown, note = ""): void => {
      log(`[mcp] ${who}${what && " " + what}, protocol ${word(protocol) || "unnamed"}: ${status}${note && " " + note}, ${Date.now() - started}ms`);
      reply(res, status, body);
    };
    res.setHeader("cache-control", "no-store");
    const caller = await callerOf(req.headers["cf-access-jwt-assertion"]);
    if (!caller) return end(403, { error: "Mana MCP service authentication required" });
    who = caller.name;
    if (req.headers.origin !== undefined) return end(403, { error: "Browser origins are unsupported" });
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      what = word(req.method);
      return end(405);
    }
    if (protocol !== undefined && (typeof protocol !== "string" || !PROTOCOLS.has(protocol))) {
      return end(400, { error: "Unsupported MCP protocol version" }, "unsupported protocol");
    }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return end(415);
    const raw: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > MAX_BODY) return end(413);
        raw.push(chunk);
      }
    } catch { return end(400); }

    let message;
    try { message = JSON.parse(Buffer.concat(raw).toString("utf8")); }
    catch { return end(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, "parse error"); }
    if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string" ||
        (message.id !== undefined && typeof message.id !== "string" && typeof message.id !== "number")) {
      return end(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }, "invalid request");
    }
    const method: string = message.method;
    what = word(method) + (method === "tools/call" ? " " + (word(message.params?.name) || "?") : "");
    if (message.id === undefined) return end(202);
    if (active >= 8) return end(503, { error: "Mana MCP is busy" }, "busy");
    if (method === "initialize") {
      const offered = message.params?.protocolVersion;
      message.params = {
        protocolVersion: PROTOCOLS.has(offered) ? offered : "2025-11-25",
        clientInfo: { name: caller.name },
        capabilities: {},
      };
    }
    active++;
    const child = execFile(process.execPath, [server], {
      cwd: vaultRoot,
      env: {
        ...process.env,
        MANA_VAULT_ROOT: vaultRoot,
        MANA_COCKPIT_URL: `http://127.0.0.1:${port}`,
        MANA_MCP_SURFACE: "memory",
        MANA_MCP_STANDBY: "0",
        // Set for every caller, so nothing in the cockpit's own environment can add tools to one.
        MANA_MCP_CLIENT_NAME: caller.name,
        MANA_MCP_CLIENT_KIND: caller.kind,
        MANA_MCP_EXTRAS: caller.extras.join(","),
        MANA_CLIENT_CWD: workspace(req),
      },
      timeout: 90_000,
      maxBuffer: 4 * 1024 * 1024,
    }, (error, output) => {
      active--;
      if (error) return end(502, { error: "Mana MCP worker did not complete" }, "worker failed");
      let answer: unknown;
      try { answer = JSON.parse(output); }
      catch { return end(502, { error: "Mana MCP worker returned no usable response" }, "worker gave no answer"); }
      return end(200, answer, outcome(method, answer));
    });
    child.stdin?.on("error", () => { /* execFile reports errors via its callback. */ });
    child.stdin?.end(JSON.stringify(message) + "\n");
  };
}
