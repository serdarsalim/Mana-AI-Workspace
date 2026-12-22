// WhatsApp's watched chats and the triage's activity: the shapes and the pure rules, shared by the cockpit's
// routes (lib/whatsapp.ts), the panel (client/src/components/whatsapp/) and public Mana's demo
// (extensions/website/client/mocks/handlers/whatsapp.ts). No node imports: the client bundles this file.
//
// The files behind them are the watcher's (tools/whatsapp/, README.md there):
//   groups.json    { groups: [ one entry per watched chat ] }; a chat's sheet settings live in its knowledge base, as a
//                  json block (sheetBlock below)
//   triage.jsonl   one line per triage: { at, group, ids, items: [issues with their No and row (updated: true when
//                  the issue went on with a row already there), then skips], range, costUsd, cached, model (which
//                  Claude answered; none for a kept answer), effort (only when it wasn't normal) }
//   skipped.jsonl  one line per skip: { at, group, who, reason }; a thread of only the owner's own messages has no
//                  triage line, just a skip with the owner's name as who
//   claude.json    the owner's default Claude for every chat, { model?, effort?, updatedAt } (Account settings ›
//                  WhatsApp, GET and PATCH /api/whatsapp/claude); a chat's own model and effort win over it

// Types only: Node strips them, so the watcher's tests import this file as it is (tools/whatsapp/test/).
import type { CompanionEffort } from "./models";

/** Post back to the WhatsApp chat: off, or each note's content (its transcript or summary) automatically. */
export type PostBack = "off" | "auto";
export const POST_BACKS: readonly PostBack[] = ["off", "auto"];
/** What a voice note posts back: its transcript or its summary. */
export type VoiceContent = "transcript" | "summary";
export const VOICE_CONTENTS: readonly VoiceContent[] = ["transcript", "summary"];
/** An older entry's voice settings, which foldVoice turns into today's: postBack said what went back ("none" for
 *  nothing), approval whether it waited for the owner's yes, telegram which texts each note's Telegram message carried. */
export type LegacyPostBack = "none" | "transcript" | "summary";
export const LEGACY_POST_BACKS: readonly LegacyPostBack[] = ["none", "transcript", "summary"];
export type LegacyApproval = "auto" | "ask";
export const LEGACY_APPROVALS: readonly LegacyApproval[] = ["auto", "ask"];
export interface LegacyTelegramVoice { transcript?: boolean; summary?: boolean }

/** A chat's voice settings as they're read (transcribeOf). */
export interface VoiceSettings {
  /** Effective processing, including text needed for post-back. */
  enabled: boolean;
  /** Summary: Claude writes two or three lines for each note of 20 seconds or more. */
  summary: boolean;
  /** Show the full transcript in ManaMeet. */
  transcript: boolean;
  /** Post back to the WhatsApp chat. */
  postBack: PostBack;
  /** What goes back. */
  content: VoiceContent;
}

/** What a chat is, from its WhatsApp id: "…@g.us" a group, anything else a contact. */
export type ChatType = "group" | "contact";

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
  /** Retired: which language Claude writes in is the knowledge base's to say. An older entry's is folded into it
   * (foldLanguage), and the watcher still reads one that hasn't been saved since. */
  language?: string;
  /** The clock for an older entry's message times and sheet dates. The cockpit no longer sets it: without one they're
   * on the owner's clock (tools/whatsapp/lib/triage.mjs), and where people are is the knowledge base's to say. */
  timeZone?: string;
  /** Retired, like the five after it: the sheet's settings are a json block in the knowledge base (sheetBlock). An
   * older entry's are folded into it (foldSheet), its business codes as a line, and the watcher still reads them
   * until then. */
  spreadsheetId?: string;
  sheetUrl?: string;
  range?: string;
  columns?: Record<string, string>;
  dateFormat?: string;
  status?: string;
  businesses?: Record<string, string>;
  /** The chat's knowledge base: what Claude reads about the chat before it sorts the messages. Who's who, where
   * people are based, which language to answer in, any rules, and the sheet's settings as a json block. */
  context?: string;
  /** Issues become sheet rows (Fill a Google Sheet). Absent means on; on, the knowledge base needs its sheet block. */
  sheetEnabled?: boolean;
  /** An issue that needs the owner becomes a task in his week (Add tasks to my week). Absent means off. */
  tasksEnabled?: boolean;
  /** Each issue gets a note in Notes with a plan for it (Write a plan in my notes). Absent means off. */
  notesEnabled?: boolean;
  /** Replies (tools/whatsapp/lib/replies.mjs): a question to the owner gets a draft answer in his voice, which waits for
   * his approval like any draft (Draft answers when someone asks me something). Absent means off. */
  draftAnswers?: boolean;
  /** A message with "@mana" is ready to answer on read. Mana sends the answer on its own, starting "Mana: " (Mana
   * answers @mana; docs/decisions/0039). Absent means off. */
  manaAnswers?: boolean;
  /** Paused: the watcher doesn't open, read or act on the chat, and on Resume what came in meanwhile is kept as read,
   * never acted on. Its settings stay. Absent means watched. */
  paused?: boolean;
  /** The Claude that does this chat's work (sorting, drafted answers, @mana answers, voice note summaries), a Claude
   * model id. Absent means the default for every chat (claude.json; WaClaude below). */
  model?: string;
  /** How hard it thinks, one of WA_EFFORTS. Absent means the default's. Each of the two is picked on its own. */
  effort?: string;
  /** Voice notes: see VoiceSettings. An older entry may hold the legacy keys until its next save (foldVoice). */
  transcribe?: {
    enabled?: boolean; summary?: boolean; transcript?: boolean; telegram?: boolean | LegacyTelegramVoice; postBack?: PostBack | LegacyPostBack; content?: VoiceContent;
    approval?: LegacyApproval;
  };
  [key: string]: unknown;
}

