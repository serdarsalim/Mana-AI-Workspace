// Bottom panel for Goals on a phone (2026-11-26: "must feel like
// Todoist"). Tapping a task or key result opens it here with every action in
// thumb reach; the floating + opens it empty for quick add, which stays open
// so several items go in one after another. Desktop keeps inline editing.
// Parked items open here too, so all three tabs edit the same way on a phone.

import { taskTarget } from "@shared/weekly-progress";
import { html, nothing } from "lit";
import { customElement, property, state, query } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore, type GoalWithKRs } from "@/store/mana-store";
import { deleteWithUndo } from "@/lib/touch-rows";
import { removeIdea, removeTask } from "@/lib/hide-rows";
import { patch } from "@/api/client";
import { unparkToWeek } from "@/lib/planner-moves";
import { autoFixNewCommit, commitQuoteSource, fixCommitWording, fixIdeaWording, quoteInChat } from "@/lib/row-text-actions";
import { goalOfCommit } from "@/lib/commit-goal";
import { PICKED_TEXT } from "@/components/ui/picked-text";

export type GoalsSheetTarget =
  | { kind: "commit"; id: number }
  | { kind: "kr"; id: number }
  | { kind: "idea"; id: number; text: string; hidden: boolean }
  | { kind: "new-commit" }
  | { kind: "new-kr"; goalId?: number };

export function openGoalsSheet(target: GoalsSheetTarget): void {
  document.querySelector("goals-sheet")?.remove();
  const el = document.createElement("goals-sheet");
  el.target = target;
  document.body.append(el);
}

function activeGoals(): GoalWithKRs[] {
  return manaStore.getState().goals.filter((g) => g.status === "active" && !g.archived);
}

/** "g:3" for a goal, "k:12" for a key result, "" for none: one <select> covers both. */
function linkValue(goalId: number | null, krId: number | null): string {
  return krId != null ? `k:${krId}` : goalId != null ? `g:${goalId}` : "";
}
function parseLink(v: string): { goalId: number | null; keyResultId: number | null } {
  if (v.startsWith("k:")) return { goalId: null, keyResultId: Number(v.slice(2)) };
  if (v.startsWith("g:")) return { goalId: Number(v.slice(2)), keyResultId: null };
  return { goalId: null, keyResultId: null };
}

const CHECK_SVG = html`<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5 L6.5 12 L13 4.5" /></svg>`;
const SEND_SVG = html`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>`;

