// The RIGHT-PANE MIDDLE section: header (collapsible), goal list, + add goal,
// and a text toggle for archived goals below the active cards.
//
// Subscribes to the cockpit store for goals / archived count / north stars and
// kicks off an initial load on connect. Also listens for the mentor's
// `ops-event` so backend-side mutations refresh the list (the chat surface
// dispatches OpsAction details when [[ops:...]] markers fire).
//
// One <goal-modal> instance hangs off the section; <goal-row> dispatches
// `open-modal` and we pin the active id here.

import { html, nothing } from "lit";
import { customElement, state, property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore, type GoalWithKRs } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import type { OpsAction } from "@shared/types";
import { CHEVRON_DOWN_SVG, CHEVRON_RIGHT_SVG } from "./icons";
import { FlashSet } from "@/lib/agent-flash";
import "./goal-row";
import "./goal-modal";
import { foldToggle } from "@/components/ui/fold-toggle";

const SECTION_COLLAPSED_KEY = "mana.cockpit.goalsSectionCollapsed";
const GOALS_TITLE_KEY = "mana.cockpit.goalsSection.title";
const DEFAULT_GOALS_TITLE = "Goals";

@customElement("goals-section")
export class GoalsSectionEl extends TailwindElement {
  // Rendered inside <planner-tabs>: the tab owns the label, so drop our own
  // chevron/title header and stay expanded regardless of sectionCollapsed.
  @property({ type: Boolean }) tabbed = false;
  @state() private sectionCollapsed = false;
  @state() private editingTitle = false;
  @state() private titleValue = DEFAULT_GOALS_TITLE;
  @state() private creatingGoal = false;
  @state() private activeModalId: number | null = null;
  // Goals/KRs the agent just added this session — green until touched or reload.
  @state() private highlightGoalIds = new Set<number>();
  @state() private highlightKrIds = new Set<number>();
  // Goals/KRs an agent just edited (live feed): brief green wash.
  private flashGoals = new FlashSet(this, "goal");
  private flashKrs = new FlashSet(this, "kr");

  private unsubGoals?: () => void;
  private unsubArchived?: () => void;
  private unsubStars?: () => void;

  override connectedCallback(): void {
    super.connectedCallback();
    this.sectionCollapsed =
      localStorage.getItem(SECTION_COLLAPSED_KEY) === "1";
    this.titleValue = localStorage.getItem(GOALS_TITLE_KEY) ?? DEFAULT_GOALS_TITLE;
    void fetch("/api/settings").then(r => r.json()).then((s: Record<string, string>) => {
      const v = s["ui.section.goals.title"];
      if (v) { this.titleValue = v; localStorage.setItem(GOALS_TITLE_KEY, v); }
    }).catch(() => {});
    this.unsubGoals = bindStore(this, manaStore, (s) => s.goals);
    this.unsubArchived = bindStore(
      this,
      manaStore,
      (s) => `${s.goalsArchivedCount}:${s.includeArchivedGoals}`,
    );
    this.unsubStars = bindStore(this, manaStore, (s) => s.northStars);
    // Initial loads (idempotent if already loaded).
    void manaStore.getState().loadGoals().catch(() => {});
    void manaStore.getState().loadNorthStars().catch(() => {});
    document.addEventListener("ops-event", this.onOpsEvent as EventListener);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubGoals?.();
    this.unsubArchived?.();
    this.unsubStars?.();
    document.removeEventListener("ops-event", this.onOpsEvent as EventListener);
  }

  private onOpsEvent = (e: Event) => {
    const detail = (e as CustomEvent<OpsAction>).detail;
    if (!detail) return;
    // The mentor's ops surface is coarse: refresh / load-week / error. Any
    // refresh might have touched goals or KRs, so reload defensively.
    if (detail.action === "refresh" || detail.action === "load-week") {
      this.flashGoals.take(detail);
      this.flashKrs.take(detail);
      // Paint agent-added goals/KRs green until the user touches them.
      if (detail.action === "refresh" && detail.added?.kind === "goal") {
        this.highlightGoalIds = new Set(this.highlightGoalIds).add(detail.added.id);
      } else if (detail.action === "refresh" && detail.added?.kind === "kr") {
        this.highlightKrIds = new Set(this.highlightKrIds).add(detail.added.id);
      }
      void manaStore.getState().loadGoals().catch(() => {});
    }
  };

  private onGoalTouched = (e: Event): void => {
    const id = (e as CustomEvent<{ id: number }>).detail?.id;
    if (id == null || !this.highlightGoalIds.has(id)) return;
    const next = new Set(this.highlightGoalIds);
    next.delete(id);
    this.highlightGoalIds = next;
  };

