// What the WhatsApp watcher may do on the owner's side of Mana (tools/whatsapp/README.md): add a task to this week, write
// a note, send a project a brief, post a card in Notifications, have a message to Mana answered, and have an app's code
// looked into.
//
//   GET  /api/whatsapp/actions/apps                                    → { apps: [{ id, name, about, aliases }] }, the active ones
//   POST /api/whatsapp/actions/task    { key, title, links?, from? }   → { ok, id, added }
//   POST /api/whatsapp/actions/note    { key, title, full, section? }  → { ok, name, added, appended }
//   POST /api/whatsapp/actions/brief   { key, account, chat, project?, from, title, problem, wants, questions?,
//                                        said: [{ at, sender, text }], sheet?: { no, name?, tab?, link? } }
//                                                                      → { ok, sent, added, id?, to? }
//   POST /api/whatsapp/actions/notify  { key, title, body?, chat? }    → { ok, id, added }
//   POST /api/whatsapp/actions/clear   { key }                         → { ok, cleared }
//   POST /api/whatsapp/actions/assistant { key, chat, messages: [{ id, at, text, picture?, quote?, forwarded? }], model?, effort? }
//                                                                      → { ok, answer, costUsd? } or { error, retry }
//   POST /api/whatsapp/actions/room    { key, account, chat, sender, thread: [{ id, at, sender, text, picture?, mine?, owner? }],
//                                        asks: [ids], sheet, project, instructions, model?, effort? }
//                                                                      → { ok, answer, did, costUsd? } or { error, retry, did? }
//   POST /api/whatsapp/actions/look    { key, account?, chat, app, issues: [{ n, problem, who, no?, known?: { no, answer },
//                                        open?: [{ no, answer? }] }], messages: [{ id, at, sender, text }], instructions? }
//                                                                      → { ok, text, items: [{ n, kind, says }], reply, asOf, costUsd? }
//                                                                        or { error, retry }
//
// assistant is the owner's own chat with Mana, no other: what he wrote, answered by the cockpit's chat with his memory
// and its tools (lib/whatsapp-assistant.ts). room is any other chat: whoever called Mana there gets an answer from a
// Claude that has that chat's tools and nothing else of the owner's (lib/whatsapp-room.ts). asks are the ids of the
// messages to answer. In both, picture is the photo a message carries, { key, type }: key names the file in the watcher that
// asks, and it's fetched from there (lib/whatsapp-pictures.ts). look reads the code of the app the issues are about (its id,
// or its name) and tells the owner, and nobody else, what happens there today: kind is "works", "setting", "small", "work"
// or "unclear", reply is one he can send, asOf the day of the code; what needs building also goes to the app's inbox
// (lib/whatsapp-look.ts). It may take ten minutes, longer than Node's fetch waits: asked again with the same key meanwhile,
// it answers when it's done.
//
// In all three, key names the batch of messages, the same on a retry. An error with retry: true (503)
// means nothing was started and the batch may come again; any other is final (409, or 400). did is what a room's turn
// got done: { did: "added" | "changed" | "undone" | "task" | "brief", from: [ids], no?, title? }.
//
// brief is a request for the project's agents, in its inbox (lib/whatsapp-room.ts briefText): from is who asked, title
// to questions are Mana's words, said is what people wrote, word for word. sent: false means the chat has no project in
// the directory, so nothing was sent and a note is the place for it. The owner gets a card.
//
// notify puts what the watcher couldn't do in the owner's Notifications (tools/whatsapp/lib/notices.mjs): a send, a voice
// note's post-back, a chat's sheet, reading at all. One card per key, ever (db.ts notify's dedup key, whatsapp:<key>),
// so a retry, or the same failure told twice, adds nothing. Its button opens the chat in the WhatsApp page, or the
// page's Dashboard for a card with no chat. clear takes away the live cards whose key starts with key: what they said
// is over (WhatsApp reads again, the sheet took the rows).
//
// Only the watcher, and a room's tools (mcp/src/room-tools.js): a request from this machine that came through no door
// (no signed-in login), carrying WA_COCKPIT_SECRET from the watcher's env file as x-mana-secret, the secret the cockpit
// already sends the watcher.
//
// For task, note and brief, key names the issue, "Automation Check#14" (lib/actions.mjs in the watcher). One task per
// issue, ever: an update never adds a second one, nor brings back one the owner deleted. from names who
// asked, once, as the link to the chat (nameOnce). One brief per issue too. One note per issue: the first call writes `full`, a
// later one appends `section` (an update's dated part) unless the note holds it already, so a retry changes nothing.
// A note that's gone (deleted) is written again from `full`. Which task, note and brief belong to which issue is kept in
// the watcher's folder, actions.json, written whole and renamed into place; renaming a note in Notes renames it there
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
/** His messages to Mana: at most this many in one batch, this many characters each (a longer one is cut, and says so),
 *  and room for all of it at four bytes a character, quotes included. */
