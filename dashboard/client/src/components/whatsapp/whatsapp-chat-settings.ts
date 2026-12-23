// One chat's settings, in the right pane while Settings is open and the chat is selected in the list. A watched chat:
// who it is (Mana's name for it, its title in WhatsApp when that differs, a contact's number, and Find it again when
// Mana can't find it there), its project, its knowledge base (in plain words: what the chat is, who's who and where
// they're based, which language to answer in, any rules; at its bottom, the sheet's settings as a json block), What
// Claude can do with what it reads (Fill a Google Sheet, Add tasks to my week, Write a plan in my notes), its Replies
// (draft answers to questions for the owner, Mana's own answer to an @mana), its voice notes, its Model (which Claude does
// all that, and how hard it thinks; Use default is Settings › General › WhatsApp's pick), Pause (Resume once paused)
// and Stop watching. A send-only chat: who it is, and Stop sending here.
// A chat has no language, time zone or sheet fields of its own any more: an older one's are shown folded into its
// knowledge base (foldChat in whatsapp-model.ts), and its next save writes them so.
//
// Each field saves as you leave it and each switch as you flip it, with Saved in the pane's head. Until a text field
// is left it shows what's typed in it, whatever draws the pane again meanwhile (Typing in whatsapp-view.ts). A save
// writes the whole groups.json (PUT /api/whatsapp/groups) with the version it was read at, so a save over a newer file
// is refused instead of losing it; when the watcher wrote meanwhile (a WhatsApp id it learned), the same change is made
// again on the file as it is now (saveChange in whatsapp-api.ts). The cockpit checks it, keeps the old file as
// groups.json.bak and keeps keys it doesn't know. A change that leaves the chat incomplete (the sheet on with a sheet
// block that doesn't read) waits here, unsaved, with his text kept as typed, and says what's missing: a sheet block's
// problems under the knowledge base. Taking the block out altogether turns the sheet off instead, and saves.

import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/sc-dialog";
import "@/components/ui/sc-toggle";
import "@/components/ui/sc-icon";
import "./whatsapp-search";
import {
  SHEET_EXAMPLE, WA_EFFORTS, WA_MODEL_DEFAULT, chatClaude, chatProblems, chatType, cleanChat, cleanJid, cleanPhone, currentWaModel, editKnowledge, foldChat, kbStarter,
  phoneOf, sendToList, sheetBlock, sheetLink, sheetOf, switchSheet, takesEffort, transcribeOf, waTitle,
  type SendToChat, type VoiceContent, type VoiceSettings, type WaClaude, type WaEffort,
} from "@shared/lib/whatsapp-model";
import { CLAUDE_MODELS, modelName } from "@/lib/model-ids";
import {
  DEMO_TOAST, currentAccount, editChat, editSendTo, kbProblem, listsOf, plainProblem, sameChat, saveChange, takenNames,
  type ChatChange, type ChatLists, type ChatsFile, type ListChat, type WatchedChat, type WatcherStatus,
} from "./whatsapp-api";
import type { Picked } from "./whatsapp-search";
import { Typing } from "./whatsapp-view";
import {
  AREA, BTN_DANGER, BTN_DANGER_QUIET, BTN_QUIET, BTN_SECONDARY, FIELD, facts, infoTip, paneHead, seg, type PaneNav,
} from "./whatsapp-ui";