/** A chat in groups.json's sendTo: one Mana may send to without watching it. The file may hold a bare name. */
export interface SendToChat { name: string; title?: string; jid?: string; phone?: string }

/** Voice settings as the watcher reads them (tools/whatsapp/lib/voice.mjs).
 * A legacy chat only processes voice notes when its Transcribe switch was on. */
export function transcribeOf(c: Pick<WatchedChat, "transcribe">): VoiceSettings {
  const t: Record<string, unknown> = isObject(c.transcribe) ? c.transcribe : {};
  const old = LEGACY_POST_BACKS.includes(t.postBack as LegacyPostBack) ? (t.postBack as LegacyPostBack) : null;
  const postBack: PostBack = POST_BACKS.includes(t.postBack as PostBack) ? (t.postBack as PostBack)
    : old && old !== "none" && (t.approval === "auto" || (t.approval !== "ask" && old === "transcript")) ? "auto" : "off";
  const content: VoiceContent = VOICE_CONTENTS.includes(t.content as VoiceContent) ? (t.content as VoiceContent) : old === "summary" ? "summary" : "transcript";
  if (typeof t.transcript === "boolean") {
    const summary = t.summary === true;
    return { enabled: t.transcript || summary || postBack === "auto", transcript: t.transcript, summary, postBack, content };
  }
  const enabled = t.enabled === true;
  const oldSummary = old === "summary" || (isObject(t.telegram) && t.telegram.summary === true);
  const summary = enabled && ((typeof t.summary === "boolean" ? t.summary : oldSummary) || (postBack === "auto" && content === "summary"));
  return { enabled, transcript: enabled, summary, postBack: enabled ? postBack : "off", content };
}

/** Fold valid older fields into today's voice settings without discarding unrecognized fields. */
export function foldVoice<T>(g: T): T {
  if (!isObject(g) || !isObject(g.transcribe)) return g;
  const t = g.transcribe;
  const older = !("transcript" in t) || LEGACY_POST_BACKS.includes(t.postBack as LegacyPostBack) || "approval" in t || "telegram" in t;
  if (!older) return g;
  const reads = ["enabled", "summary", "transcript"].every((k) => t[k] == null || typeof t[k] === "boolean")
    && (t.postBack == null || POST_BACKS.includes(t.postBack as PostBack) || LEGACY_POST_BACKS.includes(t.postBack as LegacyPostBack))
    && (t.content == null || VOICE_CONTENTS.includes(t.content as VoiceContent))
    && (t.approval == null || LEGACY_APPROVALS.includes(t.approval as LegacyApproval))
    && (t.telegram == null || typeof t.telegram === "boolean"
      || (isObject(t.telegram) && ["transcript", "summary"].every((k) => (t.telegram as Record<string, unknown>)[k] == null || typeof (t.telegram as Record<string, unknown>)[k] === "boolean")));
  if (!reads) return g;
  const { approval: _approval, telegram: _telegram, ...rest } = t;
  const v = transcribeOf(g as Pick<WatchedChat, "transcribe">);
  return { ...g, transcribe: { ...rest, ...v } } as T;
}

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

export const MAX_CHATS = 50;
const TEXT_KEYS = ["name", "title", "project", "language", "timeZone", "spreadsheetId", "sheetUrl", "range", "dateFormat", "status", "context", "model", "effort"] as const;
// Optional text that means nothing when empty: dropped, so the watcher sees the key as unset (an empty dateFormat
// would fail its check). The project too: a chat needs none. An empty model or effort is the default's.
const OPTIONAL_TEXT = new Set(["title", "project", "language", "timeZone", "dateFormat", "sheetUrl", "status", "context", "model", "effort"]);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function validTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en-GB", { timeZone: tz }); return true; } catch { return false; }
}

