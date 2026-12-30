// One chat on the WhatsApp page: its messages oldest first on the chat paper, the drafts waiting for the owner's yes and
// the replies Mana suggests at the foot, and the composer. What Mana did about each incoming batch (the watcher's own record,
// tools/whatsapp/lib/chats.mjs: nothing here is guessed) and who sent a message Mana wrote are small grey symbols in the
// bubble's footer, beside its time, each opening a box on hover with its name and, when it has one, why (words there compete with
// the message, and a reason under the bubble pushed the chat around). Under a
// batch's last bubble a quiet block says which sheet its issues were filed in, as which numbers, and what Mana found when
// it looked into them, which only he sees. The reply it got ready waits at the foot on his own side, like a draft: Use
// moves it into the composer (it never sends), Discard drops it for good. No failed send shows in
// the chat: a message that never went out is left out (notSent), and Mana's Notifications tell it. What he types goes out
// at once: his Send is the approval (the watcher's POST /send). A voice note shows its text, with a long one's summary
// above and the text under Transcript. Each bubble's menu opens from its chevron or with a right-click. It can send any visible voice text back as his own message, quoting the note, and
// copy the transcript when shown. The chat's name
// in the header opens its settings. In dev's copy of production (status snapshot) sends are simulated, and what went
// out that way says "Dev, not sent".
//
// It reads GET /api/whatsapp/w/messages when it opens, when the page's status says something moved (tick), and every
// 2.5 s while a message is on its way, or 30 s while Mana looks into what was reported. Older messages come on request.

import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/sc-icon";
import { composer } from "./composer";
import { chatType, cleanPhone, phoneOf, sheetLink, waTitle } from "@shared/lib/whatsapp-model";
import {
  DEMO_TOAST, MAX_TEXT, ask, clock, dayName, decideAccess, duration, markSeen, messagesUrl, myLogin, readProblem, working,
  type AccessDecision, type Character, type ChatPage, type Gate, type IssueDone, type ListChat, type Look, type Outcome, type PageDraft, type PageMessage, type PageVoice, type ReplyKind, type WatchedChat, type WatcherStatus,
  currentAccount, suggestReply,
} from "./whatsapp-api";
import { quoteInChat } from "@/lib/row-text-actions";
import "./whatsapp-place";
import "@/components/ui/sc-tooltip";
import { openMenu, type MenuEntry } from "@/components/ui/open-menu";
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, chatAvatar, linkify, messageAttachment, senderAvatar, senderColours } from "./whatsapp-ui";
import { filedLines, messageMenu, noteInChat, notSent, repeatsNote, voiceView, withReply, type FiledIn, type FiledIssue, type FiledWhat, type MenuItem } from "./whatsapp-view";
import { onFrontPage } from "@/lib/desktop";

const PAGE_N = 60;
const MAX_N = 200;
const FAST_MS = 2_500;
const TYPING_MS = 1_500;
const FAST_FOR_MS = 120_000;
const LOOK_MS = 30_000;
const LOOK_FOR_MS = 15 * 60_000;
const OPEN = new Set(["pending", "approved"]);
/** A draft waiting for the owner over the composer. fixed: the gate decides it, not this card. */
type Waiting = { id: string; t: number; label: string; text: string; fixed: boolean; draft: PageDraft };

type Item = { t: number; m: PageMessage; d?: undefined } | { t: number; d: PageDraft; m?: undefined };
const draftAt = (d: PageDraft): number => d.sentAt || d.decidedAt || d.createdAt || 0;
const KIND_WORD = { transcript: "Transcript", summary: "Summary" } as const;
/** A voice note's transcript in the chat, for everyone there. The note shows the text, so the page doesn't show it twice. */
const posted = (sent: boolean) => html`<span class="wa-voice"><sc-icon name="lucide-mic" aria-hidden="true"></sc-icon>${sent ? "Transcript sent to the chat" : "Transcript for the chat"}</span>`;
/** The element a voice note's Transcript or Show more opens (aria-controls): one per message on the page. */
const transcriptId = (messageId: string): string => `wa-transcript-${messageId.replace(/[^\w-]/g, "_")}`;

/** On screen: not hidden by a phone's one-pane-at-a-time. */
function visible(el: HTMLElement): boolean {
  return typeof el.checkVisibility === "function" ? el.checkVisibility() : el.offsetParent !== null;
}

/** A small grey tag in a bubble's footer, beside its time: what Mana did about the message, or who sent it. One with
 *  an href opens what it names (a plan in Notes); one with a reason (why) shows the reason under the bubble on a click,
 *  and folds it again on the next. */
interface Tag {
  /** The symbol it shows (a lucide name): words here would compete with the message beside them. */
  icon: string;
  /** What the symbol means, on hover and for a screen reader. */
  label: string;
  /** What stays written beside the symbol: an issue's number, how many tasks. */
  short?: string;
  href?: string;
  /** Why, under its name in the hover box. */
  why?: string[];
}

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The tag of an issue no sheet holds: "Issue #3" by Mana's own number, "updated" when the batch went on with it. */
const issueText = (no: number | null, updated = false): string => `${no != null ? `Issue #${no}` : "Issue"}${updated ? " updated" : ""}`;
/** What the block under a batch says before an issue's numbers. "in <sheet>" goes with the first two. */
const FILED_WORDS: Record<Exclude<FiledWhat, "noted">, string> = { filed: "Filed", updated: "Updated", known: "Already answered" };

const looksOf = (o: Outcome): Look[] => ((o.kind === "filed" || o.kind === "noted") && Array.isArray(o.look) ? o.look : []);

/** Who sent a message Mana wrote, as its tag: an agent on the owner's say-so in their chat with it (approval; who, and their
 *  words, in its hover box), Mana's own answer to an @mana (a chat's Replies), or Mana, on its own (a voice note posted back)
 *  or on his Send here. */
function sentTag(s: { from?: string; approval?: string; mana?: boolean }): Tag {
  if (s.approval) {
    const who = s.from?.replace(/^mcp:/, "");
    return { icon: "circle-check", label: `Sent${who ? ` by ${who}` : ""} on your chat approval`, why: [`You said: ${s.approval}`] };
  }
  if (s.mana) return { icon: "sparkles", label: "Mana's own answer to a message meant for it" };
  return { icon: "send", label: "Sent by Mana" };
}

/** What a chat's Replies didn't do about a message, as its tag, why on a click (PageMessage.reply). An answer that
 *  failed gets none: Mana's Notifications tell it, not the chat. */
function replyTags(r: NonNullable<PageMessage["reply"]>): Tag[] {
  const why = r.status === "none" ? "Mana found nothing to answer." : "";
  return why ? [{ icon: "message-circle", label: "Not answered", why: [why] }] : [];
}

/** How many messages before the one he asks Mana about go along, so Mana sees what it answers. */
const ASK_BEFORE = 5;

/** Simulated by the dev copy: nothing reached WhatsApp. */
const DEV_MARK = html`<span class="wa-dev">Dev, not sent</span>`;

@customElement("whatsapp-conversation")
export class WhatsappConversation extends TailwindElement {
  @property({ attribute: false }) chat: ListChat | null = null;
  @property({ attribute: false }) config: WatchedChat | null = null;
  @property({ attribute: false }) status: WatcherStatus | null = null;
  @property({ attribute: false }) statusError = "";
  /** His assistant is on this page (the Mana row in the list): a message's menu offers Ask Mana. */
  @property({ type: Boolean }) assistant = false;
  /** Bumped by the page when the watcher's status says something moved. */
  @property({ type: Number }) tick = 0;
  /** The page shows this pane (a phone shows the list or the chat): its newest message counts as read when it does. */
  @property({ type: Boolean }) shown = true;

