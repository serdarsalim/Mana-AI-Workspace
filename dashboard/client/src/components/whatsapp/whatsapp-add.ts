// Add chat, in the right pane: pick the chat in WhatsApp (whatsapp-search.ts), then add it, watched or send-only, under
// a name of Mana's own. What WhatsApp showed of the chat picked (its id, a contact's number, its title there) goes into
// groups.json with it, so the watcher reads and sends to that chat and no other with the same name.
//
// When the chat picked is in Mana already (the same id or number), it says so, opens its settings, and offers
// WhatsApp's name when Mana still looks for an old one. When a chat in Mana has its title but no id yet, Mana can't
// tell whether it's this one: it asks. A new watched chat takes the first chat's sheet and starts with everything else
// off, as before; its settings open once it's added.

import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/sc-icon";
import "./whatsapp-search";
import { cleanJid, sendToList, validateChats, waTitle } from "@shared/lib/whatsapp-model";
import {
  DEMO_TOAST, identityOf, listsOf, newChat, plainProblem, saveChange, sameChat, sameTitleUnknown, takenNames,
  type ChatChange, type ChatLists, type ChatsFile, type ManaChat, type Resolved,
} from "./whatsapp-api";
import type { Picked } from "./whatsapp-search";
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, FIELD, TYPE_WORD, facts, infoTip, knownBy, paneHead, seg, type PaneNav } from "./whatsapp-ui";

type How = "watch" | "send";
const HOW: ReadonlyArray<[How, string]> = [["watch", "Watch it"], ["send", "Only send to it"]];
const HOW_HELP = "Watching reads each new message, files the issues in it and transcribes voice notes. A send-only chat isn't read: Mana only sends to it.";

/** WhatsApp's name for the chat, or, when another chat in Mana has it, that name and the end of its number. */
function uniqueName(p: Resolved, taken: Set<string>): string {
  const base = p.name.trim();
  if (!taken.has(base)) return base;
  const digits = String(p.phone ?? "").replace(/\D/g, "");
  const first = digits ? `${base} (${digits.slice(-4)})` : `${base} 2`;
  if (!taken.has(first)) return first;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
}

@customElement("whatsapp-add-chat")
export class WhatsappAddChat extends TailwindElement {
  @property({ attribute: false }) file: ChatsFile | null = null;
  @property({ attribute: false }) fileError = "";

  @state() private picked: Resolved | null = null;
  @state() private project = "";
  @state() private how: How = "watch";
  @state() private saving = false;
  @state() private error = "";
  @state() private done = "";
  private lists: ChatLists = { groups: [], sendTo: [], version: null };

  protected override willUpdate(changed: PropertyValues<this>): void {
    // A newer list than the one saved from here (the first read, or a reload): taken as it is.
    if (changed.has("file") && this.file && this.file.version !== this.lists.version) this.lists = listsOf(this.file);
  }

  private emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private nav = (to: PaneNav): void => this.emit("wa-nav", { to });

  private onPicked = (e: CustomEvent<Picked>): void => {
    e.stopPropagation();
    this.picked = e.detail.chat;
    this.project = "";
    this.error = "";
    this.done = "";
  };

  /** Back to the results, to pick another. */
  private repick(): void {
    this.picked = null;
    this.error = "";
    this.done = "";
  }

  private async save(change: ChatChange): Promise<boolean> {
    this.saving = true;
    this.error = "";
    const r = await saveChange(this.lists, change);
    this.saving = false;
    if (r.lists) this.lists = r.lists;
    if (r.demo) { this.emit("wa-toast", { text: DEMO_TOAST }); return false; }
    if (!r.ok || !r.lists) { this.error = r.error; return false; }
    this.emit("wa-saved", r.lists);
    return true;
  }

  // ── adding ─────────────────────────────────────────────────────────────────────────────────────────────────

