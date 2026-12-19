// What the WhatsApp watcher may do on the owner's side of Mana, per chat as he switches it on under What Claude can do
// (tools/whatsapp/README.md, "What Claude can do"): add a task to this week for an issue that needs him, and write a
// note per issue with Claude's plan. Claude runs with no tools: it proposes both in its triage answer, and the
// watcher calls these routes only for what the chat allows.
//
//   POST /api/whatsapp/actions/task    { key, title, links? }          → { ok, id, added }
//   POST /api/whatsapp/actions/note    { key, title, full, section? }  → { ok, name, added, appended }
//   POST /api/whatsapp/actions/notify  { key, title, body?, chat? }    → { ok, id, added }
//   POST /api/whatsapp/actions/clear   { key }                         → { ok, cleared }
//
// notify puts what the watcher couldn't do in the owner's Notifications (tools/whatsapp/lib/notices.mjs): a send, a voice
// note's post-back, a chat's sheet, reading at all. One card per key, ever (db.ts notify's dedup key, whatsapp:<key>),
// so a retry, or the same failure told twice, adds nothing. Its button opens the chat in the WhatsApp page, or the
// page's Dashboard for a card with no chat. clear takes away the live cards whose key starts with key: what they said
// is over (WhatsApp reads again, the sheet took the rows).
//
// Only the watcher: a request from this machine that came through no door (no signed-in login), carrying
// WA_COCKPIT_SECRET from the watcher's env file as x-mana-secret, the secret the cockpit already sends the watcher.
//
// key names the issue, "Automation Check#14" (lib/actions.mjs in the watcher). One task per issue, ever: an update
// never adds a second one, nor brings back one the owner deleted. One note per issue: the first call writes `full`, a
// later one appends `section` (an update's dated part) unless the note holds it already, so a retry changes nothing.
// A note that's gone (deleted) is written again from `full`. Which task and note belong to which issue is kept in the
// watcher's folder, actions.json, written whole and renamed into place; renaming a note in Notes renames it there
// (renameActionNote). Kept a year.

import type http from "node:http";
import type { NotificationAction } from "../types";
import { createHash, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cockpitSecret, readJsonBody } from "./whatsapp";

type SendJson = (res: http.ServerResponse, code: number, obj: unknown) => void;

/** As the watcher's own check (tools/whatsapp/lib/drafts.mjs MIN_SECRET). */
export const MIN_SECRET = 16;
export const KEEP_MS = 365 * 86_400_000;
export const MAX_ISSUES = 3000;
export const TITLE_CHARS = 120;
export const LABEL_CHARS = 60;
export const MAX_LINKS = 4;
export const NOTE_CHARS = 40_000;
export const SECTION_CHARS = 20_000;
export const CARD_TITLE_CHARS = 200;
export const CARD_BODY_CHARS = 300;
const MAX_BODY = 128 * 1024;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The secret, at least MIN_SECRET characters, compared in constant time (both sides hashed, so lengths match). */
export function secretMatches(expected: string, given: unknown): boolean {
  if (expected.length < MIN_SECRET || typeof given !== "string" || !given) return false;
  return timingSafeEqual(createHash("sha256").update(expected).digest(), createHash("sha256").update(given).digest());
}

/** One line, no link syntax and no addresses: the words Claude proposed, which read other people's messages, can't
 *  put a link in the owner's week. At most max characters. */
