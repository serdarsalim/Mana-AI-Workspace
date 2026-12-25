// Drag to reorder like a phone's home screen: the item rides under the pointer
// as a lifted copy, and the others slide aside as it passes over them, so the
// new order shows while you drag. Used by the sidebar and the Tools grid.
//
// The host renders its items in `state.order` while a drag is on, hides the
// dragged item's own slot (it stays as the gap), and draws the lifted copy at
// `state.x`/`state.y` with `state.w`/`state.h`. Call `flipFrom()` before an
// update and play the returned function after it, so the items slide.

export interface LiveDragState {
  key: string;
  order: string[];
  /** Where the lifted copy's top-left corner goes, in viewport pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LiveDragOptions {
  /** The press that started it (pointerdown), for the grab point. */
  start: PointerEvent;
  key: string;
  order: string[];
  /** The dragged item's element, for its size and the grab offset. */
  itemEl: HTMLElement;
  /** Every item element, each with its key in `keyOf`. */
  items: () => Iterable<HTMLElement>;
  keyOf: (el: HTMLElement) => string | undefined;
  /** "insert" (a list): the others shift along to make room. "swap" (a grid
   *  with free spots): the item trades places with what it is over, empty
   *  spots included. */
  mode?: "insert" | "swap";
  /** Swap mode: which keys are empty spots. A drop that misses every spot goes
   *  to the nearest empty one. */
  isEmpty?: (key: string) => boolean;
  /** Whether `key` may take `over`'s place (the sidebar keeps its groups). */
  canSwap?: (key: string, over: string) => boolean;
  onChange: (state: LiveDragState | null) => void;
  onDrop: (order: string[]) => void;
  /** Whether the pointer is over a drop target outside this list (the Tools
   *  grid for a sidebar item, the sidebar for a Tools icon). Asked on every
   *  move, so the host can also light that target up. While it says yes the
   *  list shows its starting order; a release there calls `onDropElsewhere`
   *  instead of `onDrop`. */
  elsewhere?: (x: number, y: number) => boolean;
  onDropElsewhere?: (x: number, y: number) => void;
  /** Swap mode: how far the grid has scrolled since the drag began (the Tools
   *  screens flip sideways under a held app), so the spots noted at the start
   *  still line up with the pointer. */
  scrolled?: () => { x: number; y: number };
}

/** Start a drag. Returns a function that cancels it without saving. */
export function startLiveDrag(o: LiveDragOptions): () => void {
  const rect = o.itemEl.getBoundingClientRect();
  const grabX = o.start.clientX - rect.left, grabY = o.start.clientY - rect.top;
  const original = o.order.join("\n");
  let order = [...o.order];
  const state = (x: number, y: number): LiveDragState => ({ key: o.key, order, x: x - grabX, y: y - grabY, w: rect.width, h: rect.height });
  const userSelect = document.body.style.userSelect;
  document.body.style.userSelect = "none";

  // Swap mode: the grid's spots stay put while their contents trade places,
  // so where each spot is gets noted once, as the drag begins.
  const spots = o.mode === "swap" ? [...o.items()].map((el, i) => ({ i, key: o.keyOf(el), r: el.getBoundingClientRect() })) : [];
  const swapTo = (px: number, py: number): string[] => {
    const off = o.scrolled?.() ?? { x: 0, y: 0 };
    const x = px + off.x, y = py + off.y;
    const inside = (r: DOMRect) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    const dist = (r: DOMRect) => Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2));
    let spot = spots.find((s) => inside(s.r));
    if (!spot) {
      // Between spots or off the grid: the nearest empty spot (its own counts).
      const free = spots.filter((s) => s.key === o.key || (s.key && o.isEmpty?.(s.key)));
      spot = free.sort((a, b) => dist(a.r) - dist(b.r))[0];
    }
    if (!spot?.key || spot.key === o.key) return [...o.order];
    const next = [...o.order], from = next.indexOf(o.key), at = next.indexOf(spot.key);
    next[from] = spot.key; next[at] = o.key;
    return next;
  };

  const move = (e: PointerEvent) => {
    if (e.pointerId !== o.start.pointerId) return;
    e.preventDefault();
    if (o.elsewhere?.(e.clientX, e.clientY)) { order = [...o.order]; o.onChange(state(e.clientX, e.clientY)); return; }
    if (o.mode === "swap") { order = swapTo(e.clientX, e.clientY); o.onChange(state(e.clientX, e.clientY)); return; }
    for (const el of o.items()) {
      const over = o.keyOf(el);
      if (!over) continue;
      // Still sliding to its place: it would swap back under a pointer that hasn't moved on.
      if (over === o.key || el.getAnimations().length) continue;
      const r = el.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) continue;
      if (o.canSwap && !o.canSwap(o.key, over)) break;
      const next = order.filter((k) => k !== o.key);
      next.splice(order.indexOf(over), 0, o.key);
      order = next;
      break;
    }
    o.onChange(state(e.clientX, e.clientY));
  };
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("keydown", key);
    document.body.style.userSelect = userSelect;
    o.onChange(null);
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== o.start.pointerId) return;
    const out = o.elsewhere?.(e.clientX, e.clientY);   // before stop(), which clears the host's highlight
    stop();
    if (out) { o.onDropElsewhere?.(e.clientX, e.clientY); return; }
    if (order.join("\n") !== original) o.onDrop(order);
  };
  const cancel = () => stop();
  const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); stop(); } };
  window.addEventListener("pointermove", move, { passive: false });
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("keydown", key);
  o.onChange(state(o.start.clientX, o.start.clientY));
  return stop;
}

/** Note where each item is; the returned function slides them from there to
 *  wherever the next render put them. */
export function flipFrom(items: Iterable<HTMLElement>, keyOf: (el: HTMLElement) => string | undefined): (items: Iterable<HTMLElement>) => void {
  const before = new Map<string, DOMRect>();
  for (const el of items) { const k = keyOf(el); if (k) before.set(k, el.getBoundingClientRect()); }
  return (after) => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const el of after) {
      const k = keyOf(el), was = k ? before.get(k) : undefined;
      if (!was) continue;
      const now = el.getBoundingClientRect();
      const dx = was.left - now.left, dy = was.top - now.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 180, easing: "cubic-bezier(.2, .8, .2, 1)" });
    }
  };
}
