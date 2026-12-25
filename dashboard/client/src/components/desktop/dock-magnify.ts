// The Dock's icons grow under the pointer, and the ones beside them a little, as on a Mac. The icons really get larger
// (not scaled as pictures), so they stay sharp, and the Dock's glass grows with them. The spot under the pointer never
// moves: what he points at is what he gets.

const REACH = 2.6;    // how many icons away it still shows
const PAD = 6, GAP = 8, RULE = 9; // the Dock's own padding, what an icon has around it, the line with its margins (desktop.css)
const EASE_MS = 130;

export interface Grown { sizes: number[]; top: number }

/** How large each part of the Dock is with the pointer at `y`, and where the Dock then starts. `parts` is top to bottom,
 *  true for an icon and false for the line; `base` is where the Dock starts at rest; `more` is what the icon right under
 *  the pointer gains, .2 for a fifth. */
export function grown(parts: readonly boolean[], tile: number, base: number, y: number, more: number): Grown {
  const sizes: number[] = [];
  let at = base + PAD, under = Math.min(Math.max(y - base, 0), PAD), over = under;
  for (const icon of parts) {
    const rest = icon ? tile + GAP : RULE;
    const away = Math.abs(y - (at + rest / 2)) / ((tile + GAP) * REACH);
    const size = icon && away < 1 ? tile * (1 + more * Math.cos((away * Math.PI) / 2) ** 2) : tile;
    const now = icon ? size + GAP : RULE, into = Math.min(Math.max((y - at) / rest, 0), 1);
    sizes.push(icon ? size / tile : 1);
    under += rest * into;
    over += now * into;
    at += rest;
  }
  return { sizes, top: base + under - over };
}

let nav: HTMLElement | null = null, y = 0, g = 0, largest = 1, inside = false, frame = 0, last = 0, tile = 0, after: (() => void) | undefined;

const icons = (el: HTMLElement): HTMLElement[] => [...el.children] as HTMLElement[];

function rest(): void {
  cancelAnimationFrame(frame);
  frame = 0; g = 0; inside = false;
  if (nav) { for (const el of icons(nav)) el.style.removeProperty("--m"); nav.style.removeProperty("--shift"); }
  nav = null;
}

function draw(now: number): void {
  frame = 0;
  if (!nav?.isConnected || nav.dataset.still !== undefined) { rest(); return; }
  const step = Math.min(now - last, 40) / EASE_MS;
  last = now;
  g = inside ? Math.min(1, g + step) : Math.max(0, g - step);
  if (!g && !inside) { rest(); after?.(); return; }
  const els = icons(nav), parts = els.map((el) => !el.classList.contains("mana-dock-rule"));
  const total = parts.reduce((sum, icon) => sum + (icon ? tile + GAP : RULE), PAD * 2);
  // The Dock is centered in what the top bar leaves (desktop.css).
  const middle = (innerHeight + parseFloat(getComputedStyle(nav).getPropertyValue("--desk-top") || "0")) / 2, base = middle - total / 2;
  const { sizes, top } = grown(parts, tile, base, y, (largest - 1) * g * g * (3 - 2 * g));
  els.forEach((el, i) => { if (parts[i]) el.style.setProperty("--m", sizes[i]!.toFixed(4)); });
  const height = parts.reduce((sum, icon, i) => sum + (icon ? tile * sizes[i]! + GAP : RULE), PAD * 2);
  nav.style.setProperty("--shift", `${(top - (middle - height / 2)).toFixed(2)}px`);
  after?.();
  if (inside ? g < 1 : g > 0) frame = requestAnimationFrame(draw);
}

/** The pointer is on the Dock. `size` is how large the icon under it gets, 1 for no change (lib/desktop.ts); `moved` runs after each change, for what sits beside an icon. */
export function growDock(e: PointerEvent, size: number, moved: () => void): void {
  const el = e.currentTarget as HTMLElement;
  if (size <= 1 || e.pointerType !== "mouse" || el.dataset.still !== undefined || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (nav !== el) { rest(); nav = el; }
  if (!g) { tile = el.querySelector(".mana-tile")?.getBoundingClientRect().height ?? 0; last = performance.now(); }
  if (!tile) return;
  y = e.clientY; inside = true; largest = size; after = moved;
  if (!frame) frame = requestAnimationFrame(draw);
}
export function shrinkDock(): void {
  inside = false;
  last = performance.now();
  if (nav && !frame) frame = requestAnimationFrame(draw);
}
/** At rest at once: dragging an icon measures where the others are. */
export const settleDock = rest;
