// One key-result row inside an expanded goal. Things-3-flavored: tiny 14px
// circular checkbox, click-to-edit title, hover-reveal delete on the right.
//
// Mutations go straight through the cockpit store so the parent <goal-row>
// doesn't need to forward callbacks. The store refetches goals on every
// mutation, which re-renders the list and replaces this element.

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/date-picker";
import type { ManaDatePicker } from "@/components/ui/date-picker";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import type { KeyResultRow as KeyResult } from "@shared/types";
import { attachSwipe, deleteWithUndo, isPendingDelete, isPhone, PENDING_DELETE_EVENT, showUndo } from "@/lib/touch-rows";
import { openGoalsSheet } from "@/components/goals/goals-sheet";

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function formatDayMonthYear(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const day = Number(m[3]);
  const month = MONTHS[Number(m[2]) - 1];
  const yy = m[1]!.slice(2);
  return `${day} ${month} ${yy}`;
}

function daysUntil(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const t = new Date(`${iso}T00:00:00`).getTime();
  return Math.round((t - Date.now()) / 86_400_000);
}

@customElement("key-result-row")
export class KeyResultRowEl extends TailwindElement {
  @property({ attribute: false }) kr!: KeyResult;
  @property({ attribute: false }) index = 0;
  // Green until touched — set by <goal-row> for KRs the agent just added.
  @property({ type: Boolean }) highlight = false;
  @state() private editing = false;
  @state() private dragEnabled = false;
  @state() private dragOverPos: "before" | "after" | null = null;

