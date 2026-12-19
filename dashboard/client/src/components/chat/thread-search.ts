// Search window for chats (⌘K or the sidebar's search icon). Matches titles
// and message text on the server; with an empty query it lists the newest
// chats. Arrow keys move, Enter opens, Escape closes. Picking a chat fires
// `thread-open`, same as a click in the sidebar list.

import { html, nothing } from "lit";
import { customElement, property, state, query } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { api, type ThreadSearchHit } from "@/api/client";
import { manaStore } from "@/store/mana-store";
import { threadTool, threadLabel, whenLabel, type SidebarTool } from "./sidebar-threads";
import type { ThreadRow } from "@shared/types";

@customElement("thread-search")
export class ThreadSearch extends TailwindElement {
  @property({ attribute: false }) tools: ReadonlyArray<SidebarTool> = [];
  @state() private q = "";
  @state() private hits: ThreadSearchHit[] | null = null;
  @state() private active = 0;
  @query("input") private input?: HTMLInputElement;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;

  override firstUpdated(): void {
    this.input?.focus();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.timer) clearTimeout(this.timer);
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("search-close", { bubbles: true, composed: true }));
  }

  private onInput(e: Event): void {
    this.q = (e.target as HTMLInputElement).value;
    this.active = 0;
    if (this.timer) clearTimeout(this.timer);
    const q = this.q.trim();
    if (!q) { this.hits = null; return; }
    this.timer = setTimeout(() => {
      const mine = ++this.seq;
      api.threads.search(q).then((hits) => {
        if (mine === this.seq) this.hits = hits;
      }).catch(() => {
        if (mine === this.seq) this.hits = [];
      });
    }, 180);
  }

  private results(): Array<ThreadRow & { snippet?: string | null }> {
    return this.hits ?? manaStore.getState().threads.slice(0, 8);
  }

  private pick(t: ThreadRow): void {
    this.dispatchEvent(new CustomEvent("thread-open", { detail: { id: t.id, tool: threadTool(t) }, bubbles: true, composed: true }));
    this.close();
  }

  private onKey(e: KeyboardEvent): void {
    const list = this.results();
    if (e.key === "Escape") { e.preventDefault(); this.close(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); this.active = Math.min(this.active + 1, list.length - 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); this.active = Math.max(this.active - 1, 0); }
    else if (e.key === "Enter") {
      const t = list[this.active];
      if (t) { e.preventDefault(); this.pick(t); }
    }
  }


  override render() {
    const list = this.results();
    return html`<div class="mana-search-backdrop" @click=${this.close}>
      <div class="mana-search" role="dialog" aria-label="Search chats" @click=${(e: Event) => e.stopPropagation()}>
        <div class="mana-search-input">
          <sc-icon name="lucide-search"></sc-icon>
          <input type="text" placeholder="Search chats" aria-label="Search chats" .value=${this.q}
            @input=${this.onInput} @keydown=${this.onKey} />
        </div>
        <p class="mana-search-heading">${this.hits ? "Results" : "Recent chats"}</p>
        <ul role="listbox" class="mana-search-list">
          ${list.length === 0
            ? html`<li class="mana-search-empty">No chats match "${this.q.trim()}"</li>`
            : list.map((t, i) => html`<li role="option" aria-selected=${i === this.active}
                class="mana-search-row ${i === this.active ? "is-active" : ""}"
                @mouseenter=${() => { this.active = i; }} @click=${() => this.pick(t)}>
                <span class="mana-search-text">
                  <span class="mana-search-title">${threadLabel(t)}</span>
                  ${t.snippet ? html`<span class="mana-search-snippet">${t.snippet}</span>` : nothing}
                </span>
                <span class="mana-search-tool">${whenLabel(t.last_msg_at)}</span>
              </li>`)}
        </ul>
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "thread-search": ThreadSearch;
  }
}