  @state() private page: ChatPage | null = null;
  @state() private error = "";
  @state() private loadingOlder = false;
  @state() private sending = false;
  @state() private sendError = "";
  /** The message his next send quotes (Reply in its menu): its id, and who and what, for the bar over the composer. */
  @state() private replyTo: { id: string; who: string; text: string } | null = null;
  @state() private chars = 0;
  @state() private deciding: ReadonlySet<string> = new Set();
  /** The chat Mana is writing a suggestion for. */
  @state() private suggesting = "";
  /** A choice in the bar over the composer, on its way. */
  @state() private gating = false;
  /** A voice note's summary or transcript on its way to the watcher from its menu: "<message id>:<transcript|summary>". */
  @state() private posting: ReadonlySet<string> = new Set();
  /** Messages whose File as issue is on its way. */
  @state() private raising: ReadonlySet<string> = new Set();
  /** Voice notes whose transcript is open (Transcript, Show more), by message id; all folded in a chat just opened. */
  @state() private expanded: ReadonlySet<string> = new Set();
  /** The bubble whose menu is open, so its chevron stays and says so: a message's id, or "draft:<id>". */
  @state() private menuFor = "";
  @query(".wa-log") private log?: HTMLElement;
  @query(".vc-input") private input?: HTMLTextAreaElement;

  private closeMenu?: () => void;
  /** The open menu's, so the menu it replaced closing can't clear the new one's chevron. */
  private menuToken: object | null = null;
  /** What a character was told about this chat since it opened (Character.cues). */
  private cued = new Set<string>();
  private seq = 0;
  private fastUntil = 0;
  private lookUntil = 0;
  private fastTimer?: ReturnType<typeof setTimeout>;
  private keep: { mode: "top" | "bottom" | "stay" | "older"; height: number; top: number } | null = null;
  // The pane's width decides how many lines a transcript takes, so a resize measures them again.
  private resized = new ResizeObserver(() => this.measureCuts());

