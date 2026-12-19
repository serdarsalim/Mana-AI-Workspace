// Add chat begins with WhatsApp's recent chats. Typing narrows that list, and submitting the search asks WhatsApp
// for more matches. A chat's Pick in WhatsApp starts at the same name or number search. The watcher opens a pick
// (POST /api/whatsapp/w/resolve, up to ~45 s), so both say they're waiting. Two chats with the same name are told
// apart by what WhatsApp shows of each: group or contact, the number when it shows one, the last message, its time.
//
// It answers wa-picked { q, result, chat }, chat being what /w/resolve read; the page decides what to do with it.

import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/sc-icon";
import { cleanPhone } from "@shared/lib/whatsapp-model";
import { ask, type Resolved, type SearchAnswer, type SearchResult } from "./whatsapp-api";
import { BTN_PRIMARY, FIELD, TYPE_WORD, chatAvatar } from "./whatsapp-ui";
import { sharedNames } from "./whatsapp-view";

const MAX_Q = 100;
const tidyQuery = (text: string) => text.trim().replace(/\s+/g, " ");
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function matchesRecent(row: SearchResult, query: string): boolean {
  const digits = query.replace(/\D/g, "");
  return fold(row.name).includes(fold(query)) || (!!digits && !!row.phone?.includes(digits));
}

export interface Picked { q: string; result: SearchResult; chat: Resolved }

@customElement("whatsapp-chat-search")
export class WhatsappChatSearch extends TailwindElement {
  /** Puts the cursor in the box when it shows. */
  @property({ type: Boolean, attribute: "focus-box" }) focusBox = false;
  @property({ type: Boolean }) browse = false;

  @state() private typed = "";
  @state() private answer: SearchAnswer | null = null;
  @state() private recent: SearchResult[] = [];
  @state() private loadingRecent = false;
  @state() private recentError = "";
  @state() private searching = false;
  @state() private opening: SearchResult | null = null;
  @state() private error = "";
  @query("input[type=search]") private box?: HTMLInputElement;
  // Bumped by each search, pick and Cancel: a late answer to an earlier one is dropped.
  private seq = 0;

  protected override firstUpdated(_changed: PropertyValues<this>): void {
    if (this.browse) void this.loadRecent();
    if (this.focusBox) requestAnimationFrame(() => this.box?.focus());
  }

  private emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private async loadRecent(): Promise<void> {
    if (this.loadingRecent) return;
    this.loadingRecent = true;
    this.recentError = "";
    const response = await ask<SearchAnswer>("GET", "/api/whatsapp/w/search?q=");
    this.loadingRecent = false;
    if (!response.ok || !response.data) {
      this.recentError = "Couldn't load recent chats. You can still search by name or number.";
      return;
    }
    this.recent = Array.isArray(response.data.results) ? response.data.results : [];
  }

  private async search(): Promise<void> {
    const q = tidyQuery(this.typed);
    if (!q || q.length > MAX_Q || this.searching || this.opening) return;
    const seq = ++this.seq;
    this.searching = true;
    this.error = "";
    const a = await ask<SearchAnswer>("GET", `/api/whatsapp/w/search?q=${encodeURIComponent(q)}`);
    if (seq !== this.seq) return;
    this.searching = false;
    if (!a.ok || !a.data) { this.answer = null; this.error = a.error; return; }
    this.answer = { q: typeof a.data.q === "string" ? a.data.q : q, results: Array.isArray(a.data.results) ? a.data.results : [] };
  }

  private async pick(q: string, r: SearchResult): Promise<void> {
    if (this.opening || this.searching) return;
    const seq = ++this.seq;
    this.opening = r;
    this.error = "";
    const a = await ask<Resolved>("POST", "/api/whatsapp/w/resolve", { q, index: r.index, name: r.name, browseKey: r.browseKey });
    if (seq !== this.seq) return;
    this.opening = null;
    if (!a.ok || !a.data) {
      this.error = a.error;
      if (a.status === 404) {
        if (q) this.answer = null;
        else {
          this.recent = [];
          this.error = "The recent chat list changed. Pick the chat again.";
          void this.loadRecent();
        }
      }
      return;
    }
    const chat: Resolved = {
      name: String(a.data.name || r.name).trim(),
      type: a.data.type ?? r.type ?? null,
      jid: a.data.jid ?? r.jid ?? null,
      phone: a.data.phone ?? r.phone ?? null,
    };
    this.emit("wa-picked", { q, result: r, chat } satisfies Picked);
  }

