// One thing at a time: into which basket does it belong? Drag it there or tap the basket.
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { shuffled, StopScreen, stepTo } from "../kit";

@customElement("learn-sort")
export class LearnSort extends StopScreen<"sort"> {
  @state() private at = 0;
  @state() private put: number | null = null;
  @state() private over: number | null = null;
  private right = 0;
  private order: number[] = [];
  private from: [number, number] | null = null;
  protected override willUpdate(changed: Map<string, unknown>): void { if (changed.has("stop")) this.order = shuffled(this.stop.items.length); }
  protected override updated(): void { stepTo(this, this.at + (this.put === null ? 0 : 1), this.stop.items.length); }
  private get item() { return this.stop.items[this.order[this.at]!]!; }
  private drop(bin: number): void { if (this.put !== null) return; this.put = bin; this.over = null; if (bin === this.item.bin) this.right++; void this.updateComplete.then(() => this.querySelector<HTMLElement>(".ln-foot .main")?.focus({ preventScroll: true })); }
  private next(): void { if (this.at + 1 >= this.order.length) return this.finish({ parts: { right: this.right, of: this.order.length } }); this.at++; this.put = null; }

  // dragging: the card follows the finger, the basket under it opens
  private under(e: PointerEvent): number | null { const b = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x.classList.contains("ln-bin")); return b ? Number((b as HTMLElement).dataset["bin"]) : null; }
  private hold = (e: PointerEvent): void => { if (this.put !== null || e.button > 0) return; this.from = [e.clientX, e.clientY]; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); };
  private move = (e: PointerEvent): void => { if (!this.from) return; const dx = e.clientX - this.from[0], dy = e.clientY - this.from[1]; (e.currentTarget as HTMLElement).style.transform = `translate(${dx}px,${dy}px) rotate(${Math.max(-8, Math.min(8, dx / 22))}deg)`; const u = this.under(e); if (u !== this.over) this.over = u; };
  private lift = (e: PointerEvent): void => { if (!this.from) return; this.from = null; (e.currentTarget as HTMLElement).style.transform = ""; const u = e.type === "pointerup" ? this.under(e) : null; if (u === null) this.over = null; else this.drop(u); };

  protected override render() {
    const s = this.stop, x = this.item, done = this.put !== null, ok = this.put === x.bin;
    return html`<h3 class="ln-q">${s.ask}</h3>
      <div class="ln-table">${[this.at].map(() => html`<div class="ln-chip ${done ? ok ? "right" : "wrong" : ""}" @pointerdown=${this.hold} @pointermove=${this.move} @pointerup=${this.lift} @pointercancel=${this.lift}>${x.text}</div>`)}</div>
      <div class="ln-bins" style="--n:${s.bins.length}">${s.bins.map((b, i) => html`<button class="ln-bin ${this.over === i ? "over" : ""} ${done ? i === x.bin ? "right" : i === this.put ? "wrong" : "dim" : ""}" data-bin=${i} aria-disabled=${done} @click=${() => this.drop(i)}><b>${b}</b><span>${this.order.slice(0, this.at + (done ? 1 : 0)).filter((k) => s.items[k]!.bin === i).length || nothing}</span></button>`)}</div>
      ${done ? html`<p class="ln-why ${ok ? "good" : "bad"}" role="status"><b>${ok ? "Right." : `${s.bins[x.bin]}.`}</b> ${x.why}</p><div class="ln-foot"><button class="ln-btn main" @click=${() => this.next()}>${this.at + 1 < this.order.length ? "Next" : "Finish"}</button></div>` : nothing}`;
  }
}
