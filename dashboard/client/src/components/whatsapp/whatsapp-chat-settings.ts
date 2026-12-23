// One chat's settings, in the right pane while Settings is open and the chat is selected in the list. A watched chat:
// who it is in WhatsApp (Find it again when Mana can't find it there), Replies (Off, Suggest, Live), who gets a voice
// note as text, the owner's instructions in one box, what Mana does here in plain lines, Pause (Resume once paused) and
// Stop watching. There is nothing else to set: which sheet is the chat's, what becomes a task and what goes to a project
// is Mana's to work out, and the lines say what it worked out (docs/decisions/0061). A sheet it isn't sure of is a
// question there.
//
// A group Mana is in with its own account too has one Replies, whether Mana's account talks there, and one set of
// instructions, the owner's: both sides change the first, and Mana's side points to the owner's list for the second. On
// Mana's own account a contact's chat can also be the owner's own, answered with their memory. A send-only chat: who it is,
// and Stop sending here.
//
// The instructions save as you leave the box and each choice as you make it, with Saved in the pane's head. Until the box
// is left it shows what's typed in it, whatever draws the pane again meanwhile (Typing in whatsapp-view.ts). A save
// writes the whole groups.json (PUT /api/whatsapp/groups) with the version it was read at, so a save over a newer file
// is refused instead of losing it; when the watcher wrote meanwhile (a WhatsApp id it learned), the same change is made
// again on the file as it is now (saveChange in whatsapp-api.ts). Then Mana reads the new instructions (PATCH
// /api/whatsapp/chat, one Claude call), which takes a few seconds: the text is saved by then, and the lines follow.

import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/sc-dialog";
import "@/components/ui/sc-icon";
import "./whatsapp-search";
import {
  ACCESS_DECISION, chatProblems, chatType, cleanChat, cleanJid, cleanPhone, doesLines, foldChat, phoneOf, repliesOfAccess, sendToList, waTitle,
  type ChatDoes, type ChatSheets, type DoesLine, type MaybeSheet, type Replies, type SendToChat, type Voice,
} from "@shared/lib/whatsapp-model";
import {
  DEMO_TOAST, ask, currentAccount, decideAccess, decideSheet, editChat, editSendTo, listsOf, loadSheets, patchChat, plainProblem, readProblem, sameChat,
  saveChange, sheetsKnown, takenNames,
  type AccessDecision, type Account, type ChatChange, type ChatLists, type ChatPatched, type ChatsFile, type Gate, type ListChat, type ManaHere, type WatchedChat, type WatcherStatus,
} from "./whatsapp-api";
import type { Picked } from "./whatsapp-search";
import { Typing, repliesLine } from "./whatsapp-view";
import { AREA, BTN_DANGER, BTN_DANGER_QUIET, BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, facts, paneHead, seg, type PaneNav } from "./whatsapp-ui";

const REPLIES: ReadonlyArray<[Replies, string]> = [["off", "Off"], ["suggest", "Suggest"], ["live", "Live"]];
const ACCESS_OF: Record<Replies, Exclude<Gate["access"], "owner">> = { off: "ignored", suggest: "held", live: "open" };
const VOICE: ReadonlyArray<[Voice, string]> = [["me", "Only me"], ["everyone", "Everyone in the chat"]];
const EXAMPLES = "Can stay empty. For example:\nOnly problems with the booking page go in the sheet, no ideas.\nAnswer in German, short and friendly.";
/** How long the other lines, Pause and Stop watching wait for the sheets, so nothing moves under the pointer. */
const SHEETS_WAIT_MS = 3_000;
// How a read went when Mana can't find the chat in WhatsApp, or can't tell it from another with its name there
// (ChatStatus.result in whatsapp-api.ts): picking it again is the fix, so only then is Find it again offered.
const LOST = new Set(["not-found", "ambiguous", "mismatch"]);

const copy = <T,>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
/** The working copy of a chat as saved, in today's shape. */
const working = (c: WatchedChat): WatchedChat => copy(foldChat(c));
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** A send-only chat's own keys, out of the working copy. */
const sendToOf = (c: WatchedChat): SendToChat => ({
  name: c.name, ...(c.title ? { title: c.title } : {}), ...(c.jid ? { jid: c.jid } : {}), ...(c.phone ? { phone: c.phone } : {}),
});

@customElement("whatsapp-chat-settings")
export class WhatsappChatSettings extends TailwindElement {
  @property({ attribute: false }) file: ChatsFile | null = null;
  /** The chat's name in Mana. */
  @property() name = "";
  @property() kind: "watched" | "send-only" = "watched";
  /** The chat's row in the list: what the watcher knows of it, and whether a send-only chat is in the send list. */
  @property({ attribute: false }) chat: ListChat | null = null;
  @property({ attribute: false }) status: WatcherStatus | null = null;

