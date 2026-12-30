// The WhatsApp page's data and its words. Live data comes from the watcher through the cockpit: its status
// (/api/whatsapp/status), the chats with a preview each (/api/whatsapp/w/chats), one chat's messages with what Mana
// did about them (/api/whatsapp/w/messages, tools/whatsapp/lib/chats.mjs), the owner's own message (/api/whatsapp/w/send),
// the drafts' decisions, which sheets a chat has (/api/whatsapp/w/sheets), and Add chat's search of WhatsApp
// (/api/whatsapp/w/search, then /w/resolve for the chat picked). The chats' settings and the log come from the watcher's
// folder on the Pro (dashboard/src/lib/whatsapp.ts), so they show while it is down.

import {
  cleanJid, cleanPhone, phoneOf, readChatSheets, waTitle,
  type ChatDoes, type ChatSheets, type ChatType, type Replies, type SendToChat, type Voice, type WatchedChat,
} from "@shared/lib/whatsapp-model";
import { rebase, type FiledIn, type FiledIssue } from "./whatsapp-view";

export type { ChatType, SendToChat, WaClaude, WatchedChat } from "@shared/lib/whatsapp-model";

/** Per chat in /status: how the last read went, counts only. */
export interface ChatStatus {
  lastRead: string | null;
  lastNew: string | null;
  messages: number;
  waiting: number;
  lastTriage: string | null;
  /** How opening the chat went: opened, already, not-found, no-search, clicked-no-title, moved, error; ambiguous (two
   *  chats have its title and Mana doesn't know which), mismatch (the chat with its title isn't the one picked), unproven
   *  (the owner's own chat with Mana, and WhatsApp didn't show for certain that it has their number). */
  result: string | null;
  failing: { count: number; nextAt: string | null; error: string } | null;
  /** On the owner's account: Mana is in this chat with its own, so it answers from there. */
  manaHere?: boolean;
}

export interface WatcherStatus {
  /** starting, qr, linked, error; snapshot: dev's copy of production, where sends are simulated. */
  state: string;
  /** The dev copy's: when production's data was pulled. */
  snapshot?: { pulledAt: string | null } | null;
  page?: string; // what WhatsApp Web shows: loading, qr-wait, ...
  since?: string | null;
  lastError?: { at: string; step: string; message: string } | null;
  lastPoll?: string | null;
  /** Reads a watched chat within seconds of a new message (tools/whatsapp/lib/listen.mjs): the only way one is read. */
  listening?: boolean;
  /** Why it isn't listening, while it isn't, and since when. */
  listenProblem?: string | null;
  listenProblemSince?: string | null;
  /** When listening last heard a watched chat change. */
  lastChange?: string | null;
  triaging?: boolean;
  transcribing?: boolean;
  groupsProblem?: string | null;
  groups?: Record<string, ChatStatus>;
  drafts?: { pending: number; sent: number; failed: number };
  sendTo?: string[];
  /** What the triage's Claude may use: "memory" (two read-only lookups in Mana's memory) or "none". */
  triageTools?: "memory" | "none";
  /** Mana's Google address, which a sheet is shared with. null without its Google key, and in dev's copy. */
  sheetsEmail?: string | null;
}

export type DraftStatus = "pending" | "approved" | "sent" | "failed" | "rejected" | "expired" | "refused";
export type ReplyKind = "transcript" | "summary";

export interface ChatMemory { seen: number; lastRead: string | null; messages: number; waiting: number }
export interface ChatsFile {
  groups: WatchedChat[];
  /** groups.json's sendTo: the chats a draft may go to besides the watched ones. */
  sendTo?: SendToChat[];
  version: string | null;
  missing?: boolean;
  problem?: string | null;
  memory: Record<string, ChatMemory>;
  /** The name in the directory of each project a chat has, by the name the chat gives it. */
  apps?: Record<string, string>;
  /** On Mana's own account: the groups that are in the owner's list too, by their name here, with their name there. */
  shared?: Record<string, string>;
  /** Mana's own account, once it's set up: what the owner is called, for the page's switch. */
  accounts?: { owner: string } | null;
}

/** Who a chat is in WhatsApp, as the watcher knows it: its title there (when it isn't Mana's name), its id, a
 *  contact's number, and group or contact (from the id). */
export interface ChatIdentity { title?: string | null; jid?: string | null; phone?: string | null; type?: ChatType | null }

/** On the owner's account, a chat Mana is in with its own: its name there, and whether Mana talks in it (Gate). */
export interface ManaHere { name: string; access: Gate["access"] }

