// Goal actions share Notes' body portal, viewport clamping and keyboard behavior.
import { html, nothing, render } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { manaStore, type GoalWithKRs } from "@/store/mana-store";
import { LUCIDE_ICON_BODIES, wrapLucideSvg } from "../lucide-icons";
import { GOAL_COLORS, GOAL_SYMBOLS } from "./goal-appearance";

export type GoalMenuAction = "rename" | "add-kr" | "target-date" | "details" | "toggle";
type Page = "main" | "color" | "icon" | "status";
let dismissCurrent: (() => void) | undefined;

export function openGoalContextMenu(options: {
  goal: GoalWithKRs; anchor: HTMLElement; point?: { x: number; y: number };
  expanded: boolean; page?: Page; onAction: (action: GoalMenuAction) => void;
}): () => void {
  dismissCurrent?.();
  const { goal, anchor } = options;
  const panel = document.createElement("div");
  panel.className = "fixed z-[1000] rounded-xl border border-line bg-surface text-ink p-2 shadow-lg overflow-y-auto";
  panel.style.fontFamily = getComputedStyle(anchor).fontFamily;
  panel.style.width = `${Math.min(256, window.innerWidth - 16)}px`;
  panel.style.maxHeight = `${window.innerHeight - 16}px`;
  panel.dataset.goalMenu = String(goal.id);
  document.body.appendChild(panel);
  let page = options.page ?? "main";
  let busy = false;
  let error = "";
  let closed = false;
  const close = (focus = false) => {
    if (closed) return;
    closed = true;
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onResize);
    render(nothing, panel);
    panel.remove();
    if (dismissCurrent === dismiss) dismissCurrent = undefined;
    if (focus && anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  const dismiss = () => close();
  dismissCurrent = dismiss;
  const outside = (e: Event) => { if (!e.composedPath().includes(panel)) close(); };
  const onScroll = (e: Event) => { if (!(e.target instanceof Node) || !panel.contains(e.target)) close(); };
  const onResize = () => close();
  const buttons = () => [...panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const focusFirst = () => buttons()[0]?.focus({ preventScroll: true });
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (page !== "main") changePage("main"); else close(true); return; }
    if (e.key === "Tab") { close(); return; }
    if (!panel.contains(document.activeElement)) return;
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    const list = buttons();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1
      : (index + (["ArrowUp", "ArrowLeft"].includes(e.key) ? -1 : 1) + list.length) % list.length;
    list[next]?.focus();
  };
  const position = () => {
    const r = anchor.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    const x = options.point?.x ?? r.left;
    const y = options.point?.y ?? (r.bottom + 6 + bounds.height > window.innerHeight - 8 ? r.top - bounds.height - 6 : r.bottom + 6);
    panel.style.left = `${Math.max(8, Math.min(x, window.innerWidth - bounds.width - 8))}px`;
    panel.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`;
  };
  const changePage = (next: Page) => { page = next; error = ""; paint(); focusFirst(); };
  const action = (value: GoalMenuAction) => { close(); options.onAction(value); };
  const save = async (operation: () => Promise<void>) => {
    if (busy) return;
    busy = true; error = ""; paint();
    try { await operation(); close(true); }
    catch (cause) { busy = false; error = cause instanceof Error ? cause.message : "Could not update goal. Try again."; if (!closed) { paint(); focusFirst(); } }
  };
  const item = (label: string, run: () => void, current = false) => html`<button
    type="button" role=${page === "status" ? "menuitemradio" : "menuitem"}
    aria-checked=${page === "status" ? String(current) : nothing}
    class="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm hover:bg-hover focus-visible:bg-hover outline-none"
    ?disabled=${busy} @click=${run}><span class="flex-1">${label}</span>${current ? html`<span aria-hidden="true">✓</span>` : nothing}</button>`;
  const paint = () => {
    panel.setAttribute("role", page === "main" || page === "status" ? "menu" : "dialog");
    panel.setAttribute("aria-label", page === "main" ? `Actions for ${goal.title}` : `Goal ${page}`);
    panel.setAttribute("aria-busy", String(busy));
    render(html`
      ${page !== "main" ? html`<button type="button" role=${page === "status" ? "menuitem" : nothing} class="w-full rounded px-3 py-2 text-left text-sm font-medium hover:bg-hover" ?disabled=${busy} @click=${() => changePage("main")}>‹ Back</button>` : nothing}
      ${page === "main" ? html`
        ${item("Rename", () => action("rename"))}
        ${item("Add key result", () => action("add-kr"))}
        ${item("Change target date", () => action("target-date"))}
        ${item("Change color", () => changePage("color"))}
        ${item("Change icon", () => changePage("icon"))}
        ${item("Change status", () => changePage("status"))}
        ${item(options.expanded ? "Collapse key results" : "Expand key results", () => action("toggle"))}
        ${item("Edit details and history", () => action("details"))}
        ${goal.archived
          ? item("Restore goal", () => void save(() => manaStore.getState().updateGoal(goal.id, { status: "active" })))
          : item("Archive goal", () => void save(() => manaStore.getState().deleteGoal(goal.id, false)))}
      ` : nothing}
      ${page === "color" ? html`<div class="grid grid-cols-5 gap-2 p-2" role="group" aria-label="Color">
        ${[null, ...GOAL_COLORS].map(color => html`<button type="button"
          class="grid h-8 w-8 place-items-center rounded-full text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          style="background:${color ? `var(--nsc-${color})` : "var(--color-hover)"};${(goal.color ?? null) === color ? "box-shadow:0 0 0 2px var(--color-ink);" : ""}"
          aria-label=${color ?? "No color"} aria-pressed=${(goal.color ?? null) === color} title=${color ?? "No color"}
          ?disabled=${busy} @click=${() => void save(() => manaStore.getState().updateGoal(goal.id, { color }))}
        >${color ? nothing : "∅"}</button>`)}
      </div>` : nothing}
      ${page === "icon" ? html`<div class="grid grid-cols-5 gap-1 p-2" role="group" aria-label="Icon">
        ${[null, ...GOAL_SYMBOLS].map(symbol => html`<button type="button"
          class="grid h-8 w-8 place-items-center rounded hover:bg-hover focus-visible:bg-hover outline-none"
          style=${(goal.symbol ?? null) === symbol ? "background:var(--color-hover);box-shadow:inset 0 0 0 1.5px var(--color-ink);" : ""}
          aria-label=${symbol ?? "No icon"} aria-pressed=${(goal.symbol ?? null) === symbol} title=${symbol ?? "No icon"}
          ?disabled=${busy} @click=${() => void save(() => manaStore.getState().updateGoal(goal.id, { symbol }))}
        ><span class="inline-flex h-4 w-4 items-center justify-center">${symbol ? unsafeHTML(wrapLucideSvg(LUCIDE_ICON_BODIES[symbol]!)) : "∅"}</span></button>`)}
      </div>` : nothing}
      ${page === "status" ? (["active", "paused", "shipped"] as const).map(status =>
        item({ active: "Active", paused: "Paused", shipped: "Shipped" }[status],
          () => void save(() => manaStore.getState().updateGoal(goal.id, { status })), goal.status === status)) : nothing}
      ${error ? html`<p role="alert" class="px-3 py-2 text-xs text-red-500">${error}</p>` : nothing}
    `, panel);
    position();
  };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onResize);
  paint();
  focusFirst();
  return dismiss;
}
