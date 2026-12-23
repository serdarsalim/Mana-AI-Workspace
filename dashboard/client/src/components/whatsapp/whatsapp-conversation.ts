// One chat on the WhatsApp page: its messages oldest first on the chat paper, the drafts waiting for the owner's yes at
// the foot, and the composer. What Mana did about each incoming batch (the watcher's own record,
// tools/whatsapp/lib/chats.mjs: nothing here is guessed) and who sent a message Mana wrote are small grey tags in the
// bubble's footer, beside its time; a tag's reason (Not an issue: Claude's) shows under the bubble on a click, and
// nothing else sits under a bubble. No error shows in the chat: a message that never went out is left out (notSent),
// and Mana's Notifications tell a failure. What he types goes out at once: his Send is the approval
// (the watcher's POST /send). A voice note shows its summary, transcript, or both according to the chat's settings.
// When both are available, Transcript opens the full text below the summary. Each bubble's menu opens from its
// chevron or with a right-click. It can send any visible voice text back as his own message, quoting the note, and
// copy the transcript when shown. The chat's name
// in the header opens its settings. In dev's copy of production (status snapshot) sends are simulated, and what went
// out that way says "Dev, not sent".
//
// It reads GET /api/whatsapp/w/messages when it opens, when the page's status says something moved (tick), and every
// 2.5 s while a message is on its way. Older messages come on request.

import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/sc-icon";
import { composer } from "./composer";
import { chatType, cleanPhone, phoneOf, rowLink, sheetLink, waTitle, writtenRange } from "@shared/lib/whatsapp-model";
import {
  DEMO_TOAST, MAX_TEXT, ask, clock, dayName, duration, markSeen, messagesUrl, myLogin, readProblem, working,
  type ChatPage, type IssueDone, type ListChat, type Outcome, type PageDraft, type PageMessage, type PageVoice, type ReplyKind, type WatchedChat, type WatcherStatus,
} from "./whatsapp-api";
import { openMessageMenu, type MenuEntry } from "./whatsapp-menu";
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, chatAvatar, linkify, messageAttachment } from "./whatsapp-ui";
import { messageMenu, notSent, voiceView, type MenuItem } from "./whatsapp-view";

const PAGE_N = 60;
const MAX_N = 200;
const FAST_MS = 2_500;
const FAST_FOR_MS = 120_000;
const OPEN = new Set(["pending", "approved"]);

type Item = { t: number; m: PageMessage; d?: undefined } | { t: number; d: PageDraft; m?: undefined };
const draftAt = (d: PageDraft): number => d.sentAt || d.decidedAt || d.createdAt || 0;
const KIND_WORD = { transcript: "Transcript", summary: "Summary" } as const;
/** The element a voice note's Transcript or Show more opens (aria-controls): one per message on the page. */
const transcriptId = (messageId: string): string => `wa-transcript-${messageId.replace(/[^\w-]/g, "_")}`;

/** On screen: not hidden by a phone's one-pane-at-a-time. */
function visible(el: HTMLElement): boolean {
  return typeof el.checkVisibility === "function" ? el.checkVisibility() : el.offsetParent !== null;
}

/** A small grey tag in a bubble's footer, beside its time: what Mana did about the message, or who sent it. One with
 *  an href opens what it names (a row in the sheet, a plan in Notes); one with a reason (why) shows the reason under
 *  the bubble on a click, and folds it again on the next. */
interface Tag {
  text: string;
  href?: string;
  /** Opens in a new tab: the sheet. */
  external?: boolean;
  /** What public Mana says instead of opening it: its sheets and plans are made up. */
  demo?: string;
  title?: string;
  /** The reason a click shows, and the key it's open under (reasonsOpen). */
  why?: { key: string; lines: string[] };
}

/** Where a tag's reason shows (aria-controls): one per tag on the page. */
const whyId = (key: string): string => `wa-why-${key.replace(/[^\w-]/g, "_")}`;
const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** An issue's tag: "Issue #21" by its No (the team's number in the sheet, Mana's own in a chat without one), "Row 23"
 *  when the sheet keeps no No, "updated" when the batch went on with it. */
function issueText(no: number | null, row: number | null, updated = false): string {
  return `${no != null ? `Issue #${no}` : row != null ? `Row ${row}` : "Issue"}${updated ? " updated" : ""}`;
}

