// The WhatsApp page's pure logic, apart from its drawing so it can be tested: what the right pane shows (a chat's
// messages, Settings or Add chat), what's selected in the list, and on a phone which of the two shows; what a text
// field in a chat's settings shows while it's typed in, and how its change is laid over a newer copy of groups.json;
// what each choice of Replies does; how a voice note reads in its bubble, what a batch's block says was filed, which
// messages the chat leaves out, and what a message's menu holds. No imports: the tests run it as it is.
//
// The list is the nav. In Settings a Watcher row sits at its top (selected when Settings opens from its button), and a
// chat's row opens that chat's settings instead of its messages. The Settings button again, or Back to chat, returns
// to the selected chat's messages; from the Watcher, to the last chat that was open. A phone shows one pane at a time:
// the list, then the pane with a back at its top.

export type Mode = "chat" | "settings" | "add";

export interface View {
  mode: Mode;
  /** The selected chat, "" for none: its messages in chat mode, its settings in Settings (unless the Watcher row is
   *  selected), and where Back to chat goes. */
  chat: string;
  /** Settings: the Watcher row is selected, not a chat. */
  watcher: boolean;
  /** A phone shows the right pane (true) or the list. A wide page shows both. */
  detail: boolean;
  /** Where the settings were opened from, for a phone's back: the list, or the chat's header (back to its messages). */
  from: "list" | "chat";
}

/** A fresh page: the chat open last in this tab, or the list. */
export function startView(chat: string): View {
  return { mode: "chat", chat, watcher: false, detail: !!chat, from: "list" };
}

/** A chat's row: its messages, or in Settings its settings. In Add chat, its messages. */
export function pickChat(v: View, name: string): View {
  return { mode: v.mode === "settings" ? "settings" : "chat", chat: name, watcher: false, detail: true, from: "list" };
}

/** The Watcher row, which only Settings shows. */
export function pickWatcher(v: View): View {
  return { ...v, mode: "settings", watcher: true, detail: true, from: "list" };
}

/** The Settings button: Settings on the Watcher (a phone shows the list first), or back to the chat. */
export function toggleSettings(v: View): View {
  if (v.mode === "settings") return backToChat(v);
  return { mode: "settings", chat: v.chat, watcher: true, detail: false, from: "list" };
}

/** Back to chat: the selected chat's messages; from the Watcher, the last chat open; the list when there's none. */
export function backToChat(v: View): View {
  return { mode: "chat", chat: v.chat, watcher: false, detail: !!v.chat, from: "list" };
}

/** The chat's name in its header: Settings on that chat. */
export function chatSettings(v: View): View {
  return { mode: "settings", chat: v.chat, watcher: false, detail: !!v.chat, from: "chat" };
}

/** A phone's back at the top of the right pane: to the chat's messages when its settings were opened from its
 *  header, else to the list (Settings' list in Settings, the chats' from a chat or Add chat). */
export function back(v: View): View {
  if (v.mode === "settings" && v.from === "chat") return backToChat(v);
  if (v.mode === "add") return { ...backToChat(v), detail: false };
  return { ...v, detail: false };
}

/** Add chat: the picker in the right pane, opened from the chat list. */
export function openAdd(v: View): View {
  return { mode: "add", chat: v.chat, watcher: false, detail: true, from: "list" };
}

/** A chat's settings, opened from elsewhere on the page: one just added, or one Add chat found already in Mana. */
export function openSettings(_v: View, name: string): View {
  return { mode: "settings", chat: name, watcher: false, detail: true, from: "list" };
}

/** A chat taken out of Mana: when it was the selected one, nothing is open any more. */
export function removed(v: View, name: string): View {
  if (!name || v.chat !== name) return v;
  if (v.mode === "settings" && v.watcher) return { ...v, chat: "" };
  return { mode: "chat", chat: "", watcher: false, detail: false, from: "list" };
}

/** A chat renamed in Mana: the page follows it. */
export function renamed(v: View, from: string, to: string): View {
  return v.chat === from && to ? { ...v, chat: to } : v;
}

export function watcherSelected(v: View): boolean {
  return v.mode === "settings" && v.watcher;
}

