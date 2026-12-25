// One goal row: marker (colored Lucide icon from goal.color + goal.symbol),
// menu-editable title, optional "by YYYY-MM-DD" (hover-to-add, click-to-
// edit via native date picker), goal actions, a New KR button (shown on
// hover, or always on touch screens), and expand
// state for its key results.
//
// Expand behavior:
//   - all goals start expanded; New KR creates and focuses an unnamed item
//   - explicit collapse persists in localStorage so it survives reloads
//
// The row dispatches:
//   - "open-modal" {detail: id} for Edit details and history
//   - mutations go straight through the cockpit store

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/date-picker";
import type { ManaDatePicker } from "@/components/ui/date-picker";
import { manaStore, type GoalWithKRs } from "@/store/mana-store";
import { isPhone } from "@/lib/touch-rows";
import { openGoalsSheet } from "./goals-sheet";
import { bindStore } from "@/store/lit-binding";
import type { NorthStarRow } from "@shared/types";
import { CHEVRON_DOWN_SVG, CHEVRON_RIGHT_SVG, PLUS_SVG, colorCssVar } from "./icons";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { LUCIDE_ICON_BODIES, wrapLucideSvg } from "../lucide-icons";
import "./key-result-row";
import { openGoalContextMenu, type GoalMenuAction } from "./goal-context-menu";
import { showPlannerNote } from "@/lib/planner-moves";

const COLLAPSED_KEY = "mana.cockpit.collapsedGoals";

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];


// Human countdown from today to an ISO target date. Returns "" when there's
// nothing useful to say. Pure presentation — runs in the browser, so Date is fine.
function countdownTo(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return "";
  const target = new Date(`${iso}T00:00:00`);
  const now = new Date();
  const days = Math.round((target.getTime() - now.getTime()) / 86_400_000);
  if (days < 0) return "overdue";
  if (days === 0) return "due today";
  if (days < 31) return `${days} day${days === 1 ? "" : "s"} left`;
  const months = Math.round(days / 30.44);
  if (months < 12) return `${months} month${months === 1 ? "" : "s"} left`;
  const years = days / 365.25;
  const yr = years < 2 ? years.toFixed(1) : String(Math.round(years));
  return `${yr} year${yr === "1" || yr === "1.0" ? "" : "s"} left`;
}

function formatMonthYear(iso: string): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(iso);
  if (!m) return iso;
  const month = MONTHS[Number(m[2]) - 1];
  return `${month} ${m[1]}`;
}

function loadCollapsed(): Set<number> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (!raw) return new Set();
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return new Set();
    return new Set(arr.filter((n): n is number => typeof n === "number"));
  } catch {
    return new Set();
  }
}

function saveCollapsed(ids: Set<number>) {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    /* swallow quota / disabled storage */
  }
}

@customElement("goal-row")
export class GoalRowEl extends TailwindElement {
  @property({ attribute: false }) goal!: GoalWithKRs;
  @property({ attribute: false }) northStars: NorthStarRow[] = [];
  // Green until touched — set by <goals-section> for goals/KRs the agent just
  // added. `highlight` = this goal; `highlightKrIds` = its freshly-added KRs.
  @property({ type: Boolean }) highlight = false;
  @property({ attribute: false }) highlightKrIds: Set<number> = new Set();
  // KRs an agent just edited (live feed): brief green wash, owned by goals-section.
  @property({ attribute: false }) flashKrIds: ReadonlySet<number> = new Set();
  @state() private editingTitle = false;
  /** A key result of another goal is held over this one: it will land here. */
  @state() private krOver = false;
  @state() private markerOpen = false;
  private closeMenu?: () => void;
  @state() private creatingKR = false;
  // Local snapshot of the collapsed set; we re-read on connect and write on
  // every toggle.
  @state() private collapsed: Set<number> = loadCollapsed();

  private unsubFocused?: () => void;