  /** Stops waiting: the watcher may still finish, and its answer is dropped. */
  private cancel(): void {
    this.seq++;
    this.searching = false;
    this.opening = null;
  }

  private renderResult(q: string, r: SearchResult) {
    const opening = this.opening === r;
    const inMana = r.watched || r.sendOnly;
    // An unsaved contact's title is its number already: not said twice.
    const phone = r.phone && r.phone !== cleanPhone(r.name) ? r.phone : "";
    const meta = [r.type ? TYPE_WORD[r.type] : "", phone, r.preview].filter(Boolean).join(" · ");
    return html`<li><button type="button" class="vci-thread ${this.browse ? "wa-pick-row" : ""} ${opening ? "is-open" : ""}"
      ?disabled=${!!this.opening} @click=${() => void this.pick(q, r)}>
      ${this.browse ? chatAvatar(r.name, undefined, r) : nothing}
      <span class="wa-thread-copy"><span class="vci-thread-top">
        <span class="vci-name" title=${r.name}>${r.name}</span>
        ${inMana ? html`<span class="wa-project" title=${`In Mana as ${inMana}`}>In Mana as ${inMana}</span>` : nothing}
        ${r.time ? html`<span class="vci-when">${r.time}</span>` : nothing}
      </span>
      <span class="vci-thread-bottom"><span class="vci-preview" title=${meta}>${meta || " "}</span></span></span>
    </button></li>`;
  }

  private renderResults() {
    if (this.searching) return nothing;
    const query = tidyQuery(this.typed);
    const answer = this.answer;
    if (answer && (!this.browse || answer.q === query)) {
      const { q, results } = answer;
      if (!results.length) return html`<p class="wa-note">Nothing in WhatsApp matches “${q}”.</p>`;
      return this.resultList(q, results);
    }
    if (!this.browse) return nothing;
    if (this.loadingRecent) return html`<p class="wa-note" role="status">Loading recent chats…</p>`;
    if (this.recentError) return html`<p class="wa-note" role="status">${this.recentError}
      <button type="button" class="wa-link" @click=${() => void this.loadRecent()}>Retry</button></p>`;
    const rows = this.recent.filter((row) => matchesRecent(row, query));
    if (!rows.length) return html`<p class="wa-note">${query ? "No recent chats match. Search WhatsApp for more." : "No recent chats. Search by name or number."}</p>`;
    return html`<h3 class="wa-recent-title">Recent chats</h3>${this.resultList("", rows)}`;
  }

  private resultList(q: string, results: SearchResult[]) {
    return html`${sharedNames(results).map((s) => html`<p class="wa-note">${s.count} chats are called ${s.name}. Check the number and last message.</p>`)}
      <ul class="vci-list wa-results" aria-label=${q ? "WhatsApp search results" : "Recent WhatsApp chats"}>
        ${results.map((r) => this.renderResult(q, r))}
      </ul>`;
  }

  override render() {
    const busy = this.searching || !!this.opening;
    return html`<form class="wa-search" role="search" @submit=${(e: Event) => { e.preventDefault(); void this.search(); }}>
        <label class="wa-search-box">
          <sc-icon name="lucide-search" aria-hidden="true"></sc-icon>
          <input type="search" name="q" class=${FIELD} placeholder="Name or number" aria-label="Name or number" maxlength=${MAX_Q}
            autocomplete="off" spellcheck="false" enterkeyhint="search" .value=${live(this.typed)}
            @input=${(e: Event) => { this.typed = (e.target as HTMLInputElement).value; this.error = ""; }} />
        </label>
        <button type="submit" class=${BTN_PRIMARY} ?disabled=${busy || !this.typed.trim()}>${this.searching ? "Searching…" : "Search"}</button>
      </form>
      ${this.error ? html`<p class="wa-problem" role="alert">${this.error}</p>` : nothing}
      ${this.searching ? html`<p class="wa-note" role="status">Searching WhatsApp. It can take up to 20 seconds.
          <button type="button" class="wa-link" @click=${() => this.cancel()}>Cancel</button></p>` : nothing}
      ${this.opening ? html`<p class="wa-note" role="status">Opening ${this.opening.name} in WhatsApp to read who it is. It can take up to a minute.
          <button type="button" class="wa-link" @click=${() => this.cancel()}>Cancel</button></p>` : nothing}
      ${this.renderResults()}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "whatsapp-chat-search": WhatsappChatSearch;
  }
}
