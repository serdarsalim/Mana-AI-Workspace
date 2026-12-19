// The desktop chat box: a window anchored to the bottom-right corner, like a
// messenger chat. It sits flush on the bottom edge (docked) until dragged up. It is minimized to a button, open as a floating window you
// can move and resize, or maximized over the tool area. Position is kept as
// distance from the right and bottom edges, so a resized browser window keeps
// the box in its corner.

export type ChatBoxMode = "min" | "open" | "max";
/** `w` is the whole box; with the chat list open it includes the list column. */
export interface ChatBox { mode: ChatBoxMode; right: number; bottom: number; w: number; h: number; list?: boolean }
/** Which edges a resize handle moves: any mix of n, s, e, w. */
export type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export const MARGIN = 12;
export const MIN_W = 320;
export const MIN_H = 360;
const DEFAULT_W = 400;
const DEFAULT_H = 600;
/** The chat list column on the box's left. */
export const LIST_W = 260;
const minW = (b: ChatBox): number => MIN_W + (b.list ? LIST_W : 0);
/** Let go this close to the bottom edge and the box docks onto it. */
const DOCK_SNAP = 16;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

// A window not laid out yet (vh 0) gets the full default; fitBox trims it later.
export function defaultBox(vh: number, mode: ChatBoxMode = "open"): ChatBox {
  return { mode, right: 24, bottom: 0, w: DEFAULT_W, h: vh < MIN_H + 80 ? DEFAULT_H : Math.min(DEFAULT_H, vh - 80) };
}

/** Keep the box fully on screen and no smaller than the minimum size. */
export function fitBox(b: ChatBox, vw: number, vh: number): ChatBox {
  const w = clamp(b.w, Math.min(minW(b), vw - 2 * MARGIN), vw - 2 * MARGIN);
  const h = clamp(b.h, Math.min(MIN_H, vh - 2 * MARGIN), vh - 2 * MARGIN);
  return {
    ...b,
    w,
    h,
    right: clamp(b.right, MARGIN, vw - w - MARGIN),
    bottom: clamp(b.bottom, 0, vh - h - MARGIN),
  };
}

/** The box after its title bar was dragged by (dx, dy) from `start`. */
export function moveBox(start: ChatBox, dx: number, dy: number, vw: number, vh: number): ChatBox {
  const bottom = start.bottom - dy;
  return fitBox({ ...start, right: start.right - dx, bottom: bottom < DOCK_SNAP ? 0 : bottom }, vw, vh);
}

/** The box after the `edge` handle was dragged by (dx, dy) from `start`. The
 *  opposite edges stay where they were. */
export function resizeBox(start: ChatBox, edge: Edge, dx: number, dy: number, vw: number, vh: number): ChatBox {
  const s = fitBox(start, vw, vh);
  let left = vw - s.right - s.w;
  let top = vh - s.bottom - s.h;
  let right = vw - s.right;
  let bottom = vh - s.bottom;
  if (edge.includes("w")) left = clamp(left + dx, MARGIN, right - minW(s));
  if (edge.includes("e")) right = clamp(right + dx, left + minW(s), vw - MARGIN);
  if (edge.includes("n")) top = clamp(top + dy, MARGIN, bottom - MIN_H);
  if (edge.includes("s")) bottom = clamp(bottom + dy, top + MIN_H, vh);
  return fitBox({ ...s, w: right - left, h: bottom - top, right: vw - right, bottom: vh - bottom }, vw, vh);
}

/** Back to the default corner and size, keeping the list as it is. */
export function resetBox(b: ChatBox, vw: number, vh: number): ChatBox {
  const d = defaultBox(vh, b.mode);
  return fitBox({ ...d, list: b.list, w: d.w + (b.list ? LIST_W : 0) }, vw, vh);
}

/** Whether the box sits away from its default corner or size. */
export function isMoved(b: ChatBox, vw: number, vh: number): boolean {
  const r = resetBox(b, vw, vh);
  const f = fitBox(b, vw, vh);
  return f.right !== r.right || f.bottom !== r.bottom || f.w !== r.w || f.h !== r.h;
}

/** Show or hide the chat list. The box grows or shrinks on its left side by
 *  the list's width, so the chat itself keeps its size and its right edge. */
export function toggleList(b: ChatBox, vw: number, vh: number): ChatBox {
  const list = !b.list;
  return fitBox({ ...b, list, w: b.w + (list ? LIST_W : -LIST_W) }, vw, vh);
}

/** Read a saved box; anything malformed falls back to the default. */
export function parseBox(raw: string | null, vh: number, fallbackMode: ChatBoxMode): ChatBox {
  if (raw) {
    try {
      const v = JSON.parse(raw) as Partial<ChatBox>;
      const nums = [v.right, v.bottom, v.w, v.h];
      if ((v.mode === "min" || v.mode === "open" || v.mode === "max") && nums.every((n) => typeof n === "number" && Number.isFinite(n))) {
        return v as ChatBox;
      }
    } catch {}
  }
  return defaultBox(vh, fallbackMode);
}
