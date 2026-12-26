// A text with weak spots. He taps what he would change, then sees what is really weak and what works better.
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { StopScreen, stepTo } from "../kit";

@customElement("learn-spot")
export class LearnSpot extends StopScreen<"spot"> {
  @state() private marked = new Set<number>();
  @state() private checked = false;
  protected override updated(): void { stepTo(this, this.checked ? 1 : 0, 1); }
  private mark(i: number): void { if (this.checked) return; const m = new Set(this.marked); if (!m.delete(i)) m.add(i); this.marked = m; }

  protected override render() {
    const { ask, of, parts } = this.stop, weak = parts.filter((p) => p.flaw).length, right = parts.filter((p, i) => p.flaw && this.marked.has(i)).length, wrong = this.marked.size - right;
    return html`<h3 class="ln-q">${ask}</h3>
      <div class="ln-paper"><h4>${of}</h4>${parts.map((p, i) => { const on = this.marked.has(i), how = !this.checked ? on ? "on" : "" : p.flaw ? on ? "found" : "missed" : on ? "fine" : ""; return html`<button class="ln-line ${how}" aria-pressed=${on} aria-disabled=${this.checked} @click=${() => this.mark(i)}><span>${p.text}</span></button>${this.checked && (p.flaw || on) ? html`<p class="ln-margin ${how}"><b>${p.flaw ? on ? "Found it." : "Missed." : "This one was fine."}</b> ${p.flaw}</p>` : nothing}`; })}</div>
      <div class="ln-foot">${this.checked ? html`<button class="ln-btn main" @click=${() => this.finish({ parts: { right, wrong, of: weak } })}>Finish</button>` : html`<span class="ln-count">${this.marked.size} of ${weak} marked</span><button class="ln-btn main" ?disabled=${!this.marked.size} @click=${() => { this.checked = true; this.closest(".ln-body")?.scrollTo({ top: 0 }); }}>Check</button>`}</div>`;
  }
}