  private unsubFocused?: () => void;
  private detachSwipe?: () => void;
  private onPendingDelete = () => this.requestUpdate();

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubFocused = bindStore(this, manaStore, (s) => s.focusedRowKey);
    window.addEventListener(PENDING_DELETE_EVENT, this.onPendingDelete);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubFocused?.();
    this.detachSwipe?.();
    this.detachSwipe = undefined;
    window.removeEventListener(PENDING_DELETE_EVENT, this.onPendingDelete);
  }

  // Phone: swipe right completes, swipe left deletes; both offer Undo.
  protected override updated(): void {
    this.style.display = isPendingDelete(`kr:${this.kr.id}`) ? "none" : "";
    if (this.detachSwipe) return;
    const li = this.querySelector<HTMLElement>("li.kr");
    if (!li) return;
    this.detachSwipe = attachSwipe(li, {
      onRight: () => {
        const was = this.kr.done === 1;
        void this.toggleDone();
        showUndo(was ? "Marked not done" : "Completed", { onUndo: () => void manaStore.getState().updateKeyResult(this.kr.id, { done: was }) });
      },
      onLeft: () => {
        const id = this.kr.id;
        deleteWithUndo(`kr:${id}`, "Key result deleted", () => manaStore.getState().deleteKeyResult(id));
      },
    });
  }

  // Phone: a tap anywhere on the row opens it in the bottom panel.
  private onRowTap = (e: MouseEvent) => {
    if (!isPhone() || this.editing) return;
    if ((e.target as HTMLElement).closest("button, input, textarea, mana-date-picker")) return;
    this.clearHighlight();
    openGoalsSheet({ kind: "kr", id: this.kr.id });
  };

  // Tell <goals-section> (via bubbling) to drop this row's green highlight.
  private clearHighlight(): void {
    if (!this.highlight) return;
    this.dispatchEvent(new CustomEvent("kr-touched", {
      detail: { id: this.kr.id }, bubbles: true, composed: true,
    }));
  }

  private async toggleDone() {
    this.clearHighlight();
    await manaStore
      .getState()
      .updateKeyResult(this.kr.id, { done: !this.kr.done });
  }

  private async delete() {
    await manaStore.getState().deleteKeyResult(this.kr.id);
  }

  private onHandleDown = () => {
    this.dragEnabled = true;
  };

  private onDragStart = (e: DragEvent) => {
    if (!this.dragEnabled) {
      e.preventDefault();
      return;
    }
    if (e.dataTransfer) {
      e.dataTransfer.setData("text/x-kr-id", String(this.kr.id));
      e.dataTransfer.effectAllowed = "move";
    }
  };

  private onDragEnd = () => {
    this.dragEnabled = false;
    this.dragOverPos = null;
  };

  private onDragOver = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes("text/x-kr-id")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.dragOverPos = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
  };

  private onDragLeave = () => {
    this.dragOverPos = null;
  };

  private onDrop = async (e: DragEvent) => {
    const raw = e.dataTransfer?.getData("text/x-kr-id");
    const droppedId = raw ? Number(raw) : NaN;
    const pos = this.dragOverPos;
    this.dragOverPos = null;
    if (!Number.isFinite(droppedId) || droppedId === this.kr.id) return;
    e.preventDefault();
    const target = pos === "after" ? this.index + 1 : this.index;
    // Dropped from another goal, it moves to this row's goal: the server tells by the goal named.
    await manaStore.getState().reorderKeyResult(droppedId, target, this.kr.goal_id);
  };

  private startEdit() {
    if (this.editing) return;
    this.clearHighlight();
    if (isPhone()) { openGoalsSheet({ kind: "kr", id: this.kr.id }); return; }
    this.editing = true;
  }

  async focusTitle(): Promise<void> {
    if (!this.editing) { this.clearHighlight(); this.editing = true; }
    await this.updateComplete;
    const input = this.querySelector<HTMLInputElement>("input.kr-title");
    input?.focus();
    input?.select();
  }

  private async commitEdit(value: string) {
    const trimmed = value.trim();
    this.editing = false;
    if (!trimmed || trimmed === this.kr.title) return;
    await manaStore
      .getState()
      .updateKeyResult(this.kr.id, { title: trimmed });
  }

  private async pickDate(e: Event) {
    e.stopPropagation();
    const picker = this.querySelector<ManaDatePicker>(
      "mana-date-picker.kr-date-picker",
    );
    await picker?.show(e.currentTarget as Element);
  }

  private async onDateChange(e: Event) {
    const val = (e.target as HTMLInputElement).value;
    await manaStore
      .getState()
      .updateKeyResult(this.kr.id, { targetDate: val || null });
  }

  // Status chip. Done → green "Done"; otherwise the target date,
  // colored by urgency (overdue = red pill, within a week = amber). Empty state
  // keeps the hover-revealed "+ date" affordance. Date stays click-to-edit.
  private renderDateChip() {
    if (this.kr.done === 1) {
      return html`<span
        class="kr-chip shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded-full"
        style="color:var(--nsc-green);background:color-mix(in srgb, var(--nsc-green) 13%, transparent);"
        >Done</span
      >`;
    }
    if (this.kr.target_date) {
      const d = daysUntil(this.kr.target_date);
      if (d != null && d < 0) {
        return html`<button
          type="button"
          class="kr-date-btn shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded-full"
          style="color:var(--nsc-red);background:color-mix(in srgb, var(--nsc-red) 13%, transparent);"
          title="Change target date"
          @click=${this.pickDate}
        >
          Overdue
        </button>`;
      }
      const soon = d != null && d <= 7;
      return html`<button
        type="button"
        class="kr-date-btn shrink-0 text-xs hover:opacity-80"
        style="color:${soon ? "var(--nsc-amber)" : "var(--color-muted)"};"
        title="Change target date"
        @click=${this.pickDate}
      >
        ${formatDayMonthYear(this.kr.target_date)}
      </button>`;
    }
    return html`<button
      type="button"
      class="kr-date-btn empty shrink-0 text-xs text-muted opacity-0 group-hover/kr:opacity-60 hover:!opacity-100"
      title="Set target date"
      @click=${this.pickDate}
    >
      + date
    </button>`;
  }

  private onEditKeydown = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void this.commitEdit((e.target as HTMLInputElement).value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      this.editing = false;
    }
  };

  override render() {
    const done = this.kr.done === 1;
    const dropClass =
      this.dragOverPos === "before"
        ? "border-t-2 border-t-accent"
        : this.dragOverPos === "after"
          ? "border-b-2 border-b-accent"
          : "border-t-2 border-b-2 border-transparent";
    const rowKey = `kr:${this.kr.id}`;
    const focused = manaStore.getState().focusedRowKey === rowKey;
    const focusBg = focused ? "bg-hover" : "";
    return html`
      <li
        class="kr group/kr relative flex items-center gap-2 py-0.5 px-2 -mx-2 rounded hover:bg-hover ${dropClass} ${done ? "done opacity-60" : ""} ${focusBg}"
        data-row-key=${rowKey}
        draggable=${this.dragEnabled ? "true" : "false"}
        @dragstart=${this.onDragStart}
        @dragend=${this.onDragEnd}
        @dragover=${this.onDragOver}
        @dragleave=${this.onDragLeave}
        @drop=${this.onDrop}
        @click=${this.onRowTap}
      >
        <span
          class="kr-handle hidden lg:inline-flex shrink-0 cursor-grab text-muted opacity-0 group-hover/kr:opacity-60 hover:!opacity-100 select-none leading-none"
          title="Drag to reorder"
          style="font-size:14px;letter-spacing:-1px;"
          @mousedown=${this.onHandleDown}
          @mouseup=${() => (this.dragEnabled = false)}
        >⠿</span>
        <button
          type="button"
          class="kr-check row-check shrink-0 inline-flex items-center justify-center rounded-full transition-colors ${done
            ? "bg-accent border-accent"
            : "bg-transparent border-line hover:border-ink"}"
          style="width:16px;height:16px;border-width:1.5px;border-style:solid;"
          aria-label=${done ? "Mark incomplete" : "Mark complete"}
          @click=${this.toggleDone}
        >
          ${done
            ? html`<svg
                width="10"
                height="10"
                viewBox="0 0 16 16"
                fill="none"
                stroke="#fff"
                stroke-width="2.4"
                stroke-linecap="round"
                stroke-linejoin="round"
                style="transition: transform .14s cubic-bezier(.34,1.56,.64,1);"
              >
                <path d="M3 8.5 L6.5 12 L13 4.5" />
              </svg>`
            : nothing}
        </button>
        ${this.renderDateChip()}
        ${this.editing
          ? html`<input
              class="kr-title inline-edit flex-1 bg-transparent border-b border-line text-sm outline-none"
              .value=${this.kr.title}
              placeholder="Unnamed key result"
              aria-label="Key result title"
              autofocus
              data-quote-from="my goals, a key result"
              data-quote-skip="1"
              @pointerdown=${(e: Event) => delete (e.currentTarget as HTMLElement).dataset.quoteSkip}
              @keydown=${this.onEditKeydown}
              @blur=${(e: Event) =>
                this.commitEdit((e.target as HTMLInputElement).value)}
            />`
          : html`<span
              class="kr-title flex-1 text-sm cursor-text ${done
                ? "line-through"
                : this.highlight
                  ? "font-medium"
                  : ""} ${this.kr.title ? "" : "text-muted"}"
              style=${this.highlight && !done ? "color:var(--nsc-green);" : ""}
              @click=${this.startEdit}
              >${this.kr.title || "Unnamed key result"}</span
            >`}
        <mana-date-picker
          headless
          clearable
          class="kr-date-picker"
          label="Target date"
          .value=${this.kr.target_date ?? ""}
          @change=${this.onDateChange}
        ></mana-date-picker>
        <button
          type="button"
          class="kr-del shrink-0 opacity-0 group-hover/kr:opacity-60 hover:!opacity-100 text-muted text-base leading-none px-1"
          aria-label="Delete key result"
          @click=${this.delete}
        >
          ×
        </button>
      </li>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "key-result-row": KeyResultRowEl;
  }
}
