// WhatsApp (owner only; public Mana shows a made-up one), laid out like WhatsApp: the chats the watcher reads on the
// left with their last message, and the right pane: the selected chat on the chat paper with what Mana did about each
// message, or Settings, or Add chat. The list is the nav. Under its title a red line says what's wrong with the
// watcher, only while it lasts. The Settings gear by the title puts a Dashboard row above the chats and turns a chat's
// row into that chat's settings (its name and project, nothing about its messages); the gear again, or Back to chat,
// returns to the chat (whatsapp-view.ts has the rules). Narrow, one pane at a time, each with its way back.
//
// Live parts come from the watcher while the page is open and the tab visible: its status every 5 s (about a
// kilobyte); the chat list, and the open chat, again when the status says something moved (a read with news, a
// triage, a draft, a transcript), and the list at least every minute. The chats' settings come from the watcher's
// folder on the Pro (dashboard/src/lib/whatsapp.ts), so the chats show while the watcher is down. On public Mana
// every action answers { demo: true } and only says so.

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { TailwindElement } from "@/base/tailwind-element";
import type { ChatPane } from "@/components/chat/chat-pane";
import { SITE } from "@/lib/site";
import { onScreenName, sayOnScreen } from "@/store/on-screen";
import "@/components/ui/sc-icon";
import "./chat-ui.css";
import "./whatsapp.css";
import "./whatsapp-conversation";
import "./whatsapp-chat-settings";
import "./whatsapp-watcher-panel";
import "./whatsapp-add";
import { chatType, waTitle } from "@shared/lib/whatsapp-model";
import { PUBLIC_OWNER_CHAT, requestedAccount, requestedChat, requestedDashboard } from "@/lib/tool-routes";
import {
  ask, currentAccount, duration, listTime, readProblem, setAccount, standingError, stateOf, unreadOf,
  type Account, type ChatIdentity, type ChatList, type ChatLists, type ChatsFile, type DraftStatus, type ListChat, type WatchedChat, type WatcherStatus,
} from "./whatsapp-api";
import { chatAvatar, paneHead, seg, type PaneNav } from "./whatsapp-ui";
import {
  back, backToChat, chatSelected, chatSettings, messagesShown, openAdd, openSettings, pickChat, pickWatcher, removed, renamed,
  startView, toggleSettings, watcherSelected, type View,
} from "./whatsapp-view";

const POLL_MS = 5_000;
const LIST_MS = 60_000;
const OPEN_KEY = "mana.whatsapp.open";
const ACCOUNT_KEY = "mana.whatsapp.account";
const openKey = (): string => (currentAccount() === "mana" ? `${OPEN_KEY}.mana` : OPEN_KEY);
const MANA_OWL = import.meta.env.BASE_URL + "office-avatars/mana-owl.webp";

interface Toast { text: string; tone?: "info" | "error" }

/** A send-only chat's last draft, in a word. */
const DRAFT_WORD: Record<DraftStatus, string> = {
  pending: "To send", approved: "Sending", sent: "You", failed: "Not sent", refused: "Refused", rejected: "Skipped", expired: "Expired",
};

/** What in the status means the chats moved: a read with news, a triage, a draft decided or sent, a transcript, a
 *  chat that opened or didn't. Listening's own heartbeat (lastChange) isn't in it: the read it starts is. */
function movedSig(s: WatcherStatus | null): string {
  if (!s) return "";
  const chats = Object.entries(s.groups ?? {})
    .map(([n, c]) => [n, c.lastNew, c.lastRead, c.lastTriage, c.messages, c.waiting, c.result, c.failing?.count ?? 0].join("~"));
  return [chats.join("|"), JSON.stringify(s.drafts ?? null), s.transcribing ? 1 : 0].join("#");
}

const SIDE_BUTTON = "shrink-0 w-8 h-8 grid place-items-center rounded-full text-ink-2 cursor-pointer transition-colors duration-[120ms] hover:bg-hover hover:text-ink aria-pressed:bg-active aria-pressed:text-ink";

/** What's wrong with the watcher now, for the red line beneath the toolbar: a short reason, and the longer one on hover.
 *  Nothing while it works, starts, or can't be asked for a moment (a blip on the road, a restart). */
