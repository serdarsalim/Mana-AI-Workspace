// Top of the Goals card: the title and, under it, the day's quote from
// goals-quotes.ts: a verse, a saying of the Prophet ﷺ or words of a companion.
// The list is fixed rather than written live, because models misattribute
// scripture (why: docs/decisions/0071).

import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import { QUOTES, type Quote } from "./goals-quotes";
import { verseFrame, type VerseBox } from "./verse-frame";

@customElement("goals-metrics")
export class GoalsMetricsEl extends TailwindElement {
  private unsubGoals?: () => void;
  private unsubCommits?: () => void;
  // The quote needs no data, so it shows while goals and tasks load; waiting
  // for them pushed the whole page down once they arrived. It hides only for a
  // workspace that turns out to be empty.
  @state() private loaded = false;
  /** The frame follows the box's size and the width of the words in it. */
  @state() private box: VerseBox | null = null;
  private sizer = new ResizeObserver(() => this.measure());
  private sized?: HTMLElement;

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubGoals = bindStore(this, manaStore, (s) => s.goals);
    this.unsubCommits = bindStore(this, manaStore, (s) => s.commitments);
    void Promise.allSettled([manaStore.getState().loadGoals(), manaStore.getState().loadCommitments()])
      .then(() => { this.loaded = true; });
    // The words change width when their font arrives.
    void document.fonts?.ready.then(() => this.measure());
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubGoals?.();
    this.unsubCommits?.();
    this.sizer.disconnect();
    this.sized = undefined;
  }

  override updated(): void {
    const quote = this.querySelector<HTMLElement>(".goals-quote") ?? undefined;
    // A new day can change the words and leave the box its size.
    if (quote === this.sized) return this.measure();
    this.sizer.disconnect();
    this.sized = quote;
    if (quote) this.sizer.observe(quote);
  }

  private measure(): void {
    const quote = this.sized;
    if (!quote?.isConnected || !quote.clientWidth) return;
    const left = quote.getBoundingClientRect().left;
    const range = document.createRange();
    let clear = quote.clientWidth;
    for (const line of quote.querySelectorAll(".goals-quote-ar, .goals-quote-text, .goals-quote-source")) {
      range.selectNodeContents(line);
      for (const r of range.getClientRects()) if (r.width) clear = Math.min(clear, r.left - left);
    }
    const next = { width: quote.clientWidth, height: quote.clientHeight, clear: Math.round(clear) };
    const now = this.box;
    if (now && now.width === next.width && now.height === next.height && now.clear === next.clear) return;
    this.box = next;
  }

  // The same quote all day, the next one from midnight where you are.
  private todaysQuote(): Quote {
    const day = Math.floor((Date.now() - new Date().getTimezoneOffset() * 60_000) / 86_400_000);
    return QUOTES[day % QUOTES.length]!;
  }

  // ﷺ is one wide glyph that fallback fonts draw at body-text size, which
  // reads as a smudge at 13px. Give it a little more room.
  private renderSource(source: string) {
    const parts = source.split("\ufdfa");
    if (parts.length === 1) return source;
    return parts.flatMap((part, i) =>
      i === 0 ? [part] : [html`<span class="inline-block text-[1.35em] leading-none align-[-0.15em]">\ufdfa</span>`, part],
    );
  }

  override render() {
    const s = manaStore.getState();
    const goals = s.goals.filter((g) => !g.archived);
    const commits = s.commitments;
    if (this.loaded && goals.length === 0 && commits.length === 0) return nothing;

    const r = this.todaysQuote();

    // The day's quote opens the page; no visible title (2026-11-29:
    // the sidebar and tabs already say where you are). The title stays for
    // screen readers. The weekly count lives in the Weekly tab's Done row.
    return html`<section class="goals-metrics">
      <h1 class="sr-only">Goals</h1>
      <p class="goals-quote ${r.ar ? "has-ar" : ""}">
        ${this.box ? verseFrame(this.box) : nothing}
        ${r.ar ? html`<span class="goals-quote-ar" lang="ar" dir="rtl">${r.ar}</span>` : nothing}
        <span class="goals-quote-text">${r.text}</span>
        <span class="goals-quote-source">${this.renderSource(r.source)}</span>
      </p>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "goals-metrics": GoalsMetricsEl;
  }
}
