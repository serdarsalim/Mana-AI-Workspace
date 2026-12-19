// Kebab → modal: edit color, icon, target date, status; view history;
// archive or permanently delete. Driven by props + the cockpit store.
//
// Open/close is controlled by the `goalId` property: set a number to show,
// null to hide. We fetch the GoalSummary on open and keep a local copy so
// the form remains stable while edits are pending.

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/date-picker";
import type { ManaDatePicker } from "@/components/ui/date-picker";
import { api } from "@/api/client";
import { manaStore } from "@/store/mana-store";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { CHEVRON_DOWN_SVG, CHEVRON_RIGHT_SVG } from "./icons";
import "@/components/ui/sc-dialog";
import "@/components/ui/sc-button";
import "./goal-history-popover";
import { GOAL_COLORS, GOAL_SYMBOLS } from "./goal-appearance";
import type {
  GoalRow,
  KeyResultRow,
  WeeklyCommitmentRow,
  GoalEventRow,
  GoalStatus,
  NorthStarRow,
  GoalSummary,
} from "@shared/types";

const STATUSES: { value: GoalStatus; label: string }[] = [
  { value: "active", label: "active" },
  { value: "paused", label: "paused" },
  { value: "shipped", label: "shipped" },
  { value: "killed", label: "archived" },
];

@customElement("goal-modal")
export class GoalModalEl extends TailwindElement {
  /** When non-null, the modal is open and shows this goal's details. */
  @property({ type: Number }) goalId: number | null = null;
  /** When true (and no goalId), the modal opens as a blank create form. */
  @property({ type: Boolean }) creating = false;
  /** North-star palette (drives the dropdown). */
  @property({ attribute: false }) northStars: NorthStarRow[] = [];

  @state() private goal: GoalRow | null = null;
  @state() private keyResults: KeyResultRow[] = [];
  @state() private commitments: WeeklyCommitmentRow[] = [];
  @state() private events: GoalEventRow[] = [];
  @state() private stats: GoalSummary["stats"] | null = null;
  @state() private loading = false;
  // The completed (KRs + shipped commits) section is collapsed by default —
  // it can get long and lives below history as reference, not primary content.
  @state() private completedOpen = false;

  // Working copy of the editable fields. Decoupled from `goal` so the user
  // can edit freely without optimistic UI lying to them.
  @state() private editTitle = "";
  @state() private editNorthStar = "";
  @state() private editTargetDate = "";
  @state() private editStatus: GoalStatus = "active";
  @state() private editColor: string | null = null;
  @state() private editSymbol: string | null = null;

  override updated(changed: Map<string, unknown>) {
    if (changed.has("goalId")) {
      if (this.goalId == null) {
        this.reset();
      } else {
        void this.fetch(this.goalId);
      }
    }
    // Entering create mode → start from a clean slate.
    if (changed.has("creating") && this.creating) {
      this.reset();
      this.editTitle = "";
      this.editNorthStar = "";
      this.editTargetDate = "";
      this.editStatus = "active";
      this.editColor = null;
      this.editSymbol = null;
    }
  }

  private reset() {
    this.goal = null;
    this.keyResults = [];
    this.commitments = [];
    this.events = [];
    this.stats = null;
  }

  private async fetch(id: number) {
    this.loading = true;
    try {
      const summary = await api.goals.summary(id);
      this.goal = summary.goal;
      this.keyResults = summary.keyResults;
      this.commitments = summary.commitments;
      this.events = summary.events;
      this.stats = summary.stats;
      this.editNorthStar = summary.goal.north_star ?? "";
      this.editTargetDate = summary.goal.target_date ?? "";
      this.editStatus = summary.goal.status;
      this.editColor = summary.goal.color ?? null;
      this.editSymbol = summary.goal.symbol ?? null;
    } finally {
      this.loading = false;
    }
  }

  private close() {
    this.dispatchEvent(
      new CustomEvent("close", { bubbles: true, composed: true }),
    );
  }

  private async save() {
    if (!this.goal) return;
    await manaStore.getState().updateGoal(this.goal.id, {
      northStar: this.editNorthStar || null,
      targetDate: this.editTargetDate || null,
      status: this.editStatus,
      color: this.editColor,
      symbol: this.editSymbol,
    });
    this.close();
  }

  private async archive() {
    if (!this.goal) return;
    if (
      !confirm(
        `archive "${this.goal.title}"? it stays in history, hidden from the board.`,
      )
    )
      return;
    await manaStore.getState().deleteGoal(this.goal.id, false);
    this.close();
  }