@customElement("goals-sheet")
export class GoalsSheet extends TailwindElement {
  @property({ attribute: false }) target: GoalsSheetTarget = { kind: "new-commit" };
  @state() private draft = "";
  @state() private newLink = "";
  @state() private newGoalId: number | null = null;
  @state() private newDate = "";
  @state() private busy = false;
  @state() private added = 0;
  @state() private fixing = false;
  @state() private ideaHidden = false;
  @query("textarea") private titleEl?: HTMLTextAreaElement;
  private unsub?: () => void;
  private closing = false;

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsub = manaStore.subscribe(() => this.requestUpdate());
    document.addEventListener("keydown", this.onKey);
    const t = this.target;
    if (t.kind === "commit") this.draft = this.commit?.title ?? "";
    if (t.kind === "kr") this.draft = this.kr?.kr.title ?? "";
    if (t.kind === "idea") { this.draft = t.text; this.ideaHidden = t.hidden; }
    if (t.kind === "new-kr") this.newGoalId = t.goalId ?? activeGoals()[0]?.id ?? null;
    document.documentElement.classList.add("goals-sheet-open");
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    document.removeEventListener("keydown", this.onKey);
    document.documentElement.classList.remove("goals-sheet-open");
  }

  protected override firstUpdated(): void {
    const ta = this.titleEl;
    if (!ta) return;
    this.grow(ta);
    // Quick add opens straight into typing; an existing row opens without the keyboard.
    if (this.target.kind === "new-commit" || this.target.kind === "new-kr") ta.focus();
  }

  private get commit() {
    const t = this.target;
    return t.kind === "commit" ? manaStore.getState().commitments.find((c) => c.id === t.id) : undefined;
  }
  private get kr() {
    const t = this.target;
    if (t.kind !== "kr") return undefined;
    for (const g of manaStore.getState().goals) {
      const k = g.keyResults.find((x) => x.id === t.id);
      if (k) return { kr: k, goal: g };
    }
    return undefined;
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); void this.close(); }
  };

  private grow(ta: HTMLTextAreaElement): void {
    ta.style.height = "auto";
    ta.style.height = `${ta.scrollHeight}px`;
  }

  /** Saves a changed title on the way out, then slides away. */
  private async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    await this.saveTitle();
    this.slideAway();
  }

  private slideAway(): void {
    this.closing = true;
    this.classList.add("is-leaving");
    setTimeout(() => this.remove(), 180);
  }

  private async saveTitle(): Promise<void> {
    const next = this.draft.trim();
    const s = manaStore.getState();
    if (this.target.kind === "commit" && this.commit && next && next !== this.commit.title) {
      await s.updateCommitment(this.commit.id, { title: next }).catch((err) => console.warn("[goals] save failed", err));
    }
    const kr = this.kr;
    if (this.target.kind === "kr" && kr && next && next !== kr.kr.title) {
      await s.updateKeyResult(kr.kr.id, { title: next }).catch((err) => console.warn("[goals] save failed", err));
    }
    const t = this.target;
    if (t.kind === "idea" && next && next !== t.text) {
      try {
        await patch(`/api/ideas/${t.id}`, { text: next });
        this.target = { ...t, text: next };
        document.dispatchEvent(new CustomEvent("mana-ideas-changed"));
      } catch (err) { console.warn("[goals] save failed", err); }
    }
  }

  /** Ask Mana: the item goes to the chat as a quote; he types the question. */
  private async ask(): Promise<void> {
    const text = this.draft.trim();
    if (!text) return;
    const from = this.target.kind === "idea"
      ? "the parked list"
      : commitQuoteSource(this.commit ? goalOfCommit(this.commit, manaStore.getState().goals)?.title : null);
    const t = this.target;
    const topic = t.kind === "commit" ? `task:${t.id}` : t.kind === "idea" ? `idea:${t.id}` : t.kind === "kr" ? `kr:${t.id}` : undefined;
    await this.close();
    quoteInChat(text, from, topic);
  }

  /** Fix wording in place; the pop-up offers Undo. */
  private async fix(): Promise<void> {
    if (this.fixing || !this.draft.trim()) return;
    this.fixing = true;
    try {
      await this.saveTitle();
      const t = this.target;
      const c = this.commit;
      // Undo while the panel is open puts the old words back in the field
      // too, so closing doesn't save the fixed ones again.
      const undo = (old: string) => {
        if (this.closing) return;
        this.draft = old;
        if (this.target.kind === "idea") this.target = { ...this.target, text: old };
        void this.updateComplete.then(() => { if (this.titleEl) this.grow(this.titleEl); });
      };
      const next = t.kind === "idea" ? await fixIdeaWording(t.id, t.text, undo)
        : c ? await fixCommitWording(c.id, c.title, undo) : null;
      if (next && !this.closing) {
        this.draft = next;
        if (t.kind === "idea") this.target = { ...t, text: next };
        await this.updateComplete;
        if (this.titleEl) this.grow(this.titleEl);
      }
    } finally {
      this.fixing = false;
    }
  }

  private moveIdeaToWeek(): void {
    const t = this.target;
    if (t.kind !== "idea") return;
    this.slideAway();
    void unparkToWeek(t.id, this.draft.trim() || t.text);
  }

  private setIdeaHidden(hidden: boolean): void {
    const t = this.target;
    if (t.kind !== "idea") return;
    this.ideaHidden = hidden;
    void patch(`/api/ideas/${t.id}`, { hidden })
      .then(() => document.dispatchEvent(new CustomEvent("mana-ideas-changed")))
      .catch(() => { this.ideaHidden = !hidden; });
  }

  private onTitleKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (this.target.kind === "new-commit" || this.target.kind === "new-kr") void this.add();
    else void this.close();
  };

  private async add(): Promise<void> {
    const title = this.draft.trim();
    if (!title || this.busy) return;
    const s = manaStore.getState();
    this.busy = true;
    try {
      if (this.target.kind === "new-commit") {
        const id = await s.createCommitment({ title, ...parseLink(this.newLink) });
        void autoFixNewCommit(id, title);
      } else if (this.newGoalId != null) {
        await s.addKeyResult(this.newGoalId, title, this.newDate || null);
      }
      this.draft = "";
      this.added += 1;
      if (this.titleEl) { this.titleEl.value = ""; this.grow(this.titleEl); this.titleEl.focus(); }
    } catch (err) {
      console.warn("[goals] add failed", err);
    } finally {
      this.busy = false;
    }
  }

  private toggleDone(): void {
    if (this.target.kind === "idea") { this.moveIdeaToWeek(); return; }
    const s = manaStore.getState();
    if (this.commit) void s.updateCommitment(this.commit.id, { done: !this.commit.done });
    const kr = this.kr;
    if (kr) void s.updateKeyResult(kr.kr.id, { done: !kr.kr.done });
  }

  private remove_(): void {
    const s = manaStore.getState();
    const c = this.commit;
    const kr = this.kr;
    this.closing = true;
    this.classList.add("is-leaving");
    setTimeout(() => this.remove(), 180);
    // A visible task or idea hides (Undo); a hidden one is deleted for good (Undo).
    if (c) removeTask(c);
    if (kr) deleteWithUndo(`kr:${kr.kr.id}`, "Key result deleted", () => s.deleteKeyResult(kr.kr.id));
    const t = this.target;
    if (t.kind === "idea") removeIdea({ id: t.id, hidden: this.ideaHidden });
  }

  private renderTextActions() {
    return html`<button type="button" class="gs-field gs-action" @click=${() => void this.ask()}>
        <span class="gs-label">Ask Mana about this</span><span class="gs-chev" aria-hidden="true">›</span>
      </button>
      <button type="button" class="gs-field gs-action" ?disabled=${this.fixing} aria-busy=${this.fixing} @click=${() => void this.fix()}>
        <span class="gs-label">${this.fixing ? "Fixing wording…" : "Fix wording"}</span>
      </button>`;
  }

  private renderLinkSelect(value: string, onChange: (v: string) => void) {
    return html`<label class="gs-field">
      <span class="gs-label">Goal</span>
      <select class="gs-select" .value=${value} @change=${(e: Event) => onChange((e.target as HTMLSelectElement).value)}>
        ${PICKED_TEXT}
        <option value="" ?selected=${value === ""}>No goal</option>
        ${activeGoals().map((g) => html`
          <option value=${`g:${g.id}`} ?selected=${value === `g:${g.id}`}>${g.title}</option>
          ${g.keyResults.filter((k) => !k.done || value === `k:${k.id}`).map((k) => html`<option value=${`k:${k.id}`} ?selected=${value === `k:${k.id}`}><span class="option-indent"> </span>${k.title}</option>`)}
        `)}
      </select>
    </label>`;
  }

  private renderTitle(placeholder: string, check: { done: boolean; label?: string } | null) {
    return html`<div class="gs-title-row">
      ${check
        ? html`<button type="button" class="gs-check ${check.done ? "is-done" : ""}" aria-label=${check.label ?? (check.done ? "Mark incomplete" : "Mark complete")} title=${check.label ?? nothing} @click=${this.toggleDone}>${check.done ? CHECK_SVG : nothing}</button>`
        : nothing}
      <textarea
        class="gs-title ${check?.done ? "is-done" : ""}"
        rows="1"
        enterkeyhint=${check ? "done" : "send"}
        placeholder=${placeholder}
        .value=${this.draft}
        @input=${(e: Event) => { const ta = e.target as HTMLTextAreaElement; this.draft = ta.value; this.grow(ta); }}
        @keydown=${this.onTitleKey}
      ></textarea>
      ${check
        ? nothing
        : html`<button type="button" class="gs-send" aria-label="Add" ?disabled=${!this.draft.trim() || this.busy} @click=${() => this.add()}>${SEND_SVG}</button>`}
    </div>`;
  }

  private renderBody() {
    const t = this.target;
    const s = manaStore.getState();
    if (t.kind === "commit") {
      const c = this.commit;
      if (!c) return html`<p class="gs-empty">This task is gone.</p>`;
      return html`
        ${this.renderTitle("Task name", c.publisher_count != null ? null : { done: c.done === 1 })}
        <div class="gs-fields">
          ${this.renderLinkSelect(linkValue(c.goal_id, c.key_result_id), (v) => void s.updateCommitment(c.id, parseLink(v)))}
          <label class="gs-field">
            <span class="gs-label">Repeat every week</span>
            <input type="checkbox" class="gs-switch" .checked=${c.recurring === 1} @change=${(e: Event) => void s.updateCommitment(c.id, { recurring: (e.target as HTMLInputElement).checked })} />
          </label>
          <label class="gs-field">
            <span class="gs-label">Target</span>
            <input class="gs-chip" type="number" min="1" max="999" .value=${String(taskTarget(c))}
              @change=${(e: Event) => {
                const input = e.currentTarget as HTMLInputElement;
                if (input.value && input.validity.valid) void s.updateCommitment(c.id, { weeklyTarget: input.valueAsNumber });
                else input.value = String(taskTarget(c));
              }} />
          </label>
          <label class="gs-field">
            <span class="gs-label">Progress source</span>
            <select class="gs-chip" @change=${(e: Event) => {
              const value = (e.target as HTMLSelectElement).value;
              void s.updateCommitment(c.id, { progressSource: value === "inherit" ? null : value as "publisher" | "manual" });
            }}>
              <option value="inherit" ?selected=${c.progress_source == null}>From key result</option>
              <option value="publisher" ?selected=${c.progress_source === "publisher"}>Publisher</option>
              <option value="manual" ?selected=${c.progress_source === "manual"}>Manual</option>
            </select>
          </label>
          ${this.renderTextActions()}
        </div>
        <button type="button" class="gs-delete" @click=${this.remove_}>${c.hidden ? "Delete task" : "Hide task"}</button>`;
    }
    if (t.kind === "idea") {
      return html`
        ${this.renderTitle("Parked idea", { done: false, label: "Move to this week" })}
        <div class="gs-fields">
          <button type="button" class="gs-field gs-action" @click=${() => this.moveIdeaToWeek()}>
            <span class="gs-label">Move to this week</span><span class="gs-chev" aria-hidden="true">›</span>
          </button>
          <label class="gs-field">
            <span class="gs-label">Hide from the list</span>
            <input type="checkbox" class="gs-switch" .checked=${this.ideaHidden} @change=${(e: Event) => this.setIdeaHidden((e.target as HTMLInputElement).checked)} />
          </label>
          ${this.renderTextActions()}
        </div>
        <button type="button" class="gs-delete" @click=${this.remove_}>${this.ideaHidden ? "Delete idea" : "Hide idea"}</button>`;
    }
    if (t.kind === "kr") {
      const found = this.kr;
      if (!found) return html`<p class="gs-empty">This key result is gone.</p>`;
      const { kr, goal } = found;
      return html`
        <p class="gs-context">${goal.title}</p>
        ${this.renderTitle("Key result", { done: kr.done === 1 })}
        <div class="gs-fields">
          <label class="gs-field">
            <span class="gs-label">Count posts from Publisher</span>
            <input type="checkbox" class="gs-switch" .checked=${kr.progress_source === "publisher"}
              @change=${(e: Event) => void s.updateKeyResult(kr.id, { progressSource: (e.target as HTMLInputElement).checked ? "publisher" : null })} />
          </label>
          ${kr.progress_source === "publisher" ? html`<label class="gs-field">
            <span class="gs-label">Weekly post target</span>
            <input class="gs-chip" type="number" min="1" max="999" .value=${String(kr.publisher_target ?? 1)}
              @change=${(e: Event) => {
                const input = e.target as HTMLInputElement;
                if (input.value && input.validity.valid) void s.updateKeyResult(kr.id, { progressSource: "publisher", publisherTarget: input.valueAsNumber });
              }} />
          </label>` : nothing}
          <label class="gs-field">
            <span class="gs-label">Due</span>
            <input type="date" class="gs-date" .value=${kr.target_date ?? ""} @change=${(e: Event) => void s.updateKeyResult(kr.id, { targetDate: (e.target as HTMLInputElement).value || null })} />
          </label>
        </div>
        <button type="button" class="gs-delete" @click=${this.remove_}>Delete key result</button>`;
    }
    if (t.kind === "new-kr") {
      const goals = activeGoals();
      if (goals.length === 0) return html`<p class="gs-empty">Add a goal first, then its key results.</p>`;
      return html`
        ${this.renderTitle("New key result", null)}
        <div class="gs-chips">
          <select class="gs-chip" aria-label="Goal" @change=${(e: Event) => (this.newGoalId = Number((e.target as HTMLSelectElement).value))}>
            ${PICKED_TEXT}
            ${goals.map((g) => html`<option value=${g.id} ?selected=${g.id === this.newGoalId}>${g.title}</option>`)}
          </select>
          <input type="date" class="gs-chip" aria-label="Due date" .value=${this.newDate} @change=${(e: Event) => (this.newDate = (e.target as HTMLInputElement).value)} />
        </div>
        ${this.added ? html`<p class="gs-added">${this.added} added</p>` : nothing}`;
    }
    return html`
      ${this.renderTitle("New task this week", null)}
      <div class="gs-chips">
        <select class="gs-chip" aria-label="Goal" @change=${(e: Event) => (this.newLink = (e.target as HTMLSelectElement).value)}>
          ${PICKED_TEXT}
          <option value="" ?selected=${this.newLink === ""}>Mana picks the goal</option>
          ${activeGoals().map((g) => html`
            <option value=${`g:${g.id}`} ?selected=${this.newLink === `g:${g.id}`}>${g.title}</option>
            ${g.keyResults.filter((k) => !k.done).map((k) => html`<option value=${`k:${k.id}`} ?selected=${this.newLink === `k:${k.id}`}><span class="option-indent"> </span>${k.title}</option>`)}
          `)}
        </select>
      </div>
      ${this.added ? html`<p class="gs-added">${this.added} added</p>` : nothing}`;
  }

  override render() {
    return html`
      <div class="gs-backdrop" @click=${() => this.close()}></div>
      <div class="gs-panel" role="dialog" aria-modal="true" aria-label="Edit">
        <div class="gs-grip" aria-hidden="true"></div>
        ${this.renderBody()}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "goals-sheet": GoalsSheet;
  }
}
