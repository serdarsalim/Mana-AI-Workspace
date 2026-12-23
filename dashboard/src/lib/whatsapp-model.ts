// WhatsApp's watched chats and the triage's activity: the shapes and the pure rules, shared by the cockpit's
// routes (lib/whatsapp.ts), the panel (client/src/components/whatsapp/) and public Mana's demo
// (extensions/website/client/mocks/handlers/whatsapp.ts). No node imports: the client bundles this file.
//
// The files behind them are the watcher's (tools/whatsapp/, README.md there):
//   groups.json    { groups: [ one entry per watched chat ] }: who the chat is, the owner's instructions for it, his two
//                  choices about what other people see (replies, voice), and what Mana understood of the instructions
//                  (does; docs/decisions/0061). foldEntry reads an older entry as one of these
//   sheets.json    which Google Sheet belongs to which chat: the watcher's alone. The page gets a chat's from
//                  GET /sheets (ChatSheets below)
//   triage.jsonl   one line per triage: { at, group, ids, items: [issues with their No and row (updated: true when
//                  the issue went on with a row already there), then skips], range, costUsd, cached, model (which
//                  Claude answered; none for a kept answer), effort (only when it wasn't normal) }
//   skipped.jsonl  one line per skip: { at, group, who, reason }; a thread of only the owner's own messages has no
//                  triage line, just a skip with the owner's name as who
//   claude.json    the owner's Claude for every chat, { model?, effort?, updatedAt } (Account settings › WhatsApp, GET
//                  and PATCH /api/whatsapp/claude)

// Types only: Node strips them, so the watcher's tests import this file as it is (tools/whatsapp/test/).
import type { CompanionEffort } from "./models";

/** What Mana does when someone needs an answer: nothing but the owner's own @mana, a reply that waits for his Send, or
 *  an answer by itself. On Mana's own account the same three words are whether it talks in a chat (repliesOfAccess). */
export const REPLIES = ["off", "suggest", "live"] as const;
export type Replies = (typeof REPLIES)[number];
/** Mana's own account keeps the choice as the chat's access (tools/whatsapp/lib/gate.mjs): open, ignored, or held when
 *  there's none. The owner's own chat with Mana is always answered. */
export const repliesOfAccess = (access: unknown): Replies => (access === "open" || access === "owner" ? "live" : access === "ignored" ? "off" : "suggest");
/** The decision that sets it there (POST /access). */
export const ACCESS_DECISION: Readonly<Record<Replies, "open" | "hold" | "ignore">> = { live: "open", suggest: "hold", off: "ignore" };
/** Who sees a voice note's text: the owner here, or everyone in the chat too, as a reply that quotes the note. */
export const VOICES = ["me", "everyone"] as const;
export type Voice = (typeof VOICES)[number];

/** What Mana understood of a chat's instructions (lib/whatsapp-understand.ts). of: the hash of the text it read; with
 *  another text in the chat, none of this counts and everything is "auto". notes: a line for each thing he asked that
 *  the three don't say. */
export type Auto = "auto" | "off";
export interface ChatDoes { of: string; file: Auto; tasks: Auto; briefs: Auto; notes: string[] }

/** What a chat is, from its WhatsApp id: "…@g.us" a group, anything else a contact. */
export type ChatType = "group" | "contact";
export const CHAT_ACCESS = ["open", "ignored"] as const;
export type ChatAccess = (typeof CHAT_ACCESS)[number];

/** One entry in groups.json: a chat the watcher opens by its exact title in WhatsApp's chat list (a group's name,
 * a saved contact's name, or an unsaved number as WhatsApp spaces it, like "+44 7700 900412"). Keys this file doesn't
 * know pass through untouched, so a newer watcher's settings survive an edit here. */
export interface WatchedChat {
  /** Mana's name for the chat, unique in the file: the watcher keeps the chat's messages under it. */
  name: string;
  /** The chat's title in WhatsApp, when it isn't the name: what the watcher searches WhatsApp for. */
  title?: string;
  /** WhatsApp's own id for the chat ("6591234567@c.us", "…@lid", "120363…@g.us"), learned by the watcher on a read
   * or set when the owner picks the chat in Add chat. With it, a chat is read and sent to only after its id checks out,
   * so two chats with the same title can't be mixed up. */
  jid?: string;
  /** A contact's number, "+6591234567", when WhatsApp shows it. */
  phone?: string;
  project?: string;
  /** The clock for the chat's message times and dates. The cockpit doesn't set it: without one they're on the owner's
   * clock (tools/whatsapp/lib/triage.mjs). */
  timeZone?: string;
  /** The owner's instructions for the chat, in plain words. May be empty. */
  context?: string;
  replies?: Replies;
  voice?: Voice;
  does?: ChatDoes;
  /** Paused: the watcher doesn't open, read or act on the chat, and on Resume what came in meanwhile is kept as read,
   * never acted on. Its settings stay. Absent means watched. */
  paused?: boolean;
  /** On Mana's own account: "open", Mana talks here; "ignored", it doesn't even read it. Absent, it's held: read, and
   * silent until the owner decides (tools/whatsapp/lib/gate.mjs, docs/decisions/0056). The watcher writes it. */
  access?: ChatAccess;
  /** On Mana's own account: the owner's own chat with Mana, which he confirmed on the page: there Mana is his assistant,
   * with his memory. The watcher writes it, and goes by it only for the number he confirmed (gate.mjs withAccess), so it
   * gives nothing to a chat it's written on any other way. */
  owner?: boolean;
  [key: string]: unknown;
}

