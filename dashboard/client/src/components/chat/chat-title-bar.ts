// The open chat's title, in the header above the chat pane, with a ▾ menu
// (Pin, Rename, Delete). Rename (or a double-click on the title) edits it in place.
// Given `tools` (phones, where the sidebar is hidden), it also shows the icon
// of the tool the chat belongs to: a new chat belongs to the open tool.
// The button at the right end is the same as Cmd+N: back to the running
// conversation with Mana, or a new chat for who has none.

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore, openGroup } from "@/store/mana-store";
import { groupMembers } from "@shared/lib/group-chat";
import { bindStore } from "@/store/lit-binding";
import { GENERAL_TOOL, threadTool, type SidebarTool } from "./sidebar-threads";
import { chatMenuItems, confirmDeleteChat, renameChat, threadLabel, togglePin, type ChatAction } from "./chat-actions";

@customElement("chat-title-bar")
export class ChatTitleBar extends TailwindElement {
  @property({ attribute: false }) tools: ReadonlyArray<SidebarTool> | null = null;
  /** In the desktop chat box: Mana's avatar and name, the chat title under it. */
  @property({ type: Boolean }) box = false;
  @state() private menuOpen = false;
  @state() private renaming = false;

  private unsubThreads?: () => void;
  private unsubCurrent?: () => void;
  private unsubMode?: () => void;
  private unsubGroup?: () => void;

