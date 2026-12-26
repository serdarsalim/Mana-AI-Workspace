// Questions one after the other, answered with a tap. It counts what was right the first time.
import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { Ask } from "@shared/learn-path";
import { TailwindElement } from "@/base/tailwind-element";
import { shuffled, stepTo } from "./kit";
import "./pictures";

@customElement("learn-asks")
export class LearnAsks extends TailwindElement {
  @property({ attribute: false }) asks: Ask[] = [];
  /** Somebody else answers: what was right shows only at the end, so nobody can help along. */
  @property({ type: Boolean }) quiet = false;
  /** Steps before the first question, for the bar at the top. */
  @property({ type: Number }) offset = 0;
  @state() private at = 0;
  @state() private chosen: number | null = null;
  /** The questions that went wrong, by their place in asks. */
  missed: number[] = [];
  private orders: number[][] = [];

  protected override willUpdate(changed: Map<string, unknown>): void { if (changed.has("asks")) { this.orders = this.asks.map((a) => shuffled(a.options.length)); this.at = 0; this.missed = []; this.chosen = null; } }
  protected override firstUpdated(): void { this.tell(); }
  private tell(): void { stepTo(this, this.offset + this.at, this.offset + this.asks.length); }

  private choose(i: number): void {
    if (this.chosen !== null) return;
    this.chosen = i; if (i !== this.asks[this.at]!.right) this.missed.push(this.at);
    if (this.quiet) this.next(); else void this.updateComplete.then(() => this.querySelector<HTMLElement>(".ln-foot .main")?.focus({ preventScroll: true }));
  }
  private next(): void {
    if (this.at + 1 >= this.asks.length) { stepTo(this, this.offset + this.asks.length, this.offset + this.asks.length); this.dispatchEvent(new CustomEvent("answered", { detail: { right: this.asks.length - this.missed.length, of: this.asks.length } })); return; }
    this.at++; this.chosen = null; this.tell(); this.closest(".ln-body")?.scrollTo({ top: 0 });
  }

  protected override render() {
    const a = this.asks[this.at]; if (!a) return nothing;
    const c = this.quiet ? null : this.chosen;
    return html`<div class="ln-ask" role="group" aria-label=${a.ask}>
      <h3 class="ln-q">${a.ask}</h3>
      <div class="ln-opts">${this.orders[this.at]!.map((i, k) => html`<button class="ln-opt ${c === null ? "" : i === a.right ? "right" : i === c ? "wrong" : "dim"}" ?disabled=${c !== null && i !== a.right && i !== c} aria-disabled=${c !== null} @click=${() => this.choose(i)}><i>${c !== null && i === a.right ? html`<sc-icon name="lucide-check" aria-hidden="true"></sc-icon>` : c === i ? html`<sc-icon name="lucide-x" aria-hidden="true"></sc-icon>` : "ABCD"[k]}</i><span>${a.options[i]}</span></button>`)}</div>
      ${c === null ? nothing : html`<p class="ln-why ${c === a.right ? "good" : "bad"}" role="status"><b>${c === a.right ? "Right." : "Not this one."}</b> ${a.why}</p>`}
    </div>
    ${c === null ? nothing : html`<div class="ln-foot"><button class="ln-btn main" @click=${() => this.next()}>${this.at + 1 < this.asks.length ? "Next" : "Finish"}</button></div>`}`;
  }
}
declare global { interface HTMLElementTagNameMap { "learn-asks": LearnAsks } }
