// Owns the list of <commit-row> for the current week + the singleton picker.
//
// Why centralize the picker here: only one picker is open at a time, and
// outside-click logic is simpler when one node manages it. Rows emit
// `open-picker` events; this component creates/destroys the <category-picker>
// portal and routes the `pick` event back to `updateCommitment`.

import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import type { WeeklyCommitmentRow, OpsAction } from "@shared/types";
import { matchingKR } from "@shared/weekly-progress";
import { goalOfCommit } from "@/lib/commit-goal";
import { autoFixNewCommit } from "@/lib/row-text-actions";
import { pasteAsLink, plainText } from "@/rich-text";
import "./commit-row";
import "./category-picker";
import type { PickerSelection } from "./category-picker";
import { FlashSet } from "@/lib/agent-flash";
import { showPlannerNote, unparkToWeek } from "@/lib/planner-moves";
import { FRESH_ROWS_EVENT, clearFresh, freshIds, markFresh } from "@/lib/fresh-rows";

@customElement("weekly-commits")
export class WeeklyCommits extends TailwindElement {
  // Which slice of the week to show: open tasks (above the toggle) or done
  // tasks (below it). Keeps the two groups in separate, independently-placed
  // instances.
  @property({ type: Boolean }) grouped = false;
  @property() mode: "open" | "done" | "hidden" = "open";
  @property({ attribute: false }) matchingIds: ReadonlySet<number> | null = null;
  @state() private pickerCommitId: number | null = null;
  @state() private pickerAnchor: HTMLElement | null = null;
  // True while an idea is being dragged over the list (promote → task).
  @state() private dragOverIdea = false;
  // Tasks just added by an agent or moved in from Backlog: green until touched
  // or reload. The set lives in fresh-rows so it outlasts a tab switch.
  @state() private highlightIds = freshIds("commitment");
  private onFresh = (): void => { this.highlightIds = freshIds("commitment"); };
  // Tasks an agent just edited or removed (live feed): tinted until seen.
  private flash = new FlashSet(this, "commitment");