// ── the page's shapes (tools/whatsapp/lib/chats.mjs) ─────────────────────────────────────────────────────────────

export type VoiceStatus = "pending" | "done" | "failed" | "skipped";
/** What went back into the chat for a voice note: its draft's status, or "error" when no summary could be made. */
export interface VoiceReply { kind: ReplyKind; status: DraftStatus | "error"; draft?: string; error?: string; quote?: "set" | "fallback" }
/** A voice note on the chat page. summary: when the chat's Summary is on and Claude made one; summaryError: why not. */
export interface PageVoice { status: VoiceStatus; seconds?: number; transcript?: string; summary?: string; summaryError?: string; error?: string; reply?: VoiceReply }
export interface PageAttachment { key?: string; kind: "image" | "audio" | "video" | "file"; name?: string }
export interface PageMessage {
  id: string;
  ts: number;
  sender: string;
  /** The owner's: from their phone, the cockpit or a draft Mana sent. */
  out: boolean;
  text: string;
  /** The message it replies to, as WhatsApp quoted it. */
  quote?: string;
  /** It only repeats a voice note on the page: the note's transcript, posted into the chat. */
  posted?: boolean;
  links?: string[];
  voice?: PageVoice;
  attachment?: PageAttachment;
  avatar?: string;
  reactions?: string[];
  /** The key of what Mana did with it, in the page's batches. */
  batch?: string;
  /** The group's own line, such as who was added: a pill in the middle, from nobody. */
  notice?: boolean;
  /** The draft it went out as. dev: the dev copy only pretended to send it. */
  /** approval: the owner's words approving it in an agent's chat, when it went out on those. mana: Mana's answer to an
   *  @mana, sent on its own (a chat's Replies); answers: the message a Replies draft answered. */
  sent?: { by: "mana" | "owner" | (string & {}); draft: string; from?: string; kind?: ReplyKind; quote?: "set" | "fallback"; dev?: boolean; approval?: string; mana?: boolean; answers?: string };
  /** What a chat's Replies did about it, when there's something to say: an @mana Mana didn't answer (none: nothing to
   *  answer; error), or a question whose draft answer failed. */
  reply?: { kind: "mana" | "ask"; status: "none" | "error"; error?: string };
}
/** task: the issue has its task in the owner's week; note: its plan note's file name in Notes. */
export interface IssueDone { task?: boolean; note?: string }
/** What Mana found when it looked into a batch's issues in one project's code: still looking, why it couldn't, or what it
 *  says to the owner. Only the owner sees it. */
export interface Look { project?: string; at?: number; running?: boolean; error?: string; text?: string }
/** What Mana did with a batch of incoming messages (chats.mjs has the list). */
export type Outcome =
  /** sheets: the ones its rows are in, each row naming its own. look: one per project. key: the batch's, when it has an
   *  issue the owner is asked about. */
  | { kind: "filed"; range?: string; rows: Array<FiledIssue & IssueDone>; sheets?: FiledIn[]; look?: Look[]; key?: string }
  /** Nothing written to a sheet: issues by Mana's own numbers. */
  | { kind: "noted"; issues: Array<Pick<FiledIssue, "no" | "updated" | "asked" | "i" | "problem"> & IssueDone>; look?: Look[]; key?: string }
  | { kind: "not-issue"; reasons: string[] }
  | { kind: "sheet-off" }
  | { kind: "checked"; reason?: string }
  | { kind: "baseline" }
  | { kind: "history" }
  | { kind: "waiting"; after: number }
  | { kind: "waiting-voice"; until: number }
  | { kind: "retry"; at: number; error: string }
  /** It came in while the chat was paused, or waited for a check when it was paused: Mana didn't act on it. */
  | { kind: "paused" };
export interface PageDraft {
  id: string;
  text: string;
  from?: string;
  by?: string;
  status: DraftStatus;
  createdAt: number;
  expiresAt?: number;
  decidedAt?: number;
  sentAt?: number;
  error?: string;
  kind?: ReplyKind;
  replyTo?: string;
  /** The owner's own, typed in the cockpit. */
  direct?: boolean;
  /** The owner's words approving it in their chat with the agent that wrote it: it went out without a second ask. */
  approval?: string;
  quote?: "set" | "fallback";
  /** The dev copy's: simulated, nothing reached WhatsApp. */
  dev?: boolean;
  /** A chat's Replies: the message it answers, and who sent it (asker); mana: Mana's own answer to an @mana, which
   *  goes out on its own. Without mana it's a draft answer for the owner, which waits for them. */
  answers?: string;
  asker?: string;
  mana?: boolean;
}
/** On Mana's own account, whether it talks in a chat (tools/whatsapp/lib/gate.mjs gateView): held until the owner decides,
 *  with what they want in Claude's words and the id of the reply it suggests. "owner" is the owner's own chat with Mana,
 *  which is never held: answered like any other until they confirm on the page that it's theirs, then with their memory. */
