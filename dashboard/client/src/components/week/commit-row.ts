import { taskTarget } from "@shared/weekly-progress";
import { html, nothing } from "lit";
import { customElement, property, state, query } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import type { WeeklyCommitmentRow } from "@shared/types";
import { LUCIDE_ICON_BODIES, wrapLucideSvg } from "@/components/lucide-icons";
import { pasteAsLink, renderInlineMarkdown } from "@/rich-text";
import { CHAT_NAMES_EVENT } from "@/lib/chat-names";
import { attachSwipe, isPendingDelete, isPhone, PENDING_DELETE_EVENT, showUndo } from "@/lib/touch-rows";
import { removeTask } from "@/lib/hide-rows";
import { openGoalsSheet } from "@/components/goals/goals-sheet";
import { goalOfCommit } from "@/lib/commit-goal";
import { shownGoalStore, showGoal } from "@/lib/shown-goal";
import { commitQuoteSource, fixCommitWording, openRowTextMenu, quoteInChat } from "@/lib/row-text-actions";
import { openLinkEditorFor, selectionIn } from "@/lib/link-editor";

@customElement("commit-row")
export class CommitRow extends TailwindElement {
  @property({ attribute: false }) commit!: WeeklyCommitmentRow;
  @property({ type: Boolean }) grouped = false;
  @property({ attribute: false }) index = 0;
  // Green until the user touches the row — set by <weekly-commits> for tasks the
  // agent just added. Cleared via a "commit-touched" event on any interaction.
  @property({ type: Boolean }) highlight = false;

  @state() private editing = false;
  @state() private dragOverPos: "before" | "after" | null = null;
  @query("textarea.inline-edit") private editInput?: HTMLTextAreaElement;

  private unsub?: () => void;

  private unsubFocused?: () => void;
  private unsubLit?: () => void;

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsub = bindStore(this, manaStore, (s) => s.goals);
    this.unsubFocused = bindStore(this, manaStore, (s) => s.focusedRowKey);
    this.unsubLit = bindStore(this, shownGoalStore, (s) => s.lit);
    window.addEventListener(PENDING_DELETE_EVENT, this.onPendingDelete);
    window.addEventListener(CHAT_NAMES_EVENT, this.onPendingDelete);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.closeCounter();
    this.unsub?.();

