// What he carries: one real thing from every chapter, in the order of the path, with what proves it. The ones still ahead
// stand there as shadows. On a path with days it is the whole journey on one screen: where he stands, and when each is due.
import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { best, pace, standing, type Chapter, type LearnPath, type Try } from "@shared/learn-path";
import { TailwindElement } from "@/base/tailwind-element";
import { stands, today, waits } from "./due";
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
    const { chapters } = this.path, { prizes } = standing(this.path, this.tries), next = chapters.find((c) => !prizes.has(c.id)), now = today(), at = pace(this.path, this.tries, now);
    const thing = (c: Chapter, size: number) => html`<learn-thing name=${c.prize.thing} .size=${size}></learn-thing>`, open = (c: Chapter) => () => this.dispatchEvent(new CustomEvent("go-to", { detail: c.id }));
    if (!at) return html`<ul class="ln-bag">${chapters.map((c) => { const got = prizes.has(c.id); return html`<li class=${got ? "got" : ""}>${thing(c, 92)}<b>${c.prize.name}</b><span>${got ? "In your bag" : c === next ? "Next" : "Later"}</span>${got ? this.proofOf(c) : html`<button class="ln-pill" @click=${open(c)}>From ${c.title}</button>`}</li>`; })}</ul>`;
    const [verdict, rest] = stands(at, chapters.length, now);
    return html`<p class="ln-verdict"><strong>${verdict}</strong> ${rest}</p>
      <ol class="ln-road">${chapters.map((c) => prizes.has(c.id)
        ? html`<li class="ln-carry got">${thing(c, 56)}<div><b>${c.prize.name}</b><span>In your bag</span>${this.proofOf(c)}</div></li>`
        : html`<li><button class="ln-carry ${c === next ? "next" : ""}" title=${`Open “${c.title}”`} aria-current=${c === next ? "step" : nothing} @click=${open(c)}>${thing(c, 56)}<div><b>${c.prize.name}</b><span>${waits(c === next, c.by!, now)}</span></div></button></li>`)}</ol>`;
  }
}
declare global { interface HTMLElementTagNameMap { "learn-bag": LearnBag } }
