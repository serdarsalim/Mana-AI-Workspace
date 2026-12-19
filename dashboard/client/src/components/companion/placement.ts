// Where the companion sits. Pure geometry, so it's tested without a browser.
//
//   home      the bottom-right corner, moved up past any input it would
//             cover (the chat composer on a phone, a pane's add-row field)
//   spot      wherever he dragged it, kept per device as a fraction of the
//             room it can move in, and stepped off any input it would cover
//   inputs    fields he types a line into; a writing surface (the notes
//             editor, a long draft) isn't one, so it can sit on the text
//   near row  when it points, or visits a row it just changed: beside the
//             row on a wide screen, otherwise just below it (or above, near
//             the bottom), never over it
//   bubble    above the avatar when there's room, aligned with it on the
//             side of the screen it's on, as wide as fits at 375 px

export interface Rect { left: number; top: number; right: number; bottom: number }
export interface Viewport {
  width: number;
  height: number;
  /** Pixels hidden at the bottom: the on-screen keyboard (visualViewport). */
  insetBottom?: number;
}
export interface Point { x: number; y: number }

export const AVATAR = 100;
/** On a phone it's smaller: 112 px was about 30% of a 375 px screen. Both sizes were cut 10% on 2026-10-25. */
export const AVATAR_PHONE = 76;
export const PHONE_PX = 600;
export const MARGIN = 12;
const GAP = 8;

export const rectOf = (p: Point, w: number, h: number): Rect => ({ left: p.x, top: p.y, right: p.x + w, bottom: p.y + h });

export function intersects(a: Rect, b: Rect, pad = 0): boolean {
  return a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
}

/** Taller than this, a text field is a page he writes on, not an input it
 * must keep clear of. Stepping off the notes editor shoved it to the bottom
 * edge, wherever he dropped it. */
export const INPUT_MAX_H = 2 * AVATAR;
export const isInput = (r: Rect): boolean => r.bottom - r.top <= INPUT_MAX_H;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The avatar's size for this screen. */
export function avatarSize(vp: Viewport): number {
  return vp.width < PHONE_PX ? AVATAR_PHONE : AVATAR;
}
const bottomEdge = (vp: Viewport) => vp.height - (vp.insetBottom ?? 0);

/** The avatar's resting place: bottom right, above any input it would cover. */
export function homePosition(vp: Viewport, obstacles: Rect[], size = AVATAR): Point {
  const x = vp.width - MARGIN - size;
  let y = bottomEdge(vp) - MARGIN - size;
  for (let i = 0; i < 8; i++) {
    const hit = obstacles.find(o => intersects(rectOf({ x, y }, size, size), o, GAP));
    if (!hit) break;
    y = hit.top - GAP - size;
  }
  return { x, y: clamp(y, MARGIN, bottomEdge(vp) - MARGIN - size) };
}

/** Inside the visible area, for a drag. */
export function clampToView(p: Point, vp: Viewport, size = AVATAR): Point {
  return clampBox(p, vp, { width: size, height: size });
}

/** A box of any size inside the visible area: the bubble while it's dragged. */
export function clampBox(p: Point, vp: Viewport, box: { width: number; height: number }): Point {
  return { x: clamp(p.x, MARGIN, vp.width - MARGIN - box.width), y: clamp(p.y, MARGIN, bottomEdge(vp) - MARGIN - box.height) };
}

/** A spot he dragged it to, as a fraction of the room it can move in, so it
 * keeps its place in a resized window or on a rotated phone. */
export interface Spot { xr: number; yr: number }

const room = (vp: Viewport, size: number) => ({ w: Math.max(0, vp.width - 2 * MARGIN - size), h: Math.max(0, bottomEdge(vp) - 2 * MARGIN - size) });

export function toSpot(p: Point, vp: Viewport, size = AVATAR): Spot {
  const { w, h } = room(vp, size);
  return { xr: w ? clamp((p.x - MARGIN) / w, 0, 1) : 1, yr: h ? clamp((p.y - MARGIN) / h, 0, 1) : 1 };
}

export function fromSpot(s: Spot, vp: Viewport, size = AVATAR): Point {
  const { w, h } = room(vp, size);
  return { x: Math.round(MARGIN + clamp(s.xr, 0, 1) * w), y: Math.round(MARGIN + clamp(s.yr, 0, 1) * h) };
}

/** Dropped this close to home, it goes home, and follows home's rules again. */
export const SNAP_HOME = 32;
export function nearHome(p: Point, home: Point): boolean {
  return Math.hypot(p.x - home.x, p.y - home.y) <= SNAP_HOME;
}

/** Off any input it would cover: up past it, or below it when there's no room above. */
export function stepAside(p: Point, vp: Viewport, obstacles: Rect[], size = AVATAR): Point {
  let { x, y } = clampToView(p, vp, size);
  for (let i = 0; i < 8; i++) {
    const hit = obstacles.find(o => intersects(rectOf({ x, y }, size, size), o, GAP));
    if (!hit) break;
    const up = hit.top - GAP - size;
    y = up >= MARGIN ? up : hit.bottom + GAP;
  }
  return clampToView({ x, y }, vp, size);
}

/** Beside a row it's pointing at, without covering it. */
export function nearRow(row: Rect, vp: Viewport, size = AVATAR): Point & { side: "right" | "below" | "above" } {
  const midY = (row.top + row.bottom) / 2 - size / 2;
  if (vp.width - row.right >= size + 2 * GAP) {
    return { x: row.right + GAP, y: clamp(midY, MARGIN, bottomEdge(vp) - MARGIN - size), side: "right" };
  }
  const x = clamp(row.right - size - GAP, MARGIN, vp.width - MARGIN - size);
  if (row.bottom + GAP + size <= bottomEdge(vp) - MARGIN) return { x, y: row.bottom + GAP, side: "below" };
  return { x, y: Math.max(MARGIN, row.top - GAP - size), side: "above" };
}

export function bubbleWidth(vp: Viewport): number {
  return Math.min(340, vp.width - 2 * MARGIN);
}

/** The bubble, aligned with the avatar on the side of the screen it's on
 * (right-aligned on the right half, left-aligned on the left): above it if it
 * fits, else below. `avoid` is a row it must not cover (when pointing). */
export function bubblePosition(avatar: Point, vp: Viewport, bubble: { width: number; height: number }, avoid?: Rect, size = AVATAR): Point {
  const leftHalf = avatar.x + size / 2 < vp.width / 2;
  const x = clamp(leftHalf ? avatar.x : avatar.x + size - bubble.width, MARGIN, vp.width - MARGIN - bubble.width);
  const above = avatar.y - GAP - bubble.height;
  const below = avatar.y + size + GAP;
  const fitsAbove = above >= MARGIN;
  const fitsBelow = below + bubble.height <= bottomEdge(vp) - MARGIN;
  const candidates = [fitsAbove ? above : null, fitsBelow ? below : null].filter((y): y is number => y !== null);
  const clear = candidates.find(y => !avoid || !intersects(rectOf({ x, y }, bubble.width, bubble.height), avoid, 4));
  const y = clear ?? candidates[0] ?? clamp(above, MARGIN, bottomEdge(vp) - MARGIN - bubble.height);
  return { x, y };
}

/** Mana's row keys (data-row-key on goal-row, key-result-row, commit-row and the Parked list). */
export function rowKey(ref: { kind: "goal" | "kr" | "commitment" | "idea"; id: number }): string {
  return `${ref.kind === "commitment" ? "commit" : ref.kind}:${ref.id}`;
}
