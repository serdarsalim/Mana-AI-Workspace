// Somebody says something, he chooses what to say back and sees what it does to them.
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { shuffled, StopScreen, stepTo } from "../kit";
import "../pictures";

const HOW = ["Weak", "Fair", "Strong"] as const;

@customElement("learn-pick")
export class LearnPick extends StopScreen<"pick"> {
  @state() private at = 0;
  @state() private chosen: number | null = null;
  private points = 0;
  private orders: number[][] = [];
  protected override willUpdate(changed: Map<string, unknown>): void { if (changed.has("stop")) this.orders = this.stop.rounds.map((r) => shuffled(r.options.length)); }
  protected override updated(): void { stepTo(this, this.at + (this.chosen === null ? 0 : 1), this.stop.rounds.length); }
  private choose(i: number): void { if (this.chosen !== null) return; this.chosen = i; this.points += this.stop.rounds[this.at]!.options[i]!.good; void this.updateComplete.then(() => this.querySelector<HTMLElement>(".ln-foot .main")?.focus({ preventScroll: true })); }
  private next(): void { if (this.at + 1 >= this.stop.rounds.length) return this.finish({ parts: { right: this.points, of: this.stop.rounds.length * 2 } }); this.at++; this.chosen = null; this.closest(".ln-body")?.scrollTo({ top: 0 }); }

  protected override render() {
    const { who, rounds } = this.stop, r = rounds[this.at]!, c = this.chosen === null ? null : r.options[this.chosen]!;
    return html`
      <div class="ln-who"><learn-face who=${who.look} .size=${104}></learn-face><div><b>${who.name}</b><span>${who.about}</span></div></div>
      <p class="ln-bubble big">${r.says}</p>
      <div class="ln-opts">${this.orders[this.at]!.map((i) => { const o = r.options[i]!, on = i === this.chosen; return html`<button class="ln-opt ${c ? on ? `good${o.good}` : o.good === 2 ? "best" : "dim" : ""}" aria-disabled=${!!c} @click=${() => this.choose(i)}><span>${o.text}</span><em class=${c && (on || o.good === 2) ? "" : "later"} aria-hidden=${!c}>${HOW[o.good]}</em></button>`; })}</div>
      ${c ? html`<div class="ln-back"><learn-face who=${who.look} .size=${44}></learn-face><p class="ln-bubble good${c.good}" role="status">${c.reply}</p></div>
        <div class="ln-foot"><button class="ln-btn main" @click=${() => this.next()}>${this.at + 1 < rounds.length ? "Next" : "Finish"}</button></div>` : nothing}`;
  }
}
