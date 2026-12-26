// "This week" section: collapsible header + <weekly-commits> +
// an inline "+ add" affordance. Owns the bottom of the right pane.
//
// Listens for two ops-events on `document`:
//   - { action: "load-week", week } → switches the store to that week
//   - { action: "refresh", week? } → re-fetches commitments (optionally for a
//     specific week — falls back to the current one)
// These come from mentor SSE / voice ops; the section reacts so the user sees
// the result of an agent action without a manual refresh.

import { html, nothing } from "lit";
import { customElement, state, property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import { api } from "@/api/client";
import type { IsoWeek, OpsAction } from "@shared/types";
import {
  CHEVRON_DOWN_SVG,
  CHEVRON_RIGHT_SVG,
} from "@/components/goals/icons";
import { currentIsoWeek, shiftIsoWeek } from "./iso-week";

// Carry-over toggle glyph: an arrow looping a task forward to the next week.
const CARRY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h11a4 4 0 0 1 4 4v1a4 4 0 0 1-4 4H6"/><polyline points="8 5 4 9 8 13"/></svg>`;
import "./weekly-commits";
import "./week-meetings";
import { foldToggle } from "@/components/ui/fold-toggle";
import { plannerTextFilter } from "@/lib/planner-search";

const WEEK_COLLAPSED_KEY = "mana.cockpit.weekSectionCollapsed";
const WEEK_TITLE_KEY = "mana.cockpit.weekSection.title";
const WEEK_HIDE_DONE_KEY = "mana.cockpit.weekSection.hideDone";
const DEFAULT_WEEK_TITLE = "Shipping this week";
const STUCK_DISMISSED_KEY = "mana.week.stuckDismissed";

type StuckTask = { id: number; carried?: number };
// A closed alert is remembered per task and pull count, so the next pull brings it back.
const stuckKey = (c: StuckTask) => `${c.id}:${c.carried ?? 0}`;
function readStuckDismissed(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(STUCK_DISMISSED_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === "string") : [];
  } catch { return []; }
}
function writeStuckDismissed(keys: string[]) {
  try { localStorage.setItem(STUCK_DISMISSED_KEY, JSON.stringify([...new Set(keys)].slice(-100))); } catch { /* private mode */ }
}

@customElement("week-section")
export class WeekSection extends TailwindElement {
  // Rendered inside <planner-tabs>: drop our own chevron/title header (the tab
  // owns the label) and stay expanded regardless of the collapsed flag.
  @property({ type: Boolean }) tabbed = false;
  @property({ type: Boolean }) showMeetings = false;
  @property({ type: Boolean }) grouped = false;
  @property({ attribute: false }) taskQuery = "";
  @state() private collapsed = false;
  @state() private hideDone = true;
  @state() private failed = false; // the week couldn't be read: its list shows anyway, so a task can still be added

  @state() private editingTitle = false;
  @state() private titleValue = DEFAULT_WEEK_TITLE;
  // Count of last week's still-open tasks available to pull forward. Drives the
  // contextual carry button — it hides when there's nothing left to carry.
  @state() private leftoverCount = 0;
  // The week we last computed `leftoverCount` for, so we only refetch on change.
  private leftoverForWeek: IsoWeek | null = null;

  private unsub?: () => void;
  private unsubCommits?: () => void;

  private opsHandler = (e: Event) => {
    const ev = e as CustomEvent<OpsAction>;
    const a = ev.detail;
    if (!a) return;
    if (a.action === "load-week") {
      void manaStore.getState().setWeek(a.week);
    } else if (a.action === "refresh") {
      void manaStore.getState().loadCommitments(a.week);
    }
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.collapsed = localStorage.getItem(WEEK_COLLAPSED_KEY) === "1";
    // Done starts closed; a browser that opened it keeps it open (2026-11-30).
    this.hideDone = localStorage.getItem(WEEK_HIDE_DONE_KEY) !== "0";
    this.titleValue = localStorage.getItem(WEEK_TITLE_KEY) ?? DEFAULT_WEEK_TITLE;
    void fetch("/api/settings").then(r => r.json()).then((s: Record<string, string>) => {
      const v = s["ui.section.week.title"];
      if (v) { this.titleValue = v; localStorage.setItem(WEEK_TITLE_KEY, v); }
    }).catch(() => {});
    // Re-render when current week changes (header may want to reflect it later).
    this.unsub = bindStore(this, manaStore, (s) => s.currentWeek);
    this.unsubCommits = bindStore(this, manaStore, (s) => s.commitments);
    document.addEventListener("ops-event", this.opsHandler);
    // Initial load — fetch goals (group headings) + this week's commitments.
    const s = manaStore.getState();
    if (!s.goals.length) void s.loadGoals().catch(() => undefined);
    if (s.currentWeek == null) void s.loadCommitments().catch(() => { this.failed = true; });
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    this.unsubCommits?.();
    document.removeEventListener("ops-event", this.opsHandler);
  }