export function chatSelected(v: View, name: string): boolean {
  return !!name && v.chat === name && (v.mode === "chat" || (v.mode === "settings" && !v.watcher));
}

/** The chat's messages are on screen, so the list doesn't count them as unread. */
export function messagesShown(v: View, name: string): boolean {
  return v.mode === "chat" && v.detail && !!name && v.chat === name;
}

// ── saving ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** What's typed in a chat's text fields (its instructions) and not saved yet, by field. A field saves when
 *  it's left, and the pane is drawn again meanwhile: the watcher's status every 5 s, Saved fading after a save, a
 *  newer copy of the chats. Each drawing puts the field's text in the box, so until it's left that's what's typed
 *  there: the saved text would wipe it a few seconds in, and leaving the field would find nothing to save. */
export class Typing {
  private typed = new Map<string, string>();

  /** What the field shows: what's typed in it until it's left, else the saved text. */
  shown(field: string, saved: string): string {
    return this.typed.get(field) ?? saved;
  }

  /** A key typed in the field, or a paste, a cut or an undo. */
  input(field: string, text: string): void {
    this.typed.set(field, text);
  }

  /** The field left with this text in it: the text to save, or null when it's the saved text. */
  leave(field: string, text: string, saved: string): string | null {
    this.typed.delete(field);
    return text === saved ? null : text;
  }

  /** What's typed dropped: in one field (Escape), or in all of them (another chat's settings). */
  drop(field?: string): void {
    if (field === undefined) this.typed.clear();
    else this.typed.delete(field);
  }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** My changes to one entry (mine against base, key by key) laid over a newer copy of it: what the watcher wrote
 *  meanwhile (a WhatsApp id it learned) stays, unless I changed that key too. A key I removed is removed. */
export function rebase<T extends object>(base: T | null | undefined, mine: T, fresh: T): T {
  const out = { ...fresh } as unknown as Record<string, unknown>;
  const b = (base ?? {}) as unknown as Record<string, unknown>;
  const m = mine as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(b), ...Object.keys(m)])) {
    if (same(b[k], m[k])) continue;
    if (m[k] === undefined) delete out[k];
    else out[k] = m[k];
  }
  return out as unknown as T;
}

// ── Replies ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the picked one of Off, Suggest and Live does, in the line under the control. where: a chat of the owner's; one
 *  Mana is in too with its own account, which then does the answering; or a chat on Mana's account. */
export function repliesLine(replies: "off" | "suggest" | "live", where: "owner" | "shared" | "mana", group: boolean): string {
  if (where === "owner") {
    return { off: "Mana stays quiet unless you call it.", suggest: "When someone calls Mana, it writes an answer and you send it.", live: "Mana answers by itself when someone talks to it." }[replies];
  }
  if (where === "shared") {
    return {
      off: "Mana is in this chat with its own account and stays quiet.",
      suggest: "Mana writes a reply from its own account, you send it.",
      live: "Mana answers by itself, from its own account, when someone talks to it.",
    }[replies];
  }
  return {
    off: "Mana doesn't read this chat.",
    suggest: group ? "Mana writes a reply when someone calls it, you send it." : "Mana writes a reply, you send it.",
    live: group ? "Mana answers by itself when someone talks to it." : "Mana answers every message by itself.",
  }[replies];
}

/** What Voice notes as text does, in the line under the control. byMana: Mana is in the chat with its own account and not
 *  told to ignore it, and then the text goes out from there. */
export function voiceLine(voice: "me" | "everyone", byMana: boolean): string {
  if (voice === "me") return "You read them here. Nothing goes into the chat until you send it.";
  return byMana ? "Mana posts the text in the chat, from its own account, as a reply to the voice note." : "The text also goes into the chat, as a reply to the voice note.";
}

// ── search ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The names more than one search result shares, with how many share each, in the results' order. */
export function sharedNames(results: ReadonlyArray<{ name: string }>): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const r of results) counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
  return [...counts].filter(([, n]) => n > 1).map(([name, count]) => ({ name, count }));
}

// ── a voice note ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A transcribed voice note in its bubble. With a summary, the summary shows and the transcript is folded under
 *  Transcript, one button that opens and closes it (the page says which with aria-expanded). Without one, the
 *  transcript shows cut to its first two lines, with Show more; the page shows that button only when the two lines
 *  don't hold all of it, which depends on the bubble's width. */