export interface Gate {
  access: "owner" | "open" | "held" | "ignored";
  /** The owner's own chat: whether they said so, and its number. */
  confirmed?: boolean;
  phone?: string;
  kind?: ChatType;
  wants?: string;
  /** What the owner calls them, when one of the owner's chats has their number; hello: Mana told them it passes it on. */
  known?: string;
  hello?: boolean;
  addedBy?: string;
  draft?: string;
}
export type AccessDecision = "open" | "once" | "ignore" | "hold" | "mine" | "notmine";
export interface ChatPage {
  /** paused: the owner paused the chat, so Mana doesn't read or act on it. */
  chat: { name: string; kind: "watched" | "send-only"; paused?: boolean; gate?: Gate; manaHere?: ManaHere } & ChatIdentity;
  /** Oldest first. */
  messages: PageMessage[];
  batches: Record<string, Outcome>;
  drafts: PageDraft[];
  /** Older messages are kept. */
  more: boolean;
  character?: Character;
}
/** A contact or a group an AI plays for the visitors of a website, who write to it here (public Mana's sample chats; the
 *  watcher never sends this). */
export interface Character {
  typing: boolean;
  /** Who types, when the chat says: the dots stand under their name. */
  who?: { name: string; avatar?: string };
  /** It takes a message while someone types. */
  free?: boolean;
  placeholder: string;
  /** It takes no message now, so this stands where the composer was, with a way on when there is one. No text: nothing
   *  stands there. */
  left?: { text?: string; link?: string; href?: string };
  /** The chat opens at its first message, to be read from there. */
  top?: boolean;
  /** Milliseconds until it goes on by itself, so the page reads it again then. */
  next?: number;
  /** What it wants to hear about, once each: the reader reached the end, began to type, opened the chat (POST /w/cue). */
  cues?: ReadonlyArray<"end" | "typing" | "open">;
}
export interface Preview { id: string; ts: number; sender: string; out: boolean; text: string; voice?: { status: VoiceStatus; seconds?: number }; draft?: DraftStatus }
export interface ListChat extends ChatIdentity {
  name: string;
  avatar?: string;
  kind: "watched" | "send-only";
  project?: string;
  last: Preview | null;
  /** The times of its last incoming messages, for the unread count. */
  recent?: number[];
  pending: number;
  failing?: boolean;
  /** A send-only chat in groups.json's sendTo (a draft for any other was refused). */
  allowed?: boolean;
  /** A watched chat the owner paused: Mana doesn't read or act on it until they resume it. */
  paused?: boolean;
  gate?: Gate;
  manaHere?: ManaHere;
}
export interface ChatList { chats: ListChat[]; sendOnly: ListChat[] }

/** One chat WhatsApp's search found (GET /w/search): its title there, its last message or about line, its time as
 *  WhatsApp shows it, and the Mana name of a watched or send-only chat with this title or id. index: its place in the
 *  results, for /w/resolve. */
export interface SearchResult {
  index: number;
  /** Confirms the selected recent chat still matches its WhatsApp row when resolving it. */
  browseKey?: string;
  name: string;
  type: ChatType | null;
  preview: string;
  time: string;
  phone: string | null;
  jid: string | null;
  watched: string | null;
  sendOnly: string | null;
}
export interface SearchAnswer { q: string; results: SearchResult[] }
/** The chat picked, opened in WhatsApp Web (POST /w/resolve): its title, and its id and number when it showed them. */
export interface Resolved { name: string; type: ChatType | null; jid: string | null; phone: string | null }

/** An answer in one shape. demo: public Mana took the request and did nothing; dev: the dev copy refused it. */
export interface Answer<T> { ok: boolean; status: number; data: T | null; error: string; demo: boolean; dev: boolean }

export const DEMO_TOAST = "Demo: nothing is sent";
/** Longest message the watcher sends (MAX_TEXT in tools/whatsapp/lib/drafts.mjs). */
export const MAX_TEXT = 4000;

