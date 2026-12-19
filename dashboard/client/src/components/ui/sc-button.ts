/*
 * Vendored from Shoelace (https://github.com/shoelace-style/shoelace)
 * Licensed under Apache License 2.0
 * Modified for the Mana cockpit: renamed to sc-*, stripped unused deps.
 *
 * Implementation note: the Shoelace source pulls in 8+ internal helpers
 * (form-controller, slot-controller, localize, watch, base element). Rather
 * than vendor all of that, this is a minimal Lit re-implementation that
 * preserves the public Shoelace API (variants, sizes, slots, events).
 * TODO: vendor form-controller properly when a form needs sc-button submission.
 */
import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";

export type ScButtonVariant =
  | "default"
  | "primary"
  | "success"
  | "neutral"
  | "warning"
  | "danger"
  | "text";

export type ScButtonSize = "small" | "medium" | "large";

@customElement("sc-button")
export class ScButton extends LitElement {
  static override styles = css`
    :host {
      display: inline-block;
      box-sizing: border-box;
    }
    .button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.5em;
      border: 1px solid var(--sc-button-border, #d1d5db);
      border-radius: var(--sc-button-radius, 6px);
      background: var(--sc-button-bg, #ffffff);
      color: var(--sc-button-color, #111827);
      font: inherit;
      font-weight: 500;
      line-height: 1;
      cursor: pointer;
      user-select: none;
      transition:
        background-color 120ms ease,
        border-color 120ms ease,
        color 120ms ease,
        box-shadow 120ms ease;
      padding: 0.5em 0.9em;
    }
    .button:hover:not(.button--disabled) {
      background: var(--sc-button-bg-hover, #f3f4f6);
    }
    .button:focus-visible {
      outline: 2px solid var(--sc-button-focus, #2563eb);
      outline-offset: 2px;
    }
    .button--small {
      font-size: 12px;
      padding: 0.35em 0.7em;
    }
    .button--medium {
      font-size: 14px;
    }
    .button--large {
      font-size: 16px;
      padding: 0.6em 1.1em;
    }
    .button--primary {
      background: var(--sc-primary, #2563eb);
      border-color: var(--sc-primary, #2563eb);
      color: #ffffff;
    }
    .button--primary:hover:not(.button--disabled) {
      background: var(--sc-primary-hover, #1d4ed8);
    }
    .button--success {
      background: #16a34a;
      border-color: #16a34a;
      color: #ffffff;
    }
    .button--warning {
      background: #d97706;
      border-color: #d97706;
      color: #ffffff;
    }
    .button--danger {
      background: #dc2626;
      border-color: #dc2626;
      color: #ffffff;
    }
    .button--neutral {
      background: #374151;
      border-color: #374151;
      color: #ffffff;
    }
    .button--text {
      background: transparent;
      border-color: transparent;
      color: var(--sc-primary, #2563eb);
    }
    .button--text:hover:not(.button--disabled) {
      background: rgba(37, 99, 235, 0.08);
    }
    .button--pill {
      border-radius: 9999px;
    }
    .button--circle {
      border-radius: 9999px;
      padding: 0.5em;
      aspect-ratio: 1 / 1;
    }
    .button--caret::after {
      content: "";
      width: 0;
      height: 0;
      border-left: 4px solid transparent;
      border-right: 4px solid transparent;
      border-top: 4px solid currentColor;
      margin-left: 0.25em;
    }
    .button--loading {
      cursor: wait;
    }
    .button--disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .button__prefix,
    .button__suffix {
      display: inline-flex;
      align-items: center;
    }
  `;

  @property({ reflect: true }) variant: ScButtonVariant = "default";
  @property({ reflect: true }) size: ScButtonSize = "medium";
  @property({ type: Boolean, reflect: true }) caret = false;
  @property({ type: Boolean, reflect: true }) disabled = false;
  @property({ type: Boolean, reflect: true }) loading = false;
  @property({ type: Boolean, reflect: true }) pill = false;
  @property({ type: Boolean, reflect: true }) circle = false;
  @property() type: "button" | "submit" | "reset" = "button";
  @property() name = "";
  @property() value = "";
  @property() href = "";
  @property() target?: "_blank" | "_parent" | "_self" | "_top";
  @property() rel = "noreferrer noopener";

  override render() {
    const isLink = !!this.href;
    const classes = classMap({
      button: true,
      [`button--${this.variant}`]: true,
      [`button--${this.size}`]: true,
      "button--caret": this.caret,
      "button--disabled": this.disabled,
      "button--loading": this.loading,
      "button--pill": this.pill,
      "button--circle": this.circle,
    });

    const inner = html`
      <span class="button__prefix"><slot name="prefix"></slot></span>
      <slot></slot>
      <span class="button__suffix"><slot name="suffix"></slot></span>
    `;

    if (isLink) {
      return html`<a
        class=${classes}
        href=${this.disabled ? "javascript:void(0)" : this.href}
        target=${this.target ?? "_self"}
        rel=${this.target ? this.rel : ""}
        role="button"
        aria-disabled=${this.disabled ? "true" : "false"}
        >${inner}</a
      >`;
    }
    return html`<button
      class=${classes}
      type=${this.type}
      name=${this.name}
      value=${this.value}
      ?disabled=${this.disabled}
    >
      ${inner}
    </button>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sc-button": ScButton;
  }
}