export interface VoiceView {
  /** The summary under the note, "" for none. */
  summary: string;
  /** The transcript, "" for none. */
  transcript: string;
  /** How the transcript shows: whole, cut to its first two lines, or folded under the summary. */
  shows: "whole" | "cut" | "folded";
  /** The button that opens and closes the transcript, "" for none. */
  toggle: "" | "Transcript" | "Show more" | "Show less";
}

/** How a voice note reads: open, the transcript was opened (Transcript, Show more). */
export function voiceView(v: { transcript?: string; summary?: string }, open: boolean): VoiceView {
  const summary = (v.summary ?? "").trim();
  const transcript = (v.transcript ?? "").trim();
  if (!transcript) return { summary, transcript, shows: "folded", toggle: "" };
  if (summary) return { summary, transcript, shows: open ? "whole" : "folded", toggle: "Transcript" };
  return { summary, transcript, shows: open ? "whole" : "cut", toggle: open ? "Show less" : "Show more" };
}

/** Whether a draft is a voice note's transcript on its way into the chat, or just sent there, with the note on the page:
 *  the note shows the text, so the draft only says what it is (as a message with posted does). */
export function repeatsNote(d: { kind?: string; replyTo?: string }, messages: readonly { id: string; voice?: { transcript?: string } }[]): boolean {
  return d.kind === "transcript" && messages.some((m) => m.id === d.replyTo && !!m.voice?.transcript);
}

const bare = (s: string | undefined): string => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Whether a voice note's transcript is in the chat, or on its way there: a draft of it that wasn't stopped, or a message
 *  after the note that says the same (posted; WhatsApp changes spacing and signs, so the letters are compared). */
export function noteInChat(note: { id: string; ts: number; voice?: { transcript?: string } }, page: {
  messages: readonly { ts: number; text: string; posted?: boolean }[]; drafts: readonly { kind?: string; replyTo?: string; status: string }[];
}): boolean {
  if (page.drafts.some((d) => d.kind === "transcript" && d.replyTo === note.id && !notSent(d))) return true;
  const start = bare(note.voice?.transcript).slice(0, 80);
  return !!start && page.messages.some((m) => m.posted === true && m.ts >= note.ts && bare(m.text).startsWith(start));
}

// ── what a batch became ──────────────────────────────────────────────────────────────────────────────────────────

/** A sheet a batch's rows are in, with the tab they're in. */
export interface FiledIn { id: string; name: string; gid?: string | null }
/** One issue of a batch: its No and row in the sheet it names, in the tab its own gid says. updated: the batch went on
 *  with a row already there. known: it was filed and answered before, so nothing was written. asked: Mana wasn't sure
 *  which project it's about, so nothing was written and the owner says where it goes: problem, and i, its place among the
 *  batch's issues. */
export interface FiledIssue { no: number | null; row?: number | null; gid?: string | null; updated?: boolean; known?: boolean; asked?: boolean; sheet?: string; i?: number; problem?: string }
/** noted: its project has no sheet, so it has Mana's own number. */
export type FiledWhat = "filed" | "updated" | "known" | "noted";
/** What the block under a batch says for one sheet, new rows first. sheet null: the record doesn't say which. */
export interface FiledLine { sheet: FiledIn | null; parts: Array<{ what: FiledWhat; issues: FiledIssue[] }> }

/** What the list of places gives (whatsapp-place.ts) → what the watcher takes. */
export const placeOf = (picked: string): { app: string } | { sheet: string } | null =>
  picked.startsWith("app:") ? { app: picked.slice(4) } : picked.startsWith("sheet:") ? { sheet: picked.slice(6) } : null;

/** A batch's issues by the sheet they went to, in the order they came. unsure: the ones that went nowhere, because Mana
 *  wasn't sure which project they're about. */
