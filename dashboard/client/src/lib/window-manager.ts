// The desktop's windows: which apps are open, where each window sits and which is in front. Only state and geometry, no
// page elements, so all of it runs in window-manager.test.ts. lib/desktop.ts keeps it, components/desktop draws it.
//
// One window per app. `wins` stays in the order the apps were opened and is never sorted: moving an element in the page
// reloads what is inside it (the office's 3D room, a scroll position). Who covers whom is `stack`, back to front.

export interface Size { w: number; h: number }
export interface Rect extends Size { x: number; y: number }
/** Which edges a resize handle moves. */
export type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
/** A place a window fills instead of floating: everything, a half or a quarter. */
export type Zone = "fill" | "left" | "right" | "nw" | "ne" | "sw" | "se";
const ZONES: ReadonlySet<string> = new Set<Zone>(["fill", "left", "right", "nw", "ne", "sw", "se"]);

export interface Win {
  id: string;
  /** Where it floats. Kept while it fills a zone, so it can go back. */
  rect: Rect;
  /** The room there was when it was put there (see shownRect). */
  room: Size;
  zone: Zone | null;
  /** Minimized into the Dock. */
  min: boolean;
  /** The address it was last on: a project, a note, a week. */
  href: string | null;
}
type Place = Pick<Win, "rect" | "room" | "zone">;
export interface Desk {
  wins: Win[];
  stack: string[];
  /** Where closed windows were, so an app opens again where it was left. */
  last: Record<string, Place>;
}

/** How an app's window opens the first time. */
export interface Opening {
  size: Size;
  min?: Size;
  /** Where it goes when it isn't placed relative to the window in front. */
  corner?: "ne" | "se";
  /** Windows with a corner of their own: a new one doesn't step down from them. */
  aside?: ReadonlySet<string>;
}

/** The space around a window that fills a zone, and between two of them. */
export const GAP = 8;
/** The title bar: what always stays within reach. */
export const TITLE_H = 36;
export const MIN_SIZE: Size = { w: 360, h: 260 };
/** How much of a window stays on screen sideways, so it can be pulled back. */
const REACH = 120;
/** How far a new window steps down and right from the one in front. */
const STEP = 28;
/** How close to the screen's edge the pointer snaps a window. */
const EDGE = 6;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export const emptyDesk = (): Desk => ({ wins: [], stack: [], last: {} });
export const findWin = (d: Desk, id: string): Win | undefined => d.wins.find((w) => w.id === id);

/** The window in front: the one that hears the keyboard. */
export function frontId(d: Desk): string | null {
  for (let i = d.stack.length - 1; i >= 0; i--) if (!findWin(d, d.stack[i]!)?.min) return d.stack[i]!;
  return null;
}

// ── Geometry ─────────────────────────────────────────────────────────────────

/** Where a zone is. `area` is the screen right of the Dock and under the top bar. */
export function zoneRect(zone: Zone, area: Rect): Rect {
  const full = { x: area.x, y: area.y + GAP, w: area.w - GAP, h: area.h - 2 * GAP };
  if (zone === "fill") return full;
  const w = Math.floor((full.w - GAP) / 2), h = Math.floor((full.h - GAP) / 2);
  const east = zone === "right" || zone === "ne" || zone === "se";
  const tall = zone === "left" || zone === "right";
  const south = zone === "sw" || zone === "se";
  return {
    x: east ? full.x + full.w - w : full.x,
    y: south ? full.y + full.h - h : full.y,
    w,
    h: tall ? full.h : h,
  };
}

/** Keep the title bar within reach: never under the top bar, never off the bottom or the sides. */
function reachable(r: Rect, area: Rect): Rect {
  return {
    ...r,
    x: Math.round(clamp(r.x, area.x + REACH - r.w, area.x + area.w - REACH)),
    y: Math.round(clamp(r.y, area.y, area.y + area.h - TITLE_H)),
  };
}

/** Where a window is drawn now. Its own rect is never rewritten when the screen shrinks (a browser window made smaller, a
 *  monitor unplugged): it is fitted here, and goes back by itself when there is room again. */
export function shownRect(win: Place, area: Rect, min: Size = MIN_SIZE): Rect {
  if (win.zone) return zoneRect(win.zone, area);
  const w = Math.min(Math.max(win.rect.w, min.w), area.w), h = Math.min(Math.max(win.rect.h, min.h), area.h);
  const r = { ...win.rect, w, h };
  // It was whole on the bigger screen: keep it whole. One he pushed half off stays half off.
  const right = area.x + win.room.w, bottom = area.y + win.room.h;
  const wasWhole = win.rect.x >= area.x && win.rect.x + win.rect.w <= right && win.rect.y + win.rect.h <= bottom;
  if (wasWhole) {
    r.x = clamp(r.x, area.x, area.x + area.w - w);
    r.y = clamp(r.y, area.y, area.y + area.h - h);
  }
  return reachable(r, area);
}