/** Who sent a message Mana wrote, as its tag: an agent on the owner's say-so in their chat with it (approval; who, and their
 *  words, on hover), Mana's own answer to an @mana (a chat's Replies), or Mana, on its own (a voice note posted back)
 *  or on his Send here. */
function sentTag(s: { from?: string; approval?: string; mana?: boolean }): Tag {
  if (s.approval) {
    const who = s.from?.replace(/^mcp:/, "");
    return { text: "On your chat approval", title: `Sent${who ? ` by ${who}` : ""} on your chat approval. You said: ${s.approval}` };
  }
  if (s.mana) return { text: "Mana's answer", title: "Mana's answer when it was called, sent on its own" };
  return { text: "Sent by Mana" };
}

/** What a chat's Replies didn't do about a message, as its tag, why on a click (PageMessage.reply). An answer that
 *  failed gets none: Mana's Notifications tell it, not the chat. */
function replyTags(id: string, r: NonNullable<PageMessage["reply"]>): Tag[] {
  const why = r.status === "limit" ? "Mana already answered here as often as it may this hour."
    : r.status === "none" ? "Mana found nothing to answer." : "";
  return why ? [{ text: "Not answered", why: { key: `reply:${id}`, lines: [why] } }] : [];
}

/** Simulated by the dev copy: nothing reached WhatsApp. */
const DEV_MARK = html`<span class="wa-dev">Dev, not sent</span>`;

@customElement("whatsapp-conversation")
export class WhatsappConversation extends TailwindElement {
  @property({ attribute: false }) chat: ListChat | null = null;
  @property({ attribute: false }) config: WatchedChat | null = null;
  @property({ attribute: false }) status: WatcherStatus | null = null;
  @property({ attribute: false }) statusError = "";
  /** Bumped by the page when the watcher's status says something moved. */
  @property({ type: Number }) tick = 0;
  /** The page shows this pane (a phone shows the list or the chat): its newest message counts as read when it does. */
  @property({ type: Boolean }) shown = true;

  @state() private page: ChatPage | null = null;
  @state() private error = "";
  @state() private loadingOlder = false;
  @state() private sending = false;
  @state() private sendError = "";
  @state() private chars = 0;
  @state() private deciding: ReadonlySet<string> = new Set();
  /** A voice note's summary or transcript on its way to the watcher from its menu: "<message id>:<transcript|summary>". */
  @state() private posting: ReadonlySet<string> = new Set();
  /** Voice notes whose transcript is open (Transcript, Show more), by message id; all folded in a chat just opened. */
  @state() private expanded: ReadonlySet<string> = new Set();
  @state() private reasonsOpen: ReadonlySet<string> = new Set();
  /** The bubble whose menu is open, so its chevron stays and says so: a message's id, or "draft:<id>". */
  @state() private menuFor = "";
  @query(".wa-log") private log?: HTMLElement;
  @query(".vc-input") private input?: HTMLTextAreaElement;

  private closeMenu?: () => void;
  /** The open menu's, so the menu it replaced closing can't clear the new one's chevron. */
  private menuToken: object | null = null;
  private seq = 0;
  private fastUntil = 0;
  private fastTimer?: ReturnType<typeof setTimeout>;
  private keep: { mode: "bottom" | "stay" | "older"; height: number; top: number } | null = null;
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
      this.expanded = new Set();
      this.reasonsOpen = new Set();
      this.fastUntil = 0;
      clearTimeout(this.fastTimer);
      if (this.input) { this.input.value = ""; this.chars = 0; }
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
    if (s.mode === "bottom") log.scrollTop = log.scrollHeight;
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
    const a = await ask<ChatPage>("GET", messagesUrl(chat.name, n));
    if (seq !== this.seq || chat.name !== this.chat?.name) return;
    if (!a.ok || !a.data) {
      this.error = a.status === 404 ? "This chat isn't watched or sent to any more." : a.error;
      return;
    }
    const log = this.log;
    const atBottom = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    this.keep = { mode: !this.page || atBottom ? "bottom" : "stay", height: 0, top: 0 };
    this.page = a.data;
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