function watcherProblem(s: WatcherStatus | null, error: string): { label: string; detail: string } | null {
  const st = stateOf(s, error);
  if (st.tone !== "bad") return null;
  const why = error || standingError(s)?.message || (s?.state === "linked" ? s.listenProblem : null) || st.label;
  return { label: st.label, detail: why.charAt(0).toUpperCase() + why.slice(1) };
}

/** Who a chat is: its entry in the settings first (the title only lives there), then what the watcher's list says. */
function known(e: { title?: string; jid?: string; phone?: string }, row: ChatIdentity | null): Required<ChatIdentity> {
  const jid = e.jid ?? row?.jid ?? null;
  return { title: e.title ?? null, jid, phone: e.phone ?? row?.phone ?? null, type: chatType({ jid }) ?? row?.type ?? null };
}

function sessionGet(key: string): string {
  try { return sessionStorage.getItem(key) ?? ""; } catch { return ""; }
}
function sessionSet(key: string, value: string): void {
  try { if (value) sessionStorage.setItem(key, value); else sessionStorage.removeItem(key); } catch { /* private mode */ }
}

@customElement("whatsapp-section")
export class WhatsappSection extends TailwindElement {
  @property({ type: Boolean }) assistant = false;
  /** Mana's chat is in a window beside this page, so the list has no Mana row; it brings that window forward instead. */
  @property({ type: Boolean }) aside = false;
  @state() private assistantOpen = false;
  /** Whose WhatsApp is shown, the owner's or Mana's own; the switch shows once Mana's is set up (accounts). */
  @state() private account: Account = "owner";
  @state() private accounts: { owner: string } | null = null;
  @state() private status: WatcherStatus | null = null;
  @state() private statusError = "";
  @state() private file: ChatsFile | null = null;
  @state() private fileError = "";
  @state() private list: ChatList | null = null;
  @state() private listError = "";
  @state() private chatFilter = "";
  @state() private view: View = startView("");
  /** Bumped when the status says something moved: the open chat reads its messages again. */
  @state() private tick = 0;
  @state() private toastMsg: Toast | null = null;
  // The first answers paint together (or after 3 s, whichever comes first), so the list doesn't jump.
  @state() private ready = false;
  private pollTimer?: ReturnType<typeof setInterval>;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private refreshing = false;
  private sig = "";
  private names = "";
  private listAt = 0;
  private listRequest = 0;
  private onVisible = (): void => { if (document.visibilityState === "visible") void this.refresh(true); };

  override connectedCallback(): void {
    super.connectedCallback();
    // A link back to a chat (a week task's, a plan note's, Telegram's Open in Mana) opens on it; else the chat open
    // last in this tab. A link to the Dashboard (Telegram's, when the watcher needs the owner) opens Settings on it.
    const asked = this.asked();
    // A link says whose chat it means, the owner's unless it names Mana's account; without one, the account open last.
    this.useAccount(asked.account ?? (sessionGet(ACCOUNT_KEY) === "mana" ? "mana" : "owner"));
    this.view = startView(asked.chat ?? sessionGet(openKey()));
    if (asked.chat) sessionSet(openKey(), asked.chat);
    if (asked.dashboard) this.view = pickWatcher(this.view);
    window.addEventListener("hashchange", this.onHash);
    void this.start();
    this.pollTimer = setInterval(() => { if (document.visibilityState === "visible") void this.refresh(); }, POLL_MS);
    document.addEventListener("visibilitychange", this.onVisible);
  }

  private async start(): Promise<void> {
    const of = this.account;
    const first = Promise.allSettled([this.loadStatus(), this.loadFile(), this.loadList()]).then(() => {
      if (of !== this.account) return;
      this.sig = movedSig(this.status);
      this.names = this.chatNames();
    });
    await Promise.race([first, new Promise((r) => setTimeout(r, 3000))]);
    if (of === this.account) this.ready = true;
  }

  private useAccount(next: Account): void {
    this.account = next;
    setAccount(next);
    sessionSet(ACCOUNT_KEY, next === "mana" ? next : "");
  }

