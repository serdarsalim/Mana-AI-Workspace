// A small searchable currency dropdown. Renders a hidden <input name> so it
// still works inside a normal <form> (parent reads form.elements). The popover
// is position:fixed (anchored to the button on open) so it escapes any
// overflow-hidden ancestor (e.g. the budget card). Saved currencies sort first;
// the search filters the full supported pool. Picking dispatches `currency-pick`.
import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";

// Conservative max popover height (search input ~32 + max-h-52 list 208 = ~240).
// Used to decide whether to flip above the button on mobile when the button
// sits near the viewport bottom (e.g. expanded category form on phone).
const POPOVER_MAX_H = 240;
const POPOVER_W = 160; // w-40

@customElement("currency-select")
export class CurrencySelect extends TailwindElement {
  @property({ type: String }) value = "EUR";
  @property({ type: String }) name = "currency";
  @property({ attribute: false }) options: string[] = []; // full selectable pool
  @property({ attribute: false }) saved: string[] = []; // pinned-at-top subset
  @state() private open = false;
  @state() private q = "";
  @state() private px = 0;
  @state() private py = 0;
  @state() private flipUp = false; // popover anchored above the button

  private _onDoc = (e: Event): void => {
    if (this.open && !this.contains(e.target as Node)) this.close();
  };
  // Close on outside scroll, but NOT when the scroll happens inside our own
  // popover list (capture-phase listener sees those too) — otherwise scrolling
  // the currency list dismisses it. We deliberately do NOT listen for `resize`:
  // on mobile, focusing the search opens the keyboard, which fires resize and
  // would close the popover the instant it appears.
  private _onReflow = (e?: Event): void => {
    if (!this.open) return;
    if (e && e.target instanceof Node && this.contains(e.target)) return;
    this.close();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("click", this._onDoc);
    window.addEventListener("scroll", this._onReflow, true);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("click", this._onDoc);
    window.removeEventListener("scroll", this._onReflow, true);
  }

  private close(): void {
    this.open = false;
    this.q = "";
  }

  private toggle(e: Event): void {
    e.stopPropagation();
    if (this.open) {
      this.close();
      return;
    }
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // Flip above the button when there isn't room below but there is above —
    // matters on mobile when the form sits low in the viewport.
    const roomBelow = vh - r.bottom;
    const roomAbove = r.top;
    this.flipUp = roomBelow < POPOVER_MAX_H + 8 && roomAbove > roomBelow;
    this.py = this.flipUp ? Math.max(8, r.top - 4) : r.bottom + 4;
    // Keep horizontally in viewport (8px gutter).
    this.px = Math.max(8, Math.min(r.left, vw - POPOVER_W - 8));
    this.open = true;
  }

  private pick(code: string): void {
    this.value = code;
    this.close();
    this.dispatchEvent(new CustomEvent("currency-pick", { detail: code, bubbles: true, composed: true }));
  }

  override updated(): void {
    // Auto-focus the search on pointer devices only. On touch, focusing would
    // pop the on-screen keyboard immediately — jarring, and it shoves the
    // popover around. Mobile users tap the field to search if they want to.
    if (this.open && !window.matchMedia("(pointer: coarse)").matches) {
      this.querySelector<HTMLInputElement>("input.cs-search")?.focus();
    }
  }

  override render() {
    const q = this.q.trim().toUpperCase();
    const pool = this.options.length ? this.options : this.saved;
    const ordered = q
      ? pool.filter((c) => c.includes(q))
      : [...this.saved.filter((c) => pool.includes(c)), ...pool.filter((c) => !this.saved.includes(c))];
    return html`
      <input type="hidden" name=${this.name} .value=${this.value} />
      <button type="button" class="inline-flex h-8 items-center gap-1 px-2 text-xs uppercase bg-surface border border-line rounded hover:border-ink"
        @click=${(e: Event) => this.toggle(e)}>${this.value || "—"} <span class="text-[8px] text-muted">▾</span></button>
      ${this.open
        ? html`<div class="rounded-lg border border-line bg-surface shadow-lg w-40"
            style="position:fixed;left:${this.px}px;${this.flipUp ? `bottom:${window.innerHeight - this.py}px` : `top:${this.py}px`};z-index:50"
            @click=${(e: Event) => e.stopPropagation()}>
            <input type="text" class="cs-search w-full px-2 py-1.5 text-xs border-b border-line bg-bg focus:outline-none" placeholder="Search currency…"
              .value=${this.q} @input=${(e: Event) => { this.q = (e.target as HTMLInputElement).value; }}
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); if (ordered[0]) this.pick(ordered[0]); } else if (e.key === "Escape") this.close(); }} />
            <div class="max-h-52 overflow-y-auto py-1">
              ${ordered.length
                ? ordered.map((c) => html`<button type="button"
                    class="flex w-full items-center justify-between px-3 py-1.5 text-sm hover:bg-hover ${c === this.value ? "font-semibold text-ink" : "text-ink"}"
                    @click=${() => this.pick(c)}><span>${c}</span>${this.saved.includes(c) ? html`<span class="text-[9px] text-muted">saved</span>` : nothing}</button>`)
                : html`<div class="px-3 py-2 text-xs text-muted">No match</div>`}
            </div>
          </div>`
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "currency-select": CurrencySelect;
  }
}