/** The tab a range names: "Acme" for "Acme!A:K", "" when it names none. */
export function sheetTab(range: unknown): string {
  const s = String(range ?? "");
  const at = s.lastIndexOf("!");
  return at > 0 ? s.slice(0, at) : "";
}

/** A chat's language, which left its settings, as a "Language: Turkish" line after its knowledge base's text (before
 * its sheet block, which stays last), and the field gone. Safe to run on every read and save: a chat with no language
 * comes back as it was (the same object), and a knowledge base that has the line already doesn't get it twice. A
 * language or knowledge base that isn't text is left for chatProblems to name. */
export function foldLanguage<T>(g: T): T {
  if (!isObject(g) || !("language" in g)) return g;
  const { language, ...rest } = g;
  if (language == null) return rest as T;
  if (typeof language !== "string" || (rest.context != null && typeof rest.context !== "string")) return g;
  const lang = language.trim();
  if (!lang) return rest as T;
  const kb = typeof rest.context === "string" ? rest.context.trimEnd() : "";
  const line = `Language: ${lang}`;
  const has = kb.split("\n").some((l) => sameLine(l, line));
  return { ...rest, context: has ? kb : withLine(kb, line) } as T;
}

const sameLine = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

/** A line added to a knowledge base after its text: before its sheet block when it has one, so the block stays last. */
function withLine(kb: string, line: string): string {
  const b = sheetBlock(kb);
  if (!b) return kb.trim() ? `${kb.trimEnd()}\n\n${line}` : line;
  const before = kb.slice(0, b.start).trimEnd();
  return `${before ? `${before}\n\n` : ""}${line}\n\n${kb.slice(b.start)}`;
}

// ── the sheet's settings, a json block in the knowledge base ────────────────────────────────────────────────────
// The same rules as the watcher's (tools/whatsapp/lib/sheet-config.mjs, whose header has the block's format and what
// each key does); tools/whatsapp/test/sheet-config.test.mjs checks the two read every entry alike. url (the tab's
// link) and tab are needed; dateFormat, newStatus, columns (without it the watcher reads the tab's header row) and
// rules are optional.

/** The keys a sheet block may hold. */
export const SHEET_KEYS = ["url", "tab", "dateFormat", "newStatus", "columns", "rules"] as const;
/** An older entry's sheet keys, which foldSheet moves into the block. */
export const LEGACY_SHEET_KEYS = ["spreadsheetId", "sheetUrl", "range", "columns", "dateFormat", "status"] as const;

// ```json, then the block, then ``` at the start of a line. Only json-fenced blocks: a knowledge base may quote
// other code.
const FENCE = /^```json[^\S\r\n]*\r?\n([\s\S]*?)^```[^\S\r\n]*$/gim;
// A Google Sheet's link, its spreadsheet's id in group 1.
const SHEET_URL = /^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/;

export interface SheetBlock { sheet: unknown; start: number; end: number; error: string | null }

/** The knowledge base's sheet block: where it sits in the text and what it holds, with error when it doesn't read
 *  (its JSON is broken, or there are two). null when the knowledge base has none. A json block that parses without a
 *  "sheet" key isn't the sheet's; one that doesn't parse is, when it names "sheet". */
export function sheetBlock(context: unknown): SheetBlock | null {
  const text = typeof context === "string" ? context : "";
  const found: SheetBlock[] = [];
  for (const m of text.matchAll(FENCE)) {
    const start = m.index ?? 0;
    const at = { start, end: start + m[0].length };
    const body = m[1] ?? "";
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch (e) {
      if (/"sheet"\s*:/.test(body)) found.push({ ...at, sheet: undefined, error: `the sheet block isn't valid JSON: ${String((e as Error).message).slice(0, 120)}` });
      continue;
    }
    if (isObject(data) && "sheet" in data) found.push({ ...at, sheet: data.sheet, error: null });
  }
  if (!found.length) return null;
  if (found.length > 1) return { ...found[0]!, error: "the knowledge base has more than one sheet block" };
  return found[0]!;
}

// "Acme" from "Acme!A:K"; a quoted name loses its quotes ("'My Tab'!A:K" → "My Tab").
function tabOfRange(range: unknown): string {
  const tab = sheetTab(range);
  return /^'.*'$/.test(tab) ? tab.slice(1, -1).replace(/''/g, "'") : tab;
}

/** An older entry's sheet keys as a sheet block's object, with only what it has; null when it has none of them.
 *  Its link: sheetUrl when it's for the same spreadsheet (it carries the tab), else the spreadsheet by its id with
 *  the gid sheetUrl names, as the cockpit linked it before. */