  // A send-only chat's working copy holds only its name, title, id and number.
  @state() private draft: WatchedChat = { name: "" };
  @state() private saving = false;
  @state() private saved = false;
  @state() private error = "";
  @state() private problems: string[] = [];
  /** The dialog that's open: to stop watching (or sending), or that this chat is the owner's own. */
  @state() private confirming: "" | "stop" | "mine" = "";
  @state() private picking = false;
  @state() private pickError = "";
  /** On Mana's own account: what was decided about the chat here, until the list has it. */
  @state() private decided: Gate | null = null;
  /** The same for a group both accounts are in: the Replies picked here. */
  @state() private picked: Replies | null = null;
  @state() private deciding = false;
  /** How Mana's reading of the instructions goes: on its way, it didn't work, or no Claude runs here. "" also when they
   *  were never read, which the entry shows by having no does. */
  @state() private reading: "" | "reading" | "failed" | "off" = "";
  /** The choices the instructions talk about that only the owner makes, above the box. */
  @state() private asks: NonNullable<ChatPatched["asks"]> = [];
  @state() private sheets: ChatSheets | null = null;
  @state() private sheetsError = "";
  /** The sheets didn't answer within SHEETS_WAIT_MS: the other lines and what's under them stop waiting for them. */
  @state() private sheetsLate = false;
  /** The sheets refused since the chat was opened here: each stays in the list with a way back. */
  @state() private refused: MaybeSheet[] = [];
  /** The sheet whose answer is on its way. */
  @state() private sheetBusy = "";
  private lists: ChatLists = { groups: [], sendTo: [], version: null };
  /** The account this pane belongs to: the page makes another pane for the other one, and a save still on its way here
   *  goes to the file it began with. */
  private readonly of: Account = currentAccount();
  /** Where the page listens, for a save that ends after the pane is gone. */
  private page: Element | null = null;
  // The chat being edited, by its name as saved.
  private editing = "";
  /** What's typed in the box and not saved yet: what it shows until it's left. The page's status every 5 s draws this
   *  pane again, and the saved text would come back over his typing. */
  private typing = new Typing();
  private queue: Promise<void> = Promise.resolve();
  private savedTimer?: ReturnType<typeof setTimeout>;
  private sheetsTimer?: ReturnType<typeof setTimeout>;
  /** The chat whose sheets were asked for. */
  private sheetsFor = "";
  /** What Mana did here by the instructions before, shown until it has read the new ones. */
  private doesBefore: ChatDoes | undefined;
  private readTurn = 0;
  /** New instructions on their way to the file, by chat: Mana reads them once they're there. */
  private toRead = new Map<string, string>();

