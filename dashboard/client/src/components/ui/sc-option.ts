/*
 * Vendored from Shoelace (https://github.com/shoelace-style/shoelace)
 * Licensed under Apache License 2.0
 * Modified for the Mana cockpit: renamed to sc-*, stripped unused deps.
 */
import { LitElement, html, css } from "lit";
import { customElement, property } from "lit/decorators.js";

@customElement("sc-option")
export class ScOption extends LitElement {
  static override styles = css`
    :host {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      cursor: pointer;
      font-size: 14px;
      border-radius: 4px;
      color: var(--sc-option-color, #111827);
    }
    :host(:hover:not([disabled])),
    :host([current]) {
      background: var(--sc-option-hover, #f3f4f6);
    }
    :host([selected]) {
      background: var(--sc-option-selected, #e0e7ff);
      font-weight: 500;
    }
    :host([disabled]) {
      opacity: 0.5;
      cursor: not-allowed;
    }
  `;

  @property() value = "";
  @property({ type: Boolean, reflect: true }) disabled = false;
  @property({ type: Boolean, reflect: true }) selected = false;
  @property({ type: Boolean, reflect: true }) current = false;

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("role", "option");
  }

  /** Returns the text content used as the display label. */
  getTextLabel(): string {
    return (this.textContent ?? "").trim();
  }

  override render() {
    return html`
      <slot name="prefix"></slot>
      <slot></slot>
      <slot name="suffix"></slot>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sc-option": ScOption;
  }
}