export function legacySheet(g: unknown): Record<string, unknown> | null {
  if (!isObject(g) || !LEGACY_SHEET_KEYS.some((k) => g[k] != null)) return null;
  const id = typeof g.spreadsheetId === "string" ? g.spreadsheetId.trim() : "";
  const link = typeof g.sheetUrl === "string" ? g.sheetUrl.trim() : "";
  const gid = /[#&?]gid=(\d+)/.exec(link)?.[1];
  const url = id && !(/^https:\/\//i.test(link) && link.includes(`/d/${id}`))
    ? `https://docs.google.com/spreadsheets/d/${id}/edit${gid ? `#gid=${gid}` : ""}`
    : link;
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : v);
  const out: Record<string, unknown> = {};
  if (url) out.url = url;
  const tab = tabOfRange(g.range);
  if (tab) out.tab = tab;
  if (g.dateFormat != null && text(g.dateFormat) !== "") out.dateFormat = text(g.dateFormat);
  if (g.status != null && text(g.status) !== "") out.newStatus = text(g.status);
  if (isObject(g.columns) ? Object.keys(g.columns).length : g.columns != null) {
    out.columns = isObject(g.columns)
      ? Object.fromEntries(Object.entries(g.columns).map(([k, v]) => [k, typeof v === "string" ? v.trim().toUpperCase() : v]))
      : g.columns;
  }
  return out;
}

/** The raw sheet settings: the knowledge base's block, else an older entry's own keys. */
function rawSheet(g: unknown): { raw: unknown; error: string | null; fromKb: boolean } | null {
  const b = sheetBlock(isObject(g) ? g.context : undefined);
  if (b) return { raw: b.sheet, error: b.error, fromKb: true };
  const legacy = legacySheet(g);
  return legacy ? { raw: legacy, error: null, fromKb: false } : null;
}

/** What's wrong with a chat's sheet settings, as sentences; [] when they can be used. Only asked of a chat whose
 *  sheet is on. strict (a save) also names a key that isn't a setting, so a typo can't quietly turn one off; the
 *  watcher reads past it. */
export function sheetProblems(g: unknown, o: { strict?: boolean } = {}): string[] {
  const r = rawSheet(g);
  if (!r) return ["the knowledge base has no sheet block"];
  if (r.error) return [r.error];
  const s = r.raw;
  if (!isObject(s)) return ['sheet must be an object, like { "url": "…", "tab": "…" }'];
  const out: string[] = [];
  if (s.url == null || s.url === "") out.push("sheet.url is missing");
  else if (typeof s.url !== "string" || !SHEET_URL.test(s.url.trim())) out.push(`sheet.url is not a Google Sheet link: ${String(s.url).slice(0, 60)}`);
  if (s.tab == null || s.tab === "") out.push("sheet.tab is missing");
  else if (typeof s.tab !== "string" || !s.tab.trim()) out.push("sheet.tab must be the tab's name");
  if (s.dateFormat != null) {
    if (typeof s.dateFormat !== "string") out.push("sheet.dateFormat must be text");
    else if (!/yyyy|mm|dd/i.test(s.dateFormat)) out.push(`sheet.dateFormat has none of yyyy, mm, dd: ${s.dateFormat}`);
  }
  if (s.newStatus != null && typeof s.newStatus !== "string") out.push("sheet.newStatus must be text");
  if (s.columns != null) {
    if (!isObject(s.columns)) out.push('sheet.columns must give each column\'s letter, like { "problem": "E" }');
    else if (Object.keys(s.columns).length) {
      const used = new Map<string, string>();
      for (const [key, letter] of Object.entries(s.columns)) {
        if (!/^[A-Za-z]{1,3}$/.test(String(letter))) { out.push(`sheet.columns.${key} is not a column letter: ${String(letter)}`); continue; }
        const l = String(letter).toUpperCase();
        const before = used.get(l);
        if (before) out.push(`sheet.columns.${before} and sheet.columns.${key} both use ${l}`);
        used.set(l, key);
      }
      if (!s.columns.problem) out.push("sheet.columns.problem is missing");
    }
  }
  if (s.rules != null && typeof s.rules !== "string" && !(Array.isArray(s.rules) && s.rules.every((x) => typeof x === "string"))) {
    out.push("sheet.rules must be text");
  }
  if (o.strict && r.fromKb) {
    for (const k of Object.keys(s)) if (!(SHEET_KEYS as readonly string[]).includes(k)) out.push(`sheet.${k} isn't a sheet setting (${SHEET_KEYS.join(", ")})`);
  }
  return out;
}

/** A chat's sheet settings, ready to use; null when it has none that read. columns null: the tab's header row says
 *  which column is which. */
export interface SheetSettings {
  url: string; id: string; gid: string | null; tab: string; dateFormat: string; newStatus: string;
  columns: Record<string, string> | null; rules: string[];
}
export function sheetOf(g: unknown): SheetSettings | null {
  const r = rawSheet(g);
  if (!r || r.error || !isObject(r.raw)) return null;
  const s = r.raw;
  const url = typeof s.url === "string" ? s.url.trim() : "";
  const cols = isObject(s.columns) && Object.keys(s.columns).length
    ? Object.fromEntries(Object.entries(s.columns).map(([k, v]) => [k, String(v).trim().toUpperCase()]))
    : null;
  return {
    url,
    id: SHEET_URL.exec(url)?.[1] ?? "",
    gid: /[#&?]gid=(\d+)/.exec(url)?.[1] ?? null,
    tab: typeof s.tab === "string" ? s.tab.trim() : "",
    dateFormat: typeof s.dateFormat === "string" && s.dateFormat.trim() ? s.dateFormat.trim() : "yyyy-mm-dd",
    newStatus: typeof s.newStatus === "string" ? s.newStatus.trim() : "",
    columns: cols,
    rules: (Array.isArray(s.rules) ? s.rules : typeof s.rules === "string" ? [s.rules] : []).map((x) => String(x).trim()).filter(Boolean),
  };
}

/** A sheet block as it's written into a knowledge base: one setting a line, columns on a line of their own. */
export function sheetBlockText(sheet: Record<string, unknown>): string {
  const one = (v: unknown) => (isObject(v)
    ? `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${JSON.stringify(x)}`).join(", ")} }`
    : JSON.stringify(v));
  const lines = Object.entries(sheet).filter(([, v]) => v !== undefined).map(([k, v]) => `    ${JSON.stringify(k)}: ${one(v)}`);
  return `\`\`\`json\n{\n  "sheet": {\n${lines.join(",\n")}\n  }\n}\n\`\`\``;
}