  private async destroy() {
    if (!this.goal) return;
    if (
      !confirm(
        `permanently delete "${this.goal.title}"? this cannot be undone — key results, commits' goal link, and event history all go.`,
      )
    )
      return;
    await manaStore.getState().deleteGoal(this.goal.id, true);
    this.close();
  }

  private async unarchive() {
    if (!this.goal) return;
    await manaStore.getState().updateGoal(this.goal.id, { status: "active" });
    this.close();
  }

  private renderStats() {
    if (!this.stats) return nothing;
    return html`
      <div class="gm-stats flex gap-4 text-sm mb-3">
        <div class="flex flex-col">
          <strong>${this.stats.doneKRs}</strong>
          <span class="text-xs text-muted"
            >done / ${this.stats.totalKRs} KRs</span
          >
        </div>
        <div class="flex flex-col">
          <strong>${this.stats.doneCommits}</strong>
          <span class="text-xs text-muted"
            >done / ${this.stats.totalCommits} commits</span
          >
        </div>
        <div class="flex flex-col">
          <strong>${this.goal?.status}</strong>
          <span class="text-xs text-muted">status</span>
        </div>
      </div>
    `;
  }

  // Collapsible "Completed" section: achieved KRs + shipped commitments.
  // Sits below history; collapsed by default.
  private renderCompleted() {
    const doneKRs = this.keyResults.filter((k) => k.done);
    const doneCommits = this.commitments.filter((c) => c.done);
    const total = doneKRs.length + doneCommits.length;
    if (total === 0) return nothing;
    return html`
      <div class="gm-field mb-3">
        <button
          type="button"
          class="flex items-center gap-1.5 text-xs text-muted hover:text-ink"
          @click=${() => (this.completedOpen = !this.completedOpen)}
        >
          <span style="width:11px;height:11px;display:inline-flex;"
            >${unsafeHTML(
              this.completedOpen ? CHEVRON_DOWN_SVG : CHEVRON_RIGHT_SVG,
            )}</span
          >
          Completed (${total})
        </button>
        ${this.completedOpen
          ? html`<div class="mt-2">
              ${doneKRs.length
                ? html`<div class="mb-3">
                    <label class="block text-xs text-muted mb-1">achieved KRs</label>
                    <ul class="text-sm">
                      ${doneKRs.map((kr) => html`<li>✓ ${kr.title}</li>`)}
                    </ul>
                  </div>`
                : nothing}
              ${doneCommits.length
                ? html`<div>
                    <label class="block text-xs text-muted mb-1"
                      >shipped commitments</label
                    >
                    <ul class="text-sm">
                      ${doneCommits.map(
                        (c) => html`
                          <li class="flex justify-between gap-2">
                            <span>✓ ${c.title}</span>
                            <span class="text-xs text-muted">${c.week}</span>
                          </li>
                        `,
                      )}
                    </ul>
                  </div>`
                : nothing}
            </div>`
          : nothing}
      </div>
    `;
  }

  private async createNew() {
    const title = this.editTitle.trim();
    if (!title) return;
    await manaStore.getState().createGoal({
      title,
      targetDate: this.editTargetDate || null,
      color: this.editColor,
      symbol: this.editSymbol,
    });
    this.close();
  }

  // Shared field renderers — used by both the edit and create forms.
  private renderColorField() {
    return html`
      <div class="gm-field mb-3">
        <label class="block text-xs text-muted mb-1">color</label>
        <div class="flex flex-wrap gap-2 items-center">
          <button
            type="button"
            class="w-6 h-6 rounded-full border-2 grid place-items-center transition-all ${this.editColor == null ? "border-ink" : "border-line"}"
            title="none"
            @click=${() => (this.editColor = null)}
          >
            <span class="text-muted text-xs">—</span>
          </button>
          ${GOAL_COLORS.map(
            (c) => html`
              <button
                type="button"
                class="w-6 h-6 rounded-full border-2 transition-all ${this.editColor === c ? "border-ink scale-110" : "border-transparent"}"
                style="background:var(--nsc-${c})"
                title=${c}
                @click=${() => (this.editColor = this.editColor === c ? null : c)}
              ></button>
            `,
          )}
        </div>
      </div>
    `;
  }