  override connectedCallback(): void {
    super.connectedCallback();
    this.resized.observe(this);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.fastTimer);
    this.resized.disconnect();
    this.closeMenu?.();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    const before = changed.get("chat") as ListChat | null | undefined;
    if (changed.has("chat") && before?.name !== this.chat?.name) {
      this.closeMenu?.();
      this.page = null;
      this.error = "";
      this.sendError = "";
      this.replyTo = null;
      this.expanded = new Set();
      this.fastUntil = 0;
      this.lookUntil = 0;
      this.cued.clear();
      clearTimeout(this.fastTimer);
      if (this.input) { this.input.value = ""; this.chars = 0; this.grow(); }
      void this.load();
    } else if (changed.has("shown") && this.shown && changed.get("shown") === false && this.page?.character) {
      // On a phone the list hides the chat and keeps it. To a character that is still the chat opened again.
      this.page = null;
      this.cued.clear();
      void this.load();
    } else if (changed.has("tick") && changed.get("tick") !== undefined) {
      void this.load();
    }
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has("shown") && this.shown && changed.get("shown") === false) this.seen();
    // Before the scroll is kept: a Show more that appears makes the chat taller.
    this.measureCuts();
    const log = this.log;
    const s = this.keep;
    if (!log || !s) return;
    this.keep = null;
    if (s.mode === "top") log.scrollTop = 0;
    else if (s.mode === "bottom") {
      log.scrollTop = log.scrollHeight;
      // The tags in the bubbles draw a moment later and can add a line.
      requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
    }
    else if (s.mode === "older") log.scrollTop = log.scrollHeight - s.height + s.top;
  }

  private emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private toast(text: string, tone: "info" | "error" = "info"): void { this.emit("wa-toast", { text, tone }); }

  // ── reading ────────────────────────────────────────────────────────────────────────────────────────────────

  /** The newest messages: as many as already show (at least 60, at most 200), so a refresh never drops older ones
   *  the page has open, unless there are more than 200. */
  private async load(): Promise<void> {
    const chat = this.chat;
    if (!chat) return;
    const seq = ++this.seq;
    const shown = this.page?.messages.length ?? 0;
    const n = Math.min(MAX_N, Math.max(PAGE_N, shown));
    const a = await ask<ChatPage>("GET", messagesUrl(chat.name, n, "", !this.page));
    if (seq !== this.seq || chat.name !== this.chat?.name) return;
    if (!a.ok || !a.data) {
      this.error = a.status === 404 ? "This chat isn't watched or sent to any more." : a.error;
      return;
    }
    const log = this.log;
    const atBottom = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const opened = !this.page;
    this.keep = { mode: opened && a.data.character?.top ? "top" : opened || atBottom ? "bottom" : "stay", height: 0, top: 0 };
    this.page = a.data;
    if (opened) void this.cue("open");
    this.error = "";
    this.seen();
    this.schedule();
  }

  private async loadOlder(): Promise<void> {
    const chat = this.chat;
    const first = this.page?.messages[0];
    if (!chat || !first || this.loadingOlder) return;
    this.loadingOlder = true;
    const seq = this.seq;
    const a = await ask<ChatPage>("GET", messagesUrl(chat.name, PAGE_N, first.id));
    this.loadingOlder = false;
    if (seq !== this.seq || !this.page || chat.name !== this.chat?.name) return;
    if (!a.ok || !a.data) { this.toast(`Couldn't load older messages: ${a.error}`, "error"); return; }
    const log = this.log;
    this.keep = { mode: "older", height: log?.scrollHeight ?? 0, top: log?.scrollTop ?? 0 };
    const have = new Set(this.page.messages.map((m) => m.id));
    const haveDrafts = new Set(this.page.drafts.map((d) => d.id));
    this.page = {
      ...this.page,
      messages: [...a.data.messages.filter((m) => !have.has(m.id)), ...this.page.messages],
      batches: { ...a.data.batches, ...this.page.batches },
      drafts: [...a.data.drafts.filter((d) => !haveDrafts.has(d.id)), ...this.page.drafts],
      more: a.data.more,
    };
  }

  /** While a message is on its way (an approved draft), the chat is read every few seconds, for two minutes at most, and
   *  while a character types or has more to say (Character). While Mana looks into a batch's issues, which takes minutes, now and then, for a quarter of an hour. */
  private schedule(): void {
    clearTimeout(this.fastTimer);
    const flying = this.page?.drafts.some((d) => d.status === "approved");
    const looking = Object.values(this.page?.batches ?? {}).some((b) => looksOf(b).some((l) => l.running));
    if (looking) this.lookUntil ||= Date.now() + LOOK_FOR_MS;
    else this.lookUntil = 0;
    const next = this.page?.character?.next;
    const wait = next !== undefined ? Math.max(100, next + 20) : this.page?.character?.typing ? TYPING_MS : flying && Date.now() <= this.fastUntil ? FAST_MS : looking && Date.now() <= this.lookUntil ? LOOK_MS : 0;
    if (!wait) return;
    this.fastTimer = setTimeout(() => { if (document.visibilityState === "visible") void this.load(); else this.schedule(); }, wait);
  }

  /** Tells a character what the reader did, when it asked to hear about it (Character.cues), and reads what it says. */
  private async cue(what: "end" | "typing" | "open"): Promise<void> {
    const chat = this.chat;
    if (!chat || !this.page?.character?.cues?.includes(what) || this.cued.has(what)) return;
    this.cued.add(what);
    await ask("POST", "/api/whatsapp/w/cue", { chat: chat.name, cue: what });
    if (chat.name === this.chat?.name) void this.load();
  }

  /** The reader is at the last message. */
  private onScroll(): void {
    const log = this.log;
    if (this.page?.character?.cues?.includes("end") && log && this.shown && visible(this) && log.scrollHeight - log.scrollTop - log.clientHeight < 24) void this.cue("end");
  }

  /** The newest message counts as read here, while the chat is in view. */
  private seen(): void {
    const chat = this.chat;
    const last = this.page?.messages.at(-1);
    if (!chat || !last || document.visibilityState !== "visible" || !visible(this) || !onFrontPage(this)) return;
    markSeen(chat.name, last.ts);
    this.emit("wa-seen", { name: chat.name });
  }

  // ── acting ─────────────────────────────────────────────────────────────────────────────────────────────────

  /** A character is writing its answer, so it takes no message until it's there. */
  private busyCharacter(): boolean {
    const c = this.page?.character;
    return !!c?.typing && !c.free;
  }

  private async send(): Promise<void> {
    const chat = this.chat;
    const text = this.input?.value.trim() ?? "";
    if (!chat || !text || this.sending || this.busyCharacter()) return;
    this.sending = true;
    this.sendError = "";
    const a = await ask<{ ok: boolean; draft?: PageDraft; character?: true }>("POST", "/api/whatsapp/w/send", { chat: chat.name, text, ...(this.replyTo ? { replyTo: this.replyTo.id } : {}) });
    this.sending = false;
    if (a.demo) return this.toast(DEMO_TOAST);
    if (!a.ok || !(a.data?.draft || a.data?.character)) {
      this.sendError = a.error || "Couldn't send. Try again.";
      if (this.page?.character) void this.load(); // it may have left meanwhile
      return;
    }
    if (chat.name !== this.chat?.name) return;
    if (this.input) { this.input.value = ""; this.grow(); }
    this.chars = 0;
    this.replyTo = null;
    if (a.data.draft) this.onItsWay(a.data.draft); else void this.load();
  }

  /** Send summary to chat or Send transcript to chat in a voice note's menu: as the owner's own message quoting the note.
   *  The watcher takes the text from its own copy of the note, so the whole of it goes. */
  private async postBack(m: PageMessage, kind: ReplyKind): Promise<void> {
    const chat = this.chat;
    const key = `${m.id}:${kind}`;
    if (!chat || this.posting.has(key)) return;
    this.posting = new Set([...this.posting, key]);
    const a = await ask<{ ok: boolean; draft: PageDraft }>("POST", "/api/whatsapp/w/send", { chat: chat.name, kind, replyTo: m.id });
    this.posting = new Set([...this.posting].filter((k) => k !== key));
    if (a.demo) return this.toast(DEMO_TOAST);
    if (!a.ok || !a.data?.draft) return this.toast(`Couldn't send the ${kind}: ${a.error || "try again"}`, "error");
    this.onItsWay(a.data.draft);
  }

  /** Reply in a message's menu: his next send quotes it in WhatsApp. The bar over the composer says which, until he
   *  sends, closes it or presses Escape. */
  private reply(m: PageMessage): void {
    const text = (m.text ?? "").trim() || (m.voice ? "Voice note" : (m.links?.[0] ?? "").trim() || "Attachment");
    this.replyTo = { id: m.id, who: m.out ? "You" : m.sender || this.chat?.name || "", text };
    this.input?.focus();
  }

  /** Ask Mana in a message's menu: his chat with Mana opens with the message attached as a quote, the few before it
   *  under it so Mana sees what it answers, and he types the question (quoteInChat, as the Quran reader and a task do).
   *  Asking again about the same chat goes on in the same Mana chat. */
  private askMana(m: PageMessage): void {
    const chat = this.chat;
    if (!chat) return;
    const words = (x: PageMessage): string => (x.text ?? "").trim() || (x.voice?.transcript ?? "").trim() || (x.links?.[0] ?? "").trim();
    const line = (x: PageMessage): string => `${x.out ? "Me" : x.sender || chat.name}, ${clock(x.ts)}: ${words(x)}`;
    const all = this.page?.messages ?? [];
    const before = all.slice(Math.max(0, all.indexOf(m) - ASK_BEFORE), Math.max(0, all.indexOf(m))).filter((x) => words(x));
    const text = [line(m), ...(before.length ? ["", "The messages before it:", ...before.map(line)] : [])].join("\n");
    quoteInChat(text, `the WhatsApp chat ${chat.name}`, `whatsapp:${chat.name}`);
  }

  /** Whether File as issue is in a message's menu: on his own account, in a chat Mana watches, for a message Mana is
   *  done with (one it still waits on gets sorted by itself) that he hasn't raised yet. */
  private canRaise(m: PageMessage): boolean {
    if (currentAccount() !== "owner" || !this.config) return false;
    const o = m.batch ? this.page?.batches[m.batch] : undefined;
    if (o && (o.kind === "waiting" || o.kind === "waiting-voice" || o.kind === "retry")) return false;
    return !m.batch?.startsWith("raised:");
  }

  /** File as issue in a message's menu: he says it's one, whatever Mana made of it. The watcher asks where it goes, in
   *  the card under the message (wa-place); nothing is filed until he says. */
  private async raise(m: PageMessage): Promise<void> {
    const chat = this.chat;
    if (!chat || this.raising.has(m.id)) return;
    this.raising = new Set([...this.raising, m.id]);
    const a = await ask<{ ok: boolean }>("POST", "/api/whatsapp/w/raise", { chat: chat.name, id: m.id }, "owner");
    this.raising = new Set([...this.raising].filter((k) => k !== m.id));
    if (a.demo || a.dev) return this.toast(a.dev ? "Dev copy: nothing was raised." : DEMO_TOAST);
    if (!a.ok) return this.toast(a.error || "Couldn't raise it. Try again.", "error");
    this.lookUntil = Date.now() + LOOK_FOR_MS;
    void this.load();
  }

  /** Copy in a message's menu: its text on the clipboard, and a word to say so. */
  private async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.toast("Copied");
    } catch {
      this.toast("Couldn't copy. Select the text and copy it instead.", "error");
    }
  }

  /** A message of the owner's on its way at once: it shows at the foot, and the next reads show it sent, or why not. */
  private onItsWay(d: PageDraft): void {
    if (this.page && !this.page.drafts.some((x) => x.id === d.id)) this.page = { ...this.page, drafts: [...this.page.drafts, d] };
    this.keep = { mode: "bottom", height: 0, top: 0 };
    this.fastUntil = Date.now() + FAST_FOR_MS;
    this.schedule();
    this.emit("wa-changed");
  }

  private async decide(d: PageDraft, verdict: "approve" | "reject"): Promise<void> {
    if (this.deciding.has(d.id)) return;
    this.deciding = new Set([...this.deciding, d.id]);
    const by = await myLogin();
    const a = await ask("POST", `/api/whatsapp/w/drafts/${encodeURIComponent(d.id)}/${verdict}`, { by });
    this.deciding = new Set([...this.deciding].filter((id) => id !== d.id));
    if (a.demo) return this.toast(DEMO_TOAST);
    if (!a.ok) return this.toast(`Couldn't ${verdict}: ${a.error}`, "error");
    if (verdict === "approve") this.fastUntil = Date.now() + FAST_FOR_MS;
    this.emit("wa-changed");
    void this.load();
  }

  /** On Mana's own account: whether Mana talks in this chat, or that it's the owner's own (renderGate). */
  private async letIn(decision: AccessDecision): Promise<void> {
    const chat = this.chat;
    if (!chat || this.gating) return;
    this.gating = true;
    const a = await decideAccess(chat.name, decision);
    this.gating = false;
    if (a.demo) return this.toast(DEMO_TOAST);
    if (!a.ok) return this.toast(`Couldn't save it: ${a.error}`, "error");
    if (decision === "open" || decision === "once") this.fastUntil = Date.now() + FAST_FOR_MS;
    this.emit("wa-changed");
    if (chat.name === this.chat?.name) void this.load();
  }

  private onKey(e: KeyboardEvent): void {
    // Enter sends on a keyboard; on a phone Enter is a new line and the button sends.
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer: coarse)").matches) {
      e.preventDefault();
      void this.send();
    } else if (e.key === "Escape" && this.replyTo) {
      e.preventDefault();
      this.replyTo = null;
    }
  }

  private grow(): void {
    const el = this.input;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }

  private toggle(set: "expanded", key: string): void {
    const next = new Set(this[set]);
    if (next.has(key)) next.delete(key); else next.add(key);
    this[set] = next;
  }

  /** Suggest a reply: Mana writes one because he asked, into the composer, where he changes, sends or deletes it. What he
   *  typed meanwhile stays. */
  private async suggest(): Promise<void> {
    const chat = this.chat;
    if (!chat || this.suggesting) return;
    this.suggesting = chat.name;
    const a = await suggestReply(chat.name);
    this.suggesting = "";
    if (chat.name !== this.chat?.name) return;
    if (a.dev) return this.toast("Dev copy: Mana writes no replies here.");
    if (!a.ok || !a.data?.text) return this.toast(a.error || "Mana couldn't write one. Try again.", "error");
    if (!this.input || this.input.value.trim()) return;
    this.input.value = a.data.text.slice(0, MAX_TEXT);
    this.chars = this.input.value.length;
    await this.updateComplete; // the button is gone, so the field has its full width
    this.grow();
    this.input?.focus();
  }

  /** Where the button shows: the owner's own chats that Mana reads, with nothing typed and no draft waiting. */
  private canSuggest(): boolean {
    return currentAccount() === "owner" && this.chat?.kind === "watched" && !this.chat.paused && !this.chars && !this.showing() && !!this.page?.messages.length;
  }

  // Public Mana's sheet and plan notes are made up: their links say so instead of opening Google's "file not found"
  // or a note the website doesn't have.
  private demoLink = (e: Event): void => {
    if (!import.meta.env.VITE_DEMO) return;
    e.preventDefault();
    this.toast((e.currentTarget as HTMLElement).dataset.demo ?? "Demo: the sheet is made up");
  };

  // ── a message's menu ───────────────────────────────────────────────────────────────────────────────────────

  /** What a message's menu does (messageMenu): Reply quotes the message in his next send (reply; bubble leaves it out where he
   *  can't send), Ask Mana hands the message to his chat with Mana (askMana), File as issue has Mana ask where the message goes (raise), Send … to chat posts the note's summary or transcript back (postBack),
   *  Copy copies. A post still on its way reads Sending… and can't go twice. m: the message, for a post back. */
  private entries(items: MenuItem[], m?: PageMessage): MenuEntry[] {
    return items.map((it): MenuEntry => {
      if (it.action === "reply") return { label: it.label, icon: "lucide-undo-2", run: () => { if (m) this.reply(m); } };
      if (it.action === "copy") return { label: it.label, icon: "lucide-copy", run: () => void this.copy(it.text ?? "") };
      if (it.action === "ask") return { label: it.label, icon: "lucide-message-circle", run: () => { if (m) this.askMana(m); } };
      if (it.action === "issue") return { label: it.label, icon: "lucide-flag", disabled: !m || this.raising.has(m.id), run: () => { if (m) void this.raise(m); } };
      const kind = it.action;
      const busy = !m || this.posting.has(`${m.id}:${kind}`);
      return { label: busy ? "Sending…" : it.label, icon: "lucide-send", disabled: busy, run: () => { if (m) void this.postBack(m, kind); } };
    });
  }

  private openMenu(key: string, side: "in" | "out", anchor: HTMLElement, entries: MenuEntry[], point?: { x: number; y: number }): void {
    const token = {};
    this.menuToken = token;
    this.menuFor = key;
    this.closeMenu = openMenu({
      anchor, side, entries, point, label: "Message options",
      onClose: () => {
        if (this.menuToken !== token) return;
        this.menuToken = null;
        this.menuFor = "";
        this.closeMenu = undefined;
      },
    });
  }

  /** A right-click on a bubble opens its menu at the pointer. On a link, or on text picked in the bubble, the
   *  browser's own menu shows instead: to open the link, or to copy what's picked. */
  private onBubbleMenu(e: MouseEvent, key: string, side: "in" | "out", entries: () => MenuEntry[]): void {
    const bubble = e.currentTarget as HTMLElement;
    const picked = document.getSelection();
    if ((e.target as Element | null)?.closest?.("a") || (picked && !picked.isCollapsed && bubble.contains(picked.anchorNode))) return;
    const anchor = bubble.querySelector<HTMLElement>(":scope > .wa-menu-btn");
    if (!anchor) return;
    e.preventDefault();
    // The keyboard's menu key gives no pointer: then it opens under the chevron.
    this.openMenu(key, side, anchor, entries(), e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : undefined);
  }

  /** A bubble: the chevron that opens its menu in the corner, with the same menu on a right-click, when the menu holds
   *  something (messageMenu); its body; its footer, its tags and then its time. No whitespace between its parts: the
   *  bubble keeps its text's line breaks (white-space: pre-wrap). key: the bubble's, for its menu (a message's id,
   *  "draft:<id>"). face: its sender's picture, beside its foot in a group. */
  private bubble(key: string, side: "in" | "out", all: MenuItem[], body: unknown, foot: unknown, m?: PageMessage, face: unknown = nothing) {
    // Reply needs a message to quote and a chat he can send in: without them a menu of only Reply would open empty.
    const items = all.filter((it) => it.action !== "reply" || (!!m && !this.cantSend() && !this.page?.character?.left));
    const entries = () => this.entries(items, m);
    const open = this.menuFor === key;
    const chevron = items.length
      ? html`<button type="button" class="wa-menu-btn" aria-label="Message options" aria-haspopup="menu" aria-expanded=${open}
          @click=${(e: Event) => (open ? this.closeMenu?.() : this.openMenu(key, side, e.currentTarget as HTMLElement, entries()))}
        ><sc-icon name="lucide-chevron-down" aria-hidden="true"></sc-icon></button>`
      : nothing;
    return html`<div class="vc-bubble" @contextmenu=${(e: MouseEvent) => { if (items.length) this.onBubbleMenu(e, key, side, entries); }}
      >${face}${chevron}${body}<span class="vc-stamp">${foot}</span></div>`;
  }

  // ── what Mana did ──────────────────────────────────────────────────────────────────────────────────────────

  /** What else Mana did for a batch's issues: "Task" ("2 tasks") for tasks in the owner's week, and "Plan" for
   *  each plan, opening its note ("Plan #21" when there are several). */
  private doneTags(items: ReadonlyArray<{ no: number | null } & IssueDone>): Tag[] {
    const tasks = items.filter((r) => r.task).length;
    const notes = items.filter((r): r is { no: number | null; note: string } => !!r.note);
    const tags: Tag[] = [];
    if (tasks) tags.push({ icon: "list-todo", label: tasks === 1 ? "Task in your week" : `${tasks} tasks in your week`, ...(tasks > 1 ? { short: String(tasks) } : {}) });
    for (const r of notes) {
      tags.push({
        icon: "file-text", label: notes.length === 1 ? "Plan in your notes" : `Plan #${r.no ?? "?"} in your notes`, ...(notes.length > 1 ? { short: `#${r.no ?? "?"}` } : {}),
        href: `#/notes/${encodeURIComponent(r.note.replace(/\.md$/i, ""))}`,
      });
    }
    return tags;
  }

  /** What Mana did with a batch of incoming messages, as the tags on its last message: the issues it noted, the tasks and
   *  plans it made, Not an issue (Claude's reasons on a click), or why it hasn't looked yet. What it filed is in the block
   *  under the bubble (did). Never an error: a triage that keeps failing says so in the chat's header and in Mana's
   *  Notifications; here it only says when Mana looks again. */
  private outcomeTags(key: string, o: Outcome): Tag[] {
    const now = Date.now();
    switch (o.kind) {
      case "filed": return this.doneTags(o.rows);
      case "noted": return [...o.issues.filter((r) => !r.asked).map((r): Tag => ({ icon: "flag", label: issueText(r.no, r.updated), ...(r.no != null ? { short: `#${r.no}` } : {}) })), ...this.doneTags(o.issues)];
      case "not-issue": return [{ icon: "minus", label: "Not an issue", ...(o.reasons.length ? { why: o.reasons } : {}) }];
      case "sheet-off": return [{ icon: "info", label: "Not checked for issues", why: ["Mana wasn't checking this chat for issues when this came in: the chat was paused, or it's a chat with Mana itself."] }];
      case "checked": return [{ icon: "check", label: "Checked", ...(o.reason ? { why: [upper(o.reason)] } : {}) }];
      case "baseline": return [{ icon: "eye-off", label: "Before watching" }];
      case "history": return [{ icon: "eye-off", label: "Older history, not filed" }];
      case "waiting": return [{ icon: "clock", label: o.after > now ? `Checks for issues at ${clock(o.after)}` : "Checks for issues soon" }];
      case "waiting-voice": return [{ icon: "mic", label: o.until > now ? `Waiting for a transcript until ${clock(o.until)}` : "Waiting for a transcript" }];
      case "retry": return [{ icon: "clock", label: o.at > now ? `Checks again at ${clock(o.at)}` : "Checks again soon" }];
      case "paused": return [{ icon: "pause", label: "Not acted on: the chat was paused" }];
      default: return [];
    }
  }

  /** A bubble's tags, for its footer (Tag): a symbol each. Hovering one (or reaching it with Tab) opens a box with its name
   *  and, when it has one, why: nothing opens under the bubble. The box opens toward the middle of the chat (aim), so the
   *  chat's edge never cuts it. */
  private tags(tags: Tag[]) {
    return tags.map((t) => {
      const face = html`<sc-icon name=${`lucide-${t.icon}`} aria-hidden="true"></sc-icon>${t.short ?? nothing}`;
      const said = [t.label, ...(t.why ?? [])].join(". ");
      const tag = t.href
        ? html`<a class="wa-tag" href=${t.href} aria-label=${said} data-demo="Demo: the plan note is made up" @click=${this.demoLink}>${face}</a>`
        : html`<span class="wa-tag" role="img" aria-label=${said} tabindex=${t.why ? 0 : nothing}>${face}</span>`;
      return html`<sc-tooltip placement="top-start" @mouseenter=${this.aim} @focusin=${this.aim}>${tag}<span slot="content" class="wa-tip"
        ><strong>${t.label}</strong>${(t.why ?? []).map((l) => html`<span>${l}</span>`)}</span></sc-tooltip>`;
    });
  }

  /** A tag's hover box opens to the right of a tag in the chat's left half and to the left of one in its right half. */
  private aim = (e: Event): void => {
    const tip = e.currentTarget as HTMLElement & { placement: string };
    const tag = tip.querySelector(".wa-tag")?.getBoundingClientRect();
    const log = this.log?.getBoundingClientRect();
    if (tag && log) tip.placement = tag.left + tag.width / 2 > log.left + log.width / 2 ? "top-end" : "top-start";
  };

  /** A sheet, or a row in it, as a link; just its words when the record doesn't say which tab. */
  private sheetRef(text: string, sheet: FiledIn | null, row: number | null = null) {
    return sheet ? html`<a class="wa-link" href=${sheetLink(sheet, row)} target="_blank" rel="noopener noreferrer" @click=${this.demoLink}>${text}</a>` : text;
  }

  /** "Filed in Quote portal backlog as 31, 32." The number is the sheet's own, or the row's place when it keeps none. */
  private filedSentence(what: FiledWhat, issues: FiledIssue[], sheet: FiledIn | null, named: boolean) {
    if (what === "noted") return html`Noted as ${issues.length === 1 ? "issue" : "issues"} ${issues.map((i) => i.no ?? "?").join(", ")}, since there's no sheet for ${issues.length === 1 ? "it" : "them"}.`;
    const refs = issues.filter((i) => i.no != null || i.row != null)
      .map((i, n) => html`${n ? ", " : ""}${this.sheetRef(i.no != null ? `${i.no}` : `row ${i.row}`, sheet && { ...sheet, gid: i.gid ?? sheet.gid }, i.row)}`);
    const at = named && what !== "known" ? html` in ${sheet ? this.sheetRef(sheet.name, sheet) : "the sheet"}` : nothing;
    return what === "updated" ? html`Updated ${refs.length ? refs : "a row"}${at}.` : html`${FILED_WORDS[what]}${at}${refs.length ? html` as ${refs}` : nothing}.`;
  }

  /** What a look into the project's code found. Only he sees it, and nothing of it goes out by itself. */
  private look(l: Look, several: boolean) {
    const at = several && l.project ? ` ${l.project}` : "";
    if (l.running) return html`<p class="wa-did-quiet">Looking into ${at ? `it in${at}` : "it"}…</p>`;
    if (l.error) return html`<p class="wa-did-quiet">Couldn't look into it${at ? ` in${at}` : ""}. ${l.error}</p>`;
    if (!l.text) return nothing;
    return html`<p class="wa-did-look">${at ? html`<strong>${l.project}:</strong> ` : nothing}${linkify(l.text)}</p>`;
  }

  /** The quiet block under a batch's last bubble: where its issues went, and what Mana found about them. With findings it
   *  says that only he sees it: they read like a message, on the side of the person that wrote. */
  private did(o: Outcome) {
    const filed = o.kind === "filed" ? filedLines(o.rows, o.sheets) : null;
    const unsure = filed?.unsure ?? (o.kind === "noted" ? o.issues.filter((i) => i.asked) : []);
    const key = o.kind === "filed" || o.kind === "noted" ? o.key : undefined;
    const looks = looksOf(o);
    if (!filed && !unsure.length && !looks.length) return nothing;
    return html`<div class="wa-did">
      ${looks.some((l) => l.text) ? html`<p class="wa-label">Only you see this</p>` : nothing}
      ${filed?.lines.map((l) => html`<p>${l.parts.map((x, i) => html`${i ? " " : ""}${this.filedSentence(x.what, x.issues, l.sheet, i === 0)}`)}</p>`) ?? nothing}
      ${key ? repeat(unsure.filter((i) => i.i != null), (i) => `${key}/${i.i}`, (i) => html`<wa-place .chat=${this.chat?.name ?? ""} .batch=${key} .i=${i.i!} .problem=${i.problem ?? ""} @wa-placed=${() => { this.lookUntil = Date.now() + LOOK_FOR_MS; void this.load(); }}></wa-place>`) : nothing}
      ${looks.map((l) => this.look(l, looks.length > 1))}
    </div>`;
  }

  // ── drawing ────────────────────────────────────────────────────────────────────────────────────────────────

  /** A transcript cut to two lines gets its Show more only when the lines don't hold all of it (data-more; the CSS
   *  hides the button without it). How many lines a text takes depends on the bubble's width, so it's measured after
   *  each drawing and on each resize, and set on the element itself, so it never costs another drawing. */
  private measureCuts(): void {
    for (const el of this.querySelectorAll<HTMLElement>(".wa-voice-text.is-cut")) {
      el.toggleAttribute("data-more", el.scrollHeight > el.clientHeight + 1);
    }
  }

  /** Whether a note offers its transcript for the chat: where only he reads them ("Only me") and he can send, until it's in
   *  the chat. Where everyone reads them, they go there on their own. */
  private offersSend(m: PageMessage): boolean {
    return !!this.config && currentAccount() === "owner" && (this.config.voice ?? "me") === "me" && !this.cantSend()
      && !!this.page && !noteInChat(m, this.page);
  }

  /** A voice note in its bubble (voiceView): its summary, its head saying so, with Transcript under it; or its
   *  transcript cut to two lines with Show more. The button names what it opens (aria-controls) and says whether it's
   *  open (aria-expanded). Beside it, Send transcript to chat where only he reads them (offersSend). While it's transcribed, or when it couldn't be, its head says so (why on hover). */
  private voice(m: PageMessage, v: PageVoice) {
    const open = this.expanded.has(m.id);
    const view = voiceView(v, open);
    const state = v.status === "pending" ? " · Transcribing…" : v.status === "failed" ? " · Not transcribed" : view.summary ? " · Summary" : "";
    const why = v.status === "failed" && v.error ? `Not transcribed: ${v.error}` : nothing;
    const head = html`<span class="wa-voice" title=${why}><sc-icon name="lucide-mic" aria-hidden="true"></sc-icon>Voice note${v.seconds ? ` ${duration(v.seconds)}` : ""}${state}</span>`;
    const summary = view.summary ? html`<span class="wa-voice-summary">${view.summary}</span>` : nothing;
    if (!view.transcript) return html`${head}${summary}`;
    const id = transcriptId(m.id);
    const text = html`<span id=${id} class="wa-voice-text ${view.shows === "cut" ? "is-cut" : ""}" ?hidden=${view.shows === "folded"}>${view.transcript}</span>`;
    const toggle = html`<button type="button" class="wa-voice-toggle" aria-expanded=${open} aria-controls=${id} @click=${() => this.toggle("expanded", m.id)}>${view.toggle}</button>`;
    const busy = this.posting.has(`${m.id}:transcript`);
    const send = this.offersSend(m)
      ? html`<button type="button" class="wa-voice-toggle" ?disabled=${busy} @click=${() => void this.postBack(m, "transcript")}><sc-icon name="lucide-send" aria-hidden="true"></sc-icon>${busy ? "Sending…" : "Send transcript to chat"}</button>`
      : nothing;
    const row = html`<span class="wa-voice-row">${toggle}${send}</span>`;
    // The summary's button sits above the transcript it opens; Show more sits under the lines it continues.
    return view.summary ? html`${head}${summary}${row}${text}` : html`${head}${text}${row}`;
  }

  // No whitespace between a bubble's parts: the bubble keeps its text's line breaks (white-space: pre-wrap).
  private body(m: PageMessage) {
    const attachment = m.attachment ? messageAttachment(m.attachment) : m.text === "[media]" ? messageAttachment({ kind: "file" }) : nothing;
    if (m.voice) return html`${attachment}${this.voice(m, m.voice)}`;
    if (m.posted) return posted(true);
    const quote = m.quote ? html`<span class="wa-quote">${m.quote}</span>` : nothing;
    const text = m.text === "[media]" ? "" : m.text || (m.links?.[0] ?? "");
    return html`${quote}${attachment}${text ? html`<span class="vc-text">${linkify(text)}</span>` : nothing}`;
  }

  /** A message: its bubble, with what Mana did about its batch (on the batch's last message), what Replies didn't do
   *  and who sent it as tags beside its time; under it what the batch became. In a group (colour) a run by one member opens
   *  with their name and ends with their picture and the bubble's tail, as in WhatsApp. */
  private message(m: PageMessage, start: boolean, end: boolean, colour: number | undefined, lastOfBatch: boolean) {
    const side = m.out ? "out" : "in";
    const dev = m.sent?.dev === true;
    const batch = lastOfBatch && m.batch ? this.page?.batches[m.batch] : undefined;
    const tags: Tag[] = [
      ...(batch && m.batch ? this.outcomeTags(m.batch, batch) : []),
      ...(m.reply ? replyTags(m.reply) : []),
      ...(m.sent?.by === "mana" && !dev ? [sentTag(m.sent)] : []),
    ];
    const member = colour !== undefined && !m.out && m.sender;
    const name = start && member ? html`<span class="wa-name" style=${`color: var(--who-${colour})`}>${m.sender}</span>` : nothing;
    return html`<div class="vc-row is-${side} ${start ? "is-start" : ""} ${end ? "is-end" : ""} ${colour !== undefined && !m.out ? "wa-group-message" : ""}">
        ${this.bubble(m.id, side, messageMenu(m, { raise: this.canRaise(m), ask: this.assistant && !import.meta.env.VITE_DEMO }), html`${name}${this.body(m)}`, html`${this.tags(tags)}${dev ? DEV_MARK : nothing}${clock(m.ts)}`, m,
          end && member ? senderAvatar(m.sender, m.avatar) : nothing)}
        ${m.reactions?.length ? html`<span class="wa-reactions" aria-label=${`Reactions: ${m.reactions.join(" ")}`}>${m.reactions.join(" ")}</span>` : nothing}
        ${batch ? this.did(batch) : nothing}
      </div>`;
  }

  /** A message of the owner's that went out but isn't read back from the chat yet (the dev copy's pretend sends among
   *  them), with who sent it when it wasn't him. One that never went out is left out of the chat (notSent); should
   *  that test let one through, it shows muted, with its status as its tag and no error. */
  private decided(d: PageDraft, start: boolean, end: boolean) {
    const sent = d.status === "sent";
    const dev = sent && d.dev === true;
    const tags: Tag[] = sent ? (d.direct || dev ? [] : [sentTag(d)])
      : [d.status === "expired" ? { icon: "clock", label: "Expired" } : { icon: "x", label: d.status === "rejected" ? "Skipped" : "Not sent" }];
    return html`<div class="vc-row is-out ${start ? "is-start" : ""} ${end ? "is-end" : ""} ${sent ? "" : "is-muted"}">
      ${this.bubble(`draft:${d.id}`, "out", messageMenu({ text: d.text }), sent ? this.draftText(d) : html`<span class="vc-text">${d.text}</span>`, html`${this.tags(tags)}${dev ? DEV_MARK : nothing}${clock(draftAt(d))}`)}
    </div>`;
  }

  private draftText(d: PageDraft) {
    return repeatsNote(d, this.page?.messages ?? []) ? posted(d.status === "sent") : html`<span class="vc-text">${d.text}</span>`;
  }

  /** A draft approved and on its way: his bubble already, Sending… where the time will be. */
  private approvedBubble(d: PageDraft, start: boolean, end: boolean) {
    return html`<div class="vc-row is-out ${start ? "is-start" : ""} ${end ? "is-end" : ""}">
      ${this.bubble(`draft:${d.id}`, "out", messageMenu({ text: d.text }), this.draftText(d), html`${d.dev ? DEV_MARK : nothing}Sending…`)}
    </div>`;
  }

  /** What waits for him, oldest first: drafts his Send sends, and the one the gate under it decides. */
  private waiting(): Waiting[] {
    const p = this.page;
    if (!p || p.chat.name !== this.chat?.name) return [];
    const gate = this.gate()?.draft;
    return p.drafts.filter((d) => d.status === "pending").map((d): Waiting => ({
      id: d.id, t: d.createdAt, text: d.text, draft: d, fixed: d.id === gate,
      // Someone Mana doesn't talk with yet: the choices under it decide this one too (renderGate).
      label: d.id === gate ? "Suggested reply" : d.kind ? `${KIND_WORD[d.kind]} of the voice note`
        : d.answers ? `Draft answer${d.asker ? ` to ${d.asker}` : ""}` : `Draft from ${d.from && d.from !== "cockpit" ? d.from : "Mana"}`,
    })).sort((a, b) => a.t - b.t);
  }

  /** The one card on screen (0105): the one he's changing, else the one the gate decides, else the newest. The next comes
   *  up once he has sent or dropped it. */
  private showing(): Waiting | undefined {
    const all = this.waiting();
    const el = this.renderRoot.querySelector<HTMLTextAreaElement>(".wa-suggest-text");
    const changing = el ? all.find((w) => w.id === el.dataset.id && (el.value !== w.text || el.matches(":focus"))) : undefined;
    return changing ?? all.find((w) => w.fixed) ?? all.at(-1);
  }

  private cardInput(id: string): HTMLTextAreaElement | null {
    return [...this.renderRoot.querySelectorAll<HTMLTextAreaElement>(".wa-suggest-text")].find((el) => el.dataset.id === id) ?? null;
  }

  /** The card's words go out as they stand in it. A draft he left as it was is approved, so it goes as that draft (a voice
   *  note's reply still quotes its note); anything he changed goes as his own message, and the
   *  draft it came from is skipped. */
  private async sendCard(w: Waiting): Promise<void> {
    const chat = this.chat;
    const text = (this.cardInput(w.id)?.value ?? w.text).trim();
    if (!chat || !text || w.fixed || this.sending || this.deciding.has(w.id)) return;
    if (text === w.draft.text.trim()) return this.decide(w.draft, "approve");
    this.sending = true;
    this.sendError = "";
    const a = await ask<{ ok: boolean; draft: PageDraft }>("POST", "/api/whatsapp/w/send", { chat: chat.name, text });
    this.sending = false;
    if (a.demo) return this.toast(DEMO_TOAST);
    if (!a.ok || !a.data?.draft) { this.sendError = a.error || "Couldn't send. Try again."; return; }
    this.onItsWay(a.data.draft);
    void this.decide(w.draft, "reject");
  }

  /** A card over the composer, out of the chat, which shows only what's in WhatsApp: its label and the x that drops it,
   *  and its words, which he can change. The composer's send button sends it while the composer is empty;
   *  Enter in a card sends that card. */
  private card(w: Waiting, more: number) {
    const busy = this.deciding.has(w.id) || this.sending;
    const fit = (e: Event) => { const el = e.target as HTMLTextAreaElement; el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 200)}px`; };
    return html`<section class="wa-suggest" aria-label=${w.label}>
      <header>
        <span class="wa-suggest-label">${w.label}</span>
        ${more ? html`<span class="wa-suggest-more">${more} more after this</span>` : nothing}
        ${w.fixed ? nothing : html`<button type="button" class="wa-icon" aria-label="Skip" title="Skip" ?disabled=${busy}
          @click=${() => void this.decide(w.draft, "reject")}><sc-icon name="lucide-x"></sc-icon></button>`}
      </header>
      <textarea class="wa-suggest-text" rows="1" data-id=${w.id} maxlength=${MAX_TEXT} aria-label=${`${w.label}: change it before it goes`}
        ?readonly=${w.fixed} .value=${w.text} @input=${fit} @focus=${fit}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer: coarse)").matches) { e.preventDefault(); void this.sendCard(w); }
        }}></textarea>
    </section>`;
  }

  private renderWaiting() {
    const w = this.showing();
    return w ? html`<div class="wa-waiting">${keyed(w.id, this.card(w, this.waiting().length - 1))}</div>` : nothing;
  }

  /** Three dots at the foot while a character types, beside its picture when the chat says who. The header says "typing…"
   *  too, which is what a screen reader reads. */
  private typingDots(who: Character["who"], named: boolean, start: boolean) {
    return html`<div class="vc-row is-in is-end ${start ? "is-start" : ""} ${named ? "wa-group-message" : ""}" aria-hidden="true">
      <div class="vc-bubble wa-dots">${named && who ? senderAvatar(who.name, who.avatar) : nothing}<i></i><i></i><i></i></div>
    </div>`;
  }

  private renderLog() {
    const p = this.page;
    if (!p) {
      return html`<div class="wa-log" role="log">${this.error
        ? html`<p class="vc-pill is-error" role="alert">${this.error}</p>`
        : html`<p class="vc-pill" role="status">Loading…</p>`}</div>`;
    }
    const lastOf = new Map<string, number>();
    p.messages.forEach((m, i) => { if (m.batch && !m.out) lastOf.set(m.batch, i); });
    const items: Item[] = [
      ...p.messages.map((m) => ({ t: m.ts, m })),
      // Drafts that never went out are left out (notSent): the chat shows what's in WhatsApp.
      ...p.drafts.filter((d) => !OPEN.has(d.status) && !notSent(d)).map((d) => ({ t: draftAt(d), d })),
    ].sort((a, b) => a.t - b.t);
    const waiting = p.drafts.filter((d) => d.status === "approved").map((d) => ({ t: d.createdAt, draw: (start: boolean, end: boolean) => this.approvedBubble(d, start, end) }))
      .sort((a, b) => a.t - b.t);
    // Names over the bubbles only where more than one person writes.
    const named = p.chat.type === "group" || this.chat?.type === "group" || new Set(p.messages.filter((m) => !m.out && m.sender).map((m) => m.sender)).size > 1;
    const out: unknown[] = [];
    let day = "";
    let prev: { side: string; who: string } | null = null;
    const index = new Map(p.messages.map((m, i) => [m.id, i]));
    const sideOf = (it: Item) => (it.m && !it.m.out ? "in" : "out");
    const whoOf = (it: Item) => (it.m && !it.m.out ? it.m.sender : "");
    const types = p.character?.typing ? p.character : undefined;
    const colours = named ? senderColours(p.messages.filter((m) => !m.out && m.sender).map((m) => m.sender)) : undefined;
    for (const [i, it] of items.entries()) {
      const d = dayName(it.t);
      if (it.m?.notice) {
        if (d !== day) { out.push(html`<p class="wa-day">${d}</p>`); day = d; }
        out.push(html`<p class="wa-day">${it.m.text}</p>`);
        prev = null;
        continue;
      }
      if (d !== day) { out.push(html`<p class="wa-day">${d}</p>`); day = d; prev = null; }
      const side = sideOf(it);
      const who = whoOf(it);
      const start = !prev || prev.side !== side || prev.who !== who;
      prev = { side, who };
      const next = items[i + 1];
      const end = next ? sideOf(next) !== side || whoOf(next) !== who || !!next.m?.notice || dayName(next.t) !== d
        : side === "out" ? !waiting.length : !(types && !waiting.length && (types.who?.name ?? (named ? "" : who)) === who);
      if (it.m) out.push(this.message(it.m, start, end, colours && (colours.get(it.m.sender) ?? 0), lastOf.get(it.m.batch ?? "") === index.get(it.m.id)));
      else out.push(this.decided(it.d, start, end));
    }
    waiting.forEach((w, i) => out.push(w.draw(i === 0 && prev?.side !== "out", i === waiting.length - 1)));
    const last = waiting.length ? null : prev;
    const typing = types ? this.typingDots(types.who, named, last?.side !== "in" || last.who !== (types.who?.name ?? (named ? "" : last.who))) : nothing;
    const empty = !items.length && !waiting.length;
    return html`<div class="wa-log" role="log" @scroll=${this.onScroll} aria-label=${`Messages in ${p.chat.name}`}>
      ${p.more ? html`<button type="button" class="${BTN_SECONDARY} wa-older" ?disabled=${this.loadingOlder} @click=${() => void this.loadOlder()}>
        ${this.loadingOlder ? "Loading…" : "Show older messages"}</button>` : nothing}
      ${empty ? html`<p class="vc-pill">${p.chat.kind === "watched" ? "No messages yet." : "Nothing sent here yet."}</p>` : out}
      ${typing}
      ${this.error ? html`<p class="vc-pill is-error" role="alert">${this.error}</p>` : nothing}
    </div>`;
  }

  /** Why nothing can go out from here right now, or "" when it can. */
  private cantSend(): string {
    const c = this.chat;
    if (c?.kind === "send-only" && c.allowed === false) return "This chat isn't in the send list, so nothing goes out from here.";
    if (this.statusError.includes("isn't running") || this.statusError.includes("isn't answering")) return "The watcher is stopped, so nothing can go out.";
    if (this.status && !working(this.status)) return "WhatsApp isn't linked, so nothing can go out.";
    return "";
  }

  private gate(): Gate | null {
    const p = this.page?.chat;
    return p && p.name === this.chat?.name ? p.gate ?? null : null;
  }

  /** A chat Mana's own account doesn't talk in by itself: who it is and what they want, and the owner's choice, in the words of
   *  the chat's Replies (Off, Suggest, Live; it's on one of the first two). Their own chat, known by its number, until
   *  they've confirmed it. */
  private renderGate() {
    const g = this.gate();
    if (!g || g.access === "open" || (g.access === "owner" && g.confirmed)) return nothing;
    const button = (decision: AccessDecision, label: string, cls: string) => html`<button type="button" class=${cls} ?disabled=${this.gating} @click=${() => void this.letIn(decision)}>${label}</button>`;
    if (g.access === "owner") {
      return html`<section class="wa-gate" aria-label="Your own chat with Mana">
        <p>This looks like your own chat${g.phone ? `, ${g.phone}` : ""}. <span>Confirm it and Mana answers with your memory, and can change your goals, calendar and notes.</span></p>
        <div class="wa-gate-actions">${button("mine", "It's mine", BTN_PRIMARY)}</div>
      </section>`;
    }
    const group = g.kind === "group";
    const held = g.access === "held";
    const who = !held ? "Off." : group ? `${g.addedBy ? `${g.addedBy} added Mana` : "Mana was added"} to this group.` : g.wants ? `${g.wants.replace(/[.\s]+$/, "")}.` : "Someone new.";
    const then = !held ? "Mana doesn't read this chat." : g.draft ? "Mana suggests a reply. Live sends it too, and Mana answers by itself from then on."
      : `${g.hello ? "Mana told them it passes this on. " : ""}Mana says nothing here unless you send it. Live lets it answer by itself.`;
    return html`<section class="wa-gate" aria-label="Who may talk with Mana">
      <p>${g.known && held ? html`<strong>${g.known}</strong> ` : nothing}${who} <span>${then}</span></p>
      <div class="wa-gate-actions">
        ${held ? button("ignore", "Off", BTN_QUIET) : button("hold", "Suggest", BTN_SECONDARY)}
        ${held && g.draft ? button("once", "Send this one", BTN_SECONDARY) : nothing}
        ${button("open", "Live", BTN_PRIMARY)}
      </div>
    </section>`;
  }

  private renderFoot() {
    const c = this.chat;
    if (!c) return nothing;
    const why = this.cantSend();
    const character = this.page?.character;
    // With nothing typed, the send button sends the card over it, never one he can't see.
    const shown = this.showing();
    const next = shown?.fixed ? undefined : shown;
    return html`<div class="wa-foot">
      ${this.renderWaiting()}
      ${this.renderGate()}
      ${this.sendError ? html`<p class="vc-pill is-error" role="alert">${this.sendError}</p>` : nothing}
      ${this.replyTo && !why ? html`<div class="wa-replying">
        <sc-icon name="lucide-undo-2" aria-hidden="true"></sc-icon>
        <p><strong>Replying to ${this.replyTo.who}</strong><span>${this.replyTo.text}</span></p>
        <button type="button" class="wa-icon" aria-label="Cancel reply" @click=${() => { this.replyTo = null; this.input?.focus(); }}><sc-icon name="lucide-x"></sc-icon></button>
      </div>` : nothing}
      ${why ? html`<p class="vc-pill">${why}</p>` : character?.left ? !character.left.text ? nothing : html`<p class="vc-pill">${character.left.text}${character.left.href ? html` <a class="vc-link" href=${character.left.href}>${character.left.link}</a>` : nothing}</p>` : composer({
        placeholder: character?.placeholder ?? "Message", label: `Message ${c.name}`, busy: this.sending || this.busyCharacter(), max: MAX_TEXT, chars: this.chars, canSend: this.chars > 0 || !!next,
        tool: this.canSuggest() ? html`<button type="button" class="wa-suggest-ask ${this.suggesting ? "is-busy" : ""}" aria-label=${this.suggesting ? "Mana is writing a reply" : "Suggest a reply"}
          title=${this.suggesting ? "Mana is writing a reply" : "Suggest a reply"} ?disabled=${!!this.suggesting} @click=${() => void this.suggest()}><sc-icon name="lucide-sparkles"></sc-icon></button>` : nothing,
        onInput: () => {
          this.grow();
          this.chars = this.input?.value.trim().length ?? 0;
          this.sendError = "";
          if (this.chars) void this.cue("typing");
        },
        onKey: (e) => this.onKey(e), onSend: () => void (this.chars > 0 || !next ? this.send() : this.sendCard(next)),
      })}
    </div>`;
  }

  /** A contact's number, when WhatsApp showed it and the chat's name isn't the number already. */
  private number(): string {
    const c = this.chat;
    if (!c) return "";
    const p = this.page?.chat.name === c.name ? this.page.chat : null;
    const jid = c.jid ?? p?.jid ?? this.config?.jid;
    if ((c.type ?? p?.type ?? chatType({ jid })) === "group") return "";
    const phone = phoneOf({ jid, phone: c.phone ?? p?.phone ?? this.config?.phone });
    return phone && phone !== cleanPhone(c.name) ? phone : "";
  }

  private subtitle(): { text: string; error: boolean } {
    const c = this.chat;
    if (!c) return { text: "", error: false };
    if (this.page?.character?.typing) return { text: this.page.character.who ? `${this.page.character.who.name} is typing…` : "typing…", error: false };
    if (c.kind === "send-only") return { text: "Send-only: Mana sends here and doesn't read it", error: false };
    const live = this.status?.groups?.[c.name];
    const problem = readProblem(live?.result, waTitle({ name: c.name, title: this.config?.title ?? c.title }));
    if (problem) return { text: problem, error: true };
    if (live?.failing) return { text: `Filing fails: ${live.failing.error}`, error: true };
    const paused = (this.config?.paused ?? c.paused ?? this.page?.chat.paused) === true;
    // Not when it was last read: a chat is read only when a message comes, so a quiet chat would look stale.
    return { text: [paused ? "Paused" : "", c.project ?? ""].filter(Boolean).join(" · "), error: false };
  }

  override render() {
    const c = this.chat;
    if (!c) return nothing;
    const sub = this.subtitle();
    return html`<div class="wa-head">
        <button type="button" class="wa-icon wa-back" aria-label="Back to chats" @click=${() => this.emit("wa-back")}><sc-icon name="lucide-chevron-left"></sc-icon></button>
        ${chatAvatar(c.name, c.avatar, c)}
        <button type="button" class="wa-head-text" title=${this.number() || c.name} aria-label=${`Settings for ${c.name}`} @click=${() => this.emit("wa-settings")}>
          <strong>${c.name}</strong>
          ${sub.text ? html`<span class=${sub.error ? "wa-flag" : ""}>${sub.text}</span>` : nothing}
        </button>
      </div>
      ${this.renderLog()}
      ${this.renderFoot()}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "whatsapp-conversation": WhatsappConversation;
  }
}
