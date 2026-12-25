// Settings, as an app pane: it opens in the app card beside the sidebar like
// Finance or Goals, with its sections as tabs along the top (Finance's tab
// style). Done and Esc send `settings-close`; mana-app takes you back to the
// app you came from.

import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";

import "./settings-general";
import "./settings-notifications";
import "./settings-memory";
import "./settings.css";
import { hearsKeys } from "@/lib/desktop";

// Only what the owner changes. The Workshop's agent instructions aren't a tab:
// the owner asks Mana in chat and it edits them (companion-docs).
type Section = "general" | "notifications" | "memory";

const NAV: Array<{ id: Section; label: string }> = [
  { id: "general", label: "General" },
  { id: "notifications", label: "Notifications" },
  { id: "memory", label: "Memory" },
];

// The tab you were on, for this visit: leaving Settings and coming back
// lands on the same tab.
let lastSection: Section = "general";

@customElement("settings-page")
export class SettingsPage extends TailwindElement {
  @state() private active: Section = lastSection;

  override connectedCallback(): void {
    super.connectedCallback();
    // Capture: this runs before the shell's own Esc closes a menu or the
    // search, so it can tell that Esc was meant for them.
    document.addEventListener("keydown", this.handleKeydown, true);
    this.tellMana();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("keydown", this.handleKeydown, true);
  }

  private handleKeydown = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || e.defaultPrevented || !hearsKeys(this)) return;
    // An open dialog, menu, the search or the chat takes its own Esc.
    if (document.querySelector("sc-dialog[open], dialog[open], .mana-account-menu, thread-search, [role=menu]")) return;
    const path = e.composedPath();
    if (path.some((n) => n instanceof Element && n.closest?.(".mana-chat-card, input, textarea, select, [contenteditable=true]"))) return;
    this.requestClose();
  };

  private select(id: Section): void {
    this.active = id;
    lastSection = id;
    this.tellMana();
  }

  // Mana's chat knows which screen is open.
  private tellMana(): void {
    const label = NAV.find((n) => n.id === this.active)?.label ?? "";
    manaStore.getState().setViewContext({ tool: "settings", summary: `Settings · ${label}` });
  }

  private requestClose(): void {
    this.dispatchEvent(new CustomEvent("settings-close", { bubbles: true, composed: true }));
  }

  private renderActive() {
    if (this.active === "general") return html`<settings-general></settings-general>`;
    if (this.active === "notifications") return html`<settings-notifications></settings-notifications>`;
    if (this.active === "memory") return html`<settings-memory></settings-memory>`;
    return nothing;
  }

  override render() {
    return html`
      <div class="set-shell">
        <header class="set-toolbar">
          <div class="set-toolbar-inner by-lights [--lead:20px] [--cap:52rem]">
            <h1 class="page-name set-title">Settings</h1>
            <nav class="set-tabs" aria-label="Settings sections">
              ${NAV.map((n) => html`<button type="button" class="set-tab" aria-pressed=${this.active === n.id}
                @click=${() => this.select(n.id)}>${n.label}</button>`)}
            </nav>
            <!-- A labelled button reads as the way out; a bare × in the corner was easy to miss. -->
            <button type="button" class="page-name set-done" title="Back to where you were (Esc)" @click=${() => this.requestClose()}>
              Done<kbd>Esc</kbd>
            </button>
          </div>
        </header>
        <div class="set-scroll">
          <div class="set-page">${this.renderActive()}</div>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "settings-page": SettingsPage;
  }
}
