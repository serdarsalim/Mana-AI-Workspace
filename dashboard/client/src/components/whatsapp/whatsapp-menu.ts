// A message's menu on the WhatsApp page, as in WhatsApp: the chevron in a bubble's corner opens it under the chevron
// (above it when there's no room below), and a right-click on the bubble opens it at the pointer. It mounts on <body>,
// as Goal actions' and the tool grid's menus do, so the chat's scrolling never clips it, and it stays 8px inside the
// window at any width. Their keys too: the arrows, Home and End move through it, Escape closes it and goes back to the
// chevron, and Tab, a click outside, a scroll or a resize close it. It looks like the chat list's right-click menu
// (.mana-chat-menu).

import { html, nothing, render } from "lit";
import "@/components/ui/sc-icon";

export interface MenuEntry { label: string; icon: string; disabled?: boolean; run: () => void }

let dismissCurrent: (() => void) | undefined;

/** Opens the menu (closing any other) and returns what closes it. onClose runs once, however it closes. side: the
 *  bubble's, so the menu lines up with the bubble's outer edge and opens toward the middle of the chat. */
export function openMessageMenu(o: {
  anchor: HTMLElement; label: string; entries: MenuEntry[]; side: "in" | "out";
  point?: { x: number; y: number }; onClose: () => void;
}): () => void {
  dismissCurrent?.();
  const { anchor } = o;
  const panel = document.createElement("div");
  panel.className = "mana-chat-menu wa-menu";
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
    o.onClose();
    if (focus && anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  const dismiss = () => close();
  dismissCurrent = dismiss;
  // The chevron's own click toggles the menu, so a press on it isn't a click outside.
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
  render(html`${o.entries.map((x) => html`<button type="button" role="menuitem" ?disabled=${x.disabled}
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