const POST_BACK: ReadonlyArray<["off" | VoiceContent, string]> = [["off", "Off"], ["summary", "Summary"], ["transcript", "Full transcript"]];
const SUMMARY_HELP = "Show a short summary in ManaMeet for each voice note of 20 seconds or more.";
const TRANSCRIPT_HELP = "Show the full text of voice notes in ManaMeet. When a summary is also available, you can expand the transcript below it.";
const POST_BACK_HELP = "Automatically send the selected text as a WhatsApp reply that quotes the voice note. If you choose Summary, Mana sends a reply only when it has a summary.";
const KB_HELP = "What Claude reads before it sorts this chat's messages. Write it in plain words: what the chat is, who's who and where they're based, which language to answer in, and any rules. For your own tasks and notes, add a line like \"My language: English\"; without one they're in the chat's language. The json block at the bottom only holds the sheet's settings. Claude only reads this chat: Mana does what's switched on under What Claude can do.";
const TASKS_HELP = "When an issue needs you, Claude writes a short to-do and Mana adds it to this week on your Week page, with a link back to the chat (and to the sheet row and the plan, when those are on). One task per issue: an update never adds a second.";
const NOTES_HELP = "Mana writes one note per issue in Notes, titled \"WhatsApp: …\": who reported what and when, the likely cause, a plan as steps, open questions and a prompt to paste into a coding session. An update adds a dated section to the same note. Claude's answer is longer, so each check may cost a little more.";
const DRAFT_HELP = "When someone asks you something here, Claude writes a reply in your voice and language from this chat's knowledge base. Telegram tells you when a draft is ready to review in ManaMeet. You decide whether to send it here. In a group that's a message that names you, answers yours or asks a question; in a chat with one person, any question. The draft comes about 2 minutes after the chat goes quiet.";
const MANA_HELP = "Mana answers when someone writes @mana here, or talks to it by name. \"Mana\" is also an ordinary word, so without the @ it stays silent when it isn't sure it was called. It sends the reply from your account and signs it \"Mana: \". It answers from this chat's knowledge base and recent messages, so anyone in the chat can learn what the knowledge base says. At most 5 answers an hour here.";
const PAUSE_HELP = "Paused, Mana doesn't open or read this chat, and nothing in it is sorted, transcribed or answered. When you resume, the messages that came in meanwhile count as read and Mana doesn't act on them. The chat's settings stay as they are.";
const MODEL_HELP = "The Claude that sorts this chat's messages, drafts your answers, answers @mana and sums up voice notes, and how hard it thinks. Use default follows WhatsApp in Settings › General, the pick for every chat. A bigger model or more effort costs more per message.";
// The effort dropdown has no label of its own, so each choice says what it is.
const EFFORT_NAMES: Record<WaEffort, string> = { normal: "Normal effort", low: "Low effort", medium: "Medium effort", high: "High effort" };
// Said under the knowledge base when taking its sheet block out turned the sheet off (editKnowledge).
const SHEET_OFF_NOTE = "No sheet settings left, so Fill a Google Sheet is off.";
// What the triage's Claude may use (/status triageTools), said after KB_HELP.
const KB_TOOLS = {
  memory: "Its only tools look things up in Mana's memory: it can't run code or change anything else.",
  none: "It runs with no tools: it can't run code or change anything else.",
} as const;
// How a read went when Mana can't find the chat in WhatsApp, or can't tell it from another with its name there
// (ChatStatus.result in whatsapp-api.ts): picking it again is the fix, so only then is Find it again offered.
const LOST = new Set(["not-found", "ambiguous", "mismatch"]);

