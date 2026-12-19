/*
 * Vendored from Shoelace (https://github.com/shoelace-style/shoelace)
 * Licensed under Apache License 2.0
 * Modified for the Mana cockpit: renamed to sc-*, stripped unused deps.
 *
 * Single-select dropdown. Public API mirrors Shoelace sl-select:
 * `value` (string), `placeholder`, `size`, `label`, `disabled`, `clearable`,
 * `sc-change` event. Multi-select is omitted for now.
 * TODO: implement `multiple` mode and tag-style display when needed.
 */
import { LitElement, html, css } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";
import type { ScOption } from "./sc-option.js";
import "./sc-popup.js";

export type ScSelectSize = "small" | "medium" | "large";

@customElement("sc-select")
export class ScSelect extends LitElement {
  static override styles = css`
    :host {
      display: block;
      position: relative;
    }
    .form-control {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .label {
      font-size: 13px;
      color: var(--sc-input-label, #374151);
    }
    .help-text {
      font-size: 12px;
      color: var(--sc-input-help, #6b7280);
    }
    .combobox {
      display: flex;
      align-items: center;
      gap: 6px;
      border: 1px solid var(--sc-input-border, #d1d5db);
      border-radius: 6px;
      background: var(--sc-input-bg, #ffffff);
      padding: 0 8px;
      cursor: pointer;
      user-select: none;
      min-height: 34px;
      font-size: 14px;
    }
    .combobox--small {
      min-height: 28px;
      font-size: 12px;
    }
    .combobox--large {
      min-height: 40px;
      font-size: 16px;
    }
    .combobox:focus-visible {
      outline: none;
      border-color: var(--sc-primary, #2563eb);
      box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
    }
    .display {
      flex: 1;
      padding: 4px 0;
      color: inherit;
    }
    .placeholder {
      color: #9ca3af;
    }
    .caret {
      width: 0;
      height: 0;
      border-left: 4px solid transparent;
      border-right: 4px solid transparent;
      border-top: 4px solid currentColor;
      opacity: 0.6;
    }
    .listbox {
      position: absolute;
      top: 100%;
      left: 0;
      right: 0;
      margin-top: 4px;
      background: var(--sc-menu-bg, #ffffff);
      border: 1px solid var(--sc-menu-border, #e5e7eb);
      border-radius: 6px;
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.08);
      padding: 4px;
      z-index: 1000;
      max-height: 240px;
      overflow: auto;
    }
    .icon-btn {
      border: none;
      background: none;
      cursor: pointer;
      padding: 2px 4px;
      color: inherit;
      opacity: 0.6;
    }
    .icon-btn:hover {
      opacity: 1;
    }
  `;

  @property() value = "";
  @property() placeholder = "";
  @property() size: ScSelectSize = "medium";
  @property() label = "";
  @property({ attribute: "help-text" }) helpText = "";
  @property() name = "";
  @property({ type: Boolean, reflect: true }) disabled = false;
  @property({ type: Boolean }) clearable = false;
  @property({ type: Boolean, reflect: true }) open = false;

  @state() private displayLabel = "";

  @query(".combobox") private combobox!: HTMLElement;

  override connectedCallback() {
    super.connectedCallback();
    document.addEventListener("mousedown", this.onDocMouseDown);
    document.addEventListener("keydown", this.onDocKeydown);
    queueMicrotask(() => this.syncSelection());
  }
  override disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("mousedown", this.onDocMouseDown);
    document.removeEventListener("keydown", this.onDocKeydown);
  }

  override updated(changed: Map<string | number | symbol, unknown>) {
    if (changed.has("value")) this.syncSelection();
  }

  private options(): ScOption[] {
    return Array.from(
      this.querySelectorAll("sc-option"),
    ) as unknown as ScOption[];
  }

  private syncSelection() {
    let label = "";
    for (const opt of this.options()) {
      const selected = opt.value === this.value;
      opt.selected = selected;
      if (selected) label = opt.getTextLabel();
    }
    this.displayLabel = label;
  }

  private toggle() {
    if (this.disabled) return;
    this.open = !this.open;
  }
  private close() {
    this.open = false;
  }

  private onDocMouseDown = (e: MouseEvent) => {
    if (!this.open) return;
    if (!this.contains(e.target as Node)) this.close();
  };
  private onDocKeydown = (e: KeyboardEvent) => {
    if (!this.open) return;
    if (e.key === "Escape") {
      this.close();
      this.combobox?.focus();
    }
  };

  private onListboxClick = (e: Event) => {
    const path = e.composedPath();
    const opt = path.find(
      (n) => (n as HTMLElement).tagName?.toLowerCase() === "sc-option",
    ) as ScOption | undefined;
    if (!opt || opt.disabled) return;
    this.value = opt.value;
    this.dispatchEvent(
      new CustomEvent("sc-change", { bubbles: true, composed: true }),
    );
    this.close();
    this.combobox?.focus();
  };

  private onClear = (e: Event) => {
    e.stopPropagation();
    this.value = "";
    this.dispatchEvent(
      new CustomEvent("sc-clear", { bubbles: true, composed: true }),
    );
    this.dispatchEvent(
      new CustomEvent("sc-change", { bubbles: true, composed: true }),
    );
  };

  private onComboKeydown = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
      e.preventDefault();
      this.open = true;
    }
  };

  override render() {
    const hasValue = !!this.value;
    return html`
      <div class="form-control">
        ${this.label ? html`<label class="label">${this.label}</label>` : null}
        <div
          class=${classMap({
            combobox: true,
            [`combobox--${this.size}`]: true,
          })}
          tabindex=${this.disabled ? "-1" : "0"}
          role="combobox"
          aria-expanded=${this.open ? "true" : "false"}
          aria-haspopup="listbox"
          @click=${this.toggle}
          @keydown=${this.onComboKeydown}
        >
          <span
            class=${classMap({ display: true, placeholder: !hasValue })}
          >
            ${hasValue ? this.displayLabel : this.placeholder}
          </span>
          ${this.clearable && hasValue
            ? html`<button
                type="button"
                class="icon-btn"
                aria-label="Clear"
                @click=${this.onClear}
              >
                &times;
              </button>`
            : null}
          <span class="caret"></span>
        </div>
        ${this.open
          ? html`<div
              class="listbox"
              role="listbox"
              @click=${this.onListboxClick}
            >
              <slot></slot>
            </div>`
          : html`<div hidden><slot></slot></div>`}
        ${this.helpText
          ? html`<small class="help-text">${this.helpText}</small>`
          : null}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sc-select": ScSelect;
  }
}
