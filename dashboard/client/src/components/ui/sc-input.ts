/*
 * Vendored from Shoelace (https://github.com/shoelace-style/shoelace)
 * Licensed under Apache License 2.0
 * Modified for the Mana cockpit: renamed to sc-*, stripped unused deps.
 *
 * Public API mirrors Shoelace sl-input: `value`, `type`, `size`, `placeholder`,
 * `label`, `help-text`, `disabled`, `readonly`, `required`, `clearable`,
 * `password-toggle`, and `sc-input`/`sc-change`/`sc-focus`/`sc-blur` events.
 * TODO: vendor form-controller for native form participation.
 */
import { LitElement, html, css } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";
import { classMap } from "lit/directives/class-map.js";

export type ScInputType =
  | "date"
  | "datetime-local"
  | "email"
  | "number"
  | "password"
  | "search"
  | "tel"
  | "text"
  | "time"
  | "url";

export type ScInputSize = "small" | "medium" | "large";

@customElement("sc-input")
export class ScInput extends LitElement {
  static override styles = css`
    :host {
      display: block;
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
    .input {
      display: flex;
      align-items: center;
      gap: 6px;
      border: 1px solid var(--sc-input-border, #d1d5db);
      border-radius: 6px;
      background: var(--sc-input-bg, #ffffff);
      padding: 0 8px;
      transition: border-color 120ms ease, box-shadow 120ms ease;
    }
    .input--small {
      min-height: 28px;
      font-size: 12px;
    }
    .input--medium {
      min-height: 34px;
      font-size: 14px;
    }
    .input--large {
      min-height: 40px;
      font-size: 16px;
    }
    .input:focus-within {
      border-color: var(--sc-primary, #2563eb);
      box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
    }
    .input--disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    input {
      flex: 1;
      border: none;
      outline: none;
      background: transparent;
      color: inherit;
      font: inherit;
      padding: 4px 0;
      min-width: 0;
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
  @property() type: ScInputType = "text";
  @property() size: ScInputSize = "medium";
  @property() placeholder = "";
  @property() label = "";
  @property({ attribute: "help-text" }) helpText = "";
  @property() name = "";
  @property({ type: Boolean, reflect: true }) disabled = false;
  @property({ type: Boolean, reflect: true }) readonly = false;
  @property({ type: Boolean, reflect: true }) required = false;
  @property({ type: Boolean }) clearable = false;
  @property({ type: Boolean, attribute: "password-toggle" })
  passwordToggle = false;
  @property() autocomplete = "";
  @property({ type: Number }) minlength?: number;
  @property({ type: Number }) maxlength?: number;
  @property() pattern = "";

  @state() private passwordVisible = false;

  @query("input") private input!: HTMLInputElement;

  override focus(options?: FocusOptions) {
    this.input?.focus(options);
  }
  override blur() {
    this.input?.blur();
  }
  select() {
    this.input?.select();
  }

  private onInput = (e: Event) => {
    this.value = (e.target as HTMLInputElement).value;
    this.dispatchEvent(
      new CustomEvent("sc-input", { bubbles: true, composed: true }),
    );
  };
  private onChange = () => {
    this.dispatchEvent(
      new CustomEvent("sc-change", { bubbles: true, composed: true }),
    );
  };
  private onFocus = () =>
    this.dispatchEvent(
      new CustomEvent("sc-focus", { bubbles: true, composed: true }),
    );
  private onBlur = () =>
    this.dispatchEvent(
      new CustomEvent("sc-blur", { bubbles: true, composed: true }),
    );

  private onClear = () => {
    this.value = "";
    this.dispatchEvent(
      new CustomEvent("sc-clear", { bubbles: true, composed: true }),
    );
    this.dispatchEvent(
      new CustomEvent("sc-input", { bubbles: true, composed: true }),
    );
    this.dispatchEvent(
      new CustomEvent("sc-change", { bubbles: true, composed: true }),
    );
  };

  override render() {
    const effectiveType =
      this.type === "password" && this.passwordVisible ? "text" : this.type;
    return html`
      <div class="form-control">
        ${this.label
          ? html`<label class="label" @click=${() => this.focus()}
              >${this.label}</label
            >`
          : null}
        <div
          class=${classMap({
            input: true,
            [`input--${this.size}`]: true,
            "input--disabled": this.disabled,
          })}
        >
          <slot name="prefix"></slot>
          <input
            .value=${this.value}
            type=${effectiveType}
            placeholder=${this.placeholder}
            name=${this.name}
            ?disabled=${this.disabled}
            ?readonly=${this.readonly}
            ?required=${this.required}
            autocomplete=${this.autocomplete}
            minlength=${this.minlength ?? ""}
            maxlength=${this.maxlength ?? ""}
            pattern=${this.pattern}
            @input=${this.onInput}
            @change=${this.onChange}
            @focus=${this.onFocus}
            @blur=${this.onBlur}
          />
          ${this.clearable && this.value && !this.disabled
            ? html`<button
                type="button"
                class="icon-btn"
                aria-label="Clear"
                @click=${this.onClear}
              >
                &times;
              </button>`
            : null}
          ${this.type === "password" && this.passwordToggle
            ? html`<button
                type="button"
                class="icon-btn"
                aria-label="Toggle visibility"
                @click=${() => (this.passwordVisible = !this.passwordVisible)}
              >
                ${this.passwordVisible ? "🙈" : "👁"}
              </button>`
            : null}
          <slot name="suffix"></slot>
        </div>
        ${this.helpText
          ? html`<small class="help-text">${this.helpText}</small>`
          : null}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sc-input": ScInput;
  }
}
