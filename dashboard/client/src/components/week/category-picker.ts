// Popover for assigning a weekly commitment to a goal or KR.
//
// Anchors to a trigger button (typically the commit row's marker). Lists
// "None" plus every active goal with its KRs nested underneath. Goals
// collapse/expand (chevron); the goal holding the current selection opens
// by default, the rest start collapsed so the list stays scannable.
// Searching ignores collapse state and shows every match. Picking a goal
// sets goal_id (clears KR). Picking a KR sets key_result_id; the server
// auto-derives goal_id from the KR's parent.
//
// The component is a portal: it appends itself to <body> with fixed
// positioning so it's not clipped by overflow on ancestor containers. The
// parent controls visibility by adding/removing the element.

import { html, nothing } from "lit";
import { customElement, property, state, query } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore, type GoalWithKRs } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import { LUCIDE_ICON_BODIES, wrapLucideSvg } from "@/components/lucide-icons";

export interface PickerSelection {
  goalId: number | null;
  keyResultId: number | null;
}

type Item =
  | { kind: "none"; label: string; current: boolean }
  | {
      kind: "goal";
      id: number;
      label: string;
      current: boolean;
      krCount: number;
      expanded: boolean;
    }
  | { kind: "kr"; id: number; parent: number; label: string; current: boolean };

/** Design width of the popover (w-[28rem]); the real width is read at runtime. */
const POPOVER_WIDTH = 448;
const EDGE_MARGIN = 8;

function icon(name: string, px: number, cls = "") {
  const body = LUCIDE_ICON_BODIES[name];
  if (!body) return nothing;
  return html`<span
    class="inline-flex items-center justify-center shrink-0 ${cls}"
    style="width:${px}px;height:${px}px"
    >${unsafeHTML(wrapLucideSvg(body))}</span
  >`;
}

@customElement("category-picker")
export class CategoryPicker extends TailwindElement {
  /** Anchor element to position the popover under. */
  @property({ attribute: false }) anchor: HTMLElement | null = null;
  /** Currently assigned goal_id on the commit being edited (for the ✓ marker). */
  @property({ type: Number }) currentGoalId: number | null = null;
  /** Currently assigned key_result_id on the commit being edited. */
  @property({ type: Number }) currentKeyResultId: number | null = null;

  @state() private query = "";
  /** Goal ids whose KRs are shown. Seeded on first render from the current selection. */
  @state() private expanded: Set<number> | null = null;
  @query(".cp-search") private searchEl?: HTMLInputElement;

