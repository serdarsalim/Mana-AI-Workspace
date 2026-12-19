import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";

/**
 * sc-toggle — Apple-style switch.
 *
 * A rounded track with a sliding knob. On = accent track, knob to the
 * right; off = muted track, knob to the left. Emits `sc-change` with
 * `{ checked }` in detail. The control is self-explanatory, so it carries
 * no On/Off label — pair it with a row title/description instead.
 */
@customElement("sc-toggle")
export class ScToggle extends TailwindElement {
  @property({ type: Boolean }) checked = false;
  @property({ type: Boolean }) disabled = false;
  @property({ type: String }) label = "";

  private toggle(): void {
    if (this.disabled) return;
    this.checked = !this.checked;
    this.dispatchEvent(
      new CustomEvent("sc-change", {
        detail: { checked: this.checked },
        bubbles: true,
        composed: true,
      }),
    );
  }

  override render() {
    return html`
      <button
        type="button"
        role="switch"
        aria-label=${this.label || nothing}
        aria-checked=${this.checked ? "true" : "false"}
        ?disabled=${this.disabled}
        @click=${this.toggle}
        class="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 ${this.disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"} ${this.checked ? "bg-accent" : "bg-line"}"
      >
        <span
          class="inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform duration-200 ${this.checked ? "translate-x-[22px]" : "translate-x-[2px]"}"
        ></span>
      </button>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sc-toggle": ScToggle;
  }
}
