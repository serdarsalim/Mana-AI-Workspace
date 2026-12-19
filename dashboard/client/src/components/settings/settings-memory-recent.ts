// Settings → Memory, "Saved lately": the single facts agents and the nightly
// reflection saved, newest first. Agents save without asking, so this is
// where he reads what landed and corrects it: a row's ⋯ menu edits the text
// in place (a new version replaces the old one) or has Mana forget it.

import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/sc-dialog";

interface RecentFact {
  id: string;
  text: string;
  clipped?: boolean;
  domain: string;
  project: string | null;
  /** The app's name when the project is filed under one of its former names. */
  projectName?: string;
  by: string;
  at: string;
}

const FIRST = 5;
const MORE = 20;
const ROW_PX = 63;

const aboutLine = `The single facts Mana saved about you, newest first, from your agents and from the nightly reflection. Agents save without asking. Open the ⋯ on a row to correct a fact or to have Mana forget it. A corrected fact replaces the old one, and a forgotten one is no longer recalled; its history is kept.`;

// Who saved it, in plain words. An agent this list doesn't know shows its own name.
const WRITERS: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  "codex-mcp-client": "Codex",
  antigravity: "Antigravity",
  distill: "Nightly reflection",
  release: "Nightly reflection",
  cockpit: "Mana chat",
  settings: "You",
  "mem0-migration": "Imported",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

