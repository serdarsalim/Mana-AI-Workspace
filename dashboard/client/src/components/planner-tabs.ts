// The right-pane "goals" mode used to stack three collapsible sections
// (this-week / ideas / goals). Expanding one pushed the others out of view, so
// this replaces the accordion with a single tab row: one section shows at a
// time, no reflow. The unified overview (<goals-metrics>) stays above this in
// the same workspace card. Beside the lists, whichever tab is open: the week
// with its meetings, and one goal at a time (2026-12-23). Narrow, the week
// comes first and the goal last.
//
// Section titles are user-renamable (double-click a tab). We own the three
// title keys here so the tabs are the single source of truth for the labels;
// the sections themselves render header-less in `tabbed` mode.

import { openGoalsSheet } from "@/components/goals/goals-sheet";
import { html, nothing, type PropertyValues } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { api } from "@/api/client";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { takePendingFollow, type AgentFollow } from "@/lib/live-sync";
import { onPlannerHistoryKey } from "@/lib/planner-history";
import { setCachedIdeas, type CachedIdea } from "@/lib/ideas-cache";
import { parkTask, unparkToWeek, type PlannerNote, type PlannerNoteKind } from "@/lib/planner-moves";
import type { OpsAction } from "@shared/types";
import "./week/week-section";
import "./week/week-meetings";
import "./goals/goals-page.css";
import "./ideas/ideas-section";
import "./goals/goals-section";
import "./goals/goal-glance";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { PLUS_SVG } from "./goals/icons";
import { hearsKeys } from "@/lib/desktop";

type TabKey = "week" | "ideas" | "goals";
const GROUP_WEEK_KEY = "mana.week.groupByGoal";
const TAB_ORDER: TabKey[] = ["week", "ideas", "goals"];

function tabOrder(raw: string | undefined | null): TabKey[] {
  try {
    const parsed: unknown = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) return [...TAB_ORDER];
    const valid = [...new Set(parsed.filter((k): k is TabKey => TAB_ORDER.includes(k as TabKey)))];
    return [...valid, ...TAB_ORDER.filter((k) => !valid.includes(k))];
  } catch { return [...TAB_ORDER]; }
}

const ACTIVE_KEY = "mana.cockpit.plannerTab";
// The badges as this browser last had them: in the first paint, so no tab moves when the lists answer.
const COUNTS_KEY = "mana.cockpit.plannerCounts";
// How long the "what just changed" note stays beside the tabs.
const NOTE_MS = 6000;

const TITLE_CFG: Record<TabKey, { ls: string; setting: string; def: string }> = {
  week: { ls: "mana.cockpit.weekSection.title", setting: "ui.section.week.title", def: import.meta.env.VITE_DEMO ? "Weekly" : "Shipping this week" },
  ideas: { ls: "mana.cockpit.ideasSection.title", setting: "ui.section.ideas.title", def: import.meta.env.VITE_DEMO ? "Parked" : "Backlog" },
  goals: { ls: "mana.cockpit.goalsSection.title", setting: "ui.section.goals.title", def: "Goals" },
};

