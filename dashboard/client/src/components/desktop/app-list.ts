// The list of every app, a glass panel over the desktop: a search field and the apps in the order he put them on the
// Tools page. It opens from the last icon in the Dock, and closes on a pick, Escape or a press outside.

import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { TailwindElement } from "@/base/tailwind-element";
import type { ToolInfo } from "@/api/client";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import { appsInOrder, searchApps } from "@/lib/app-list";
import { showApps } from "@/lib/desktop";
import { startLiveDrag, type LiveDragState } from "@/lib/live-reorder";
import { overSidebar, sendPin, PIN_DROP, PIN_HOVER } from "@/lib/sidebar-pin";
import { internalToolHref } from "@/lib/tool-routes";
import { openToolContextMenu } from "@/components/tools/tool-context-menu";
import { appTile } from "./app-tile";

const COLUMNS = 7;

@customElement("mana-app-list")
export class ManaAppList extends TailwindElement {
  @state() private query = "";
  /** The app Enter opens and the arrows move. */
  @state() private at = 0;
  /** An app on its way to the Dock. */
  @state() private lifted: { app: ToolInfo; drag: LiveDragState } | null = null;
  private unsub?: () => void;
  private stopDrag?: () => void;
  private dragged = false;
  private back: Element | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.back = document.activeElement;
    void manaStore.getState().loadTools();
    this.unsub = bindStore(this, manaStore, (s) => [s.tools, s.settings]);
    document.addEventListener("pointerdown", this.onOutside, true);
    addEventListener("keydown", this.onKey, true);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    this.stopDrag?.();
    document.removeEventListener("pointerdown", this.onOutside, true);
    removeEventListener("keydown", this.onKey, true);
    if (this.back instanceof HTMLElement && this.back.isConnected && (!document.activeElement || document.activeElement === document.body)) this.back.focus({ preventScroll: true });
  }
  protected override firstUpdated(): void { this.querySelector("input")?.focus({ preventScroll: true }); }

  private onOutside = (e: PointerEvent): void => {
    const at = e.target as Element;
    if (!this.contains(at) && !at.closest("[data-app-list], [role=menu]")) showApps(false);
  };
  private shown(): ToolInfo[] { return this.query.trim() ? searchApps(appsInOrder(), this.query) : appsInOrder(); }

  private onKey = (e: KeyboardEvent): void => {
    if (document.querySelector("body > [role=menu]")) return; // an app's own menu is open over the list
    const move = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS }[e.key];
    if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      if (this.query) { this.query = ""; this.at = 0; } else showApps(false);
    } else if (move && !(this.query && Math.abs(move) === 1)) {
      e.preventDefault(); e.stopPropagation();
      const next = this.at + move;
      if (next >= 0 && next < this.shown().length) this.at = next;
      void this.updateComplete.then(() => this.querySelector(".mana-apps-item.is-at")?.scrollIntoView({ block: "nearest" }));
    } else if (e.key === "Enter" && !(document.activeElement instanceof HTMLAnchorElement)) {
      e.preventDefault(); e.stopPropagation();
      this.querySelector<HTMLAnchorElement>(".mana-apps-item.is-at")?.click();
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) this.querySelector("input")?.focus({ preventScroll: true });
  };

  private open(e: MouseEvent, app: ToolInfo): void {
    if (this.dragged) { e.preventDefault(); return; }
    if (e.metaKey || e.ctrlKey || e.shiftKey) return; // a tab of its own, as with any link
    showApps(false);
    if (app.type === "link" && app.name !== "settings") return;
    e.preventDefault();
    // Its window comes back where he left it, on the page he left it on.
    this.dispatchEvent(new CustomEvent("mana-open-app", { detail: { app: app.name }, bubbles: true, composed: true }));
  }

  private menu(e: MouseEvent, t: ToolInfo): void {
    e.preventDefault();
    if (t.name === "settings") return;
    openToolContextMenu({
      label: t.label || t.name, pinned: t.placement === "cockpit", dock: true,
      anchor: e.currentTarget as HTMLElement, position: { x: e.clientX, y: e.clientY },
      onToggle: () => manaStore.getState().setToolPlacement(t.name, t.placement === "cockpit" ? "standalone" : "cockpit"),
      onClose: () => {},
    });
  }

  /** Dragging an app out of the list and onto the Dock pins it there. */
  private onPress(e: PointerEvent, app: ToolInfo): void {
    if (e.button !== 0 || !(app.type === "view" && app.panel)) return;
    const el = e.currentTarget as HTMLElement;
    const end = (): void => { removeEventListener("pointermove", move); removeEventListener("pointerup", end); removeEventListener("pointercancel", end); };
    const move = (m: PointerEvent): void => {
      if (m.pointerId !== e.pointerId || Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 6) return;
      end();
      this.dragged = true;
      let over = false;
      this.stopDrag = startLiveDrag({
        start: e, key: app.name, order: [app.name], itemEl: el, items: () => [el], keyOf: () => app.name,
        elsewhere: (x, y) => {
          const now = overSidebar(x, y);
          if (now || over) sendPin(PIN_HOVER, now ? { name: app.name, x, y } : null);
          return (over = now);
        },
        onDropElsewhere: (x, y) => sendPin(PIN_DROP, { name: app.name, x, y }),
        onDrop: () => undefined,
        onChange: (drag) => {
          this.lifted = drag ? { app, drag } : null;
          if (drag) return;
          this.stopDrag = undefined;
          if (over) sendPin(PIN_HOVER, null);
          setTimeout(() => { this.dragged = false; }, 50);
        },
      });
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
  }

  override render() {
    const apps = this.shown(), { lifted } = this;
    const at = Math.min(this.at, apps.length - 1);
    return html`<div class="mana-apps" role="dialog" aria-label="Apps">
        <label class="mana-apps-search">
          <sc-icon name="lucide-search" aria-hidden="true"></sc-icon>
          <input type="search" placeholder="Search" aria-label="Search apps" autocomplete="off" spellcheck="false" .value=${this.query}
            @input=${(e: Event) => { this.query = (e.target as HTMLInputElement).value; this.at = 0; }} />
        </label>
        <div class="mana-apps-grid">
          ${repeat(apps, (t) => t.name, (t, i) => {
            const href = internalToolHref(t) ?? t.target, out = t.type === "link" && t.name !== "settings";
            return html`<a class="mana-apps-item ${i === at ? "is-at" : ""} ${lifted?.app.name === t.name ? "is-gap" : ""}" href=${href}
              target=${out ? "_blank" : nothing} rel=${out ? "noopener" : nothing} draggable="false"
              @pointerdown=${(e: PointerEvent) => this.onPress(e, t)} @click=${(e: MouseEvent) => this.open(e, t)} @contextmenu=${(e: MouseEvent) => this.menu(e, t)}>
              ${appTile(t.name, t.icon || "layout-grid")}<span>${t.label || t.name}</span></a>`;
          })}
          ${apps.length || !this.query ? nothing : html`<p class="mana-apps-none">No apps</p>`}
        </div>
      </div>
      ${lifted ? html`<div class="mana-dock-lifted" aria-hidden="true"
        style=${`left:${lifted.drag.x + (lifted.drag.w - 64) / 2}px;top:${lifted.drag.y + 8}px;width:64px;height:64px`}>${appTile(lifted.app.name, lifted.app.icon || "layout-grid")}</div>` : nothing}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "mana-app-list": ManaAppList;
  }
}