  private unsub?: () => void;
  private outsideClickHandler = (e: MouseEvent) => {
    const target = e.target as Node | null;
    if (!target) return;
    if (this.contains(target)) return;
    if (this.anchor && this.anchor.contains(target)) return;
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsub = bindStore(this, manaStore, (s) => s.goals);
    // Defer to next frame so an initiating click doesn't immediately close.
    requestAnimationFrame(() => {
      document.addEventListener("click", this.outsideClickHandler);
      this.searchEl?.focus();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    document.removeEventListener("click", this.outsideClickHandler);
  }

  override updated(): void {
    this.positionToAnchor();
  }

  private positionToAnchor(): void {
    if (!this.anchor) return;
    const r = this.anchor.getBoundingClientRect();
    const vw = window.innerWidth;
    const width = this.firstElementChild?.getBoundingClientRect().width || POPOVER_WIDTH;
    this.style.position = "fixed";
    this.style.zIndex = "1000";
    // Start under the goal button and shift left only near the viewport edge.
    const maxLeft = vw - width - EDGE_MARGIN;
    this.style.left = `${Math.max(EDGE_MARGIN, Math.min(r.left, maxLeft))}px`;
    // Auto-flip up when there isn't enough room below the trigger. We need
    // to know our own height before deciding — read it from the actual
    // rendered popup, defaulting to a reasonable estimate on first paint.
    const popupHeight = this.getBoundingClientRect().height || 320;
    const spaceBelow = window.innerHeight - r.bottom;
    const spaceAbove = r.top;
    if (spaceBelow >= popupHeight + EDGE_MARGIN || spaceBelow >= spaceAbove) {
      this.style.top = `${r.bottom + 6}px`;
      this.style.bottom = "";
      this.style.maxHeight = `${Math.max(160, spaceBelow - EDGE_MARGIN)}px`;
    } else {
      this.style.top = "";
      this.style.bottom = `${window.innerHeight - r.top + 6}px`;
      this.style.maxHeight = `${Math.max(160, spaceAbove - EDGE_MARGIN)}px`;
    }
    // The inner list scrolls; the host just caps the height.
    this.style.display = "flex";
    this.style.flexDirection = "column";
  }

  private activeGoals(): GoalWithKRs[] {
    return manaStore.getState().goals.filter((g) => g.status === "active");
  }

  /** Expanded set, seeded on first use with the goal that holds the current selection. */
  private expandedSet(goals: GoalWithKRs[]): Set<number> {
    if (this.expanded) return this.expanded;
    const seed = new Set<number>();
    const owner =
      this.currentKeyResultId != null
        ? goals.find((g) => (g.keyResults ?? []).some((k) => k.id === this.currentKeyResultId))
        : goals.find((g) => g.id === this.currentGoalId);
    if (owner) seed.add(owner.id);
    this.expanded = seed;
    return seed;
  }

  private toggleGoal(id: number, e: Event): void {
    e.stopPropagation();
    const next = new Set(this.expandedSet(this.activeGoals()));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.expanded = next;
  }

  private buildItems(): Item[] {
    const q = this.query.trim().toLowerCase();
    const goals = this.activeGoals();
    const expanded = this.expandedSet(goals);
    const items: Item[] = [];
    for (const g of goals) {
      const krs = g.keyResults ?? [];
      const goalTitle = g.title.toLowerCase();
      const goalHit = !q || goalTitle.includes(q) || krs.some((k) => k.title.toLowerCase().includes(q));
      if (!goalHit) continue;
      // A search shows every match regardless of collapse state.
      const open = q ? true : expanded.has(g.id);
      items.push({
        kind: "goal",
        id: g.id,
        label: g.title,
        current: this.currentGoalId === g.id && this.currentKeyResultId == null,
        krCount: krs.length,
        expanded: open,
      });
      if (!open) continue;
      for (const k of krs) {
        if (q && !goalTitle.includes(q) && !k.title.toLowerCase().includes(q)) continue;
        items.push({
          kind: "kr",
          id: k.id,
          parent: g.id,
          label: k.title,
          current: this.currentKeyResultId === k.id,
        });
      }
    }
    if (!q) {
      items.push({
        kind: "none",
        label: "None",
        current: this.currentGoalId == null && this.currentKeyResultId == null,
      });
    }
    return items;
  }

  private pick(item: Item): void {
    let selection: PickerSelection;
    if (item.kind === "none") selection = { goalId: null, keyResultId: null };
    else if (item.kind === "goal") selection = { goalId: item.id, keyResultId: null };
    else selection = { goalId: null, keyResultId: item.id };
    this.dispatchEvent(
      new CustomEvent<PickerSelection>("pick", {
        detail: selection,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private onSearchKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      if (this.query) {
        this.query = "";
        return;
      }
      this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
      return;
    }
    if (e.key === "Enter" && this.query.trim()) {
      // Enter picks the best match: the first KR if one matched, else the first goal.
      const items = this.buildItems();
      const first = items.find((it) => it.kind === "kr") ?? items.find((it) => it.kind === "goal");
      if (first) {
        e.preventDefault();
        this.pick(first);
      }
    }
  }

  private renderCheck(current: boolean) {
    return current ? icon("check", 14, "text-accent ml-auto") : nothing;
  }

  private renderRow(it: Item) {
    const base =
      "flex items-center gap-2 min-h-8 px-2 py-1.5 rounded-md cursor-pointer text-sm select-none transition-colors";
    const tone = it.current ? "bg-accent-soft" : "hover:bg-hover";

    if (it.kind === "none") {
      return html`
        <li
          class="${base} ${tone} text-muted"
          role="option"
          aria-selected=${it.current ? "true" : "false"}
          @click=${() => this.pick(it)}
        >
          <span class="w-5 shrink-0"></span>
          <span class="truncate flex-1">${it.label}</span>
          ${this.renderCheck(it.current)}
        </li>
      `;
    }

    if (it.kind === "goal") {
      const hasKrs = it.krCount > 0;
      return html`
        <li
          class="${base} ${tone} mt-1 font-semibold text-ink"
          role="option"
          aria-selected=${it.current ? "true" : "false"}
          @click=${() => this.pick(it)}
        >
          ${hasKrs
            ? html`<button
                type="button"
                class="w-5 h-5 grid place-items-center rounded text-muted hover:text-ink hover:bg-hover shrink-0 transition-transform ${it.expanded
                  ? "rotate-90"
                  : ""}"
                aria-label=${it.expanded ? "Collapse key results" : "Expand key results"}
                aria-expanded=${it.expanded ? "true" : "false"}
                @click=${(e: Event) => this.toggleGoal(it.id, e)}
              >
                ${icon("chevron-right", 14)}
              </button>`
            : html`<span class="w-5 shrink-0"></span>`}
          <span class="flex-1 min-w-0 line-clamp-2 leading-snug">${it.label}</span>
          ${this.renderCheck(it.current)}
        </li>
      `;
    }

    return html`
      <li
        class="${base} ${tone} pl-14 text-ink/85"
        role="option"
        aria-selected=${it.current ? "true" : "false"}
        @click=${() => this.pick(it)}
      >
        <span class="flex-1 min-w-0 line-clamp-2 leading-snug">${it.label}</span>
        ${this.renderCheck(it.current)}
      </li>
    `;
  }

  override render() {
    const items = this.buildItems();
    const hasMatches = items.some((it) => it.kind !== "none");
    return html`
      <div
        class="w-[28rem] max-w-[calc(100vw-1rem)] min-h-0 flex flex-col bg-popover rounded-xl overflow-hidden"
        style="box-shadow: var(--popover-shadow)"
        role="dialog"
        aria-label="Assign to goal or key result"
        @click=${(e: Event) => e.stopPropagation()}
      >
        <div class="flex items-center gap-2 h-9 px-3 border-b border-line text-muted shrink-0">
          ${icon("search", 14)}
          <input
            class="cp-search flex-1 min-w-0 h-full bg-transparent text-sm text-ink placeholder:text-muted border-0 outline-none focus:outline-none focus:ring-0"
            type="text"
            placeholder="Search goals or KRs…"
            autocomplete="off"
            spellcheck="false"
            .value=${this.query}
            @input=${(e: Event) => {
              this.query = (e.target as HTMLInputElement).value;
            }}
            @keydown=${this.onSearchKey}
          />
          ${this.query
            ? html`<button
                type="button"
                class="w-5 h-5 grid place-items-center rounded hover:bg-hover hover:text-ink shrink-0"
                aria-label="Clear search"
                @click=${() => {
                  this.query = "";
                  this.searchEl?.focus();
                }}
              >
                ${icon("x", 12)}
              </button>`
            : nothing}
        </div>
        <ul class="flex-1 min-h-0 overflow-y-auto p-1" role="listbox">
          ${items.map((it) => this.renderRow(it))}
          ${!hasMatches
            ? html`<li class="px-3 py-6 text-sm text-muted text-center">
                No goals or KRs match “${this.query.trim()}”
              </li>`
            : nothing}
        </ul>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "category-picker": CategoryPicker;
  }
}