@customElement("settings-memory-recent")
export class SettingsMemoryRecent extends TailwindElement {
  @state() private facts: RecentFact[] | null = null;
  @state() private total = 0;
  @state() private loadingMore = false;
  @state() private menu: { fact: RecentFact; top: number; left: number } | null = null;
  @state() private editing: { id: string; draft: string; original: string } | null = null;
  @state() private busy: string | null = null;
  @state() private forgetting: RecentFact | null = null;
  @state() private failed = "";
  @state() private aboutOpen = false;

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("pointerdown", this.onOutside, true);
    document.addEventListener("keydown", this.onKey, true);
    window.addEventListener("scroll", this.closeMenu, true);
    void this.load(FIRST);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("pointerdown", this.onOutside, true);
    document.removeEventListener("keydown", this.onKey, true);
    window.removeEventListener("scroll", this.closeMenu, true);
  }

  private closeMenu = (): void => { if (this.menu) this.menu = null; };
  private onOutside = (e: Event): void => {
    if (this.menu && !e.composedPath().some((n) => n instanceof HTMLElement && n.classList.contains("mana-chat-menu"))) this.menu = null;
  };
  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.menu) { e.preventDefault(); this.menu = null; }
  };

  /** The newest `count` facts. Reloading the whole list keeps it right after an edit or a forget. */
  private async load(count: number): Promise<void> {
    try {
      const got: RecentFact[] = [];
      let total = 0;
      while (got.length < count) {
        const r = await fetch(`/api/memory/recent?limit=${Math.min(50, count - got.length)}&offset=${got.length}`);
        if (!r.ok) break;
        const j = (await r.json()) as { total: number; facts: RecentFact[] };
        total = j.total;
        got.push(...j.facts);
        if (j.facts.length === 0 || got.length >= total) break;
      }
      this.facts = got;
      this.total = total;
    } catch {
      if (!this.facts) this.facts = [];
    }
  }

  private async showMore(): Promise<void> {
    if (this.loadingMore || !this.facts) return;
    this.loadingMore = true;
    try { await this.load(this.facts.length + MORE); }
    finally { this.loadingMore = false; }
  }

  private openMenu(e: Event, fact: RecentFact): void {
    if (this.menu?.fact.id === fact.id) { this.menu = null; return; }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const width = 168, height = 84;
    const top = r.bottom + 4 + height > window.innerHeight ? r.top - height - 4 : r.bottom + 4;
    this.menu = { fact, top, left: Math.max(8, r.right - width) };
  }

  private async startEdit(fact: RecentFact): Promise<void> {
    this.menu = null;
    this.failed = "";
    let text = fact.text;
    if (fact.clipped) {
      // The list carries a clipped copy of a long fact; edit the whole one.
      try {
        const r = await fetch(`/api/memory/entries/${fact.id}`);
        if (r.ok) text = ((await r.json()) as { memory: { memory: string } }).memory.memory;
        else return void (this.failed = "Couldn't open that fact. Try again.");
      } catch { return void (this.failed = "Couldn't open that fact. Try again."); }
    }
    this.editing = { id: fact.id, draft: text, original: text };
    await this.updateComplete;
    const box = this.querySelector<HTMLTextAreaElement>("textarea[data-fact-edit]");
    if (box) { this.fit(box); box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
  }

  private fit(box: HTMLTextAreaElement): void {
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }

  /** Leaving the box saves; an unchanged or emptied box changes nothing. */
  private async commitEdit(fact: RecentFact): Promise<void> {
    const edit = this.editing;
    if (!edit || edit.id !== fact.id) return;
    this.editing = null;
    const text = edit.draft.trim();
    if (!text || text === edit.original.trim()) return;
    this.busy = fact.id;
    try {
      const r = await fetch(`/api/memory/entries/${fact.id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, source: "Settings, Memory", authorization: "The owner corrected it in Settings", writerAgent: "settings" }),
      });
      if (!r.ok) this.failed = "Couldn't save that correction. Try again.";
      await this.load(this.facts?.length ?? FIRST);
    } catch {
      this.failed = "Couldn't save that correction. Try again.";
    } finally {
      this.busy = null;
    }
  }

  private async forget(): Promise<void> {
    const fact = this.forgetting;
    if (!fact || this.busy) return;
    this.busy = fact.id;
    try {
      const r = await fetch(`/api/memory/entries/${fact.id}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ authorization: "The owner chose Forget in Settings", writerAgent: "settings" }),
      });
      if (!r.ok) this.failed = "Couldn't forget that. Try again.";
      this.forgetting = null;
      await this.load(this.facts?.length ?? FIRST);
    } catch {
      this.failed = "Couldn't forget that. Try again.";
      this.forgetting = null;
    } finally {
      this.busy = null;
    }
  }

  private meta(f: RecentFact): string {
    const who = WRITERS[f.by] ?? (f.by && f.by !== "unknown" ? cap(f.by.replace(/[-_]/g, " ")) : "");
    const where = f.project ? f.projectName ?? cap(f.project) : f.domain && f.domain !== "general" && f.domain !== "work" ? cap(f.domain) : "";
    const d = new Date(f.at);
    const when = Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    return [who, where, when].filter(Boolean).join(" · ");
  }

  override render() {
    const facts = this.facts;
    // Nothing saved yet: no empty frame. While loading, the list's space is held.
    if (facts && facts.length === 0) return nothing;
    return html`
      <section class="max-w-2xl space-y-2">
        <div class="flex items-center gap-2">
          <h3 class="text-sm font-semibold">Saved lately</h3>
          <button
            type="button"
            class="text-muted hover:text-ink text-sm leading-none"
            @click=${() => (this.aboutOpen = true)}
            aria-label="About saved lately"
            title="About saved lately"
          >ⓘ</button>
          ${this.failed ? html`<span class="text-xs text-[#dc2626]" role="alert">${this.failed}</span>` : nothing}
        </div>
        ${!facts
          ? html`<div class="border border-line rounded" style="height:${FIRST * ROW_PX + 37}px" aria-busy="true"></div>`
          : html`
              <ul class="divide-y divide-line border border-line rounded">
                ${facts.map((f) => this.renderRow(f))}
                ${facts.length < this.total
                  ? html`<li>
                      <button
                        type="button"
                        class="w-full text-left px-3 py-2 text-xs text-muted hover:text-ink hover:bg-hover ${this.loadingMore ? "opacity-50 pointer-events-none" : ""}"
                        @click=${() => void this.showMore()}
                      >${this.loadingMore ? "Loading…" : "Show more"}</button>
                    </li>`
                  : nothing}
              </ul>
            `}
        ${this.menu
          ? html`<div class="mana-chat-menu" role="menu" style="top:${this.menu.top}px;left:${this.menu.left}px">
              <button type="button" role="menuitem" @click=${() => void this.startEdit(this.menu!.fact)}>
                <sc-icon name="lucide-pencil"></sc-icon>Correct
              </button>
              <button type="button" role="menuitem" class="is-danger" @click=${() => { this.forgetting = this.menu!.fact; this.menu = null; }}>
                <sc-icon name="lucide-trash-2"></sc-icon>Forget
              </button>
            </div>`
          : nothing}
        ${this.forgetting
          ? html`<sc-dialog label="Forget this?" open @sc-hide=${() => { if (!this.busy) this.forgetting = null; }}>
              <p class="text-ink leading-relaxed">“${this.forgetting.text}”</p>
              <p class="text-muted leading-relaxed mt-2">Mana stops recalling it. Its history is kept.</p>
              <div slot="footer" class="flex justify-end gap-2">
                <button type="button" class="px-3 py-1.5 rounded-md text-sm border border-line hover:bg-hover" @click=${() => { if (!this.busy) this.forgetting = null; }}>Cancel</button>
                <button type="button" class="px-3 py-1.5 rounded-md text-sm text-white bg-[#dc2626] hover:bg-[#b91c1c] disabled:opacity-60" ?disabled=${this.busy != null} @click=${() => void this.forget()}>
                  ${this.busy ? "Forgetting…" : "Forget"}
                </button>
              </div>
            </sc-dialog>`
          : nothing}
        <sc-dialog label="About saved lately" ?open=${this.aboutOpen} @sc-hide=${() => (this.aboutOpen = false)}>
          <p class="text-muted leading-relaxed">${aboutLine}</p>
        </sc-dialog>
      </section>
    `;
  }

  private renderRow(f: RecentFact) {
    const editing = this.editing?.id === f.id;
    return html`
      <li class="flex items-start gap-2 px-3 py-2 ${this.busy === f.id ? "opacity-50" : ""}">
        <div class="flex-1 min-w-0">
          ${editing
            ? html`<textarea
                data-fact-edit
                rows="1"
                class="block w-full resize-none bg-transparent text-ink leading-snug rounded-sm outline outline-1 outline-offset-2 outline-[var(--accent)]"
                .value=${this.editing!.draft}
                @input=${(e: Event) => { const box = e.target as HTMLTextAreaElement; this.editing = { ...this.editing!, draft: box.value }; this.fit(box); }}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); }
                  else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.editing = null; }
                }}
                @blur=${() => void this.commitEdit(f)}
              ></textarea>`
            : html`<div class="text-ink leading-snug line-clamp-2" title=${f.text}>${f.text}</div>`}
          <div class="text-xs text-muted truncate mt-1">${this.meta(f)}</div>
        </div>
        <button
          type="button"
          class="mana-chat-title-btn -mr-1"
          aria-label="Fact options"
          aria-haspopup="menu"
          aria-expanded=${this.menu?.fact.id === f.id}
          @click=${(e: Event) => this.openMenu(e, f)}
        ><sc-icon name="lucide-ellipsis"></sc-icon></button>
      </li>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "settings-memory-recent": SettingsMemoryRecent;
  }
}