/** Its own size, in the middle of the screen. */
export function centerRect(win: Win, area: Rect, min: Size = MIN_SIZE): Rect {
  const { w, h } = shownRect({ ...win, zone: null }, area, min);
  return { x: Math.round(area.x + (area.w - w) / 2), y: Math.round(area.y + (area.h - h) / 2), w, h };
}

/** The window after its title bar was dragged by (dx, dy). */
export const moveRect = (start: Rect, dx: number, dy: number, area: Rect): Rect =>
  reachable({ ...start, x: start.x + dx, y: start.y + dy }, area);

/** The window after one edge or corner was dragged by (dx, dy). The other edges stay where they were. */
export function resizeRect(start: Rect, edge: Edge, dx: number, dy: number, area: Rect, min: Size = MIN_SIZE): Rect {
  let left = start.x, top = start.y, right = start.x + start.w, bottom = start.y + start.h;
  if (edge.includes("w")) left = clamp(left + dx, Math.min(area.x, start.x), right - min.w);
  if (edge.includes("e")) right = clamp(right + dx, left + min.w, Math.max(area.x + area.w, right));
  if (edge.includes("n")) top = clamp(top + dy, area.y, bottom - min.h);
  if (edge.includes("s")) bottom = clamp(bottom + dy, top + min.h, Math.max(area.y + area.h, bottom));
  return { x: Math.round(left), y: Math.round(top), w: Math.round(right - left), h: Math.round(bottom - top) };
}

/** The zone a dragged window falls into with the pointer here: the top edge fills the screen, a side is a half, a side's
 *  end a quarter. Null in the open. */
export function zoneAt(x: number, y: number, area: Rect): Zone | null {
  const right = area.x + area.w;
  // The Dock is on the left, so "at the left edge" is the pointer well into it.
  const side = x <= area.x / 2 ? "w" : x >= right - EDGE ? "e" : null;
  if (side) {
    const at = (y - area.y) / area.h;
    if (at < 0.15) return side === "w" ? "nw" : "ne";
    if (at > 0.85) return side === "w" ? "sw" : "se";
    return side === "w" ? "left" : "right";
  }
  return y < area.y ? "fill" : null;
}

/** A window pulled out of its zone by the title bar: its floating size again, with the pointer at the same spot along the
 *  title bar. */
export function liftRect(win: Win, area: Rect, pointerX: number, min: Size = MIN_SIZE): Rect {
  const from = shownRect(win, area, min), float = shownRect({ ...win, zone: null }, area, min);
  const along = from.w ? (pointerX - from.x) / from.w : 0.5;
  return reachable({ x: pointerX - along * float.w, y: from.y, w: float.w, h: float.h }, area);
}

// A new window: a step down and right from the one in front, so that one's title bar stays in view; else in the middle, a
// little high. Apps with a corner of their own (the chat, notifications) go there.
function placeNew(d: Desk, area: Rect, o: Opening): Rect {
  const min = o.min ?? MIN_SIZE;
  const w = Math.min(Math.max(o.size.w, min.w), area.w - 3 * GAP), h = Math.min(Math.max(o.size.h, min.h), area.h - 2 * GAP);
  const right = area.x + area.w - GAP, bottom = area.y + area.h - GAP;
  if (o.corner) return { x: right - w, y: o.corner === "ne" ? area.y + GAP : bottom - h, w, h };
  const front = d.stack.map((id) => findWin(d, id)).filter((v): v is Win => !!v && !v.min && !v.zone && !o.aside?.has(v.id)).at(-1);
  let x = Math.round(area.x + (area.w - w) / 2), y = Math.round(area.y + Math.max(GAP, (area.h - h) * 0.4));
  if (front) { x = front.rect.x + STEP; y = front.rect.y + STEP; }
  const taken = (): boolean => d.wins.some((v) => !v.min && !v.zone && Math.abs(v.rect.x - x) < STEP / 2 && Math.abs(v.rect.y - y) < STEP / 2);
  for (let i = 0; i < 12 && (x + w > right || y + h > bottom || taken()); i++) {
    if (x + w > right || y + h > bottom) {
      // No room for another step: start again at the top, further along.
      x = Math.min(area.x + GAP + i * STEP, Math.max(area.x, right - w));
      y = area.y + GAP;
      if (!taken()) break;
    }
    x = Math.min(x + STEP, Math.max(area.x, right - w));
    y = Math.min(y + STEP, Math.max(area.y, bottom - h));
  }
  return { x, y, w, h };
}

// ── What he does with them ───────────────────────────────────────────────────