/** A chat in groups.json's sendTo: one Mana may send to without watching it. The file may hold a bare name. */
export interface SendToChat { name: string; title?: string; jid?: string; phone?: string }

// ── WhatsApp ids ─────────────────────────────────────────────────────────────────────────────────────────────
// The same rules as the watcher's (tools/whatsapp/lib/jid.mjs).

/** A chat's WhatsApp id: digits (a group made before 2020 has two parts) at c.us (a contact by number), lid (a
 * contact WhatsApp keeps by an anonymous id) or g.us (a group). */
export const JID_RE = /^\d{5,24}(?:-\d{5,24})?@(?:c\.us|g\.us|lid)$/;

/** The id tidied (s.whatsapp.net is c.us written another way), or null when it isn't one. */
export function cleanJid(v: unknown): string | null {
  const s = String(v ?? "").trim().toLowerCase().replace(/@s\.whatsapp\.net$/, "@c.us");
  return JID_RE.test(s) ? s : null;
}

/** A number as "+6591234567", from what WhatsApp shows ("+65 9123 4567"); null unless it has 6 to 15 digits. */
export function cleanPhone(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (!/^\+?[\d\s().-]+$/.test(s)) return null;
  const digits = s.replace(/\D/g, "");
  return digits.length >= 6 && digits.length <= 15 ? `+${digits}` : null;
}

/** "group" or "contact" from the chat's id, else "contact" for a chat with a number (a group has none); null otherwise. */
export function chatType(c: { jid?: unknown; phone?: unknown }): ChatType | null {
  const j = cleanJid(c.jid);
  return j ? (j.endsWith("@g.us") ? "group" : "contact") : phoneOf(c) ? "contact" : null;
}

/** A contact's number: its own, else the one in a c.us id. */
export function phoneOf(c: { jid?: unknown; phone?: unknown }): string | null {
  const own = cleanPhone(c.phone);
  if (own) return own;
  const j = cleanJid(c.jid);
  return j?.endsWith("@c.us") ? cleanPhone(j.slice(0, -5)) : null;
}

/** What the watcher searches WhatsApp for: the title, else the name. */
export function waTitle(c: { name: string; title?: unknown }): string {
  return typeof c.title === "string" && c.title.trim() ? c.title.trim() : c.name.trim();
}

export const MAX_SEND_TO = 100;

/** groups.json's sendTo as the watcher reads it (takeSendTo in tools/whatsapp/watcher.mjs): bare names and entries,
 * as entries. problems: what's wrong, one sentence each (the watcher drops those entries). */
export function sendToList(raw: unknown): { chats: SendToChat[]; problems: string[] } {
  const chats: SendToChat[] = [];
  const problems: string[] = [];
  if (raw == null) return { chats, problems };
  if (!Array.isArray(raw)) return { chats, problems: ["sendTo must be a list"] };
  if (raw.length > MAX_SEND_TO) return { chats, problems: [`sendTo holds at most ${MAX_SEND_TO} chats`] };
  for (const x of raw) {
    const o: Record<string, unknown> = isObject(x) ? x : { name: x };
    // eslint-disable-next-line no-control-regex
    const name = typeof o.name === "string" ? o.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim() : "";
    if (!name || name.length > 100) { problems.push(`${String(JSON.stringify(x)).slice(0, 40)} is not a chat name`); continue; }
    if (chats.some((c) => c.name === name)) continue;
    const c: SendToChat = { name };
    if (o.title != null && o.title !== "") {
      if (typeof o.title !== "string" || !o.title.trim() || o.title.length > 200) { problems.push(`${name}: title must be text`); continue; }
      if (o.title.trim() !== name) c.title = o.title.trim();
    }
    if (o.jid != null && o.jid !== "") {
      const j = cleanJid(o.jid);
      if (!j) { problems.push(`${name}: jid is not a WhatsApp id: ${String(o.jid).slice(0, 40)}`); continue; }
      c.jid = j;
    }
    if (o.phone != null && o.phone !== "") {
      const p = cleanPhone(o.phone);
      if (!p) { problems.push(`${name}: phone is not a number: ${String(o.phone).slice(0, 40)}`); continue; }
      c.phone = p;
    }
    const twin = c.jid ? chats.find((d) => d.jid === c.jid) : undefined;
    if (twin) { problems.push(`${name} is the same WhatsApp chat as ${twin.name}`); continue; }
    chats.push(c);
  }
  return { chats, problems };
}

