// Bottom of the left pane. Text input, send button, paperclip upload,
// paste-to-upload, a dictate button, and a slash-command placeholder.
//
// Owns the in-flight tray attachments and the SSE send loop. Mentor reply
// text is streamed by appending to a live <chat-message> element held by
// reference, so we don't re-render the message list on every text delta.
//
// Text he highlights in a note rides along with his next message: it shows as
// a quote above the input, and is sent as a quoted block naming the note, so
// he can ask about it without copy-pasting. × drops it; a click back in the
// note (no selection) drops it too. While it's attached, the text stays
// highlighted in the note (CSS Custom Highlight), since focus moving to the
// input takes the browser's own selection away. A tool can hand one over too
// with a `mana-chat-quote` event (the Quran reader's Ask Mana).
//
// API quirk worth noting: `api.uploads.upload` takes a dataUrl + boolean
// (not a File + options bag). We FileReader→dataUrl here, then call it.

import { html, nothing } from "lit";
import { customElement, property, state, query } from "lit/decorators.js";
import "@/components/ui/sc-icon";
import { TailwindElement } from "@/base/tailwind-element";
import { chatKey, mainThread, manaStore, activePersona, openGroup, PERSONA_LABELS, type ViewContext } from "@/store/mana-store";
import { addressed, groupMembers, groupSettings, memberName, GROUP_GPTS } from "@shared/lib/group-chat";
import { bindStore } from "@/store/lit-binding";
import { api } from "@/api/client";
import { streamChat } from "@/api/sse";
import { findChatModel, contextWindowFor } from "@/lib/model-ids";
import { selectedIn, selectedInFrames, SKIP } from "@/lib/screen-reader";
import { availableChatModels, onAiProvidersChange, runningChatModel, whyModelCantRun } from "@/lib/ai-providers";
import "@/components/ui";
import { Recorder } from "@/components/companion/recorder";
import { DEFAULT_SHORTCUT, MAX_TAKE_MS, SHORTCUT_SETTING, matchesShortcut, parseShortcut, shortcutLabel, silenceNote, transcribe } from "@/components/companion/dictation";
import type { PersonaKey } from "@shared/types";

// Which thing each chat was started from ("task:12", "quran:6"), so Ask Mana
// knows whether the open chat is about the same thing. Kept in this browser
// only: losing it just means the next Ask Mana starts a new chat.
const CHAT_TOPICS_KEY = "mana.chat-topics";
function chatTopics(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(CHAT_TOPICS_KEY) || "{}") as Record<string, string>; } catch { return {}; }
}
function chatTopic(threadId: number): string | undefined { return chatTopics()[threadId]; }
function setChatTopic(threadId: number, topic: string): void {
  const all = chatTopics();
  all[threadId] = topic;
  const ids = Object.keys(all);
  for (const id of ids.slice(0, Math.max(0, ids.length - 300))) delete all[id];
  try { localStorage.setItem(CHAT_TOPICS_KEY, JSON.stringify(all)); } catch { /* full or blocked: fine */ }
}

/** The chat a message was written in, which may not be the one open by the time it's sent. */
interface AskedIn { key: number; id: number | null; fresh: boolean; group: GroupSettings | null }

const SLASH_HELP = [
  "**Slash commands**",
  "",
  "_Run locally — never sent through the chat:_",
  "- `/help` — this list",
  "- `/clear` or `/new` — start a separate chat, beside the running conversation with Mana",
  "- `/group` — start a group chat: you, Opus and Astra",
  "- `/stop` or `/cancel` — force-stop the current turn and drop anything queued",
  "- `/mana [message]` — open a new Workshop thread (owner only). With a message, sends it as the first turn.",
  "- `/goals [message]` — open a new Goals advisor thread. With a message, sends it as the first turn.",
  "- `/grocery [message]` — open a new Grocery keeper thread. Household grocery + pantry helper, shared with your household.",
  "- `/model sonnet|opus|haiku` — switch the chat model (persists in settings)",
  "",
  "_Pass-through — the agent recognizes these and changes mode:_",
  "- `/review` — weekly close ritual (Friday)",
  "- `/standup` — Monday goal-setting",
  "",
  "Tip: `/mana fix the goals filter` switches to Workshop AND sends in one shot — useful when you're inside an app and want Workshop to work on it without leaving the view.",
  "",
  "Just type one and hit Enter.",
].join("\n");
import "./attachment-tray";
import type { TrayAttachment, SendAttachment } from "./types";
import type { GroupSettings, GroupSide, OpsAction } from "@shared/types";

function uid(): string {
  return (
    (globalThis.crypto?.randomUUID?.() as string | undefined) ??
    `att_${Date.now()}_${Math.random().toString(36).slice(2)}`
  );
}

// Chat accepts images (vision), PDFs (Read tool ingests them), and spreadsheets
// (xlsx/xls/csv — the server flattens them to text). Some apps paste xlsx with
// an empty/octet-stream MIME, so we fall back to the filename extension.
const ATTACH_EXT_RE = /\.(xlsx|xls|csv|pdf|png|jpe?g|gif|webp|heic)$/i;
function isAttachableFile(file: File): boolean {
  const mime = file.type || "";
  if (mime.startsWith("image/")) return true;
  if (mime === "application/pdf") return true;
  if (mime === "text/csv") return true;
  if (mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return true;
  if (mime === "application/vnd.ms-excel") return true;
  return ATTACH_EXT_RE.test(file.name);
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(file);
  });
}

// One row per completed turn. `context` is the prompt size of the turn's LAST
// model call (what the window holds now), `start` its first call. Both come
// from the server; the per-turn sums (tokensIn + cache) are deliberately not
// used, since a tool loop re-counts the cached prefix once per call.
interface TurnUsage { turn: number; model: string; context: number | null; start: number | null; window: number | null; out: number | null }

// The models the chat can run on live in @shared/lib/models (via model-ids) so
// this pill, the /model command, Settings and the server agree on ids. Only
// the ones this Mana's AI accounts can run are offered (lib/ai-providers).
// If the stored id isn't in the list (set by hand, or newer than this build)
// it gets its own row, so the picker never silently checks a neighbour.
function chatModelOptions(current: string): Array<{ id: string; label: string; short: string }> {
  const rows: Array<{ id: string; label: string; short: string }> = availableChatModels().map((m) => ({ id: m.id, label: m.label, short: m.short }));
  if (!rows.some((r) => r.id === current)) rows.push({ id: current, label: current, short: current });
  return rows;
}

