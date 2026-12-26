// Live change feed for open cockpit tabs (GET /api/live, Server-Sent Events).
//
// Why SSE: the cockpit is the single SQLite writer (MCP tools proxy through
// its REST endpoints), so every goals/week/parked write already passes through
// this process. File-backed project changes enter the same feed through the
// vault watcher. SSE is one-way, plain HTTP, auto-reconnecting in the browser,
// and streams fine through tailscale serve (chat already uses it).
//
// Events are scoped to the writer's login: a member never sees the owner's
// changes and vice versa.

import crypto from "node:crypto";
import type http from "node:http";
import { devSkip } from "./dev-mode";
import type { IsoWeek, OpsAddedKind } from "../types";

// publisher: chat or a background pass changed a draft (published by the server itself).
// settings: the Tools screen has a new background.
// circle: WhatsApp brought somebody in Circles a new day.
export type LiveScope = "goals" | "week" | "ideas" | "notifications" | "publisher" | "notes" | "projects" | "chat" | "settings" | "circle";

export type LiveEvent =
  // Something under `scope` changed. `origin` is the x-mana-client id of the
  // tab that made the write (null for agents/other callers), so that tab can
  // skip refetching its own change.
  // `file`: the note a notes change touched (chat's article pass), so the open note reloads.
  | { type: "change"; scope: LiveScope; origin: string | null; file?: string }
  // An agent (MCP tool) describes what it just did so open tabs can follow:
  // switch to `view`, flash `changed` rows, show `note`. `stay` keeps the
  // current pane and tab (the change filed something away). Absent from
  // announcers that predate the flag.
  // `removed`: rows the agent deleted or parked, with their title, so the list
  // can keep a struck-through ghost of each until he has seen it.
  // An agent asks the tab he's looking at to open a screen (app_open).
  | { type: "open"; href: string }
  // The chat works his screen (MCP app_look/click/type/scroll): the tab he's
  // looking at runs `req` and posts the answer to /api/live/ui/result.
  | { type: "ui"; id: string; req: UiRequest }
  | { type: "agent"; view: LiveScope; note: string; week?: IsoWeek; changed: LiveRef[]; added?: LiveRef; removed?: RemovedRef[]; stay?: boolean };

type LiveRef = { kind: OpsAddedKind; id: number };
type RemovedRef = LiveRef & { title: string };
const REF_KINDS: ReadonlySet<string> = new Set(["idea", "goal", "kr", "commitment"]);

function parseRef(v: unknown): LiveRef | null {
  if (!v || typeof v !== "object") return null;
  const { kind, id } = v as { kind?: unknown; id?: unknown };
  if (typeof kind !== "string" || !REF_KINDS.has(kind) || !Number.isInteger(id) || (id as number) <= 0) return null;
  return { kind: kind as OpsAddedKind, id: id as number };
}

function parseRemoved(v: unknown): RemovedRef | null {
  const ref = parseRef(v);
  const title = (v as { title?: unknown } | null)?.title;
  if (!ref || typeof title !== "string" || !title.trim()) return null;
  return { ...ref, title: title.trim().slice(0, 200) };
}

// Validates POST /api/live/open bodies: an in-app hash route only (#/tools/quran),
// never a URL, so an agent can move his screen but never send it elsewhere.
export function parseOpenEvent(body: Record<string, unknown>): Extract<LiveEvent, { type: "open" }> | null {
  const href = typeof body.href === "string" ? body.href.trim() : "";
  return /^#\/[\w\-/:.%]{0,200}$/.test(href) ? { type: "open", href } : null;
}

export type UiRequest =
  | { action: "look"; filter?: string }
  | { action: "click"; target: string; confirmed?: boolean }
  | { action: "type"; field: string; text: string; submit?: boolean }
  | { action: "scroll"; to: string };

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

export function parseUiRequest(body: Record<string, unknown>): UiRequest | null {
  switch (body.action) {
    case "look": return { action: "look", ...(str(body.filter, 200) ? { filter: str(body.filter, 200) } : {}) };
    case "click": return str(body.target, 300) ? { action: "click", target: str(body.target, 300), confirmed: body.confirmed === true } : null;
    case "type": return str(body.field, 300) && typeof body.text === "string" ? { action: "type", field: str(body.field, 300), text: str(body.text, 20_000), submit: body.submit === true } : null;
    case "scroll": return str(body.to, 300) ? { action: "scroll", to: str(body.to, 300) } : null;
    default: return null;
  }
}