  private renderSymbolField() {
    return html`
      <div class="gm-field mb-3">
        <label class="block text-xs text-muted mb-1">icon</label>
        <div class="flex flex-wrap gap-1">
          <button
            type="button"
            class="w-7 h-7 grid place-items-center rounded border transition-colors ${this.editSymbol == null ? "border-ink bg-hover" : "border-line hover:bg-hover"}"
            title="none"
            @click=${() => (this.editSymbol = null)}
          >
            <span class="text-muted">—</span>
          </button>
          ${GOAL_SYMBOLS.map(
            (sym) => html`
              <button
                type="button"
                class="w-7 h-7 grid place-items-center rounded border transition-colors ${this.editSymbol === sym ? "border-ink bg-hover" : "border-line hover:bg-hover"}"
                title=${sym}
                @click=${() => (this.editSymbol = this.editSymbol === sym ? null : sym)}
              >
                <sc-icon name="lucide-${sym}"></sc-icon>
              </button>
            `,
          )}
        </div>
      </div>
    `;
  }

  private renderTargetDateField() {
    return html`
      <div class="gm-field mb-3">
        <label class="block text-xs text-muted mb-1">target date</label>
        <mana-date-picker
          clearable
          class="block"
          label="Target date"
          placeholder="No target date"
          field-class="w-full border border-line rounded px-2 py-1 text-sm bg-transparent"
          .value=${this.editTargetDate}
          @change=${(e: Event) =>
            (this.editTargetDate = (e.target as ManaDatePicker).value)}
        ></mana-date-picker>
      </div>
    `;
  }

  private renderCreateForm() {
    return html`
      <div class="gm-field mb-3">
        <label class="block text-xs text-muted mb-1">title</label>
        <input
          type="text"
          class="w-full border border-line rounded px-2 py-1 text-sm bg-transparent"
          placeholder="What do you want to achieve?"
          .value=${this.editTitle}
          autofocus
          @input=${(e: Event) =>
            (this.editTitle = (e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void this.createNew();
            }
          }}
        />
      </div>
      ${this.renderColorField()} ${this.renderSymbolField()}
      ${this.renderTargetDateField()}
      <div class="gm-actions flex gap-2 justify-end pt-3 border-t border-line">
        <button
          type="button"
          class="text-sm px-3 py-1 border border-line rounded"
          @click=${() => this.close()}
        >
          cancel
        </button>
        <button type="button" class="btn-primary" @click=${this.createNew}>
          create goal
        </button>
      </div>
    `;
  }

  override render() {
    const open = this.goalId != null || this.creating;
    const isKilled = this.goal?.status === "killed";
    return html`
      <sc-dialog
        ?open=${open}
        style="--sc-dialog-width: 624px;"
        .label=${this.creating ? "New goal" : this.goal?.title ?? ""}
        @sc-hide=${() => this.close()}
      >
        ${this.creating
          ? this.renderCreateForm()
          : this.loading || !this.goal
          ? html`<div class="text-sm text-muted">loading…</div>`
          : html`
              ${this.renderStats()}

              ${this.renderColorField()} ${this.renderSymbolField()}
              ${this.renderTargetDateField()}

              <div class="gm-field mb-3">
                <label class="block text-xs text-muted mb-1">status</label>
                <select
                  class="w-full border border-line rounded px-2 py-1 text-sm bg-transparent"
                  .value=${this.editStatus}
                  @change=${(e: Event) =>
                    (this.editStatus = (e.target as HTMLSelectElement)
                      .value as GoalStatus)}
                >
                  ${STATUSES.map(
                    (s) => html`
                      <option
                        value=${s.value}
                        ?selected=${this.editStatus === s.value}
                      >
                        ${s.label}
                      </option>
                    `,
                  )}
                </select>
              </div>

              <div class="gm-field mb-3">
                <label class="block text-xs text-muted mb-1">history</label>
                <goal-history-popover
                  .events=${this.events}
                ></goal-history-popover>
              </div>

              ${this.renderCompleted()}

              <div
                class="gm-actions flex gap-2 justify-end pt-3 border-t border-line"
              >
                ${isKilled
                  ? html`<button
                        type="button"
                        class="text-sm text-red-500 hover:underline px-2"
                        @click=${this.destroy}
                      >
                        delete permanently
                      </button>
                      <button
                        type="button"
                        class="text-sm px-3 py-1 border border-line rounded"
                        @click=${this.unarchive}
                      >
                        unarchive
                      </button>`
                  : html`<button
                      type="button"
                      class="text-sm text-red-500 hover:underline px-2"
                      @click=${this.archive}
                    >
                      archive goal
                    </button>`}
                <button
                  type="button"
                  class="btn-primary"
                  @click=${this.save}
                >
                  save
                </button>
              </div>
            `}
      </sc-dialog>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "goal-modal": GoalModalEl;
  }
}