function humanError(status: number, error: unknown): string {
  const s = typeof error === "string" ? error.trim() : "";
  // The cockpit's own answers when the watcher is down or stuck; the watcher's own 503s (WhatsApp Web not linked)
  // say what's wrong in words.
  if (status === 503 && (!s || /watcher not running/i.test(s))) return "The watcher isn't running.";
  if (status === 504 && (!s || /watcher not answering/i.test(s))) return "The watcher isn't answering.";
  if (!s) return status ? `Something went wrong (${status}). Try again.` : "Something went wrong. Try again.";
  const t = s.charAt(0).toUpperCase() + s.slice(1);
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** Whose WhatsApp the page shows: the owner's, or Mana's own (its routes are the same under /api/whatsapp-mana/). The
 *  page sets it before it asks anything; every address goes through waUrl, and a call keeps the account it began with. */
export type Account = "owner" | "mana";
let account: Account = "owner";
export const currentAccount = (): Account => account;
export function setAccount(next: Account): void { account = next; }
export const waUrl = (url: string, of: Account = account): string => (of === "mana" ? url.replace(/^\/api\/whatsapp\//, "/api/whatsapp-mana/") : url);

export async function ask<T>(method: string, url: string, body?: unknown, of: Account = account): Promise<Answer<T>> {
  try {
    const r = await fetch(waUrl(url, of), {
      method,
      cache: "no-store",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await r.json().catch(() => null)) as T | null;
    const flags = data && typeof data === "object" && !Array.isArray(data) ? (data as { ok?: unknown; error?: unknown; demo?: unknown; dev?: unknown }) : null;
    const demo = flags?.demo === true;
    const dev = flags?.dev === true;
    const ok = r.ok && !demo && flags?.ok !== false;
    return { ok, status: r.status, data, error: ok || demo ? "" : humanError(r.status, flags?.error), demo, dev };
  } catch {
    return { ok: false, status: 0, data: null, error: "Couldn't reach Mana. Check the connection and try again.", demo: false, dev: false };
  }
}

/** Whether Mana's own account talks in a chat: let in (its suggested reply goes out), answered once, ignored or held; or
 *  that it's the owner's own chat (mine), or isn't after all (notmine). */
export const decideAccess = (chat: string, decision: AccessDecision): Promise<Answer<{ gate: Gate }>> =>
  ask("POST", "/api/whatsapp/w/access", { chat, decision });

/** One chat's choices, changed by its name (PATCH /api/whatsapp/chat). read: how reading new instructions went ("off": no
 *  Claude runs here), with problem saying why it failed; asks: the choices the text talks about that only the page sets.
 *  was: the file's version before this change, null when something else changed it meanwhile. */
export interface ChatPatched {
  chat: string; replies: Replies; voice?: Voice; does: ChatDoes | null;
  read?: "ok" | "failed" | "off"; problem?: string; asks?: Array<"voice" | "replies">; was: string | null; version: string;
}
/** read: have Mana read the instructions as they're saved. */
export const patchChat = (chat: string, change: { read: true } | { replies: Replies }, of: Account = account): Promise<Answer<ChatPatched>> =>
  ask("PATCH", "/api/whatsapp/chat", { chat, ...change }, of);

/** A reply the owner might send, written because he asked. Nothing is sent or kept. */
export const suggestReply = (chat: string): Promise<Answer<{ ok: boolean; text?: string }>> =>
  ask("POST", "/api/whatsapp/w/suggest", { chat }, "owner");

// ── a chat's sheets ──────────────────────────────────────────────────────────────────────────────────────────
// The owner's watcher keeps them for the chats of both accounts, so both asks go to his. The last answer per chat is
// kept, so its settings open with the lines in place the second time.

const sheetsSeen = new Map<string, ChatSheets>();
const sheetsKey = (chat: string): string => `${account}:${chat}`;
/** What the chat's sheets were when last asked, or null. */
export const sheetsKnown = (chat: string): ChatSheets | null => sheetsSeen.get(sheetsKey(chat)) ?? null;

async function askSheets(chat: string, method: "GET" | "POST", url: string, body?: unknown): Promise<Answer<ChatSheets>> {
  const key = sheetsKey(chat);
  const a = await ask<unknown>(method, url, body, "owner");
  const data = a.ok ? readChatSheets(a.data) : null;
  if (data) sheetsSeen.set(key, data);
  return { ...a, data };
}
export const loadSheets = (chat: string): Promise<Answer<ChatSheets>> =>
  askSheets(chat, "GET", `/api/whatsapp/w/sheets?account=${account}&chat=${encodeURIComponent(chat)}`);
/** The owner's word on a sheet for this chat: Mana uses it here, or doesn't. */
export const decideSheet = (chat: string, id: string, use: boolean): Promise<Answer<ChatSheets>> =>
  askSheets(chat, "POST", "/api/whatsapp/w/sheets/decide", { account, chat, id, use });

// ── where an issue goes ──────────────────────────────────────────────────────────────────────────────────────
/** Where an issue Mana wasn't sure about can go: his projects, and the sheets for problems that no project has. */
export interface Places { projects: Array<{ id: number | string; name: string }>; sheets: Array<{ id: string; name: string }> }
export type PlaceTo = { app: string } | { sheet: string } | null;
let places: Promise<Answer<Places>> | null = null;
/** Asked once a minute at most, however many issues wait on the page. */
export function loadPlaces(): Promise<Answer<Places>> {
  if (!places) {
    places = ask<Places>("GET", "/api/whatsapp/w/places", undefined, "owner").then((a) => {
      const ok = a.ok && Array.isArray(a.data?.projects) && Array.isArray(a.data?.sheets);
      setTimeout(() => { places = null; }, ok ? 60_000 : 0);
      return { ...a, data: ok ? a.data : null };
    });
  }
  return places;
}
/** The owner says where one goes; null: nowhere. It answers once it's filed. */
export const placeIssue = (chat: string, key: string, i: number, to: PlaceTo): Promise<Answer<{ no?: number | string | null }>> =>
  ask("POST", "/api/whatsapp/w/place", { chat, key, i, to }, "owner");

// ── saving groups.json ───────────────────────────────────────────────────────────────────────────────────────────

/** What a save works on: groups.json's two lists, and the version they were read at. */
export interface ChatLists { groups: WatchedChat[]; sendTo: SendToChat[]; version: string | null }
/** A change to the lists, made on them as they are: the new lists (sendTo only when it changes), or why it can't be
 *  made, in the page's words. */
export type ChatChange = (now: ChatLists) => { groups?: WatchedChat[]; sendTo?: SendToChat[] } | string;
export interface Saved { ok: boolean; demo: boolean; error: string; lists: ChatLists | null }

/** The lists out of a GET /api/whatsapp/groups answer. */
export function listsOf(f: Pick<ChatsFile, "groups" | "sendTo" | "version"> | null | undefined): ChatLists {
  return { groups: Array.isArray(f?.groups) ? f.groups : [], sendTo: Array.isArray(f?.sendTo) ? f.sendTo : [], version: f?.version ?? null };
}

/** Saves a change over the version it was read at (PUT /api/whatsapp/groups), so a save over a newer file is refused
 *  instead of losing it. The watcher writes the file too, when a read learns a chat's WhatsApp id: on that refusal the
 *  file is read again and the same change made once more on it, before it's an error. of: the account whose file it is, for a save that
 *  waited its turn; a switch of accounts meanwhile must not send this one's chats to the other's file. */
export async function saveChange(now: ChatLists, change: ChatChange, of: Account = account): Promise<Saved> {
  let lists = now;
  for (let attempt = 0; ; attempt++) {
    const next = change(lists);
    if (typeof next === "string") return { ok: false, demo: false, error: next, lists: attempt ? lists : null };
    const a = await ask<{ ok: boolean; groups: WatchedChat[]; sendTo?: SendToChat[]; version: string }>("PUT", "/api/whatsapp/groups", {
      groups: next.groups ?? lists.groups, ...(next.sendTo ? { sendTo: next.sendTo } : {}), ...(lists.version ? { version: lists.version } : {}),
    }, of);
    if (a.demo) return { ok: false, demo: true, error: "", lists: null };
    if (a.ok && a.data) {
      return { ok: true, demo: false, error: "", lists: { groups: a.data.groups, sendTo: a.data.sendTo ?? next.sendTo ?? lists.sendTo, version: a.data.version } };
    }
    if (a.status !== 409 || attempt > 0) {
      return { ok: false, demo: false, error: a.status === 409 ? "The chats changed elsewhere. Reload the page and make the change again." : a.error, lists: attempt ? lists : null };
    }
    const f = await ask<ChatsFile>("GET", "/api/whatsapp/groups", undefined, of);
    if (!f.ok || !f.data) return { ok: false, demo: false, error: f.error, lists: null };
    lists = listsOf(f.data);
  }
}

/** A change to one watched chat, by its name as saved: my edits to it (against base, the copy they started from)
 *  over the entry as it is now, so an id the watcher learned meanwhile stays. */
export function editChat(name: string, base: WatchedChat | null, mine: WatchedChat): ChatChange {
  return (now) => {
    const at = now.groups.findIndex((g) => g.name === name);
    if (at < 0) return `${name} isn't watched any more. Reload the page.`;
    return { groups: now.groups.map((g, i) => (i === at ? rebase(base, mine, g) : g)) };
  };
}

/** The same for a send-only chat. */
export function editSendTo(name: string, base: SendToChat | null, mine: SendToChat): ChatChange {
  return (now) => {
    const at = now.sendTo.findIndex((c) => c.name === name);
    if (at < 0) return `${name} isn't in the send list any more. Reload the page.`;
    return { sendTo: now.sendTo.map((c, i) => (i === at ? rebase(base, mine, c) : c)) };
  };
}

/** A chat in Mana, watched or send-only. */
export type ManaChat = { kind: "watched"; chat: WatchedChat } | { kind: "send-only"; chat: SendToChat };

export function manaChats(l: Pick<ChatLists, "groups" | "sendTo">): ManaChat[] {
  return [...l.groups.map((chat) => ({ kind: "watched" as const, chat })), ...l.sendTo.map((chat) => ({ kind: "send-only" as const, chat }))];
}

/** The chat in Mana that is this WhatsApp chat: the same id, else the same number. Not the one named skip. */
export function sameChat(l: Pick<ChatLists, "groups" | "sendTo">, who: { jid: string | null; phone: string | null }, skip = ""): ManaChat | null {
  const jid = cleanJid(who.jid);
  const phone = phoneOf({ jid: who.jid, phone: who.phone });
  return manaChats(l).find(({ chat }) => chat.name !== skip && (
    (!!jid && cleanJid(chat.jid) === jid) || (!!phone && phoneOf(chat) === phone))) ?? null;
}

/** A chat in Mana with this title in WhatsApp that doesn't know its id or number yet, so Mana can't tell whether it's
 *  this one. */
export function sameTitleUnknown(l: Pick<ChatLists, "groups" | "sendTo">, title: string): ManaChat | null {
  return manaChats(l).find(({ chat }) => waTitle(chat) === title.trim() && !cleanJid(chat.jid) && !phoneOf(chat)) ?? null;
}

/** The names Mana already uses, but one. */
export function takenNames(l: Pick<ChatLists, "groups" | "sendTo">, skip = ""): Set<string> {
  return new Set(manaChats(l).map(({ chat }) => chat.name.trim()).filter((n) => n && n !== skip));
}

/** The keys that say who a chat is in WhatsApp, for an entry named name: its title there when it isn't the name, and
 *  its id and number when WhatsApp showed them. */
export function identityOf(name: string, p: Resolved): { title?: string; jid?: string; phone?: string } {
  const title = p.name.trim();
  const jid = cleanJid(p.jid);
  const phone = cleanPhone(p.phone);
  return { ...(title && title !== name.trim() ? { title } : {}), ...(jid ? { jid } : {}), ...(phone ? { phone } : {}) };
}

/** A new watched chat: nobody else sees anything of Mana's in it until the owner says so, and it needs no setup. It takes
 *  nothing from the other chats; its times are on the owner's clock. */
export function newChat(name: string): WatchedChat {
  return { name, replies: "off", voice: "me" };
}

/** opening: the first read since the chat was opened. */
export const messagesUrl = (chat: string, n: number, before = "", opening = false) =>
  `/api/whatsapp/w/messages?chat=${encodeURIComponent(chat)}&n=${n}${before ? `&before=${encodeURIComponent(before)}` : ""}${opening ? "&opening=1" : ""}`;

let me: Promise<string> | null = null;
/** The signed-in login, for a draft's `by`. */
export function myLogin(): Promise<string> {
  me ??= fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m: { login?: string } | null) => m?.login ?? "")
    .catch(() => { me = null; return ""; });
  return me;
}

// ── what's read, per chat (this browser only) ────────────────────────────────────────────────────────────────

// Per account: a group both are in is read on each side on its own.
const seenKey = (): string => (account === "mana" ? "mana.whatsapp.seen.mana" : "mana.whatsapp.seen");
function seenAll(): Record<string, number> {
  try {
    const v = JSON.parse(localStorage.getItem(seenKey()) ?? "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, number>) : {};
  } catch { return {}; }
}

/** Unread: incoming messages newer than the newest one seen here. A chat never opened in this browser counts as read
 * up to its newest message, so the first visit isn't a wall of badges. */
export function unreadOf(c: ListChat): number {
  const recent = c.recent ?? [];
  if (!recent.length) return 0;
  const seen = seenAll()[c.name];
  if (seen == null) {
    markSeen(c.name, Math.max(...recent, c.last?.ts ?? 0));
    return 0;
  }
  return recent.filter((t) => t > seen).length;
}

export function markSeen(name: string, ts: number): void {
  if (!name || !Number.isFinite(ts)) return;
  const all = seenAll();
  if ((all[name] ?? 0) >= ts) return;
  all[name] = ts;
  try { localStorage.setItem(seenKey(), JSON.stringify(all)); } catch { /* private mode: badges reset */ }
}

// ── words ────────────────────────────────────────────────────────────────────────────────────────────────────

/** A moment as milliseconds: ISO text, or a number in ms (or in seconds, when it's too small to be ms). */
export function msOf(v: string | number | null | undefined): number {
  if (v == null || v === "") return NaN;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  return Date.parse(v);
}

const DAY = 86_400_000;
const startOfDay = (t: number): number => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** Relative up to Yesterday, then the date (the design language: no "16 days ago"). */
export function ago(v: string | number | null | undefined, now = Date.now()): string {
  const t = msOf(v);
  if (!Number.isFinite(t)) return "";
  const diff = Math.max(0, now - t);
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  const today = startOfDay(now);
  if (t >= today) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (t >= today - DAY) return `yesterday ${clock(t)}`;
  return new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

export function clock(v: string | number | null | undefined): string {
  const t = msOf(v);
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "";
}

/** "since 09:12", "since yesterday 21:40", "since Fri 5 Dec". */
export function since(v: string | number | null | undefined, now = Date.now()): string {
  const t = msOf(v);
  if (!Number.isFinite(t)) return "";
  const today = startOfDay(now);
  if (t >= today) return `since ${clock(t)}`;
  if (t >= today - DAY) return `since yesterday ${clock(t)}`;
  return `since ${new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}`;
}

/** The chat list's time, as WhatsApp shows it: 14:05 today, Yesterday, a weekday this week, else 5 Dec. */
export function listTime(v: string | number | null | undefined, now = Date.now()): string {
  const t = msOf(v);
  if (!Number.isFinite(t)) return "";
  const today = startOfDay(now);
  if (t >= today) return clock(t);
  if (t >= today - DAY) return "Yesterday";
  if (t >= today - 6 * DAY) return new Date(t).toLocaleDateString("en-GB", { weekday: "short" });
  const d = new Date(t);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) });
}

/** A day's separator in the conversation: Today, Yesterday, else "Fri 5 Dec". */
export function dayName(t: number, now = Date.now()): string {
  const today = startOfDay(now);
  if (t >= today) return "Today";
  if (t >= today - DAY) return "Yesterday";
  const d = new Date(t);
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}) });
}