// One answer per request: the first tab that answers wins; none in time means
// no Mana tab is open in front of him.
const waiting = new Map<string, { login: string; done: (r: unknown) => void }>();

export function requestUi(login: string, req: UiRequest, timeoutMs = 8_000): Promise<unknown> {
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => { waiting.delete(id); resolve({ error: "No Mana tab is open in front of him, so nothing on screen changed. Ask him to open Mana." }); }, timeoutMs);
    waiting.set(id, { login, done: (r) => { clearTimeout(timer); waiting.delete(id); resolve(r); } });
    publishLive(login, { type: "ui", id, req });
  });
}

/** A tab's answer to requestUi. False when the id isn't waiting for this login. */
export function answerUi(login: string, id: unknown, result: unknown): boolean {
  const w = typeof id === "string" ? waiting.get(id) : undefined;
  if (!w || w.login !== login) return false;
  w.done(result ?? null);
  return true;
}

// Validates POST /api/live/agent bodies. Returns null when malformed.
export function parseAgentEvent(body: Record<string, unknown>): Extract<LiveEvent, { type: "agent" }> | null {
  const view = body.view;
  if (view !== "goals" && view !== "week" && view !== "ideas") return null;
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 200) : "";
  if (!note) return null;
  const week = typeof body.week === "string" && /^\d{4}-W\d{2}$/.test(body.week) ? (body.week as IsoWeek) : undefined;
  const changed = Array.isArray(body.changed) ? body.changed.slice(0, 20).map(parseRef).filter((r): r is LiveRef => !!r) : [];
  const added = parseRef(body.added) ?? undefined;
  const removed = Array.isArray(body.removed) ? body.removed.slice(0, 20).map(parseRemoved).filter((r): r is RemovedRef => !!r) : [];
  const stay = typeof body.stay === "boolean" ? body.stay : undefined;
  return { type: "agent", view, note, week, changed, added, ...(removed.length ? { removed } : {}), stay };
}

interface LiveClient {
  res: http.ServerResponse;
  login: string;
}

const clients = new Set<LiveClient>();

// Proxies and the browser drop idle streams; a comment line every 25s keeps
// the connection warm. unref() so the timer never holds the process open.
// Dev mode runs no timers; EventSource reconnects by itself if a stream drops.
if (!devSkip("live-feed SSE keep-alive ping (25s)")) setInterval(() => {
  for (const c of clients) {
    try { c.res.write(": ping\n\n"); } catch { clients.delete(c); }
  }
}, 25_000).unref();

export function openLiveStream(req: http.IncomingMessage, res: http.ServerResponse, login: string): void {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    "connection": "keep-alive",
    "x-accel-buffering": "no",
  });
  // Reconnect quickly after a deploy restart.
  res.write("retry: 2000\n\n");
  const client: LiveClient = { res, login };
  clients.add(client);
  req.on("close", () => clients.delete(client));
}

export function publishLive(login: string, event: LiveEvent): void {
  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const c of clients) {
    if (c.login !== login) continue;
    try { c.res.write(line); } catch { clients.delete(c); }
  }
}

// Which planner list a successful write touched, by REST path. Anything not
// listed is not a planner write and publishes nothing.
export function liveScopeForPath(method: string | undefined, p: string): LiveScope | null {
  if (!method || method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
  if (/^\/api\/(goals|key-results)(\/|$)/.test(p)) return "goals";
  if (/^\/api\/commitments(\/|$)/.test(p)) return "week";
  if (/^\/api\/ideas(\/|$)/.test(p)) return "ideas";
  // Notification writes (agents posting cards, read/dismiss from another
  // device) and inbox writes (agent handoffs become notifications) refresh
  // the Notifications list and sidebar dot without a reload.
  if (/^\/api\/(notifications|inbox)(\/|$)/.test(p)) return "notifications";
  return null;
}
