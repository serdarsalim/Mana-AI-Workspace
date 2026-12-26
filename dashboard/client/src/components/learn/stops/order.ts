// Steps out of order. He taps them in the order he would do them; a tap on a placed one takes it back.
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { mixed, StopScreen, stepTo } from "../kit";

@customElement("learn-order")
export class LearnOrder extends StopScreen<"order"> {
  @state() private placed: number[] = [];
  @state() private checked = false;
  private pool: number[] = [];
  protected override willUpdate(changed: Map<string, unknown>): void { if (changed.has("stop")) { this.pool = mixed(this.stop.items.length); this.placed = []; this.checked = false; } }
  protected override updated(): void { stepTo(this, this.checked ? this.pool.length : this.placed.length, this.pool.length); }
  private get right(): number { return this.placed.filter((v, i) => v === i).length; }

  protected override render() {
    const { ask, items, why } = this.stop, left = this.pool.filter((i) => !this.placed.includes(i)), all = this.right === items.length;
    return html`<h3 class="ln-q">${ask}</h3>
      <ol class="ln-slots">${items.map((_, i) => { const v = this.placed[i]; return html`<li class=${v === undefined ? "empty" : this.checked ? v === i ? "right" : "wrong" : ""}><i>${i + 1}</i>${v === undefined ? nothing : html`<button ?disabled=${this.checked} title=${this.checked ? "" : "Take it back"} @click=${() => { this.placed = this.placed.filter((x) => x !== v); }}>${items[v]}</button>`}${this.checked && v !== i ? html`<small>Goes here: ${items[i]}</small>` : nothing}</li>`; })}</ol>
      ${left.length ? html`<div class="ln-pool">${left.map((i) => html`<button class="ln-opt" @click=${() => { this.placed = [...this.placed, i]; }}><span>${items[i]}</span></button>`)}</div>` : nothing}
      ${this.checked ? html`<p class="ln-why ${all ? "good" : "bad"}" role="status"><b>${all ? "That's the order." : `${this.right} of ${items.length} in the right place.`}</b> ${why}</p>` : nothing}
      <div class="ln-foot">${this.checked ? html`<button class="ln-btn main" @click=${() => this.finish({ parts: { right: this.right, of: items.length } })}>Finish</button>` : html`<button class="ln-btn main" ?disabled=${left.length > 0} @click=${() => { this.checked = true; }}>Check</button>`}</div>`;
  }
}
