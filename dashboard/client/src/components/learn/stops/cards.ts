// A few drawn cards, one idea each, then a check.
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { StopScreen, stepTo } from "../kit";
import { showOf } from "../show";
import "../asks";

@customElement("learn-cards")
export class LearnCards extends StopScreen<"cards"> {
  @state() private at = 0;
  private back = false;
  protected override updated(): void { if (this.at < this.stop.cards.length) stepTo(this, this.at, this.stop.cards.length + this.stop.asks.length); }
  private turn(by: number): void { this.back = by < 0; this.at += by; this.closest(".ln-body")?.scrollTo({ top: 0 }); }

  protected override render() {
    const { cards, asks } = this.stop, c = cards[this.at];
    if (!c) return html`<learn-asks .asks=${asks} .offset=${cards.length} @answered=${(e: CustomEvent) => this.finish({ parts: e.detail })}></learn-asks>`;
    // keyed by position, so that each card slides in as a new one
    return html`${[this.at].map(() => html`<article class="ln-leaf ${this.back ? "back" : ""} ${this.at % 2 ? "odd" : ""}">${showOf(c.show)}<h3 class="ln-q">${c.title}</h3><p class="ln-text">${c.text}</p></article>`)}
      <div class="ln-foot">${this.at ? html`<button class="ln-btn small" aria-label="The card before" @click=${() => this.turn(-1)}><sc-icon name="lucide-chevron-left" aria-hidden="true"></sc-icon></button>` : nothing}<button class="ln-btn main" @click=${() => this.turn(1)}>${this.at + 1 < cards.length ? "Next" : "Check me"}</button></div>`;
  }
}