  override updated(): void {
    // When the viewed week is the real current week, check once whether last
    // week left anything unfinished — that decides if the carry button shows.
    const cur = currentIsoWeek();
    if (manaStore.getState().currentWeek === cur && this.leftoverForWeek !== cur) {
      this.leftoverForWeek = cur;
      void this.refreshLeftover(cur);
    }
  }

  // How many of last week's tasks are still open and available to pull forward.
  private async refreshLeftover(cur: IsoWeek): Promise<void> {
    try {
      this.leftoverCount = (await api.commitments.carryable(shiftIsoWeek(cur, -1), cur)).count;
    } catch {
      this.leftoverCount = 0;
    }
  }

  // Manual pull: move last week's unfinished tasks into this week, then hide
  // the button (nothing left to carry).
  private async doCarry(e: Event): Promise<void> {
    e.stopPropagation();
    const cur = currentIsoWeek();
    try {
      await api.commitments.carryOver(shiftIsoWeek(cur, -1), cur);
    } catch {}
    this.leftoverCount = 0;
    await manaStore.getState().loadCommitments(cur);
  }

  private startEditTitle(e: Event): void {
    e.stopPropagation();
    this.editingTitle = true;
  }
  private commitTitleEdit(val: string): void {
    const trimmed = val.trim() || DEFAULT_WEEK_TITLE;
    this.editingTitle = false;
    this.titleValue = trimmed;
    localStorage.setItem(WEEK_TITLE_KEY, trimmed);
    void fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ "ui.section.week.title": trimmed }) });
  }
  private onTitleKey(e: KeyboardEvent): void {
    if (e.key === "Enter") { e.preventDefault(); this.commitTitleEdit((e.target as HTMLInputElement).value); }
    else if (e.key === "Escape") { e.preventDefault(); this.editingTitle = false; }
  }

  private toggleCollapsed(): void {
    this.collapsed = !this.collapsed;
    try {
      localStorage.setItem(WEEK_COLLAPSED_KEY, this.collapsed ? "1" : "0");
    } catch {}
  }

  private toggleHideDone(e: Event): void {
    e.stopPropagation();
    this.hideDone = !this.hideDone;
    try {
      localStorage.setItem(WEEK_HIDE_DONE_KEY, this.hideDone ? "1" : "0");
    } catch {}
  }

  // Tasks pulled three weeks or more without being done get called out above
  // the list, so the habit shows instead of hiding in a Monday click. The X
  // closes it for that pull count: pull the task again and it comes back.
  private renderStuck() {
    const dismissed = readStuckDismissed();
    const stuck = manaStore.getState().commitments
      .filter((c) => !c.hidden && !c.done && !c.recurring && (c.carried ?? 0) >= 3 && !dismissed.includes(stuckKey(c)));
    if (!stuck.length) return nothing;
    const first = stuck[0]!;
    const name = first.title.length > 60 ? `${first.title.slice(0, 57)}…` : first.title;
    const close = () => {
      writeStuckDismissed([...dismissed, ...stuck.map(stuckKey)]);
      this.requestUpdate();
    };
    return html`<div class="week-stuck" role="status">
      <sc-icon name="lucide-info" aria-hidden="true"></sc-icon>
      <span>${stuck.length === 1
        ? html`“${name}” has been pulled ${first.carried} weeks running. Do it, park it, or drop it.`
        : html`${stuck.length} tasks have been pulled 3+ weeks running. Do them, park them, or drop them.`}</span>
      <button type="button" class="week-stuck-close" aria-label="Close this alert" title="Close" @click=${close}>
        <sc-icon name="lucide-x" aria-hidden="true"></sc-icon>
      </button>
    </div>`;
  }

  /** Stuck tasks whose alert he closed; they wait in the Done fold with a way back. */
  private closedStuck() {
    const dismissed = readStuckDismissed();
    return manaStore.getState().commitments
      .filter((c) => !c.hidden && !c.done && !c.recurring && (c.carried ?? 0) >= 3 && dismissed.includes(stuckKey(c)));
  }

  private renderClosedStuck(closed: ReturnType<WeekSection["closedStuck"]>) {
    if (!closed.length) return nothing;
    const restore = (c: StuckTask) => {
      writeStuckDismissed(readStuckDismissed().filter((k) => k !== stuckKey(c)));
      this.requestUpdate();
    };
    return html`<ul class="week-stuck-closed">
      ${closed.map((c) => {
        const name = c.title.length > 60 ? `${c.title.slice(0, 57)}…` : c.title;
        return html`<li class="week-stuck-note">
          <sc-icon name="lucide-info" aria-hidden="true"></sc-icon>
          <span>Alert closed: “${name}”, pulled ${c.carried} weeks running.</span>
          <button type="button" @click=${() => restore(c)}>Show again</button>
        </li>`;
      })}
    </ul>`;
  }

  override render() {
    const { currentWeek, commitments } = manaStore.getState();
    const onCurrent = currentWeek === currentIsoWeek();
    const filter = plannerTextFilter(this.taskQuery);
    const allMatches = filter ? commitments.filter((c) => filter(c.title)) : commitments;
    const matchingIds = filter ? new Set(allMatches.map((c) => c.id)) : null;
    // Exclude hidden tasks from the counts.
    const matches = allMatches.filter((c) => !c.hidden);
    const hiddenCount = allMatches.length - matches.length;
    const doneCount = matches.filter((c) => c.done).length;
    const totalCount = matches.length;
    const closedStuck = filter ? [] : this.closedStuck();
    // Drawn once the week is in: before that it's an empty list its own tasks, and the alert above them, would push down.
    const showBody = (this.tabbed || !this.collapsed) && (currentWeek != null || this.failed);
    return html`
      <section class="group/section-header flex flex-col gap-1">
        ${this.tabbed
          ? nothing
          : html`<header
              class="flex items-center gap-2 cursor-pointer select-none pt-4 pb-3"
              @click=${this.toggleCollapsed}
            >
              <span
                class="text-muted opacity-60"
                style="width:12px;height:12px;display:inline-flex;"
                >${unsafeHTML(this.collapsed ? CHEVRON_RIGHT_SVG : CHEVRON_DOWN_SVG)}</span
              >
              ${this.editingTitle
                ? html`<input
                    class="text-lg font-semibold text-ink leading-none bg-transparent border-b border-line outline-none"
                    style="letter-spacing:-0.01em;min-width:4ch;"
                    .value=${this.titleValue}
                    autofocus
                    @click=${(e: Event) => e.stopPropagation()}
                    @keydown=${this.onTitleKey}
                    @blur=${(e: Event) => this.commitTitleEdit((e.target as HTMLInputElement).value)}
                  />`
                : html`<h2
                    class="text-lg font-semibold text-ink leading-none cursor-pointer"
                    style="letter-spacing:-0.01em;"
                    title="Double-click to rename"
                    @dblclick=${this.startEditTitle}
                  >${this.titleValue}</h2>`}
              <span class="flex-1"></span>
            </header>`}

        ${!showBody
          ? nothing
          : html`
              ${!this.tabbed && this.showMeetings ? html`<week-meetings></week-meetings>` : nothing}
              ${!filter && onCurrent && this.leftoverCount > 0
                ? html`<div class="flex justify-end pb-1">
                    <button
                      type="button"
                      class="inline-flex items-center gap-1.5 text-xs text-muted hover:text-ink"
                      @click=${this.doCarry}
                    ><span style="width:14px;height:14px;display:inline-flex;">${unsafeHTML(CARRY_SVG)}</span
                    >Pull ${this.leftoverCount} open task${this.leftoverCount === 1 ? "" : "s"} from last week</button>
                  </div>`
                : nothing}
              ${filter ? nothing : this.renderStuck()}
              <weekly-commits .grouped=${this.grouped} .mode=${"open"} .matchingIds=${matchingIds}></weekly-commits>
              ${filter
                ? html`
                    <p class=${totalCount ? "sr-only" : "px-4 py-2 text-sm text-muted"} role="status">${totalCount
                      ? `${totalCount} matching task${totalCount === 1 ? "" : "s"}`
                      : "No matching tasks this week"}</p>
                    ${doneCount > 0 ? html`
                      <div class="mt-3 px-4 text-xs text-muted">Done</div>
                      <weekly-commits .grouped=${this.grouped} .mode=${"done"} .matchingIds=${matchingIds}></weekly-commits>
                    ` : nothing}
                    ${hiddenCount > 0 ? html`
                      <div class="mt-3 px-4 text-xs text-muted">Hidden</div>
                      <weekly-commits .grouped=${this.grouped} .mode=${"hidden"} .matchingIds=${matchingIds}></weekly-commits>
                    ` : nothing}
                  `
                : doneCount > 0 || closedStuck.length > 0 || hiddenCount > 0
                ? html`
                    <div class="week-done-row">
                      ${/* One fold for everything off the list (2026-12-07: not two
                           drop-downs): done tasks, closed alerts, then the hidden ones. */ ""}
                      ${foldToggle({
                        open: !this.hideDone,
                        label: doneCount > 0
                          ? `Done (${doneCount})` + (hiddenCount > 0 ? ` · ${hiddenCount} hidden` : "")
                          : hiddenCount > 0
                            ? `${hiddenCount} hidden`
                            : `${closedStuck.length} closed alert${closedStuck.length === 1 ? "" : "s"}`,
                        onToggle: (e) => this.toggleHideDone(e),
                      })}
                    </div>
                    ${this.hideDone
                      ? nothing
                      : html`${this.renderClosedStuck(closedStuck)}${doneCount > 0 ? html`<weekly-commits .grouped=${this.grouped} .mode=${"done"}></weekly-commits>` : nothing}
                          ${/* What he took off the week waits here; its × deletes for good. */ ""}
                          ${hiddenCount > 0 ? html`
                            ${doneCount > 0 || closedStuck.length > 0 ? html`<div class="mt-3 px-4 text-xs text-muted">Hidden</div>` : nothing}
                            <weekly-commits .grouped=${this.grouped} id="hidden-commits" .mode=${"hidden"}></weekly-commits>` : nothing}`}
                  `
                : nothing}
            `}
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "week-section": WeekSection;
  }
}
