/*
 * Vendored from Shoelace (https://github.com/shoelace-style/shoelace)
 * Licensed under Apache License 2.0
 * Modified for the Mana cockpit: renamed to sc-*, stripped unused deps.
 *
 * Dropdown combines a trigger (slot="trigger") with a panel of menu content.
 * Public API mirrors Shoelace: `open`, `placement`, `distance`, `show()`,
 * `hide()`, plus `sc-show`/`sc-hide`/`sc-after-show`/`sc-after-hide` events.
 * Auto-closes on outside click, ESC, and (by default) on menu selection.
 */
import { LitElement, html, css } from "lit";
import { customElement, property, query } from "lit/decorators.js";
import type { ScPopupPlacement } from "./sc-popup.js";
import "./sc-popup.js";

@customElement("sc-dropdown")
export class ScDropdown extends LitElement {
  static override styles = css`
    :host {
      display: inline-block;
    }
  `;

  @property({ type: Boolean, reflect: true }) open = false;
  @property() placement: ScPopupPlacement = "bottom-start";
  @property({ type: Number }) distance = 4;
  @property({ type: Boolean, attribute: "stay-open-on-select" })
  stayOpenOnSelect = false;
  @property({ type: Boolean }) disabled = false;

  @query("sc-popup") private popup!: HTMLElement & { active: boolean };

  override connectedCallback() {
    super.connectedCallback();
    document.addEventListener("mousedown", this.onDocMouseDown);
    document.addEventListener("keydown", this.onDocKeydown);
  }
  override disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("mousedown", this.onDocMouseDown);
    document.removeEventListener("keydown", this.onDocKeydown);
  }

  show() {
    if (this.disabled || this.open) return;
    this.open = true;
    this.dispatchEvent(
      new CustomEvent("sc-show", { bubbles: true, composed: true }),
    );
    queueMicrotask(() =>
      this.dispatchEvent(
        new CustomEvent("sc-after-show", { bubbles: true, composed: true }),
      ),
    );
  }
  hide() {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(
      new CustomEvent("sc-hide", { bubbles: true, composed: true }),
    );
    queueMicrotask(() =>
      this.dispatchEvent(
        new CustomEvent("sc-after-hide", { bubbles: true, composed: true }),
      ),
    );
  }
  toggle() {
    this.open ? this.hide() : this.show();
  }

  private onTriggerClick = (e: Event) => {
    e.stopPropagation();
    this.toggle();
  };

  private onDocMouseDown = (e: MouseEvent) => {
    if (!this.open) return;
    if (!this.contains(e.target as Node)) {
      this.hide();
    }
  };

  private onDocKeydown = (e: KeyboardEvent) => {
    if (this.open && e.key === "Escape") this.hide();
  };

  private onSelect = () => {
    if (!this.stayOpenOnSelect) this.hide();
  };

  override render() {
    return html`
      <sc-popup
        ?active=${this.open}
        placement=${this.placement}
        distance=${this.distance}
      >
        <span
          slot="anchor"
          @click=${this.onTriggerClick}
          style="display:inline-flex"
        >
          <slot name="trigger"></slot>
        </span>
        <div class="panel" @sc-select=${this.onSelect}>
          <slot></slot>
        </div>
      </sc-popup>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sc-dropdown": ScDropdown;
  }
}