@customElement("planner-tabs")
export class PlannerTabs extends TailwindElement {
  @property({ type: Boolean }) showMeetings = false;
  @state() private order: TabKey[] = [...TAB_ORDER];
  @state() private reorderKey: TabKey | null = null;
  @state() private reorderOver: TabKey | null = null;
  @state() private reorderAfter = false;
  @state() private orderError = "";
  private orderSetting = "";
  private savingOrder = false;
  private orderRevision = 0;
  private ignoreTabClick = false;
  private tabPress: { key: TabKey; x: number; y: number; pointerId: number } | null = null;
  @state() private active: TabKey = "week";
  @state() private grouped = false;
  @state() private taskSearchOpen = false;
  @state() private taskQuery = "";
  @state() private titles: Record<TabKey, string> = {
    week: TITLE_CFG.week.def,
    ideas: TITLE_CFG.ideas.def,
    goals: TITLE_CFG.goals.def,
  };
  // The tabs' badges: parked ideas, active goals, and open tasks this week. Null until one is known.
  @state() private ideasCount: number | null = null;
  @state() private goalsCount: number | null = null;
  @state() private weekCount: number | null = null;
  private unsubCounts?: () => void;
  @state() private editing: TabKey | null = null;
  // Drag-onto-tab: what's being dragged (from the mounted list), and which tab
  // is currently hovered as a drop target. Both cleared on dragend/drop.
  @state() private dragKind: "idea" | "commit" | null = null;
  @state() private dragOverTab: TabKey | null = null;
  // Short note of the last change: "Renamed: Ship v2" from an agent, "Parked:
  // Ship v2" after a park that kept the current tab, or a move that failed.
  @state() private note = "";
  @state() private noteKind: PlannerNoteKind = "user";
  private noteTimer: ReturnType<typeof setTimeout> | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.grouped = localStorage.getItem(GROUP_WEEK_KEY) === "1";
    const saved = localStorage.getItem(ACTIVE_KEY);
    if (saved && TAB_ORDER.includes(saved as TabKey)) this.active = saved as TabKey;

    const seeded = { ...this.titles };
    for (const k of TAB_ORDER) {
      const v = localStorage.getItem(TITLE_CFG[k].ls);
      if (v) seeded[k] = v;
    }
    this.titles = seeded;
    try {
      const last = JSON.parse(localStorage.getItem(COUNTS_KEY) ?? "{}") as Partial<Record<TabKey, number | null>>;
      this.weekCount = last.week ?? null;
      this.ideasCount = last.ideas ?? null;
      this.goalsCount = last.goals ?? null;
    } catch { /* they come with the lists */ }

    void fetch("/api/settings")
      .then((r) => r.json())
      .then((s: Record<string, string>) => {
        const next = { ...this.titles };
        for (const k of TAB_ORDER) {
          const v = s[TITLE_CFG[k].setting];
          if (v) { next[k] = v; localStorage.setItem(TITLE_CFG[k].ls, v); }
        }
        this.titles = next;
      })
      .catch(() => {});