/** The block a new sheet starts from: the (i) by Fill a Google Sheet shows it. */
export const SHEET_EXAMPLE = sheetBlockText({
  url: "https://docs.google.com/spreadsheets/d/…/edit#gid=…", tab: "Issues", dateFormat: "dd.mm.yyyy", newStatus: "Open",
});

/** An older entry's sheet keys, which left its settings, as a sheet block at the end of its knowledge base, and its
 *  business codes as a "Business codes: EI = …; ES = …" line after its text, before the block; the keys gone. Safe
 *  to run on every read and save: a chat without them comes back as it was (the same object), and a knowledge base
 *  that has a sheet block already keeps it (the keys are only dropped). A knowledge base that isn't text, a broken
 *  sheet block or business codes that aren't text are left for chatProblems to name. */
export function foldSheet<T>(g: T): T {
  if (!isObject(g) || ![...LEGACY_SHEET_KEYS, "businesses"].some((k) => k in g)) return g;
  if (g.context != null && typeof g.context !== "string") return g;
  const sheetKeys = LEGACY_SHEET_KEYS.some((k) => k in g);
  const block = sheetBlock(g.context);
  if (sheetKeys && block?.error) return g;
  const rest: Record<string, unknown> = { ...g };
  let kb = typeof g.context === "string" ? g.context.trimEnd() : "";
  const biz = g.businesses;
  if (biz == null) delete rest.businesses;
  else if (isObject(biz) && Object.values(biz).every((v) => typeof v === "string")) {
    const pairs = Object.entries(biz).map(([k, v]) => [k.trim(), String(v).trim()] as const).filter(([k]) => k);
    const line = `Business codes: ${pairs.map(([k, v]) => (v ? `${k} = ${v}` : k)).join("; ")}`;
    if (pairs.length && !kb.split("\n").some((l) => sameLine(l, line))) kb = withLine(kb, line);
    delete rest.businesses;
  }
  if (sheetKeys) {
    const legacy = legacySheet(g);
    if (!block && legacy && Object.keys(legacy).length) kb = kb.trim() ? `${kb}\n\n${sheetBlockText(legacy)}` : sheetBlockText(legacy);
    for (const k of LEGACY_SHEET_KEYS) delete rest[k];
  }
  if (kb.trim()) rest.context = kb;
  else delete rest.context;
  return rest as T;
}

/** The plain-language start of a knowledge base with no text of its own, for the owner to fill in: what the chat is,
 *  who's who, what Claude does with its messages (said only with the sheet on) and the language. A folded chat gets
 *  it above its folded lines and its sheet block; the chat settings show it as the empty box's hint, never as its text. */
