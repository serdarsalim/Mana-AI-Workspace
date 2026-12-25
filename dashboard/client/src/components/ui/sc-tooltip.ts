/*
 * Vendored from Shoelace (https://github.com/shoelace-style/shoelace)
 * Licensed under Apache License 2.0
 * Modified for the Mana cockpit: renamed to sc-*, stripped unused deps.
 *
 * Shows a tooltip on hover/focus of the slotted trigger. Public API mirrors
 * Shoelace: `content`, `placement`, `disabled`, `trigger` (space-separated
 * list), plus `sc-show`/`sc-hide` events. Content of more than one line goes in
 * the `content` slot, with `--sc-tooltip-white-space: normal` and a
 * `--sc-tooltip-max-width`.
 */
import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { ScPopupPlacement } from "./sc-popup.js";
import "./sc-popup.js";

export type ScTooltipTrigger = "hover" | "focus" | "click" | "manual";

@customElement("sc-tooltip")
export class ScTooltip extends LitElement {
  static override styles = css`
    :host {
      display: contents;
    }
    .tooltip {
      background: var(--sc-tooltip-bg, #111827);
      color: var(--sc-tooltip-color, #ffffff);
      font-size: 12px;
      padding: var(--sc-tooltip-padding, 4px 8px);
      border: var(--sc-tooltip-border, none);
      border-radius: var(--sc-tooltip-radius, 4px);
      box-shadow: var(--sc-tooltip-shadow, none);
      width: max-content;
      max-width: var(--sc-tooltip-max-width, 240px);
      pointer-events: none;
      white-space: var(--sc-tooltip-white-space, nowrap);
    }
    /* Closed, it takes no room: a hidden box still widens whatever scrolls around it. */
    :host(:not([open])) .tooltip {
      display: none;
    }
  `;

  @property() content = "";
  @property() placement: ScPopupPlacement = "top";
  @property({ type: Boolean, reflect: true }) disabled = false;
  @property() trigger = "hover focus";
  @property({ type: Number }) distance = 6;
  @property({ type: Boolean, reflect: true }) open = false;

  private triggers(): Set<ScTooltipTrigger> {
    return new Set(
      this.trigger.split(" ").filter(Boolean) as ScTooltipTrigger[],
    );
  }

  override connectedCallback() {
    super.connectedCallback();
    this.addEventListener("mouseenter", this.onEnter);
    this.addEventListener("mouseleave", this.onLeave);
    this.addEventListener("focusin", this.onEnter);
    this.addEventListener("focusout", this.onLeave);
    this.addEventListener("click", this.onClick);
  }
  override disconnectedCallback() {
    super.disconnectedCallback();
    this.removeEventListener("mouseenter", this.onEnter);
    this.removeEventListener("mouseleave", this.onLeave);
    this.removeEventListener("focusin", this.onEnter);
    this.removeEventListener("focusout", this.onLeave);
    this.removeEventListener("click", this.onClick);
  }

  show() {
    if (this.disabled || this.open) return;
    this.open = true;
    this.dispatchEvent(
      new CustomEvent("sc-show", { bubbles: true, composed: true }),
    );
  }
  hide() {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(
      new CustomEvent("sc-hide", { bubbles: true, composed: true }),
    );
  }

  private onEnter = (e: Event) => {
    const t = this.triggers();
    if (e.type.startsWith("mouse") && t.has("hover")) this.show();
    else if (e.type.startsWith("focus") && t.has("focus")) this.show();
  };
  private onLeave = (e: Event) => {
    const t = this.triggers();
    if (e.type.startsWith("mouse") && t.has("hover")) this.hide();
    else if (e.type.startsWith("focus") && t.has("focus")) this.hide();
  };
  private onClick = () => {
    if (this.triggers().has("click")) this.open ? this.hide() : this.show();
  };

  override render() {
    return html`
      <sc-popup
        ?active=${this.open && !this.disabled}
        placement=${this.placement}
        distance=${this.distance}
      >
        <span slot="anchor"><slot></slot></span>
        <div class="tooltip" role="tooltip"><slot name="content">${this.content}</slot></div>
      </sc-popup>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sc-tooltip": ScTooltip;
  }
}