    void this.loadOrder();
    window.addEventListener("focus", this.refreshOrder);
    document.addEventListener("visibilitychange", this.refreshOrder);
    document.addEventListener("keydown", this.cancelReorderKey);
    void this.loadIdeasCount();
    void this.loadCounts();
    // Once the sections have loaded goals/tasks into the store, follow the store
    // so ticking a task updates the badge immediately.
    this.unsubCounts = manaStore.subscribe((s, prev) => {
      if (s.goals !== prev.goals) this.goalsCount = s.goals.filter((g) => g.status === "active").length;
      if (s.commitments !== prev.commitments) this.weekCount = s.commitments.filter((c) => !c.done && !c.hidden).length;
    });
    window.addEventListener("focus", this.onCountsStale);
    document.addEventListener("mana-ideas-changed", this.onIdeasChanged);
    document.addEventListener("mana-ideas-count", this.onIdeasCount as EventListener);
    document.addEventListener("ops-event", this.onOpsEvent as EventListener);
    // Arm the tab drop-targets the instant a list row is picked up, anywhere.
    document.addEventListener("dragstart", this.onDocDragStart);
    document.addEventListener("dragend", this.onDocDragEnd);
    // Follow agent changes. A follow can arrive before we mount (another tool
    // was open), so also take any pending one now.
    document.addEventListener("mana-agent-follow", this.onAgentFollow);
    const pending = takePendingFollow();
    if (pending) void this.follow(pending);
    // Outcomes of list moves (lib/planner-moves.ts), wherever they were dropped.
    document.addEventListener("mana-planner-note", this.onPlannerNote);
    document.addEventListener("keydown", this.onHistoryKey);
  }

  protected override updated(changed: PropertyValues): void {
    if (!["weekCount", "ideasCount", "goalsCount"].some((k) => changed.has(k))) return;
    try { localStorage.setItem(COUNTS_KEY, JSON.stringify({ week: this.weekCount, ideas: this.ideasCount, goals: this.goalsCount })); } catch { /* private mode */ }
  }

  private onHistoryKey = (e: KeyboardEvent): void => { if (hearsKeys(this)) onPlannerHistoryKey(e); };

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.cancelTabReorder();
    window.removeEventListener("focus", this.refreshOrder);
    document.removeEventListener("visibilitychange", this.refreshOrder);
    document.removeEventListener("keydown", this.cancelReorderKey);
    this.unsubCounts?.();
    window.removeEventListener("focus", this.onCountsStale);
    document.removeEventListener("mana-ideas-changed", this.onIdeasChanged);
    document.removeEventListener("mana-ideas-count", this.onIdeasCount as EventListener);
    document.removeEventListener("ops-event", this.onOpsEvent as EventListener);
    document.removeEventListener("dragstart", this.onDocDragStart);
    document.removeEventListener("dragend", this.onDocDragEnd);
    document.removeEventListener("mana-agent-follow", this.onAgentFollow);
    document.removeEventListener("mana-planner-note", this.onPlannerNote);
    document.removeEventListener("keydown", this.onHistoryKey);
    if (this.noteTimer) clearTimeout(this.noteTimer);
  }

  private showNote(text: string, kind: PlannerNoteKind): void {
    this.note = text;
    this.noteKind = kind;
    if (this.noteTimer) clearTimeout(this.noteTimer);
    this.noteTimer = setTimeout(() => { this.note = ""; }, NOTE_MS);
  }
  private onPlannerNote = (e: Event): void => {
    const n = (e as CustomEvent<PlannerNote | null>).detail;
    if (n?.text) this.showNote(n.text, n.kind);
  };

  private onAgentFollow = (): void => {
    const f = takePendingFollow();
    if (f) void this.follow(f);
  };

  // Switch to the list the agent changed, open the right week, show a note,
  // then refresh with the changed ids so the section tints those rows.
  // A park or a goal paused or archived keeps the current tab (f.stay); the
  // note alone confirms it.
  private async follow(f: AgentFollow): Promise<void> {
    // Don't yank the list out from under someone typing in it.
    const active = document.activeElement;
    const typing = !!active && this.contains(active) && /^(INPUT|TEXTAREA)$/.test(active.tagName);
    if (!f.stay && !typing && !this.editing && this.active !== f.view) {
      this.active = f.view;
      try { localStorage.setItem(ACTIVE_KEY, f.view); } catch {}
    }
    this.showNote(f.note, "agent");

    const s = manaStore.getState();
    if (!typing && f.view === "week" && f.week && f.week !== s.currentWeek) {
      await s.setWeek(f.week).catch(() => undefined);
    }
    // Let the target section mount so it hears the refresh below.
    await this.updateComplete;
    const detail: OpsAction = {
      action: "refresh",
      week: manaStore.getState().currentWeek ?? f.week,
      changed: f.changed,
      added: f.added,
      removed: f.removed,
    };
    document.dispatchEvent(new CustomEvent("ops-event", { detail, bubbles: true, composed: true }));
  }

  // Same horizontal pointer-drag pattern as the tool navigation. List-item
  // drops keep their own HTML drag path below and never reorder these tabs.
  private async loadOrder(): Promise<void> {
    try {
      const res = await fetch("/api/me");
      if (!res.ok) return;
      const me = await res.json() as { login: string };
      this.orderSetting = `user:${me.login}:planner.tab_order`;
      this.order = tabOrder(localStorage.getItem(this.orderSetting));
      await this.refreshOrder();
    } catch { /* keep default order */ }
  }
  private refreshOrder = async (): Promise<void> => {
    if (!this.orderSetting || this.savingOrder || this.tabPress || this.editing || document.visibilityState === "hidden") return;
    try {
      const revision = this.orderRevision;
      const settings = await api.settings.list();
      if (this.savingOrder || this.tabPress || revision !== this.orderRevision) return;
      this.order = tabOrder(settings[this.orderSetting]);
      localStorage.setItem(this.orderSetting, JSON.stringify(this.order));
    } catch { /* retain cache */ }
  };
  private async moveTab(key: TabKey, over: TabKey, after: boolean): Promise<void> {
    if (!this.orderSetting || this.savingOrder || key === over) return;
    const previous = [...this.order];
    const next = this.order.filter((k) => k !== key);
    next.splice(next.indexOf(over) + (after ? 1 : 0), 0, key);
    if (next.every((k, i) => k === previous[i])) return;
    this.orderRevision += 1;
    this.order = next;
    this.orderError = "";
    this.savingOrder = true;
    try {
      await manaStore.getState().setSetting(this.orderSetting, JSON.stringify(next));
      try { localStorage.setItem(this.orderSetting, JSON.stringify(next)); } catch { /* server owns the order */ }
    } catch {
      this.order = previous;
      this.orderError = "Tab order could not be saved. Try again.";
    } finally { this.savingOrder = false; }
  }
  private onTabPointerDown(e: PointerEvent, key: TabKey): void {
    if (this.editing || this.savingOrder || !this.orderSetting || (e.pointerType === "mouse" && e.button !== 0)) return;
    this.tabPress = { key, x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    window.addEventListener("pointermove", this.onTabPointerMove, { passive: false });
    window.addEventListener("pointerup", this.onTabPointerUp);
    window.addEventListener("pointercancel", this.cancelTabReorder);
  }
  private onTabPointerMove = (e: PointerEvent): void => {
    const press = this.tabPress;
    if (!press || press.pointerId !== e.pointerId) return;
    if (!this.reorderKey) {
      const dx = Math.abs(e.clientX - press.x), dy = Math.abs(e.clientY - press.y);
      if (dy > 6 && dy > dx) { this.cancelTabReorder(); return; }
      if (dx <= 6) return;
      this.reorderKey = press.key;
    }
    e.preventDefault();
    this.reorderOver = null;
    for (const el of this.querySelectorAll<HTMLElement>("[data-planner-tab]")) {
      const r = el.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top - 16 || e.clientY > r.bottom + 16) continue;
      this.reorderOver = el.dataset.plannerTab as TabKey;
      this.reorderAfter = e.clientX > r.left + r.width / 2;
      break;
    }
  };
  private onTabPointerUp = (e: PointerEvent): void => {
    if (this.tabPress?.pointerId !== e.pointerId) return;
    const key = this.reorderKey, over = this.reorderOver, after = this.reorderAfter;
    if (key) {
      this.ignoreTabClick = true;
      setTimeout(() => { this.ignoreTabClick = false; }, 0);
    }
    this.cancelTabReorder();
    if (key && over) void this.moveTab(key, over, after);
  };
  private cancelTabReorder = (): void => {
    this.tabPress = null;
    this.reorderKey = this.reorderOver = null;
    window.removeEventListener("pointermove", this.onTabPointerMove);
    window.removeEventListener("pointerup", this.onTabPointerUp);
    window.removeEventListener("pointercancel", this.cancelTabReorder);
  };
  private cancelReorderKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") this.cancelTabReorder();
  };
  private onTabOrderKey(e: KeyboardEvent, key: TabKey): void {
    if (!e.altKey || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    const index = this.order.indexOf(key);
    const next = this.order[index + (e.key === "ArrowLeft" ? -1 : 1)];
    if (next) void this.moveTab(key, next, e.key === "ArrowRight");
  }

  // The ideas badge stays accurate even while the ideas tab is unmounted: the
  // mounted <ideas-section> broadcasts its count, and agent/cross-list changes
  // fall back to a refetch.
  private onIdeasChanged = () => { void this.loadIdeasCount(); void this.loadCounts(); };
  private onCountsStale = () => void this.loadCounts();
  private onOpsEvent = (e: Event) => {
    const a = (e as CustomEvent<{ action?: string }>).detail;
    if (a?.action === "refresh") { void this.loadIdeasCount(); void this.loadCounts(); }
  };

  private async loadCounts(): Promise<void> {
    try {
      const [g, w] = await Promise.all([
        fetch("/api/goals").then((r) => r.json()) as Promise<{ goals?: { status?: string }[] }>,
        fetch("/api/week").then((r) => r.json()) as Promise<{ commitments?: { done?: number; hidden?: number }[] }>,
      ]);
      this.goalsCount = g.goals?.filter((x) => x.status === "active").length ?? 0;
      this.weekCount = w.commitments?.filter((c) => !c.done && !c.hidden).length ?? 0;
    } catch {}
  }
  private onIdeasCount = (e: Event) => {
    const n = (e as CustomEvent<{ count: number }>).detail?.count;
    if (typeof n === "number") this.ideasCount = n;
  };

  private async loadIdeasCount(): Promise<void> {
    try {
      const res = await fetch("/api/ideas");
      const data = (await res.json()) as { ideas?: CachedIdea[] };
      this.ideasCount = data.ideas?.filter((i) => !i.hidden).length ?? 0;
      // Warm the Parked list so opening the tab paints instantly.
      if (data.ideas) setCachedIdeas(data.ideas);
    } catch {}
  }

  private select(k: TabKey): void {
    if (this.editing || this.ignoreTabClick) return;
    this.active = k;
    try { localStorage.setItem(ACTIVE_KEY, k); } catch {}
    void this.loadCounts();
  }

  // ── Drag-onto-tab: move an item to another list by dropping it on a tab ─────
  private onDocDragStart = (e: DragEvent): void => {
    const types = e.dataTransfer?.types;
    if (!types) return;
    if (types.includes("text/x-idea-id")) this.dragKind = "idea";
    else if (types.includes("text/x-commit-id")) this.dragKind = "commit";
    else this.dragKind = null;
  };
  private onDocDragEnd = (): void => {
    this.dragKind = null;
    this.dragOverTab = null;
  };

  // Only two drops convert: a task onto Parked, and a parked item onto the
  // week. Goals takes no drops, and no tab takes its own list's items.
  private isDropTarget(k: TabKey): boolean {
    if (this.dragKind === "idea") return k === "week";
    if (this.dragKind === "commit") return k === "ideas";
    return false;
  }

  private onTabDragOver(e: DragEvent, k: TabKey): void {
    if (!this.isDropTarget(k)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    this.dragOverTab = k;
  }
  private onTabDragLeave(k: TabKey): void {
    if (this.dragOverTab === k) this.dragOverTab = null;
  }

  private async onTabDrop(e: DragEvent, k: TabKey): Promise<void> {
    if (!this.isDropTarget(k)) return;
    e.preventDefault();
    const kind = this.dragKind;
    this.dragKind = null;
    this.dragOverTab = null;
    const text = (e.dataTransfer?.getData("text/plain") || "").trim();
    if (!text) return;

    // Both moves create before they delete (lib/planner-moves.ts) and report
    // through the note beside the tabs.
    if (kind === "commit") {
      // Parking files the task away, so stay on this tab.
      const commitId = Number(e.dataTransfer?.getData("text/x-commit-id"));
      if (commitId) await parkTask(commitId, text);
    } else if (kind === "idea") {
      // Switch to the week so the move is visible, unless nothing was created.
      const ideaId = Number(e.dataTransfer?.getData("text/x-idea-id"));
      if (!ideaId || !(await unparkToWeek(ideaId, text))) return;
      this.active = "week";
      try { localStorage.setItem(ACTIVE_KEY, "week"); } catch {}
    }
  }

  private startRename(e: Event, k: TabKey): void {
    e.stopPropagation();
    if (this.ignoreTabClick || this.reorderKey) return;
    this.active = k;
    this.editing = k;
  }
  private commitRename(k: TabKey, val: string): void {
    const trimmed = val.trim() || TITLE_CFG[k].def;
    this.editing = null;
    this.titles = { ...this.titles, [k]: trimmed };
    localStorage.setItem(TITLE_CFG[k].ls, trimmed);
    void fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [TITLE_CFG[k].setting]: trimmed }),
    });
  }
  private onRenameKey(e: KeyboardEvent, k: TabKey): void {
    if (e.key === "Enter") { e.preventDefault(); this.commitRename(k, (e.target as HTMLInputElement).value); }
    else if (e.key === "Escape") { e.preventDefault(); this.editing = null; }
  }

  private renderTab(k: TabKey) {
    if (this.editing === k) {
      return html`<input
        class="planner-tab-rename text-[14px] font-normal text-ink leading-none bg-transparent border-b border-ink outline-none px-0.5 py-1.5"
        style="min-width:4ch;width:${this.titles[k].length + 1}ch;letter-spacing:-0.01em;"
        .value=${this.titles[k]}
        autofocus
        @click=${(e: Event) => e.stopPropagation()}
        @keydown=${(e: KeyboardEvent) => this.onRenameKey(e, k)}
        @blur=${(e: Event) => this.commitRename(k, (e.target as HTMLInputElement).value)}
      />`;
    }
    const isActive = this.active === k;
    const armed = this.isDropTarget(k);
    const over = this.dragOverTab === k;
    const count = this.countFor(k);
    // A segmented control: the open tab is a raised segment. A drag that can
    // land on a tab tints it (styled in main.css by data-drop).
    return html`<button
      type="button"
      class="planner-tab ${isActive ? "text-ink" : "text-muted hover:text-ink"}"
      aria-current=${isActive ? "page" : nothing}
      data-drop=${over ? "over" : armed ? "armed" : nothing}
      style="touch-action:pan-y;user-select:none;${this.reorderKey === k ? "opacity:.45;" : ""}"
      data-planner-tab=${k}
      title="Drag to reorder. Double-click to rename"
      @pointerdown=${(e: PointerEvent) => this.onTabPointerDown(e, k)}
      @keydown=${(e: KeyboardEvent) => this.onTabOrderKey(e, k)}
      @dragstart=${(e: DragEvent) => e.preventDefault()}
      @click=${() => this.select(k)}
      @dblclick=${(e: Event) => this.startRename(e, k)}
      @dragover=${(e: DragEvent) => this.onTabDragOver(e, k)}
      @dragleave=${() => this.onTabDragLeave(k)}
      @drop=${(e: DragEvent) => this.onTabDrop(e, k)}
    >
      ${this.reorderOver === k && this.reorderKey !== k
        ? html`<span aria-hidden="true" style="position:absolute;top:2px;bottom:2px;width:2px;border-radius:2px;background:var(--accent);${this.reorderAfter ? "right:0;" : "left:0;"}"></span>` : nothing}
      <span class="tab-label" data-label=${this.titles[k]}>${this.titles[k]}</span>
      ${count === 0
        ? nothing
        : html`<span
            class="tab-count text-[11px] font-normal text-muted px-1.5 py-0.5 rounded-full leading-none ${count == null ? "invisible" : ""}"
            style="background:color-mix(in srgb, var(--color-muted) 13%, transparent);"
            >${count ?? 0}</span
          >`}
    </button>`;
  }

  private countFor(k: TabKey): number | null {
    return k === "ideas" ? this.ideasCount : k === "goals" ? this.goalsCount : this.weekCount;
  }

  private toggleTaskSearch(): void {
    this.taskSearchOpen = !this.taskSearchOpen;
    if (!this.taskSearchOpen) this.taskQuery = "";
    const selector = this.taskSearchOpen ? "input.week-search-input" : "button.week-search-toggle";
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }));
  }

  private onTaskSearchKey(e: KeyboardEvent): void {
    if (!this.taskSearchOpen || e.key !== "Escape" || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    this.toggleTaskSearch();
  }

  override render() {
    const taskList = this.active !== "goals";
    const searchLabel = this.active === "ideas" ? `Search ${this.titles.ideas}` : "Search tasks";
    const pageSearchLabel = this.showMeetings ? `${searchLabel} and meetings` : searchLabel;
    return html`
      <div class="planner-panel flex-1 flex flex-col ${this.active === "goals" ? "pb-16" : ""}">
        <div class="planner-cols">
        <div class="planner-main">
        <div class="planner-header ${taskList ? "planner-list-header" : ""} flex items-center gap-3">
          <div class="planner-tabs">
            ${repeat(this.order, (k) => k, (k) => this.renderTab(k))}
          </div>
          <div class="flex-1 min-w-0 flex">
            ${this.note
              ? html`<span
                  class="ml-auto pl-3 min-w-0 inline-flex items-center gap-1.5 text-xs text-muted"
                  role=${this.noteKind === "error" ? "alert" : "status"}
                  title=${this.noteKind === "agent" ? "Changed by an agent" : nothing}
                  ><span class="shrink-0 w-1.5 h-1.5 rounded-full" style="background:var(${this.noteKind === "error" ? "--nsc-red" : "--nsc-green"});"></span
                  ><span class="truncate">${this.note}</span></span
                >`
              : nothing}
          </div>
          ${this.active === "week" ? html`
            <button type="button" class="week-group-toggle" aria-label="Group by goal"
              title=${this.grouped ? "Show flat list" : "Group by goal"} aria-pressed=${String(this.grouped)}
              @click=${() => {
                this.grouped = !this.grouped;
                try { localStorage.setItem(GROUP_WEEK_KEY, this.grouped ? "1" : "0"); } catch {}
              }}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
                <path d="M3 5h18M8 9h13M3 15h18M8 19h13"/>
              </svg>
            </button>` : nothing}
          ${taskList ? html`
            <div class="week-search" ?data-open=${this.taskSearchOpen} @keydown=${this.onTaskSearchKey}>
              <div class="week-search-pill" ?hidden=${!this.taskSearchOpen}>
                <input
                  type="search"
                  class="week-search-input"
                  aria-label=${pageSearchLabel}
                  placeholder=${this.showMeetings ? "Search this page" : this.active === "week" ? "Search this week" : searchLabel}
                  .value=${this.taskQuery}
                  @input=${(e: Event) => { this.taskQuery = (e.target as HTMLInputElement).value; }}
                >
              </div>
              <button
                type="button"
                class="week-search-toggle"
                aria-label=${this.taskSearchOpen ? "Close task search" : pageSearchLabel}
                title=${this.taskSearchOpen ? nothing : pageSearchLabel}
                aria-expanded=${this.taskSearchOpen}
                @click=${this.toggleTaskSearch}
              ><sc-icon name=${this.taskSearchOpen ? "lucide-x" : "lucide-search"} aria-hidden="true"></sc-icon></button>
            </div>` : nothing}
          ${this.active === "goals"
            ? html`<button
                type="button"
                class="goals-add shrink-0 inline-flex items-center gap-1.5 rounded px-2 py-1 text-sm text-accent hover:bg-hover"
                @click=${() => this.querySelector("goals-section")?.openCreate()}
              ><span class="inline-flex w-3.5 h-3.5" aria-hidden="true">${unsafeHTML(PLUS_SVG)}</span>New goal</button>`
            : nothing}
        </div>
        ${this.orderError ? html`<div role="alert" class="px-4 pt-3 text-sm text-red-500">${this.orderError}</div>` : nothing}
        <div class="planner-panel-body flex-1">
          ${this.active === "week" ? html`<week-section tabbed .grouped=${this.grouped} .showMeetings=${this.showMeetings} .taskQuery=${this.taskQuery}></week-section>` : nothing}
          ${this.active === "ideas" ? html`<ideas-section tabbed .taskQuery=${this.taskQuery}></ideas-section>` : nothing}
          ${this.active === "goals" ? html`<goals-section tabbed></goals-section>` : nothing}
        </div>
        </div>
        <aside class="planner-side" aria-label="This week and goals">
          <week-meetings .events=${this.showMeetings} .taskQuery=${taskList ? this.taskQuery : ""}></week-meetings>
          <goal-glance></goal-glance>
        </aside>
        </div>
        ${this.active === "week" || this.active === "goals"
          ? html`<button
              type="button"
              class="goals-fab goals-fab--${this.active}"
              aria-label=${this.active === "week" ? "Add a task" : "Add key result"}
              @click=${() => openGoalsSheet({ kind: this.active === "week" ? "new-commit" : "new-kr" })}
            ><span aria-hidden="true">${unsafeHTML(PLUS_SVG)}</span>${this.active === "week" ? html`<span class="goals-fab-label" aria-hidden="true">Add a task</span>` : nothing}</button>`
          : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "planner-tabs": PlannerTabs;
  }
}