const change = (d: Desk, id: string, part: Partial<Win>): Desk =>
  ({ ...d, wins: d.wins.map((w) => (w.id === id ? { ...w, ...part } : w)) });

/** Bring an open window to the front, out of the Dock if it was minimized. */
export function raise(d: Desk, id: string): Desk {
  const win = findWin(d, id);
  if (!win) return d;
  if (!win.min && d.stack.at(-1) === id) return d;
  const next = { ...d, stack: [...d.stack.filter((s) => s !== id), id] };
  return win.min ? change(next, id, { min: false }) : next;
}

/** Open an app, or bring its window forward when it's open. A closed one comes back where it was. */
export function openWin(d: Desk, id: string, area: Rect, o: Opening, href: string | null = null): Desk {
  if (findWin(d, id)) return raise(href == null ? d : change(d, id, { href }), id);
  const place = d.last[id] ?? { rect: placeNew(d, area, o), room: { w: area.w, h: area.h }, zone: null };
  return { ...d, wins: [...d.wins, { id, ...place, min: false, href }], stack: [...d.stack, id] };
}

export function closeWin(d: Desk, id: string): Desk {
  const win = findWin(d, id);
  if (!win) return d;
  return {
    wins: d.wins.filter((w) => w.id !== id),
    stack: d.stack.filter((s) => s !== id),
    last: { ...d.last, [id]: { rect: win.rect, room: win.room, zone: win.zone } },
  };
}

export const minimizeWin = (d: Desk, id: string): Desk => (findWin(d, id)?.min === false ? change(d, id, { min: true }) : d);
export const setHref = (d: Desk, id: string, href: string): Desk => (findWin(d, id) && findWin(d, id)!.href !== href ? change(d, id, { href }) : d);
/** He moved or resized it: it floats there from now on. */
export const placeWin = (d: Desk, id: string, rect: Rect, area: Rect): Desk =>
  change(d, id, { rect, room: { w: area.w, h: area.h }, zone: null });
export const setZone = (d: Desk, id: string, zone: Zone | null): Desk => change(d, id, { zone });
/** The green button: fill the screen, or go back. */
export const toggleFill = (d: Desk, id: string): Desk => setZone(d, id, findWin(d, id)?.zone ? null : "fill");

/** The windows nobody can see: minimized, or wholly behind another. They can rest. */
export function hiddenIds(d: Desk, area: Rect, minOf: (id: string) => Size = () => MIN_SIZE): Set<string> {
  const hidden = new Set<string>(), above: Rect[] = [];
  for (let i = d.stack.length - 1; i >= 0; i--) {
    const win = findWin(d, d.stack[i]!);
    if (!win) continue;
    if (win.min) { hidden.add(win.id); continue; }
    const r = shownRect(win, area, minOf(win.id));
    if (above.some((a) => a.x <= r.x && a.y <= r.y && a.x + a.w >= r.x + r.w && a.y + a.h >= r.y + r.h)) hidden.add(win.id);
    above.push(r);
  }
  return hidden;
}

// ── Kept between visits ──────────────────────────────────────────────────────

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
function readPlace(v: unknown): Place | null {
  const p = v as Partial<Win> | null, r = p?.rect, room = p?.room;
  if (!r || !room || ![r.x, r.y, r.w, r.h, room.w, room.h].every(num) || r.w <= 0 || r.h <= 0) return null;
  return { rect: { x: r.x, y: r.y, w: r.w, h: r.h }, room: { w: room.w, h: room.h }, zone: ZONES.has(String(p?.zone)) ? p!.zone! : null };
}

/** Read what was saved. Anything malformed is left out rather than trusted. */
export function parseDesk(raw: string | null): Desk {
  const d = emptyDesk();
  let v: Partial<Record<keyof Desk, unknown>> | null;
  try { v = JSON.parse(raw || "null") as Partial<Record<keyof Desk, unknown>> | null; } catch { return d; }
  if (!v || typeof v !== "object") return d;
  for (const w of Array.isArray(v.wins) ? (v.wins as Array<Partial<Win> | null>) : []) {
    const place = readPlace(w);
    if (!place || typeof w?.id !== "string" || !w.id || findWin(d, w.id)) continue;
    d.wins.push({ id: w.id, ...place, min: w.min === true, href: typeof w.href === "string" ? w.href : null });
  }
  const order = (Array.isArray(v.stack) ? v.stack : []).filter((s): s is string => typeof s === "string");
  // Every open window is in the stack exactly once, whatever was saved.
  d.stack = [...new Set([...d.wins.map((w) => w.id).filter((id) => !order.includes(id)), ...order.filter((id) => findWin(d, id))])];
  for (const [id, p] of Object.entries((v.last ?? {}) as Record<string, unknown>)) {
    const place = readPlace(p);
    if (place) d.last[id] = place;
  }
  return d;
}