  /** The other account: its chats from scratch, opened where they were left. Answers still on their way for the one
   *  before are dropped (each read checks the account it asked for). */
  private switchAccount(next: Account, view?: View): void {
    if (next === this.account) { if (view) this.go(view); return; }
    this.useAccount(next);
    this.status = null;
    this.statusError = "";
    this.file = null;
    this.fileError = "";
    this.list = null;
    this.listError = "";
    this.chatFilter = "";
    this.sig = "";
    this.names = "";
    this.ready = false;
    this.go(view ?? (this.view.mode === "settings" ? pickWatcher(startView("")) : startView(sessionGet(openKey()))));
    void this.start();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("hashchange", this.onHash);
    clearInterval(this.pollTimer);
    clearTimeout(this.toastTimer);
    document.removeEventListener("visibilitychange", this.onVisible);
  }

  // ── reading ────────────────────────────────────────────────────────────────────────────────────────────────

  /** The status; then the list and the open chat when it moved (or the watcher came back), the list at least every
   *  LIST_MS, and the settings when the watcher's chats changed. One at a time: on a slow evening an answer can take
   *  longer than POLL_MS, and requests mustn't pile up. */
  private async refresh(all = false): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      const wasDown = !this.status;
      await this.loadStatus();
      const sig = movedSig(this.status);
      const names = this.chatNames();
      const moved = (this.sig !== "" || wasDown) && sig !== this.sig && !!this.status;
      this.sig = sig;
      if (names !== this.names && this.status) { this.names = names; void this.loadFile(); }
      if (moved || all) { this.tick++; await this.loadList(); }
      else if (Date.now() - this.listAt >= LIST_MS) await this.loadList();
    } finally {
      this.refreshing = false;
    }
  }

  private chatNames(): string {
    return Object.keys(this.status?.groups ?? {}).sort().join("|");
  }

  private async loadStatus(): Promise<void> {
    const of = this.account;
    const a = await ask<WatcherStatus>("GET", "/api/whatsapp/status");
    if (of !== this.account) return;
    if (!a.ok || !a.data) { this.status = null; this.statusError = a.error; return; }
    this.status = a.data;
    this.statusError = "";
  }

  private async loadFile(): Promise<void> {
    const of = this.account;
    const a = await ask<ChatsFile>("GET", "/api/whatsapp/groups");
    if (of !== this.account) return;
    if (!a.ok || !a.data) { this.fileError = a.error; return; }
    this.accounts = a.data.accounts ?? null;
    if (!this.accounts && this.account === "mana") return this.switchAccount("owner");
    this.file = {
      ...a.data, groups: Array.isArray(a.data.groups) ? a.data.groups : [], sendTo: Array.isArray(a.data.sendTo) ? a.data.sendTo : [], memory: a.data.memory ?? {},
    };
    this.fileError = "";
  }

  private async loadList(): Promise<void> {
    const request = ++this.listRequest;
    this.listAt = Date.now();
    const of = this.account;
    const a = await ask<ChatList>("GET", "/api/whatsapp/w/chats");
    if (request !== this.listRequest || of !== this.account) return;
    // The last list stays: previews a minute old beat an empty list.
    if (!a.ok || !a.data) { this.listError = a.error; return; }
    this.list = { chats: Array.isArray(a.data.chats) ? a.data.chats : [], sendOnly: Array.isArray(a.data.sendOnly) ? a.data.sendOnly : [] };
    this.listError = "";
  }

  // ── the chats ──────────────────────────────────────────────────────────────────────────────────────────────

  /** The watched chats: the settings' list (it shows while the watcher is down), in the watcher's order (newest
   *  activity first), with its previews and counts. A chat added a moment ago goes last until the watcher lists it.
   *  Who a chat is comes from the settings first, which are newer right after a change here; the watcher's list
   *  fills in an id or number it learned since the settings were read. */
  private watched(): ListChat[] {
    const live = this.list?.chats ?? [];
    const groups = this.file?.groups;
    if (!groups) return live;
    const byName = new Map(live.map((c) => [c.name, c]));
    const rank = new Map(live.map((c, i) => [c.name, i]));
    return groups
      .map((g, i) => {
        const row = byName.get(g.name) ?? { name: g.name, kind: "watched" as const, last: null, recent: [], pending: 0 };
        return {
          chat: { ...row, ...known(g, row), project: String(g.project ?? "") },
          rank: rank.get(g.name) ?? live.length + i,
        };
      })
      .sort((a, b) => a.rank - b.rank)
      .map((x) => x.chat);
  }

  /** The chats Mana only sends to: the watcher's list with the settings' sendTo laid over it, which is newer right
   *  after a change here. A chat taken out of sendTo stays only while it has something to show, as not in the list;
   *  one just added shows at once. While the watcher is down, the settings' sendTo alone. */
  private sendOnly(watched: ListChat[]): ListChat[] {
    const live = this.list?.sendOnly ?? [];
    const sendTo = this.file?.sendTo;
    if (!sendTo) return live;
    const byName = new Map(sendTo.map((c) => [c.name, c]));
    const rows = live.flatMap((row): ListChat[] => {
      const c = byName.get(row.name);
      if (!c) return row.last ? [{ ...row, allowed: false }] : [];
      return [{ ...row, allowed: true, ...known(c, row) }];
    });
    const shown = new Set([...watched, ...live].map((c) => c.name));
    const added = sendTo.filter((c) => !shown.has(c.name)).map((c): ListChat => ({
      name: c.name, kind: "send-only", allowed: true, last: null, pending: 0, ...known(c, null),
    }));
    return [...rows, ...added];
  }

  private config(name: string): WatchedChat | null {
    return this.file?.groups.find((g) => g.name === name) ?? null;
  }

  /** What Mana is told is open, so "this chat" means this one. */
  protected override updated(): void {
    const { mode, chat } = this.view;
    const open = !this.assistantOpen && mode !== "add" && chat && chat !== PUBLIC_OWNER_CHAT ? this.config(chat) ?? { name: chat, project: "" } : null;
    sayOnScreen("whatsapp", open
      ? `ManaMeet: the ${this.account === "mana" ? "chat on Mana's own WhatsApp" : "WhatsApp chat"} with ${onScreenName(open.name)}${open.project ? `, project ${onScreenName(open.project)}` : ""}${mode === "settings" ? " (its settings)" : ""}`
      : "ManaMeet: his WhatsApp chats, none open");
  }

  private go(next: View): void {
    this.assistantOpen = false;
    this.view = next;
    sessionSet(openKey(), next.chat);
  }

  async openAssistant(): Promise<void> {
    if (this.aside) { document.dispatchEvent(new CustomEvent("mana-reveal-chat")); return; }
    if (!this.assistant || this.assistantOpen) return;
    this.view = backToChat(this.view);
    this.assistantOpen = true;
    await this.updateComplete;
    const pane = this.querySelector<ChatPane>(".wa-assistant chat-pane");
    await pane?.updateComplete;
    pane?.scrollToBottom();
  }

  /** The chat the address names (#/app/whatsapp?chat=…) or the Dashboard (?view=dashboard), once: the address goes
   *  back to the page's own, so a reload opens the chat open last. */
  private asked(): { chat: string | null; dashboard: boolean; account: Account | null } {
    const account = requestedAccount(location.hash);
    const chat = requestedChat(location.hash);
    const dashboard = !chat && requestedDashboard(location.hash);
    if (chat || dashboard) history.replaceState(history.state, "", location.hash.replace(/\?.*$/, ""));
    return { chat, dashboard, account: chat || dashboard ? account : null };
  }

  private onHash = (): void => {
    const asked = this.asked();
    if (asked.chat) this.switchAccount(asked.account ?? "owner", pickChat({ ...this.view, mode: "chat" }, asked.chat));
    else if (asked.dashboard) this.switchAccount(asked.account ?? "owner", pickWatcher(this.view));
  };

  // ── telling ────────────────────────────────────────────────────────────────────────────────────────────────

  private toast(text: string, tone: Toast["tone"] = "info"): void {
    this.toastMsg = { text, tone };
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { this.toastMsg = null; }, 5000);
  }

  private onToast = (e: CustomEvent<Toast>): void => { e.stopPropagation(); this.toast(e.detail.text, e.detail.tone); };
  private onSaved = (e: CustomEvent<ChatLists>): void => {
    if (this.file) this.file = { ...this.file, ...e.detail };
  };
  private onAdded = (e: CustomEvent<{ name: string }>): void => {
    this.go(openSettings(this.view, e.detail.name));
    void this.loadList();
  };
  private onRemoved = (e: CustomEvent<{ name: string }>): void => {
    this.go(removed(this.view, e.detail.name));
    void this.loadList();
  };
  private onRenamed = (e: CustomEvent<{ from: string; to: string }>): void => {
    this.go(renamed(this.view, e.detail.from, e.detail.to));
    void this.loadList();
  };
  private onNav = (e: CustomEvent<{ to: PaneNav }>): void => {
    e.stopPropagation();
    this.go(e.detail.to === "back" ? back(this.view) : backToChat(this.view));
  };
  private onOpenSettings = (e: CustomEvent<{ name: string }>): void => { this.go(openSettings(this.view, e.detail.name)); };
  /** A group both accounts are in, opened from Mana's side: its settings in the owner's list. */
  private onOpenOwner = (e: CustomEvent<{ name: string }>): void => { this.switchAccount("owner", openSettings(this.view, e.detail.name)); };

  // ── drawing ────────────────────────────────────────────────────────────────────────────────────────────────

  private preview(c: ListChat) {
    const p = c.last;
    if (!p) return c.kind === "send-only" ? "" : this.status?.groups?.[c.name]?.lastRead ? "No recent messages" : "Not read yet";
    if (p.draft) return `${DRAFT_WORD[p.draft]}: ${p.text}`;
    const who = p.out ? (this.account === "mana" ? "Mana: " : "You: ") : p.sender && p.sender !== c.name ? `${p.sender}: ` : "";
    if (p.voice) {
      return html`${who}<sc-icon name="lucide-mic" class="wa-mini" aria-label="Voice note"></sc-icon> ${p.text || duration(p.voice.seconds) || "Voice note"}`;
    }
    return `${who}${p.text}`;
  }

  /** A chat's row. In Settings it opens the chat's settings, so it shows only who the chat is: its name, and under it
   *  Paused when the owner paused it, and its project when it has one. Otherwise its last message, time, and one
   *  count of new messages and drafts waiting. */
  private row(c: ListChat) {
    const v = this.view;
    const selected = !this.assistantOpen && chatSelected(v, c.name);
    if (v.mode === "settings") {
      // The settings first: right after Pause or Resume they're newer than the watcher's list.
      const paused = c.kind === "watched" && (this.config(c.name)?.paused ?? c.paused) === true;
      const under = [paused ? "Paused" : "", c.project ?? ""].filter(Boolean).join(" · ");
      return html`<li><button type="button" class="vci-thread ${selected ? "is-open" : ""}" aria-current=${selected ? "true" : "false"} @click=${() => this.go(pickChat(v, c.name))}>
        <span class="vci-thread-top"><span class="vci-name" title=${c.name}>${c.name}</span></span>
        ${under ? html`<span class="vci-thread-bottom"><span class="vci-preview" title=${under}>${under}</span></span>` : nothing}
      </button></li>`;
    }
    const unread = c.kind === "watched" && !messagesShown(v, c.name) ? unreadOf(c) : 0;
    // One number for all that waits for him, whoever it's from; pointing at it says what.
    const attention = [unread ? `${unread} new` : "", c.pending ? `${c.pending} waiting to send` : ""].filter(Boolean).join(", ");
    const title = waTitle({ name: c.name, title: this.config(c.name)?.title ?? c.title });
    const problem = c.kind === "watched" ? readProblem(this.status?.groups?.[c.name]?.result, title) || (c.failing ? "Filing fails" : "") : "";
    const when = c.last ? listTime(c.last.ts) : "";
    return html`<li><button type="button" class="vci-thread wa-thread ${selected ? "is-open" : ""}" aria-current=${selected ? "true" : "false"} @click=${() => this.go(pickChat(v, c.name))}>
      ${chatAvatar(c.name, c.avatar, c)}<span class="wa-thread-copy"><span class="vci-thread-top">
        <span class="vci-name" title=${c.name}>${c.name}</span>
        ${c.gate?.access === "held" || c.gate?.access === "ignored" ? html`<span class="wa-project">${c.gate.access === "held" ? "Suggest" : "Off"}</span>` : nothing}
        ${when ? html`<span class="vci-when">${when}</span>` : nothing}
      </span>
      <span class="vci-thread-bottom">
        ${problem ? html`<span class="vci-preview wa-flag" title=${problem}>${problem}</span>` : html`<span class="vci-preview">${this.preview(c)}</span>`}
        ${unread + c.pending ? html`<span class="vci-unread" title=${attention} aria-label=${attention}>${unread + c.pending}</span>` : nothing}
      </span></span>
    </button></li>`;
  }

  /** Settings' first row: the Dashboard, the watcher's overview, with how many drafts wait for the owner. Whether the
   *  watcher works is said once, under the title. */
  private dashboardRow() {
    const v = this.view;
    const waiting = this.status?.drafts?.pending ?? 0;
    const selected = watcherSelected(v);
    return html`<ul class="vci-list wa-watcher-row"><li><button type="button" class="vci-thread ${selected ? "is-open" : ""}" aria-current=${selected ? "true" : "false"}
      @click=${() => this.go(pickWatcher(v))}>
      <span class="vci-thread-top"><span class="vci-name"><sc-icon name="lucide-gauge" class="wa-mini wa-watcher-icon" aria-hidden="true"></sc-icon>Dashboard</span></span>
      <span class="vci-thread-bottom"><span class="vci-preview">${waiting > 0 ? `${waiting} waiting` : "Overview"}</span></span>
    </button></li></ul>`;
  }

  private renderSide(watched: ListChat[], sendOnly: ListChat[]) {
    const v = this.view;
    const settings = v.mode === "settings";
    const own = this.account === "mana";
    const query = settings ? "" : this.chatFilter.trim().toLocaleLowerCase();
    const pc = SITE?.publicChat;
    const showOwner = !!pc && !settings && pc.name.toLocaleLowerCase().includes(query);
    const showMana = this.assistant && !own && !settings && ["mana", "private assistant"].some((label) => label.includes(query));
    const ownerSelected = v.chat === PUBLIC_OWNER_CHAT;
    const matches = (chat: ListChat) => [chat.name, chat.title, chat.project, chat.phone]
      .some((value) => value?.toLocaleLowerCase().includes(query));
    const watchedRows = query ? watched.filter(matches) : watched;
    const sendOnlyRows = query ? sendOnly.filter(matches) : sendOnly;
    // Healthy says nothing. A problem shows from the first paint, with the list, and goes when it's over.
    const bad = watcherProblem(this.status, this.statusError);
    // The Dashboard says it in full, so this line stays quiet while it's open.
    const trouble = this.ready && !watcherSelected(v) ? bad : null;
    // The watcher being down is said once. Other problems reading the chats show separately.
    const problem = this.file?.problem || this.fileError || (bad && this.statusError ? "" : this.listError);
    return html`<div class="wa-side">
      ${this.accounts ? html`<div class="wa-accounts">${seg<Account>("Whose WhatsApp", [["owner", this.accounts.owner || "You"], ["mana", "Mana"]], this.account, (a) => this.switchAccount(a))}</div>` : nothing}
      <div class="wa-top">
        ${settings ? nothing : html`<label class="wa-search-box wa-filter">
          <sc-icon name="lucide-search" aria-hidden="true"></sc-icon>
          <input type="search" aria-label="Find a chat" placeholder="Find a chat" .value=${this.chatFilter}
            @input=${(event: InputEvent) => { this.chatFilter = (event.currentTarget as HTMLInputElement).value; }} />
        </label>`}
        <div class="wa-top-actions">
          ${settings || own ? nothing : html`<button type="button" class=${`${SIDE_BUTTON} wa-add`} aria-label="Add chat" title="Add chat"
            aria-pressed=${v.mode === "add" ? "true" : "false"} ?disabled=${!this.file}
            @click=${() => this.go(v.mode === "add" ? backToChat(v) : openAdd(v))}>
            <sc-icon name="lucide-plus" aria-hidden="true"></sc-icon>
          </button>`}
          <button type="button" class=${SIDE_BUTTON} aria-label="Settings" title="Settings" aria-pressed=${settings ? "true" : "false"}
            @click=${() => this.go(toggleSettings(v))}><sc-icon name="lucide-settings" class="size-[18px]" aria-hidden="true"></sc-icon></button>
        </div>
      </div>
      <div class="wa-side-status" role="status">${trouble ? html`<span class="wa-state is-bad" title=${trouble.detail}>
        <i aria-hidden="true"></i><span class="wa-cut">${trouble.label}</span></span>` : nothing}</div>
      <div class="wa-scroll">
        ${problem ? html`<p class="wa-side-error" role="alert">${problem}</p>` : nothing}
        ${showMana ? html`<ul class="vci-list"><li>
          <button type="button" class="vci-thread wa-thread ${this.assistantOpen ? "is-open" : ""}" aria-current=${this.assistantOpen ? "true" : "false"}
            @click=${() => void this.openAssistant()}>
            <img class="wa-avatar" src=${MANA_OWL} alt="" /><span class="wa-thread-copy"><span class="vci-name">Mana</span><span class="vci-preview">Private assistant</span></span>
          </button></li></ul>` : nothing}
        ${showOwner ? html`<ul class="vci-list"><li>
          <button type="button" class="vci-thread wa-thread wa-public ${ownerSelected ? "is-open" : ""}" aria-current=${ownerSelected ? "true" : "false"}
            @click=${() => this.go(pickChat(v, PUBLIC_OWNER_CHAT))}>
            <img class="wa-avatar" src=${pc!.avatar} alt="" /><span class="wa-thread-copy"><span class="vci-name">${pc!.name}</span><span class="vci-preview">${pc!.preview}</span></span>
          </button></li></ul>` : nothing}
        ${!this.ready ? html`<p class="wa-empty" role="status">Loading…</p>` : html`
          ${settings ? this.dashboardRow() : nothing}
          ${watchedRows.length ? html`<ul class="vci-list">${watchedRows.map((c) => this.row(c))}</ul>` : nothing}
          ${sendOnlyRows.length ? html`<h3 class="wa-group">Send-only</h3><ul class="vci-list">${sendOnlyRows.map((c) => this.row(c))}</ul>` : nothing}
          ${showMana || showOwner || watchedRows.length || sendOnlyRows.length ? nothing : html`<p class="wa-empty" role="status">${query ? "No chats found." : own ? "Mana's chats show up here on their own." : "No chats yet."}</p>`}`}
      </div>
    </div>`;
  }

  private renderAssistant() {
    return html`<section class="wa-main wa-assistant" aria-label="Private assistant" ?hidden=${!this.assistantOpen}>
      <header class="wa-head">
        <button type="button" class="wa-icon wa-back" aria-label="Back to chats" @click=${() => this.go(back(this.view))}><sc-icon name="lucide-chevron-left" aria-hidden="true"></sc-icon></button>
        <chat-title-bar class="min-w-0 flex flex-1" box></chat-title-bar>
        <button type="button" class="wa-icon" aria-label="Chat history" title="Chat history"
          @click=${() => this.dispatchEvent(new CustomEvent("wa-assistant-history", { bubbles: true, composed: true }))}>
          <sc-icon name="lucide-clock" aria-hidden="true"></sc-icon>
        </button>
      </header>
      <chat-pane class="flex-1 min-h-0 px-3"></chat-pane>
      <chat-composer class="shrink-0 px-3 pb-3" prompt-label="Ask Mana"></chat-composer>
    </section>`;
  }

  private renderMain(chat: ListChat | null, hasChats: boolean) {
    const v = this.view;
    const pc = SITE?.publicChat;
    if (pc && v.mode === "chat" && v.chat === PUBLIC_OWNER_CHAT) {
      return html`<div class="wa-main wa-visitor">
        <header class="wa-head">
          <button type="button" class="wa-icon wa-back" aria-label="Back to chats" @click=${() => this.go(back(v))}><sc-icon name="lucide-chevron-left" aria-hidden="true"></sc-icon></button>
          <img class="wa-avatar" src=${pc.avatar} alt="" />
          <h2>${pc.fullName}</h2>
        </header>
        ${pc.render()}
      </div>`;
    }
    if (v.mode === "add") {
      return html`<whatsapp-add-chat class="wa-main wa-pane" .file=${this.file} .fileError=${this.fileError}></whatsapp-add-chat>`;
    }
    if (v.mode === "settings") {
      if (v.watcher || !chat) {
        const paused = (this.file?.groups ?? []).filter((g) => g.paused === true).map((g) => g.name);
        return html`<whatsapp-watcher-panel class="wa-main wa-pane" .status=${this.status} .statusError=${this.statusError}
          .paused=${paused}></whatsapp-watcher-panel>`;
      }
      // Saving rewrites the whole list: never from a list that didn't load.
      if (!this.file) {
        return html`<div class="wa-main wa-pane">${paneHead(chat.name, (to) => this.go(to === "back" ? back(v) : backToChat(v)))}
          <div class="wa-pane-body"><div class="wa-pane-inner">
            <p class="wa-problem">Couldn't load the chats' settings${this.fileError ? `: ${this.fileError}` : "."}</p>
          </div></div></div>`;
      }
      return html`<whatsapp-chat-settings class="wa-main wa-pane" .name=${chat.name} .kind=${chat.kind} .chat=${chat} .file=${this.file}
        .status=${this.status}></whatsapp-chat-settings>`;
    }
    if (!chat) {
      return html`<div class="wa-main">${this.ready ? html`<div class="wa-pick">
        <sc-icon name="lucide-messages-square" aria-hidden="true"></sc-icon>
        <p>${hasChats || this.account === "mana" ? "Choose a conversation" : "Add a chat to get started"}</p>
      </div>` : nothing}</div>`;
    }
    return html`<whatsapp-conversation class="wa-main" .chat=${chat} .config=${this.config(chat.name)} .status=${this.status}
      .statusError=${this.statusError} .tick=${this.tick} .shown=${v.detail} .assistant=${this.assistant || this.aside}
      @wa-back=${() => this.go(back(this.view))} @wa-settings=${() => this.go(chatSettings(this.view))}></whatsapp-conversation>`;
  }

  private renderToast() {
    const t = this.toastMsg;
    if (!t) return nothing;
    return html`<div class="absolute bottom-4 left-1/2 -translate-x-1/2 z-40 w-max max-w-[calc(100%-2rem)] px-4 py-2 rounded-xl ${t.tone === "error" ? "bg-nsc-red text-white" : "bg-ink text-surface"} text-sm shadow-lg" role="status">${t.text}</div>`;
  }

  override render() {
    const v = this.view;
    const watched = this.watched();
    const sendOnly = this.sendOnly(watched);
    const chat = v.chat ? [...watched, ...sendOnly].find((c) => c.name === v.chat) ?? null : null;
    // A phone shows the right pane only when it has something to show: a chat that isn't listed (yet) leaves the list.
    const publicChat = !!SITE?.publicChat && v.chat === PUBLIC_OWNER_CHAT;
    const detail = (this.assistant && this.assistantOpen) || (v.detail && (v.mode !== "chat" || !!chat || publicChat));
    return html`<div class="wa ${detail ? "is-detail" : ""}"
        @wa-toast=${this.onToast} @wa-saved=${this.onSaved} @wa-added=${this.onAdded} @wa-removed=${this.onRemoved}
        @wa-renamed=${this.onRenamed} @wa-changed=${() => void this.loadList()} @wa-seen=${() => this.requestUpdate()}
        @wa-nav=${this.onNav} @wa-open-settings=${this.onOpenSettings} @wa-open-owner=${this.onOpenOwner}>
        ${this.renderSide(watched, sendOnly)}
        ${this.assistant ? this.renderAssistant() : nothing}
        ${this.assistant && this.assistantOpen ? nothing : keyed(this.account, this.renderMain(chat, watched.length > 0 || sendOnly.length > 0))}
      </div>
      ${this.renderToast()}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "whatsapp-section": WhatsappSection;
  }
}