/** A voice note's length: 0:42, 12:05. */
export function duration(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds)) return "";
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export type Tone = "ok" | "warn" | "bad" | "quiet";
type WatcherError = NonNullable<WatcherStatus["lastError"]>;
const CHROME_STEPS = new Set(["chrome", "whatsapp"]);

/** The watcher's last error while it still stands: Chrome or WhatsApp Web went down and the page hasn't come back
 * since (the state changes when it does). What else it hits (a chat's read, a triage, a send) shows on that chat
 * or draft, and in the log; a hiccup it got over is never shown as a problem. */
export function standingError(s: WatcherStatus | null): WatcherError | null {
  const e = s?.lastError;
  if (!s || !e) return null;
  if (s.state === "error") return e; // set by the error itself
  if (!CHROME_STEPS.has(e.step)) return null;
  return msOf(e.at) > msOf(s.since) ? e : null;
}

/** A Chrome or WhatsApp Web hiccup the watcher got over, for an hour after it linked again. Older ones are only in
 * the log. */
export function recoveryNote(s: WatcherStatus | null, now = Date.now()): string {
  const e = s?.lastError;
  if (!s || !e || s.state !== "linked" || !CHROME_STEPS.has(e.step)) return "";
  const back = msOf(s.since);
  const at = msOf(e.at);
  // Linked again after the error and soon after it (Chrome's restarts wait 5 minutes at most): a planned restart
  // days later isn't a recovery from it.
  if (!(back > at) || back - at > 30 * 60_000 || now - back > 60 * 60_000) return "";
  const what = e.step === "chrome" || /restarting Chrome/.test(e.message) ? "a Chrome restart" : "a WhatsApp Web reload";
  return `Recovered from ${what} at ${clock(back)}`;
}

