// WhatsApp (tool: tools/whatsapp/): the cockpit's window on the watcher, owner only.
//
// The watcher (tools/whatsapp/watcher.mjs, launchd ai.mana.whatsapp on the Pro) reads the owner's WhatsApp chats
// through WhatsApp Web in a headless Chrome, with the Pro as a linked device. It answers on loopback only
// (127.0.0.1, its WA_PORT, 8846), so these routes carry it into the cockpit's WhatsApp panel
// (client/src/components/whatsapp/):
//
// From the watcher, live:
//   ANY  /api/whatsapp/w/<path>   the watcher's own /<path>: method, query and JSON body go through, its status
//                                 and content type come back unchanged. A POST carries x-mana-user (the signed-in
//                                 login) and x-mana-secret (WA_COCKPIT_SECRET from the watcher's env file), which
//                                 is what lets the cockpit approve a draft without the Telegram link's key, and
//                                 send the owner's own message (POST /w/send). The page reads its chats and their
//                                 messages the same way (GET /w/chats, GET /w/messages?chat=), and which Google
//                                 Sheets a chat has (GET /w/sheets?account=&chat=, POST /w/sheets/decide; both on the
//                                 owner's watcher, for a chat of either account). Three reads carry the login and
//                                 secret too, since the watcher gives them to the owner only: GET /w/sheets,
//                                 GET /w/places and GET /w/search with no q.
//   GET  /api/whatsapp/status     aliases of the same: the JSON status,
//   GET  /api/whatsapp/qr.png       the pairing QR (the watcher's 404 JSON when it isn't showing one),
//   GET  /api/whatsapp/shot.png     a screenshot of the WhatsApp Web page,
//   POST /api/whatsapp/poll         read the chats now,
//   GET  /api/whatsapp/approve      a Telegram approval link (?id, k, do), answered by the watcher as a page
//   GET  /api/whatsapp/pair       a small page: the status, the QR every 10 s while it waits, the chats once linked
// From its folder on disk (WA_HOME, else ~/.mana/whatsapp), so they work while the watcher is down:
//   GET  /api/whatsapp/groups     groups.json, with what state.json knows per chat. An older entry shows in today's
//                                 shape (foldChat in whatsapp-model.ts), and the next save writes it so; the read
//                                 itself writes nothing. A does that was read from other instructions is left out. With
//                                 it: apps, each project's name in the directory; on Mana's own account, shared, the
//                                 groups that are in the owner's list too, by their name there.
//   PUT  /api/whatsapp/groups     groups.json, checked, written atomically, the old one kept as groups.json.bak; its
//                                 sendTo only when the body has one. A 400 names what's wrong, and nothing is written
//   PATCH /api/whatsapp/chat      { chat, instructions?, add?, replies?, voice?, read? }: one chat's three choices, for the page
//                                 and for Mana in the owner's own chat with it (patchChat below). add is one more line for
//                                 the instructions, what he said about the chat. New instructions are
//                                 saved and then read by Claude (whatsapp-understand.ts) into does; read: true has it
//                                 read the ones that are there.
//   GET  /api/whatsapp/claude     the model and effort for everything Mana does in WhatsApp chats (Account settings ›
//                                 WhatsApp): claude.json's, else WA_MODEL from the watcher's env file at normal effort.
//                                 { model, effort, problem }
//   PATCH /api/whatsapp/claude    { model?, effort? } into claude.json, checked, written atomically; the watcher reads
//                                 it before each Claude call, so it counts from the next one without a restart
//   GET  /api/whatsapp/activity   triage.jsonl and skipped.jsonl as runs, newest first, with cost totals
//   GET  /api/whatsapp/log        the end of ~/Library/Logs/mana-whatsapp.log (dev mode: watcher.log in its copy)
//   POST /api/whatsapp/restart    launchctl kickstart -k the watcher (dev mode: nothing, { ok: false, dev: true })
// Mana's own WhatsApp account (docs/decisions/0053) is a second watcher with its own folder, port and job: the same
// routes under /api/whatsapp-mana/ (manaRequest). The owner's env file and claude.json hold for both.
// Dev mode on the Mac (scripts/dev/up.sh): dev's copy of the watcher (WA_SNAPSHOT=1, tools/whatsapp/README.md "Dev's
// copy") answers on MANA_WHATSAPP_PORT from the pulled copy of the folder, with a throwaway WA_COCKPIT_SECRET.
//
// Who gets in: the owner through a signed-in door, never the loopback owner fallback (signedInOwner below). The
// screenshot shows his chats, the QR links a phone and a draft sends as him, so no job on the Pro gets them by
// being local. One exception: PATCH /api/whatsapp/chat also takes Mana's own tools (deps.mana, the cockpit token), which
// reads nothing of a chat but what it just set, and the watcher (its secret), which may only add.

import type http from "node:http";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
// @ts-ignore: plain JS shared with the MCP (no types); the signatures are pinned just below
import { buildDirectory as buildDirectoryJs, displayName as displayNameJs, resolve as resolveJs } from "../../../mcp/src/directory.js";
import { calledName, directoryAliases } from "./directory-aliases";
import { AiProviderOffError } from "./ai";
import {
  ACCESS_DECISION, MAX_INSTRUCTIONS, REPLIES, VOICES, WA_EFFORTS, WA_MODEL_DEFAULT, buildActivity, chatProblems, chatType, cleanChat, currentWaModel, doesLines, doesText, foldEntry,
  problemsText, readChatSheets, repliesOfAccess, sendToEntry, sendToList, sheetIdOf, validWaEffort, validWaModel, validateChats, waTitle,
  type ChatSheets, type Replies, type SendToChat, type Voice, type WaClaude, type WatchedChat,
} from "./whatsapp-model";
import { understand, type Ask, type Understood } from "./whatsapp-understand";

type AppRef = { id: number; name: string; status: string; path: string | null; repo: string | null };
const buildDirectory: (apps: AppRef[], o: { aliases?: unknown }) => object = buildDirectoryJs;
const resolveApp: (dir: object, query: string) => { app?: AppRef | null } = resolveJs;
const appName: (app: AppRef) => string = displayNameJs;

type SendJson = (res: http.ServerResponse, code: number, obj: unknown) => void;