const copy = <T,>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
/** The working copy of a chat as saved: an older chat's language and sheet folded into its knowledge base, as the
 *  cockpit reads it (and as public Mana's made-up chats need it). */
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
  /** The sheet block's problems, said under the knowledge base. */
  @state() private kbProblems: string[] = [];
  /** What the last edit of the knowledge base did besides its text (SHEET_OFF_NOTE), said under it until the next. */
  @state() private kbNote = "";
  @state() private confirming = false;
  @state() private picking = false;
  @state() private pickError = "";
  private lists: ChatLists = { groups: [], sendTo: [], version: null };
  // The chat being edited, by its name as saved: a rename moves it at once, before the page catches up.
  private editing = "";
  /** What's typed in a text field and not saved yet: what the field shows until it's left. The page's status every
   *  5 s draws this pane again, and the saved text would come back over his typing. */
  private typing = new Typing();
  private queue: Promise<void> = Promise.resolve();
  private savedTimer?: ReturnType<typeof setTimeout>;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.savedTimer);
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    const file = this.file;
    if (changed.has("file") && file && file.version !== this.lists.version) {
      // A newer list than the one saved from here (the first read, or a reload): taken as it is.
      this.lists = listsOf(file);
      if (!this.problems.length && !this.kbProblems.length) this.draft = working(this.entry() ?? this.draft);
    }
    if (changed.has("name") || changed.has("kind")) {
      this.editing = this.name;
      this.error = "";
      this.problems = [];
      this.kbProblems = [];
      this.kbNote = "";
      this.confirming = false;
      this.picking = false;
      this.pickError = "";
      this.typing.drop();
      this.draft = working(this.entry() ?? { name: this.name });
    }
  }

  private emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private nav = (to: PaneNav): void => this.emit("wa-nav", { to });

  /** The chat as saved, a send-only one as a watched chat's shape. */
  private entry(name = this.editing): WatchedChat | undefined {
    if (this.kind === "watched") return this.lists.groups.find((c) => c.name === name);
    const s = this.lists.sendTo.find((c) => c.name === name);
    return s ? { ...s } : undefined;
  }

  // ── saving ─────────────────────────────────────────────────────────────────────────────────────────────────

  /** What keeps the list from saving with this chat as it is, in the page's words: kb, the sheet block's problems. */
  private check(c: WatchedChat): { other: string[]; kb: string[] } {
    const name = c.name.trim();
    const raw = this.kind === "watched" ? chatProblems(cleanChat(c)) : [];
    const other = this.kind === "watched"
      ? raw.filter((x) => !kbProblem(x)).map(plainProblem)
      : name ? sendToList([sendToOf({ ...c, name })]).problems.map((x) => plainProblem(x.replace(/^[^:]*: /, ""))) : ["Add the chat's name"];
    if (name && takenNames(this.lists, this.editing).has(name)) other.push("Another chat in Mana has this name");
    return { other, kb: raw.filter(kbProblem).map(plainProblem) };
  }

  /** Change the working copy, and save it once it's complete. */
  private commit(change: (c: WatchedChat) => void): void {
    const next = copy(this.draft);
    change(next);
    if (same(next, this.draft)) return;
    this.draft = next;
    this.error = "";
    const p = this.check(next);
    this.problems = p.other;
    this.kbProblems = p.kb;
    if (p.other.length || p.kb.length) return;
    this.queue = this.queue.then(async () => {
      const before = this.editing;
      const base = this.entry(before);
      if (!base) return;
      const sent = this.draft;
      const ok = await this.save(this.kind === "watched" ? editChat(before, base, sent) : editSendTo(before, sendToOf(base), sendToOf(sent)));
      if (!ok) return;
      const saved = this.entry(sent.name.trim()) ?? this.entry(before);
      if (!saved) return;
      // The saved copy (trimmed, tidied), unless a newer change is already waiting its turn.
      if (this.draft === sent) this.draft = working(saved);
      if (saved.name !== before) {
        // A new name: the page follows the chat.
        this.editing = saved.name;
        this.emit("wa-renamed", { from: before, to: saved.name });
      }
    });
  }

  private async save(change: ChatChange): Promise<boolean> {
    this.saving = true;
    const r = await saveChange(this.lists, change);
    this.saving = false;
    if (r.lists) this.lists = r.lists;
    if (r.demo) {
      // Public Mana: nothing is kept, so the form goes back to what the list says.
      this.emit("wa-toast", { text: DEMO_TOAST });
      this.draft = working(this.entry() ?? this.draft);
      return false;
    }
    if (!r.ok || !r.lists) { this.error = r.error; return false; }
    this.saved = true;
    clearTimeout(this.savedTimer);
    this.savedTimer = setTimeout(() => { this.saved = false; }, 1500);
    this.emit("wa-saved", r.lists);
    return true;
  }

  private async stop(): Promise<void> {
    const name = this.editing;
    const change: ChatChange = this.kind === "watched"
      ? (now) => ({ groups: now.groups.filter((c) => c.name !== name) })
      : (now) => ({ sendTo: now.sendTo.filter((c) => c.name !== name) });
    const ok = await this.save(change);
    this.confirming = false;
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
    });
  };

  // ── fields ─────────────────────────────────────────────────────────────────────────────────────────────────

  /** A text field that saves when you leave it, showing what's typed in it until then (this.typing). Enter leaves it;
   *  Escape puts the saved text back. */
  private text(name: string, value: string, set: (c: WatchedChat, v: string) => void, o: { placeholder?: string; mono?: boolean; label?: string } = {}) {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLInputElement;
      if (e.key === "Enter") { e.preventDefault(); el.blur(); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.typing.drop(name); el.value = value; el.blur(); }
    };
    const onLeave = (e: Event) => {
      const v = this.typing.leave(name, (e.target as HTMLInputElement).value, value);
      if (v !== null) this.commit((c) => set(c, v));
    };
    return html`<input name=${name} type="text" autocomplete="off" spellcheck="false" class="${FIELD} ${o.mono ? "font-mono" : ""}"
      placeholder=${o.placeholder ?? ""} aria-label=${o.label ?? nothing} .value=${live(this.typing.shown(name, value))}
      @input=${(e: Event) => this.typing.input(name, (e.target as HTMLInputElement).value)} @blur=${onLeave} @keydown=${onKey} />`;
  }

  /** Who the chat is: its name in Mana, what WhatsApp calls it when that differs, a contact's number. Find it again
   *  only when Mana can't find the chat in WhatsApp. */
  private renderWho() {
    const d = this.draft;
    const title = waTitle(d);
    const result = this.kind === "watched" ? this.status?.groups?.[this.editing]?.result ?? "" : "";
    const phone = phoneOf(d) ?? (cleanJid(d.jid) ? null : cleanPhone(this.chat?.phone));
    return html`<section class="wa-sec">
      ${facts([
        ["Name", d.name],
        ["In WhatsApp", title !== d.name.trim() ? title : null],
        // A group has no number. An unsaved contact's name is its number already: not said twice.
        ["Number", phone && phone !== cleanPhone(d.name) && phone !== cleanPhone(title) ? phone : null],
      ])}
      ${this.picking ? html`<div class="wa-repick">
          <whatsapp-chat-search focus-box @wa-picked=${this.onPicked}></whatsapp-chat-search>
          ${this.pickError ? html`<p class="wa-problem" role="alert">${this.pickError}</p>` : nothing}
          <button type="button" class="${BTN_QUIET} -ml-3 mt-2" @click=${() => { this.picking = false; this.pickError = ""; }}>Cancel</button>
        </div>`
        : LOST.has(result) ? html`
          <p class="wa-problem">Mana can't find this chat in WhatsApp${result === "ambiguous" ? html`: two chats there are called ${title}` : ""}.</p>
          <button type="button" class="${BTN_QUIET} -ml-3 mt-2" ?disabled=${this.saving} @click=${() => { this.picking = true; }}>
            <sc-icon name="lucide-search" class="w-4 h-4" aria-hidden="true"></sc-icon>Find it again</button>` : nothing}
    </section>`;
  }

  private renderProject() {
    return html`<section class="wa-sec">
      <label class="wa-field"><span>Project</span>${this.text("project", this.draft.project ?? "", (c, v) => { c.project = v; }, { placeholder: "Optional" })}</label>
    </section>`;
  }

  /** The knowledge base: its own text, with the starter only as the empty box's hint, so a box he clears stays clear.
   *  It saves when he leaves it, and shows what he typed until then (this.typing). Taking the sheet block out with the
   *  sheet on turns the sheet off too (editKnowledge), and says so under the box. A block that doesn't read keeps his
   *  text in the box, unsaved, with what's wrong under it. */
  private renderKnowledge() {
    const d = this.draft;
    const sheet = d.sheetEnabled !== false;
    const text = d.context ?? "";
    const tools = this.status?.triageTools;
    const help = tools && KB_TOOLS[tools] ? `${KB_HELP} ${KB_TOOLS[tools]}` : KB_HELP;
    const block = sheetBlock(text);
    // Keep a malformed or embedded block visible in full so it can be repaired without losing text.
    const split = block && !block.error && !text.slice(block.end).trim() ? block : null;
    const instructions = split ? text.slice(0, split.start).trimEnd() : text;
    const config = split ? text.slice(split.start, split.end) : "";
    const sheetTab = sheetOf(d)?.tab;
    const onLeave = (key: string, before: string) => (e: Event) => {
      const v = this.typing.leave(key, (e.target as HTMLTextAreaElement).value, before);
      if (v === null) return;
      let off = false;
      this.commit((c) => {
        const next = !split ? v : key === "sheet-config" ? `${instructions}\n\n${v}`.trim() : `${v}\n\n${config}`.trim();
        const r = editKnowledge(c, next);
        off = r.sheetOff;
        Object.assign(c, r.chat);
      });
      this.kbNote = off ? SHEET_OFF_NOTE : "";
    };
    const onKey = (key: string, before: string) => (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      const el = e.target as HTMLTextAreaElement;
      this.typing.drop(key);
      el.value = before;
      el.blur();
    };
    // Not a label: its (i) is a button, and a label would hand its clicks to that.
    return html`<section class="wa-sec">
      <h3>Instructions ${infoTip("wa-help-kb", help)}</h3>
      <textarea name="context" class="${AREA} wa-kb" aria-label="Chat instructions" aria-describedby="wa-kb-note" placeholder=${kbStarter({ sheet: false })}
        .value=${live(this.typing.shown("context", instructions))} @input=${(e: Event) => this.typing.input("context", (e.target as HTMLTextAreaElement).value)}
        @blur=${onLeave("context", instructions)} @keydown=${onKey("context", instructions)}></textarea>
      ${split ? html`<details class="wa-settings-details">
        <summary>Google Sheet configuration${sheetTab ? html`<span>${sheetTab}</span>` : nothing}</summary>
        ${sheetLink(d) ? html`<a class="wa-link" href=${sheetLink(d)!} target="_blank" rel="noopener noreferrer">Open spreadsheet</a>` : nothing}
        <textarea name="sheet-config" class="${AREA} wa-kb wa-rule-code" aria-label="Google Sheet configuration"
          .value=${live(this.typing.shown("sheet-config", config))} @input=${(e: Event) => this.typing.input("sheet-config", (e.target as HTMLTextAreaElement).value)}
          @blur=${onLeave("sheet-config", config)} @keydown=${onKey("sheet-config", config)}></textarea>
      </details>` : nothing}
      ${this.kbProblems.length
        ? html`<div id="wa-kb-note" class="wa-problem" role="alert">${this.kbProblems.map((p) => html`<p>${p}</p>`)}</div>`
        : this.kbNote
          ? html`<p id="wa-kb-note" class="wa-note" role="status">${this.kbNote}</p>`
          : html`<p id="wa-kb-note" class="wa-note">Tell Mana what matters in this chat and how to handle it.${sheet && !split ? " The JSON block holds the sheet settings." : ""}</p>`}
    </section>`;
  }

  /** What the voice note shows in ManaMeet and what goes back to WhatsApp are separate choices. */
  private renderVoice() {
    const t = transcribeOf(this.draft);
    const set = (patch: Partial<Omit<VoiceSettings, "enabled">>) => this.commit((c) => {
      const { approval: _approval, telegram: _telegram, ...kept } = c.transcribe ?? {};
      c.transcribe = { ...kept, ...transcribeOf({ transcribe: { ...transcribeOf(c), ...patch } }) };
    });
    const on = (e: CustomEvent<{ checked: boolean }>) => e.detail.checked;
    return html`<section class="wa-sec">
      <h3>Voice notes</h3>
      <div class="wa-row"><span class="wa-label">Summary ${infoTip("wa-help-summary", SUMMARY_HELP)}</span>
        <sc-toggle label="Summary" .checked=${t.summary}
          @sc-change=${(e: CustomEvent<{ checked: boolean }>) => set({ summary: on(e) })}></sc-toggle>
      </div>
      <div class="wa-row"><span class="wa-label">Full transcript ${infoTip("wa-help-transcript", TRANSCRIPT_HELP)}</span>
        <sc-toggle label="Full transcript" .checked=${t.transcript}
          @sc-change=${(e: CustomEvent<{ checked: boolean }>) => set({ transcript: on(e) })}></sc-toggle>
      </div>
      <div class="wa-field mt-3"><span>Post back to WhatsApp ${infoTip("wa-help-post-back", POST_BACK_HELP)}</span>
        ${seg("Post back to WhatsApp", POST_BACK, t.postBack === "auto" ? t.content : "off",
          (v) => set(v === "off" ? { postBack: v } : { postBack: "auto", content: v }))}
      </div>
    </section>`;
  }

  /** Which Claude does this chat's work and how hard it thinks, each starting at Use default: the pick for every chat
   *  (Settings › General › WhatsApp, the file's claude). Use default is saved as no key at all, and each of the two is
   *  picked on its own, as the watcher reads them (claudeFor in tools/whatsapp/lib/claude.mjs). The models are the
   *  Settings ones, Claude only; "(default)" is left off them here, where Use default says what the default is. */
  private renderModel() {
    const d = this.draft;
    const dflt: WaClaude = this.file?.claude ?? { model: WA_MODEL_DEFAULT, effort: "normal" };
    const model = typeof d.model === "string" ? currentWaModel(d.model) : "";
    const effort = typeof d.effort === "string" ? d.effort : "";
    const runs = chatClaude(d, dflt);
    const models: Array<[string, string]> = CLAUDE_MODELS.map((m) => [m.id, m.note && m.note !== "default" ? `${m.label} (${m.note})` : m.label]);
    if (model && !models.some(([id]) => id === model)) models.push([model, model]);
    const pick = (key: "model" | "effort") => (e: Event) => {
      const v = (e.target as HTMLSelectElement).value;
      this.commit((c) => {
        if (v) c[key] = v;
        else delete c[key];
      });
    };
    return html`<section class="wa-sec">
      <h3>Model ${infoTip("wa-help-model", MODEL_HELP)}</h3>
      <div class="wa-cols">
        <select name="model" class=${FIELD} aria-label="Model" .value=${live(model)} @change=${pick("model")}>
          <option value="" ?selected=${!model}>Use default (${modelName(dflt.model)})</option>
          ${models.map(([id, label]) => html`<option value=${id} ?selected=${id === model}>${label}</option>`)}
        </select>
        <select name="effort" class=${FIELD} aria-label="Reasoning effort" .value=${live(effort)} @change=${pick("effort")}>
          <option value="" ?selected=${!effort}>Use default (${EFFORT_NAMES[dflt.effort]})</option>
          ${WA_EFFORTS.map((l) => html`<option value=${l} ?selected=${l === effort}>${EFFORT_NAMES[l]}</option>`)}
        </select>
      </div>
      ${!takesEffort(runs.model) && runs.effort !== "normal"
        ? html`<p class="wa-note">${modelName(runs.model)} has no effort setting, so it runs at its own.</p>`
        : nothing}
    </section>`;
  }

  /** What Claude can do with what it reads, a switch each; Claude proposes, Mana does only what's on. With all three
   *  off the chat is read but never sorted. The sheet's settings are the knowledge base's json block; its (i) says how
   *  it looks and who the sheet is shared with. Turned on without a block, the example goes at the bottom of the
   *  knowledge base to fill in (with the starter above it when there's nothing else), and the chat saves once the block
   *  reads. Turned off with that example untouched, it comes out again. Tasks and notes need nothing set up: off is
   *  saved as no key at all. */
  private renderCan() {
    const on = this.draft.sheetEnabled !== false;
    const tasks = this.draft.tasksEnabled === true;
    const notes = this.draft.notesEnabled === true;
    const email = this.status?.sheetsEmail;
    const help = html`
      <p>Each issue becomes a row in the sheet; an issue that goes on updates its row.</p>
      <p>The sheet's settings live in the knowledge base, as a json block at its bottom. Everything above it is for Claude, in plain words.</p>
      <pre>${SHEET_EXAMPLE}</pre>
      <p><code>url</code> is the link of the tab the rows go to, <code>tab</code> that tab's name. The rest is optional: <code>dateFormat</code>, <code>newStatus</code> (the status a new row gets; a row with it counts as open) and <code>columns</code>, like <code>"columns": { "problem": "E", "no": "I" }</code>. Without columns, Mana reads the tab's header row.</p>
      <p>${email ? html`Share the sheet with <span class="wa-email">${email}</span> as an editor.` : "Share the sheet as an editor with the Google account the watcher writes as."}</p>`;
    const flip = (e: CustomEvent<{ checked: boolean }>) => {
      this.kbNote = "";
      this.commit((c) => Object.assign(c, switchSheet(c, e.detail.checked)));
    };
    const set = (key: "tasksEnabled" | "notesEnabled") => (e: CustomEvent<{ checked: boolean }>) => this.commit((c) => {
      if (e.detail.checked) c[key] = true;
      else delete c[key];
    });
    return html`<section class="wa-sec">
      <h3>Issue filing</h3>
      <div class="wa-row"><span class="wa-label">Fill a Google Sheet ${infoTip("wa-help-sheet", "How the sheet is set up", help, true)}</span>
        <sc-toggle label="Fill a Google Sheet" .checked=${on} @sc-change=${flip}></sc-toggle>
      </div>
      <div class="wa-row"><span class="wa-label">Add tasks to my week ${infoTip("wa-help-tasks", TASKS_HELP)}</span>
        <sc-toggle label="Add tasks to my week" .checked=${tasks} @sc-change=${set("tasksEnabled")}></sc-toggle>
      </div>
      <div class="wa-row"><span class="wa-label">Write a plan in my notes ${infoTip("wa-help-notes", NOTES_HELP)}</span>
        <sc-toggle label="Write a plan in my notes" .checked=${notes} @sc-change=${set("notesEnabled")}></sc-toggle>
      </div>
      ${!on && !tasks && !notes ? html`<p class="wa-note">All off: Mana reads this chat but doesn't sort it.</p>` : nothing}
    </section>`;
  }

  /** Replies: a draft answer to a question for the owner (it waits for them), and Mana's own answer to an @mana (it goes
   *  out on its own, starting "Mana: "). Off is saved as no key at all. */
  private renderReplies() {
    const set = (key: "draftAnswers" | "manaAnswers") => (e: CustomEvent<{ checked: boolean }>) => this.commit((c) => {
      if (e.detail.checked) c[key] = true;
      else delete c[key];
    });
    const here = this.status?.groups?.[this.editing]?.manaHere === true;
    return html`<section class="wa-sec">
      <h3>Replies</h3>
      <div class="wa-row"><div><span class="wa-label">Draft replies for review ${infoTip("wa-help-draft-answers", DRAFT_HELP)}</span><p class="wa-note">When someone asks you a question.</p></div>
        <sc-toggle label="Draft answers when someone asks me something" .checked=${this.draft.draftAnswers === true} @sc-change=${set("draftAnswers")}></sc-toggle>
      </div>
      <div class="wa-row"><div><span class="wa-label">Answer when called ${infoTip("wa-help-mana-answers", MANA_HELP)}</span><p class="wa-note">${here ? "Mana is in this chat with its own account and answers from there." : "To \"Mana\" or @mana, sent directly to WhatsApp."}</p></div>
        <sc-toggle label="Mana answers when called" ?disabled=${here} .checked=${this.draft.manaAnswers === true} @sc-change=${set("manaAnswers")}></sc-toggle>
      </div>
    </section>`;
  }

  private renderConfirm() {
    if (!this.confirming) return nothing;
    const name = this.editing;
    const watched = this.kind === "watched";
    return html`<sc-dialog label=${watched ? `Stop watching ${name}?` : `Stop sending to ${name}?`} open @sc-hide=${() => { this.confirming = false; }}
      @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); this.confirming = false; } }}>
      <p class="text-sm text-ink leading-relaxed">${watched
        ? "The watcher stops reading it. Rows already in the sheet stay, and adding the chat back starts with a fresh first read."
        : "Mana stops sending to it. What it already sent stays in WhatsApp."}</p>
      ${this.error ? html`<p class="mt-2 text-sm text-nsc-red">${this.error}</p>` : nothing}
      <div slot="footer" class="flex justify-end gap-2">
        <button type="button" class=${BTN_SECONDARY} autofocus @click=${() => { this.confirming = false; }}>Cancel</button>
        <button type="button" class=${BTN_DANGER} ?disabled=${this.saving} @click=${() => void this.stop()}>${this.saving ? "Stopping…" : watched ? "Stop watching" : "Stop sending"}</button>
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

  override render() {
    const watched = this.kind === "watched";
    const paused = watched && this.draft.paused === true;
    // Mana's own account answers in every chat it's in: there's nothing to switch on, and no chat to take off the list.
    const own = currentAccount() === "mana";
    const lost = watched && LOST.has(this.status?.groups?.[this.editing]?.result ?? "");
    const listed = !!this.entry();
    const note = this.saving ? "Saving…" : this.saved ? "Saved" : this.problems.length || this.kbProblems.length ? "Not saved" : "";
    const problems = [...this.problems, ...(this.error ? [this.error] : [])];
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
      <div class="wa-pane-body"><div class="wa-pane-inner wa-chat-settings">
        ${problems.length ? html`<div class="wa-problem mb-3" role="alert">${problems.map((p) => html`<p>${p}</p>`)}</div>` : nothing}
        ${paused ? html`<p class="wa-note !mt-0 !mb-5">Paused: Mana doesn't read or act on this chat until you resume it.</p>` : nothing}
        ${watched ? html`
          ${lost ? this.renderWho() : nothing}
          ${own ? html`<p class="wa-note !mt-0 !mb-5">${chatType(this.draft) === "contact" ? "Mana answers every message here." : "Mana answers here when someone writes @mana, or talks to it by name."}</p>`
            : html`${this.renderReplies()}${this.renderVoice()}${this.renderCan()}`}
          ${this.renderKnowledge()}` : nothing}
        <details class="wa-settings-details wa-sec" ?open=${!watched}>
          <summary>${watched ? "Chat details and model" : "Chat details"}</summary>
          ${lost ? nothing : this.renderWho()}
          ${watched ? html`${this.renderProject()}${this.renderModel()}` : nothing}
        </details>
        <section class="wa-sec">
          <div class="flex flex-wrap items-center gap-x-1 -ml-3">
            ${watched ? html`<button type="button" class=${BTN_QUIET} ?disabled=${this.saving}
                @click=${() => this.commit((c) => { if (paused) delete c.paused; else c.paused = true; })}>${paused ? "Resume" : "Pause"}</button>
              ${infoTip("wa-help-pause", PAUSE_HELP)}` : nothing}
            ${own ? nothing : html`<button type="button" class=${BTN_DANGER_QUIET} @click=${() => { this.error = ""; this.confirming = true; }}>${watched ? "Stop watching" : "Stop sending here"}</button>`}
          </div>
        </section>
      </div></div>
      ${this.renderConfirm()}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "whatsapp-chat-settings": WhatsappChatSettings;
  }
}