/** One sendTo entry as the file keeps it: a bare name when that's all there is. */
export function sendToEntry(c: SendToChat): string | SendToChat {
  return c.title || c.jid || c.phone ? c : c.name;
}

/** As many as Mana's own account keeps: every chat it has is in the list (tools/whatsapp/lib/mana-account.mjs). */
export const MAX_CHATS = 200;
const TEXT_KEYS = ["name", "title", "project", "timeZone"] as const;
// Optional text that means nothing when empty: dropped, so the watcher sees the key as unset. The project too: a chat
// needs none.
const OPTIONAL_TEXT = new Set(["title", "project", "timeZone"]);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function validTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en-GB", { timeZone: tz }); return true; } catch { return false; }
}

// ── an older entry in today's shape ─────────────────────────────────────────────────────────────────────────────
// The watcher folds the same way when it loads the file (tools/whatsapp/lib/chat-entry.mjs); both are tested on
// tools/whatsapp/test/fold-cases.json.

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);
const textOf = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

// A Google Sheet's link, its spreadsheet's id in group 1.
const SHEET_URL = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/;
const gidOf = (url: string): string | null => /[#&?]gid=(\d+)/.exec(url)?.[1] ?? null;
/** The spreadsheet a Google Sheet's link opens, or null. */
export const sheetIdOf = (url: unknown): string | null => SHEET_URL.exec(textOf(url))?.[1] ?? null;

// Every key today's shape doesn't have.
const OLD_KEYS = new Set([
  "spreadsheetId", "sheetUrl", "range", "columns", "dateFormat", "status", "sheetEnabled", "tasksEnabled", "notesEnabled",
  "draftAnswers", "manaAnswers", "transcribe", "model", "effort", "language", "businesses",
]);

// ```json, then a block, then ``` at the start of a line. The instructions may quote other code.
const FENCE = /^```json[^\S\r\n]*\r?\n([\s\S]*?)^```[^\S\r\n]*$/gim;

const joined = (a: string, b: string): string => [a.trim(), b.trim()].filter(Boolean).join("\n\n");

/** The instructions without their sheet blocks, and what the blocks held. A json block that doesn't parse, or that holds
 *  no sheet, is the text's own and stays. */
function takeBlocks(context: string): { sheets: Record<string, unknown>[]; words: string } {
  const sheets: Record<string, unknown>[] = [];
  let words = "";
  let from = 0;
  for (const m of context.matchAll(FENCE)) {
    let data: unknown = null;
    try { data = JSON.parse(m[1] ?? ""); } catch { /* stays as text */ }
    if (!isObject(data) || !("sheet" in data)) continue;
    sheets.push(isObject(data.sheet) ? data.sheet : {});
    words = joined(words, context.slice(from, m.index));
    from = (m.index ?? 0) + m[0].length;
  }
  return { sheets, words: joined(words, context.slice(from)) };
}

// The lines the settings page once offered as a start, still empty: nobody's words.
const plain = (l: string): string => l.trim().replace(/\s+/g, " ").replace(/\.\.\.$/, "…").toLowerCase();
const EMPTY_LINES = new Set([
  "What this chat is: …",
  "Who's who and where they're based: …",
  "What Claude should do with messages here: file each reported problem as a row in the sheet below; skip chit-chat.",
  "Language: …",
].map(plain));

/** The link an older entry's own keys name: sheetUrl when it's for the same spreadsheet (it carries the tab), else the
 *  spreadsheet by its id, with the tab sheetUrl names. */
function oldLink(g: Record<string, unknown>): string {
  const id = textOf(g.spreadsheetId);
  const link = textOf(g.sheetUrl);
  if (!id || (/^https:\/\//i.test(link) && link.includes(`/d/${id}`))) return link;
  const gid = gidOf(link);
  return `https://docs.google.com/spreadsheets/d/${id}/edit${gid ? `#gid=${gid}` : ""}`;
}

/** Whether voice notes went back into the chat on their own. What waited for the owner's yes isn't his word that
 *  everyone may see it. */
function postsBack(t: unknown): boolean {
  if (!isObject(t)) return false;
  const on = typeof t.transcript === "boolean" || t.enabled === true;
  if (t.postBack === "auto") return on;
  if (t.postBack !== "transcript" && t.postBack !== "summary") return false;
  return on && (t.approval === "auto" || (t.approval !== "ask" && t.postBack === "transcript"));
}

function businessCodes(businesses: Record<string, unknown>): string {
  const pairs = Object.entries(businesses).map(([k, v]) => [k.trim(), textOf(v)] as const).filter(([k]) => k);
  return pairs.length ? `Business codes: ${pairs.map(([k, v]) => (v ? `${k} = ${v}` : k)).join("; ")}` : "";
}

/** An entry in today's shape, and the sheet an older one had settled for the chat ({ url, gid }; null for none, or for
 *  one whose sheet was switched off), which belongs in the watcher's sheets.json. The entry's other keys pass through.
 *  An entry in today's shape comes back equal, and the given one is never changed. */
export function foldEntry(g: unknown): { entry: unknown; sheet: { url: string; gid: string | null } | null } {
  if (!isObject(g)) return { entry: g, sheet: null };
  const entry: Record<string, unknown> = Object.fromEntries(Object.entries(g).filter(([k]) => !OLD_KEYS.has(k)));
  entry.replies = oneOf(REPLIES, g.replies) ? g.replies : g.manaAnswers === true ? "live" : g.draftAnswers === true ? "suggest" : "off";
  entry.voice = oneOf(VOICES, g.voice) ? g.voice : postsBack(g.transcribe) ? "everyone" : "me";

  let links = [oldLink(g)];
  if (g.context == null || typeof g.context === "string") {
    const { sheets, words } = takeBlocks(g.context ?? "");
    if (sheets.length) links = sheets.map((s) => textOf(s.url));
    const kept = words.split("\n").filter((l) => !EMPTY_LINES.has(plain(l))).join("\n").replace(/\n{3,}/g, "\n\n").trim();
    const has = (line: string) => kept.split("\n").some((l) => plain(l) === plain(line));
    const lines = [
      textOf(g.language) ? `Language: ${textOf(g.language)}` : "",
      isObject(g.businesses) ? businessCodes(g.businesses) : "",
    ].filter((l) => l && !has(l));
    const rules = sheets.flatMap((s): unknown[] => (Array.isArray(s.rules) ? s.rules : [s.rules])).map(textOf).filter((l) => l && !has(l));
    entry.context = [kept, ...lines, rules.join("\n")].filter(Boolean).join("\n\n");
  }
  const url = g.sheetEnabled === false ? "" : links.find((l) => SHEET_URL.test(l)) ?? "";
  return { entry, sheet: url ? { url, gid: gidOf(url) } : null };
}

/** An entry in today's shape (foldEntry), without the sheet it had. */
export function foldChat<T>(g: T): T {
  return foldEntry(g).entry as T;
}

/** Longest instructions: every one of Mana's calls about the chat carries them. */
export const MAX_INSTRUCTIONS = 20_000;

const readsAsDoes = (d: unknown): d is ChatDoes => isObject(d) && typeof d.of === "string"
  && [d.file, d.tasks, d.briefs].every((v) => v === "auto" || v === "off")
  && Array.isArray(d.notes) && d.notes.every((n) => typeof n === "string");

/** A tidy copy in today's shape: text trimmed, empty optional text dropped, an older entry folded, and a does that
 *  doesn't read dropped (Mana reads the instructions again). Everything else, unknown keys included, as it was. */
export function cleanChat(g: unknown): unknown {
  if (!isObject(g)) return g;
  const c = foldChat(g) as Record<string, unknown>;
  for (const k of TEXT_KEYS) {
    if (typeof c[k] !== "string") continue;
    const v = (c[k] as string).trim();
    if (!v && OPTIONAL_TEXT.has(k)) delete c[k];
    else c[k] = v;
  }
  if (typeof c.title === "string" && c.title === c.name) delete c.title;
  // An id or number that doesn't tidy stays as it was, for chatProblems to name.
  for (const [k, tidy] of [["jid", cleanJid], ["phone", cleanPhone]] as const) {
    if (c[k] === "" || c[k] === null) delete c[k];
    else if (typeof c[k] === "string") c[k] = tidy(c[k]) ?? c[k];
  }
  if ("does" in c && !readsAsDoes(c.does)) delete c.does;
  return c;
}

/** What's wrong with one entry, in words for the panel: the watcher's own check (checkGroup in
 * tools/whatsapp/lib/triage.mjs). An older entry's keys aren't looked at: folding replaces them. */
export function chatProblems(g: unknown): string[] {
  if (!isObject(g)) return ["not an object"];
  const out: string[] = [];
  if (typeof g.name !== "string" || !g.name.trim()) out.push("name is missing");
  else if (g.name.length > 200) out.push("name is longer than 200 characters");
  if (g.title != null && (typeof g.title !== "string" || g.title.length > 200)) out.push("title must be text of at most 200 characters");
  if (g.jid != null && !cleanJid(g.jid)) out.push(`jid is not a WhatsApp id: ${String(g.jid).slice(0, 40)}`);
  if (g.phone != null && !cleanPhone(g.phone)) out.push(`phone is not a number: ${String(g.phone).slice(0, 40)}`);
  if (typeof g.context === "string" && g.context.length > MAX_INSTRUCTIONS) out.push(`the instructions are longer than ${MAX_INSTRUCTIONS} characters`);
  for (const k of ["project", "context", "timeZone"]) if (g[k] != null && typeof g[k] !== "string") out.push(`${k} must be text`);
  if (typeof g.timeZone === "string" && g.timeZone && !validTimeZone(g.timeZone)) out.push(`timeZone is not a time zone: ${g.timeZone}`);
  if (g.replies != null && !oneOf(REPLIES, g.replies)) out.push(`replies must be ${REPLIES.join(", ")}`);
  if (g.voice != null && !oneOf(VOICES, g.voice)) out.push(`voice must be ${VOICES.join(" or ")}`);
  if (g.paused != null && typeof g.paused !== "boolean") out.push("paused must be true or false");
  if (g.access != null && !CHAT_ACCESS.includes(g.access as ChatAccess)) out.push(`access must be ${CHAT_ACCESS.join(" or ")}`);
  // The watcher's words for the same (checkGroup in tools/whatsapp/lib/triage.mjs).
  if (g.owner !== undefined && g.owner !== true) out.push("owner must be true or left out");
  if (g.owner === true && (chatType(g) !== "contact" || !phoneOf(g))) out.push("owner needs a contact chat with a number");
  return out;
}

// ── which Claude ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The reasoning efforts, the chat panel's (COMPANION_EFFORTS in models.ts; whatsapp.test.ts checks they agree). normal
 *  sends no --effort: the CLI thinks at its own default. The models are CLAUDE_MODELS there: the watcher runs the
 *  claude CLI, which runs no GPT. */
export const WA_EFFORTS: readonly CompanionEffort[] = ["normal", "low", "medium", "high"];
export type WaEffort = CompanionEffort;
/** WA_MODEL's default in the watcher (tools/whatsapp/lib/env.mjs): what runs when nothing else is picked. */
export const WA_MODEL_DEFAULT = "claude-opus-5-6";
/** Claude ids that left the pickers, and what a default saved on one runs now. The same map is in the watcher
 *  (RETIRED in tools/whatsapp/lib/claude.mjs) and in models.ts; the tests check they agree. */
export const WA_RETIRED: Readonly<Record<string, string>> = {
  "claude-opus-4-8": "claude-opus-5-6",
  "claude-opus-5": "claude-opus-5-6",
  "claude-opus-5-5": "claude-opus-5-6",
  "claude-sonnet-5": "claude-sonnet-5-6",
  "claude-sonnet-5-5": "claude-sonnet-5-6",
  "claude-fable-5": "claude-fable-5-2",
  "claude-fable-5-1": "claude-fable-5-2",
  "claude-haiku-4-5": "claude-haiku-5-5",
  "claude-haiku-4-5-20251001": "claude-haiku-5-5",
};
export const currentWaModel = (id: string): string => WA_RETIRED[id.trim()] ?? id.trim();

/** Which Claude does the work in every chat, and how hard it thinks (claude.json in the watcher's folder, over WA_MODEL
 *  at normal). */
export interface WaClaude { model: string; effort: WaEffort }

/** A Claude model id, by the watcher's own rule (validModel in tools/whatsapp/lib/claude.mjs). Not only this build's
 *  list: a default saved with a model that later left the list still runs. */
export function validWaModel(v: unknown): v is string {
  return typeof v === "string" && v.trim().length <= 100 && /^claude-[a-z0-9][a-z0-9-]*$/i.test(v.trim());
}
export function validWaEffort(v: unknown): v is WaEffort {
  return (WA_EFFORTS as readonly unknown[]).includes(v);
}

/** Whether the model takes an effort setting. Haiku 4.5 doesn't: the watcher sends it none (effortArgs there), as the
 *  cockpit's clip.ts doesn't. */
export const takesEffort = (model: string): boolean => !/haiku-4/i.test(model);

export interface ChatProblem { index: number; name: string; problems: string[] }

/** The whole list, cleaned and checked. Names are compared as the watcher compares them: trimmed, exact. Two
 * entries may share a WhatsApp title (two contacts called Ahmet) only when both know their WhatsApp id or number,
 * which is what tells them apart. */
export function validateChats(list: unknown): { chats: WatchedChat[]; problems: ChatProblem[] } {
  if (!Array.isArray(list)) return { chats: [], problems: [{ index: -1, name: "", problems: ["groups must be a list"] }] };
  if (list.length > MAX_CHATS) return { chats: [], problems: [{ index: -1, name: "", problems: [`at most ${MAX_CHATS} chats`] }] };
  const chats: WatchedChat[] = [];
  const problems: ChatProblem[] = [];
  const names = new Set<string>();
  list.forEach((g, index) => {
    const clean = cleanChat(g);
    const p = chatProblems(clean);
    const name = isObject(clean) && typeof clean.name === "string" ? clean.name : "";
    if (!p.length && names.has(name)) p.push("listed twice");
    if (!p.length) {
      const c = clean as WatchedChat;
      const twin = c.jid ? chats.find((d) => d.jid === c.jid) : undefined;
      if (twin) p.push(`is the same WhatsApp chat as ${twin.name}`);
      const known = (x: WatchedChat) => !!(x.jid || phoneOf(x));
      const same = chats.find((d) => waTitle(d) === waTitle(c) && (!known(d) || !known(c)));
      if (same) p.push(`has the same WhatsApp title as ${same.name}; pick each in Add chat so Mana can tell them apart`);
    }
    if (name) names.add(name);
    if (p.length) problems.push({ index, name, problems: p });
    else chats.push(clean as WatchedChat);
  });
  return { chats, problems };
}

/** One line for an error message: "Automation Check: listed twice | Chat 2: name is missing". */
export function problemsText(problems: ChatProblem[]): string {
  return problems.map((p) => `${p.name || (p.index >= 0 ? `Chat ${p.index + 1}` : "The list")}: ${p.problems.join("; ")}`).join(" | ");
}

// ── a chat's sheets ──────────────────────────────────────────────────────────────────────────────────────────
// Which Google Sheets belong to a chat is the watcher's to know (sheets.json): the page asks it, GET /sheets?chat=.

/** log: Mana files into it. reference: it's looked up, never filed into. */
export type SheetJob = "log" | "reference";
export interface ChatSheet { id: string; name: string; url: string; gid: string | null; job: SheetJob; canEdit: boolean; how: string; why: string }
/** A sheet that may belong to the chat: the owner says. */
export interface MaybeSheet { id: string; name: string; why: string }
export interface SheetChange { at: number; op: string; tab: string; no: number | null; by: string; changed: Array<{ column: string; from: string; to: string }> }
/** The first log is the one Mana files into. */
export interface ChatSheets { chat: string; sheets: ChatSheet[]; maybe: MaybeSheet[]; changes: SheetChange[] }

/** A link that opens a sheet at a chat's tab, and on one row of it when there is one. Without the tab's gid it's the
 *  sheet itself: a row alone would land on whichever tab opens first. */
export function sheetLink(s: { id: string; gid?: string | null }, row?: number | null): string {
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(s.id)}/edit${s.gid ? `#gid=${s.gid}${row != null ? `&range=${row}:${row}` : ""}` : ""}`;
}

/** The watcher's answer, checked: what doesn't read is left out, and a link only ever opens a Google Sheet. */
export function readChatSheets(raw: unknown): ChatSheets {
  const o = isObject(raw) ? raw : {};
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(isObject) : []);
  const known = (x: Record<string, unknown>) => /^[A-Za-z0-9_-]+$/.test(textOf(x.id)) && !!textOf(x.name);
  return {
    chat: textOf(o.chat),
    sheets: list(o.sheets).filter(known).map((x) => {
      const id = textOf(x.id);
      const gid = /^\d+$/.test(String(x.gid ?? "")) ? String(x.gid) : null;
      const url = sheetIdOf(x.url) === id ? textOf(x.url) : sheetLink({ id, gid });
      return { id, name: textOf(x.name), url, gid, job: x.job === "log" ? "log" : "reference", canEdit: x.canEdit === true, how: textOf(x.how), why: textOf(x.why) };
    }),
    maybe: list(o.maybe).filter(known).map((x) => ({ id: textOf(x.id), name: textOf(x.name), why: textOf(x.why) })),
    changes: list(o.changes).filter((x) => Number.isFinite(Number(x.at))).map((x) => ({
      at: Number(x.at), op: textOf(x.op), tab: textOf(x.tab), no: Number.isFinite(Number(x.no ?? NaN)) ? Number(x.no) : null, by: textOf(x.by),
      changed: list(x.changed).map((c) => ({ column: textOf(c.column), from: String(c.from ?? ""), to: String(c.to ?? "") })),
    })),
  };
}

/** The sheet Mana files a chat's problems into, or null. */
export const logOf = (s: ChatSheets | null | undefined): ChatSheet | null => s?.sheets.find((x) => x.job === "log") ?? null;

// ── what Mana does in a chat, in words ───────────────────────────────────────────────────────────────────────

/** One line of "What Mana does here". sheet: the sheet the line ends in, for the page's link. */
export interface DoesLine { kind: "files" | "looks" | "tasks" | "briefs" | "note"; text: string; sheet?: ChatSheet }
export const doesText = (l: DoesLine): string => (l.sheet ? `${l.text} ${l.sheet.name}` : l.text);

/** What Mana does in a chat, from its instructions (does), its sheets and its project. Every chat of the owner's is sorted,
 *  and a problem or a request goes to the project it's about, so a chat needs none of its own; app is the name in the
 *  directory of the one it has, or null. mana: a chat on Mana's own account, where it talks but files nothing by itself. */
export function doesLines(o: { chat: Pick<WatchedChat, "context" | "does">; sheets: ChatSheets | null; app: string | null; mana?: boolean }): DoesLine[] {
  const does = textOf(o.chat.context) ? o.chat.does : undefined;
  const on = (k: "file" | "tasks" | "briefs") => does?.[k] !== "off";
  const files = !o.mana && on("file");
  const log = files ? logOf(o.sheets) : null;
  const lines: DoesLine[] = [];
  if (log) lines.push({ kind: "files", text: "Files problems and requests in", sheet: log });
  else if (files) lines.push({ kind: "files", text: "Files what's reported here in that project's sheet, and looks into it for you" });
  for (const s of o.sheets?.sheets ?? []) if (s !== log) lines.push({ kind: "looks", text: "Looks things up in", sheet: s });
  if (on("tasks")) lines.push({ kind: "tasks", text: "Adds a task to your week when something needs you" });
  if (on("briefs") && (o.app || !o.mana)) lines.push({ kind: "briefs", text: `Sends real pieces of work to ${o.app ?? "the project they're about"} as a brief` });
  for (const n of does?.notes ?? []) if (n.trim()) lines.push({ kind: "note", text: n.trim() });
  return lines;
}

// ── a filed row ──────────────────────────────────────────────────────────────────────────────────────────────

/** The range the Sheets API says it wrote, "Acme!B25:K26" or "'Tab 2'!B25:K25": its first row and columns. */
export function writtenRange(range: unknown): { firstCol: string; lastCol: string; firstRow: number } | null {
  const m = /!\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?\d+)?$/.exec(String(range ?? ""));
  if (!m) return null;
  const firstCol = m[1]!.toUpperCase();
  return { firstCol, lastCol: (m[3] ?? m[1]!).toUpperCase(), firstRow: Number(m[2]) };
}

// ── activity ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface ActivityRow {
  no: number | null; problem: string; business: string; who: string; row: number | null;
  /** The issue went on with a row already in the sheet, which the triage updated (its problem, link and steps), rather
   *  than filing a new one. buildActivity always says; optional for runs made elsewhere. */
  updated?: boolean;
}
export interface ActivitySkip { who: string; reason: string }
/** One triage run: the rows it wrote and the messages it skipped. A thread of only the owner's own messages is a run
 * with no rows and one skip, at no cost. A chat with no sheet to file into writes no rows. tasks, notes: the week tasks
 * it added and the notes it wrote or added an update to, when there were any. */
export interface ActivityRun {
  at: string; day: string; group: string; rows: ActivityRow[]; skips: ActivitySkip[]; costUsd: number; cached: boolean;
  tasks?: number; notes?: number;
}
/** rows: new rows filed; updated: rows already in the sheet that a triage updated; tasks, notes: as a run's
 *  (buildActivity always counts all three). */
export interface ActivityTotal { costUsd: number; runs: number; rows: number; updated?: number; tasks?: number; notes?: number }
export interface Activity {
  tz: string;
  /** Today in tz, "2026-12-07": runs carry their day the same way, so the panel can say Today and Yesterday. */
  today: string;
  days: number;
  runs: ActivityRun[];
  /** Today, the last 7 days and the last 30 days, each counted in whole days in tz, today included. */
  totals: { today: ActivityTotal; week: ActivityTotal; month: ActivityTotal };
}

export const PROBLEM_CHARS = 80;
const DAY_MS = 86_400_000;

const short = (v: unknown, max: number): string => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max).trimEnd()}…` : s;
};
const timeOf = (v: unknown): number => (typeof v === "number" ? v : Date.parse(String(v ?? "")));
const money = (n: number): number => Math.round(n * 10_000) / 10_000;

/** The calendar day of a moment in a time zone, "2026-12-07". */
export function dayKey(ms: number, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Whole days between two day keys (DST can't shift it: the keys are dates, not moments). */
export function daysBetween(from: string, to: string): number {
  const n = (k: string) => { const [y, m, d] = k.split("-").map(Number); return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / DAY_MS; };
  return Math.round(n(to) - n(from));
}

export function buildActivity(triage: unknown[], skipped: unknown[], o: { now: number; days?: number; tz?: string; maxRuns?: number }): Activity {
  const tz = o.tz && validTimeZone(o.tz) ? o.tz : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const days = Math.min(90, Math.max(1, Math.floor(o.days ?? 30)));
  const today = dayKey(o.now, tz);
  type Run = ActivityRun & { t: number; fromItems: boolean };
  const runs = new Map<string, Run>();

  for (const line of triage) {
    if (!isObject(line)) continue;
    const t = timeOf(line.at);
    const group = String(line.group ?? "").trim();
    if (!Number.isFinite(t) || !group) continue;
    const items = (Array.isArray(line.items) ? line.items : []).filter(isObject);
    const issues = items.filter((i) => i.kind === "issue");
    const skips = items.filter((i) => i.kind !== "issue");
    // The issues that are rows. A line that says no sheet has none: Mana numbered them itself. One that names its sheets
    // says which issue is in which; the others were noted, asked about, or answered already (known), so nothing was written.
    const inSheet = line.sheet === false ? [] : Array.isArray(line.sheets) ? issues.filter((i) => i.sheet && i.known !== true) : issues;
    const written = writtenRange(line.range);
    const tasks = issues.filter((i) => isObject(i.task) && i.task.added === true).length;
    const notes = issues.filter((i) => isObject(i.note) && (i.note.added === true || i.note.appended === true)).length;
    let fresh = 0;
    runs.set(`${group}\n${t}`, {
      t, at: new Date(t).toISOString(), day: dayKey(t, tz), group, fromItems: skips.length > 0,
      ...(tasks ? { tasks } : {}), ...(notes ? { notes } : {}),
      rows: inSheet.map((it) => {
        // Its own row when the line has one (an update's is the row it changed); an older line's issues were all new
        // rows, one after the other from the range's first.
        const updated = it.updated === true;
        const own = Number(it.row);
        const row = Number.isInteger(own) && own > 0 ? own : !updated && written ? written.firstRow + fresh : null;
        if (!updated) fresh++;
        const no = Number(it.no);
        return {
          no: Number.isFinite(no) && it.no !== "" && it.no != null ? no : null,
          problem: short(it.problem, PROBLEM_CHARS), business: short(it.business, 40), who: short(it.who, 60), row,
          updated,
        };
      }),
      skips: skips.map((s) => ({ who: short(s.who, 60), reason: short(s.reason, 200) })),
      costUsd: money(Number(line.costUsd) || 0), cached: line.cached === true,
    });
  }
  // A skip line repeats a skip its triage line already holds; one without a triage line (only the owner's own
  // messages) is a run of its own.
  for (const line of skipped) {
    if (!isObject(line)) continue;
    const t = timeOf(line.at);
    const group = String(line.group ?? "").trim();
    if (!Number.isFinite(t) || !group) continue;
    const key = `${group}\n${t}`;
    const skip = { who: short(line.who, 60), reason: short(line.reason, 200) };
    const run = runs.get(key);
    if (run) { if (!run.fromItems) run.skips.push(skip); continue; }
    runs.set(key, { t, at: new Date(t).toISOString(), day: dayKey(t, tz), group, fromItems: false, rows: [], skips: [skip], costUsd: 0, cached: false });
  }

  const zero = (): ActivityTotal => ({ costUsd: 0, runs: 0, rows: 0, updated: 0, tasks: 0, notes: 0 });
  const totals = { today: zero(), week: zero(), month: zero() };
  const shown: Run[] = [];
  for (const r of runs.values()) {
    const ago = Math.max(0, daysBetween(r.day, today));
    for (const [total, span] of [[totals.today, 1], [totals.week, 7], [totals.month, 30]] as const) {
      if (ago >= span) continue;
      total.costUsd += r.costUsd;
      total.runs += 1;
      const updated = r.rows.filter((x) => x.updated).length;
      total.rows += r.rows.length - updated;
      total.updated = (total.updated ?? 0) + updated;
      total.tasks = (total.tasks ?? 0) + (r.tasks ?? 0);
      total.notes = (total.notes ?? 0) + (r.notes ?? 0);
    }
    if (ago < days) shown.push(r);
  }
  for (const t of Object.values(totals)) t.costUsd = money(t.costUsd);
  shown.sort((a, b) => b.t - a.t);
  return {
    tz, today, days,
    runs: shown.slice(0, o.maxRuns ?? 500).map(({ t: _t, fromItems: _f, ...run }) => run),
    totals,
  };
}
