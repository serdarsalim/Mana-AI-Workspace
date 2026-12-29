// The Dock: the pinned apps, then the ones that are only open, then the app list. Mana's chat is at the top, where a Mac
// has the Finder; on the public website it comes last, after the apps visitors came to see (2026-12-29). Only the drawing: what a press, a drag or a right-click does is the shell's (mana-app.ts), the same as
// in the sidebar the Dock takes the place of.

import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { CHAT } from "@/lib/desktop";
import type { LiveDragState } from "@/lib/live-reorder";
import { appTile } from "./app-tile";
import { growDock, shrinkDock } from "./dock-magnify";

const SITE = Boolean(import.meta.env.VITE_DEMO);

export interface DockApp { key: string; label: string; icon: string }
export interface DockLink extends DockApp { href: string }

export interface DockOptions {
  /** Pinned, in his order. */
  apps: DockApp[];
  /** Open but not pinned. */
  others: DockApp[];
  /** Pinned link apps: they open in a tab of their own. */
  links: DockLink[];
  isOpen: (key: string) => boolean;
  /** Null when the chat is switched off. */
  chat: { open: boolean; unread: boolean; label: string } | null;
  listOpen: boolean;
  live: LiveDragState | null;
  pinning: boolean;
  dropClass: (key: string) => string;
  onChat: () => void;
  onList: () => void;
  onPress: (e: PointerEvent, key: string) => void;
  onClick: (key: string) => void;
  onMenu: (e: MouseEvent, key: string) => void;
  /** A right-click on the Dock itself, or on what has no menu of its own. */
  onDockMenu: (e: MouseEvent) => void;
  /** How large the icon under the pointer gets, 1 for no change. */
  grow: number;
  showTip: (e: Event) => void;
  leaveTip: (e: FocusEvent | PointerEvent) => void;
  hideTip: () => void;
  /** The icons changed size: the name goes along. */
  moveTip: () => void;
}

export function dock(o: DockOptions) {
  const { live } = o;
  const apps = live ? [...o.apps].sort((a, b) => live.order.indexOf(a.key) - live.order.indexOf(b.key)) : o.apps;
  const lifted = live ? o.apps.find((a) => a.key === live.key) : undefined;
  const dot = (open: boolean) => (open ? html`<i class="mana-dock-dot" aria-hidden="true"></i>` : nothing);
  const item = (a: DockApp, pinned: boolean) => html`<button type="button" class="mana-dock-item ${live?.key === a.key ? "is-gap" : ""} ${pinned ? o.dropClass(a.key) : ""}"
    data-app=${a.key} data-nav-item=${pinned ? a.key : nothing} aria-label=${a.label} aria-description=${o.isOpen(a.key) ? "Open" : nothing}
    @pointerdown=${pinned ? (e: PointerEvent) => o.onPress(e, a.key) : nothing}
    @click=${() => o.onClick(a.key)} @contextmenu=${(e: MouseEvent) => o.onMenu(e, a.key)}>${dot(o.isOpen(a.key))}${appTile(a.key, a.icon)}</button>`;
  const count = apps.length + o.others.length + o.links.length + (o.chat ? 1 : 0) + 1;
  const chat = o.chat ? html`<button type="button" class="mana-dock-item" data-app=${CHAT} aria-label=${o.chat.label} @click=${o.onChat}>
      ${dot(o.chat.open)}<span class="mana-tile is-art is-owl"><img src=${import.meta.env.BASE_URL + "office-avatars/mana-owl.webp"} alt="" draggable="false" /></span>
      ${o.chat.unread ? html`<i class="mana-dock-badge" role="status" aria-label="New reply"></i>` : nothing}</button>` : nothing;
  return html`<nav class="mana-dock ${o.pinning ? "is-pin-target" : ""}" aria-label="Dock" style=${`--dock-count:${count}`} ?data-still=${!!live || o.pinning}
      @pointermove=${(e: PointerEvent) => growDock(e, o.grow, o.moveTip)} @pointerleave=${shrinkDock} @contextmenu=${o.onDockMenu}
      @pointerover=${o.showTip} @pointerout=${o.leaveTip} @focusin=${o.showTip} @focusout=${o.leaveTip} @pointerdown=${o.hideTip} @click=${o.hideTip}>
      ${SITE ? nothing : chat}
      ${repeat(apps, (a) => a.key, (a) => item(a, true))}
      ${o.links.map((l) => html`<a class="mana-dock-item" href=${l.href} target="_blank" rel="noopener" aria-label=${l.label}>${appTile(l.key, l.icon)}</a>`)}
      ${SITE ? chat : nothing}
      <i class="mana-dock-rule" aria-hidden="true"></i>
      ${repeat(o.others, (a) => a.key, (a) => item(a, false))}
      <button type="button" class="mana-dock-item" data-app="tools" data-app-list aria-label="Apps" aria-haspopup="dialog" aria-expanded=${o.listOpen} @click=${o.onList}>
        <span class="mana-tile is-list"><sc-icon name="lucide-layout-grid"></sc-icon></span></button>
    </nav>
    ${lifted ? html`<div class="mana-dock-lifted" aria-hidden="true" style=${`left:${live!.x}px;top:${live!.y}px;width:${live!.w}px;height:${live!.h}px`}>${appTile(lifted.key, lifted.icon)}</div>` : nothing}`;
}