    this.unsubFocused?.();
    this.unsubLit?.();
    this.detachSwipe?.();
    this.detachSwipe = undefined;
    window.removeEventListener(PENDING_DELETE_EVENT, this.onPendingDelete);
    window.removeEventListener(CHAT_NAMES_EVENT, this.onPendingDelete);
  }

  private detachSwipe?: () => void;
  private onPendingDelete = () => this.requestUpdate();

  override updated(changed: Map<string, unknown>): void {
    if (changed.has("editing") && this.editing && this.editInput) {
      this.editInput.focus();
      this.editInput.select();
      // The select-all on opening isn't his highlight: the chat ignores it
      // until he moves the cursor or selects himself.
      this.editInput.dataset.quoteSkip = "1";
      this.autoGrow(this.editInput);
    }
    this.style.display = isPendingDelete(`commit:${this.commit.id}`) ? "none" : "";
    if (!this.detachSwipe) {
      const li = this.querySelector<HTMLElement>("li.commit-li");
      // Phone: swipe right completes, swipe left deletes; both offer Undo.
      if (li) this.detachSwipe = attachSwipe(li, {
        onRight: () => {
          const c = this.commit;
          if (c.publisher_count != null) return;
          const was = c.done === 1;
          this.clearHighlight();
          void manaStore.getState().updateCommitment(c.id, { done: !was });
          showUndo(was ? "Marked not done" : "Completed", { onUndo: () => void manaStore.getState().updateCommitment(c.id, { done: was }) });
        },
        onLeft: () => removeTask(this.commit),
      });
    }
  }

  // Phone: a tap anywhere on the row opens it in the bottom panel.
  private onRowTap = (e: MouseEvent) => {
    if (!isPhone() || this.editing) return;
    if ((e.target as HTMLElement).closest("button, textarea, a")) return;
    this.clearHighlight();
    openGoalsSheet({ kind: "commit", id: this.commit.id });
  };

  // Desktop right-click: Ask Mana about this task, fix its wording, or set it to repeat.
  private onContextMenu = (e: MouseEvent) => {
    if (isPhone() || this.editing) return;
    const id = this.commit.id;
    if (openLinkEditorFor(e, this.commit.title, (title) => void manaStore.getState().updateCommitment(id, { title }))) return;
    if ((e.target as HTMLElement).closest("a, textarea")) return;
    e.preventDefault();
    this.clearHighlight();
    const c = this.commit;
    openRowTextMenu({
      anchor: e.currentTarget as HTMLElement,
      point: { x: e.clientX, y: e.clientY },
      label: c.title,
      onQuote: () => quoteInChat(c.title, commitQuoteSource(this.linkedGoal?.title), `task:${c.id}`),
      onFix: () => fixCommitWording(c.id, c.title),
      extra: [{ label: "Change goal or key result", run: () => this.openPicker() },
        { label: "Set target", run: () => void this.editTarget() },
        { label: c.recurring ? "Stop repeating" : "Repeat weekly",
        run: () => void manaStore.getState().updateCommitment(c.id, { recurring: !c.recurring }) }],
    });
  };

  // Size the textarea to its content: one row when short, grows as it wraps,
  // shrinks back when text is removed.
  private autoGrow(el: HTMLTextAreaElement): void {
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }

  private get linkedGoal() {
    return goalOfCommit(this.commit, manaStore.getState().goals);
  }

  private async toggleDone(e: Event): Promise<void> {
    e.stopPropagation();
    this.clearHighlight();
    await manaStore.getState().updateCommitment(this.commit.id, { done: !this.commit.done });
  }

  private async toggleRecurring(e: Event): Promise<void> {
    e.stopPropagation();
    this.clearHighlight();
    await manaStore.getState().updateCommitment(this.commit.id, { recurring: !this.commit.recurring });
  }

  // No confirmation: a visible task hides with Undo and waits in the week's
  // hidden fold; the × there deletes it for good, also with Undo.
  private onDelete(e: Event): void {
    e.stopPropagation();
    removeTask(this.commit);
  }

  private onShow(e: Event): void {
    e.stopPropagation();
    void manaStore.getState().updateCommitment(this.commit.id, { hidden: false });
  }

  // The symbol shows its goal beside the list (2026-12-23); the right-click menu
  // changes it. On a phone, and for a task without a goal, it opens the picker.
  private goalButton() {
    const goal = this.linkedGoal;
    const shows = !!goal && goal.status === "active" && !isPhone();
    const icon = goal?.symbol ? LUCIDE_ICON_BODIES[goal.symbol] : undefined;
    const title = goal?.title ?? "Assign goal or key result";
    return html`<button type="button" class="commit-goal-inline goal-tint" title=${title}
      aria-label=${shows ? `Show goal: ${title}` : goal ? `Change goal: ${title}` : title}
      style=${goal?.color ? `--goal-color:var(--nsc-${goal.color})` : ""}
      @click=${(e: MouseEvent) => { e.stopPropagation(); if (shows) showGoal(goal.id); else this.openPicker(); }}>
      ${icon ? unsafeHTML(wrapLucideSvg(icon)) : goal
        ? html`<span class="w-2.5 h-2.5 rounded-full bg-current"></span>`
        : html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 1.5 14.4 9.6 22.5 12 14.4 14.4 12 22.5 9.6 14.4 1.5 12 9.6 9.6Z"/>
          </svg>`}
    </button>`;
  }

  private openPicker(): void {
    const btn = this.querySelector<HTMLElement>(".commit-goal-inline") ?? this;
    this.dispatchEvent(
      new CustomEvent("open-picker", {
        detail: { commitId: this.commit.id, anchor: btn },
        bubbles: true,
        composed: true,
      }),
    );
  }

  // Tell <weekly-commits> to drop this row's green highlight (it owns the set).
  private clearHighlight(): void {
    if (!this.highlight) return;
    this.dispatchEvent(new CustomEvent("commit-touched", {
      detail: { id: this.commit.id }, bubbles: true, composed: true,
    }));
  }

  private startEdit(e: Event): void {
    e.stopPropagation();
    this.clearHighlight();
    // A drag that highlighted text is for the chat, not a click to edit.
    if (selectionIn(this)) return;
    if (isPhone()) {
      if ((e.target as HTMLElement).closest("a")) return;
      openGoalsSheet({ kind: "commit", id: this.commit.id });
      return;
    }
    this.editing = true;
  }

  private async commitEdit(save: boolean): Promise<void> {
    if (!this.editing) return;
    const input = this.editInput;
    const next = (input?.value ?? "").trim();
    const original = this.commit.title;
    this.editing = false;
    if (save && next && next !== original) {
      await manaStore.getState().updateCommitment(this.commit.id, { title: next });
    }
  }

  private onEditKey(e: KeyboardEvent): void {
    if (e.key === "Enter") {
      e.preventDefault();
      void this.commitEdit(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      void this.commitEdit(false);
    }
  }

  @state() private editingTarget = false;

  @state() private expandedCounterId?: number;

  private closeCounter() {
    this.expandedCounterId = undefined;
    document.removeEventListener("pointerdown", this.dismissCounter, true);
    document.removeEventListener("focusin", this.dismissCounter, true);
  }

  private dismissCounter = (e: Event) => {
    if (!this.querySelector(".week-counter")?.contains(e.target as Node)) this.closeCounter();
  };

  private expandCounter() {
    this.expandedCounterId = this.commit.id;
    document.addEventListener("pointerdown", this.dismissCounter, true);
    document.addEventListener("focusin", this.dismissCounter, true);
  }

  private async editTarget() {
    this.closeCounter();
    this.editingTarget = true;
    await this.updateComplete;
    const input = this.querySelector<HTMLInputElement>(".week-counter input");
    input?.focus();
    input?.select();
  }

  private counter(c: WeeklyCommitmentRow) {
    const limit = taskTarget(c);
    const count = c.publisher_count ?? (c.done ? limit : c.weekly_count ?? 0);
    const automatic = c.publisher_count != null;
    const expanded = !automatic && this.expandedCounterId === c.id;
    const step = (weeklyDelta: number) => manaStore.getState().updateCommitment(c.id, { weeklyDelta });
    return html`<span class="week-counter" @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") this.closeCounter(); }} @click=${(e: Event) => e.stopPropagation()}>
      ${!expanded ? nothing : html`<button aria-label="Decrease count" ?disabled=${!count} @click=${() => step(-1)}>−</button>`}
      ${this.editingTarget ? html`<input aria-label="Task target" type="number" min="1" max="999" .value=${String(limit)}
        @keydown=${(e: KeyboardEvent) => {
          const input = e.currentTarget as HTMLInputElement;
          if (e.key === "Escape") input.value = String(limit);
          if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); input.blur(); }
        }}
        @blur=${(e: FocusEvent) => {
          this.editingTarget = false;
          const input = e.currentTarget as HTMLInputElement;
          if (input.value && input.validity.valid && input.valueAsNumber !== limit) {
            void manaStore.getState().updateCommitment(c.id, { weeklyTarget: input.valueAsNumber });
          }
        }} />` : !automatic && !expanded
        ? html`<button aria-expanded="false" aria-label=${`${count} of ${limit}. Adjust count`}
            @click=${this.expandCounter}>${count}/${limit}</button>`
        : html`<button title=${automatic ? "From Publisher · Change target" : "Change target"} aria-label=${`${count} of ${limit}. Change target`}
          @click=${this.editTarget}>${count}/${limit}</button>`}
      ${!expanded ? nothing : html`<button aria-label="Increase count" ?disabled=${!!c.done} @click=${() => step(1)}>+</button>`}
    </span>`;
  }

  private onDragStart = (e: DragEvent) => {
    if (e.dataTransfer) {
      e.dataTransfer.setData("text/x-commit-id", String(this.commit.id));
      // Carry the title so a cross-list drop (→ ideas) can build the new item.
      e.dataTransfer.setData("text/plain", this.commit.title);
      e.dataTransfer.effectAllowed = "move";
    }
  };
  private onDragEnd = () => { this.dragOverPos = null; };
  private onDragOver = (e: DragEvent) => {
    if (!e.dataTransfer?.types.includes("text/x-commit-id")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.dragOverPos = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
  };
  private onDragLeave = () => { this.dragOverPos = null; };
  private onDrop = async (e: DragEvent) => {
    const raw = e.dataTransfer?.getData("text/x-commit-id");
    const droppedId = raw ? Number(raw) : NaN;
    const pos = this.dragOverPos;
    this.dragOverPos = null;
    if (!Number.isFinite(droppedId) || droppedId === this.commit.id) return;
    e.preventDefault();
    const store = manaStore.getState();
    const from = store.commitments.findIndex((c) => c.id === droppedId);
    let target = pos === "after" ? this.index + 1 : this.index;
    if (from >= 0 && from < target) target -= 1;
    // Dropped on a row of the other list (2026-12-07): it takes that
    // list's visibility, so hidden → open needs no eye click first.
    const dropped = store.commitments[from];
    const goalId = this.linkedGoal?.id ?? null;
    const moved = this.grouped && dropped && (goalOfCommit(dropped, store.goals)?.id ?? null) !== goalId;
    if (dropped && (moved || dropped.hidden !== this.commit.hidden)) {
      await store.updateCommitment(droppedId, { ...(dropped.hidden !== this.commit.hidden ? { hidden: this.commit.hidden === 1 } : {}), ...(moved ? { goalId } : {}) });
    }
    await store.reorderCommitment(droppedId, target);
  };

  override render() {
    const c = this.commit;
    const goal = this.linkedGoal;
    const kr = goal?.keyResults.find(k => k.id === c.key_result_id);
    const done = c.done === 1;
    const checkClasses = done
      ? "shrink-0 inline-flex items-center justify-center rounded-full transition-colors bg-accent border-accent"
      : "shrink-0 inline-flex items-center justify-center rounded-full transition-colors bg-transparent border-line hover:border-ink";
    const rowKey = `commit:${c.id}`;
    const focused = manaStore.getState().focusedRowKey === rowKey;
    const focusBg = focused ? "bg-hover" : "";
    const lit = shownGoalStore.getState().lit;
    return html`
      <li
        class="wk-row commit-li group/row flex items-center gap-2 py-1.5 pl-4 pr-2 -mx-2 rounded hover:bg-hover ${focusBg} ${
          this.dragOverPos === "before" ? "border-t-2 border-t-accent" :
          this.dragOverPos === "after" ? "border-b-2 border-b-accent" :
          "border-t-2 border-b-2 border-transparent"}"
        data-id=${c.id}
        data-row-key=${rowKey}
        ?data-dim=${lit != null && goal?.id !== lit}
        @dragover=${this.onDragOver}
        @dragleave=${this.onDragLeave}
        @drop=${this.onDrop}
        @click=${this.onRowTap}
        @contextmenu=${this.onContextMenu}
      >
        <span
          class="commit-handle shrink-0 cursor-grab text-muted opacity-0 group-hover/row:opacity-60 hover:!opacity-100 select-none leading-none"
          title="Drag to reorder or move to another goal"
          style="font-size:14px;letter-spacing:-1px;"
          draggable="true"
          @dragstart=${this.onDragStart}
          @dragend=${this.onDragEnd}
        >⠿</span>
        <button
          type="button"
          class="commit-check row-check ${checkClasses}"
          style="width:16px;height:16px;border-width:1.5px;border-style:solid;"
          ?disabled=${c.publisher_count != null}
          title=${c.publisher_count != null ? "Tracked by Publisher" : nothing}
          aria-label=${c.publisher_count != null ? "Tracked by Publisher" : done ? "Mark incomplete" : "Mark complete"}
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
              ><path d="M3 8.5 L6.5 12 L13 4.5" /></svg>`
            : nothing}
        </button>
        ${this.goalButton()}
        <div class="commit-body flex-1 min-w-0 flex items-center gap-2">
        ${this.editing
          ? html`
              <textarea
                class="inline-edit flex-1 bg-transparent border-0 text-sm text-ink focus:outline-none p-0 resize-none overflow-hidden leading-snug"
                rows="1"
                data-quote-from=${commitQuoteSource(goal?.title)}
                @pointerdown=${(e: Event) => delete (e.currentTarget as HTMLElement).dataset.quoteSkip}
                @keydown=${(e: KeyboardEvent) => { delete (e.currentTarget as HTMLElement).dataset.quoteSkip; this.onEditKey(e); }}
                .value=${c.title}
                @input=${(e: Event) =>
                  this.autoGrow(e.target as HTMLTextAreaElement)}
                @paste=${pasteAsLink}
                @blur=${() => this.commitEdit(true)}
              ></textarea>
            `
          : html`
              <span
                class="commit-title min-w-0 text-sm cursor-text ${done ? "line-through text-muted" : c.hidden ? "text-muted" : this.highlight ? "font-medium" : "text-ink"}"
                style=${this.highlight && !done ? "color:var(--nsc-green);" : ""}
                data-quote-from=${commitQuoteSource(goal?.title)}
                @click=${this.startEdit}
                title=${kr?.title ?? nothing}
              >${renderInlineMarkdown(c.title)}</span>
            `}
        ${/* The pulled pill and the repeat button sit right after the title, not
             at the row's far end (2026-12-01); only delete stays right. */ ""}
        ${!done && !c.recurring && (c.carried ?? 0) >= 2
          ? html`<span class="commit-pulled ${(c.carried ?? 0) >= 3 ? "is-stuck" : ""}"
              title=${`Pulled forward ${c.carried} weeks without being done. Do it, park it in Backlog, or delete it.`}
              >Pulled ${c.carried}×</span>`
          : nothing}
        ${c.owner === "agent"
          ? html`<span
              class="shrink-0 self-center text-[11px] text-muted px-1.5 py-0.5 rounded-full leading-none"
              style="background:color-mix(in srgb, var(--color-muted) 13%, transparent);"
              title="An agent owns this task and may pick it up"
              >agent</span
            >`
          : nothing}
        ${c.recurring ? html`<button
          class="commit-repeat-btn text-accent w-6 h-6 grid place-items-center rounded hover:bg-hover"
          aria-label="Stop repeating weekly"
          aria-pressed="true"
          title="Repeats every week. Click to stop."
          @click=${this.toggleRecurring}
        ><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"
              stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m17 2 4 4-4 4"></path><path d="M3 11v-1a4 4 0 0 1 4-4h14"></path>
          <path d="m7 22-4-4 4-4"></path><path d="M21 13v1a4 4 0 0 1-4 4H3"></path>
        </svg></button>` : nothing}
        ${this.editingTarget || taskTarget(c) > 1 ? this.counter(c) : nothing}
        ${c.hidden ? html`<button
          class="commit-show ml-auto w-5 h-5 grid place-items-center text-muted hover:text-ink opacity-0 group-hover/row:opacity-100 focus:opacity-100 transition-opacity"
          aria-label=${`Show task: ${c.title}`}
          title="Show in the week again"
          @click=${this.onShow}
        ><span style="width:14px;height:14px;display:inline-flex;">${unsafeHTML(wrapLucideSvg(LUCIDE_ICON_BODIES.eye!))}</span></button>` : nothing}
        <button
          class="commit-del ${c.hidden ? "" : "ml-auto"} w-5 h-5 grid place-items-center text-muted hover:text-ink opacity-0 group-hover/row:opacity-100 transition-opacity"
          aria-label=${c.hidden ? "Delete for good" : "Hide"}
          title=${c.hidden ? "Delete for good" : "Hide (Undo for a few seconds)"}
          @click=${this.onDelete}
        >×</button>
        </div>
      </li>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "commit-row": CommitRow;
  }
}