export interface WhatsappDeps {
  role: string; // the request's user.role
  login?: string; // the request's user.login: x-mana-user on the watcher's POSTs
  dev: boolean; // DEV (lib/dev-mode.ts)
  sendJson: SendJson;
  port: number; // the watcher's loopback port, watcherPort()
  home?: string; // the watcher's folder, watcherHome(); dev mode passes a sandbox folder
  ownerHome?: string; // on Mana's own account: the owner's folder, whose secret and default Claude hold for both
  label?: string; // the watcher's launchd job, LAUNCHD_LABEL
  owner?: string; // what the owner is called, for the page's switch between the two accounts
  mana?: boolean; // Mana's own tools are asking: from this machine, with the cockpit token (PATCH /api/whatsapp/chat only)
  watcher?: boolean; // the watcher is: from this machine, with its secret (the same, only to add)
  apps?: () => AppRef[]; // the office directory, for the app a chat's project names
  understand?: (o: { chat: string; instructions: string; claude: WaClaude }) => Promise<Understood>; // tests stand in for Claude
  logFile?: string; // the watcher's log, WATCHER_LOG
  fetch?: typeof fetch; // tests stand a fake watcher here
  restart?: () => Promise<{ ok: boolean; error?: string }>; // tests stand in for launchctl
  now?: () => number;
  env?: NodeJS.ProcessEnv; // WA_COCKPIT_SECRET's fallback
}

export const WATCHER_PORT_DEFAULT = 8846;
export const LAUNCHD_LABEL = "ai.mana.whatsapp";
export const WATCHER_LOG = join(homedir(), "Library", "Logs", "mana-whatsapp.log");

/** MANA_WHATSAPP_PORT, the same number as the watcher's WA_PORT; 8846 unless it names a real port. */
export function watcherPort(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.MANA_WHATSAPP_PORT);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : WATCHER_PORT_DEFAULT;
}

/** Where the watcher that reads an account's chats answers: the owner's, or Mana's own one port up (manaRequest). */
export const watcherUrl = (account: "owner" | "mana", env: NodeJS.ProcessEnv = process.env): string => `http://127.0.0.1:${watcherPort(env) + (account === "mana" ? 1 : 0)}`;

/** The watcher's folder: WA_HOME, as the watcher reads it (tools/whatsapp/lib/env.mjs), else ~/.mana/whatsapp. */
export function watcherHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.WA_HOME?.trim() || join(homedir(), ".mana", "whatsapp");
}

/** The folder of Mana's own account, beside the owner's (tools/whatsapp/lib/env.mjs manaHome). */
export const manaHome = (home: string): string => `${home}-mana`;
export const MANA_PREFIX = "/api/whatsapp-mana/";

/** A request about Mana's own account, as the same request to the owner's with that account's folder, port, job and
 * log; null when it isn't one. Its port is the one after the owner's (8847, tools/whatsapp/lib/env.mjs PORTS). */
export function manaRequest(url: URL, o: { home: string; port: number; dev: boolean }): { url: URL; home: string; ownerHome: string; port: number; label: string; logFile: string } | null {
  if (!url.pathname.startsWith(MANA_PREFIX)) return null;
  const home = manaHome(o.home);
  const as = new URL(url);
  as.pathname = `/api/whatsapp/${url.pathname.slice(MANA_PREFIX.length)}`;
  return {
    url: as, home, ownerHome: o.home, port: o.port + 1, label: `${LAUNCHD_LABEL}-mana`,
    logFile: o.dev ? join(home, "watcher.log") : join(homedir(), "Library", "Logs", "mana-whatsapp-mana.log"),
  };
}

/** The owner, through a signed-in door. Tailscale serve sets tailscale-user-login, and the Cloudflare door sets the
 * same header to the email in Access's verified token, after dropping any Tailscale-* header the client sent
 * (server.ts, lib/cf-access.ts). A request with no login is the loopback owner fallback: every process on the Pro is
 * owner that way, and none of them may read his chats. Dev mode has no doors (127.0.0.1 only, no tunnel), so there
 * the owner counts as signed in, as for the newsroom's site review. */
export function signedInOwner(role: string, headers: http.IncomingHttpHeaders, dev = false): boolean {
  if (role !== "owner") return false;
  return dev || String(headers["tailscale-user-login"] ?? "").trim() !== "";
}

// Browsers say where a request came from. Another site making his browser POST here gets nothing; scripts and
// agents send no Sec-Fetch-Site and pass.
export function crossSite(headers: http.IncomingHttpHeaders): boolean {
  const site = String(headers["sec-fetch-site"] ?? "");
  return site !== "" && site !== "same-origin" && site !== "none";
}

/** KEY=value lines, read the way the watcher reads its env file (tools/whatsapp/lib/env.mjs): blank lines and #
 * comments skipped, an optional `export `, surrounding quotes stripped. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2]!.trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1);
    out[m[1]!] = v;
  }
  return out;
}

/** The secret the watcher expects from the cockpit: WA_COCKPIT_SECRET in the watcher's own env file, read on every
 * request (the cockpit's launchd job doesn't carry it, and a rotated secret works without a restart); else the
 * cockpit's environment; else none. */
export function cockpitSecret(home: string, env: NodeJS.ProcessEnv = process.env): string {
  let text = "";
  try { text = readFileSync(join(home, "env"), "utf8"); } catch { /* no env file: the fallback */ }
  return parseEnvFile(text).WA_COCKPIT_SECRET || env.WA_COCKPIT_SECRET?.trim() || "";
}

/** WA_MODEL as the watcher has it (tools/whatsapp/lib/env.mjs): its env file's, else Opus 5.6. The watcher's launchd
 * job sets no WA_MODEL of its own (ai.mana.whatsapp.plist), so the file is what counts. */
export function envModel(home: string): string {
  let text = "";
  try { text = readFileSync(join(home, "env"), "utf8"); } catch { /* no env file: the default */ }
  return parseEnvFile(text).WA_MODEL?.trim() || WA_MODEL_DEFAULT;
}

/** The default Claude for every chat, as the watcher reads it before each call (readAccountClaude in
 * tools/whatsapp/lib/claude.mjs): claude.json's model and effort, each optional, over WA_MODEL at normal effort. A key
 * that doesn't read is left out, as there, and problem says what didn't. saved: what the file holds as an object (the
 * next write keeps its other keys). */