/** The watcher reads and sends: linked to WhatsApp, or dev's copy of production (its sends simulated). */
export function working(s: WatcherStatus | null): boolean {
  return s?.state === "linked" || s?.state === "snapshot";
}

/** The watcher in a word or two, for the dot by the page's title. Red only for what's wrong now. */
export function stateOf(s: WatcherStatus | null, error: string): { label: string; tone: Tone } {
  if (error.includes("isn't running") || error.includes("isn't answering")) return { label: "Watcher stopped", tone: "bad" };
  if (error) return { label: "Can't check", tone: "quiet" };
  if (!s) return { label: "Asking…", tone: "quiet" };
  if (s.state === "snapshot") return { label: "Dev copy", tone: "warn" };
  const down = standingError(s);
  if (down) return { label: down.step === "chrome" ? "Chrome down" : down.step === "whatsapp" ? "WhatsApp Web down" : "Error", tone: "bad" };
  if (s.state === "linked") return s.listening === false && s.listenProblem ? { label: "Not listening", tone: "bad" } : { label: "Linked", tone: "ok" };
  if (s.state === "qr") return { label: "Needs a scan", tone: "bad" };
  return { label: "Starting", tone: "quiet" };
}

/** A moment for a sentence: "at 14:05", "yesterday at 14:05", "on Fri 5 Dec". */
export function atTime(v: string | number | null | undefined, now = Date.now()): string {
  const t = msOf(v);
  if (!Number.isFinite(t)) return "";
  const today = startOfDay(now);
  if (t >= today) return `at ${clock(t)}`;
  if (t >= today - DAY) return `yesterday at ${clock(t)}`;
  return `on ${new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}`;
}

