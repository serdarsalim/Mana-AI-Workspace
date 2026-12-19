/*
 * Vendored from Shoelace (https://github.com/shoelace-style/shoelace)
 * Licensed under Apache License 2.0
 * Modified for the Mana cockpit: renamed to sc-*, stripped unused deps.
 *
 * Menu container — Shoelace API: emits `sc-select` (renamed from sl-select)
 * when a child sc-menu-item is activated, with `detail.item`.
 */
import { LitElement, html, css } from "lit";
import { customElement } from "lit/decorators.js";
import type { ScMenuItem } from "./sc-menu-item.js";

@customElement("sc-menu")
export class ScMenu extends LitElement {
  static override styles = css`
    :host {
      display: block;
      background: var(--sc-menu-bg, #ffffff);
      border: 1px solid var(--sc-menu-border, #e5e7eb);
      border-radius: var(--sc-menu-radius, 6px);
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.08);
      padding: 4px;
      min-width: 160px;
    }
  `;

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "menu");
    this.addEventListener("click", this.onClick);
    this.addEventListener("keydown", this.onKeydown);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.removeEventListener("click", this.onClick);
    this.removeEventListener("keydown", this.onKeydown);
  }

  private items(): ScMenuItem[] {
    return Array.from(
      this.querySelectorAll("sc-menu-item"),
    ) as unknown as ScMenuItem[];
  }

  private onClick = (e: Event) => {
    const target = e
      .composedPath()
      .find(
        (n) =>
          (n as HTMLElement).tagName?.toLowerCase() === "sc-menu-item",
      ) as ScMenuItem | undefined;
    if (!target || target.disabled) return;
    this.dispatchEvent(
      new CustomEvent("sc-select", {
        bubbles: true,
        composed: true,
        detail: { item: target },
      }),
    );
  };

  private onKeydown = (e: KeyboardEvent) => {
    const items = this.items().filter((i) => !i.disabled);
    if (!items.length) return;
    const active = document.activeElement as HTMLElement | null;
    const idx = active ? items.indexOf(active as unknown as ScMenuItem) : -1;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = items[(idx + 1) % items.length];
      next?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = items[(idx - 1 + items.length) % items.length];
      prev?.focus();
    } else if (e.key === "Enter" || e.key === " ") {
      if (active && active.tagName.toLowerCase() === "sc-menu-item") {
        e.preventDefault();
        (active as HTMLElement).click();
      }
    }
  };

  override render() {
    return html`<slot></slot>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sc-menu": ScMenu;
  }
}