export function accountClaude(home: string): { claude: WaClaude; problem: string | null; saved: Record<string, unknown> } {
  const fallback: WaClaude = { model: currentWaModel(envModel(home)), effort: "normal" };
  let text: string;
  try { text = readFileSync(join(home, "claude.json"), "utf8"); } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
    return { claude: fallback, problem: missing ? null : `claude.json: ${(e as Error).message}`, saved: {} };
  }
  let data: unknown;
  try { data = JSON.parse(text) as unknown; } catch (e) {
    return { claude: fallback, problem: `claude.json doesn't parse: ${(e as Error).message}`, saved: {} };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { claude: fallback, problem: "claude.json isn't an object", saved: {} };
  const d = data as Record<string, unknown>;
  const bad: string[] = [];
  if (d.model != null && !validWaModel(d.model)) bad.push(`its model ${JSON.stringify(d.model).slice(0, 60)} isn't a Claude model id`);
  if (d.effort != null && !validWaEffort(d.effort)) bad.push(`its effort ${JSON.stringify(d.effort).slice(0, 30)} isn't one of ${WA_EFFORTS.join(", ")}`);
  return {
    claude: { model: validWaModel(d.model) ? currentWaModel(d.model) : fallback.model, effort: validWaEffort(d.effort) ? d.effort : fallback.effort },
    problem: bad.length ? `claude.json: ${bad.join("; ")}` : null,
    saved: d,
  };
}

// ── the watcher, live ────────────────────────────────────────────────────────────────────────────────────────

const PROXY_PREFIX = "/api/whatsapp/w/";
// The paths the panel and the pairing page used first. Their query stays here (qr.png?t= is only a cache-buster),
// except approve's: Telegram's links carry the draft, its key and the decision there.
const ALIASES: Record<string, { method: "GET" | "POST"; path: string; query?: boolean }> = {
  "/api/whatsapp/status": { method: "GET", path: "/status" },
  "/api/whatsapp/qr.png": { method: "GET", path: "/qr.png" },
  "/api/whatsapp/shot.png": { method: "GET", path: "/shot.png" },
  "/api/whatsapp/poll": { method: "POST", path: "/poll" },
  "/api/whatsapp/approve": { method: "GET", path: "/approve", query: true },
};
export const PROXY_TIMEOUT_MS = 5_000;
// On every answer about the watcher. The client's api-cache takes a bare 502-504 for Mana itself being unreachable
// (Cloudflare, Tailscale) and goes offline, refusing writes; with this header it knows Mana answered. The server's
// sendJson puts "mana" there on every other 502-504 it sends: something behind Mana is down (the website, n8n).
export const UPSTREAM_HEADER = "x-mana-upstream";
// A status asks Chrome for the page's state and a picture takes a screenshot: a few seconds on a busy page. A poll
// opens every chat before it answers; Cloudflare gives up at 100 s. A search types into WhatsApp's search box and
// waits for its results, after any read or send that holds Chrome; resolving opens the chat a search found. A sheet he
// says belongs to a chat is read on Google first. An issue he places is written up by Claude, then filed.
const SLOW: Record<string, number> = { "/sheets": 10_000, "/sheets/decide": 30_000, "/places": 10_000, "/place": 90_000, "/suggest": 90_000, "/access": 10_000, "/status": 10_000, "/qr.png": 10_000, "/shot.png": 10_000, "/poll": 90_000, "/search": 45_000, "/resolve": 75_000 };
export const timeoutFor = (path: string): number => SLOW[path] ?? PROXY_TIMEOUT_MS;
const MAX_BODY = 64 * 1024;
// A watcher page (approve) runs on the cockpit's origin: nothing from elsewhere, no framing, its link's key never
// leaves as a referrer.
const PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