@customElement("chat-composer")
export class ChatComposer extends TailwindElement {
  @property({ attribute: "prompt-label" }) promptLabel = "";
  @state() private text = "";
  @state() private attachments: TrayAttachment[] = [];
  @state() private sending = false;
  @state() private showUsage = false;
  /** On a phone, the way to the apps stands at the left of the model's row, where the tab bar has it. */
  @property({ type: Boolean }) tools = false;
  @state() private usage: TurnUsage[] = [];
  @state() private turnsCompleted = 0;
  // The model a turn runs on: the saved one, or the server's pick when that one's provider is off.
  @state() private model = runningChatModel(manaStore.getState().settings["cockpit.mentor_model"]);
  // Hide the model+context pill on mobile while the textarea is focused —
  // the on-screen keyboard already eats half the screen, and the pill just
  // clutters the line above the keyboard. Desktop (lg+) always shows it.
  @state() private inputFocused = false;
  // Dictation into the box (⌘D while the chat is on screen). The words land in
  // the box for a look before sending, unlike the owl, which sends straight away.
  @state() private dictation: "off" | "opening" | "listening" | "writing" = "off";
  @state() private dictationNote = "";
  private recorder = new Recorder();
  private takeTimer: ReturnType<typeof setTimeout> | null = null;
  /** Selected text to send along: `from` names where it came from ("the note "X"", "your reply"). */
  @state() private quote: { text: string; from: string; range: Range | null; topic?: string; around?: string; frame?: Document } | null = null;
  /** Ask Mana started a new chat: the chat that was open, for "Continue previous chat instead". */
  @state() private quotePrevThread: number | null = null;
  /** The topic of the quote just sent into a brand-new chat, tagged once it gets its id. */
  private pendingTopic: string | null = null;
  /** The question the last tool put in the box. */
  private asked = "";
  private abortController?: AbortController; // aborts the in-flight stream on /stop

  @query("input[data-attach-input]") private fileInput?: HTMLInputElement;
  @query("textarea[data-composer-input]") private textarea?: HTMLTextAreaElement;

