// A menu that opens from a button: it mounts on <body>, as Goal actions' and the tool grid's menus do, so nothing that
// scrolls ever clips it, and it stays 8px inside the window at any width. The arrows, Home and End move through it,
// Escape closes it and goes back to the button, and Tab, a click outside, a scroll or a resize close it. It opens below
// the button (above when there's no room), or at the pointer, and looks like the chat list's right-click menu
// (.mana-chat-menu).

import { html, nothing, render } from "lit";
import "@/components/ui/sc-icon";

/** `checked` makes it one of a set of choices: the icon shows on the chosen one alone. */
export interface MenuEntry { label: string; icon: string; disabled?: boolean; checked?: boolean; run: () => void }

let dismissCurrent: (() => void) | undefined;

/** Opens the menu (closing any other) and returns what closes it. onClose runs once, however it closes. side: "in" lines
 *  it up with the button's left edge, "out" with its right. */
export function openMenu(o: {
  anchor: HTMLElement; label: string; entries: MenuEntry[]; side: "in" | "out";
  /** A line above the entries saying what they choose. */
  title?: string;
  point?: { x: number; y: number }; onClose?: () => void;
}): () => void {
  dismissCurrent?.();
  const { anchor } = o;
  const panel = document.createElement("div");
  panel.className = "mana-chat-menu mana-menu";
  panel.setAttribute("role", "menu");
  panel.setAttribute("aria-label", o.label);
  panel.style.fontFamily = getComputedStyle(anchor).fontFamily;
  document.body.appendChild(panel);
  let closed = false;
  const close = (focus = false) => {
    if (closed) return;
    closed = true;
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", dismiss);
    render(nothing, panel);
    panel.remove();
    if (dismissCurrent === dismiss) dismissCurrent = undefined;
    o.onClose?.();
    if (focus && anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  const dismiss = () => close();
  dismissCurrent = dismiss;
  // The button's own click toggles the menu, so a press on it isn't a click outside.
  const outside = (e: Event) => { const path = e.composedPath(); if (!path.includes(panel) && !path.includes(anchor)) close(); };
  const onScroll = (e: Event) => { if (!(e.target instanceof Node) || !panel.contains(e.target)) close(); };
  const items = () => [...panel.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === "Tab") { close(true); return; }
    if (!panel.contains(document.activeElement) || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : (at + (e.key === "ArrowUp" ? -1 : 1) + list.length) % list.length;
    list[next]?.focus();
  };
  render(html`${o.title ? html`<p class="mana-menu-title">${o.title}</p>` : nothing}${o.entries.map((x) => html`<button type="button" ?disabled=${x.disabled}
    role=${x.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked=${x.checked === undefined ? nothing : String(x.checked)}
    @click=${() => { close(true); x.run(); }}><sc-icon name=${x.icon} aria-hidden="true"></sc-icon>${x.label}</button>`)}`, panel);
  const r = anchor.getBoundingClientRect();
  const b = panel.getBoundingClientRect();
  const x = o.point ? o.point.x : o.side === "out" ? r.right - b.width : r.left;
  const y = o.point ? o.point.y : r.bottom + 4 + b.height > window.innerHeight - 8 ? r.top - b.height - 4 : r.bottom + 4;
  panel.style.left = `${Math.max(8, Math.min(x, window.innerWidth - b.width - 8))}px`;
  panel.style.top = `${Math.max(8, Math.min(y, window.innerHeight - b.height - 8))}px`;
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", dismiss);
  items()[0]?.focus({ preventScroll: true });
  return dismiss;
}