  override connectedCallback(): void {
    super.connectedCallback();
    // Close the marker popover when the user clicks outside.
    document.addEventListener("mousedown", this.onDocClick);
    // Re-read the collapsed set if another component (e.g. goals-section
    // expanding) cleared it via storage event.
    window.addEventListener("storage", this.onStorage);
    // Re-render when keyboard nav focus changes so we can paint bg-hover.
    this.unsubFocused = bindStore(this, manaStore, (s) => s.focusedRowKey);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("mousedown", this.onDocClick);
    window.removeEventListener("storage", this.onStorage);
    this.unsubFocused?.();
    this.closeMenu?.();
  }

  private onStorage = (e: StorageEvent) => {
    if (e.key === COLLAPSED_KEY || e.key == null) {
      this.collapsed = loadCollapsed();
    }
  };

  private onDocClick = (e: MouseEvent) => {
    if (this.markerOpen && !this.contains(e.target as Node)) this.markerOpen = false;
  };

  private get expanded(): boolean {
    // Collapse is a user choice, independent of the key result count.
    return !this.collapsed.has(this.goal.id);
  }

  // Drop this goal's green highlight — goals-section owns the set.
  private clearHighlight(): void {
    if (!this.highlight) return;
    this.dispatchEvent(new CustomEvent("goal-touched", {
      detail: { id: this.goal.id }, bubbles: true, composed: true,
    }));
  }

  private toggleExpand(e: Event) {
    // Don't toggle on clicks that land inside child interactive elements.
    const target = e.target as HTMLElement;
    if (target?.closest("[data-no-toggle]")) return;
    this.clearHighlight();
    const next = new Set(this.collapsed);
    if (this.expanded) {
      next.add(this.goal.id);
    } else next.delete(this.goal.id);
    this.collapsed = next;
    saveCollapsed(next);
  }

  // A key result dragged from another goal lands on this one, last, when dropped anywhere on the goal that isn't
  // one of its own key results (a row takes the drop itself, at its place). One of this goal's own stays put.
  private heldKr(e: DragEvent): boolean {
    return !!e.dataTransfer?.types.includes("text/x-kr-id") && !(e.target as Element | null)?.closest?.("key-result-row");
  }
  private onKrOver = (e: DragEvent): void => {
    if (!this.heldKr(e)) { this.krOver = false; return; }
    e.preventDefault();
    e.dataTransfer!.dropEffect = "move";
    this.krOver = true;
  };
  private onKrLeave = (e: DragEvent): void => {
    if (!(e.currentTarget as Element).contains(e.relatedTarget as Node | null)) this.krOver = false;
  };
  private onKrDrop = async (e: DragEvent): Promise<void> => {
    const held = this.heldKr(e);
    this.krOver = false;
    if (!held) return;
    e.preventDefault();
    const id = Number(e.dataTransfer?.getData("text/x-kr-id"));
    const own = this.goal.keyResults ?? [];
    if (!Number.isFinite(id) || own.some((k) => k.id === id)) return;
    await manaStore.getState().reorderKeyResult(id, own.length, this.goal.id);
  };

  private onCardClick(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    if (!this.expanded || target.closest(".goal-head")) this.toggleExpand(e);
  }

  private starFor(slug: string | null) {
    if (!slug) return null;
    return this.northStars.find((s) => s.slug === slug) ?? null;
  }