  private unsubCurrent?: () => void;
  private unsubComposer?: () => void;
  private unsubProviders?: () => void;
  private unsubGroup?: () => void;
  private unsubThreads?: () => void;
  private prevChat = 0;
  /** The turn being answered: which chat asked, and that chat's id once it has one. */
  private turn: { chat: number; id: number | null } | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    // Reset tray when the active thread changes (switching threads should
    // not carry over half-finished uploads).
    this.unsubCurrent = bindStore(this, manaStore, (s) => s.currentThreadId);
    this.unsubGroup = bindStore(this, manaStore, (s) => s.freshGroup);
    this.unsubThreads = bindStore(this, manaStore, (s) => s.threads);
    this.prevChat = chatKey(manaStore.getState());
    this.unsubComposer = manaStore.subscribe((s) => {
      const chat = chatKey(s);
      if (chat !== this.prevChat) {
        // A new chat that got its id is still the same chat.
        const same = this.turn?.chat === this.prevChat && this.turn.id === chat;
        this.prevChat = chat;
        if (!same) {
          this.attachments = [];
          this.usage = [];
          this.turnsCompleted = 0;
          this.showUsage = false;
        }
      }
      // Keep the composer pill + dropdown in sync when the model changes from
      // anywhere (the /model command, Settings, or this modal).
      const m = runningChatModel(s.settings["cockpit.mentor_model"]);
      if (m !== this.model) this.model = m;
    });
    // /api/me may answer after the composer is up: show the model a turn really runs on.
    this.unsubProviders = onAiProvidersChange(() => {
      this.model = runningChatModel(manaStore.getState().settings["cockpit.mentor_model"]);
    });
    document.addEventListener("chat-attach", this.onChatAttach as EventListener);
    document.addEventListener("mana-new-chat", this.startNewChat);
    document.addEventListener("mana-main-chat", this.backToMain);
    document.addEventListener("mana-group-reply", this.onGroupReply);
    // Capture phase, so it runs before the owl's own ⌘D listener and can claim the key.
    document.addEventListener("keydown", this.onDictateKey, true);
    document.addEventListener("selectionchange", this.onSelection);
    document.addEventListener("select", this.onSelection, true);
    document.addEventListener("copy", this.onCopy, true);
    document.addEventListener("mana-frame-selection", this.onFrameSelection);
    document.addEventListener("mana-chat-quote", this.onQuoteRequest);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubCurrent?.();
    this.unsubComposer?.();
    this.unsubProviders?.();
    this.unsubGroup?.();
    this.unsubThreads?.();
    document.removeEventListener("mana-group-reply", this.onGroupReply);
    document.removeEventListener("chat-attach", this.onChatAttach as EventListener);
    document.removeEventListener("mana-new-chat", this.startNewChat);
    document.removeEventListener("mana-main-chat", this.backToMain);
    document.removeEventListener("keydown", this.onDictateKey, true);
    if (this.takeTimer) clearTimeout(this.takeTimer);
    void this.recorder.cancel();
    document.removeEventListener("selectionchange", this.onSelection);
    document.removeEventListener("select", this.onSelection, true);
    document.removeEventListener("copy", this.onCopy, true);
    document.removeEventListener("mana-frame-selection", this.onFrameSelection);
    document.removeEventListener("mana-chat-quote", this.onQuoteRequest);
  }

  /** A tool hands over a passage to ask about (the Quran reader's Ask Mana).
   * It rides along like a selection in a note: shown above the input, sent
   * as a quoted block with his next message, × drops it. */
  // Ask Mana picks the chat itself (2026-12-03: asking about a task
  // landed in whatever unrelated chat was open). It continues the open chat
  // only when that chat was started from the same thing (same task, same
  // surah); otherwise it starts a new one, with a link back for the rare miss.
  // Where his talk with Mana is one running conversation, it goes there.
  private onQuoteRequest = (e: Event): void => {
    const detail = (e as CustomEvent<{ text?: string; from?: string; topic?: string; ask?: string }>).detail;
    const text = detail?.text?.trim().slice(0, 4000);
    if (!text) return;
    const topic = detail.topic || undefined;
    const current = manaStore.getState().currentThreadId;
    this.quotePrevThread = null;
    if (manaStore.getState().oneChat) {
      if (current == null || current !== mainThread(manaStore.getState())?.id) void manaStore.getState().selectThread(null);
    } else if (topic && current != null && chatTopic(current) !== topic) {
      this.quotePrevThread = current;
      void manaStore.getState().selectThread(null);
    }
    this.quote = { text, from: detail.from || "the open tool", range: null, topic };
    // A question left from the last tool gives way to this one; what he typed himself stays.
    if (this.text === this.asked || !this.text.trim()) this.text = "";
    this.asked = detail.ask ?? "";
    if (this.asked && !this.text) this.insertText(this.asked);
    else void this.updateComplete.then(() => this.textarea?.focus());
  };

  private continuePrevious = (): void => {
    const id = this.quotePrevThread;
    this.quotePrevThread = null;
    if (id != null) void manaStore.getState().selectThread(id);
    void this.updateComplete.then(() => this.textarea?.focus());
  };

  /** What is selected in a row's own field (a task, a parked item, a goal, a key result he is editing), with where
   *  it's from. The field keeps its selection after he leaves it, and after its row puts it away. */
  private fieldPick(field: unknown): { text: string; from: string } | null {
    if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) || !field.dataset.quoteFrom) return null;
    const start = field.selectionStart ?? 0;
    const end = field.selectionEnd ?? start;
    const text = field.value.slice(start, end).trim().slice(0, 4000);
    return text ? { text, from: field.dataset.quoteFrom } : null;
  }

  /** Copying from such a field is his own pick, also when it is the select-all a row opens with (which the chat
   *  otherwise leaves alone, quoteSkip): what he copied becomes the quote. */
  private onCopy = (e: Event): void => {
    const pick = this.fieldPick(e.target);
    if (!pick) return;
    delete (e.target as HTMLElement).dataset.quoteSkip;
    this.quote = { ...pick, range: null };
  };

  /** A book's page is a frame, which tells the page nothing when text in it is selected: the reader says so
   *  (mana-frame-selection), and the passage becomes the quote as it does in a note. */
  private onFrameSelection = (e: Event): void => {
    const picked = selectedInFrames();
    const from = (e as CustomEvent<{ from?: string }>).detail?.from || this.openScreen();
    if (picked) this.quote = { text: picked.text, from, range: null, around: picked.around, frame: picked.doc };
    else if (this.quote?.frame) this.quote = null;
  };

  /** Text selected anywhere on the page becomes the quote, whatever the tool
   * (lib/screen-reader); clicking elsewhere on the page clears it. Focus moving
   * here leaves it. A row, a note and a chat message say themselves what they
   * are; the rest goes by what's open. */
  private onSelection = (): void => {
    const field = document.activeElement;
    // A weekly task, parked item, goal or key result being edited: its source rides on the field.
    if ((field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) && field.dataset.quoteFrom) {
      if (field.dataset.quoteSkip) return;
      const pick = this.fieldPick(field);
      if (!pick) { this.quote = null; return; }
      if (pick.text === this.quote?.text && pick.from === this.quote.from) return;
      this.quote = { ...pick, range: null };
      return;
    }
    if (field instanceof HTMLTextAreaElement && field.closest("publisher-editor")) {
      const start = field.selectionStart ?? 0;
      const end = field.selectionEnd ?? start;
      const text = field.value.slice(start, end).trim().slice(0, 4000);
      if (!text) {
        this.quote = null;
        return;
      }
      const from = field.matches("[data-draft-body]") ? "the Publisher draft" : "the Publisher first comment";
      if (text === this.quote?.text && from === this.quote.from) return;
      this.quote = { text, from, range: null };
      return;
    }
    const sel = document.getSelection();
    const node = sel?.anchorNode;
    const el = node instanceof Element ? node : node?.parentElement;
    const prose = el?.closest<HTMLElement>(".notes-prose");
    const message = prose ? null : el?.closest("chat-message");
    // Planner rows (weekly tasks, parked items) name their own source.
    const row = prose || message ? null : el?.closest<HTMLElement>("[data-quote-from]");
    const own = !!(prose || message || row);
    if (!sel || !el || (!own && el.closest(`${SKIP}, chat-pane, chat-composer, input, textarea, [contenteditable="true"], mana-companion`))) return;
    const picked = selectedIn(document);
    if (!picked) {
      // A passage a tool handed over (Ask Mana) has no range: a click on the page leaves it. A passage whose page
      // closed (its range collapsed with it: he turned from it to the chat) stays too.
      if (own || (this.quote?.range && !this.quote.range.collapsed)) this.quote = null;
      return;
    }
    const { text } = picked;
    let from: string;
    if (!own) {
      from = this.openScreen();
    } else if (row) {
      from = row.dataset.quoteFrom!;
    } else if (prose) {
      const note = prose.firstElementChild?.textContent?.trim().slice(0, 120) ?? "";
      from = note ? `the note "${note}"` : "the note";
    } else {
      from = message!.chatRole === "user" ? "my earlier message" : message!.speaker ? `${message!.speaker.name}'s answer` : "your reply";
    }
    this.quote = { text, from, range: picked.range, around: picked.around };
  };

  /** What's open, in the tool's own words ("Finance · October tab"). */
  private openScreen(): string {
    const { viewContext, rightPaneMode } = manaStore.getState();
    return (viewContext?.summary || rightPaneMode || "the open screen").slice(0, 120);
  }

  /** He turns to the chat. From a row's field with text still selected (he clicked a task, then the chat): that text
   *  is the quote. Else a frame is looked in, for a page whose reader doesn't say when its selection changes. */
  private readonly onFocusIn = (left: EventTarget | null = null): void => {
    const pick = this.fieldPick(left);
    if (pick) { this.quote = { ...pick, range: null }; return; }
    if (this.quote && !this.quote.frame) return;
    const picked = selectedInFrames();
    // The passage its reader already named keeps that name.
    const from = picked && this.quote?.frame === picked.doc && this.quote.text === picked.text ? this.quote.from : this.openScreen();
    this.quote = picked ? { text: picked.text, from, range: null, around: picked.around, frame: picked.doc } : null;
  };

  /** Done with the quote. In a frame the selection itself goes too, or it would come back with the next message. */
  private dropQuote(): void {
    this.quote?.frame?.getSelection()?.removeAllRanges();
    this.quote = null;
  }

  override updated(changed: Map<string, unknown>): void {
    super.updated?.(changed);
    if (!changed.has("quote") || typeof CSS === "undefined" || !("highlights" in CSS)) return;
    if (this.quote?.range) CSS.highlights.set("chat-quote", new Highlight(this.quote.range));
    else CSS.highlights.delete("chat-quote");
  }

  /** ⌘N, /new and the new-chat buttons: a separate chat, beside his running conversation with Mana. */
  private startNewChat = (): void => {
    const s = manaStore.getState();
    const chat = chatKey(s);
    // One he opened and hasn't written in yet is still the new one.
    const empty = s.freshChat && this.turn?.chat !== chat && !this.queue.some((q) => q.chat.key === chat);
    if (!empty) void s.selectThread(null, { fresh: true });
    void this.updateComplete.then(() => this.textarea?.focus());
  };
  /** "Let them reply to each other": a round of a group chat without a message of his. */
  private onGroupReply = (): void => { void this.replyRound(); };
  private async replyRound(): Promise<void> {
    const s = manaStore.getState();
    const group = openGroup(s);
    if (this.sending || !group || s.currentThreadId == null) return;
    this.sending = true;
    try {
      await this.runTurn("", [], [], undefined, { key: chatKey(s), id: s.currentThreadId, fresh: false, group }, true);
      await this.drain();
    } finally {
      this.sending = false;
    }
  }
  private backToMain = (): void => {
    void manaStore.getState().selectThread(null);
    void this.updateComplete.then(() => this.textarea?.focus());
  };

  // ── attachments ─────────────────────────────────────────────────────────
  private async uploadFile(file: File, ephemeral: boolean): Promise<void> {
    const dataUrl = await readDataUrl(file);
    const entry: TrayAttachment = {
      localId: uid(),
      file,
      dataUrl,
      uploaded: false,
      ephemeral,
    };
    this.attachments = [...this.attachments, entry];
    try {
      const res = await api.uploads.upload(dataUrl, ephemeral, file.name);
      this.attachments = this.attachments.map((a) =>
        a.localId === entry.localId ? { ...a, uploaded: true, path: res.path, url: res.url } : a,
      );
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn("[composer] upload failed", e);
      this.attachments = this.attachments.filter((a) => a.localId !== entry.localId);
    }
  }

  private onAttachClick(): void {
    this.fileInput?.click();
  }

  private async onFilesChosen(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    for (const f of files) await this.uploadFile(f, false);
    input.value = "";
  }

  private async onPaste(e: ClipboardEvent): Promise<void> {
    const items = e.clipboardData?.items ?? [];
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f && isAttachableFile(f)) files.push(f);
      }
    }
    if (!files.length) return;
    e.preventDefault();
    for (const f of files) await this.uploadFile(f, false);
  }

  // Drag-drop image upload onto the composer. Same path as paste — attachments
  // are persisted (webp on the server) so they stay in the transcript.
  private onDragOver(e: DragEvent): void {
    if (!e.dataTransfer) return;
    const hasFiles = Array.from(e.dataTransfer.items).some((i) => i.kind === "file");
    if (!hasFiles) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }

  private async onDrop(e: DragEvent): Promise<void> {
    const files = Array.from(e.dataTransfer?.files ?? []).filter(isAttachableFile);
    if (!files.length) return;
    e.preventDefault();
    for (const f of files) await this.uploadFile(f, false);
  }

  // Listen for files dropped anywhere in the chat pane (the composer is small
  // and easy to miss). The left section dispatches `chat-attach` with files.
  private onChatAttach = (e: Event): void => {
    const detail = (e as CustomEvent<{ files: File[] }>).detail;
    const files = detail?.files ?? [];
    void (async () => {
      for (const f of files) await this.uploadFile(f, false);
    })();
  };

  private onTrayRemove(e: CustomEvent<{ localId: string }>): void {
    const id = e.detail.localId;
    this.attachments = this.attachments.filter((a) => a.localId !== id);
  }

  // ── dictation ───────────────────────────────────────────────────────────
  // The dictation shortcut (⌘D unless Settings changes it) always belongs to
  // the chat, not the owl. A folded-away chat pane opens first.
  private onDictateKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && (this.dictation === "listening" || this.dictation === "opening")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      void this.cancelDictation();
      return;
    }
    const sc = parseShortcut(manaStore.getState().settings?.[SHORTCUT_SETTING]) ?? parseShortcut(DEFAULT_SHORTCUT)!;
    if (e.repeat || !matchesShortcut(sc, e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (this.dictation === "off") document.dispatchEvent(new CustomEvent("mana-reveal-chat"));
    void this.toggleDictation();
  };

  private async toggleDictation(): Promise<void> {
    if (this.dictation === "listening") return this.finishDictation();
    if (this.dictation !== "off") return;
    this.dictationNote = "";
    this.dictation = "opening";
    try {
      await this.recorder.start();
    } catch {
      this.dictation = "off";
      this.dictationNote = "The mic is blocked or unavailable.";
      return;
    }
    if (this.dictation !== "opening" || !this.recorder.active) return;
    this.dictation = "listening";
    // Same cap as the owl: 30 s of audio is about 1 MB to upload.
    this.takeTimer = setTimeout(() => void this.finishDictation(), MAX_TAKE_MS);
  }

  private async finishDictation(): Promise<void> {
    if (this.takeTimer) clearTimeout(this.takeTimer);
    this.takeTimer = null;
    this.dictation = "writing";
    try {
      const take = await this.recorder.stop();
      if (this.dictation !== "writing") return;
      if (take && "silent" in take) { this.dictationNote = silenceNote(take.mic); return; }
      const heard = take ? await transcribe(take.wav) : "";
      if (this.dictation !== "writing") return;
      if (!heard) { this.dictationNote = "Didn't catch that. Try again."; return; }
      this.insertText(heard);
    } catch {
      this.dictationNote = "Couldn't write that down. Try again.";
    } finally {
      if (this.dictation === "writing") this.dictation = "off";
    }
  }

  private async cancelDictation(): Promise<void> {
    if (this.takeTimer) clearTimeout(this.takeTimer);
    this.takeTimer = null;
    this.dictation = "off";
    await this.recorder.cancel();
  }

  /** Puts dictated words at the cursor (or the end), spaced from what's there. */
  private insertText(words: string): void {
    const ta = this.textarea;
    const text = this.text;
    const at = ta && document.activeElement === ta ? ta.selectionStart : text.length;
    const end = ta && document.activeElement === ta ? ta.selectionEnd : text.length;
    const before = text.slice(0, at), after = text.slice(end);
    const lead = before && !/\s$/.test(before) ? " " : "";
    const trail = after && !/^\s/.test(after) ? " " : "";
    this.text = before + lead + words + trail + after;
    const caret = (before + lead + words).length;
    void this.updateComplete.then(() => {
      if (!this.textarea) return;
      this.textarea.focus();
      this.textarea.setSelectionRange(caret, caret);
      this.textarea.style.height = "auto";
      this.textarea.style.height = `${Math.min(this.textarea.scrollHeight, 240)}px`;
      this.textarea.style.overflowY = this.textarea.scrollHeight > 240 ? "auto" : "hidden";
    });
  }

  private dictationPlaceholder(): string {
    if (this.dictation === "opening") return "Opening the mic…";
    if (this.dictation === "listening") {
      return matchMedia("(pointer: coarse)").matches ? "Listening… tap mic to finish" : "Listening… Esc to cancel";
    }
    if (this.dictation === "writing") return "Writing it down…";
    const group = openGroup(manaStore.getState());
    return this.dictationNote || this.promptLabel || (group ? `Ask ${groupMembers(group).map((m) => m.name).join(" and ")}` : "Type / for commands");
  }

  /** Dictation's button: the mic beside send. Pressed again it finishes, like the shortcut. */
  private renderDictate() {
    // The website has no server behind it to write the words down.
    if (import.meta.env.VITE_DEMO) return nothing;
    const on = this.dictation === "opening" || this.dictation === "listening";
    const busy = this.dictation === "writing";
    const key = shortcutLabel(manaStore.getState().settings?.[SHORTCUT_SETTING] ?? DEFAULT_SHORTCUT);
    // mousedown is swallowed so the box keeps its cursor: the words go where he was typing.
    return html`
      <button
        type="button"
        data-dictate
        class="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg ${on ? "bg-accent/15 text-accent" : "text-ink/60 hover:text-ink hover:bg-hover"} ${busy ? "animate-pulse" : ""}"
        aria-label=${on ? "Finish dictating" : busy ? "Writing it down" : "Dictate"}
        aria-pressed=${on ? "true" : "false"}
        title=${on ? `Finish (${key})` : `Dictate (${key})`}
        ?disabled=${busy}
        @mousedown=${(e: MouseEvent) => e.preventDefault()}
        @click=${() => void (this.dictation === "opening" ? this.cancelDictation() : this.toggleDictation())}
      >
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/>
          <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
          <line x1="12" x2="12" y1="19" y2="22"/>
        </svg>
      </button>
    `;
  }

  // Auto-grow the textarea up to a 240px cap, then scroll inside it. Reset to
  // "auto" first so it can shrink back down when the user deletes a line.
  private onInput(e: Event): void {
    const ta = e.target as HTMLTextAreaElement;
    this.text = ta.value;
    this.dictationNote = "";
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 240)}px`;
    ta.style.overflowY = ta.scrollHeight > 240 ? "auto" : "hidden";
  }

  // ── send ────────────────────────────────────────────────────────────────
  private onKeyDown(e: KeyboardEvent): void {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void this.send();
    }
  }

  // ── slash commands ──────────────────────────────────────────────────────
  /** Returns true if the text was handled as a slash command. */
  private async handleSlash(text: string): Promise<boolean> {
    const [cmd, ...rest] = text.slice(1).trim().split(/\s+/);
    const arg = rest.join(" ").trim();
    const emit = (mentor: string) => {
      this.dispatchEvent(
        new CustomEvent("slash-message", {
          detail: { user: text, mentor },
          bubbles: true,
          composed: true,
        }),
      );
    };
    switch (cmd) {
      case "help":
      case "?":
        emit(SLASH_HELP);
        return true;
      case "clear":
      case "new":
        this.startNewChat();
        return true;
      case "group":
        if (!manaStore.getState().oneChat || import.meta.env.VITE_DEMO) return false;
        this.startNewChat();
        manaStore.getState().setFreshGroup(groupSettings({}));
        if (!arg) return true;
        this.text = arg; // the rest is the group's first message
        return false;
      case "stop":
      case "cancel": {
        const was = this.sending;
        await this.stop();
        if (!was) emit("Nothing was running.");
        return true;
      }
      case "mana":
      case "goals":
      case "grocery": {
        // Persona switch via fresh thread. With a message arg, we set the
        // composer text to the remainder and return false so send() picks
        // up where we left off — switch + first turn in one command.
        const personaKey: PersonaKey =
          cmd === "mana" ? "mana" :
          cmd === "grocery" ? "grocery-keeper" :
          "goals-advisor";
        try {
          await manaStore.getState().createThread({ kind: "chat", persona: personaKey });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          emit(`Couldn't switch to ${cmd}: ${msg}`);
          return true;
        }
        if (!arg) {
          emit(`Switched to a new ${PERSONA_LABELS[personaKey]} thread. Type a message to begin.`);
          return true;
        }
        // Send the remainder as the first turn — see the re-read in send().
        this.text = arg;
        return false;
      }
      case "model": {
        const alias = (arg || "").toLowerCase();
        // Short aliases → shared list. gpt and gpt-mini are older names, kept
        // so muscle memory still works.
        const aliasIds: Record<string, string> = {
          opus: "claude-opus-5-6",
          fable: "claude-fable-5-2",
          sonnet: "claude-sonnet-5-6",
          haiku: "claude-haiku-5-5",
          astra: "gpt-6.3-astra",
          sol: "gpt-6.2-sol",
          terra: "gpt-6.1-terra",
          luna: "gpt-6-luna",
          gpt: "gpt-6.2-sol",
          "gpt-mini": "gpt-6-luna",
        };
        const pickId = aliasIds[alias];
        const map: Record<string, { id: string; label: string }> = {};
        if (pickId) map[alias] = { id: pickId, label: findChatModel(pickId)?.label ?? pickId };
        const pick = map[alias];
        const runnable = new Set(availableChatModels().map((m) => m.id));
        if (!pick) {
          const aliases = Object.keys(aliasIds).filter((a) => !["gpt", "gpt-mini"].includes(a) && runnable.has(aliasIds[a]!));
          emit(`Usage: \`/model ${aliases.join("|")}\` (current: ${runningChatModel(manaStore.getState().settings["cockpit.mentor_model"])}).`);
          return true;
        }
        if (!runnable.has(pick.id)) {
          emit(whyModelCantRun(pick.id));
          return true;
        }
        await manaStore.getState().setSetting("cockpit.mentor_model", pick.id);
        emit(`Workshop model → **${pick.label}** (\`${pick.id}\`). Applies to your next message.`);
        return true;
      }
      default:
        return false;
    }
  }

  // Queue of messages typed while a previous send is still streaming.
  // We serialize at the client (one in-flight POST /api/chat at a time) so
  // Claude's --resume doesn't race with itself on the session file. Each
  // entry carries the id of its preview bubble in <chat-pane> so we can
  // graduate it into the live turn (and clear it on /stop).
  private queue: Array<{
    id: string;
    text: string;
    attachments: SendAttachment[];
    bubbleAttachments: Array<{ url: string }>;
    view: ViewContext | undefined;
    chat: AskedIn;
  }> = [];

  /** Force-stop the in-flight turn: drop any queued messages, abort the local
   *  stream, and tell the server to kill the running claude child. */
  private async stop(): Promise<void> {
    this.queue = [];
    this.dispatchEvent(new CustomEvent("queue-clear", { bubbles: true, composed: true }));
    this.abortController?.abort();
    const tid = this.turn ? this.turn.id : manaStore.getState().currentThreadId;
    if (tid != null) {
      try {
        await fetch("/api/chat/stop", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ threadId: tid }),
        });
      } catch { /* best effort */ }
    }
  }

  private async send(): Promise<void> {
    let text = this.text.trim();
    const ready = this.attachments.filter((a) => a.uploaded && a.path && a.url);
    if (!text && ready.length === 0) return;
    // Slash commands run client-side, don't hit the agent. A handler may
    // also REWRITE this.text and return false — that's the persona-switch
    // commands ("/mana fix this" → creates a Mana thread, then
    // sends "fix this" as the first turn through the normal pipeline).
    if (text.startsWith("/") && ready.length === 0) {
      const handled = await this.handleSlash(text);
      if (handled) {
        this.text = "";
        if (this.textarea) this.textarea.style.height = "auto";
        void this.updateComplete.then(() => this.textarea?.focus());
        return;
      }
      text = this.text.trim();
      if (!text && ready.length === 0) return;
    }
    this.quotePrevThread = null;
    this.pendingTopic = null;
    if (this.quote?.topic && text && !manaStore.getState().oneChat) {
      const tid = manaStore.getState().currentThreadId;
      if (tid == null) this.pendingTopic = this.quote.topic;
      else if (!chatTopic(tid)) setChatTopic(tid, this.quote.topic);
    }
    // Where he is as he writes it: a queued message keeps the screen it was about.
    const open = manaStore.getState().viewContext;
    let view = open ?? undefined;
    if (this.quote && text) {
      const q = this.quote;
      text = `Selected in ${q.from}:\n${q.text.split("\n").map((l) => `> ${l}`).join("\n")}\n\n${text}`;
      if (open && q.around) view = { ...open, summary: `${open.summary.slice(0, 90)} · What he selected sits in: "${q.around}"` };
    }
    const payloadAttachments: SendAttachment[] = ready.map((a) => ({
      path: a.path as string,
      url: a.url as string,
      ephemeral: !!a.ephemeral,
    }));
    // Non-ephemeral attachments are echoed back in the user bubble.
    const bubbleAttachments = ready
      .filter((a) => !a.ephemeral)
      .map((a) => ({ url: a.url as string }));

    // Clear the input the instant we accept the message so the composer feels
    // responsive even when the previous turn is still streaming.
    this.text = "";
    if (this.textarea) this.textarea.style.height = "auto";
    this.attachments = [];
    this.dropQuote();

    // A turn is already in flight. Show this message immediately as a queued
    // preview bubble and fire it when the current turn finishes. Showing it
    // instantly is the whole point — otherwise the user thinks nothing
    // happened, hits Enter again, and we double-send.
    const now = manaStore.getState();
    const chat: AskedIn = { key: chatKey(now), id: now.currentThreadId, fresh: now.freshChat, group: openGroup(now) };
    if (this.sending) {
      const qid = uid();
      this.queue.push({ id: qid, text, attachments: payloadAttachments, bubbleAttachments, view, chat });
      this.dispatchEvent(
        new CustomEvent("queue-add", {
          detail: { id: qid, text, attachments: bubbleAttachments },
          bubbles: true,
          composed: true,
        }),
      );
      return;
    }

    this.sending = true;
    try {
      await this.runTurn(text, payloadAttachments, bubbleAttachments, view, chat);
      await this.drain();
    } finally {
      this.sending = false;
      void this.updateComplete.then(() => this.textarea?.focus());
    }
  }

  /** Sends what he queued while an answer was streaming. Each queued item already has a preview bubble; it becomes a
   *  live turn. */
  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) break;
      this.dispatchEvent(
        new CustomEvent("queue-remove", {
          detail: { id: next.id },
          bubbles: true,
          composed: true,
        }),
      );
      await this.runTurn(next.text, next.attachments, next.bubbleAttachments, next.view, next.chat);
    }
  }

  /** Runs one chat turn end to end: optimistic bubbles → SSE stream → refetch.
   *  Serialized by send() so only one POST /api/chat is in flight at a time
   *  (Claude's --resume can't race with itself on the session file). */
  private async runTurn(
    text: string,
    payloadAttachments: SendAttachment[],
    bubbleAttachments: Array<{ url: string }>,
    view: ViewContext | undefined,
    chat: AskedIn,
    reply = false,
  ): Promise<void> {
    const store = manaStore.getState();
    const threadId = chat.id;
    this.turn = { chat: chat.key, id: threadId };

    // Live mentor bubble: dispatch `user-send` so <chat-pane> appends the
    // optimistic user row + a streaming mentor row, handing back an append
    // handle so we can push text deltas into it.
    const liveDetail: { append?: (chunk: string, by?: GroupSide) => void; fail?: (problem: string, by: GroupSide) => void; finalize?: () => void } = {};
    // In a group chat each of the two has a bubble of its own.
    const members = chat.group ? groupMembers(chat.group) : [];
    const speakers = (reply ? members : addressed(text, members)).map(({ side, name }) => ({ side, name }));
    // A message that waited, in a chat he has since left, is answered there without showing here.
    if (chatKey(store) === chat.key) {
      this.dispatchEvent(
        new CustomEvent("user-send", {
          detail: { text, attachments: bubbleAttachments, liveDetail, speakers, reply },
          bubbles: true,
          composed: true,
        }),
      );
    }

    let gotText = false;
    try {
      let assignedThreadId = threadId;
      // First send into a brand-new thread carries persona so the server can
      // bind the thread at creation. On existing threads the server ignores
      // the field and uses the stored persona.
      const persona = threadId == null ? activePersona(store) : undefined;
      this.abortController = new AbortController();
      for await (const ev of streamChat({
        threadId,
        message: text,
        attachments: payloadAttachments,
        persona,
        fresh: threadId == null && chat.fresh,
        group: threadId == null ? chat.group ?? undefined : undefined,
        reply,
        view,
        signal: this.abortController.signal,
      })) {
        switch (ev.type) {
          case "thread":
            assignedThreadId = ev.threadId;
            if (threadId == null && this.pendingTopic) { setChatTopic(ev.threadId, this.pendingTopic); this.pendingTopic = null; }
            // A brand-new chat gets its id now and is selected after the
            // stream. What he already asked there next follows it.
            this.turn = { chat: chat.key, id: ev.threadId };
            for (const q of this.queue) if (q.chat.key === chat.key) q.chat = { ...q.chat, key: ev.threadId, id: ev.threadId, fresh: false };
            break;
          case "text":
            gotText = true;
            liveDetail.append?.(ev.text, ev.by);
            break;
          case "ops":
            this.dispatchOps(ev.action);
            break;
          case "error":
            gotText = true;
            if (ev.by) liveDetail.fail?.(ev.error, ev.by);
            else liveDetail.append?.(`\n\n_error: ${ev.error}_`);
            break;
          case "done": {
            // Only count it if the user is still on this chat; otherwise the
            // number would land in whatever thread they switched to.
            const cur = chatKey(manaStore.getState());
            if (chat.group || (cur !== chat.key && cur !== assignedThreadId)) break;
            this.turnsCompleted += 1;
            this.usage = [...this.usage, {
              turn: this.turnsCompleted,
              model: this.model,
              context: ev.contextTokens ?? null,
              start: ev.startTokens ?? null,
              window: ev.contextWindow ?? null,
              out: ev.tokensOut ?? null,
            }];
            break;
          }
        }
      }
      // A turn that streamed no text (swallowed error, ops-only reply) would
      // otherwise leave the thinking dots spinning forever. Resolve it.
      if (!gotText) liveDetail.append?.("_(done)_");
      liveDetail.finalize?.();
      // Refresh thread list + messages so the persisted server state replaces
      // our optimistic bubbles. selectThread also pulls messages.
      await manaStore.getState().loadThreads({ changed: true });
      // Only snap the view to the streamed thread if the user hasn't navigated
      // away mid-stream. Otherwise a slow reply yanks them back from whatever
      // tab/thread they switched to — the "I switched to Grocery but I'm still
      // talking to the Goals agent" bug. The reply is persisted; they'll see it
      // when they return to that thread.
      const nowCurrent = chatKey(manaStore.getState());
      const userStillHere = nowCurrent === chat.key || nowCurrent === assignedThreadId;
      if (assignedThreadId != null && userStillHere) {
        // keep: swap in the saved messages in one step; clearing first made
        // the finished reply blink out and back in.
        await manaStore.getState().selectThread(assignedThreadId, { keep: true });
      }
    } catch (e) {
      // /stop aborts the fetch — that's expected, not an error to surface.
      if ((e as Error)?.name === "AbortError") {
        liveDetail.append?.(`\n\n_stopped_`);
      } else {
        // eslint-disable-next-line no-console
        console.warn("[composer] send failed", e);
        liveDetail.append?.(`\n\n_error: ${(e as Error).message}_`);
      }
      liveDetail.finalize?.();
    } finally {
      this.abortController = undefined;
      this.turn = null;
    }
  }

  private dispatchOps(action: OpsAction): void {
    document.dispatchEvent(
      new CustomEvent("ops-event", { detail: action, bubbles: true, composed: true }),
    );
  }

  // Compact always-on pill: which model is answering + how much context the
  // last turn actually loaded. Tokens are exact (API usage); "—" until the
  // first turn returns, since no real count exists before the first call.
  private renderUsagePill() {
    const group = openGroup(manaStore.getState());
    if (group) {
      return html`<button type="button" class="shrink-0 flex items-center h-7 px-1 rounded-full text-xs font-medium text-ink"
        title="Who's in this chat" @click=${() => { this.showUsage = !this.showUsage; }}>${groupMembers(group).map((m) => m.name).join(" · ")}</button>`;
    }
    const short = findChatModel(this.model)?.short ?? this.model;
    const ctx = this.contextNow();
    const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
    const ctxLabel = ctx ? fmt(ctx) : "—";
    // Progress ring — fills as the context window fills. Blue → amber → red.
    const limit = this.contextLimit();
    const pct = ctx ? Math.min(100, (ctx / limit) * 100) : 0;
    const r = 6;
    const circ = 2 * Math.PI * r;
    const dash = (pct / 100) * circ;
    const arc = pct > 80 ? "#f87171" : pct > 50 ? "#fbbf24" : "var(--accent, #3b82f6)";
    return html`
      <button
        type="button"
        class="shrink-0 flex items-center gap-1.5 h-7 px-1 rounded-full text-xs text-muted hover:text-ink transition-colors"
        title="Model & context usage"
        @click=${() => { this.showUsage = !this.showUsage; }}
      >
        <span class="font-medium text-ink">${short}</span>
        <span class="text-line">·</span>
        <svg width="16" height="16" viewBox="0 0 16 16" class="shrink-0 -rotate-90" aria-hidden="true">
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="2.5" class="text-line" />
          <circle
            cx="8" cy="8" r="6" fill="none" stroke=${arc} stroke-width="2.5" stroke-linecap="round"
            stroke-dasharray="${dash} ${circ}"
            style="transition: stroke-dasharray .3s"
          />
        </svg>
        <span>${ctxLabel}</span>
      </button>
    `;
  }

  // What the window holds after the last turn: that turn's final call.
  private contextNow(): number {
    return this.usage[this.usage.length - 1]?.context ?? 0;
  }

  // The window the CLI reported for the current model, else the known value
  // for that model. A reading from a turn on a different model doesn't apply.
  private contextLimit(): number {
    for (let i = this.usage.length - 1; i >= 0; i--) {
      const u = this.usage[i];
      if (u && u.model === this.model && u.window) return u.window;
    }
    return contextWindowFor(this.model);
  }

  private async onModelChange(id: string): Promise<void> {
    this.model = id; // optimistic; the store subscribe will confirm
    await manaStore.getState().setSetting("cockpit.mentor_model", id);
  }

  /** In a group chat the panel is for its GPT model alone. */
  private renderGroupPanel(group: GroupSettings) {
    const pick = (gpt: string): void => {
      this.showUsage = false;
      const s = manaStore.getState();
      if (s.currentThreadId == null) s.setFreshGroup({ ...group, gpt });
      else void s.setGroupGpt(s.currentThreadId, gpt).catch((e) => { console.warn("[chat] the group's model wasn't saved", e); });
    };
    return html`
      <div class="fixed inset-0 z-40" @click=${() => { this.showUsage = false; }}></div>
      <div class="absolute bottom-full right-0 mb-2 z-50 w-64 rounded-xl border border-line bg-surface shadow-xl p-4 text-sm">
        <div class="mb-2 font-semibold text-ink">Next to ${groupMembers(group)[0]!.name}</div>
        <div class="-mx-2 flex flex-col" role="group" aria-label="GPT model">
          ${GROUP_GPTS.map((id) => html`<button type="button" aria-pressed=${id === group.gpt ? "true" : "false"}
            class="flex items-center justify-between rounded-md px-2 py-1.5 text-left text-ink hover:bg-hover ${id === group.gpt ? "font-medium" : ""}"
            @click=${() => pick(id)}><span>${memberName(id)}</span><span class="text-xs text-muted">${id === GROUP_GPTS[0] ? "deepest" : "faster"}</span></button>`)}
        </div>
      </div>`;
  }

  // ── usage modal ─────────────────────────────────────────────────────────
  private renderUsageModal() {
    if (!this.showUsage) return null;
    const group = openGroup(manaStore.getState());
    if (group) return this.renderGroupPanel(group);
    const hasData = this.usage.some(t => t.context != null);
    const contextNow = this.contextNow();
    // The first call of the first turn: system prompt + thread history + the
    // opening message, before any tool output or back-and-forth grew it.
    const loadedAtStart = this.usage[0]?.start ?? 0;
    const limit = this.contextLimit();
    const pct = contextNow ? Math.min(100, Math.round((contextNow / limit) * 100)) : 0;
    const fmt = (n: number) => n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

    return html`
      <!-- click-away backdrop -->
      <div
        class="fixed inset-0 z-40"
        @click=${() => { this.showUsage = false; }}
      ></div>
      <!-- panel anchored above the pill, like a dropdown -->
      <div class="absolute bottom-full right-0 mb-2 z-50 w-72 max-h-[70vh] overflow-y-auto rounded-xl border border-line bg-surface shadow-xl p-4 text-sm">
          <div class="flex items-center justify-between mb-3">
            <span class="font-semibold text-ink">Model</span>
            <button
              class="text-muted hover:text-ink"
              @click=${() => { this.showUsage = false; }}
            >✕</button>
          </div>

          <!-- model picker: every model in view as the panel opens, so a pick is one click -->
          <div class="mb-3 -mx-2 flex flex-col" role="group" aria-label="Model">
            ${chatModelOptions(this.model).map((m) => {
              const on = m.id === this.model;
              return html`
                <button
                  type="button"
                  aria-pressed=${on ? "true" : "false"}
                  class="flex items-center justify-between rounded-md px-2 py-1.5 text-left text-sm text-ink hover:bg-hover ${on ? "font-medium" : ""}"
                  @click=${() => { this.showUsage = false; if (!on) void this.onModelChange(m.id); }}
                >
                  <span>${m.label}</span>
                  ${on ? html`<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="shrink-0 text-accent" aria-hidden="true"><polyline points="5 12.5 10 17.5 19 7"/></svg>` : nothing}
                </button>
              `;
            })}
          </div>

          ${hasData ? html`
            <!-- context bar -->
            <div class="mb-3">
              <div class="flex justify-between text-xs text-muted mb-1">
                <span>Context window</span>
                <span>${fmt(contextNow)} / ${fmt(limit)} (${pct}%)</span>
              </div>
              <div class="h-2 rounded-full bg-line overflow-hidden">
                <div
                  class="h-full rounded-full transition-all ${pct > 80 ? 'bg-red-400' : pct > 50 ? 'bg-amber-400' : 'bg-accent'}"
                  style="width: ${pct}%"
                ></div>
              </div>
            </div>

            <!-- baseline stat -->
            <div class="rounded-lg bg-subtle p-2.5 mb-3">
              <div class="text-xs text-muted mb-0.5">Loaded this chat</div>
              <div class="font-semibold text-ink">${loadedAtStart ? fmt(loadedAtStart) : '—'}</div>
              <div class="text-[10px] text-muted mt-0.5">system + history at start</div>
            </div>

            <!-- per-turn list -->
            ${this.usage.length > 1 ? html`
              <div class="text-xs text-muted mb-1.5">Context growth per turn</div>
              <div class="flex flex-col gap-1 max-h-36 overflow-y-auto">
                ${this.usage.map(t => {
                  const tCtx = t.context ?? 0;
                  const maxCtx = this.usage.reduce((m, u) => Math.max(m, u.context ?? 0), 1);
                  return html`
                  <div class="flex items-center gap-2 text-xs">
                    <span class="text-muted w-10">T${t.turn}</span>
                    <div class="flex-1 h-1.5 rounded-full bg-line overflow-hidden">
                      <div class="h-full rounded-full bg-accent/60" style="width: ${Math.min(100, Math.round((tCtx / maxCtx) * 100))}%"></div>
                    </div>
                    <span class="text-ink w-10 text-right">${tCtx ? fmt(tCtx) : '—'}</span>
                  </div>
                `;})}
              </div>
            ` : null}
          ` : html`
            <p class="text-xs text-muted text-center py-3">
              Token data not available for this session.<br>
              <span class="text-[11px]">${this.turnsCompleted} turn${this.turnsCompleted !== 1 ? 's' : ''} completed.</span>
            </p>
          `}
      </div>
    `;
  }

  // ── render ──────────────────────────────────────────────────────────────
  override render() {
    return html`
      <!-- Same centered column as the messages (chat-column), so the input
           lines up with the text above it on a wide window. -->
      <div class="chat-column">
      <attachment-tray
        .items=${this.attachments}
        @remove=${(e: CustomEvent<{ localId: string }>) => this.onTrayRemove(e)}
      ></attachment-tray>

      <form
        class="relative flex flex-col gap-1.5"
        @submit=${(e: Event) => {
          e.preventDefault();
          void this.send();
        }}
        @dragover=${this.onDragOver}
        @drop=${(e: DragEvent) => void this.onDrop(e)}
      >
        <!-- The quote floats over the bottom of the chat instead of pushing
             the box up, so selecting text never shifts the page. -->
        ${this.quote ? html`
          <div class="absolute bottom-full left-0 right-0 mb-2 z-10 flex items-start gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-sm text-muted shadow-[0_4px_14px_rgba(0,0,0,0.08)]">
            <div class="flex-1 min-w-0">
              <div class="mb-0.5 text-[10px] font-semibold not-italic uppercase tracking-wide text-accent">${this.quote.from}</div>
              <p class="line-clamp-2 italic" title=${this.quote.text}>“${this.quote.text}”</p>
              ${this.quotePrevThread != null && manaStore.getState().currentThreadId == null ? html`
                <button type="button" class="mt-1 text-xs not-italic text-muted hover:text-ink hover:underline underline-offset-2"
                  @click=${this.continuePrevious}>New chat · continue the previous one instead</button>` : nothing}
            </div>
            <button type="button" class="shrink-0 w-6 h-6 -mr-1 flex items-center justify-center rounded-md hover:bg-hover hover:text-ink"
              aria-label="Don't include the highlighted text" @click=${() => { this.dropQuote(); this.quotePrevThread = null; }}>×</button>
          </div>
` : nothing}
        <!-- input box: textarea + dictate and send, inside the border
             (they are part of prompting, so they stay in the field) -->
        <div class="chat-composer-box flex items-end gap-2 rounded-2xl border ${this.dictation === "listening" ? "border-accent" : "border-line"} bg-surface pl-4 pr-2.5 py-2.5 transition-colors focus-within:border-muted/60">
          <textarea
            data-composer-input
            rows="1"
            aria-label=${this.promptLabel || "Message Mana"}
            placeholder=${this.dictationPlaceholder()}
            class="flex-1 resize-none bg-transparent text-ink text-base leading-[1.5] px-1 py-1 border-0 focus:outline-none max-h-60 overflow-hidden"
            .value=${this.text}
            @input=${this.onInput}
            @keydown=${this.onKeyDown}
            @paste=${(e: ClipboardEvent) => void this.onPaste(e)}
            @focus=${(e: FocusEvent) => { this.inputFocused = true; this.onFocusIn(e.relatedTarget); }}
            @blur=${() => { this.inputFocused = false; }}
          ></textarea>

          <div class="shrink-0 flex items-center gap-0.5">
          ${this.renderDictate()}
          ${this.text.trim() || this.sending
            ? html`
                <button
                  type="submit"
                  class="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg text-ink/60 hover:text-ink hover:bg-hover"
                  title=${this.sending ? "Queue (in-flight reply still streaming)" : "Send"}
                >
                  ${this.sending
                    ? html`<span class="block w-3 h-3 rounded-sm bg-muted"></span>`
                    : html`
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <polyline points="9 10 4 15 9 20"/>
                        <path d="M20 4v7a4 4 0 0 1-4 4H4"/>
                      </svg>
                    `}
                </button>
              `
            : nothing}
          </div>
        </div>

        <!-- model+context pill, outside the input border, bottom-right.
             relative so the usage panel anchors directly above it. Hidden on
             mobile while typing — the keyboard already eats the screen and
             this line just adds noise. Always visible on desktop (lg+), and in
             the phone's chat, where it holds the way to the apps. -->
        <div
          class="relative ${this.inputFocused && !this.tools ? "hidden lg:flex" : "flex"} items-center justify-end px-1"
        >
          ${this.tools ? html`<a href="#/tools" class="mana-chat-tools" @click=${() => this.dispatchEvent(new CustomEvent("chat-tools", { bubbles: true }))}>
            <sc-icon name="lucide-layout-grid"></sc-icon>Tools</a>` : nothing}
          ${this.renderUsageModal()}
          ${this.renderUsagePill()}
        </div>
      </form>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "chat-composer": ChatComposer;
  }
}