export function kbStarter(o: { sheet: boolean; language?: string }): string {
  return [
    "What this chat is: …",
    "Who's who and where they're based: …",
    o.sheet ? "What Claude should do with messages here: file each reported problem as a row in the sheet below; skip chit-chat." : "",
    `Language: ${o.language?.trim() || "…"}`,
  ].filter(Boolean).join("\n");
}

/** A knowledge base typed in a chat's settings, kept as written: an emptied box saves as empty. With Fill a Google
 *  Sheet on and no sheet settings left (the sheet block taken out, or the box emptied), the sheet goes off with it, so
 *  the chat saves instead of waiting for a block the owner just removed. A block that's there but doesn't read keeps the
 *  sheet on, for the save to refuse and name (chatProblems). → the chat, and whether this turned its sheet off. */
export function editKnowledge<T extends WatchedChat>(g: T, text: string): { chat: T; sheetOff: boolean } {
  const chat: T = { ...g, context: text };
  const sheetOff = chat.sheetEnabled !== false && !rawSheet(chat);
  return { chat: sheetOff ? { ...chat, sheetEnabled: false } : chat, sheetOff };
}

/** Fill a Google Sheet switched in a chat's settings. On without a sheet block: the example goes at the bottom of the
 *  knowledge base to fill in, with the starter above it when there's nothing else, and the chat saves once the block
 *  reads. Off: the chat saves as it is, block and all (a chat whose sheet is off needs none, and a broken one waits
 *  until it's on), except that the example, untouched, comes out again. */
export function switchSheet<T extends WatchedChat>(g: T, on: boolean): T {
  const c: T = { ...g, sheetEnabled: on };
  const kb = (c.context ?? "").trim();
  if (on && !sheetBlock(c.context)) c.context = `${kb || kbStarter({ sheet: true })}\n\n${SHEET_EXAMPLE}`;
  if (!on && kb.includes(SHEET_EXAMPLE)) {
    const rest = kb.replace(SHEET_EXAMPLE, "").trim();
    c.context = rest === kbStarter({ sheet: true }) ? "" : rest;
  }
  return c;
}

/** An older entry in today's shape: its voice settings in today's keys (foldVoice), its language and its sheet folded
 *  into its knowledge base, which reads as plain words first, then the folded lines (language, business codes), then
 *  the sheet block last. A knowledge base with no text of its own gets kbStarter above them. A chat with nothing to
 *  fold comes back as it was (the same object). */
export function foldChat<T>(g0: T): T {
  const g = foldVoice(g0);
  const f = foldSheet(foldLanguage(g));
  if (f === g || !isObject(g) || !isObject(f) || typeof f.context !== "string") return f;
  const own = typeof g.context === "string" ? g.context : "";
  const ownBlock = sheetBlock(own);
  if ((ownBlock ? own.slice(0, ownBlock.start) + own.slice(ownBlock.end) : own).trim()) return f;
  // No text of its own: the starter, then what was folded (one line each), then the block.
  const b = sheetBlock(f.context);
  const lines = (b ? f.context.slice(0, b.start) + f.context.slice(b.end) : f.context).split("\n").map((l) => l.trim()).filter(Boolean);
  const lang = lines.find((l) => /^language\s*:/i.test(l));
  const head = kbStarter({ sheet: f.sheetEnabled !== false, language: lang ? lang.replace(/^language\s*:/i, "") : "" });
  const text = [head, ...lines.filter((l) => l !== lang)].join("\n");
  return { ...f, context: b ? `${text}\n\n${f.context.slice(b.start, b.end)}` : text } as T;
}

/** A tidy copy: text trimmed, empty optional text dropped, column letters upper case, empty business codes
 * dropped, a language and an older entry's sheet folded into the knowledge base (foldChat). Everything else, unknown
 * keys included, as it was. */
export function cleanChat(g: unknown): unknown {
  if (!isObject(g)) return g;
  const c: Record<string, unknown> = { ...g };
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
  if (isObject(c.columns)) {
    c.columns = Object.fromEntries(Object.entries(c.columns).map(([k, v]) => [k, typeof v === "string" ? v.trim().toUpperCase() : v]));
  }
  if (isObject(c.businesses)) {
    c.businesses = Object.fromEntries(Object.entries(c.businesses)
      .map(([k, v]) => [k.trim(), typeof v === "string" ? v.trim() : v] as const)
      .filter(([k]) => k));
  }
  return foldChat(c);
}

/** What's wrong with one entry, in words for the panel: the watcher's own check (checkGroup in
 * tools/whatsapp/lib/triage.mjs), and, strict, a key in the sheet block that isn't a setting. As there, a chat whose
 * sheet is off needs no sheet block (a broken one waits until it's turned on), and no chat needs a project. */