  /** While a message is on its way (an approved draft), the chat is read every few seconds, for two minutes at most. */
  private schedule(): void {
    clearTimeout(this.fastTimer);
    const flying = this.page?.drafts.some((d) => d.status === "approved");
    if (!flying || Date.now() > this.fastUntil) return;
    this.fastTimer = setTimeout(() => { if (document.visibilityState === "visible") void this.load(); else this.schedule(); }, FAST_MS);
  }

  /** The newest message counts as read here, while the chat is in view. */
  private seen(): void {
    const chat = this.chat;
    const last = this.page?.messages.at(-1);
    if (!chat || !last || document.visibilityState !== "visible" || !visible(this)) return;
    markSeen(chat.name, last.ts);
    this.emit("wa-seen", { name: chat.name });
  }

  // ── acting ─────────────────────────────────────────────────────────────────────────────────────────────────

  private async send(): Promise<void> {
    const chat = this.chat;
    const text = this.input?.value.trim() ?? "";
    if (!chat || !text || this.sending) return;
    this.sending = true;
    this.sendError = "";
    const a = await ask<{ ok: boolean; draft: PageDraft }>("POST", "/api/whatsapp/w/send", { chat: chat.name, text });
    this.sending = false;
    if (a.demo) return this.toast(DEMO_TOAST);
    if (!a.ok || !a.data?.draft) { this.sendError = a.error || "Couldn't send. Try again."; return; }
    if (this.input) { this.input.value = ""; this.grow(); }
    this.chars = 0;
    this.onItsWay(a.data.draft);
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

  private onKey(e: KeyboardEvent): void {
    // Enter sends on a keyboard; on a phone Enter is a new line and the button sends.
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer: coarse)").matches) {
      e.preventDefault();
      void this.send();
    }
  }

  private grow(): void {
    const el = this.input;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }

  private toggle(set: "expanded" | "reasonsOpen", key: string): void {
    const next = new Set(this[set]);
    if (next.has(key)) next.delete(key); else next.add(key);
    this[set] = next;
  }

  // Public Mana's sheet and plan notes are made up: their links say so instead of opening Google's "file not found"
  // or a note the website doesn't have.
  private demoLink = (e: Event): void => {
    if (!import.meta.env.VITE_DEMO) return;
    e.preventDefault();
    this.toast((e.currentTarget as HTMLElement).dataset.demo ?? "Demo: the sheet is made up");
  };

  // ── a message's menu ───────────────────────────────────────────────────────────────────────────────────────

  /** What a message's menu does (messageMenu): Send … to chat posts the note's summary or transcript back (postBack),
   *  Copy copies. A post still on its way reads Sending… and can't go twice. m: the message, for a post back. */
  private entries(items: MenuItem[], m?: PageMessage): MenuEntry[] {
    return items.map((it): MenuEntry => {
      if (it.action === "copy") return { label: it.label, icon: "lucide-copy", run: () => void this.copy(it.text ?? "") };
      const kind = it.action;
      const busy = !m || this.posting.has(`${m.id}:${kind}`);
      return { label: busy ? "Sending…" : it.label, icon: "lucide-send", disabled: busy, run: () => { if (m) void this.postBack(m, kind); } };
    });
  }

  private openMenu(key: string, side: "in" | "out", anchor: HTMLElement, entries: MenuEntry[], point?: { x: number; y: number }): void {
    const token = {};
    this.menuToken = token;
    this.menuFor = key;
    this.closeMenu = openMessageMenu({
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
   *  "draft:<id>"). */
  private bubble(key: string, side: "in" | "out", items: MenuItem[], body: unknown, foot: unknown, m?: PageMessage) {
    const entries = () => this.entries(items, m);
    const open = this.menuFor === key;
    const chevron = items.length
      ? html`<button type="button" class="wa-menu-btn" aria-label="Message options" aria-haspopup="menu" aria-expanded=${open}
          @click=${(e: Event) => (open ? this.closeMenu?.() : this.openMenu(key, side, e.currentTarget as HTMLElement, entries()))}
        ><sc-icon name="lucide-chevron-down" aria-hidden="true"></sc-icon></button>`
      : nothing;
    return html`<div class="vc-bubble" @contextmenu=${(e: MouseEvent) => { if (items.length) this.onBubbleMenu(e, key, side, entries); }}
      >${chevron}${body}<span class="vc-stamp">${foot}</span></div>`;
  }

  // ── what Mana did ──────────────────────────────────────────────────────────────────────────────────────────

  /** A batch filed in the sheet: a tag per issue ("Issue #13", "Issue #12 updated" when it went on with a row already
   *  there), each opening its row, then what the chat's switches did for them. */
  private filedTags(o: Extract<Outcome, { kind: "filed" }>): Tag[] {
    const c = this.config;
    const span = writtenRange(o.range);
    const issues = o.rows.flatMap((r): Tag[] => {
      if (r.no == null && r.row == null) return [];
      const url = c ? (r.row != null && span ? rowLink(c, r.row, span.firstCol, span.lastCol) : sheetLink(c)) : null;
      const tag: Tag = { text: issueText(r.no, r.row, r.updated) };
      return [url ? { ...tag, href: url, external: true, title: r.row != null ? `Row ${r.row} in the sheet` : "The sheet" } : tag];
    });
    return [...(issues.length ? issues : [{ text: "Filed in the sheet" }]), ...this.doneTags(o.rows)];
  }

  /** What the chat's switches did for a batch's issues: "Task" ("2 tasks") for tasks in the owner's week, and "Plan" for
   *  each plan, opening its note ("Plan #21" when there are several). */
  private doneTags(items: ReadonlyArray<{ no: number | null } & IssueDone>): Tag[] {
    const tasks = items.filter((r) => r.task).length;
    const notes = items.filter((r): r is { no: number | null; note: string } => !!r.note);
    const tags: Tag[] = [];
    if (tasks) tags.push({ text: tasks === 1 ? "Task" : `${tasks} tasks`, title: tasks === 1 ? "A task in your week" : `${tasks} tasks in your week` });
    for (const r of notes) {
      tags.push({
        text: notes.length === 1 ? "Plan" : `Plan #${r.no ?? "?"}`, title: "The plan in your notes",
        href: `#/notes/${encodeURIComponent(r.note.replace(/\.md$/i, ""))}`, demo: "Demo: the plan note is made up",
      });
    }
    return tags;
  }

  /** What Mana did with a batch of incoming messages, as the tags on its last message: the issues it filed or noted,
   *  Not an issue (Claude's reasons on a click), or why it hasn't looked yet. Never an error: a triage that keeps
   *  failing says so in the chat's header and in Mana's Notifications; here it only says when Mana looks again. */
  private outcomeTags(key: string, o: Outcome): Tag[] {
    const now = Date.now();
    switch (o.kind) {
      case "filed": return this.filedTags(o);
      case "noted": return [...o.issues.map((r): Tag => ({ text: issueText(r.no, null, r.updated) })), ...this.doneTags(o.issues)];
      case "not-issue": return [o.reasons.length ? { text: "Not an issue", why: { key, lines: o.reasons } } : { text: "Not an issue" }];
      case "sheet-off": return [{ text: "Not sorted", why: { key, lines: ["Nothing is switched on for this chat."] } }];
      case "checked": return [o.reason ? { text: "Checked", why: { key, lines: [upper(o.reason)] } } : { text: "Checked" }];
      case "baseline": return [{ text: "Before watching" }];
      case "history": return [{ text: "Older history", title: "Older history, not filed" }];
      case "waiting": return [{ text: o.after > now ? `Checks for issues at ${clock(o.after)}` : "Checks for issues soon" }];
      case "waiting-voice": return [{ text: "Waiting for a transcript", ...(o.until > now ? { title: `Until ${clock(o.until)}` } : {}) }];
      case "retry": return [{ text: o.at > now ? `Checks again at ${clock(o.at)}` : "Checks again soon" }];
      case "paused": return [{ text: "Paused", title: "Not acted on: the chat was paused" }];
      default: return [];
    }
  }

  /** A bubble's tags, for its footer (Tag). */
  private tags(tags: Tag[]) {
    return tags.map((t) => {
      if (t.href) {
        return html`<a class="wa-tag" href=${t.href} target=${t.external ? "_blank" : nothing} rel=${t.external ? "noopener" : nothing}
          title=${t.title ?? nothing} data-demo=${t.demo ?? nothing} @click=${this.demoLink}>${t.text}</a>`;
      }
      const why = t.why;
      if (!why) return html`<span class="wa-tag" title=${t.title ?? nothing}>${t.text}</span>`;
      return html`<button type="button" class="wa-tag" aria-expanded=${this.reasonsOpen.has(why.key)} aria-controls=${whyId(why.key)}
        @click=${() => this.toggle("reasonsOpen", why.key)}>${t.text}</button>`;
    });
  }

  /** Under a bubble, the one thing that sits there: a tag's reason, once the tag is clicked. */
  private reasons(tags: Tag[]) {
    return tags.map((t) => (t.why
      ? html`<ul class="wa-why" id=${whyId(t.why.key)} ?hidden=${!this.reasonsOpen.has(t.why.key)}>${t.why.lines.map((l) => html`<li>${l}</li>`)}</ul>`
      : nothing));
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

  /** A voice note in its bubble (voiceView): its summary, its head saying so, with Transcript under it; or its
   *  transcript cut to two lines with Show more. The button names what it opens (aria-controls) and says whether it's
   *  open (aria-expanded). While it's transcribed, or when it couldn't be, its head says so (why on hover). */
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
    // The summary's button sits above the transcript it opens; Show more sits under the lines it continues.
    return view.summary ? html`${head}${summary}${toggle}${text}` : html`${head}${text}${toggle}`;
  }

  // No whitespace between a bubble's parts: the bubble keeps its text's line breaks (white-space: pre-wrap).
  private body(m: PageMessage) {
    const attachment = m.attachment ? messageAttachment(m.attachment) : m.text === "[media]" ? messageAttachment({ kind: "file" }) : nothing;
    if (m.voice) return html`${attachment}${this.voice(m, m.voice)}`;
    const quote = m.quote ? html`<span class="wa-quote">${m.quote}</span>` : nothing;
    const text = m.text === "[media]" ? "" : m.text || (m.links?.[0] ?? "");
    return html`${quote}${attachment}${text ? html`<span class="vc-text">${linkify(text)}</span>` : nothing}`;
  }

  /** A message: its bubble, with what Mana did about its batch (on the batch's last message), what Replies didn't do
   *  and who sent it as tags beside its time, and under it only a tag's reason once clicked. */
  private message(m: PageMessage, start: boolean, named: boolean, lastOfBatch: boolean) {
    const side = m.out ? "out" : "in";
    const dev = m.sent?.dev === true;
    const batch = lastOfBatch && m.batch ? this.page?.batches[m.batch] : undefined;
    const tags: Tag[] = [
      ...(batch && m.batch ? this.outcomeTags(m.batch, batch) : []),
      ...(m.reply ? replyTags(m.id, m.reply) : []),
      ...(m.sent?.by === "mana" && !dev ? [sentTag(m.sent)] : []),
    ];
    const showSender = named && !m.out;
    return html`<div class="vc-row is-${side} ${start ? "is-start" : ""} ${showSender ? "wa-group-message" : ""}">
        ${start && showSender && m.sender ? html`${chatAvatar(m.sender, m.avatar)}<span class="vc-who">${m.sender}</span>` : nothing}
        ${this.bubble(m.id, side, messageMenu(m), this.body(m), html`${this.tags(tags)}${dev ? DEV_MARK : nothing}${clock(m.ts)}`, m)}
        ${m.reactions?.length ? html`<span class="wa-reactions" aria-label=${`Reactions: ${m.reactions.join(" ")}`}>${m.reactions.join(" ")}</span>` : nothing}
        ${this.reasons(tags)}
      </div>`;
  }

  /** A message of the owner's that went out but isn't read back from the chat yet (the dev copy's pretend sends among
   *  them), with who sent it when it wasn't him. One that never went out is left out of the chat (notSent); should
   *  that test let one through, it shows muted, with its status as its tag and no error. */
  private decided(d: PageDraft, start: boolean) {
    const sent = d.status === "sent";
    const dev = sent && d.dev === true;
    const tags: Tag[] = sent ? (d.direct || dev ? [] : [sentTag(d)])
      : [{ text: d.status === "rejected" ? "Skipped" : d.status === "expired" ? "Expired" : "Not sent" }];
    return html`<div class="vc-row is-out ${start ? "is-start" : ""} ${sent ? "" : "is-muted"}">
      ${this.bubble(`draft:${d.id}`, "out", messageMenu({ text: d.text }), html`<span class="vc-text">${d.text}</span>`, html`${this.tags(tags)}${dev ? DEV_MARK : nothing}${clock(draftAt(d))}`)}
    </div>`;
  }

  /** A draft still open: waiting for his yes (Send, Skip), or approved and on its way. */
  private open(d: PageDraft, start: boolean) {
    const text = html`<span class="vc-text">${d.text}</span>`;
    if (d.status === "approved") {
      return html`<div class="vc-row is-out ${start ? "is-start" : ""}">
        ${this.bubble(`draft:${d.id}`, "out", messageMenu({ text: d.text }), text, html`${d.dev ? DEV_MARK : nothing}Sending…`)}
      </div>`;
    }
    const busy = this.deciding.has(d.id);
    const label = d.kind ? `${KIND_WORD[d.kind]} of the voice note`
      : d.answers ? `Draft answer${d.asker ? ` to ${d.asker}` : ""}` : `Draft from ${d.from && d.from !== "cockpit" ? d.from : "Mana"}`;
    return html`<div class="vc-row is-out wa-draft ${start ? "is-start" : ""}">
      ${this.bubble(`draft:${d.id}`, "out", messageMenu({ text: d.text }), html`<span class="wa-label">${label}</span>${text}`, clock(d.createdAt))}
      <div class="wa-draft-actions">
        <button type="button" class=${BTN_QUIET} ?disabled=${busy} @click=${() => void this.decide(d, "reject")}>Skip</button>
        <button type="button" class=${BTN_PRIMARY} ?disabled=${busy} @click=${() => void this.decide(d, "approve")}>Send</button>
      </div>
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
    const openDrafts = p.drafts.filter((d) => OPEN.has(d.status)).sort((a, b) => a.createdAt - b.createdAt);
    // Names over the bubbles only where more than one person writes.
    const named = p.chat.type === "group" || this.chat?.type === "group" || new Set(p.messages.filter((m) => !m.out && m.sender).map((m) => m.sender)).size > 1;
    const out: unknown[] = [];
    let day = "";
    let prev: { side: string; who: string } | null = null;
    const index = new Map(p.messages.map((m, i) => [m.id, i]));
    for (const it of items) {
      const d = dayName(it.t);
      if (d !== day) { out.push(html`<p class="wa-day">${d}</p>`); day = d; prev = null; }
      const side = it.m ? (it.m.out ? "out" : "in") : "out";
      const who = it.m && !it.m.out ? it.m.sender : "";
      const start = !prev || prev.side !== side || prev.who !== who;
      prev = { side, who };
      if (it.m) out.push(this.message(it.m, start, named, lastOf.get(it.m.batch ?? "") === index.get(it.m.id)));
      else out.push(this.decided(it.d, start));
    }
    openDrafts.forEach((d, i) => out.push(this.open(d, i === 0 && prev?.side !== "out")));
    const empty = !items.length && !openDrafts.length;
    return html`<div class="wa-log" role="log" aria-label=${`Messages in ${p.chat.name}`}>
      ${p.more ? html`<button type="button" class="${BTN_SECONDARY} wa-older" ?disabled=${this.loadingOlder} @click=${() => void this.loadOlder()}>
        ${this.loadingOlder ? "Loading…" : "Show older messages"}</button>` : nothing}
      ${empty ? html`<p class="vc-pill">${p.chat.kind === "watched" ? "No messages in the last 30 days." : "Nothing sent here yet."}</p>` : out}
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

  private renderFoot() {
    const c = this.chat;
    if (!c) return nothing;
    const why = this.cantSend();
    return html`<div class="wa-foot">
      ${this.sendError ? html`<p class="vc-pill is-error" role="alert">${this.sendError}</p>` : nothing}
      ${why ? html`<p class="vc-pill">${why}</p>` : composer({
        placeholder: "Message", label: `Message ${c.name}`, busy: this.sending, max: MAX_TEXT, chars: this.chars, canSend: this.chars > 0,
        onInput: () => { this.grow(); this.chars = this.input?.value.trim().length ?? 0; this.sendError = ""; },
        onKey: (e) => this.onKey(e), onSend: () => void this.send(),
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
