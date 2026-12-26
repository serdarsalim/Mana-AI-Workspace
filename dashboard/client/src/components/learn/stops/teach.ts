// He teaches somebody, then hands them the phone. Their answers are the score: what is left in somebody else's head.
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import type { LearnAsks } from "../asks";
import { StopScreen, stepTo } from "../kit";
import "../asks";
import { named } from "../who";

const USEFUL = ["Not much", "A little", "Quite a bit", "A lot"];

@customElement("learn-teach")
export class LearnTeach extends StopScreen<"teach"> {
  @state() private phase: "plan" | "hand" | "quiz" | "useful" | "after" = "plan";
  @state() private who = "";
  @state() private said = new Set<number>();
  private right = 0;
  private missed: number[] = [];
  private useful = 0;
  protected override firstUpdated(): void { this.to("plan"); }
  private to(phase: typeof this.phase): void { this.phase = phase; this.closest(".ln-body")?.scrollTo({ top: 0 }); if (phase !== "quiz") stepTo(this, { plan: 0, hand: 1, useful: 1 + this.stop.quiz.length, after: 2 + this.stop.quiz.length }[phase], 2 + this.stop.quiz.length); }
  private tick(i: number): void { const s = new Set(this.said); if (!s.delete(i)) s.add(i); this.said = s; }

  protected override render() {
    const { ask, plan, quiz } = this.stop, who = this.who ? named(this.who) : "them";
    switch (this.phase) {
      case "plan": return html`<p class="ln-text big">${ask}</p>
        <ol class="ln-steps">${plan.map((p, i) => html`<li class=${this.said.has(i) ? "done" : ""}><button aria-pressed=${this.said.has(i)} @click=${() => this.tick(i)}><i>${this.said.has(i) ? html`<sc-icon name="lucide-check" aria-hidden="true"></sc-icon>` : i + 1}</i><span>${p}</span></button></li>`)}</ol>
        <h4 class="ln-sub">Who did you teach?</h4><learn-who .people=${this.people} .value=${this.who} @who=${(e: CustomEvent<string>) => { this.who = e.detail; }}></learn-who>
        <div class="ln-foot"><button class="ln-btn main" ?disabled=${!this.who} @click=${() => this.to("hand")}>Now quiz them</button></div>`;
      case "hand": return html`<div class="ln-hand"><learn-face who="you" .size=${88}></learn-face><sc-icon name="lucide-arrow-right" aria-hidden="true"></sc-icon><learn-face who="colleague" .size=${88}></learn-face></div>
        <h3 class="ln-q center">Hand this over.</h3><p class="ln-text center">${quiz.length} short questions, no help. The answers show what they took from it.</p>
        <div class="ln-foot"><button class="ln-btn main" @click=${() => this.to("quiz")}>I'm the one who was taught</button></div>`;
      case "quiz": return html`<learn-asks quiet .asks=${quiz} .offset=${1} @answered=${(e: CustomEvent<{ right: number }>) => { this.right = e.detail.right; this.missed = [...(e.target as LearnAsks).missed]; this.to("useful"); }}></learn-asks>`;
      case "useful": return html`<h3 class="ln-q">Will you use this?</h3><div class="ln-opts">${USEFUL.map((u, i) => html`<button class="ln-opt" @click=${() => { this.useful = i + 1; this.to("after"); }}><span>${u}</span></button>`)}</div><p class="ln-text">Then hand it back.</p>`;
      case "after": return html`<div class="ln-score"><b>${this.right}<small>of ${quiz.length}</small></b><p>${this.right === quiz.length ? `Everything you taught ${who} stuck.` : this.right ? `That's what stayed with ${who}.` : `Nothing stuck with ${who} yet. Try it with a drawing or a real example.`} They'd use it: ${USEFUL[this.useful - 1]!.toLowerCase()}.</p></div>
        ${this.missed.length ? html`<h4 class="ln-sub">What didn't come across</h4><ul class="ln-missed">${this.missed.map((i) => html`<li><b>${quiz[i]!.ask}</b><span>${quiz[i]!.options[quiz[i]!.right]}</span></li>`)}</ul>` : nothing}
        <div class="ln-foot"><button class="ln-btn main" @click=${() => this.finish({ who: this.who, parts: { right: this.right, of: quiz.length, useful: this.useful } })}>Finish</button></div>`;
    }
  }
}
