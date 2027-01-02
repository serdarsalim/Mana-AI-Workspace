// Chat list: Pinned and Recents (every chat, newest first). On desktop it is the
// chat box's own left column (with a search above it); on a phone it sits in
// the menu drawer under the tool nav. Chats aren't tied to a tool any more, so
// a row is the chat's name and when you last talked.
// Right-click a chat to pin, rename or delete it.
// Clicking a chat fires `thread-open`; the shell switches to the chat's tool
// and opens it. Laid out after Codex's sidebar (Projects + Recents).

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import type { ThreadRow, PersonaKey } from "@shared/types";
import { chatMenuItems, confirmDeleteChat, renameChat, threadLabel, togglePin, type ChatAction } from "./chat-actions";

export interface SidebarTool {
  key: string;
  label: string;
  icon: string;
}

// Older chats were bound to a per-tool persona instead of recording the tool.
const PERSONA_TOOL: Partial<Record<PersonaKey, string>> = {
  "goals-advisor": "goals",
  "grocery-keeper": "grocery",
  "office-keeper": "office",
  "finance-keeper": "finance",
  "circle-keeper": "circle",
  "learn-coach": "learn",
  publisher: "publisher",
};
// The Notes pane reports itself as "notes"; its sidebar key is "canvas".
const TOOL_ALIAS: Record<string, string> = { notes: "canvas" };

/** The tool a chat belongs to, or null for a general Mana chat. */
export function threadTool(t: Pick<ThreadRow, "tool" | "persona">): string | null {
  const tool = t.tool ?? PERSONA_TOOL[t.persona] ?? null;
  return tool ? TOOL_ALIAS[tool] ?? tool : null;
}

export { threadLabel };

export const GENERAL_TOOL: SidebarTool = { key: "", label: "Mana", icon: "sparkles" };

const OPEN_KEY = "cockpit.sidebar_chat_groups";
const RECENTS_STEP = 15;