export const ASSISTANT_MESSAGES = 20;
export const ASSISTANT_CHARS = 8_000;
const ASSISTANT_BODY = 2 * ASSISTANT_MESSAGES * ASSISTANT_CHARS * 4;
/** What a room gets of its chat: messages in all, those to answer, characters of the instructions, bytes for everything. */
export const ROOM_THREAD = 100;
export const ROOM_ASKS = 20;
export const ROOM_INSTRUCTIONS = 6_000;
const ROOM_BODY = 1024 * 1024;
/** A brief: characters per part, and messages of the person's that go along. */
export const BRIEF_CHARS = 4_000;
export const BRIEF_SAID = 30;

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
export const chatHash = (chat: string, account: Account = "owner"): string => `#/app/whatsapp?chat=${encodeURIComponent(chat)}${account === "mana" ? "&account=mana" : ""}`;
/** The WhatsApp page's Dashboard (requestedDashboard): Restart, linking WhatsApp again, the failed sends. */
export const DASHBOARD_HASH = "#/app/whatsapp?view=dashboard";

/** The task as the Week page shows it: the words, then the links in brackets, "Fix the emails (Ops, No 14, plan)". */
export function taskTitle(title: string, links: Array<{ label: string; url: string }>): string {
  return links.length ? `${title} (${links.map((l) => `[${l.label}](${l.url})`).join(", ")})` : title;
}

/** The task's words with who asked in them once, their name linking to the chat: where the words name them, else as
 *  "(from Dana)" at the end. from and words are plain (plainTitle). */
export function nameOnce(words: string, from: string, chatUrl?: string): string {
  if (!from) return words;
  const link = (name: string): string => (chatUrl ? `[${name}](${chatUrl})` : name);
  const first = from.split(" ")[0]!;
  if (/\p{L}/u.test(first)) {
    const [full, short] = [from, first].map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const named = new RegExp(`(?<![\\p{L}\\p{N}])(?:${full}|${short})(?![\\p{L}\\p{N}])`, "iu");
    if (named.test(words)) return words.replace(named, (name) => link(name));
  }
  return `${words} (from ${link(from)})`;
}

// ── which task, note and brief belong to which issue ────────────────────────────────────────────────────────────────

export interface IssueActions { task?: number; note?: string; brief?: number; at: number }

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
      ...(Number.isInteger(v.brief) && (v.brief as number) > 0 ? { brief: v.brief as number } : {}),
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

// ── a message's photo ────────────────────────────────────────────────────────────────────────────────────────