export function filedLines(rows: readonly FiledIssue[], sheets: readonly FiledIn[] = []): { lines: FiledLine[]; unsure: FiledIssue[] } {
  const lines = new Map<string, FiledLine>();
  const unsure: FiledIssue[] = [];
  for (const r of rows) {
    if (r.asked || (!r.sheet && r.row == null && r.no == null && !r.known)) { unsure.push(r); continue; }
    const key = r.sheet ?? "";
    const line = lines.get(key) ?? { sheet: sheets.find((s) => s.id === r.sheet) ?? null, parts: [] };
    lines.set(key, line);
    // A record that names its sheets names every row's; one without any filed all of them in the chat's one sheet.
    const what: FiledWhat = sheets.length && !r.sheet ? "noted" : r.known ? "known" : r.updated ? "updated" : "filed";
    const part = line.parts.find((x) => x.what === what);
    if (part) part.issues.push(r);
    else line.parts.push({ what, issues: [r] });
  }
  const order: FiledWhat[] = ["filed", "updated", "known", "noted"];
  for (const l of lines.values()) l.parts.sort((a, b) => order.indexOf(a.what) - order.indexOf(b.what));
  return { lines: [...lines.values()], unsure };
}

/** The composer's text once a ready reply is put in it: alone in an empty box, after what's typed there, and never twice. */
export function withReply(typed: string, reply: string): string {
  const add = reply.trim();
  if (!typed.trim()) return add;
  return typed.includes(add) ? typed : `${typed.trimEnd()}\n\n${add}`;
}

// ── what the chat leaves out ─────────────────────────────────────────────────────────────────────────────────────

/** The draft statuses of a message that never went out: it failed, the queue refused it, it expired, or the owner
 *  skipped it. */
const NOT_SENT: ReadonlySet<string> = new Set(["failed", "refused", "expired", "rejected"]);

/** A message of the owner's or Mana's that never reached the chat. The chat shows what's in WhatsApp, so it leaves these
 *  out, and a send that failed is told in Mana's Notifications, not in the chat (2026-12-09). The one test of
 *  it, on the draft's status: the watcher keeps a failed send in the chat's data with status "failed", and no field
 *  of its own (docs/decisions/0044-whatsapp-failures-in-notifications.md). */
export function notSent(d: { status: string }): boolean {
  return NOT_SENT.has(d.status);
}

// ── a message's menu ─────────────────────────────────────────────────────────────────────────────────────────────

/** summary, transcript: posted back into the chat as the owner's own message, quoting the note. copy: text to the
 *  clipboard. */
export type MenuAction = "reply" | "summary" | "transcript" | "copy" | "ask" | "issue";
export interface MenuItem {
  action: MenuAction;
  label: "Reply" | "Send summary to chat" | "Send transcript to chat" | "Copy transcript" | "Copy" | "Ask Mana" | "File as issue";
  /** What Copy copies. */
  text?: string;
}

/** A voice note can send whichever text is visible and copy its transcript when shown. A text can be copied. */
export function messageMenu(m: { id?: string; text?: string; links?: string[]; voice?: { status: string; transcript?: string; summary?: string } }, o: { raise?: boolean; ask?: boolean } = {}): MenuItem[] {
  // Reply quotes the message in WhatsApp: only one the watcher has (an id) can be quoted, so a draft gets none.
  const reply: MenuItem[] = m.id ? [{ action: "reply", label: "Reply" }] : [];
  // Ask Mana (o.ask: his assistant is on this page) and File as issue (o.raise: the page says this message may be
  // raised) need words to ask about or file, as Copy needs them to copy.
  const issue: MenuItem[] = [...(m.id && o.ask ? [{ action: "ask", label: "Ask Mana" } as const] : []), ...(m.id && o.raise ? [{ action: "issue", label: "File as issue" } as const] : [])];
  if (m.voice) {
    if (m.voice.status !== "done") return reply;
    const transcript = (m.voice.transcript ?? "").trim();
    const items: MenuItem[] = [...reply];
    if (m.voice.summary?.trim()) items.push({ action: "summary", label: "Send summary to chat" });
    if (transcript) items.push({ action: "transcript", label: "Send transcript to chat" }, { action: "copy", label: "Copy transcript", text: transcript }, ...issue);
    return items;
  }
  const text = (m.text ?? "").trim() || (m.links?.[0] ?? "").trim();
  return text ? [...reply, { action: "copy", label: "Copy", text }, ...issue] : reply;
}
