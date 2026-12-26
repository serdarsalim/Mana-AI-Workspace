// What he carries: one real thing from every chapter, with what proves it. The ones still ahead stand there as shadows.
import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { best, standing, type Chapter, type LearnPath, type Try } from "@shared/learn-path";
import { TailwindElement } from "@/base/tailwind-element";
import { day } from "./kit";
import { counted } from "./result";
import "./pictures";
import "./play";

@customElement("learn-bag")
export class LearnBag extends TailwindElement {
  @property({ attribute: false }) path: LearnPath | null = null;
  @property({ attribute: false }) tries: Try[] = [];

  private proofOf(c: Chapter) {
    const s = c.stops.at(-1)!, mine = this.tries.filter((t) => c.stops.some((x) => x.id === t.stop)), t = best(this.tries).get(s.id), take = t?.take ? t : mine.filter((x) => x.take).at(-1), link = t?.link ?? mine.filter((x) => x.link).at(-1)?.link;
    return html`${t ? html`<span>${counted(s, t.parts)}, ${day(t.at)}</span>` : nothing}
      ${take ? html`<learn-play .src=${`/api/learn/tries/${take.id}/take`} label="Listen"></learn-play>` : nothing}
      ${link ? link.startsWith("/api/uploads/") ? html`<img class="ln-photo" src=${link} alt=${c.prize.name} loading="lazy" />` : html`<a href=${link} target="_blank" rel="noopener noreferrer">Open it<sc-icon name="lucide-external-link" aria-hidden="true"></sc-icon></a>` : nothing}`;
  }
  protected override render() {
    if (!this.path) return nothing;
    const { prizes } = standing(this.path, this.tries);
    return html`<ul class="ln-bag">${this.path.chapters.map((c) => { const got = prizes.has(c.id); return html`<li class=${got ? "got" : ""}><learn-thing name=${c.prize.thing} .size=${92}></learn-thing><b>${c.prize.name}</b>${got ? this.proofOf(c) : html`<button class="ln-pill" @click=${() => this.dispatchEvent(new CustomEvent("go-to", { detail: c.id }))}>From ${c.title}</button>`}</li>`; })}</ul>`;
  }
}
declare global { interface HTMLElementTagNameMap { "learn-bag": LearnBag } }
