// The cockpit token. A request from this machine that names no user (no
// tailscale-user-login) counts as the owner: the memory server, the nightly
// jobs, scripts on the server. That is safe only while nothing else on the
// machine can reach the port, so the memory server proves itself with the
// owner file's cockpitToken in x-mana-token (lib/owner.ts, mcp/src/owner.js).
//
// Rollout: until every local caller sends it, a tokenless request still gets
// in as the owner, and the cockpit counts it and logs one line per method and
// path an hour (method, path, remote address; never a body or query string).
// With requireCockpitToken on in the owner file (or
// MANA_REQUIRE_COCKPIT_TOKEN=1) it gets 401 instead.

import { createHash, timingSafeEqual } from "node:crypto";

export const TOKEN_HEADER = "x-mana-token";

const HOUR_MS = 60 * 60 * 1000;
const MAX_KEYS = 1000;

const sha256 = (s: string): Buffer => createHash("sha256").update(s).digest();

/** Constant time, whatever the lengths. False when no token is configured. */
export function tokenMatches(expected: string | null | undefined, given: unknown): boolean {
  if (!expected || typeof given !== "string" || !given) return false;
  return timingSafeEqual(sha256(expected), sha256(given));
}

/** One log key per route: ids and hashes in a path collapse, so /api/goals/12 and /api/goals/13 share a line. */
export function pathKey(p: string): string {
  return p.split("/").map((seg) => (/^\d+$/.test(seg) || /^[0-9a-f-]{16,}$/i.test(seg) ? ":id" : seg)).join("/");
}

export interface TokenRequest {
  method?: string;
  /** The path without its query string. */
  path: string;
  remote?: string | null;
  /** The x-mana-token header as received. */
  token: unknown;
}

export interface TokenGateOptions {
  token: string | null;
  enforce: boolean;
  /** Routes that check a machine secret of their own (the WhatsApp watcher's door). */
  exempt?: (path: string) => boolean;
  log?: (line: string) => void;
  now?: () => number;
}

export interface TokenGate {
  /** "pass": in as the owner. "refuse": answer 401. */
  check(req: TokenRequest): "pass" | "refuse";
  /** Tokenless requests so far, by "METHOD /path". */
  counts(): Record<string, number>;
}

export function createTokenGate(o: TokenGateOptions): TokenGate {
  const log = o.log ?? ((line: string) => console.warn(line));
  const now = o.now ?? Date.now;
  const seen = new Map<string, { count: number; sinceLine: number; lineAt: number }>();
  return {
    check(req) {
      if (o.exempt?.(req.path)) return "pass";
      if (tokenMatches(o.token, req.token)) return "pass";
      const why = typeof req.token === "string" && req.token ? "wrong token" : "no token";
      let key = `${(req.method || "GET").toUpperCase()} ${pathKey(req.path)}`;
      if (!seen.has(key) && seen.size >= MAX_KEYS) key = "(other paths)";
      const entry = seen.get(key) ?? { count: 0, sinceLine: 0, lineAt: -Infinity };
      entry.count++;
      entry.sinceLine++;
      const t = now();
      if (t - entry.lineAt >= HOUR_MS) {
        log(`[cockpit-token] ${o.enforce ? "refused" : "let in as the owner"}, ${why}: ${key} from ${req.remote || "unknown"} (${entry.sinceLine} since this path's last line, ${entry.count} since start)`);
        entry.lineAt = t;
        entry.sinceLine = 0;
      }
      seen.set(key, entry);
      return o.enforce ? "refuse" : "pass";
    },
    counts() {
      return Object.fromEntries([...seen].map(([k, v]) => [k, v.count]));
    },
  };
}