  private onKrTouched = (e: Event): void => {
    const id = (e as CustomEvent<{ id: number }>).detail?.id;
    if (id == null || !this.highlightKrIds.has(id)) return;
    const next = new Set(this.highlightKrIds);
    next.delete(id);
    this.highlightKrIds = next;
  };

  private toggleSection = () => {
    const wasCollapsed = this.sectionCollapsed;
    this.sectionCollapsed = !this.sectionCollapsed;
    localStorage.setItem(
      SECTION_COLLAPSED_KEY,
      this.sectionCollapsed ? "1" : "0",
    );
    // When opening the section, also clear per-goal collapsed set so every
    // goal shows its KRs without further clicks.
    if (wasCollapsed && !this.sectionCollapsed) {
      try {
        localStorage.setItem("mana.cockpit.collapsedGoals", "[]");
        // Make mounted <goal-row> children re-read by dispatching a
        // synthetic event they can listen for. Simpler: just reload via
        // global storage event — manually fire one for the same tab.
        window.dispatchEvent(
          new StorageEvent("storage", { key: "mana.cockpit.collapsedGoals" }),
        );
      } catch {}
    }
  };

  private async toggleArchived() {
    const s = manaStore.getState();
    await s.toggleArchivedGoals(!s.includeArchivedGoals);
  }

  // Opens the goal modal in create mode (title + color + symbol + date).
  // Called by <planner-tabs>, whose tab row holds the New goal button.
  openCreate(): void {
    this.creatingGoal = true;
  }

  private startEditTitle(e: Event): void {
    e.stopPropagation();
    this.editingTitle = true;
  }
  private commitTitleEdit(val: string): void {
    const trimmed = val.trim() || DEFAULT_GOALS_TITLE;
    this.editingTitle = false;
    this.titleValue = trimmed;
    localStorage.setItem(GOALS_TITLE_KEY, trimmed);
    void fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ "ui.section.goals.title": trimmed }) });
  }
  private onTitleKey(e: KeyboardEvent): void {
    if (e.key === "Enter") { e.preventDefault(); this.commitTitleEdit((e.target as HTMLInputElement).value); }
    else if (e.key === "Escape") { e.preventDefault(); this.editingTitle = false; }
  }

  private renderGoalList(goals: GoalWithKRs[], id: string) {
    const stars = manaStore.getState().northStars;
    return html`
      <ul
        id=${id} class="goal-list flex flex-col"
        @goal-touched=${this.onGoalTouched}
        @kr-touched=${this.onKrTouched}
      >
        ${goals.map(
          (g) => html`
            <goal-row
              .goal=${g}
              .northStars=${stars}
              .highlight=${this.highlightGoalIds.has(g.id)}
              .highlightKrIds=${this.highlightKrIds}
              .flashKrIds=${this.flashKrs.ids}
              class=${this.flashGoals.cls(g.id)}
              data-flash=${this.flashGoals.key(g.id)}
              @open-modal=${(e: CustomEvent<{ id: number }>) =>
                (this.activeModalId = e.detail.id)}
            ></goal-row>
          `,
        )}
      </ul>
    `;
  }

  override render() {
    const s = manaStore.getState();
    const goals = s.goals;
    const stars = s.northStars;
    const archivedCount = s.goalsArchivedCount;
    const includeArchived = s.includeArchivedGoals;

    const showBody = this.tabbed || !this.sectionCollapsed;
    return html`
      <section class="goals-section flex flex-col gap-1 ${this.tabbed ? "" : "pb-16"}">
        ${this.tabbed
          ? nothing
          : html`<header
              class="goals-header flex items-center gap-2 cursor-pointer select-none pt-4 pb-3"
              @click=${this.toggleSection}
            >
              <span
                class="text-muted opacity-60"
                style="width:12px;height:12px;display:inline-flex;"
                >${unsafeHTML(
                  this.sectionCollapsed ? CHEVRON_RIGHT_SVG : CHEVRON_DOWN_SVG,
                )}</span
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
            </header>`}

        ${!showBody
          ? nothing
          : html`
              ${this.renderGoalList(goals.filter(g => !g.archived), "active-goals")}
              ${archivedCount > 0
                ? foldToggle({
                    open: includeArchived,
                    label: `${archivedCount} archived`,
                    controls: "archived-goals",
                    align: "goal",
                    onToggle: () => void this.toggleArchived(),
                  })
                : nothing}
              ${includeArchived ? this.renderGoalList(goals.filter(g => g.archived), "archived-goals") : nothing}
            `}

        <goal-modal
          .goalId=${this.activeModalId}
          .creating=${this.creatingGoal}
          .northStars=${stars}
          @close=${() => {
            this.activeModalId = null;
            this.creatingGoal = false;
          }}
        ></goal-modal>
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "goals-section": GoalsSectionEl;
  }
}