  override connectedCallback(): void {
    super.connectedCallback();
    this.page = this.closest(".wa");
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.savedTimer);
    clearTimeout(this.sheetsTimer);
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    const file = this.file;
    if (changed.has("file") && file && file.version !== this.lists.version) {
      // A newer list than the one saved from here (the first read, or a reload): taken as it is.
      this.lists = listsOf(file);
      if (!this.problems.length) this.draft = working(this.entry() ?? this.draft);
    }
    const listed = this.chat?.gate;
    if (this.decided && !this.deciding && listed?.access === this.decided.access && !!listed.confirmed === !!this.decided.confirmed) this.decided = null;
    const access = listed?.access ?? this.chat?.manaHere?.access;
    if (this.picked && !this.deciding && access && repliesOfAccess(access) === this.picked) this.picked = null;
    if (changed.has("name") || changed.has("kind")) {
      this.editing = this.name;
      this.error = "";
      this.problems = [];
      this.confirming = "";
      this.picking = false;
      this.pickError = "";
      this.decided = null;
      this.picked = null;
      this.deciding = false;
      this.reading = "";
      this.asks = [];
      this.doesBefore = undefined;
      this.readTurn++;
      this.sheets = null;
      this.sheetsError = "";
      this.sheetsFor = "";
      this.refused = [];
      this.sheetBusy = "";
      this.typing.drop();
      this.draft = working(this.entry() ?? { name: this.name });
    }
    if (this.sheetsFor !== this.editing && this.showsDoes()) void this.askSheets();
  }

  private emit(name: string, detail?: unknown): void {
    if (this.of !== currentAccount()) return; // the page shows the other account's chats by now
    (this.isConnected ? this : this.page)?.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private nav = (to: PaneNav): void => this.emit("wa-nav", { to });

  /** The chat as saved, a send-only one as a watched chat's shape. */
  private entry(name = this.editing): WatchedChat | undefined {
    if (this.kind === "watched") return this.lists.groups.find((c) => c.name === name);
    const s = this.lists.sendTo.find((c) => c.name === name);
    return s ? { ...s } : undefined;
  }

  // ── saving ─────────────────────────────────────────────────────────────────────────────────────────────────

  /** What keeps the list from saving with this chat as it is, in the page's words. */
  private check(c: WatchedChat): string[] {
    const name = c.name.trim();
    const out = this.kind === "watched"
      ? chatProblems(cleanChat(c)).map(plainProblem)
      : name ? sendToList([sendToOf({ ...c, name })]).problems.map((x) => plainProblem(x.replace(/^[^:]*: /, ""))) : ["Add the chat's name"];
    if (name && takenNames(this.lists, this.editing).has(name)) out.push("Another chat in Mana has this name");
    return out;
  }

  /** Change the working copy, and save it once it's complete. */
  private commit(change: (c: WatchedChat) => void): void {
    const name = this.editing;
    const next = copy(this.draft);
    change(next);
    if (same(next, this.draft)) return;
    const words = (next.context ?? "").trim();
    if (words !== (this.draft.context ?? "").trim()) {
      this.doesBefore = this.draft.does ?? this.doesBefore;
      this.readTurn++; // an answer still on its way is about the words before
      this.reading = "";
      this.asks = [];
      this.toRead.set(name, words);
    }
    this.draft = next;
    this.error = "";
    this.problems = this.check(next);
    if (!this.problems.length) this.queue = this.queue.then(() => this.store(name, next));
  }

  /** Saves the chat as it was changed, after the saves before it, whatever the pane shows by then. New instructions are
   *  read once they're in the file. */
  private async store(name: string, sent: WatchedChat): Promise<void> {
    const base = this.entry(name);
    if (!base) return;
    // What Mana understood is the cockpit's to write, never a change of his.
    const mine: WatchedChat = { ...sent, does: base.does };
    if (!(await this.save(this.kind === "watched" ? editChat(name, base, mine) : editSendTo(name, sendToOf(base), sendToOf(mine))))) return;
    const saved = this.entry(name);
    if (!saved) return;
    // The saved copy (trimmed, tidied), unless a newer change is already waiting its turn.
    if (this.draft === sent) this.draft = working(saved);
    const words = saved.context ?? "";
    if (this.toRead.get(name) !== words) return;
    this.toRead.delete(name);
    if (words && !saved.does) void this.read(name);
  }

  private async save(change: ChatChange): Promise<boolean> {
    this.saving = true;
    const r = await saveChange(this.lists, change, this.of);
    this.saving = false;
    if (r.lists) this.lists = r.lists;
    if (r.demo) {
      // Public Mana: nothing is kept, so the form goes back to what the list says.
      this.emit("wa-toast", { text: DEMO_TOAST });
      this.draft = working(this.entry() ?? this.draft);
      return false;
    }
    if (!r.ok || !r.lists) { this.error = r.error; return false; }
    this.showSaved();
    this.emit("wa-saved", r.lists);
    return true;
  }

  private showSaved(): void {
    this.saved = true;
    clearTimeout(this.savedTimer);
    this.savedTimer = setTimeout(() => { this.saved = false; }, 1500);
  }

  /** Mana reads the instructions as they're saved. What it understood changes the lines below, never the text. */
  private async read(name: string): Promise<void> {
    const turn = ++this.readTurn;
    const now = (): boolean => turn === this.readTurn && name === this.editing;
    if (now()) { this.reading = "reading"; this.asks = []; }
    const a = await patchChat(name, { read: true }, this.of);
    if (a.data && a.ok) await this.adopt(a.data);
    if (!now()) return;
    this.reading = a.demo || (a.ok && a.data?.read === "ok") ? "" : a.data?.read === "off" ? "off" : "failed";
    this.asks = (a.ok && a.data?.asks) || [];
    if (a.demo) this.emit("wa-toast", { text: DEMO_TOAST });
  }

  /** A change the cockpit made to a chat (patchChat) is in the file now: taken over here, or the file read again when
   *  something else wrote it meanwhile. */
  private async adopt(p: ChatPatched, replies?: Replies): Promise<void> {
    if (p.was !== null && p.was === this.lists.version) {
      const edit = (c: WatchedChat): WatchedChat => {
        const { does: _does, ...rest } = c;
        return { ...rest, name: c.name, ...(replies ? { replies } : {}), ...(p.does ? { does: p.does } : {}) };
      };
      this.lists = { ...this.lists, version: p.version, groups: this.lists.groups.map((g) => (g.name === p.chat ? edit(g) : g)) };
      if (this.editing === p.chat) this.draft = edit(this.draft);
    } else {
      const f = await ask<ChatsFile>("GET", "/api/whatsapp/groups", undefined, this.of);
      if (!f.ok || !f.data) return;
      this.lists = listsOf(f.data);
      const now = this.entry();
      if (now && !this.problems.length) this.draft = working(now);
    }
    this.emit("wa-saved", this.lists);
  }

  private async stop(): Promise<void> {
    const name = this.editing;
    const change: ChatChange = this.kind === "watched"
      ? (now) => ({ groups: now.groups.filter((c) => c.name !== name) })
      : (now) => ({ sendTo: now.sendTo.filter((c) => c.name !== name) });
    const ok = await this.save(change);
    this.confirming = "";
    if (ok) this.emit("wa-removed", { name });
  }

  /** The chat picked again in WhatsApp: who it is there now. */
  private onPicked = (e: CustomEvent<Picked>): void => {
    e.stopPropagation();
    const p = e.detail.chat;
    const twin = sameChat(this.lists, p, this.editing);
    if (twin) { this.pickError = `That's ${twin.chat.name} in Mana already.`; return; }
    this.picking = false;
    this.pickError = "";
    this.commit((c) => {
      const title = p.name.trim();
      if (title && title !== c.name.trim()) c.title = title;
      else delete c.title;
      const jid = cleanJid(p.jid);
      const phone = cleanPhone(p.phone);
      if (jid) c.jid = jid;
      else delete c.jid;
      if (phone) c.phone = phone;
      else delete c.phone;
      delete c.owner; // the owner confirmed the chat it was, not this one
    });
  };

  /** On Mana's own account: whether Mana talks in this chat, and whether it's the owner's own. now: what the pane shows
   *  meanwhile, when that's clear already. */
  private async decide(decision: AccessDecision, now: Gate | null = null): Promise<void> {
    const name = this.editing;
    this.error = "";
    this.decided = now;
    this.deciding = true;
    const a = await decideAccess(name, decision);
    if (name !== this.editing) return;
    this.deciding = false;
    this.decided = a.ok ? a.data?.gate ?? now : null;
    // Refused: the dialog stays open and says why.
    if (!a.ok && !a.demo && this.confirming) { this.error = a.error; return; }
    this.confirming = "";
    if (a.demo) this.emit("wa-toast", { text: DEMO_TOAST });
    else if (!a.ok) this.emit("wa-toast", { text: `Couldn't save it: ${a.error}`, tone: "error" });
    else { this.showSaved(); this.emit("wa-changed"); }
  }

  /** Replies in a group both accounts are in, from either side: whether Mana's account talks there. The cockpit keeps the
   *  owner's entry (his: its name in the owner's list) the same, so his drafts agree. */
  private async pickShared(his: string, v: Replies): Promise<void> {
    const name = this.editing;
    this.picked = v;
    this.deciding = true;
    const a = await patchChat(his, { replies: v }, "owner");
    if (name !== this.editing) return;
    this.deciding = false;
    if (!a.ok || !a.data) {
      this.picked = null;
      this.emit("wa-toast", a.demo ? { text: DEMO_TOAST } : { text: `Couldn't save it: ${a.error}`, tone: "error" });
      return;
    }
    if (this.of === "owner") await this.adopt(a.data, v);
    this.showSaved();
    this.emit("wa-changed");
  }

  // ── the chat's sheets ──────────────────────────────────────────────────────────────────────────────────────

  private async askSheets(): Promise<void> {
    const name = this.editing;
    this.sheetsFor = name;
    this.sheets = sheetsKnown(name);
    this.sheetsError = "";
    this.sheetsLate = false;
    clearTimeout(this.sheetsTimer);
    this.sheetsTimer = setTimeout(() => { this.sheetsLate = true; }, SHEETS_WAIT_MS);
    const a = await loadSheets(name);
    if (name !== this.editing) return;
    clearTimeout(this.sheetsTimer);
    if (a.data) this.sheets = a.data;
    else if (!this.sheets) this.sheetsError = a.error || "Something went wrong.";
  }

  private async useSheet(s: MaybeSheet, use: boolean): Promise<void> {
    const name = this.editing;
    if (this.sheetBusy) return;
    this.sheetBusy = s.id;
    const a = await decideSheet(name, s.id, use);
    if (name !== this.editing) return;
    this.sheetBusy = "";
    if (a.demo) return this.emit("wa-toast", { text: DEMO_TOAST });
    if (!a.data) return this.emit("wa-toast", { text: `Couldn't save it: ${a.error}`, tone: "error" });
    this.sheets = a.data;
    this.refused = [...this.refused.filter((x) => x.id !== s.id), ...(use ? [] : [{ id: s.id, name: s.name, why: "" }])];
    this.showSaved();
  }

  // ── who the chat is ────────────────────────────────────────────────────────────────────────────────────────

  /** What the pane's title doesn't say: the chat's name in WhatsApp when that differs, a contact's number. Find it again
   *  only when Mana can't find the chat in WhatsApp. */
  private renderWho() {
    const d = this.draft;
    const title = waTitle(d);
    const result = this.kind === "watched" ? this.status?.groups?.[this.editing]?.result ?? "" : "";
    const phone = phoneOf(d) ?? (cleanJid(d.jid) ? null : cleanPhone(this.chat?.phone));
    const who = facts([
      ["In WhatsApp", title !== d.name.trim() ? title : null],
      // A group has no number. An unsaved contact's name is its number already: not said twice.
      ["Number", phone && phone !== cleanPhone(d.name) && phone !== cleanPhone(title) ? phone : null],
    ]);
    const lost = LOST.has(result);
    if (who === nothing && !lost && !this.picking) return nothing;
    return html`<section class="wa-sec">
      ${who}
      ${this.picking ? html`<div class="wa-repick">
          <whatsapp-chat-search focus-box @wa-picked=${this.onPicked}></whatsapp-chat-search>
          ${this.pickError ? html`<p class="wa-problem" role="alert">${this.pickError}</p>` : nothing}
          <button type="button" class="${BTN_QUIET} -ml-3 mt-2" @click=${() => { this.picking = false; this.pickError = ""; }}>Cancel</button>
        </div>`
        : lost ? html`
          <p class="wa-problem">Mana can't find this chat in WhatsApp${result === "ambiguous" ? html`: two chats there are called ${title}` : ""}.</p>
          <button type="button" class="${BTN_QUIET} -ml-3 mt-2" ?disabled=${this.saving} @click=${() => { this.picking = true; }}>
            <sc-icon name="lucide-search" class="w-4 h-4" aria-hidden="true"></sc-icon>Find it again</button>` : nothing}
    </section>`;
  }

  // ── Replies ────────────────────────────────────────────────────────────────────────────────────────────────

  /** On Mana's own account, whether it talks in this chat, or null: the owner's account, or a list still loading. */
  private gate(): Gate | null {
    return this.of === "mana" ? this.decided ?? this.chat?.gate ?? null : null;
  }

  /** On the owner's account: Mana is in this chat with its own. "unknown": the watcher says so and not how it's set. */
  private here(): ManaHere | "unknown" | null {
    if (this.of !== "owner") return null;
    return this.chat?.manaHere ?? (this.status?.groups?.[this.editing]?.manaHere === true ? "unknown" : null);
  }

  /** On Mana's own account, a group the owner is in too: its name in the owner's list. */
  private hisName(): string | null {
    return this.of === "mana" ? this.file?.shared?.[this.editing] ?? null : null;
  }

  private isGroup(): boolean {
    return (this.gate()?.kind ?? chatType(this.draft) ?? this.chat?.type) !== "contact";
  }

  private replies(value: Replies, line: string, pick: (v: Replies) => void, disabled = false) {
    return html`<h3>Replies</h3>
      ${seg("Replies", REPLIES, value, (v) => { if (v !== value) pick(v); }, disabled || this.deciding)}
      <p class="wa-note">${line}</p>`;
  }

  private renderReplies() {
    const here = this.here();
    if (here === "unknown") {
      return html`<section class="wa-sec">${this.replies(this.draft.replies ?? "off", "Mana answers here from its own account, and that can't be changed from here right now.", () => {}, true)}</section>`;
    }
    if (here) {
      const now = this.repliesNow();
      return html`<section class="wa-sec">${this.replies(now, repliesLine(now, "shared", true), (v) => void this.pickShared(this.editing, v))}</section>`;
    }
    const now = this.repliesNow();
    return html`<section class="wa-sec">${this.replies(now, repliesLine(now, "owner", this.isGroup()), (v) => this.commit((c) => { c.replies = v; }))}</section>`;
  }

  /** The number that makes the chat the owner's own: the one the watcher checks at every read (lib/open.mjs prove). */
  private ownNumber(): string | null {
    return this.gate()?.phone ?? phoneOf(this.draft);
  }

  /** Whether Mana's own account talks in this chat (docs/decisions/0056). In the owner's own chat it always does. */
  private renderAccess() {
    const gate = this.gate();
    if (!gate) return nothing;
    if (gate.access === "owner") {
      const unproven = gate.confirmed && this.status?.groups?.[this.editing]?.result === "unproven";
      return html`<section class="wa-sec">
        <h3>Mana in this chat</h3>
        <p class="wa-note">${gate.confirmed ? "Your own chat with Mana. It answers with your memory and can change your goals, calendar and notes. It asks before deleting, sending or spending."
          : "This looks like your own chat with Mana. Until you confirm it, it's answered like any other, without your memory."}</p>
        ${unproven ? html`<p class="wa-problem">${readProblem("unproven", "", true)}</p>` : nothing}
        ${gate.confirmed ? html`<button type="button" class="${BTN_QUIET} -ml-3 mt-2" ?disabled=${this.deciding} @click=${() => void this.decide("notmine")}>Not my chat</button>` : this.renderMine(gate)}
      </section>`;
    }
    const his = this.hisName();
    const now = this.repliesNow();
    // Live sends the reply that waits, and the control shouldn't do that unsaid.
    const line = `${repliesLine(now, "mana", this.isGroup())}${now === "suggest" && gate.draft ? " One is waiting, and Live sends it." : ""}`;
    return html`<section class="wa-sec">
      ${this.replies(now, line, (v) => void (his ? this.pickShared(his, v) : this.decide(ACCESS_DECISION[v], { ...gate, access: ACCESS_OF[v] })))}
      ${this.renderMine(gate)}
    </section>`;
  }

  /** The way to say a contact's chat is the owner's own: only with its number, which is what gets their memory. */
  private renderMine(gate: Gate) {
    if (gate.kind === "group" || chatType(this.draft) === "group") return nothing;
    if (!this.ownNumber()) return html`<p class="wa-note">You can't mark this as your own chat yet: WhatsApp hasn't shown its number.</p>`;
    return html`<button type="button" class="${BTN_QUIET} -ml-3 mt-2" ?disabled=${this.deciding} @click=${() => { this.error = ""; this.confirming = "mine"; }}>This is my own chat</button>`;
  }

  // ── voice notes and instructions ───────────────────────────────────────────────────────────────────────────

  private renderVoice() {
    const now = this.draft.voice ?? "me";
    return html`<section class="wa-sec">
      <h3>Voice notes as text</h3>
      ${seg("Voice notes as text", VOICE, now, (v) => this.commit((c) => { c.voice = v; }))}
      <p class="wa-note">${now === "me" ? "You read them here. Nothing goes into the chat." : "The text also goes into the chat, as a reply to the voice note."}</p>
    </section>`;
  }

  /** The Replies the control shows. */
  private repliesNow(): Replies {
    const here = this.here();
    if (here && here !== "unknown") return this.picked ?? repliesOfAccess(here.access);
    const gate = this.gate();
    if (gate) return (this.hisName() && this.picked) || repliesOfAccess(gate.access);
    return this.draft.replies ?? "off";
  }

  /** The line under the box, one at a time in a place that's always there, so nothing below moves. */
  private readLine() {
    const again = (label: string) => html` <button type="button" class="wa-link" @click=${() => void this.read(this.editing)}>${label}</button>`;
    if (this.reading === "reading") return html`Mana is reading this…`;
    if (this.reading === "failed") return html`Mana couldn't read this yet.${again("Try again")}`;
    if (this.reading === "off") return html`Saved. No Claude runs here, so Mana hasn't read it.`;
    // The two that decide what other people see are never set from the text: it says where they are.
    const voice = this.asks.includes("voice") && this.of === "owner" && (this.draft.voice ?? "me") === "me";
    const replies = this.asks.includes("replies") && this.repliesNow() !== "live";
    if (voice || replies) return voice && replies ? "Voice notes and replies are choices above." : voice ? "Voice notes for everyone is a choice above." : "When Mana replies is a choice above.";
    if (this.draft.context?.trim() && !this.draft.does && !this.saving) return html`Mana hasn't read this yet.${again("Read it now")}`;
    return "What this chat is and how to handle it.";
  }

  /** The owner's words for Mana here. The examples are only the empty box's hint, so a box they clear stays clear. */
  private renderInstructions() {
    const his = this.hisName();
    if (his) {
      return html`<section class="wa-sec">
        <h3>Instructions</h3>
        <p class="wa-note !mt-0">You're in this group too, so they're with the chat in your own list, and so is what Mana does here.
          <button type="button" class="wa-link" @click=${() => this.emit("wa-open-owner", { name: his })}>Open it there</button></p>
      </section>`;
    }
    const text = this.draft.context ?? "";
    const onLeave = (e: Event) => {
      const v = this.typing.leave("context", (e.target as HTMLTextAreaElement).value, text);
      if (v !== null) this.commit((c) => { c.context = v; });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      const el = e.target as HTMLTextAreaElement;
      this.typing.drop("context");
      el.value = text;
      el.blur();
    };
    return html`<section class="wa-sec">
      <h3 id="wa-instructions">Instructions</h3>
      <textarea name="context" class="${AREA} wa-kb" aria-labelledby="wa-instructions" aria-describedby="wa-kb-note" placeholder=${EXAMPLES}
        .value=${live(this.typing.shown("context", text))} @input=${(e: Event) => this.typing.input("context", (e.target as HTMLTextAreaElement).value)}
        @blur=${onLeave} @keydown=${onKey}></textarea>
      <p id="wa-kb-note" class="wa-note" role="status">${this.readLine()}</p>
    </section>`;
  }

  // ── what Mana does here ────────────────────────────────────────────────────────────────────────────────────

  /** Whether the page says what Mana does in this chat: a watched chat of the owner's, or one on Mana's account it talks in.
   *  Not the owner's own chat with Mana, nor a group whose lines are in the owner's list. */
  private showsDoes(): boolean {
    if (this.kind !== "watched" || !this.entry()) return false;
    if (this.of === "owner") { const h = this.here(); return !h || h === "unknown" || h.access !== "owner"; }
    return this.gate()?.access === "open" && !this.hisName();
  }

  private doesRow(l: DoesLine) {
    const s = l.sheet;
    if (!s) return html`<li>${l.text}</li>`;
    return html`<li><span>${l.text} <a class="wa-link" href=${s.url} target="_blank" rel="noopener noreferrer" @click=${this.demoSheet}>${s.name}</a></span>
      <button type="button" class="wa-link wa-does-no" ?disabled=${!!this.sheetBusy} @click=${() => void this.useSheet(s, false)}>Not this sheet</button></li>`;
  }

  private demoSheet = (e: Event): void => {
    if (!import.meta.env.VITE_DEMO) return;
    e.preventDefault();
    this.emit("wa-toast", { text: "Demo: the sheet is made up" });
  };

  private renderDoes() {
    if (!this.showsDoes()) return nothing;
    const loading = !this.sheets && !this.sheetsError;
    const mana = this.of === "mana";
    const does = this.draft.does ?? (this.reading === "reading" || this.saving ? this.doesBefore : undefined);
    const app = this.file?.apps?.[(this.draft.project ?? "").trim()] ?? null;
    // Without the sheets Mana can't say where it files, so that line gives way to why.
    const lines = doesLines({ chat: { context: this.draft.context, does }, sheets: this.sheets, app, mana }).filter((l) => l.sheet || this.sheets || l.kind !== "files");
    const busy = !!this.sheetBusy;
    return html`<section class="wa-sec" aria-busy=${loading}>
      <h3>What Mana does here</h3>
      ${this.sheets?.maybe.map((s) => html`<div class="wa-maybe">
        <p>Is <strong>${s.name}</strong> for this chat?${s.why ? html` <span>${s.why}</span>` : nothing}</p>
        <div><button type="button" class=${BTN_QUIET} ?disabled=${busy} @click=${() => void this.useSheet(s, false)}>No</button>
          <button type="button" class=${BTN_SECONDARY} ?disabled=${busy} @click=${() => void this.useSheet(s, true)}>Use it here</button></div>
      </div>`) ?? nothing}
      <ul class="wa-does">
        ${loading ? html`<li class="wa-does-out">Looking up its sheets…</li>` : nothing}
        ${loading && !this.sheetsLate ? nothing : lines.map((l) => this.doesRow(l))}
        ${this.refused.map((s) => html`<li class="wa-does-out"><span>Doesn't use ${s.name}</span>
          <button type="button" class="wa-link wa-does-no" ?disabled=${busy} @click=${() => void this.useSheet(s, true)}>Use it here</button></li>`)}
        ${!loading && !lines.length && !this.refused.length && !this.sheetsError ? html`<li class="wa-does-out">${mana ? "Only answers." : "Reads it for you and files nothing."}</li>` : nothing}
      </ul>
      ${this.sheetsError ? html`<p class="wa-note">Can't look up this chat's sheets right now. ${this.sheetsError} <button type="button" class="wa-link" @click=${() => void this.askSheets()}>Try again</button></p>` : nothing}
      ${this.status?.sheetsEmail && this.sheets && !this.sheets.sheets.length && !this.sheets.maybe.length ? html`<p class="wa-note">To use a Google Sheet here, share it with <span class="wa-email">${this.status.sheetsEmail}</span>. Mana works out which chat it's for.</p>` : nothing}
    </section>`;
  }

  // ── the rest ───────────────────────────────────────────────────────────────────────────────────────────────

  private renderConfirm() {
    if (!this.confirming) return nothing;
    const mine = this.confirming === "mine";
    const name = this.editing;
    const watched = this.kind === "watched";
    const close = () => { this.confirming = ""; if (mine) this.error = ""; };
    return html`<sc-dialog label=${mine ? "Is this your own chat?" : watched ? `Stop watching ${name}?` : `Stop sending to ${name}?`} open @sc-hide=${close}
      @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); close(); } }}>
      <p class="text-sm text-ink leading-relaxed">${mine
        ? html`Its number is <span class="whitespace-nowrap font-medium">${this.ownNumber()}</span>. Only confirm your own: whoever writes from it gets answers from your memory, and can have Mana change your goals, calendar and notes. Mana asks before deleting, sending or spending.`
        : watched
          ? "The watcher stops reading it. Rows already in the sheet stay, and adding the chat back starts with a fresh first read."
          : "Mana stops sending to it. What it already sent stays in WhatsApp."}</p>
      ${this.error ? html`<p class="mt-2 text-sm text-nsc-red" role="alert">${this.error}</p>` : nothing}
      <div slot="footer" class="flex justify-end gap-2">
        <button type="button" class=${BTN_SECONDARY} autofocus @click=${close}>Cancel</button>
        ${mine
          ? html`<button type="button" class=${BTN_PRIMARY} ?disabled=${this.deciding} @click=${() => void this.decide("mine")}>It's mine</button>`
          : html`<button type="button" class=${BTN_DANGER} ?disabled=${this.saving} @click=${() => void this.stop()}>${this.saving ? "Stopping…" : watched ? "Stop watching" : "Stop sending"}</button>`}
      </div>
    </sc-dialog>`;
  }

  /** A send-only chat that isn't in the send list: Mana refused a draft to it. Nothing to set. */
  private renderNotListed() {
    const c = this.chat;
    const phone = phoneOf({ jid: c?.jid, phone: c?.phone });
    return html`<section class="wa-sec">
      ${facts([
        ["In WhatsApp", c?.title && c.title !== this.name ? c.title : null],
        ["Number", phone && phone !== cleanPhone(this.name) ? phone : null],
      ])}
      <p class="wa-note">Not in the send list, so Mana refuses drafts to it. Add it with Add chat to send here.</p>
    </section>`;
  }

  /** A watched chat's choices. In the owner's own chat with Mana there are none: it goes by their memory. */
  private renderWatched() {
    const here = this.here();
    if (here && here !== "unknown" && here.access === "owner") {
      return html`<section class="wa-sec"><p class="wa-note !mt-0">Your own chat with Mana. It always answers here, so there's nothing to set.</p></section>`;
    }
    if (this.of === "mana") {
      return html`${this.renderAccess()}${this.gate()?.confirmed ? nothing : this.renderInstructions()}${this.renderDoes()}`;
    }
    return html`${this.renderReplies()}${this.renderVoice()}${this.renderInstructions()}${this.renderDoes()}`;
  }

  private renderEnd(watched: boolean, paused: boolean) {
    // Mana's own account is in every chat it was added to: there's none to take off the list.
    const own = this.of === "mana";
    if (this.showsDoes() && !this.sheets && !this.sheetsError && !this.sheetsLate) return nothing;
    return html`<section class="wa-sec">
      <div class="flex flex-wrap items-center gap-x-1 -ml-3">
        ${watched ? html`<button type="button" class=${BTN_QUIET} ?disabled=${this.saving}
          @click=${() => this.commit((c) => { if (paused) delete c.paused; else c.paused = true; })}>${paused ? "Resume" : "Pause"}</button>` : nothing}
        ${own ? nothing : html`<button type="button" class=${BTN_DANGER_QUIET} @click=${() => { this.error = ""; this.confirming = "stop"; }}>${watched ? "Stop watching" : "Stop sending here"}</button>`}
      </div>
    </section>`;
  }

  override render() {
    const watched = this.kind === "watched";
    const paused = watched && this.draft.paused === true;
    const listed = !!this.entry();
    const note = this.saving || this.deciding || this.sheetBusy ? "Saving…" : this.saved ? "Saved" : this.problems.length ? "Not saved" : "";
    // Why "It's mine" was refused is said in its dialog.
    const problems = [...this.problems, ...(this.error && this.confirming !== "mine" ? [this.error] : [])];
    const head = paneHead(this.editing || this.name, this.nav,
      html`<span class="wa-saved ${note === "Not saved" ? "is-error" : ""}" aria-live="polite">${note}</span>`);
    if (!listed && !watched) {
      return html`${head}<div class="wa-pane-body"><div class="wa-pane-inner">${this.renderNotListed()}</div></div>`;
    }
    if (!listed) {
      return html`${head}<div class="wa-pane-body"><div class="wa-pane-inner">
        <p class="wa-problem">${this.name} isn't in the chats' settings any more. Reload the page.</p></div></div>`;
    }
    return html`${head}
      <div class="wa-pane-body"><div class="wa-pane-inner">
        ${problems.length ? html`<div class="wa-problem mb-3" role="alert">${problems.map((p) => html`<p>${p}</p>`)}</div>` : nothing}
        ${paused ? html`<p class="wa-note !mt-0 !mb-5">Paused: Mana doesn't read or act on this chat until you resume it, and what comes in meanwhile counts as read.</p>` : nothing}
        ${this.renderWho()}
        ${watched ? this.renderWatched() : nothing}
        ${this.renderEnd(watched, paused)}
      </div></div>
      ${this.renderConfirm()}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "whatsapp-chat-settings": WhatsappChatSettings;
  }
}