/** When you last talked: "now", "12m", "3h", "Tue", then "Nov 3". */
export function whenLabel(unixSeconds: number, now = Date.now()): string {
  const mins = Math.floor((now - unixSeconds * 1000) / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  if (mins < 24 * 60) return `${Math.floor(mins / 60)}h`;
  const d = new Date(unixSeconds * 1000);
  if (mins < 6 * 24 * 60) return d.toLocaleDateString("en-GB", { weekday: "short" });
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

@customElement("sidebar-threads")
export class SidebarThreads extends TailwindElement {
  /** Tool nav entries, for chat row icons and labels. */
  @property({ attribute: false }) tools: ReadonlyArray<SidebarTool> = [];
  /** Filters the list by chat name; with a query it is one flat list. */
  @property() query = "";
  @state() private open = SidebarThreads.loadOpen();
  @state() private recentsShown = RECENTS_STEP;
  @state() private menu: { thread: ThreadRow; x: number; y: number } | null = null;
  @state() private renamingId: number | null = null;

  private unsubThreads?: () => void;
  private unsubCurrent?: () => void;

  // Pinned and Recents start open.
  private static loadOpen(): Set<string> {
    try {
      const raw = localStorage.getItem(OPEN_KEY);
      if (raw) return new Set(JSON.parse(raw) as string[]);
    } catch {}
    return new Set(["pinned", "recents"]);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubThreads = bindStore(this, manaStore, (s) => s.threads);
    this.unsubCurrent = bindStore(this, manaStore, (s) => s.currentThreadId);
    void manaStore.getState().initThreads();
    document.addEventListener("pointerdown", this.onOutside, true);
    document.addEventListener("keydown", this.onMenuKey);
    window.addEventListener("blur", this.closeMenu);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubThreads?.();
    this.unsubCurrent?.();
    document.removeEventListener("pointerdown", this.onOutside, true);
    document.removeEventListener("keydown", this.onMenuKey);
    window.removeEventListener("blur", this.closeMenu);
  }

  // ── right-click menu ────────────────────────────────────────────────────
  private closeMenu = (): void => { this.menu = null; };
  private onOutside = (e: Event): void => {
    if (this.menu && !e.composedPath().some((n) => n instanceof HTMLElement && n.classList.contains("mana-chat-menu"))) this.menu = null;
  };
  private onMenuKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.menu) { e.preventDefault(); this.menu = null; }
  };
  private onContextMenu(e: MouseEvent, t: ThreadRow): void {
    e.preventDefault();
    // Keep the menu on screen near the right and bottom edges.
    this.menu = { thread: t, x: Math.min(e.clientX, window.innerWidth - 180), y: Math.min(e.clientY, window.innerHeight - 140) };
  }
  private menuAction(action: ChatAction): void {
    const t = this.menu?.thread;
    this.menu = null;
    if (!t) return;
    if (action === "pin") void togglePin(t);
    else if (action === "rename") {
      this.renamingId = t.id;
      void this.updateComplete.then(() => {
        const input = this.querySelector<HTMLInputElement>("input.mana-chat-rename");
        input?.focus();
        input?.select();
      });
    } else confirmDeleteChat(t);
  }

  private async saveRename(t: ThreadRow, value: string): Promise<void> {
    if (this.renamingId !== t.id) return;
    this.renamingId = null;
    await renameChat(t, value);
  }

  private toggle(key: string): void {
    const next = new Set(this.open);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.open = next;
    try { localStorage.setItem(OPEN_KEY, JSON.stringify([...next])); } catch {}
  }

  private openThread(t: ThreadRow): void {
    this.dispatchEvent(new CustomEvent("thread-open", { detail: { id: t.id, tool: threadTool(t) }, bubbles: true, composed: true }));
  }

  private onPin(e: Event, t: ThreadRow): void {
    e.stopPropagation();
    void togglePin(t);
  }

  private section(key: string, label: string, body: () => unknown) {
    const isOpen = this.open.has(key);
    return html`<div class="mana-chats-section">
      <button type="button" class="mana-chats-heading" aria-expanded=${isOpen} @click=${() => this.toggle(key)}>
        <span>${label}</span>
        <sc-icon name=${isOpen ? "lucide-chevron-down" : "lucide-chevron-right"}></sc-icon>
      </button>
      ${isOpen ? body() : nothing}
    </div>`;
  }

  /** His running conversation with Mana: always first, with nothing to rename, pin or delete. */
  private mainRow(t: ThreadRow | undefined, current: number | null, fresh: boolean) {
    const active = t ? current === t.id : current == null && !fresh;
    return html`<div class="mana-chat-row ${active ? "is-active" : ""}">
      <button type="button" class="mana-chat-open" aria-current=${active ? "true" : nothing}
        @click=${() => this.dispatchEvent(new CustomEvent("thread-open", { detail: { id: t?.id ?? null, tool: null }, bubbles: true, composed: true }))}>
        <span class="mana-sidebar-label">Mana</span>
        ${t ? html`<span class="mana-chat-when">${whenLabel(t.last_msg_at)}</span>` : nothing}
      </button>
    </div>`;
  }

  private row(t: ThreadRow, current: number | null) {
    const pinned = t.pinned_at != null;
    if (this.renamingId === t.id) {
      return html`<div class="mana-chat-row is-active">
        <input class="mana-chat-rename" aria-label="Chat name" .value=${t.title ?? ""}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === "Enter") { e.preventDefault(); void this.saveRename(t, (e.target as HTMLInputElement).value); }
            else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.renamingId = null; }
          }}
          @blur=${(e: FocusEvent) => void this.saveRename(t, (e.target as HTMLInputElement).value)} />
      </div>`;
    }
    return html`<div class="mana-chat-row ${current === t.id ? "is-active" : ""} ${this.menu?.thread.id === t.id ? "is-menu" : ""}"
      @contextmenu=${(e: MouseEvent) => this.onContextMenu(e, t)}>
      <button type="button" class="mana-chat-open" title=${threadLabel(t)} aria-current=${current === t.id ? "true" : nothing}
        @click=${() => this.openThread(t)}>
        ${t.group ? html`<sc-icon name="lucide-messages-square" title="Group chat"></sc-icon>` : nothing}
        <span class="mana-sidebar-label">${threadLabel(t)}</span>
        <span class="mana-chat-when">${whenLabel(t.last_msg_at)}</span>
      </button>
      <button type="button" class="mana-chat-pin ${pinned ? "is-pinned" : ""}" aria-label=${pinned ? "Unpin chat" : "Pin chat"}
        title=${pinned ? "Unpin" : "Pin"} @click=${(e: Event) => this.onPin(e, t)}>
        <sc-icon name=${pinned ? "lucide-pin-off" : "lucide-pin"}></sc-icon>
      </button>
    </div>`;
  }

  private renderMenu() {
    const m = this.menu;
    if (!m) return nothing;
    return html`<div class="mana-chat-menu" role="menu" style="left:${m.x}px;top:${m.y}px">
      ${chatMenuItems(m.thread, (action) => this.menuAction(action))}
    </div>`;
  }

  override render() {
    const { threads: all, currentThreadId, oneChat, freshChat } = manaStore.getState();
    const threads = all.filter((t) => !t.main);
    const pinned = threads.filter((t) => t.pinned_at != null).sort((a, b) => (b.pinned_at ?? 0) - (a.pinned_at ?? 0));
    const recents = threads.slice(0, this.recentsShown);
    const q = this.query.trim().toLowerCase();
    if (q) {
      const hits = threads.filter((t) => threadLabel(t).toLowerCase().includes(q));
      return html`
        ${hits.length ? hits.map((t) => this.row(t, currentThreadId)) : html`<p class="mana-chats-empty">No chats match "${this.query.trim()}"</p>`}
        ${this.renderMenu()}
      `;
    }

    return html`
      ${oneChat ? this.mainRow(all.find((t) => t.main === 1), currentThreadId, freshChat) : nothing}
      ${pinned.length
        ? this.section("pinned", "Pinned", () => pinned.map((t) => this.row(t, currentThreadId)))
        : nothing}
      ${this.section("recents", oneChat ? "Other chats" : "Recents", () => html`
        ${recents.length ? recents.map((t) => this.row(t, currentThreadId)) : html`<p class="mana-chats-empty">No ${oneChat ? "other " : ""}chats yet</p>`}
        ${threads.length > this.recentsShown
          ? html`<button type="button" class="mana-chats-more" @click=${() => { this.recentsShown += RECENTS_STEP; }}>Show more</button>`
          : nothing}
      `)}
      ${this.renderMenu()}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sidebar-threads": SidebarThreads;
  }
}
