// One goal at a time beside the lists (2026-12-23): its name, the tasks
// finished for it in each of the last twelve weeks, how many that makes and the
// days left. The goals' own symbols switch between them, and so do a slide left
// or right and a click on the symbol beside a task. Pointing at the goal fades
// every other goal's tasks; a click keeps it that way.

import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore, type GoalWithKRs } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import { goalOfCommit } from "@/lib/commit-goal";
import { SHOW_GOAL_EVENT, lightGoal, rememberGoal, shownGoalStore } from "@/lib/shown-goal";
import { isPhone } from "@/lib/touch-rows";
import { LUCIDE_ICON_BODIES, wrapLucideSvg } from "@/components/lucide-icons";
import { currentIsoWeek, formatWeekLabel, shiftIsoWeek } from "@/components/week/iso-week";

const WEEKS = 12;
/** Bars share one scale, so goals compare. A quiet quarter still doesn't draw one task as a full bar. */
const LEAST_PEAK = 4;

const dueDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/** "8 days", "today" or "3 days over", from a goal's date. */
function daysLeft(iso: string | null): { text: string; due: string } | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const due = new Date(`${iso}T00:00:00`);
  const days = Math.round((due.getTime() - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  const count = `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"}`;
  return { text: days === 0 ? "today" : days < 0 ? `${count} over` : count, due: dueDate.format(due) };
}

@customElement("goal-glance")
export class GoalGlance extends TailwindElement {
  private unsubs: (() => void)[] = [];
  /** The goal a click keeps lit after the pointer leaves. */
  private kept: number | null = null;
  private settle?: number;
  private sized?: HTMLElement;
  private sizer = new ResizeObserver(() => this.slideTo(this.shown, true));

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubs = [
      bindStore(this, manaStore, (s) => s.goals),
      bindStore(this, manaStore, (s) => s.commitments),
      bindStore(this, shownGoalStore, (s) => s.shown),
      // The open week's bar counts the tasks on screen; the others are the server's
      // numbers, so ask again once a week he may have ticked something in is left.
      manaStore.subscribe((s, prev) => { if (prev.currentWeek && s.currentWeek !== prev.currentWeek) void s.loadGoals().catch(() => undefined); }),
    ];
    document.addEventListener(SHOW_GOAL_EVENT, this.onShowGoal);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    for (const off of this.unsubs) off();
    document.removeEventListener(SHOW_GOAL_EVENT, this.onShowGoal);
    this.sizer.disconnect();
    this.sized = undefined;
    window.clearTimeout(this.settle);
    this.kept = null;
    lightGoal(null);
  }

  private get goals(): GoalWithKRs[] {
    return manaStore.getState().goals.filter((g) => g.status === "active" && !g.archived);
  }
  private get shown(): number | null {
    const goals = this.goals, id = shownGoalStore.getState().shown;
    return goals.some((g) => g.id === id) ? id : goals[0]?.id ?? null;
  }

  override updated(): void {
    const slides = this.querySelector<HTMLElement>(".glance-slides") ?? undefined;
    if (slides === this.sized) return;
    this.sizer.disconnect();
    this.sized = slides;
    // Also puts the remembered goal in place on the first draw.
    if (slides) this.sizer.observe(slides);
  }

  private slideTo(id: number | null, jump = false): void {
    const slides = this.sized, at = this.goals.findIndex((g) => g.id === id);
    if (!slides || at < 0) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    slides.scrollTo({ left: at * slides.clientWidth, behavior: jump || calm ? "instant" : "smooth" });
  }

  private show(id: number): void {
    rememberGoal(id);
    this.slideTo(id);
    if (this.kept != null) this.keep(id);
  }
  private keep(id: number | null): void {
    this.kept = id;
    lightGoal(id);
    this.requestUpdate();
  }

  private onShowGoal = (e: Event): void => {
    const id = (e as CustomEvent<number>).detail;
    if (!this.goals.some((g) => g.id === id)) return;
    this.show(id);
    this.scrollIntoView({ block: "nearest" });
  };

  // A slide by hand: once it rests, the goal under it is the one shown.
  private onScroll = (): void => {
    window.clearTimeout(this.settle);
    this.settle = window.setTimeout(() => {
      const slides = this.sized;
      const goal = slides && slides.clientWidth ? this.goals[Math.round(slides.scrollLeft / slides.clientWidth)] : undefined;
      if (!goal || goal.id === this.shown) return;
      rememberGoal(goal.id);
      if (this.kept != null) this.keep(goal.id);
    }, 90);
  };

  private point(e: PointerEvent, id: number | null): void {
    if (e.pointerType === "mouse") lightGoal(id ?? this.kept);
  }

  /** Finished tasks per week, oldest first, for every goal. The open week counts what's on screen. */
  private counts(goals: GoalWithKRs[], weeks: string[]): Map<number, number[]> {
    const { commitments } = manaStore.getState();
    const open = commitments[0]?.week;
    return new Map(goals.map((g) => [g.id, weeks.map((w) => w === open
      ? commitments.filter((c) => c.done && goalOfCommit(c, goals)?.id === g.id).length
      : g.doneByWeek?.[w as keyof typeof g.doneByWeek] ?? 0)]));
  }

  private symbol(g: GoalWithKRs) {
    const icon = g.symbol ? LUCIDE_ICON_BODIES[g.symbol] : undefined;
    return icon ? unsafeHTML(wrapLucideSvg(icon)) : html`<span class="glance-dot"></span>`;
  }

  override render() {
    const goals = this.goals;
    if (!goals.length) return nothing;
    const thisWeek = currentIsoWeek();
    const weeks = Array.from({ length: WEEKS }, (_, i) => shiftIsoWeek(thisWeek, i - WEEKS + 1));
    const counts = this.counts(goals, weeks);
    const peak = Math.max(LEAST_PEAK, ...[...counts.values()].flat());
    const shown = this.shown;
    const tint = (g: GoalWithKRs) => g.color ? `--goal-color:var(--nsc-${g.color})` : "";
    return html`<section class="glance" aria-label="Goals" style=${`--picks:${goals.length > 1 ? goals.length : 0}`}>
      ${goals.length > 1 ? html`<div class="glance-picks" role="group" aria-label="Goal">${goals.map((g) => html`<button type="button"
        class="glance-pick goal-tint" style=${tint(g)} aria-pressed=${g.id === shown ? "true" : "false"} aria-label=${g.title} title=${g.title}
        @click=${() => this.show(g.id)}>${this.symbol(g)}</button>`)}</div>` : nothing}
      <div class="glance-slides" @scroll=${this.onScroll}>
        ${repeat(goals, (g) => g.id, (g) => this.renderGoal(g, weeks, counts.get(g.id)!, peak, g.id === shown, tint(g)))}
      </div>
    </section>`;
  }

  private renderGoal(g: GoalWithKRs, weeks: string[], done: number[], peak: number, shown: boolean, tint: string) {
    const total = done.reduce((a, b) => a + b, 0);
    const left = daysLeft(g.target_date);
    const results = g.keyResults.length ? ` Results: ${g.keyResults.filter((k) => k.done).length} of ${g.keyResults.length}.` : "";
    const lit = this.kept === g.id;
    return html`<article class="glance-goal goal-tint" style=${tint} ?inert=${!shown}
      @pointerenter=${(e: PointerEvent) => this.point(e, g.id)} @pointerleave=${(e: PointerEvent) => this.point(e, null)}
      @click=${() => { if (!isPhone()) this.keep(lit ? null : g.id); }}>
      <h2><button type="button" class="glance-title" aria-pressed=${lit ? "true" : "false"}>${g.title}</button></h2>
      <div class="glance-bars" role="img" aria-label=${`Tasks finished per week, last ${WEEKS} weeks: ${done.join(", ")}`}>
        ${done.map((n, i) => html`<span title=${`${formatWeekLabel(weeks[i] as never)}: ${n} done`}><i class=${n ? "" : "is-none"} style=${`height:${(n / peak) * 100}%`}></i></span>`)}
      </div>
      <p>
        <span title=${`Tasks finished in ${WEEKS} weeks.${results}`}>${total ? `${total} done` : ""}</span>
        ${left ? html`<span title=${`Due ${left.due}`}>${left.text}</span>` : nothing}
      </p>
    </article>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "goal-glance": GoalGlance;
  }
}