export function plainTitle(v: unknown, max = TITLE_CHARS): string {
  const s = String(v ?? "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/[[\]()<>`*_~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** The links a task carries after its words: the chat, the sheet row, the note. An http(s) address with no spaces;
 *  parentheses encoded so the markdown link stays whole. Others are dropped. */
export function cleanLinks(v: unknown): Array<{ label: string; url: string }> {
  const out: Array<{ label: string; url: string }> = [];
  for (const l of Array.isArray(v) ? v : []) {
    if (!isObject(l)) continue;
    const label = plainTitle(l.label, LABEL_CHARS);
    const url = String(l.url ?? "").trim().replace(/\(/g, "%28").replace(/\)/g, "%29");
    if (!label || url.length > 600 || !/^https?:\/\/[^\s<>"]+$/i.test(url)) continue;
    out.push({ label, url });
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}

/** Words on one line, control characters gone, at most max characters. */
export function oneLine(v: unknown, max: number): string {
  // eslint-disable-next-line no-control-regex
  const s = String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** The WhatsApp page open at a chat, as its address after the # (client/src/lib/tool-routes.ts requestedChat). */
export const chatHash = (chat: string): string => `#/app/whatsapp?chat=${encodeURIComponent(chat)}`;
/** The WhatsApp page's Dashboard (requestedDashboard): Restart, linking WhatsApp again, the failed sends. */
export const DASHBOARD_HASH = "#/app/whatsapp?view=dashboard";

/** The task as the Week page shows it: the words, then the links in brackets, "Fix the emails (Ops, No 14, plan)". */
export function taskTitle(title: string, links: Array<{ label: string; url: string }>): string {
  return links.length ? `${title} (${links.map((l) => `[${l.label}](${l.url})`).join(", ")})` : title;
}

// ── which task and note belong to which issue ────────────────────────────────────────────────────────────────

export interface IssueActions { task?: number; note?: string; at: number }

const indexFile = (home: string): string => join(home, "actions.json");

export function readActions(home: string): Record<string, IssueActions> {
  let raw: unknown = null;
  try { raw = JSON.parse(readFileSync(indexFile(home), "utf8")) as unknown; } catch { return {}; }
  const issues = isObject(raw) && isObject(raw.issues) ? raw.issues : {};
  const out: Record<string, IssueActions> = {};
  for (const [key, v] of Object.entries(issues)) {
    if (!isObject(v)) continue;
    const at = Number(v.at);
    out[key] = {
      ...(Number.isInteger(v.task) && (v.task as number) > 0 ? { task: v.task as number } : {}),
      ...(typeof v.note === "string" && v.note ? { note: v.note } : {}),
      at: Number.isFinite(at) && at > 0 ? at : 0,
    };
  }
  return out;
}

export function writeActions(home: string, issues: Record<string, IssueActions>, now: number): void {
  const kept = Object.entries(issues)
    .filter(([, v]) => now - v.at < KEEP_MS)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_ISSUES);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = indexFile(home);
  const tmp = `${file}.${process.pid}.${now}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ issues: Object.fromEntries(kept) }, null, 1)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

/** A note renamed in Notes (its title changed): the issue it belongs to follows it. */
export function renameActionNote(home: string, from: string, to: string, now = Date.now()): void {
  if (!from || !to || from === to) return;
  const issues = readActions(home);
  let changed = false;
  for (const v of Object.values(issues)) if (v.note === from) { v.note = to; changed = true; }
  if (changed) writeActions(home, issues, now);
}

// ── the notes ────────────────────────────────────────────────────────────────────────────────────────────────

export type Appended = "appended" | "same" | "missing";

/** createNote and appendNote on a Notes folder. name: the file a title gets (the cockpit's noteSlug and freeNoteName);
 *  written: told each note written, for the open tabs. A new note never takes an existing file's place ("wx"). */
export function noteFiles(o: { dir: () => string; name: (dir: string, title: string) => Promise<string>; written?: (name: string) => void }) {
  return {
    async createNote(title: string, markdown: string): Promise<string> {
      const dir = o.dir();
      await mkdir(dir, { recursive: true });
      for (let tries = 0; ; tries++) {
        const name = await o.name(dir, title);
        try { await writeFile(join(dir, name), markdown, { encoding: "utf8", flag: "wx" }); } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EEXIST" && tries < 5) continue;
          throw e;
        }
        o.written?.(name);
        return name;
      }
    },
    /** The text at the note's end, after a blank line; "same" when the note holds it already (a retry). */
    async appendNote(name: string, text: string): Promise<Appended> {
      if (!/^[^./\\\0][^/\\\0]*\.md$/i.test(name)) return "missing";
      const file = join(o.dir(), name);
      let content: string;
      try { content = await readFile(file, "utf8"); } catch { return "missing"; }
      const add = text.trim();
      if (content.includes(add)) return "same";
      await writeFile(file, `${content.trimEnd()}\n\n${add}\n`, "utf8");
      o.written?.(name);
      return "appended";
    },
  };
}

// ── the routes ───────────────────────────────────────────────────────────────────────────────────────────────

export interface ActionsDeps {
  /** The watcher's folder: actions.json, and the env file with WA_COCKPIT_SECRET. */
  home: string;
  /** The connection came from this machine (lib/local-origin.ts). */
  fromHere: boolean;
  env?: NodeJS.ProcessEnv;
  sendJson: SendJson;
  now?: () => number;
  /** Adds the task to the owner's week, title as the Week page shows it and words without the links (for the goal
   *  filer); its id. */
  addTask: (title: string, words: string) => number;
  /** Writes a new note in the owner's Notes; its file name. */
  createNote: (title: string, markdown: string) => Promise<string>;
  /** Appends text to a note: "missing" when it's gone, "same" when it holds the text already. */
  appendNote: (name: string, text: string) => Promise<Appended>;
  /** Posts a card in the owner's Notifications (db.ts notify, kind whatsapp); its id, or 0 when its key was used before. */
  notify: (card: { dedupKey: string; title: string; body: string | null; action: NotificationAction }) => number;
  /** Takes away the owner's live cards whose dedup key starts with prefix; how many. */
  clear: (prefix: string) => number;
}

const ROUTES = new Set(["task", "note", "notify", "clear"]);
const PREFIX = "/api/whatsapp/actions/";

function issueKey(v: unknown): string {
  const key = typeof v === "string" ? v.trim() : "";
  return key.length <= 200 && !CONTROL.test(key) ? key : "";
}

export async function routeWhatsappActions(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: ActionsDeps): Promise<void> {
  const { sendJson } = deps;
  res.setHeader("cache-control", "no-store");
  const name = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : "";
  const kind = ROUTES.has(name) ? name : "";
  if (!kind) return sendJson(res, 404, { error: "not found" });
  if (req.method !== "POST") return sendJson(res, 405, { error: "use POST" });
  // The watcher only: this machine, no door's login, and the secret.
  const login = String(req.headers["tailscale-user-login"] ?? "").trim();
  if (!deps.fromHere || login || !secretMatches(cockpitSecret(deps.home, deps.env), req.headers["x-mana-secret"])) {
    return sendJson(res, 403, { error: "only the WhatsApp watcher" });
  }
  let body: unknown;
  try { body = await readJsonBody(req, MAX_BODY); } catch { return sendJson(res, 400, { error: "send JSON" }); }
  if (!isObject(body)) return sendJson(res, 400, { error: "send JSON" });
  const key = issueKey(body.key);
  if (!key) return sendJson(res, 400, { error: "key must name the issue, in at most 200 characters" });
  const now = (deps.now ?? Date.now)();

  if (kind === "notify") {
    const title = oneLine(body.title, CARD_TITLE_CHARS);
    if (!title) return sendJson(res, 400, { error: "title is empty" });
    const chat = typeof body.chat === "string" ? body.chat.trim() : "";
    if (chat.length > 200 || CONTROL.test(chat)) return sendJson(res, 400, { error: "chat must be the chat's name, in at most 200 characters" });
    const action: NotificationAction = chat
      ? { type: "mode", mode: "whatsapp", hash: chatHash(chat), label: "Open the chat" }
      : { type: "mode", mode: "whatsapp", hash: DASHBOARD_HASH, label: "Open WhatsApp" };
    try {
      const id = deps.notify({ dedupKey: `whatsapp:${key}`, title, body: oneLine(body.body, CARD_BODY_CHARS) || null, action });
      return sendJson(res, 200, { ok: true, id, added: id > 0 });
    } catch (e) {
      return sendJson(res, 500, { error: `Couldn't post it: ${(e as Error).message}` });
    }
  }
  if (kind === "clear") {
    try {
      return sendJson(res, 200, { ok: true, cleared: deps.clear(`whatsapp:${key}`) });
    } catch (e) {
      return sendJson(res, 500, { error: `Couldn't clear them: ${(e as Error).message}` });
    }
  }

  if (kind === "task") {
    const title = plainTitle(body.title);
    if (!title) return sendJson(res, 400, { error: "title is empty" });
    const had = readActions(deps.home);
    const known = had[key];
    if (known?.task) return sendJson(res, 200, { ok: true, id: known.task, added: false });
    let id: number;
    try { id = deps.addTask(taskTitle(title, cleanLinks(body.links)), title); } catch (e) {
      return sendJson(res, 500, { error: `Couldn't add the task: ${(e as Error).message}` });
    }
    // Read again: nothing else writes between, but the note's route may have.
    const issues = readActions(deps.home);
    issues[key] = { ...issues[key], task: id, at: now };
    try { writeActions(deps.home, issues, now); } catch (e) {
      return sendJson(res, 500, { error: `Added task ${id}, but couldn't remember it: ${(e as Error).message}` });
    }
    return sendJson(res, 200, { ok: true, id, added: true });
  }

  const title = typeof body.title === "string" ? body.title.replace(/\s+/g, " ").trim() : "";
  const full = typeof body.full === "string" ? body.full.trim() : "";
  const section = typeof body.section === "string" ? body.section.trim() : "";
  if (!title || title.length > 200) return sendJson(res, 400, { error: "title must be one line of at most 200 characters" });
  if (!full || full.length > NOTE_CHARS) return sendJson(res, 400, { error: `full must be the note, at most ${NOTE_CHARS} characters` });
  if (section.length > SECTION_CHARS) return sendJson(res, 400, { error: `section must be at most ${SECTION_CHARS} characters` });
  const known = readActions(deps.home)[key];
  try {
    if (known?.note) {
      if (!section) return sendJson(res, 200, { ok: true, name: known.note, added: false, appended: false });
      const r = await deps.appendNote(known.note, section);
      if (r !== "missing") {
        const issues = readActions(deps.home);
        issues[key] = { ...issues[key], note: known.note, at: now };
        writeActions(deps.home, issues, now);
        return sendJson(res, 200, { ok: true, name: known.note, added: false, appended: r === "appended" });
      }
    }
    const name = await deps.createNote(title, `${full}\n`);
    const issues = readActions(deps.home);
    issues[key] = { ...issues[key], note: name, at: now };
    writeActions(deps.home, issues, now);
    return sendJson(res, 200, { ok: true, name, added: true, appended: false });
  } catch (e) {
    return sendJson(res, 500, { error: `Couldn't write the note: ${(e as Error).message}` });
  }
}