export function chatProblems(g: unknown): string[] {
  if (!isObject(g)) return ["not an object"];
  const out: string[] = [];
  if (typeof g.name !== "string" || !g.name.trim()) out.push("name is missing");
  else if (g.name.length > 200) out.push("name is longer than 200 characters");
  if (g.title != null && (typeof g.title !== "string" || g.title.length > 200)) out.push("title must be text of at most 200 characters");
  if (g.jid != null && !cleanJid(g.jid)) out.push(`jid is not a WhatsApp id: ${String(g.jid).slice(0, 40)}`);
  if (g.phone != null && !cleanPhone(g.phone)) out.push(`phone is not a number: ${String(g.phone).slice(0, 40)}`);
  if (g.project != null && typeof g.project !== "string") out.push("project must be text");
  if (g.sheetEnabled !== false) out.push(...sheetProblems(g, { strict: true }));
  for (const k of ["language", "context", "timeZone"]) {
    if (g[k] != null && typeof g[k] !== "string") out.push(`${k} must be text`);
  }
  if (typeof g.timeZone === "string" && g.timeZone && !validTimeZone(g.timeZone)) out.push(`timeZone is not a time zone: ${g.timeZone}`);
  if (g.businesses != null && (!isObject(g.businesses) || Object.values(g.businesses).some((v) => typeof v !== "string"))) {
    out.push("businesses must map codes to names");
  }
  for (const k of ["sheetEnabled", "tasksEnabled", "notesEnabled", "draftAnswers", "manaAnswers", "paused"]) {
    if (g[k] != null && typeof g[k] !== "boolean") out.push(`${k} must be true or false`);
  }
  // The watcher's words for the same (checkGroup in tools/whatsapp/lib/triage.mjs).
  if (g.model != null && !validWaModel(g.model)) out.push("model must be a Claude model id, like claude-opus-5-6");
  if (g.effort != null && !validWaEffort(g.effort)) out.push(`effort must be one of ${WA_EFFORTS.join(", ")}`);
  if (g.transcribe != null) {
    if (!isObject(g.transcribe)) out.push("transcribe must be an object");
    else {
      // Today's keys, and an older entry's that foldVoice couldn't turn into them.
      const t = g.transcribe;
      for (const k of ["enabled", "summary", "transcript"]) {
        if (t[k] != null && typeof t[k] !== "boolean") out.push(`transcribe.${k} must be true or false`);
      }
      if (t.postBack != null && !POST_BACKS.includes(t.postBack as PostBack) && !LEGACY_POST_BACKS.includes(t.postBack as LegacyPostBack)) {
        out.push('transcribe.postBack must be "off" or "auto"');
      }
      if (t.content != null && !VOICE_CONTENTS.includes(t.content as VoiceContent)) out.push('transcribe.content must be "transcript" or "summary"');
      if (t.approval != null && !LEGACY_APPROVALS.includes(t.approval as LegacyApproval)) out.push('transcribe.approval must be "auto" or "ask"');
      if (t.telegram != null && typeof t.telegram !== "boolean") {
        if (!isObject(t.telegram)) out.push("transcribe.telegram must be true or false");
        else for (const k of ["transcript", "summary"]) {
          if (t.telegram[k] != null && typeof t.telegram[k] !== "boolean") out.push(`transcribe.telegram.${k} must be true or false`);
        }
      }
    }
  }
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
/** Claude ids that left the pickers, and what a chat or default saved on one runs now. The same map is in the watcher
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

/** Which Claude does the work, and how hard it thinks: the default for every chat (claude.json in the watcher's folder,
 *  over WA_MODEL at normal), or a chat's own (chatClaude). */
export interface WaClaude { model: string; effort: WaEffort }

/** A Claude model id, by the watcher's own rule (validModel in tools/whatsapp/lib/claude.mjs). Not only this build's
 *  list: a chat saved with a model that later left the list still saves, and still runs. */
export function validWaModel(v: unknown): v is string {
  return typeof v === "string" && v.trim().length <= 100 && /^claude-[a-z0-9][a-z0-9-]*$/i.test(v.trim());
}
export function validWaEffort(v: unknown): v is WaEffort {
  return (WA_EFFORTS as readonly unknown[]).includes(v);
}

/** A chat's Claude as the watcher works it out (claudeFor in tools/whatsapp/lib/claude.mjs): its own model and effort,
 *  each on its own, else the default's. */
export function chatClaude(c: Pick<WatchedChat, "model" | "effort">, dflt: WaClaude): WaClaude {
  return { model: currentWaModel(validWaModel(c.model) ? c.model : dflt.model), effort: validWaEffort(c.effort) ? c.effort : dflt.effort };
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

/** One line for an error message: "Automation Check: the knowledge base has no sheet block | Chat 2: name is missing". */
export function problemsText(problems: ChatProblem[]): string {
  return problems.map((p) => `${p.name || (p.index >= 0 ? `Chat ${p.index + 1}` : "The list")}: ${p.problems.join("; ")}`).join(" | ");
}

// ── links into the sheet ─────────────────────────────────────────────────────────────────────────────────────

/** What the links below take: a chat, its sheet in its knowledge base or, until it's saved, in its own keys. */
export type SheetSource = Pick<WatchedChat, "spreadsheetId" | "sheetUrl" | "range" | "columns" | "dateFormat" | "status" | "context">;

/** The tab's id from the chat's sheet link (…#gid=1328124966), or null. */
export function sheetGid(c: SheetSource): string | null {
  return sheetOf(c)?.gid ?? null;
}

/** The chat's sheet: its link (it carries the tab). Null when it has no Google Sheet link. */
export function sheetLink(c: SheetSource): string | null {
  const s = sheetOf(c);
  return s?.id ? s.url : null;
}

/** A link that opens the sheet on one row. Without the tab's gid, the sheet itself: a range alone would land on
 * whichever tab opens first. */
export function rowLink(c: SheetSource, row: number, firstCol: string, lastCol: string): string | null {
  const s = sheetOf(c);
  if (!s?.id || !s.gid) return sheetLink(c);
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(s.id)}/edit#gid=${s.gid}&range=${firstCol}${row}:${lastCol}${row}`;
}

/** The range the Sheets API says it wrote, "Acme!B25:K26" or "'Tab 2'!B25:K25": its first row and columns. */
export function writtenRange(range: unknown): { firstCol: string; lastCol: string; firstRow: number } | null {
  const m = /!\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?\d+)?$/.exec(String(range ?? ""));
  if (!m) return null;
  const firstCol = m[1]!.toUpperCase();
  return { firstCol, lastCol: (m[3] ?? m[1]!).toUpperCase(), firstRow: Number(m[2]) };
}