  private unsubCommits?: () => void;
  private unsubGoals?: () => void;

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubCommits = bindStore(this, manaStore, (s) => s.commitments);
    this.unsubGoals = bindStore(this, manaStore, (s) => s.goals);
    // week-section already reloads commitments on the same event; we just note
    // which ids to paint. Both halves listen: an agent can mark a task done.
    document.addEventListener("ops-event", this.onOpsEvent as EventListener);
    document.addEventListener(FRESH_ROWS_EVENT, this.onFresh);
    this.onFresh();
  }
  override disconnectedCallback(): void {
    document.removeEventListener(FRESH_ROWS_EVENT, this.onFresh);
    super.disconnectedCallback();
    this.unsubCommits?.();
    this.unsubGoals?.();
    document.removeEventListener("ops-event", this.onOpsEvent as EventListener);
  }

  private onOpsEvent = (e: Event): void => {
    const a = (e as CustomEvent<OpsAction>).detail;
    this.flash.take(a);
    // Newly agent-added tasks are undone, so only the "open" list highlights.
    if (this.mode === "open" && a?.action === "refresh" && a.added?.kind === "commitment") {
      markFresh("commitment", a.added.id);
    }
  };

  private onCommitTouched = (e: Event): void => {
    const id = (e as CustomEvent<{ id: number }>).detail?.id;
    if (id != null) clearFresh("commitment", id);
  };

  private onOpenPicker(e: CustomEvent<{ commitId: number; anchor: HTMLElement }>): void {
    // Toggle off if the same row's marker is clicked again.
    if (this.pickerCommitId === e.detail.commitId) {
      this.closePicker();
      return;
    }
    this.pickerCommitId = e.detail.commitId;
    this.pickerAnchor = e.detail.anchor;
  }

  private closePicker(): void {
    this.pickerCommitId = null;
    this.pickerAnchor = null;
  }

  private async onPick(e: CustomEvent<PickerSelection>): Promise<void> {
    const id = this.pickerCommitId;
    if (id == null) return;
    this.closePicker();
    const store = manaStore.getState();
    const current = store.commitments.find(c => c.id === id);
    const { goalId, keyResultId } = e.detail;
    await store.updateCommitment(id, goalId && goalId !== current?.goal_id ? { goalId } : { goalId, keyResultId });
  }

  // ── Cross-list drop: an idea dragged in from <ideas-section> ───────────────
  private onIdeaDragOver = (e: DragEvent): void => {
    // A task dragged onto a list's empty space: allowed, it moves between hidden and open.
    if (e.dataTransfer?.types.includes("text/x-commit-id")) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; return; }
    if (this.mode !== "open") return;
    if (!e.dataTransfer?.types.includes("text/x-idea-id")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    this.dragOverIdea = true;
  };
  private onIdeaDragLeave = (): void => {
    this.dragOverIdea = false;
  };
  private onIdeaDrop = async (e: DragEvent): Promise<void> => {
    if (e.defaultPrevented) return; // a row took it
    const group = (e.target as HTMLElement).closest<HTMLElement>("[data-week-goal]");
    const goalId = this.grouped && group ? Number(group.dataset.weekGoal) || null : undefined;
    const commitId = Number(e.dataTransfer?.getData("text/x-commit-id"));
    if (commitId) {
      // Empty space in the hidden fold hides the task; in the open or done list it shows it again.
      e.preventDefault();
      const store = manaStore.getState();
      const c = store.commitments.find((x) => x.id === commitId);
      const hidden = this.mode === "hidden";
      const moved = goalId !== undefined && c && c.goal_id !== goalId;
      if (c && (moved || (c.hidden === 1) !== hidden)) {
        await store.updateCommitment(commitId, { ...((c.hidden === 1) !== hidden ? { hidden } : {}), ...(moved ? { goalId } : {}) });
      }
      return;
    }
    if (this.mode !== "open") return;
    const ideaId = e.dataTransfer?.getData("text/x-idea-id");
    if (!ideaId) return;
    e.preventDefault();
    this.dragOverIdea = false;
    const text = (e.dataTransfer?.getData("text/plain") || "").trim();
    if (!text) return;
    // Promote. The shared move creates the task before it deletes the parked
    // item, then refreshes both lists.
    await unparkToWeek(Number(ideaId), text, goalId);
  };

  // A row's index is its place in the whole week (done tasks included), which
  // is what the server's reorder counts in.
  private row(c: WeeklyCommitmentRow, all: WeeklyCommitmentRow[]) {
    return html`<commit-row .grouped=${this.grouped} class=${this.flash.cls(c.id)} data-flash=${this.flash.key(c.id)} .commit=${c} .index=${all.indexOf(c)} .highlight=${this.highlightIds.has(c.id)}></commit-row>`;
  }

  @state() private addGoal?: number | null;

  private async focusAdd(id: number | null) {
    this.addGoal = id;
    await this.updateComplete;
    this.querySelector<HTMLInputElement>(".new-commit-title")?.focus();
  }

  private async add(input: HTMLInputElement, goalId?: number | null) {
    const title = input.value.trim();
    if (!title) return;
    input.value = "";
    try {
      const store = manaStore.getState();
      const keyResultId = goalId === undefined
        ? matchingKR(title, store.goals.filter(g => g.status === "active" && !g.archived).flatMap(g => g.keyResults))
        : null;
      const id = await store.createCommitment({ title, goalId, keyResultId, keepOther: goalId === null });
      void autoFixNewCommit(id, title);
    } catch {
      if (!input.value) input.value = title;
      showPlannerNote(`Couldn't add: ${title}`, "error");
    }
  }

  private groups(commits: WeeklyCommitmentRow[], all: WeeklyCommitmentRow[]) {
    const goals = manaStore.getState().goals;
    const groups = new Map<number | null, WeeklyCommitmentRow[]>();
    for (const c of commits) {
      const id = goalOfCommit(c, goals)?.id ?? null;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id)!.push(c);
    }
    const ids = goals.filter(g => groups.has(g.id)).map(g => g.id);
    const add = this.mode === "open" && !this.matchingIds;
    return repeat([...ids, ...(groups.has(null) ? [null] : [])], id => id, id => {
      const goal = goals.find(g => g.id === id);
      const title = goal?.title ?? "Other";
      return html`<li class="week-group" data-week-goal=${id ?? ""}>
        <h3 class="text-sm font-semibold text-ink">${title}
          ${add && (!goal || (goal.status === "active" && !goal.archived)) ? html`
            <button type="button" aria-label=${`Add a task to ${title}`}
              @click=${() => this.focusAdd(id)}>+</button>` : nothing}
        </h3>
        <ul>
          ${repeat(groups.get(id) ?? [], c => c.id, c => this.row(c, all))}
          ${add && this.addGoal === id ? this.addField(id) : nothing}
        </ul>
      </li>`;
    });
  }

  private addField(goalId?: number | null) {
    return html`<li class="week-add" data-week-goal=${goalId ?? ""}>
      <label class="flex items-center gap-2 pl-4 pr-2 -mx-2 rounded text-sm">
        <span class="commit-handle shrink-0" aria-hidden="true"></span>
        <span class="week-add-circle row-check shrink-0" aria-hidden="true"></span>
        <span class="w-5 shrink-0" aria-hidden="true"></span>
        <input type="text" class="new-commit-title flex-1 min-w-0 bg-transparent text-ink focus:outline-none"
          placeholder="Add a task" aria-label="Add a task"
          @paste=${pasteAsLink} @blur=${(e: FocusEvent) => {
            void this.add(e.currentTarget as HTMLInputElement, goalId);
            this.addGoal = undefined;
          }}
          @keydown=${(e: KeyboardEvent) => {
            const input = e.currentTarget as HTMLInputElement;
            if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); void this.add(input, goalId); }
            if (e.key === "Escape") { input.value = ""; input.blur(); }
          }} />
      </label>
    </li>`;
  }

  override render() {
    const allCommits: WeeklyCommitmentRow[] = manaStore.getState().commitments;
    const commits = allCommits.filter((c) =>
      (this.mode === "hidden" ? c.hidden : !c.hidden && (this.mode === "done" ? c.done : !c.done))
      && (!this.matchingIds || this.matchingIds.has(c.id)),
    );
    const inline = this.grouped && this.addGoal !== undefined && commits.some(c =>
      (goalOfCommit(c, manaStore.getState().goals)?.id ?? null) === this.addGoal);
    const active = commits.find((c) => c.id === this.pickerCommitId) ?? null;
    return html`
      <ul
        class="commits"
        style=${this.mode === "open"
          ? this.dragOverIdea
            ? "min-height:32px;box-shadow:inset 0 0 0 1.5px var(--accent);border-radius:12px;"
            : "min-height:8px;"
          : "min-height:8px;"}
        @open-picker=${this.onOpenPicker}
        @commit-touched=${this.onCommitTouched}
        @dragover=${this.onIdeaDragOver}
        @dragleave=${this.onIdeaDragLeave}
        @drop=${this.onIdeaDrop}
      >
        ${this.grouped
          ? this.groups(commits, allCommits)
          : repeat(commits, c => c.id, c => this.row(c, allCommits))}
        ${this.mode === "open" && !this.matchingIds
          ? this.flash.ghosts.map((g) => html`<li class="wk-row agent-flash agent-flash-removed flex items-center gap-2 py-1 pl-4 pr-2 -mx-2 border-t-2 border-b-2 border-transparent"
              data-flash=${this.flash.key(g.id)} title="Removed by Mana"><span class="min-w-0 truncate">${plainText(g.title)}</span></li>`)
          : nothing}
        ${this.mode === "open" && !this.matchingIds && !inline ? this.addField() : nothing}
      </ul>
      ${active && this.pickerAnchor
        ? html`
            <category-picker
              .anchor=${this.pickerAnchor}
              .currentGoalId=${active.goal_id}
              .currentKeyResultId=${active.key_result_id}
              @pick=${this.onPick}
              @close=${this.closePicker}
            ></category-picker>
          `
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "weekly-commits": WeeklyCommits;
  }
}