/** key: the watcher's name for the file, which its GET /attachment gives. */
export interface Picture { key: string; type: string }
const PICTURE_TYPES = new Map(Object.entries({ jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif" }));

/** The photo a message says it carries: undefined when it says none, null when that isn't one the watcher could have named
 *  (tools/whatsapp/lib/attachments.mjs): the file's hash with a picture's ending, and the type that goes with it. */
function pictureOf(v: unknown): Picture | null | undefined {
  if (v === undefined) return undefined;
  const key = isObject(v) && typeof v.key === "string" ? v.key : "";
  const type = PICTURE_TYPES.get(/^[a-f0-9]{64}\.([a-z]+)$/.exec(key)?.[1] ?? "");
  return type && (v as Record<string, unknown>).type === type ? { key, type } : null;
}

// ── his chat with Mana ───────────────────────────────────────────────────────────────────────────────────────

/** quote: the message he replied to, "" when none. forwarded: he passed it on, so its text is somebody else's. at: ms. */
export interface AssistantMessage { id: string; at: number; text: string; picture?: Picture; quote: string; forwarded?: true }
export interface AssistantRequest { key: string; chat: string; messages: AssistantMessage[]; model?: string; effort?: string }
/** retry: nothing was started, so the same batch may come again. */
export type AssistantReply = { ok: true; answer: string; costUsd?: number } | { error: string; retry: boolean };

const given = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const messageText = (v: unknown): string => {
  const text = (typeof v === "string" ? v : "").trim();
  return text.length > ASSISTANT_CHARS ? `${text.slice(0, ASSISTANT_CHARS).trimEnd()} [cut here: the message goes on]` : text;
};

/** The batch in a request, or what's wrong with it. A message with nothing to read (a sticker) is left out. */
export function assistantRequest(key: string, body: Record<string, unknown>): AssistantRequest | { error: string } {
  const list = body.messages;
  if (!Array.isArray(list) || !list.length || list.length > ASSISTANT_MESSAGES) return { error: `messages must be a list of 1 to ${ASSISTANT_MESSAGES}` };
  const messages: AssistantMessage[] = [];
  for (const m of list) {
    const picture = isObject(m) ? pictureOf(m.picture) : null;
    if (!isObject(m) || typeof m.text !== "string" || !Number.isFinite(m.at) || picture === null) return { error: "each message is { id, at, text, picture?: { key, type }, quote?, forwarded? }" };
    const quote = messageText(isObject(m.quote) ? m.quote.text : m.quote);
    const text = messageText(m.text);
    if (text || quote || picture) messages.push({ id: String(m.id ?? ""), at: Number(m.at), text, ...(picture ? { picture } : {}), quote, ...(m.forwarded ? { forwarded: true } : {}) });
  }
  return { key, chat: given(body.chat), messages, ...(given(body.model) ? { model: given(body.model) } : {}), ...(given(body.effort) ? { effort: given(body.effort) } : {}) };
}

// ── any other chat, and briefs ───────────────────────────────────────────────────────────────────────────────

/** Whose WhatsApp the chat is on: his own account, or Mana's. */
export type Account = "owner" | "mana";
/** mine: written on the account the chat is on. owner: the owner's own, by the watcher's word and not by a name. at: ms. */
export interface RoomMessage { id: string; at: number; sender: string; text: string; picture?: Picture; mine?: true; owner?: true; /** Mana drafted it and the owner sent it as his own. */ drafted?: true }
/** asks: the ids of the messages to answer, in the thread's order. sheet: whether the chat has a sheet. instructions: the
 *  owner's, for this chat. */
export interface RoomRequest {
  key: string; account: Account; chat: string; sender: string; thread: RoomMessage[]; asks: string[];
  sheet: boolean; project: string; instructions: string; model?: string; effort?: string;
}
/** What a turn got done, for whose messages (from). no: the sheet row's number. */
export interface RoomDid { did: "added" | "changed" | "undone" | "task" | "brief"; from: string[]; no?: string; title?: string }
/** retry: nothing was started, so the same batch may come again. */
export type RoomReply = { ok: true; answer: string; did: RoomDid[]; costUsd?: number } | { error: string; retry: boolean; did?: RoomDid[] };

const accountOf = (v: unknown): Account | null => (v === "owner" || v === "mana" ? v : null);
const chatName = (v: unknown): string => { const s = given(v); return s.length <= 200 && !CONTROL.test(s) ? s : ""; };

/** The room in a request, or what's wrong with it. Every ask has to be a message of the thread with someone's name on it:
 *  who asked for something is known from here alone. */
export function roomRequest(key: string, body: Record<string, unknown>): RoomRequest | { error: string } {
  const account = accountOf(body.account);
  const chat = chatName(body.chat);
  if (!account) return { error: "account must be owner or mana" };
  if (!chat) return { error: "chat must be the chat's name, in at most 200 characters" };
  if (!Array.isArray(body.thread) || !body.thread.length || body.thread.length > ROOM_THREAD) return { error: `thread must be a list of 1 to ${ROOM_THREAD}` };
  const thread: RoomMessage[] = [];
  for (const m of body.thread) {
    const picture = isObject(m) ? pictureOf(m.picture) : null;
    if (!isObject(m) || typeof m.text !== "string" || !Number.isFinite(m.at) || !given(m.id) || thread.some((x) => x.id === given(m.id)) || picture === null) return { error: "each message in thread is { id, at, sender, text, picture?: { key, type }, mine?, owner?, drafted? }, with an id of its own" };
    thread.push({ id: given(m.id), at: Number(m.at), sender: oneLine(m.sender, LABEL_CHARS), text: messageText(m.text), ...(picture ? { picture } : {}), ...(m.mine === true ? { mine: true } : {}), ...(m.owner === true ? { owner: true } : {}), ...(m.mine === true && m.drafted === true ? { drafted: true } : {}) });
  }
  const asks = Array.isArray(body.asks) ? [...new Set(body.asks.map(given))] : [];
  if (!asks.length || asks.length > ROOM_ASKS || !asks.every((id) => thread.some((m) => m.id === id))) return { error: `asks must be 1 to ${ROOM_ASKS} ids of messages in thread` };
  return {
    key, account, chat, sender: oneLine(body.sender, LABEL_CHARS), thread, asks: thread.filter((m) => asks.includes(m.id)).map((m) => m.id), sheet: body.sheet === true,
    project: oneLine(body.project, 200), instructions: given(body.instructions).slice(0, ROOM_INSTRUCTIONS),
    ...(given(body.model) ? { model: given(body.model) } : {}), ...(given(body.effort) ? { effort: given(body.effort) } : {}),
  };
}

/** A request for a project's agents. from: who asked. said: what people wrote, word for word. */
export interface BriefRequest {
  key: string; account: Account; chat: string; project: string; from: string; title: string; problem: string; wants: string; questions: string;
  said: Array<{ at: number; sender: string; text: string }>; sheet?: { no: string; name: string; tab: string; link: string };
}
/** Where a brief goes: the project's name, and send puts it in its inbox and answers with its id. */
export interface BriefTo { to: string; send: () => number }

export function briefRequest(key: string, body: Record<string, unknown>): BriefRequest | { error: string } {
  const account = accountOf(body.account ?? "owner");
  const chat = chatName(body.chat);
  const from = oneLine(body.from, LABEL_CHARS);
  const part = (v: unknown): string => { const s = given(v); return s.length > BRIEF_CHARS ? `${s.slice(0, BRIEF_CHARS - 1).trimEnd()}…` : s; };
  const title = oneLine(body.title, TITLE_CHARS);
  const [problem, wants] = [part(body.problem), part(body.wants)];
  if (!account || !chat || !from) return { error: "a brief needs its chat and who it's from" };
  if (!title || !(problem || wants)) return { error: "a brief needs a title, and a problem or what they want" };
  const said = (Array.isArray(body.said) ? body.said : []).filter((m): m is Record<string, unknown> => isObject(m) && !!given(m.text)).slice(-BRIEF_SAID)
    .map((m) => ({ at: Number.isFinite(m.at) ? Number(m.at) : 0, sender: oneLine(m.sender, LABEL_CHARS) || from, text: messageText(m.text) }));
  const row = isObject(body.sheet) ? body.sheet : null;
  const link = given(row?.link);
  return {
    key, account, chat, project: oneLine(body.project, 200), from, title, problem, wants, questions: part(body.questions), said,
    ...(row && oneLine(row.no, 40) ? { sheet: { no: oneLine(row.no, 40), name: oneLine(row.name, 120), tab: oneLine(row.tab, 120), link: /^https:\/\/docs\.google\.com\/[^\s<>"]{1,500}$/.test(link) ? link : "" } } : {}),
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
  /** The cockpit's own address, for a task's link to its chat; without it a room's task has none. */
  publicUrl?: string | null;
  /** Writes a new note in the owner's Notes; its file name. */
  createNote: (title: string, markdown: string) => Promise<string>;
  /** Appends text to a note: "missing" when it's gone, "same" when it holds the text already. */
  appendNote: (name: string, text: string) => Promise<Appended>;
  /** Posts a card in the owner's Notifications (db.ts notify, kind whatsapp); its id, or 0 when its key was used before. */
  notify: (card: { dedupKey: string; title: string; body: string | null; action: NotificationAction }) => number;
  /** Takes away the owner's live cards whose dedup key starts with prefix; how many. */
  clear: (prefix: string) => number;
  /** Answers his messages to Mana (lib/whatsapp-assistant.ts). */
  assistant: (batch: AssistantRequest) => Promise<AssistantReply>;
  /** Answers in any other chat (lib/whatsapp-room.ts). Tests stand in for it, and for the next. */
  room?: (req: RoomRequest) => Promise<RoomReply>;
  /** Finds the project a brief is for; null when the chat has none in the directory. */
  brief?: (req: BriefRequest) => Promise<BriefTo | null>;
}

const ROUTES = new Set(["apps", "task", "note", "brief", "notify", "clear", "assistant", "room", "look"]);
const PREFIX = "/api/whatsapp/actions/";

function issueKey(v: unknown): string {
  const key = typeof v === "string" ? v.trim() : "";
  return key.length <= 200 && !CONTROL.test(key) ? key : "";
}

/** Whether the watcher is asking: this machine, no door's login, and the secret. */
export function fromWatcher(o: { home: string; fromHere: boolean; env?: NodeJS.ProcessEnv }, headers: http.IncomingHttpHeaders): boolean {
  return o.fromHere && !String(headers["tailscale-user-login"] ?? "").trim() && secretMatches(cockpitSecret(o.home, o.env), headers["x-mana-secret"]);
}

export async function routeWhatsappActions(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: ActionsDeps): Promise<void> {
  const { sendJson } = deps;
  res.setHeader("cache-control", "no-store");
  const name = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : "";
  const kind = ROUTES.has(name) ? name : "";
  if (!kind) return sendJson(res, 404, { error: "not found" });
  const method = kind === "apps" ? "GET" : "POST";
  if (req.method !== method) return sendJson(res, 405, { error: `use ${method}` });
  if (!fromWatcher(deps, req.headers)) {
    return sendJson(res, 403, { error: "only the WhatsApp watcher" });
  }
  if (kind === "apps") return sendJson(res, 200, { apps: (await import("./whatsapp-look")).appList() });
  let body: unknown;
  try { body = await readJsonBody(req, kind === "assistant" ? ASSISTANT_BODY : ["room", "brief", "look"].includes(kind) ? ROOM_BODY : MAX_BODY); } catch { return sendJson(res, 400, { error: "send JSON" }); }
  if (!isObject(body)) return sendJson(res, 400, { error: "send JSON" });
  const key = issueKey(body.key);
  if (!key) return sendJson(res, 400, { error: "key must name the issue, in at most 200 characters" });
  if (kind === "assistant") {
    const batch = assistantRequest(key, body);
    if ("error" in batch) return sendJson(res, 400, { ...batch, retry: false });
    const reply: AssistantReply = batch.messages.length ? await deps.assistant(batch) : { ok: true, answer: "" };
    return sendJson(res, "ok" in reply ? 200 : reply.retry ? 503 : 409, reply);
  }
  if (kind === "room") {
    const ask = roomRequest(key, body);
    if ("error" in ask) return sendJson(res, 400, { ...ask, retry: false });
    // Loaded with the first one: it opens the database, which nothing else here does.
    const reply = await (deps.room ?? (await import("./whatsapp-room")).roomsOf(deps.home))(ask);
    return sendJson(res, "ok" in reply ? 200 : reply.retry ? 503 : 409, reply);
  }
  if (kind === "look") {
    const looks = await import("./whatsapp-look");
    const ask = looks.lookRequest(key, body);
    if ("error" in ask) return sendJson(res, 400, { ...ask, retry: false });
    const reply = await looks.looksOf(deps.home)(ask);
    return sendJson(res, "ok" in reply ? 200 : reply.retry ? 503 : 409, reply);
  }
  const now = (deps.now ?? Date.now)();

  if (kind === "brief") {
    const brief = briefRequest(key, body);
    if ("error" in brief) return sendJson(res, 400, brief);
    const sentBefore = (): boolean => {
      const id = readActions(deps.home)[key]?.brief;
      if (id) sendJson(res, 200, { ok: true, sent: true, added: false, id });
      return !!id;
    };
    if (sentBefore()) return;
    let to: string;
    let id: number;
    try {
      const project = await (deps.brief ?? (await import("./whatsapp-room")).briefTo)(brief);
      if (!project) return sendJson(res, 200, { ok: true, sent: false, added: false });
      // From here to the index nothing waits, so the same key asked twice at once is sent once.
      if (sentBefore()) return;
      to = project.to;
      id = project.send();
    } catch (e) {
      return sendJson(res, 500, { error: `Couldn't send the brief: ${(e as Error).message}` });
    }
    const issues = readActions(deps.home);
    issues[key] = { ...issues[key], brief: id, at: now };
    try { writeActions(deps.home, issues, now); } catch (e) {
      return sendJson(res, 500, { error: `Sent brief ${id}, but couldn't remember it: ${(e as Error).message}` });
    }
    // The brief is in the inbox whatever becomes of the card.
    try {
      deps.notify({
        dedupKey: `whatsapp:brief:${key}`, title: oneLine(`${brief.from} asked for a change in ${to}: ${brief.title}`, CARD_TITLE_CHARS),
        body: oneLine(`Nothing is built before you say so. ${brief.wants || brief.problem}`, CARD_BODY_CHARS),
        action: { type: "mode", mode: "whatsapp", hash: chatHash(brief.chat, brief.account), label: "Open the chat" },
      });
    } catch (e) { console.error(`[whatsapp:brief] no card for brief ${id}: ${(e as Error).message}`); }
    return sendJson(res, 200, { ok: true, sent: true, added: true, id, to });
  }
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
    const words = plainTitle(body.title);
    if (!words) return sendJson(res, 400, { error: "title is empty" });
    const from = plainTitle(body.from, LABEL_CHARS);
    // A room names its chat; the triage sends the chat's link itself.
    const chat = typeof body.chat === "string" ? body.chat.trim() : "";
    const own = chat && deps.publicUrl ? [{ label: chat, url: `${deps.publicUrl}/${chatHash(chat, body.account === "mana" ? "mana" : "owner")}` }] : [];
    const all = cleanLinks([...own, ...(Array.isArray(body.links) ? body.links : [])]);
    const chatUrl = from ? all.find((l) => l.url.includes("/#/app/whatsapp?chat="))?.url : undefined;
    const title = nameOnce(words, from, chatUrl);
    const links = all.filter((l) => l.url !== chatUrl);
    const had = readActions(deps.home);
    const known = had[key];
    if (known?.task) return sendJson(res, 200, { ok: true, id: known.task, added: false });
    let id: number;
    try { id = deps.addTask(taskTitle(title, links), words); } catch (e) {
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