// ── activity ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface ActivityRow {
  no: number | null; problem: string; business: string; who: string; row: number | null; url: string | null;
  /** The issue went on with a row already in the sheet, which the triage updated (its problem, link and steps), rather
   *  than filing a new one. buildActivity always says; optional for runs made elsewhere. */
  updated?: boolean;
}
export interface ActivitySkip { who: string; reason: string }
/** One triage run: the rows it wrote and the messages it skipped. A thread of only the owner's own messages is a run
 * with no rows and one skip, at no cost. A chat with its sheet off writes no rows. tasks, notes: the week tasks it
 * added and the notes it wrote or added an update to (What Claude can do), when there were any. */
export interface ActivityRun {
  at: string; day: string; group: string; rows: ActivityRow[]; skips: ActivitySkip[]; costUsd: number; cached: boolean; sheet: string | null;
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

export function buildActivity(triage: unknown[], skipped: unknown[], chats: WatchedChat[], o: { now: number; days?: number; tz?: string; maxRuns?: number }): Activity {
  const tz = o.tz && validTimeZone(o.tz) ? o.tz : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const days = Math.min(90, Math.max(1, Math.floor(o.days ?? 30)));
  const today = dayKey(o.now, tz);
  const byName = new Map(chats.map((c) => [c.name, c]));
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
    // A chat with its sheet off: its issues went to the owner's week and notes only, numbered by Mana, never a row.
    const noSheet = line.sheet === false;
    const chat = byName.get(group);
    const written = writtenRange(line.range);
    const tasks = issues.filter((i) => isObject(i.task) && i.task.added === true).length;
    const notes = issues.filter((i) => isObject(i.note) && (i.note.added === true || i.note.appended === true)).length;
    let fresh = 0;
    runs.set(`${group}\n${t}`, {
      t, at: new Date(t).toISOString(), day: dayKey(t, tz), group, fromItems: skips.length > 0,
      ...(tasks ? { tasks } : {}), ...(notes ? { notes } : {}),
      rows: (noSheet ? [] : issues).map((it) => {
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
          url: chat ? (row != null && written ? rowLink(chat, row, written.firstCol, written.lastCol) : sheetLink(chat)) : null,
          updated,
        };
      }),
      skips: skips.map((s) => ({ who: short(s.who, 60), reason: short(s.reason, 200) })),
      costUsd: money(Number(line.costUsd) || 0), cached: line.cached === true, sheet: chat && !noSheet ? sheetLink(chat) : null,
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
    const chat = byName.get(group);
    runs.set(key, { t, at: new Date(t).toISOString(), day: dayKey(t, tz), group, fromItems: false, rows: [], skips: [skip], costUsd: 0, cached: false, sheet: chat ? sheetLink(chat) : null });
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