/** The dev copy, in one line for the Watcher's settings. */
export function snapshotNote(s: WatcherStatus | null): string {
  if (s?.state !== "snapshot") return "";
  const when = atTime(s.snapshot?.pulledAt);
  return `Production snapshot${when ? ` pulled ${when}` : ""}. Sends are simulated: nothing reaches WhatsApp or Telegram.`;
}

/** How opening a chat went, when it went wrong. title: the chat's title in WhatsApp. inSettings: said in the chat's
 *  settings, where its Pick in WhatsApp is. */
export function readProblem(result: string | null | undefined, title = "", inSettings = false): string {
  const t = title.trim() || "this name";
  const pick = inSettings ? "pick it again" : "pick it again in Settings";
  switch (result ?? "") {
    case "": case "opened": case "already": return "";
    case "not-found": return "Not found in WhatsApp";
    case "no-search": return "WhatsApp's search box is missing";
    case "clicked-no-title": return "Didn't open";
    case "moved": return "Another chat opened while reading";
    case "error": return "Couldn't read it";
    case "ambiguous": return `Two chats are called ${t} in WhatsApp and Mana can't tell which one you picked. ${pick.charAt(0).toUpperCase()}${pick.slice(1)}, or rename one of them in WhatsApp.`;
    case "mismatch": return `The chat called ${t} in WhatsApp isn't the one you picked. If it was renamed, ${pick}.`;
    case "unproven": return inSettings
      ? "WhatsApp doesn't show for certain that this chat has your number, so Mana isn't answering here. Save your number as a contact on Mana's phone, then write here again. A WhatsApp Business account can't be checked."
      : "Can't check it's your chat";
    default: return (result ?? "").replace(/-/g, " ");
  }
}

// The model's checks (chatProblems and validateChats in @shared/lib/whatsapp-model) in the page's words: no key names.
const PLAIN: Array<[RegExp, string]> = [
  [/^name is missing$/, "Add the chat's name"],
  [/^jid is not a WhatsApp id: .*$/, "Its WhatsApp id doesn't look right. Pick it in WhatsApp again"],
  [/^phone is not a number: (.*)$/, "$1 isn't a phone number"],
  [/^is the same WhatsApp chat as (.*)$/, "This is the same WhatsApp chat as $1"],
  [/^has the same WhatsApp title as (.*?); .*$/, "$1 has the same name in WhatsApp. Pick each in WhatsApp so Mana can tell them apart"],
  [/^the instructions are longer than (\d+) characters$/, "The instructions are too long: at most $1 characters"],
  [/^timeZone is not a time zone: (.*)$/, "$1 isn't a time zone"],
  [/^listed twice$/, "This chat is already watched"],
  [/^owner needs a contact chat with a number$/, "Only a contact with a number can be your own chat with Mana"],
];
export function plainProblem(p: string): string {
  for (const [re, words] of PLAIN) if (re.test(p)) return p.replace(re, words);
  return p.charAt(0).toUpperCase() + p.slice(1);
}