  private async add(): Promise<void> {
    const p = this.picked;
    if (!p || !p.name.trim() || this.saving) return;
    // Mana calls a chat what WhatsApp calls it. Only when another chat in Mana has that name already (two contacts
    // called Ahmet) does this one get the end of its number after it.
    const name = uniqueName(p, takenNames(this.lists));
    const id = identityOf(name, p);
    const how = this.how;
    const project = this.project.trim();
    const change: ChatChange = (now) => {
      if (takenNames(now).has(name)) return `Another chat in Mana is called ${name}.`;
      const twin = sameChat(now, p);
      if (twin) return `This chat is in Mana already, as ${twin.chat.name}.`;
      if (how === "send") {
        const sendTo = [...now.sendTo, { name, ...id }];
        const bad = sendToList(sendTo).problems;
        return bad.length ? bad.map(plainProblem).join(". ") : { sendTo };
      }
      const groups = [...now.groups, { ...newChat(name), ...id, ...(project ? { project } : {}) }];
      const { problems } = validateChats(groups);
      if (!problems.length) return { groups };
      return problems.map((x) => `${x.index === groups.length - 1 ? "" : `${x.name}: `}${x.problems.map(plainProblem).join(". ")}`).join(". ");
    };
    if (await this.save(change)) {
      this.picked = null;
      this.emit("wa-added", { name, kind: how === "send" ? "send-only" : "watched" });
    }
  }

  /** The chat in Mana takes WhatsApp's name: renamed when its name is its title there, else its title follows. The id
   *  and number come along when it didn't have them. */
  private async useName(m: ManaChat, p: Resolved): Promise<void> {
    const before = m.chat.name;
    const title = p.name.trim();
    const rename = true;
    const change: ChatChange = (now) => {
      const list: Array<{ name: string; title?: string; jid?: string; phone?: string }> = m.kind === "watched" ? now.groups : now.sendTo;
      const at = list.findIndex((c) => c.name === before);
      if (at < 0) return `${before} isn't in Mana any more. Reload the page.`;
      if (rename && takenNames(now, before).has(title)) return `Another chat in Mana is called ${title}.`;
      const c = { ...list[at]! };
      c.name = title;
      delete c.title;
      const id = identityOf(c.name, p);
      if (!cleanJid(c.jid) && id.jid) c.jid = id.jid;
      if (!c.phone && id.phone) c.phone = id.phone;
      const next = list.map((x, i) => (i === at ? c : x));
      return m.kind === "watched" ? { groups: next as typeof now.groups } : { sendTo: next };
    };
    if (!(await this.save(change))) return;
    if (rename) this.emit("wa-renamed", { from: before, to: title });
    this.done = `Renamed to ${title}.`;
  }

  /** It's the chat in Mana with this title: it takes the id and number read here. */
  private async claim(m: ManaChat, p: Resolved): Promise<void> {
    const name = m.chat.name;
    const id = identityOf(name, p);
    const change: ChatChange = (now) => {
      const list: Array<{ name: string; jid?: string; phone?: string }> = m.kind === "watched" ? now.groups : now.sendTo;
      const at = list.findIndex((c) => c.name === name);
      if (at < 0) return `${name} isn't in Mana any more. Reload the page.`;
      const next = list.map((c, i) => (i === at ? { ...c, ...(id.jid ? { jid: id.jid } : {}), ...(id.phone ? { phone: id.phone } : {}) } : c));
      return m.kind === "watched" ? { groups: next as typeof now.groups } : { sendTo: next };
    };
    if (await this.save(change)) this.done = `Saved its id to ${name}.`;
  }

  // ── drawing ────────────────────────────────────────────────────────────────────────────────────────────────

  private renderWho(p: Resolved) {
    return html`<div class="wa-picked">
        <h3 title=${p.name}>${p.name}</h3>
        <button type="button" class="${BTN_QUIET} -mr-3" ?disabled=${this.saving} @click=${() => this.repick()}>Pick another chat</button>
      </div>
      ${facts([
        ["Type", p.type ? TYPE_WORD[p.type] : null],
        ["Number", p.phone],
        ["Known by", knownBy(p)],
      ])}`;
  }