  private onOutside = (e: Event): void => {
    if (this.menuOpen && !e.composedPath().includes(this)) this.menuOpen = false;
  };
  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.menuOpen) { e.preventDefault(); this.menuOpen = false; }
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubThreads = bindStore(this, manaStore, (s) => s.threads);
    this.unsubCurrent = bindStore(this, manaStore, (s) => s.currentThreadId);
    this.unsubMode = bindStore(this, manaStore, (s) => s.rightPaneMode);
    this.unsubGroup = bindStore(this, manaStore, (s) => s.freshGroup);
    // Memoized: whichever of this and the sidebar mounts first loads the chats
    // (on phones the sidebar may not be mounted at all).
    void manaStore.getState().initThreads();
    document.addEventListener("pointerdown", this.onOutside, true);
    document.addEventListener("keydown", this.onKey);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubThreads?.();
    this.unsubCurrent?.();
    this.unsubMode?.();
    this.unsubGroup?.();
    document.removeEventListener("pointerdown", this.onOutside, true);
    document.removeEventListener("keydown", this.onKey);
  }

  private current() {
    const { threads, currentThreadId } = manaStore.getState();
    return currentThreadId == null ? null : threads.find((t) => t.id === currentThreadId) ?? null;
  }

  private run(action: ChatAction): void {
    const t = this.current();
    this.menuOpen = false;
    if (!t) return;
    if (action === "pin") void togglePin(t);
    else if (action === "delete") confirmDeleteChat(t);
    else {
      this.renaming = true;
      void this.updateComplete.then(() => {
        const input = this.querySelector("input");
        input?.focus();
        input?.select();
      });
    }
  }

  private async save(value: string): Promise<void> {
    const t = this.current();
    if (!this.renaming) return;
    this.renaming = false;
    if (t) await renameChat(t, value);
  }

  private toolIcon(t: ReturnType<ChatTitleBar["current"]>) {
    if (!this.tools) return nothing;
    const key = t ? threadTool(t) : manaStore.getState().rightPaneMode;
    const tool = (key && this.tools.find((x) => x.key === key)) || GENERAL_TOOL;
    return html`<sc-icon class="mana-chat-title-tool" name="lucide-${tool.icon}" title=${tool.label} aria-label=${`In ${tool.label}`}></sc-icon>`;
  }

  /** From another chat, the way back to the running conversation. A new chat starts from the button below the box; who
   *  has no running conversation starts one here. */
  private newChatButton() {
    const { oneChat, currentThreadId, freshChat } = manaStore.getState();
    if (oneChat) {
      if (!freshChat && (currentThreadId == null || this.current()?.main)) return nothing;
      return html`<button type="button" class="mana-chat-back" title="Your running conversation"
        @click=${() => document.dispatchEvent(new CustomEvent("mana-main-chat"))}>Back to Mana</button>`;
    }
    return html`<button type="button" class="mana-chat-title-btn mana-chat-new-btn" aria-label="New chat" title="New chat (⌘N)"
      @click=${() => document.dispatchEvent(new CustomEvent("mana-new-chat"))}>
      <sc-icon name="lucide-square-pen"></sc-icon>
    </button>`;
  }

  // The desktop chat box's header: Mana's face and name, the chat's title under
  // it. A click on the name opens the chat's menu, as in a messenger.
  private renderBox(t: ReturnType<ChatTitleBar["current"]>) {
    const { oneChat, freshChat } = manaStore.getState();
    const group = openGroup(manaStore.getState());
    const name = group ? groupMembers(group).map((m) => m.name).join(" and ") : "Mana";
    const stranger = group && !group.knows ? " · without your context" : "";
    return html`<div class="mana-chat-titlebar is-box">
      <span class="mana-chat-avatar" aria-hidden="true">${group
        ? html`<sc-icon name="lucide-messages-square"></sc-icon>`
        : html`<img src=${import.meta.env.BASE_URL + "office-avatars/mana-owl.webp"} alt="" />`}</span>
      ${t && !t.main
        ? html`<button type="button" class="mana-chat-who" aria-label="Chat options" aria-haspopup="menu" aria-expanded=${this.menuOpen}
            title="Chat options" @click=${() => { this.menuOpen = !this.menuOpen; }}>
            <span class="mana-chat-who-name">${name}</span>
            <span class="mana-chat-who-sub"><span>${threadLabel(t)}${stranger}</span><sc-icon name="lucide-chevron-down"></sc-icon></span>
          </button>`
        : html`<span class="mana-chat-who ${oneChat && !freshChat ? "is-main" : ""}"><span class="mana-chat-who-name">${name}</span><span class="mana-chat-who-sub">${group ? `New group chat${stranger}` : oneChat && !freshChat ? "Private assistant" : "New chat"}</span></span>`}
      ${this.menuOpen && t && !t.main ? html`<div class="mana-chat-menu is-anchored" role="menu">${chatMenuItems(t, (a) => this.run(a))}</div>` : nothing}
      ${this.newChatButton()}
    </div>`;
  }

  override render() {
    const t = this.current();
    if (this.box && !this.renaming) return this.renderBox(t);
    const { oneChat, freshChat } = manaStore.getState();
    if (!t || t.main) return html`<div class="mana-chat-titlebar">${this.toolIcon(t)}<span class="mana-chat-title is-new">${openGroup(manaStore.getState()) ? "New group chat" : oneChat && !freshChat ? "Mana" : "New chat"}</span>${this.newChatButton()}</div>`;
    if (this.renaming) {
      return html`<input class="mana-chat-title-input" aria-label="Chat name" .value=${t.title ?? ""}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Enter") { e.preventDefault(); void this.save((e.target as HTMLInputElement).value); }
          else if (e.key === "Escape") { e.preventDefault(); this.renaming = false; }
        }}
        @blur=${(e: FocusEvent) => void this.save((e.target as HTMLInputElement).value)} />`;
    }
    return html`<div class="mana-chat-titlebar">
      ${this.toolIcon(t)}
      <span class="mana-chat-title" title="Double-click to rename" @dblclick=${() => this.run("rename")}>${threadLabel(t)}</span>
      <button type="button" class="mana-chat-title-btn" aria-label="Chat options" aria-haspopup="menu" aria-expanded=${this.menuOpen}
        @click=${() => { this.menuOpen = !this.menuOpen; }}>
        <sc-icon name="lucide-chevron-down"></sc-icon>
      </button>
      ${this.menuOpen ? html`<div class="mana-chat-menu is-anchored" role="menu">${chatMenuItems(t, (a) => this.run(a))}</div>` : nothing}
      ${this.newChatButton()}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "chat-title-bar": ChatTitleBar;
  }
}