  private openModal(e: Event) {
    e.stopPropagation();
    this.dispatchEvent(
      new CustomEvent("open-modal", {
        detail: { id: this.goal.id },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private async commitTitle(value: string) {
    const trimmed = value.trim();
    this.editingTitle = false;
    if (!trimmed || trimmed === this.goal.title) return;
    await manaStore.getState().updateGoal(this.goal.id, { title: trimmed });
  }

  private onTitleKeydown = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void this.commitTitle((e.target as HTMLInputElement).value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      this.editingTitle = false;
    }
  };

  private async pickDate(e: Event) {
    e.stopPropagation();
    const picker = this.querySelector<ManaDatePicker>(
      "mana-date-picker.goal-date-picker",
    );
    await picker?.show(e.currentTarget as Element);
  }

  private async onDateChange(e: Event) {
    const val = (e.target as HTMLInputElement).value;
    await manaStore
      .getState()
      .updateGoal(this.goal.id, { targetDate: val || null });
  }

  private async recategorize(slug: string | null) {
    this.markerOpen = false;
    if ((this.goal.north_star ?? null) === slug) return;
    await manaStore.getState().updateGoal(this.goal.id, { northStar: slug });
  }

  private async beginAddKR(e?: Event): Promise<void> {
    e?.stopPropagation();
    if (this.creatingKR) return;
    this.clearHighlight();
    // Phone: the bottom panel takes the name first, so no empty row appears.
    if (isPhone()) { openGoalsSheet({ kind: "new-kr", goalId: this.goal.id }); return; }
    const next = new Set(this.collapsed);
    next.delete(this.goal.id);
    this.collapsed = next;
    saveCollapsed(next);
    this.creatingKR = true;
    try {
      // The button creates a real row, even before it has a name. Blurring,
      // collapsing, or pressing Escape must never discard the new item.
      const id = await manaStore.getState().addKeyResult(this.goal.id, "");
      await this.updateComplete;
      const row = [...this.querySelectorAll("key-result-row")].find(row => row.kr.id === id);
      await row?.focusTitle();
    } catch (error) {
      showPlannerNote(error instanceof Error ? error.message : "Couldn't add key result", "error");
    } finally {
      this.creatingKR = false;
    }
  }

  // Live KR completion, used by the progress ring. Pure derivation from the
  // already-loaded keyResults — no extra fetch, no schema change.
  private get krProgress(): { done: number; total: number; pct: number } {
    const krs = this.goal.keyResults ?? [];
    const total = krs.length;
    const done = krs.filter((k) => k.done === 1).length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    return { done, total, pct };
  }

  private renderMarker() {
    // Goal owns its own identity now (color + symbol fields). No north-star
    // lookup; the marker just renders from the goal row directly.
    const sym = this.goal.symbol ?? null;
    const color = this.goal.color ?? null;
    const body = sym ? LUCIDE_ICON_BODIES[sym] : undefined;
    const colorVar = colorCssVar(color);
    const { done, total, pct } = this.krProgress;

    const icon = body
      ? html`<span
          style="display:inline-block;width:15px;height:15px;color:${colorVar};position:relative;"
          >${unsafeHTML(wrapLucideSvg(body))}</span
        >`
      : nothing;

    // No key results → fall back to the bare icon (or nothing, as before).
    if (total === 0) {
      if (!body) return nothing;
      return html`
        <span
          class="goal-marker-slot inline-flex items-center justify-center shrink-0"
          title=${this.goal.title}
          style="width:18px;height:18px;"
        >
          ${icon}
        </span>
      `;
    }

    // Key results present → wrap the icon in a progress ring. circ for r=15.5.
    const CIRC = 97.39;
    const offset = CIRC * (1 - pct / 100);
    return html`
      <span
        class="goal-marker-slot relative inline-flex items-center justify-center shrink-0"
        title=${`${done}/${total} key results · ${pct}%`}
        style="width:34px;height:34px;"
      >
        <svg
          viewBox="0 0 36 36"
          width="34"
          height="34"
          style="position:absolute;inset:0;transform:rotate(-90deg);"
        >
          <circle
            cx="18" cy="18" r="15.5" fill="none"
            stroke="var(--color-line)" stroke-width="1.5"
          />
          <circle
            cx="18" cy="18" r="15.5" fill="none"
            stroke=${colorVar} stroke-width="1.5" stroke-linecap="round"
            stroke-dasharray=${CIRC} stroke-dashoffset=${offset}
            style="transition:stroke-dashoffset .35s ease;"
          />
        </svg>
        ${icon}
      </span>
    `;
  }

  private renderTargetLine() {
    if (this.goal.target_date) {
      const cd = countdownTo(this.goal.target_date);
      return html`<button
        type="button"
        class="goal-date-btn whitespace-nowrap text-xs text-muted hover:text-ink"
        title=${cd || "Change target date"}
        data-no-toggle
        @click=${this.pickDate}
      >
        ${formatMonthYear(this.goal.target_date)}
      </button>`;
    }
    return html`<button
      type="button"
      class="goal-date-btn empty text-xs text-muted opacity-0 group-hover:opacity-60 hover:!opacity-100"
      title="Set target date"
      data-no-toggle
      @click=${this.pickDate}
    >
      + set target date
    </button>`;
  }

  private renderStatusBadge() {
    if (!this.goal.archived) return nothing;
    const label = this.goal.status === "killed" ? "archived" : this.goal.status;
    return html`<span
      class="goal-status-badge ml-2 text-[10px] px-1.5 py-0.5 rounded border border-line text-muted"
      >${label}</span
    >`;
  }

  private openMenu(e: MouseEvent | KeyboardEvent, page: "main" | "status" = "main") {
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, [contenteditable]")) return;
    e.preventDefault();
    e.stopPropagation();
    this.clearHighlight();
    const anchor = this.querySelector<HTMLElement>(".goal-kebab");
    if (!anchor) return;
    const point = e.type === "contextmenu" && "clientX" in e && (e.clientX || e.clientY)
      ? { x: e.clientX, y: e.clientY } : undefined;
    this.closeMenu = openGoalContextMenu({
      goal: this.goal, anchor, point, page, expanded: this.expanded,
      onAction: (action: GoalMenuAction) => {
        if (action === "details") this.openModal(new Event("click"));
        else if (action === "target-date") void this.pickDate(new Event("click"));
        else if (action === "toggle") this.toggleExpand(new Event("click"));
        else if (action === "rename") {
          this.editingTitle = true;
          void this.updateComplete.then(() => { const input = this.querySelector<HTMLInputElement>("input.goal-title"); input?.focus(); input?.select(); });
        } else if (action === "add-kr") this.beginAddKR();
      },
    });
  }

  private onMenuKey(e: KeyboardEvent) {
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) this.openMenu(e);
  }

  // Status → pill label + accent color. Active is implicit; only exceptions show.
  private statusChipMeta(status: "active" | "paused" | "shipped" | "killed"): {
    label: string;
    color: string;
    always: boolean;
  } {
    switch (status) {
      case "shipped":
        return { label: "Shipped", color: "var(--nsc-green)", always: true };
      case "paused":
        return { label: "Paused", color: "var(--nsc-amber)", always: true };
      case "killed":
        return { label: "Archived", color: "var(--color-muted)", always: true };
      default:
        return { label: "Active", color: "var(--color-muted)", always: false };
    }
  }

  private renderStatusChip() {
    const current = (this.goal.status ?? "active") as "active" | "paused" | "shipped" | "killed";
    if (current === "active") return nothing;
    const meta = this.statusChipMeta(current);
    const visibility = "opacity-90 hover:opacity-100";
    return html`<span class="goal-status-wrap relative" data-no-toggle>
      <button
        type="button"
        class="goal-status-chip ${visibility} text-[10px] font-medium tracking-wide px-2 py-0.5 rounded-full transition-opacity"
        style="color:${meta.color};background:color-mix(in srgb, ${meta.color} 13%, transparent);"
        title="Change status"
        data-no-toggle
        @click=${(e: MouseEvent) => this.openMenu(e, "status")}
      >
        ${meta.label}
      </button>
    </span>`;
  }

  override render() {
    const krs = this.goal.keyResults ?? [];
    const isExpanded = this.expanded;
    const dimmed = this.goal.archived ? "opacity-60" : "";
    const rowKey = `goal:${this.goal.id}`;
    const focused = manaStore.getState().focusedRowKey === rowKey;
    const focusBg = focused ? "bg-hover" : "";
    return html`
      <li
        class="goal group relative flex flex-col px-2 -mx-2 py-3 rounded-lg ${isExpanded ? "" : "cursor-pointer hover:bg-hover"} ${dimmed} ${this.krOver ? "bg-hover" : focusBg}"
        data-id=${this.goal.id}
        @dragover=${this.onKrOver}
        @dragleave=${this.onKrLeave}
        @drop=${this.onKrDrop}
        data-row-key=${rowKey}
        tabindex="0"
        @click=${this.onCardClick}
        @contextmenu=${(e: MouseEvent) => this.openMenu(e)}
        @keydown=${this.onMenuKey}
      >
        <div
          class="goal-head flex items-start gap-2.5 cursor-pointer select-none"
        >
          <button
            type="button"
            aria-label=${`${isExpanded ? "Collapse" : "Expand"} ${this.goal.title}`}
            aria-expanded=${isExpanded}
            aria-controls=${`goal-krs-${this.goal.id}`}
            class="text-muted opacity-40 hover:opacity-100 shrink-0 mt-1"
            style="width:11px;height:11px;display:inline-flex;"
            >${unsafeHTML(
              isExpanded ? CHEVRON_DOWN_SVG : CHEVRON_RIGHT_SVG,
            )}</button
          >
          <span class="goal-marker-col mt-px">${this.renderMarker()}</span>
          <div class="flex-1 min-w-0 flex flex-col gap-0.5">
            <div class="flex items-center gap-2 flex-wrap">
              ${this.editingTitle
                ? html`<input
                    class="goal-title inline-edit flex-1 bg-transparent border-b border-line outline-none text-base font-semibold"
                    .value=${this.goal.title}
                    autofocus
                    data-no-toggle
                    data-quote-from="my goals"
                    data-quote-skip="1"
                    @pointerdown=${(e: Event) => delete (e.currentTarget as HTMLElement).dataset.quoteSkip}
                    @keydown=${this.onTitleKeydown}
                    @blur=${(e: Event) =>
                      this.commitTitle((e.target as HTMLInputElement).value)}
                  />`
                : html`<span
                    class="goal-title text-base font-semibold"
                    style=${this.highlight ? "color:var(--nsc-green);" : ""}
                    >${this.goal.title}</span
                  >`}
              ${this.renderTargetLine()}
              ${this.renderStatusChip()}
            </div>
          </div>
          <mana-date-picker
            headless
            clearable
            class="goal-date-picker"
            label="Target date"
            .value=${this.goal.target_date ?? ""}
            data-no-toggle
            @change=${this.onDateChange}
          ></mana-date-picker>
          <button
            type="button"
            class="goal-add-kr inline-flex items-center gap-1 shrink-0 rounded px-1 py-1 text-xs text-muted hover:text-ink hover:bg-hover transition-opacity [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 ${this.creatingKR ? "!opacity-100" : ""}"
            aria-label=${`Add key result to ${this.goal.title}`}
            title="Add key result"
            ?disabled=${this.creatingKR}
            aria-busy=${this.creatingKR}
            data-no-toggle
            @click=${this.beginAddKR}
          >
            <span class="inline-flex h-3.5 w-3.5" aria-hidden="true">${unsafeHTML(PLUS_SVG)}</span>
            New KR
          </button>
          <button
            type="button"
            class="goal-kebab text-muted hover:text-ink px-1 text-lg leading-none shrink-0"
            aria-label=${`Actions for ${this.goal.title}`}
            aria-haspopup="menu"
            data-no-toggle
            @click=${(e: MouseEvent) => this.openMenu(e)}
          >
            ⋮
          </button>
        </div>
        ${isExpanded && krs.length > 0
          ? // Indent so each KR's checkbox lines up with the goal title (73px in):
            // 49px plus the 16px drag handle on desktop, 65px where the handle is hidden.
            html`<ul id=${`goal-krs-${this.goal.id}`} class="kr-list relative pl-[65px] lg:pl-[49px] mt-2 flex flex-col">
              ${isExpanded
                ? krs.map(
                    (kr, i) => html`<key-result-row class=${this.flashKrIds.has(kr.id) ? "agent-flash" : ""} data-flash=${`kr:${kr.id}`} .kr=${kr} .index=${i} .highlight=${this.highlightKrIds.has(kr.id)}></key-result-row>`,
                  )
                : nothing}
            </ul>`
          : nothing}
      </li>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "goal-row": GoalRowEl;
  }
}
