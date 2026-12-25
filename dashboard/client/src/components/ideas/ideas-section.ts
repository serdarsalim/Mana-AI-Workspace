import { html, nothing } from "lit";
import { customElement, state, property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import type { OpsAction } from "@shared/types";
import { TailwindElement } from "@/base/tailwind-element";
import { finishParked, parkTask, unparkToWeek } from "@/lib/planner-moves";
import { post, patch } from "@/api/client";
import { LUCIDE_ICON_BODIES, wrapLucideSvg } from "@/components/lucide-icons";
import {
  CHEVRON_DOWN_SVG,
  CHEVRON_RIGHT_SVG,
} from "@/components/goals/icons";
import { pasteAsLink, renderInlineMarkdown } from "@/rich-text";
import { CHAT_NAMES_EVENT } from "@/lib/chat-names";
import { FlashSet } from "@/lib/agent-flash";
import { getCachedIdeas, setCachedIdeas } from "@/lib/ideas-cache";
import { foldToggle } from "@/components/ui/fold-toggle";
import { attachSwipe, isPendingDelete, isPhone, PENDING_DELETE_EVENT } from "@/lib/touch-rows";
import { removeIdea } from "@/lib/hide-rows";
import { openGoalsSheet } from "@/components/goals/goals-sheet";
import { fixIdeaWording, openRowTextMenu, quoteInChat } from "@/lib/row-text-actions";
import { openLinkEditorFor, selectionIn } from "@/lib/link-editor";
import { FRESH_ROWS_EVENT, clearFresh, freshIds, markFresh } from "@/lib/fresh-rows";
import { plannerTextFilter } from "@/lib/planner-search";

const COLLAPSED_KEY = "mana.cockpit.ideasCollapsed";
const IDEAS_TITLE_KEY = "mana.cockpit.ideasSection.title";
const DEFAULT_IDEAS_TITLE = "Backlog";

const X_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;

interface Idea {
  id: number;
  text: string;
  hidden: boolean;
}

@customElement("ideas-section")
export class IdeasSection extends TailwindElement {
  // Rendered inside <planner-tabs>: the tab owns the label + count, so drop our
  // own chevron/title header and stay expanded regardless of collapsed.
  @property({ type: Boolean }) tabbed = false;
  @property({ attribute: false }) taskQuery = "";
  @state() private collapsed = false;
  @state() private showHidden = false;
  @state() private editingTitle = false;
  @state() private titleValue = DEFAULT_IDEAS_TITLE;
  @state() private ideas: Idea[] = [];
  // Ideas the agent just added this session. Rendered green until the user
  // clicks the row or reloads the app (ephemeral — not persisted).
  @state() private highlightIds = freshIds("idea");
  private onFresh = (): void => { this.highlightIds = freshIds("idea"); };
  // Parked items an agent just changed (live feed): brief green wash.
  private flash = new FlashSet(this, "idea");
  @state() private adding = false;
  @state() private newText = "";
  @state() private editingId: number | null = null;
  @state() private editText = "";
  @state() private dragOverId: number | null = null;
  @state() private dragOverPos: "before" | "after" | null = null;
  // True while a weekly task is dragged over the section (demote → idea).
  @state() private dragOverCommit = false;
  // Must be reactive: setting it on handle mousedown has to re-render the row so
  // its draggable="true" attribute updates before the native drag starts.
  @state() private draggingId: number | null = null;
  private movingIds = new Set<number>();

  override connectedCallback(): void {
    super.connectedCallback();
    this.collapsed = localStorage.getItem(COLLAPSED_KEY) === "1";
    this.titleValue = localStorage.getItem(IDEAS_TITLE_KEY) ?? DEFAULT_IDEAS_TITLE;
    void fetch("/api/settings").then(r => r.json()).then((s: Record<string, string>) => {
      const v = s["ui.section.ideas.title"];
      if (v) { this.titleValue = v; localStorage.setItem(IDEAS_TITLE_KEY, v); }
    }).catch(() => {});
    // Paint the last known list now; load() replaces it a moment later.
    this.ideas = getCachedIdeas() ?? [];
    void this.load();
    // Another component (weekly tasks) may delete an idea on a cross-list drop.
    document.addEventListener("mana-ideas-changed", this.onIdeasChanged);
    // The chat/voice agent adds ideas via [[ops: add-idea]] → "ops-event".
    // Without this the panel only refreshed on manual reload.
    document.addEventListener("ops-event", this.onOpsEvent as EventListener);
    window.addEventListener(PENDING_DELETE_EVENT, this.onPendingDelete);
    window.addEventListener(CHAT_NAMES_EVENT, this.onPendingDelete);
    document.addEventListener(FRESH_ROWS_EVENT, this.onFresh);
    this.onFresh();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(PENDING_DELETE_EVENT, this.onPendingDelete);
    window.removeEventListener(CHAT_NAMES_EVENT, this.onPendingDelete);
    document.removeEventListener(FRESH_ROWS_EVENT, this.onFresh);
    document.removeEventListener("mana-ideas-changed", this.onIdeasChanged);
    document.removeEventListener("ops-event", this.onOpsEvent as EventListener);
  }

  private onIdeasChanged = (): void => {
    void this.load();
  };

  private onOpsEvent = (e: Event): void => {
    const a = (e as CustomEvent<OpsAction>).detail;
    if (!a || a.action !== "refresh") return;
    this.flash.take(a);
    if (a.added?.kind === "idea") markFresh("idea", a.added.id);
    void this.load();
  };

  private clearHighlight(id: number): void {
    clearFresh("idea", id);
  }

  // Let <planner-tabs> keep its badge in sync while this section is mounted,
  // without it having to refetch on every idea mutation.
  private lastEmittedCount = -1;

  private onPendingDelete = (): void => this.requestUpdate();

  // Phone: swipe a row right to move it into the week being viewed, left to
  // delete it (with Undo), the same gestures as the Weekly rows. Rows are
  // looked up by their key at swipe time, since a row element can show another
  // idea after the list changes.
  private swiped = new WeakSet<HTMLElement>();
  private attachSwipes(): void {
    const ideaOf = (row: HTMLElement) => {
      const id = Number(row.dataset.rowKey?.replace("idea:", ""));
      return this.ideas.find((i) => i.id === id) ?? null;
    };
    for (const row of this.querySelectorAll<HTMLElement>("li.idea-li")) {
      if (this.swiped.has(row)) continue;
      this.swiped.add(row);
      attachSwipe(row, {
        onRight: () => { const idea = ideaOf(row); if (idea) void this.moveToWeek(idea); },
        onLeft: () => {
          const idea = ideaOf(row);
          if (idea) removeIdea(idea);
        },
      });
    }
  }

  override updated(): void {
    this.attachSwipes();
    setCachedIdeas(this.ideas);
    const activeCount = this.ideas.filter((i) => !i.hidden).length;
    if (activeCount !== this.lastEmittedCount) {
      this.lastEmittedCount = activeCount;
      document.dispatchEvent(
        new CustomEvent("mana-ideas-count", { detail: { count: activeCount } }),
      );
    }
    // Size the open edit textarea to its content (initial + after each render).
    if (this.editingId == null) return;
    const ta = this.querySelector<HTMLTextAreaElement>("textarea.idea-edit");
    if (ta) this.autoGrow(ta);
  }

  // One row when short, grows as it wraps, shrinks back when text is removed.
  private autoGrow(el: HTMLTextAreaElement): void {
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }

  // ── Cross-list drop: a weekly task dragged in from <weekly-commits> ─────────
  private onCommitDragOver = (e: DragEvent): void => {
    if (!e.dataTransfer?.types.includes("text/x-commit-id")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    this.dragOverCommit = true;
  };
  private onCommitDragLeave = (): void => {
    this.dragOverCommit = false;
  };
  private onCommitDrop = async (e: DragEvent): Promise<void> => {
    const commitId = e.dataTransfer?.getData("text/x-commit-id");
    if (!commitId) return;
    e.preventDefault();
    this.dragOverCommit = false;
    const text = (e.dataTransfer?.getData("text/plain") || "").trim();
    if (!text) return;
    // Park it. The shared move creates the parked item before it deletes the
    // task, and this list reloads on the mana-ideas-changed it sends.
    await parkTask(Number(commitId), text);
  };

  private async load(): Promise<void> {
    try {
      const res = await fetch("/api/ideas");
      const data = (await res.json()) as { ideas: Idea[] };
      this.ideas = data.ideas;
    } catch {}
  }

  private startEditTitle(e: Event): void {
    e.stopPropagation();
    this.editingTitle = true;
  }
  private commitTitleEdit(val: string): void {
    const trimmed = val.trim() || DEFAULT_IDEAS_TITLE;
    this.editingTitle = false;
    this.titleValue = trimmed;
    localStorage.setItem(IDEAS_TITLE_KEY, trimmed);
    void fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ "ui.section.ideas.title": trimmed }) });
  }
  private onTitleKey(e: KeyboardEvent): void {
    if (e.key === "Enter") { e.preventDefault(); this.commitTitleEdit((e.target as HTMLInputElement).value); }
    else if (e.key === "Escape") { e.preventDefault(); this.editingTitle = false; }
  }

  private toggleCollapsed(): void {
    this.collapsed = !this.collapsed;
    localStorage.setItem(COLLAPSED_KEY, this.collapsed ? "1" : "0");
  }

  private async toggleHidden(id: number, hidden: boolean): Promise<void> {
    this.ideas = this.ideas.map((i) => (i.id === id ? { ...i, hidden } : i));
    try {
      await patch(`/api/ideas/${id}`, { hidden });
    } catch {
      this.ideas = this.ideas.map((i) => (i.id === id ? { ...i, hidden: !hidden } : i));
    }
  }

  private async finish(idea: Idea): Promise<void> {
    if (this.movingIds.has(idea.id)) return;
    this.movingIds.add(idea.id);
    try { await finishParked(idea.id, idea.text); }
    finally { this.movingIds.delete(idea.id); }
  }

  private async moveToWeek(idea: Idea): Promise<void> {
    if (this.movingIds.has(idea.id)) return;
    this.movingIds.add(idea.id);
    try { await unparkToWeek(idea.id, idea.text); }
    finally { this.movingIds.delete(idea.id); }
  }

  // ── Add new ──────────────────────────────────────────────────────────────

  private beginAdd(e: Event): void {
    e.stopPropagation();
    this.cancelEdit(); // close any open edit first
    this.adding = true;
    this.newText = "";
  }

  private async commitAdd(keepOpen = false): Promise<void> {
    if (!this.adding) return;
    const text = this.newText.trim();
    this.newText = "";
    if (!text) { this.adding = false; return; } // empty → just disappear
    if (!keepOpen) this.adding = false;
    try {
      const data = await post<{ id: number }>("/api/ideas", { text });
      this.ideas = [...this.ideas, { id: data.id, text, hidden: false }];
    } catch {}
  }

  private onAddKey(e: KeyboardEvent): void {
    if (e.key === "Enter") { e.preventDefault(); void this.commitAdd(true); }
    else if (e.key === "Escape") { e.preventDefault(); this.adding = false; this.newText = ""; }
  }

  // ── Edit existing ────────────────────────────────────────────────────────

  private startEdit(idea: Idea): void {
    // Phone: the bottom panel, the same editor as Weekly and OKRs
    // (2026-11-30); the inline field squeezed and shifted the row.
    if (isPhone()) { openGoalsSheet({ kind: "idea", id: idea.id, text: idea.text, hidden: idea.hidden }); return; }
    this.adding = false; // close new-add if open
    this.editingId = idea.id;
    this.editText = idea.text;
  }

  private cancelEdit(): void {
    this.editingId = null;
    this.editText = "";
  }

  private async commitEdit(): Promise<void> {
    const id = this.editingId;
    if (id === null) return;
    const text = this.editText.trim();
    this.cancelEdit();
    if (!text) return; // empty → discard change, keep original
    await this.saveText(id, text);
  }

  private async saveText(id: number, text: string): Promise<void> {
    const prev = this.ideas;
    this.ideas = this.ideas.map((i) => (i.id === id ? { ...i, text } : i));
    try {
      await patch(`/api/ideas/${id}`, { text });
    } catch {
      this.ideas = prev;
    }
  }

  private onEditKey(e: KeyboardEvent): void {
    if (e.key === "Enter") { e.preventDefault(); void this.commitEdit(); }
    else if (e.key === "Escape") { e.preventDefault(); this.cancelEdit(); }
  }

  // Phone: a tap anywhere on the row opens it, like a Weekly row.
  private onRowTap(e: MouseEvent, idea: Idea): void {
    if (!isPhone() || (e.target as HTMLElement).closest("button, a")) return;
    this.clearHighlight(idea.id);
    this.startEdit(idea);
  }

  // Desktop right-click: Ask Mana about this idea, or fix its wording.
  private onContextMenu(e: MouseEvent, idea: Idea): void {
    if (isPhone()) return;
    if (openLinkEditorFor(e, idea.text, (text) => void this.saveText(idea.id, text))) return;
    if ((e.target as HTMLElement).closest("a")) return;
    e.preventDefault();
    this.clearHighlight(idea.id);
    openRowTextMenu({
      anchor: e.currentTarget as HTMLElement,
      point: { x: e.clientX, y: e.clientY },
      label: idea.text,
      onQuote: () => quoteInChat(idea.text, "the parked list", `idea:${idea.id}`),
      onFix: () => fixIdeaWording(idea.id, idea.text),
    });
  }

  // ── Drag-to-reorder ──────────────────────────────────────────────────────

  private onDragStart(e: DragEvent, id: number): void {
    this.draggingId = id;
    if (e.dataTransfer) {
      e.dataTransfer.setData("text/x-idea-id", String(id));
      // Carry the text so a cross-list drop (→ weekly tasks) can build the task.
      const idea = this.ideas.find((i) => i.id === id);
      if (idea) e.dataTransfer.setData("text/plain", idea.text);
      e.dataTransfer.effectAllowed = "move";
    }
  }

  private onDragEnd(): void {
    this.draggingId = null;
    this.dragOverId = null;
    this.dragOverPos = null;
  }

  private onDragOver(e: DragEvent, id: number): void {
    if (!e.dataTransfer?.types.includes("text/x-idea-id")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.dragOverId = id;
    this.dragOverPos = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
  }

  private onDragLeave(): void {
    this.dragOverId = null;
    this.dragOverPos = null;
  }

  private async onDrop(e: DragEvent, targetId: number): Promise<void> {
    const raw = e.dataTransfer?.getData("text/x-idea-id");
    const droppedId = raw ? Number(raw) : NaN;
    const pos = this.dragOverPos;
    this.dragOverId = null;
    this.dragOverPos = null;
    this.draggingId = null;
    if (!Number.isFinite(droppedId) || droppedId === targetId) return;
    e.preventDefault();
    // The server's index includes hidden and filtered-out ideas.
    const all = this.ideas.slice();
    const fromIdx = all.findIndex((i) => i.id === droppedId);
    const toIdx = all.findIndex((i) => i.id === targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = all.splice(fromIdx, 1);
    if (!moved) return;
    const targetIndex = toIdx - (fromIdx < toIdx ? 1 : 0) + (pos === "after" ? 1 : 0);
    all.splice(targetIndex, 0, moved);
    this.ideas = all;
    // Dropped on a row of the other list (2026-12-07): it takes that
    // list's visibility, so hidden → visible needs no eye click first.
    const target = all.find((i) => i.id === targetId);
    if (target && moved.hidden !== target.hidden) void this.toggleHidden(droppedId, target.hidden);
    try {
      await post(`/api/ideas/${droppedId}/reorder`, { index: targetIndex });
    } catch {
      void this.load(); // rollback
    }
  }

  // Empty space in a list: dropping there only moves between visible and hidden.
  private onListDragOver(e: DragEvent): void {
    if (!e.dataTransfer?.types.includes("text/x-idea-id")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }

  private onListDrop(e: DragEvent, hidden: boolean): void {
    if (e.defaultPrevented) return; // a row took it
    const raw = e.dataTransfer?.getData("text/x-idea-id");
    const droppedId = raw ? Number(raw) : NaN;
    this.onDragEnd();
    if (!Number.isFinite(droppedId)) return;
    e.preventDefault();
    const idea = this.ideas.find((i) => i.id === droppedId);
    if (idea && idea.hidden !== hidden) void this.toggleHidden(droppedId, hidden);
  }

  // ── Render ───────────────────────────────────────────────────────────────

  // Match Weekly: a text toggle below the active list, followed by hidden rows.
  private renderHiddenToggle(hidden: Idea[]) {
    if (hidden.length === 0) return nothing;
    return foldToggle({
      open: this.showHidden,
      label: `${hidden.length} hidden`,
      controls: "hidden-ideas",
      onToggle: () => { this.showHidden = !this.showHidden; },
    });
  }

  private renderIdeas(ideas: Idea[], id: string) {
    const hiddenList = id === "hidden-ideas";
    return html`
      <ul id=${id} class="flex flex-col" style="min-height:8px;"
        @dragover=${this.onListDragOver}
        @drop=${(e: DragEvent) => this.onListDrop(e, hiddenList)}>
        ${ideas.map((idea) =>
          this.editingId === idea.id
            ? html`
                <li class="flex items-center gap-2 py-1.5 pl-4 pr-2 -mx-2 rounded bg-hover border-t-2 border-b-2 border-transparent">
                  <span class="shrink-0 select-none opacity-0" style="font-size:14px;letter-spacing:-1px;">⠿</span>
                  <span
                    class="shrink-0 inline-flex rounded-full border-line"
                    style="width:16px;height:16px;border-width:1.5px;border-style:solid;"
                  ></span>
                  <textarea
                    class="idea-edit flex-1 bg-transparent border-0 text-sm text-ink focus:outline-none p-0 resize-none overflow-hidden leading-snug"
                    rows="1"
                    autofocus
                    data-quote-from="the parked list"
                    .value=${this.editText}
                    @input=${(e: Event) => {
                      this.editText = (e.target as HTMLTextAreaElement).value;
                      this.autoGrow(e.target as HTMLTextAreaElement);
                    }}
                    @keydown=${this.onEditKey}
                    @paste=${pasteAsLink}
                    @blur=${() => void this.commitEdit()}
                  ></textarea>
                </li>
              `
            : html`
                <li
                  data-row-key=${`idea:${idea.id}`}
                  data-flash=${this.flash.key(idea.id)}
                  class="idea-li wk-row flex items-center gap-2 py-1.5 pl-4 pr-2 -mx-2 rounded hover:bg-hover group/idea ${this.flash.cls(idea.id)}
                    ${this.dragOverId === idea.id && this.dragOverPos === "before" ? "border-t-2 border-t-accent" :
                      this.dragOverId === idea.id && this.dragOverPos === "after" ? "border-b-2 border-b-accent" :
                      "border-t-2 border-b-2 border-transparent"}"
                  draggable=${this.draggingId === idea.id ? "true" : "false"}
                  @dragstart=${(e: DragEvent) => this.onDragStart(e, idea.id)}
                  @dragend=${() => this.onDragEnd()}
                  @dragover=${(e: DragEvent) => this.onDragOver(e, idea.id)}
                  @dragleave=${() => this.onDragLeave()}
                  @drop=${(e: DragEvent) => this.onDrop(e, idea.id)}
                  @click=${(e: MouseEvent) => this.onRowTap(e, idea)}
                  @contextmenu=${(e: MouseEvent) => this.onContextMenu(e, idea)}
                >
                  <span
                    class="idea-handle shrink-0 cursor-grab text-muted opacity-0 group-hover/idea:opacity-60 hover:!opacity-100 select-none leading-none"
                    title="Drag to reorder"
                    style="font-size:14px;letter-spacing:-1px;"
                    @mousedown=${() => { this.draggingId = idea.id; }}
                    @mouseup=${() => { if (this.draggingId === idea.id) this.draggingId = null; }}
                  >⠿</span>
                  ${/* The circle means "I did this" here too (2026-12-07,
                       after an arrow and a worded button both read wrong): a
                       tick moves the idea into this week's Done, with Undo.
                       Moving it unfinished is a drag onto Weekly or the phone panel. */ ""}
                  <button
                    type="button"
                    class="idea-check row-check shrink-0 inline-flex items-center justify-center rounded-full transition-colors bg-transparent border-line hover:border-ink"
                    style="width:16px;height:16px;border-width:1.5px;border-style:solid;"
                    title="Done: moves it into this week's Done list"
                    aria-label=${`Mark done this week: ${idea.text}`}
                    @click=${(e: Event) => { e.stopPropagation(); void this.finish(idea); }}
                  ></button>
                  <div class="flex-1 min-w-0 flex items-center gap-2">
                  <span
                    class="flex-1 min-w-0 text-sm cursor-text ${this.highlightIds.has(idea.id) ? "font-medium" : "text-ink"}"
                    style=${!idea.hidden && this.highlightIds.has(idea.id) ? "color:var(--nsc-green);" : ""}
                    data-quote-from="the parked list"
                    @click=${(e: Event) => { e.stopPropagation(); this.clearHighlight(idea.id); if (!selectionIn(e.currentTarget as HTMLElement)) this.startEdit(idea); }}
                  >${renderInlineMarkdown(idea.text)}</span>
                  ${/* The × hides a visible idea (with Undo), so only a hidden row needs the eye to come back. */ ""}
                  ${idea.hidden ? html`<button
                    type="button"
                    class="shrink-0 text-muted opacity-0 group-hover/idea:opacity-100 focus:opacity-100 hover:text-ink transition-opacity"
                    style="width:14px;height:14px;display:inline-flex;"
                    title="Show in the list again"
                    aria-label=${`Show item: ${idea.text}`}
                    @click=${(e: Event) => { e.stopPropagation(); void this.toggleHidden(idea.id, false); }}
                  >${unsafeHTML(wrapLucideSvg(LUCIDE_ICON_BODIES.eye!))}</button>` : nothing}
                  <button
                    type="button"
                    class="shrink-0 text-muted opacity-0 group-hover/idea:opacity-100 hover:text-red-400 transition-opacity"
                    style="width:14px;height:14px;display:inline-flex;"
                    title=${idea.hidden ? "Delete for good" : "Hide (Undo for a few seconds)"}
                    aria-label=${idea.hidden ? "Delete for good" : "Hide"}
                    @click=${(e: Event) => { e.stopPropagation(); removeIdea(idea); }}
                  >
                    ${unsafeHTML(X_SVG)}
                  </button>
                  </div>
                </li>
              `,
        )}
      </ul>
    `;
  }

  override render() {
    const filter = plannerTextFilter(this.taskQuery);
    const ideas = this.ideas.filter((i) => !isPendingDelete(`idea:${i.id}`) && (!filter || filter(i.text)));
    const hidden = ideas.filter((i) => i.hidden);
    const visible = ideas.filter((i) => !i.hidden);
    const showBody = this.tabbed || !this.collapsed;

    return html`
      <section
        class="group/section-header flex flex-col gap-1"
        style=${this.dragOverCommit
          ? "box-shadow: inset 0 0 0 1.5px var(--accent); border-radius:12px;"
          : ""}
        @dragover=${this.onCommitDragOver}
        @dragleave=${this.onCommitDragLeave}
        @drop=${this.onCommitDrop}
      >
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
              ${this.ideas.length > 0
                ? html`<span
                    class="text-[11px] text-muted px-2 py-0.5 rounded-full leading-none"
                    style="background:color-mix(in srgb, var(--color-muted) 13%, transparent);"
                    >${this.ideas.length}</span
                  >`
                : nothing}
              <span class="flex-1"></span>
            </header>`}

        ${!showBody
          ? nothing
          : html`
              ${this.renderIdeas(visible, "active-ideas")}
              ${filter ? nothing : this.adding
                ? html`
                    <div class="flex items-center gap-2 py-1 pl-4 pr-2 -mx-2">
                      <span class="shrink-0 select-none opacity-0" style="font-size:14px;letter-spacing:-1px;">⠿</span>
                      <span class="shrink-0 inline-flex rounded-full border-line" style="width:16px;height:16px;border-width:1.5px;border-style:solid;"></span>
                      <input
                        class="flex-1 bg-transparent border-0 text-sm text-ink focus:outline-none"
                        type="text"
                        placeholder="New idea..."
                        autofocus
                        .value=${this.newText}
                        @input=${(e: Event) =>
                          (this.newText = (e.target as HTMLInputElement).value)}
                        @keydown=${this.onAddKey}
                        @paste=${pasteAsLink}
                        @blur=${() => void this.commitAdd()}
                      />
                    </div>
                  `
                : html`
                    <div
                      class="flex items-center gap-2 py-1 pl-4 pr-2 -mx-2 rounded hover:bg-hover cursor-text"
                      @click=${() => { this.cancelEdit(); this.adding = true; this.newText = ""; }}
                    >
                      <span class="shrink-0 select-none opacity-0" style="font-size:14px;letter-spacing:-1px;">⠿</span>
                      <span class="shrink-0 inline-flex rounded-full opacity-30" style="width:16px;height:16px;border-width:1.5px;border-style:dashed;border-color:currentColor;"></span>
                      <span class="text-sm text-muted opacity-50">New idea...</span>
                    </div>
                  `}
              ${filter
                ? html`
                    <p class=${ideas.length ? "sr-only" : "px-4 py-2 text-sm text-muted"} role="status">${ideas.length
                      ? `${ideas.length} matching item${ideas.length === 1 ? "" : "s"}`
                      : "No matching items"}</p>
                    ${hidden.length > 0 ? html`<div class="mt-3 px-4 text-xs text-muted">Hidden</div>` : nothing}
                  `
                : this.renderHiddenToggle(hidden)}
              ${(filter ? hidden.length > 0 : this.showHidden) ? this.renderIdeas(hidden, "hidden-ideas") : nothing}
            `}
      </section>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ideas-section": IdeasSection;
  }
}
