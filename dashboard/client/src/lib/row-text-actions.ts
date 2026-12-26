// Two actions on a weekly task or parked item, from its right-click menu on a
// desktop and its bottom panel on a phone (2026-11-30):
// - Ask Mana: opens the chat with the item attached as a quote; he types the
//   question. Same path as the Quran reader's Ask Mana.
// - Fix wording: a small model fixes spelling, grammar and capitals in place,
//   keeping his words. Saved at once, with Undo in the pop-up.

import { html, nothing, render } from "lit";
import { post, patch } from "@/api/client";
import { manaStore } from "@/store/mana-store";
import { showUndo } from "@/lib/touch-rows";
import { showPlannerNote } from "@/lib/planner-moves";

/** Where a quoted task came from, as the chat shows it. */
export function commitQuoteSource(goalTitle?: string | null): string {
  return goalTitle ? `this week's tasks, under ${goalTitle}` : "this week's tasks";
}

/** `topic` names the thing asked about ("task:12"): the chat continues the open
 * chat only when that chat was started from the same thing, else starts a new one.
 * `ask` is a question put in the box, ready to send or change. */
export function quoteInChat(text: string, from: string, topic?: string, ask?: string): void {
  document.dispatchEvent(new CustomEvent("mana-reveal-chat"));
  const detail = { text, from, topic, ask };
  requestAnimationFrame(() => document.dispatchEvent(new CustomEvent("mana-chat-quote", { detail })));
}

/** The fixed text, or null when it failed (he's told why). */
async function fixedText(text: string): Promise<string | null> {
  try {
    const r = await post<{ text?: string }>("/api/tidy-text", { text });
    return r?.text?.trim() || null;
  } catch (e) {
    showPlannerNote(e instanceof Error ? e.message : "Couldn't fix the wording. Try again.", "error");
    return null;
  }
}

async function quietFixedText(text: string): Promise<string | null> {
  try { return (await post<{ text?: string }>("/api/tidy-text", { text }))?.text?.trim() || null; }
  catch { return null; }
}

// ── Fix new tasks as they're added (a switch in Settings, off by default) ────
// 2026-12-01: right-click → Fix wording on every dictated task was a
// chore. With the switch on, a new task saves as typed at once, then the fix
// lands a moment later with Undo. Per person: the key carries the login.

let login: Promise<string | null> | undefined;
function myLogin(): Promise<string | null> {
  login ??= fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((me: { login?: string } | null) => me?.login ?? null).catch(() => { login = undefined; return null; });
  return login;
}
export async function autoFixSettingKey(): Promise<string | null> {
  const who = await myLogin();
  return who ? `user:${who}:tasks.auto_fix_wording` : null;
}

/** After a new weekly task is saved: fix its wording if the switch is on. */
export async function autoFixNewCommit(id: number | undefined, title: string): Promise<void> {
  if (id == null) return;
  const key = await autoFixSettingKey();
  if (!key || manaStore.getState().settings[key] !== "1") return;
  await fixCommitWording(id, title, undefined, true);
}

/** Fixes a weekly task's wording. Resolves to the new title, or null. Quiet:
 *  says nothing when the wording was already fine or the fix failed. */
export async function fixCommitWording(id: number, title: string, onUndo?: (title: string) => void, quiet = false): Promise<string | null> {
  const next = quiet ? await quietFixedText(title) : await fixedText(title);
  if (!next) return null;
  if (next === title) { if (!quiet) showPlannerNote("The wording already reads fine.", "agent"); return title; }
  // He may have edited the task while the model was thinking: keep his edit.
  if (quiet && manaStore.getState().commitments.find((c) => c.id === id)?.title !== title) return null;
  const s = manaStore.getState();
  await s.updateCommitment(id, { title: next });
  showUndo("Wording fixed", { onUndo: () => { onUndo?.(title); void manaStore.getState().updateCommitment(id, { title }); } });
  return next;
}

/** Fixes a parked item's wording. Resolves to the new text, or null. */
export async function fixIdeaWording(id: number, text: string, onUndo?: (text: string) => void): Promise<string | null> {
  const next = await fixedText(text);
  if (!next) return null;
  if (next === text) { showPlannerNote("The wording already reads fine.", "agent"); return text; }
  const save = async (value: string) => {
    await patch(`/api/ideas/${id}`, { text: value });
    document.dispatchEvent(new CustomEvent("mana-ideas-changed"));
  };
  try { await save(next); }
  catch { showPlannerNote("Couldn't save the fixed wording.", "error"); return null; }
  showUndo("Wording fixed", { onUndo: () => { onUndo?.(text); void save(text).catch(() => {}); } });
  return next;
}

// ── The desktop right-click menu ─────────────────────────────────────────────

let dismissCurrent: (() => void) | undefined;

export function openRowTextMenu(options: {
  anchor: HTMLElement;
  point: { x: number; y: number };
  label: string;
  onQuote: () => void;
  onFix: () => Promise<unknown>;
  /** Extra items under the text actions (a task's Repeat weekly). */
  extra?: Array<{ label: string; run: () => void }>;
}): void {
  dismissCurrent?.();
  const { anchor } = options;
  const panel = document.createElement("div");
  panel.className = "fixed z-[1000] rounded-xl border border-line bg-surface text-ink p-1.5 shadow-lg";
  panel.style.fontFamily = getComputedStyle(anchor).fontFamily;
  panel.style.width = "max-content";
  panel.style.minWidth = "250px";
  panel.style.maxWidth = "calc(100vw - 16px)";
  panel.setAttribute("role", "menu");
  panel.setAttribute("aria-label", `Actions for ${options.label}`);
  document.body.appendChild(panel);
  let busy = false;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", dismiss);
    render(nothing, panel);
    panel.remove();
    if (dismissCurrent === dismiss) dismissCurrent = undefined;
  };
  const dismiss = () => close();
  dismissCurrent = dismiss;
  const outside = (e: Event) => { if (!e.composedPath().includes(panel)) close(); };
  const onScroll = (e: Event) => { if (!(e.target instanceof Node) || !panel.contains(e.target)) close(); };
  const buttons = () => [...panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === "Tab") { close(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const list = buttons();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    list[(i + (e.key === "ArrowUp" ? -1 : 1) + list.length) % list.length]?.focus();
  };
  const fix = async () => {
    if (busy) return;
    busy = true; paint();
    try { await options.onFix(); } finally { close(); }
  };
  const item = (label: string, run: () => void) => html`<button type="button" role="menuitem"
    class="flex w-full items-center rounded px-3 py-2 text-left text-sm whitespace-nowrap hover:bg-hover focus-visible:bg-hover outline-none disabled:text-muted"
    ?disabled=${busy} @click=${run}>${label}</button>`;
  const paint = () => {
    panel.setAttribute("aria-busy", String(busy));
    render(html`
      ${item("Ask Mana about this", () => { close(); options.onQuote(); })}
      ${item(busy ? "Fixing wording…" : "Fix wording", () => void fix())}
      ${(options.extra ?? []).map((x) => item(x.label, () => { close(); x.run(); }))}
    `, panel);
  };
  paint();
  const b = panel.getBoundingClientRect();
  panel.style.left = `${Math.max(8, Math.min(options.point.x, window.innerWidth - b.width - 8))}px`;
  panel.style.top = `${Math.max(8, Math.min(options.point.y, window.innerHeight - b.height - 8))}px`;
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", dismiss);
  buttons()[0]?.focus({ preventScroll: true });
}
