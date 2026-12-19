import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { AccessVerifier } from "./cf-access";
import { manaPaths } from "./paths";

export const MCP_PATH = "/mcp";
const MAX_BODY = 256 * 1024;
const PROTOCOLS = new Set(["2025-11-25", "2025-06-18", "2025-03-26"]);

// clientIds: the Access service tokens let in (Codex on the M3, the MCP portal that serves Claude and ChatGPT
// connectors). clientId, one token, is read too.
interface ServiceConfig { aud: string; clientIds: string[] }

function config(): ServiceConfig | null {
  try {
    const { aud, clientId, clientIds } = JSON.parse(readFileSync(join(homedir(), ".config/mana/mcp-access.json"), "utf8"));
    const ids: unknown[] = Array.isArray(clientIds) ? clientIds : [clientId];
    if (typeof aud === "string" && /^[a-f0-9]{64}$/i.test(aud) && ids.length > 0 &&
        ids.every((id) => typeof id === "string" && /^[a-f0-9]+\.access$/i.test(id))) return { aud, clientIds: ids as string[] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[mcp] Invalid Access configuration");
  }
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

// One stdio worker per stateless request. The memory tools share the existing
// implementation. HTTP has no reverse requests, so writes that need a user
// decision follow Mana's existing proposal flow.
export function cloudflareMcp(team: string, vaultRoot: string, port: number) {
  const service = config();
  const verifier = service ? new AccessVerifier({ team, aud: service.aud }) : null;
  // The memory server is code: it runs from the code root, against the vault.
  const server = join(manaPaths().code, "mcp/src/server.js");
  let active = 0;
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    res.setHeader("cache-control", "no-store");
    const jwt = req.headers["cf-access-jwt-assertion"];
    if (!verifier || !service || typeof jwt !== "string" || !(await Promise.all(service.clientIds.map((id) => verifier.verifyService(jwt, id)))).some(Boolean)) {
      return reply(res, 403, { error: "Mana MCP service authentication required" });
    }
    if (req.headers.origin !== undefined) return reply(res, 403, { error: "Browser origins are unsupported" });
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      return reply(res, 405);
    }
    const protocol = req.headers["mcp-protocol-version"];
    if (protocol !== undefined && (typeof protocol !== "string" || !PROTOCOLS.has(protocol))) {
      return reply(res, 400, { error: "Unsupported MCP protocol version" });
    }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) return reply(res, 415);
    const raw: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > MAX_BODY) {
          reply(res, 413);
          return;
        }
        raw.push(chunk);
      }
    } catch { return reply(res, 400); }

    let message;
    try { message = JSON.parse(Buffer.concat(raw).toString("utf8")); }
    catch { return reply(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
    if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string" ||
        (message.id !== undefined && typeof message.id !== "string" && typeof message.id !== "number")) {
      return reply(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
    }
    if (message.id === undefined) return reply(res, 202);
    if (active >= 8) return reply(res, 503, { error: "Mana MCP is busy" });
    if (message.method === "initialize") {
      const offered = message.params?.protocolVersion;
      message.params = {
        protocolVersion: PROTOCOLS.has(offered) ? offered : "2025-11-25",
        clientInfo: { name: "codex" },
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
        MANA_MCP_CLIENT_NAME: "codex",
        MANA_CLIENT_CWD: workspace(req),
      },
      timeout: 90_000,
      maxBuffer: 4 * 1024 * 1024,
    }, (error, output) => {
      active--;
      if (error) return reply(res, 502, { error: "Mana MCP worker did not complete" });
      try { return reply(res, 200, JSON.parse(output)); }
      catch { return reply(res, 502, { error: "Mana MCP worker returned no usable response" }); }
    });
    child.stdin?.on("error", () => { /* execFile reports errors via its callback. */ });
    child.stdin?.end(JSON.stringify(message) + "\n");
  };
}