  /** The chat is in Mana already: certain (the same id or number), or maybe (the same title, no id or number there). A
   *  pick with neither (a group: today's WhatsApp Web shows no group's id) is known by its name alone. */
  private renderKnown(p: Resolved, m: ManaChat, sure: boolean) {
    const name = m.chat.name;
    const known = !!(cleanJid(p.jid) || p.phone);
    const open = html`<button type="button" class=${sure || !known ? BTN_SECONDARY : BTN_QUIET} @click=${() => this.emit("wa-open-settings", { name })}>Open its settings</button>`;
    if (sure) {
      const differs = waTitle(m.chat) !== p.name.trim();
      const how = `Renames it to ${p.name.trim()} in Mana, as in WhatsApp.`;
      return html`<p class="wa-say">Already in Mana as ${name}${m.kind === "send-only" ? ", send-only" : ""}.</p>
        ${differs ? html`<p class="wa-note">Mana still looks for ${waTitle(m.chat)} in WhatsApp.</p>` : nothing}
        <div class="wa-actions">${open}
          ${differs ? html`<button type="button" class=${BTN_QUIET} ?disabled=${this.saving} @click=${() => void this.useName(m, p)}>${this.saving ? "Saving…" : "Use WhatsApp's name"}</button>
            ${infoTip("wa-help-usename", how)}` : nothing}
        </div>`;
    }
    if (!known) {
      return html`<p class="wa-say">${name} in Mana is known by this name alone: WhatsApp shows no id or number for it.
          ${infoTip("wa-help-same", "Mana reads it and sends to it while it's the only chat with this name in WhatsApp.")}</p>
        <div class="wa-actions">${open}</div>`;
    }
    return html`<p class="wa-say">${name} in Mana has this name in WhatsApp, and Mana can't tell yet whether it's this chat.
        ${infoTip("wa-help-same", `If it's another chat, open ${name}'s settings and pick it in WhatsApp first, so Mana can tell the two apart.`)}</p>
      <div class="wa-actions">
        <button type="button" class=${BTN_SECONDARY} ?disabled=${this.saving} @click=${() => void this.claim(m, p)}>${this.saving ? "Saving…" : `It's ${name}`}</button>
        ${open}
      </div>`;
  }

  private renderForm() {
    const p = this.picked;
    const name = p ? uniqueName(p, takenNames(this.lists)) : "";
    const ready = !!name && !this.saving;
    const enter = (e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); void this.add(); } };
    return html`${p && name !== p.name.trim() ? html`<p class="wa-note mt-4">Another chat in Mana is called ${p.name.trim()}, so this one shows as ${name}.</p>` : nothing}
      <div class="wa-field mt-4"><span>What Mana does ${infoTip("wa-help-how", HOW_HELP)}</span>
        ${seg("What Mana does", HOW, this.how, (v) => { this.how = v; this.error = ""; })}
      </div>
      ${this.how === "watch" ? html`<label class="wa-field"><span>Project</span>
        <input name="project" type="text" autocomplete="off" placeholder="Optional" class=${FIELD}
          .value=${live(this.project)} @input=${(e: Event) => { this.project = (e.target as HTMLInputElement).value; }} @keydown=${enter} /></label>` : nothing}
      <div class="mt-4 flex justify-end">
        <button type="button" class=${BTN_PRIMARY} ?disabled=${!ready} @click=${() => void this.add()}>
          ${this.saving ? "Adding…" : this.how === "watch" ? "Watch chat" : "Add as send-only"}</button>
      </div>`;
  }

  private renderPicked(p: Resolved) {
    const sure = sameChat(this.lists, p);
    const maybe = sure ? null : sameTitleUnknown(this.lists, p.name);
    return html`<section class="wa-sec">
      ${this.renderWho(p)}
      ${sure ? this.renderKnown(p, sure, true) : maybe ? this.renderKnown(p, maybe, false) : this.renderForm()}
      ${this.done ? html`<p class="wa-note" role="status">${this.done}</p>` : nothing}
      ${this.error ? html`<p class="wa-problem" role="alert">${this.error}</p>` : nothing}
    </section>`;
  }

  override render() {
    const body = !this.file
      ? html`<p class="wa-problem">Couldn't load the chats' settings${this.fileError ? `: ${this.fileError}` : "."}</p>`
      : html`<whatsapp-chat-search browse ?hidden=${!!this.picked} @wa-picked=${this.onPicked}></whatsapp-chat-search>
        ${this.picked ? this.renderPicked(this.picked) : nothing}`;
    return html`${paneHead("Add chat", this.nav)}
      <div class="wa-pane-body"><div class="wa-pane-inner">${body}</div></div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "whatsapp-add-chat": WhatsappAddChat;
  }
}
