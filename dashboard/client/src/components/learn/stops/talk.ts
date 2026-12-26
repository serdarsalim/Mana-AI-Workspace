// A meeting with a client who doesn't say what they need. Only a good question brings it out, and there is time for a few.
// At the end he makes an offer, and the client's side of the story opens: what was found, what wasn't, and which question
// would have found it. (The sealed profile is ai-sales-call-simulator's idea; everything here is our own.)
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import type { Question } from "@shared/learn-path";
import { calm, shuffled, StopScreen, stepTo } from "../kit";
import "../pictures";

type Line = { me: string } | { they: string } | { found: string[] };
const START = 3, MOST = 5;

/** Three questions to choose from: one that follows what was just said, one that finds something, one that doesn't. */
export function threeOf(questions: readonly Question[], asked: readonly string[], mix: (n: number) => number[] = shuffled): Question[] {
  const known = new Set(questions.filter((q) => asked.includes(q.id)).flatMap((q) => q.finds ?? [])), open = questions.filter((q) => !asked.includes(q.id) && (!q.after || asked.includes(q.after)));
  const news = (q: Question) => (q.finds ?? []).some((f) => !known.has(f)), last = asked.at(-1), out: Question[] = [];
  const take = (of: Question[]) => { const left = of.filter((q) => !out.includes(q)), q = left[mix(left.length)[0]!]; if (q && out.length < 3) out.push(q); };
  take(open.filter((q) => q.after && q.after === last)); take(open.filter(news)); take(open.filter((q) => !news(q))); while (out.length < 3 && out.length < open.length) take(open);
  return mix(out.length).map((i) => out[i]!);
}

@customElement("learn-talk")
export class LearnTalk extends StopScreen<"talk"> {
  @state() private log: Line[] = [];
  @state() private offer: number | null = null;
  @state() private phase: "ask" | "offer" | "after" = "ask";
  private asked: string[] = [];
  private choice: Question[] = [];
  private trust = START;
  private found = new Set<string>();
  private offers: number[] = [];
  protected override willUpdate(changed: Map<string, unknown>): void { if (changed.has("stop")) { this.log = [{ they: this.stop.opening }]; this.choice = threeOf(this.stop.questions, []); this.offers = shuffled(this.stop.offers.length); } }
  protected override updated(): void { this.classList.toggle("live", this.phase !== "after"); stepTo(this, this.phase === "ask" ? this.asked.length : this.stop.turns + (this.phase === "after" ? 1 : 0), this.stop.turns + 1); }

  private say(q: Question): void {
    this.asked.push(q.id); this.trust = Math.max(0, Math.min(MOST, this.trust + (q.trust ?? 0)));
    const fresh = (q.finds ?? []).filter((f) => !this.found.has(f)); fresh.forEach((f) => this.found.add(f));
    this.log = [...this.log, { me: q.text }, { they: q.reply }, ...(fresh.length ? [{ found: fresh }] : [])];
    this.choice = threeOf(this.stop.questions, this.asked);
    if (this.asked.length >= this.stop.turns || !this.trust || !this.choice.length) this.phase = "offer";
    this.low();
  }
  /** The newest line stays in sight. */
  private low(): void { void this.updateComplete.then(() => this.querySelector(".ln-log")?.scrollTo({ top: 1e6, behavior: calm() ? "auto" : "smooth" })); }
  private propose(i: number): void { this.offer = i; this.phase = "after"; this.closest(".ln-body")?.scrollTo({ top: 0 }); }
  private fact = (id: string): string => this.stop.facts.find((f) => f.id === id)?.text ?? "";

  protected override render() {
    const { who, facts, turns, offers, questions } = this.stop, left = turns - this.asked.length;
    if (this.phase === "after") {
      const o = offers[this.offer!]!, best = offers.find((x) => x.right)!;
      return html`
        <div class="ln-back"><learn-face who=${who.look} .size=${72}></learn-face><p class="ln-bubble ${o.right ? "good2" : "good0"}">${o.reply}</p></div>
        ${o.right ? nothing : html`<p class="ln-text">What would have fitted: <b>${best.text}</b></p>`}
        <h4 class="ln-sub">What ${who.name} had on their mind</h4>
        <ul class="ln-facts">${facts.map((f) => { const ok = this.found.has(f.id), q = questions.find((x) => x.finds?.includes(f.id)); return html`<li class=${ok ? "found" : "missed"}><i><sc-icon name=${ok ? "lucide-check" : "lucide-lock"} aria-hidden="true"></sc-icon></i><div><b>${f.text}</b>${ok || !q ? nothing : html`<span>You'd have heard it by asking: “${q.text}”</span>`}</div></li>`; })}</ul>
        <div class="ln-foot"><button class="ln-btn main" @click=${() => this.finish({ parts: { right: this.found.size, of: facts.length, fit: o.right ? 1 : 0 } })}>Finish</button></div>`;
    }
    return html`
      <div class="ln-who meeting"><learn-face who=${who.look} .size=${76}></learn-face><div><b>${who.name}</b><span>${who.about}</span>
        <span class="ln-trust" role="img" aria-label=${`Trust: ${this.trust} of ${MOST}`}>Trust${Array.from({ length: MOST }, (_, i) => html`<i class=${i < this.trust ? "on" : ""}></i>`)}</span></div>
        <div class="ln-notes" aria-label=${`${this.found.size} of ${facts.length} needs found`}><b>${this.found.size}/${facts.length}</b><span>needs found</span></div></div>
      <div class="ln-log" aria-live="polite">${this.log.map((l) => "me" in l ? html`<p class="ln-bubble me">${l.me}</p>` : "they" in l ? html`<p class="ln-bubble">${l.they}</p>` : l.found.map((f) => html`<p class="ln-found"><sc-icon name="lucide-key-round" aria-hidden="true"></sc-icon>${this.fact(f)}</p>`))}</div>
      <div class="ln-turn">${this.phase === "ask"
        ? html`<div><h4 class="ln-sub">${left === 1 ? "Your last question" : `${left} questions left`}</h4>${this.asked.length >= 3 ? html`<button class="ln-btn small" @click=${() => { this.phase = "offer"; this.low(); }}>Make my offer</button>` : nothing}</div><div class="ln-opts tight">${this.choice.map((q) => html`<button class="ln-opt" @click=${() => this.say(q)}><span>${q.text}</span></button>`)}</div>`
        : html`<div><h4 class="ln-sub">${this.trust ? `What do you offer ${who.name}?` : `${who.name} looks at the clock. One offer, then you're out.`}</h4></div><div class="ln-opts tight">${this.offers.map((i) => html`<button class="ln-opt" @click=${() => this.propose(i)}><span>${offers[i]!.text}</span></button>`)}</div>`}</div>`;
  }
}