async function readRaw(req: http.IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let len = 0;
  for await (const chunk of req as AsyncIterable<Buffer | string>) {
    const b = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    len += b.length;
    if (len > max) throw new Error("body too large");
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

async function proxy(req: http.IncomingMessage, res: http.ServerResponse, deps: WhatsappDeps, path: string, search: string): Promise<void> {
  const { sendJson } = deps;
  const method = req.method === "POST" ? "POST" : "GET";
  // Only what the watcher needs: never the browser's Origin or Host (it refuses both), never its cookies.
  const headers: Record<string, string> = {};
  let body: Buffer | undefined;
  if (method === "POST") {
    if (crossSite(req.headers)) return sendJson(res, 403, { error: "same-origin only" });
    let raw: Buffer;
    try { raw = await readRaw(req, MAX_BODY); } catch { return sendJson(res, 413, { error: "body too large" }); }
    if (raw.length) {
      try { JSON.parse(raw.toString("utf8")); } catch { return sendJson(res, 400, { error: "send JSON" }); }
      body = raw;
      headers["content-type"] = "application/json";
    }
  }
  // Browse can reveal the previews of chats outside Mana, a chat's sheets are named by their links, and where an issue
  // can go names his projects. Give only these reads the same owner door as the pick.
  const guarded = path === "/sheets" || path === "/places" || (path === "/search" && !(new URLSearchParams(search).get("q") ?? "").trim());
  if (method === "POST" || guarded) {
    const login = (deps.login || String(req.headers["tailscale-user-login"] ?? "")).trim();
    if (login) headers["x-mana-user"] = login;
    const secret = cockpitSecret(deps.ownerHome ?? deps.home ?? watcherHome(), deps.env);
    if (secret) headers["x-mana-secret"] = secret;
  }
  let answer: Response;
  let bytes: Buffer;
  try {
    // Loopback in production and in dev alike. Dev mode's network guard (lib/dev-mode.ts) lets 127.0.0.1 through,
    // so on the Mac this reaches a watcher only if one runs there, and answers 503 otherwise.
    answer = await (deps.fetch ?? fetch)(`http://127.0.0.1:${deps.port}${path}${search}`, { method, headers, body, signal: AbortSignal.timeout(timeoutFor(path)) });
    bytes = Buffer.from(await answer.arrayBuffer());
  } catch (e) {
    // A timeout means it's there but stuck (a hung Chrome); anything else, nothing listens on the port.
    // Marked as the watcher's, so the client doesn't take a 503/504 for Mana itself being unreachable.
    res.setHeader(UPSTREAM_HEADER, "whatsapp");
    if ((e as { name?: unknown } | null)?.name === "TimeoutError") return sendJson(res, 504, { error: "watcher not answering" });
    return sendJson(res, 503, { error: "watcher not running" });
  }
  const type = answer.headers.get("content-type") || "application/octet-stream";
  const head: Record<string, string | number | string[]> = { "content-type": type, "cache-control": "no-store", "content-length": bytes.length, "x-content-type-options": "nosniff", [UPSTREAM_HEADER]: "whatsapp" };
  if (path === "/attachment" && answer.ok && !/^(image|audio|video)\//.test(type)) head["content-disposition"] = "attachment";
  if (/^text\/html/i.test(type)) {
    // The cockpit's policy, plus the page's own when it sends one (the approve page allows its script by hash):
    // a browser enforces both, so a page can only be held tighter here, never looser.
    const own = answer.headers.get("content-security-policy");
    Object.assign(head, { "content-security-policy": own ? [PAGE_CSP, own] : PAGE_CSP, "referrer-policy": "no-referrer" });
  }
  res.writeHead(answer.status, head);
  res.end(bytes);
}

/** A file a watcher keeps, by its key: what the page gets as GET /w/attachment, for the cockpit itself (whatsapp-pictures.ts).
 *  watcher: watcherUrl. Throws when it has no such file, or doesn't answer in time. */
export async function watcherFile(watcher: string, key: string, secret: string): Promise<Buffer> {
  const path = "/attachment";
  const answer = await fetch(`${watcher}${path}?key=${encodeURIComponent(key)}`, { redirect: "error", headers: secret ? { "x-mana-secret": secret } : {}, signal: AbortSignal.timeout(timeoutFor(path)) });
  if (!answer.ok) throw new Error(`the watcher answered ${answer.status}`);
  return Buffer.from(await answer.arrayBuffer());
}

// ── the watcher's folder ─────────────────────────────────────────────────────────────────────────────────────

const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** groups.json: its text (null when there is none), what parsed, and a version for the next save to name. */
export function readGroupsFile(home: string): { text: string | null; data: Record<string, unknown> | null; error: string | null; version: string | null } {
  let text: string;
  try { text = readFileSync(join(home, "groups.json"), "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { text: null, data: null, error: null, version: null };
    return { text: null, data: null, error: (e as Error).message, version: null };
  }
  try {
    const data = JSON.parse(text) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) return { text, data: null, error: "groups.json isn't an object", version: hash(text) };
    return { text, data: data as Record<string, unknown>, error: null, version: hash(text) };
  } catch (e) {
    return { text, data: null, error: `groups.json doesn't parse: ${(e as Error).message}`, version: hash(text) };
  }
}

export interface ChatMemory { seen: number; lastRead: string | null; messages: number; waiting: number }

/** What state.json knows per chat: message ids noted (the first read's baseline, then every new one, up to 2000),
 * when it was last read, and the messages kept from the last 30 days with how many wait for a triage. Counts only. */
export function chatMemory(home: string): Record<string, ChatMemory> {
  let s: { ids?: unknown; lastRead?: unknown; messages?: unknown };
  try { s = JSON.parse(readFileSync(join(home, "state.json"), "utf8")) as typeof s; } catch { return {}; }
  const out: Record<string, ChatMemory> = {};
  const at = (name: string) => (out[name] ??= { seen: 0, lastRead: null, messages: 0, waiting: 0 });
  if (s.ids && typeof s.ids === "object") {
    for (const [name, ids] of Object.entries(s.ids as Record<string, unknown>)) if (Array.isArray(ids)) at(name).seen = ids.length;
  }
  if (s.lastRead && typeof s.lastRead === "object") {
    for (const [name, t] of Object.entries(s.lastRead as Record<string, unknown>)) if (Number(t) > 0) at(name).lastRead = new Date(Number(t)).toISOString();
  }
  if (Array.isArray(s.messages)) {
    for (const m of s.messages as Array<{ group?: unknown; triagedAt?: unknown }>) {
      if (!m || typeof m.group !== "string") continue;
      const c = at(m.group);
      c.messages++;
      if (!m.triagedAt) c.waiting++;
    }
  }
  return out;
}

/** The last `max` bytes of a file, from its first whole line; "" when there's no file. */
export function readTail(file: string, max: number): string {
  let fd: number;
  try { fd = openSync(file, "r"); } catch { return ""; }
  try {
    const size = fstatSync(fd).size;
    // One byte before the tail too: a newline there means the tail starts on a whole line.
    const start = Math.max(0, size - max - 1);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString("utf8");
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

function jsonLines(text: string): unknown[] {
  const out: unknown[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* a torn or foreign line */ }
  }
  return out;
}

const listOf = (data: Record<string, unknown> | null): unknown[] => (Array.isArray(data?.groups) ? data.groups : []);
const nameOf = (g: unknown): string => {
  const name = g && typeof g === "object" ? (g as { name?: unknown }).name : null;
  return typeof name === "string" ? name.trim() : "";
};
const chatsOf = (data: Record<string, unknown> | null): WatchedChat[] =>
  listOf(data).filter((g): g is WatchedChat => nameOf(g) !== "").map((g) => ({ ...g, name: nameOf(g) }));

/** An entry in today's shape, its does only while it was read from the instructions the chat has now. */
function currentChat(g: unknown): unknown {
  const e = foldEntry(g).entry;
  if (!e || typeof e !== "object" || !("does" in e)) return e;
  const { does, ...rest } = e as WatchedChat;
  return does && typeof does === "object" && does.of === hash(String(rest.context ?? "")) ? { ...rest, does } : rest;
}

/** The spreadsheets the watcher has settled a chat's part in (sheets.json): used there, or refused. */
function settledSheets(home: string, chat: string): Set<string> {
  let sheets: unknown;
  try { sheets = (JSON.parse(readFileSync(join(home, "sheets.json"), "utf8")) as { sheets?: unknown }).sheets; } catch { return new Set(); }
  if (!sheets || typeof sheets !== "object") return new Set();
  return new Set(Object.entries(sheets as Record<string, { chats?: unknown; no?: unknown }>).filter(([, s]) =>
    (Array.isArray(s?.chats) && s.chats.some((c) => (c as { chat?: unknown } | null)?.chat === chat)) || (Array.isArray(s?.no) && s.no.includes(chat))).map(([id]) => id));
}

/** An entry as it goes into the file. The sheet an older one had settled (was: the entry on disk) stays on it as its link
 *  until the watcher has it in sheets.json: today's shape has no place for it, and saving must not lose it. */
function toDisk(home: string, chat: WatchedChat, was: unknown[]): WatchedChat {
  const link = was.map((g) => foldEntry(g).sheet).find((s) => s)?.url;
  const clean = currentChat(chat) as WatchedChat;
  return link && !settledSheets(home, chat.name).has(sheetIdOf(link) ?? "") ? { ...clean, sheetUrl: link } : clean;
}

/** Writes groups.json whole and renames it into place, the old one kept as groups.json.bak. → its new version. */
function writeGroups(home: string, now: { text: string | null }, data: Record<string, unknown>): string {
  const text = `${JSON.stringify(data, null, 2)}\n`;
  const file = join(home, "groups.json");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (now.text != null) writeFileSync(`${file}.bak`, now.text, { mode: 0o600 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file); // the watcher reads it often (tools/whatsapp/lib/listen.mjs): it sees the old file or the new one, never half
  return hash(text);
}

/** The app each project in the list names in the directory: { "Quote portal": "Quote portal" }, without the ones it doesn't know. */
function appsFor(chats: WatchedChat[], apps: WhatsappDeps["apps"]): Record<string, string> {
  const names = new Set(chats.map((c) => String(c.project ?? "").trim()).filter(Boolean));
  if (!names.size || !apps) return {};
  const dir = buildDirectory(apps(), { aliases: directoryAliases() });
  return Object.fromEntries([...names].flatMap((n) => { const app = resolveApp(dir, n).app; return app ? [[n, calledName(appName(app)) ?? appName(app)]] : []; }));
}

// ── one group on both accounts ───────────────────────────────────────────────────────────────────────────────

// A title as the watcher compares two (tools/whatsapp/lib/title.mjs titleKey): WhatsApp Web shows no group's id, so a
// group is known by its title.
const titleKey = (s: string): string => s.normalize("NFC").replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufe0e\ufe0f\ufeff]/g, "").replace(/\s+/g, " ").trim();

/** The chat in the other account's list that is the same WhatsApp group (manaIsIn in tools/whatsapp/lib/mana-account.mjs). */
export function sameGroup(chat: WatchedChat, others: WatchedChat[]): WatchedChat | null {
  if (chatType(chat) === "contact") return null;
  const key = titleKey(waTitle(chat));
  return key ? others.find((c) => chatType(c) !== "contact" && titleKey(waTitle(c)) === key) ?? null : null;
}

// 30 days of triage is a few hundred lines; the cap keeps a year of them from being read on every open.
const JSONL_TAIL = 4 * 1024 * 1024;
const LOG_TAIL = 512 * 1024;

function kickstart(label: string): Promise<{ ok: boolean; error?: string }> {
  const uid = typeof process.getuid === "function" ? process.getuid() : 501;
  return new Promise((resolve) => {
    execFile("launchctl", ["kickstart", "-k", `gui/${uid}/${label}`], { timeout: 15_000 }, (err, _out, stderr) => {
      resolve(err ? { ok: false, error: String(stderr || err.message).trim().slice(0, 300) } : { ok: true });
    });
  });
}

export async function readJsonBody(req: http.IncomingMessage, max: number): Promise<unknown> {
  const raw = await readRaw(req, max);
  return raw.length ? (JSON.parse(raw.toString("utf8")) as unknown) : {};
}

/** groups.json's sendTo, read the way the watcher reads it (takeSendTo in tools/whatsapp/watcher.mjs): the chats a
 * draft may go to besides the watched ones, as entries (a bare name in the file is an entry with only a name). */
export function sendToOf(data: Record<string, unknown> | null): SendToChat[] {
  return sendToList(data?.sendTo).chats;
}

// ── one chat's choices ───────────────────────────────────────────────────────────────────────────────────────

interface Side { home: string; port: number; mana: boolean; chat: WatchedChat }

/** Asks a watcher something in the owner's name. → its answer, or a sentence for why there's none. */
async function askWatcher(deps: WhatsappDeps, port: number, path: string, body?: unknown): Promise<{ data: unknown; error: string }> {
  const secret = cockpitSecret(deps.ownerHome ?? deps.home ?? watcherHome(), deps.env);
  try {
    const r = await (deps.fetch ?? fetch)(`http://127.0.0.1:${port}${path}`, {
      method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(timeoutFor(path.split("?")[0]!)),
      headers: { ...(secret ? { "x-mana-secret": secret } : {}), "x-mana-user": deps.login || "owner", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = (await r.json().catch(() => null)) as { error?: unknown } | null;
    return r.ok ? { data, error: "" } : { data: null, error: typeof data?.error === "string" ? data.error : `the watcher answered ${r.status}` };
  } catch { return { data: null, error: "the watcher isn't running" }; }
}

const MAX_ADD = 2000;
/** The instructions with one more line, unless they say it already. */
function withLine(text: string, add: string): string {
  const flat = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
  const line = add.replace(/\s+/g, " ").trim();
  return flat(text).includes(flat(line)) ? text : [text.trimEnd(), line].filter(Boolean).join("\n");
}

/** PATCH /api/whatsapp/chat { chat, instructions?, add?, replies?, voice?, read? } → { ok, chat, account, does, lines, read, … }.
 *
 *  The chat is one of the owner's, else one on Mana's own account; under /api/whatsapp-mana/ only one of Mana's. A group
 *  both are in has one set of instructions and one Replies choice: the instructions are the owner's entry's, and Replies
 *  is whether Mana's own account talks there (POST /access on its watcher), with the owner's entry kept the same so his
 *  drafts agree.
 *
 *  What he chose is saved first and stands whatever comes after. Then Claude reads new instructions, or with read: true
 *  the ones in the file (the page's way: its own save has written them, and a late request can't bring old words back).
 *  What it understood is written only if the chat still has those words. In the answer, read: "ok", "failed" (problem says why), "off" (no Claude here, always
 *  so in dev), or absent when nothing was read. asks: the choices the text talks about that only he sets on the page. was:
 *  the file's version before this, so a page that had that one can take version for its own. */
async function patchChat(req: http.IncomingMessage, res: http.ServerResponse, deps: WhatsappDeps, home: string): Promise<void> {
  const no = (code: number, error: string): void => deps.sendJson(res, code, { error });
  if (crossSite(req.headers)) return no(403, "same-origin only");
  let body: Record<string, unknown>;
  try { body = (await readJsonBody(req, 256 * 1024)) as Record<string, unknown>; } catch { return no(400, "send the change as JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return no(400, "send the change as JSON");
  const extra = Object.keys(body).filter((k) => !["chat", "instructions", "add", "replies", "voice", "read"].includes(k));
  if (extra.length) return no(400, `a chat has instructions, replies and voice to set here, not ${extra.join(", ")}`);
  const { instructions, add, replies, voice } = body as { instructions?: unknown; add?: unknown; replies?: unknown; voice?: unknown };
  if (deps.watcher && !deps.mana && (typeof add !== "string" || Object.keys(body).some((k) => k !== "chat" && k !== "add"))) return no(403, "the watcher only adds to a chat's instructions");
  const reread = body.read === true;
  if (instructions === undefined && add === undefined && replies === undefined && voice === undefined && !reread) return no(400, "send instructions, replies or voice");
  if (instructions !== undefined && (typeof instructions !== "string" || instructions.length > MAX_INSTRUCTIONS)) return no(400, `instructions must be text of at most ${MAX_INSTRUCTIONS} characters`);
  if (add !== undefined && (instructions !== undefined || typeof add !== "string" || !add.trim() || add.length > MAX_ADD)) return no(400, `add must be text of at most ${MAX_ADD} characters, without instructions beside it`);
  if (replies !== undefined && !(REPLIES as readonly unknown[]).includes(replies)) return no(400, `replies must be ${REPLIES.join(", ")}`);
  if (voice !== undefined && !(VOICES as readonly unknown[]).includes(voice)) return no(400, `voice must be ${VOICES.join(" or ")}`);

  const owners = { home: deps.ownerHome ?? home, port: deps.ownerHome ? deps.port - 1 : deps.port, mana: false };
  const manas = { home: manaHome(owners.home), port: owners.port + 1, mana: true };
  const [ownerChats, manaChats] = [owners, manas].map((s) => chatsOf(readGroupsFile(s.home).data)) as [WatchedChat[], WatchedChat[]];
  const want = typeof body.chat === "string" ? body.chat.trim() : "";
  const pick = (list: WatchedChat[]) => list.find((c) => c.name === want) ?? list.find((c) => c.name.toLowerCase() === want.toLowerCase());
  const asked: Side | null = (() => {
    const own = deps.ownerHome ? undefined : pick(ownerChats);
    if (own) return { ...owners, chat: own };
    const hers = pick(manaChats);
    return hers ? { ...manas, chat: hers } : null;
  })();
  if (!want || !asked) return no(404, want ? `no watched chat is called ${want}` : "say which chat");
  // The same group in the other account's list.
  const twin = sameGroup(asked.chat, asked.mana ? ownerChats : manaChats);
  const own: Side | null = asked.mana ? (twin ? { ...owners, chat: twin } : null) : asked;
  const talks: Side | null = asked.mana ? asked : twin ? { ...manas, chat: twin } : null;
  if (voice !== undefined && !own) return no(400, "voice notes are only written out in the owner's own chats");

  let said = repliesOfAccess(talks?.chat.owner === true ? "owner" : talks?.chat.access);
  if (replies !== undefined && talks && replies !== said) {
    const a = await askWatcher(deps, talks.port, "/access", { chat: talks.chat.name, decision: ACCESS_DECISION[replies as Replies] });
    if (a.error) return no(502, `Couldn't change whether Mana's own account replies there: ${a.error}. Nothing was changed.`);
    said = replies as Replies;
  }

  // His words and choices go to the owner's entry when there is one.
  const side = own ?? asked;
  const name = side.chat.name;
  const change = (edit: (c: WatchedChat) => WatchedChat): { chat: WatchedChat; was: string | null; version: string } | string => {
    const now = readGroupsFile(side.home);
    const at = listOf(now.data).findIndex((g) => nameOf(g) === name);
    if (at < 0) return `${name} isn't watched any more`;
    const list = listOf(now.data);
    const next = cleanChat(edit(currentChat(cleanChat(list[at])) as WatchedChat)) as WatchedChat;
    const problems = chatProblems(next);
    if (problems.length) return `${name}: ${problems.join("; ")}`;
    const saved = toDisk(side.home, next, [list[at]]);
    if (JSON.stringify(saved) === JSON.stringify(list[at])) return { chat: saved, was: now.version, version: now.version! };
    try { return { chat: saved, was: now.version, version: writeGroups(side.home, now, { ...now.data, groups: list.map((g, i) => (i === at ? saved : g)) }) }; }
    catch (e) { return `Couldn't write groups.json: ${(e as Error).message}`; }
  };
  const first = change((c) => ({
    ...c,
    ...(instructions !== undefined ? { context: (instructions as string).trim() } : add !== undefined ? { context: withLine(c.context ?? "", add as string) } : {}),
    ...(replies !== undefined && own ? { replies: replies as Replies } : {}),
    ...(voice !== undefined ? { voice: voice as Voice } : {}),
  }));
  if (typeof first === "string") return no(500, first);
  let { chat, version } = first;
  let was = first.was;

  let read: "ok" | "failed" | "off" | undefined;
  let problem = "";
  let asks: Ask[] = [];
  const text = chat.context ?? "";
  if ((instructions !== undefined || add !== undefined || reread) && text) {
    try {
      const u = await (deps.understand ?? understand)({ chat: name, instructions: text, claude: accountClaude(owners.home).claude });
      asks = u.asks;
      read = "ok";
      const of = hash(text);
      const second = change((c) => ((c.context ?? "") === text ? { ...c, does: { of, ...u.does } } : c));
      if (typeof second === "string") { read = "failed"; problem = second; } else {
        if (second.was !== version) was = null;
        ({ chat, version } = second);
      }
    } catch (e) {
      read = e instanceof AiProviderOffError || (e as Error)?.name === "AiProviderOffError" ? "off" : "failed";
      problem = (e as Error).message;
    }
  }
  const sheets: ChatSheets | null = deps.mana
    ? await askWatcher(deps, owners.port, `/sheets?account=${side.mana ? "mana" : "owner"}&chat=${encodeURIComponent(name)}`).then((a) => (a.data ? readChatSheets(a.data) : null))
    : null;
  const now = currentChat(chat) as WatchedChat;
  const app = appsFor([now], deps.apps)[String(now.project ?? "").trim()] ?? null;
  deps.sendJson(res, 200, {
    ok: true, chat: name, account: side.mana ? "mana" : "owner", instructions: now.context ?? "",
    replies: talks ? said : now.replies ?? "off", ...(side.mana ? {} : { voice: now.voice ?? "me" }),
    does: now.does ?? null, lines: doesLines({ chat: now, sheets, app, mana: side.mana }).map(doesText),
    ...(read ? { read } : {}), ...(problem ? { problem } : {}), ...(asks.length ? { asks } : {}), was, version,
  });
}

async function routeDisk(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: WhatsappDeps): Promise<boolean> {
  const done = (code: number, obj: unknown): true => { deps.sendJson(res, code, obj); return true; };
  const home = deps.home ?? watcherHome();
  const claudeHome = deps.ownerHome ?? home;
  const p = url.pathname;

  if (p === "/api/whatsapp/groups") {
    if (req.method === "GET") {
      const f = readGroupsFile(home);
      const chats = chatsOf(f.data);
      const owners = deps.ownerHome ? chatsOf(readGroupsFile(deps.ownerHome).data) : [];
      return done(200, {
        groups: listOf(f.data).map(currentChat), apps: appsFor(chats, deps.apps),
        ...(deps.ownerHome ? { shared: Object.fromEntries(chats.flatMap((c) => { const o = sameGroup(c, owners); return o ? [[c.name, o.name]] : []; })) } : {}),
        sendTo: sendToOf(f.data), version: f.version, missing: f.text == null && !f.error, problem: f.error, memory: chatMemory(home),
        // Mana's own account, once it's set up here: the page then switches between the two.
        accounts: deps.ownerHome || existsSync(manaHome(home)) ? { owner: deps.owner ?? "" } : null,
      });
    }
    if (req.method !== "PUT") return done(405, { error: "use GET or PUT" });
    if (crossSite(req.headers)) return done(403, { error: "same-origin only" });
    let body: { groups?: unknown; sendTo?: unknown; version?: unknown };
    try { body = (await readJsonBody(req, 256 * 1024)) as typeof body; } catch { return done(400, { error: "send the chats as JSON" }); }
    const { chats, problems } = validateChats(body?.groups);
    if (problems.length) return done(400, { error: problemsText(problems), problems });
    // sendTo only when the page sends it; otherwise the file's stays as it is.
    const sendTo = body?.sendTo === undefined ? null : sendToList(body.sendTo);
    if (sendTo?.problems.length) return done(400, { error: `Send-only chats: ${sendTo.problems.join("; ")}`, problems: [] });
    const now = readGroupsFile(home);
    // Saved over what the panel last read, or over nothing: anything else means a hand edit or another tab got there first.
    if (body.version !== undefined && body.version !== now.version) {
      return done(409, { error: "The chats changed since this page read them. Reload and make your change again.", version: now.version });
    }
    const byName = (list: unknown[]) => new Map(list.map((g) => [nameOf(g), g]));
    const [sent, saved] = [byName(body.groups as unknown[]), byName(listOf(now.data))];
    const groups = chats.map((c) => toDisk(home, c, [sent.get(c.name), saved.get(c.name)]));
    let version: string;
    try { version = writeGroups(home, now, { ...(now.data ?? {}), ...(sendTo ? { sendTo: sendTo.chats.map(sendToEntry) } : {}), groups }); } catch (e) {
      return done(500, { error: `Couldn't write groups.json: ${(e as Error).message}` });
    }
    return done(200, { ok: true, groups: groups.map(currentChat), sendTo: sendTo ? sendTo.chats : sendToOf(now.data), version });
  }

  if (p === "/api/whatsapp/chat") {
    if (req.method !== "PATCH") return done(405, { error: "use PATCH" });
    await patchChat(req, res, deps, home);
    return true;
  }

  if (p === "/api/whatsapp/claude") {
    if (req.method === "GET") {
      const a = accountClaude(claudeHome);
      return done(200, { ...a.claude, problem: a.problem });
    }
    if (req.method !== "PATCH") return done(405, { error: "use GET or PATCH" });
    if (crossSite(req.headers)) return done(403, { error: "same-origin only" });
    let body: { model?: unknown; effort?: unknown };
    try { body = (await readJsonBody(req, 4 * 1024)) as typeof body; } catch { return done(400, { error: "send the model and effort as JSON" }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return done(400, { error: "send the model and effort as JSON" });
    const change: Partial<WaClaude> = {};
    if (body.model !== undefined) {
      if (!validWaModel(body.model)) return done(400, { error: "the model must be a Claude model id, like claude-opus-5-6" });
      change.model = body.model.trim();
    }
    if (body.effort !== undefined) {
      if (!validWaEffort(body.effort)) return done(400, { error: `the effort must be one of ${WA_EFFORTS.join(", ")}` });
      change.effort = body.effort;
    }
    if (!Object.keys(change).length) return done(400, { error: "send a model or an effort" });
    // Over what the file holds, its other keys kept; a file that doesn't read is replaced, which is how it's fixed.
    const next = { ...accountClaude(claudeHome).saved, ...change, updatedAt: new Date(deps.now?.() ?? Date.now()).toISOString() };
    const file = join(claudeHome, "claude.json");
    try {
      mkdirSync(home, { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, file); // the watcher reads it before each call: it sees the old file or the new one, never half
    } catch (e) {
      return done(500, { error: `Couldn't write claude.json: ${(e as Error).message}` });
    }
    const a = accountClaude(claudeHome);
    return done(200, { ok: true, ...a.claude, problem: a.problem });
  }

  if (p === "/api/whatsapp/activity") {
    if (req.method !== "GET") return done(405, { error: "use GET" });
    const days = Number(url.searchParams.get("days")) || 30;
    const activity = buildActivity(
      jsonLines(readTail(join(home, "triage.jsonl"), JSONL_TAIL)),
      jsonLines(readTail(join(home, "skipped.jsonl"), JSONL_TAIL)),
      { now: (deps.now ?? Date.now)(), days, tz: url.searchParams.get("tz") || undefined },
    );
    return done(200, activity);
  }

  if (p === "/api/whatsapp/log") {
    if (req.method !== "GET") return done(405, { error: "use GET" });
    const want = Math.min(1000, Math.max(1, Math.floor(Number(url.searchParams.get("lines")) || 200)));
    const file = deps.logFile ?? WATCHER_LOG;
    const lines = readTail(file, LOG_TAIL).split("\n").filter((l) => l.trim() !== "").slice(-want);
    return done(200, { lines, file });
  }

  if (p === "/api/whatsapp/restart") {
    if (req.method !== "POST") return done(405, { error: "use POST" });
    if (crossSite(req.headers)) return done(403, { error: "same-origin only" });
    // Dev mode on the Mac: the real watcher lives on the Pro, and dev never reaches it; dev's copy starts with Mana:dev.
    if (deps.dev) return done(200, { ok: false, dev: true, error: "Dev mode doesn't restart the watcher. Restart Mana:dev for a fresh copy." });
    const r = await (deps.restart ?? (() => kickstart(deps.label ?? LAUNCHD_LABEL)))();
    return done(r.ok ? 200 : 500, r.ok ? { ok: true } : { ok: false, error: r.error || "launchctl failed" });
  }
  return false;
}

export async function routeWhatsapp(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: WhatsappDeps): Promise<void> {
  const { sendJson } = deps;
  // Live and private: nothing here goes into a cache.
  res.setHeader("cache-control", "no-store");
  const manaSetting = (deps.mana === true || deps.watcher === true) && deps.role === "owner" && req.method === "PATCH" && url.pathname === "/api/whatsapp/chat";
  if (!manaSetting && !signedInOwner(deps.role, req.headers, deps.dev)) return sendJson(res, 403, { error: "Only the owner, signed in, can see WhatsApp." });

  if (url.pathname === "/api/whatsapp/pair") {
    if (req.method !== "GET") return sendJson(res, 405, { error: "use GET" });
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    // Mana's own account shows its own code, never the owner's.
    return void res.end(deps.ownerHome ? PAIR_PAGE.replaceAll("/api/whatsapp/", MANA_PREFIX).replace("<h1>WhatsApp</h1>", "<h1>Mana's own WhatsApp</h1>") : PAIR_PAGE);
  }

  if (url.pathname.startsWith(PROXY_PREFIX)) {
    if (req.method !== "GET" && req.method !== "POST") return sendJson(res, 405, { error: "use GET or POST" });
    const rest = url.pathname.slice(PROXY_PREFIX.length);
    // Plain path segments only: no dot segments, nothing encoded.
    if (!/^[A-Za-z0-9_~-][A-Za-z0-9._~-]*(?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$/.test(rest)) return sendJson(res, 404, { error: "not found" });
    return proxy(req, res, deps, `/${rest}`, url.search);
  }

  const alias = ALIASES[url.pathname];
  if (alias) {
    if (req.method !== alias.method) return sendJson(res, 405, { error: `use ${alias.method}` });
    return proxy(req, res, deps, alias.path, alias.query ? url.search : "");
  }

  if (await routeDisk(req, res, url, deps)) return;
  return sendJson(res, 404, { error: "not found" });
}

// The pairing page. Inline and tiny (under 4 KB, nothing external) for the slow road from Malaysia. It reads
// /status every 10 s: while the watcher shows a QR, a fresh one comes with each read; once linked, the groups and
// their numbers. Group names go in as text, never as HTML.
export const PAIR_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>WhatsApp pairing</title>
<style>[hidden]{display:none!important}body{font:16px/1.5 system-ui,-apple-system,sans-serif;max-width:26rem;margin:0 auto;padding:1.5rem}h1{font-size:1.3rem;margin:0 0 .5rem}img{display:block;width:100%;max-width:18rem;background:#fff;padding:8px;border-radius:8px;box-sizing:border-box;margin:1rem 0 .5rem}ul{padding-left:1.2rem}#h{opacity:.75}</style></head>
<body><h1>WhatsApp</h1><p id="s">Asking the watcher...</p><img id="q" alt="WhatsApp pairing QR code" hidden><p id="h" hidden>Scan from WhatsApp → Linked devices → Link a device</p><ul id="g"></ul>
<script>
const $=i=>document.getElementById(i),q=$("q");
const WAIT={loading:"WhatsApp Web is loading.","qr-wait":"WhatsApp Web is getting a code ready."};
q.onerror=()=>{q.hidden=true};
function show(t){$("s").textContent=t;q.hidden=$("h").hidden=true;$("g").textContent=""}
function groups(g){
  if(!g||typeof g!=="object")return;
  const rows=Array.isArray(g)?g:Object.entries(g).map(([name,v])=>v&&typeof v==="object"?{name,...v}:{name,count:v});
  for(const x of rows){
    const o=x&&typeof x==="object"?x:{name:String(x)};
    const n=Object.entries(o).filter(([,v])=>typeof v==="number"&&Math.abs(v)<1e9).map(([k,v])=>k+" "+v);
    const li=document.createElement("li");
    li.textContent=(o.name||o.title||o.id||"group")+(n.length?": "+n.join(", "):"");
    $("g").append(li);
  }
}
async function tick(){
  let s;
  try{const r=await fetch("/api/whatsapp/status",{cache:"no-store"});s=await r.json();if(!r.ok)throw Error(s.error||"status "+r.status)}
  catch(e){const m=String(e&&e.message||e);return show(m.charAt(0).toUpperCase()+m.slice(1)+".")}
  if(s.state==="qr"){show("Waiting for a scan.");q.src="/api/whatsapp/qr.png?t="+Date.now();q.hidden=$("h").hidden=false}
  else if(s.state==="linked"){show("Linked");groups(s.groups)}
  else show(WAIT[s.page]||WAIT[s.state]||"WhatsApp Web: "+(s.page||s.state||"unknown state"))
}
tick();setInterval(tick,10000);
</script></body></html>`;
