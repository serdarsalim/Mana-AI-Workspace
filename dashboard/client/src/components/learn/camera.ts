// What every look of a path shares: the camera over the island, the hands that move it, and him walking along the road.
import { along, type Layout } from "./layout";

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v)), mix = (a: number, b: number, t: number): number => a + (b - a) * t;

export interface Camera {
  x: number; y: number; z: number;
  /** The size of the canvas on the page. */
  readonly css: { w: number; h: number };
  step(dt: number): void;
  /** Something moves, or did a moment ago. */
  busy(now: number): boolean;
  /** The top left of the picture, in the island's own units. */
  corner(): [number, number];
  /** Where a point of the island is on the canvas. */
  place(x: number, y: number): { x: number; y: number; seen: boolean; zoom: number };
  view(what: string, jump?: boolean): void;
  cover(left: number, bottom: number, top?: number): void;
  resize(w: number, h: number): void;
  stop(): void;
}

/** me: where he stands, a tall path on a phone is shown around him. */
export function camera({ canvas, plan, still, me, tap }: { canvas: HTMLCanvasElement; plan: Omit<Layout, "far" | "road">; still: boolean; me: { x: number; y: number }; tap(place: string): void }): Camera {
  let tx = 0, ty = 0, tz = 1, what = "all", free = false, touched = -1e4;
  const css = { w: 1, h: 1 }, over = { l: 0, b: 0, t: 0 }, left = Math.min(...plan.blobs.map((b) => b[0] - b[2])) - 14, top = Math.min(...plan.blobs.map((b) => b[1] - b[3])) - 46;
  const all = { x: left, y: top, w: Math.max(...plan.blobs.map((b) => b[0] + b[2])) + 14 - left, h: Math.max(...plan.blobs.map((b) => b[1] + b[3])) + 26 - top };
  const room = () => ({ w: Math.max(120, css.w - over.l - 24), h: Math.max(120, css.h - over.b - over.t) });
  const fit = (r: { w: number; h: number }, most: number) => { const q = room(); return clamp(Math.min(q.w / r.w, q.h / r.h), .2, most); };
  /** The whole path: fits the window, or its width when the path is much taller than a phone. */
  const whole = () => { const q = room(), z = fit(all, 2.6), wide = clamp(q.w / all.w, .3, 1.5), tall = z < .62 && wide > z * 1.25; return { z: tall ? wide : z, tall }; };
  // what covers a side doesn't count as picture: the middle moves over
  const goal = (): [number, number] => [tx - over.l / cam.z / 2, ty + (over.b - over.t) / cam.z / 2];
  const aim = (jump = false) => {
    if (free && !jump) return;
    const c = plan.islets.find((i) => i.id === what), p = plan.spots.find((s) => s.id === what), q = room();
    if (p) { tz = clamp(Math.min(q.h / 150, q.w / 190), 1.7, 4.6); tx = p.x; ty = p.y - 20; }
    else if (c) { const r = { x: c.x - 6, y: c.y - 34, w: c.w + 12, h: c.h + 46 }; tz = fit(r, 3.4); tx = r.x + r.w / 2; ty = r.y + r.h / 2; }
    else { const { z, tall } = whole(); tz = z; tx = all.x + all.w / 2; ty = all.y + all.h / 2; if (tall) { const half = q.h / z / 2; ty = clamp(me.y - 10, all.y + half, all.y + all.h - half); } }
    if (jump) { cam.z = tz; [cam.x, cam.y] = goal(); }
  };
  const inside = () => {
    const q = room(), hw = q.w / cam.z / 2, hh = q.h / cam.z / 2, hold = (v: number, a: number, l: number, h: number) => l < 2 * h ? a + l / 2 : clamp(v, a + h, a + l - h);
    cam.x = hold(cam.x + over.l / cam.z / 2, all.x, all.w, hw) - over.l / cam.z / 2; cam.y = hold(cam.y - (over.b - over.t) / cam.z / 2, all.y, all.h, hh) + (over.b - over.t) / cam.z / 2;
  };
  const cam: Camera = {
    x: 0, y: 0, z: 1, css,
    step(dt) { if (!free) aim(); const k = 1 - Math.exp(-dt * (still ? 30 : 5.5)), [gx, gy] = goal(); cam.z = Math.exp(mix(Math.log(cam.z), Math.log(tz), k)); if (!free) { cam.x = mix(cam.x, gx, k); cam.y = mix(cam.y, gy, k); } },
    busy: (now) => now - touched < 500 || Math.abs(cam.z - tz) > .01 || !free && Math.hypot(cam.x - goal()[0], cam.y - goal()[1]) > 1,
    corner: () => [cam.x - css.w / cam.z / 2, cam.y - css.h / cam.z / 2],
    place(x, y) { const [a, b] = cam.corner(), sx = (x - a) * cam.z, sy = (y - b) * cam.z; return { x: sx, y: sy, seen: sx > -40 && sy > -40 && sx < css.w + 40 && sy < css.h + 60, zoom: cam.z }; },
    view(id, jump = false) { what = id; free = false; aim(jump || still); },
    cover(l, b, t = 0) { over.l = l; over.b = b; over.t = t; },
    resize(w, h) { const first = css.w === 1; css.w = w; css.h = h; if (first) aim(true); else if (free) inside(); },
    stop() { hands.abort(); },
  };

  // ── Hands on the island ──
  const hands = new AbortController(), on = <K extends keyof HTMLElementEventMap>(n: K, f: (e: HTMLElementEventMap[K]) => void, o: AddEventListenerOptions = {}) => canvas.addEventListener(n, f, { ...o, signal: hands.signal });
  const ptr = new Map<number, [number, number]>(); let pinch = 0, moved = 0;
  const toWorld = (sx: number, sy: number): [number, number] => { const [a, b] = cam.corner(); return [sx / cam.z + a, sy / cam.z + b]; };
  const zoomAt = (z: number, sx: number, sy: number) => { touched = performance.now(); const [wx, wy] = toWorld(sx, sy); free = true; cam.z = tz = clamp(z, whole().z * .92, 5.2); cam.x = wx - (sx - css.w / 2) / cam.z; cam.y = wy - (sy - css.h / 2) / cam.z; inside(); };
  const drag = (dx: number, dy: number) => { touched = performance.now(); free = true; cam.x += dx / cam.z; cam.y += dy / cam.z; tz = cam.z; inside(); };
  const hit = (sx: number, sy: number): string | null => { const [x, y] = toWorld(sx, sy); let best: string | null = null, bd = 1e9; for (const p of plan.spots) { const d = Math.hypot(x - p.x, (y - p.y + 22) * .9); if (d < Math.max(40, 26 / cam.z) && d < bd) { bd = d; best = p.id; } } return best; };
  canvas.style.touchAction = "none";
  on("pointerdown", (e) => { if (e.button > 0) return; ptr.set(e.pointerId, [e.offsetX, e.offsetY]); canvas.setPointerCapture(e.pointerId); moved = ptr.size > 1 ? 99 : 0; pinch = 0; });
  on("pointermove", (e) => {
    const p = ptr.get(e.pointerId); if (!p) { canvas.style.cursor = hit(e.offsetX, e.offsetY) ? "pointer" : ""; return; }
    const dx = e.offsetX - p[0], dy = e.offsetY - p[1]; ptr.set(e.pointerId, [e.offsetX, e.offsetY]); moved += Math.abs(dx) + Math.abs(dy);
    if (ptr.size === 2) { const [a, b] = [...ptr.values()] as [[number, number], [number, number]], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoomAt(cam.z * d / pinch, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); pinch = d; }
    else if (moved > 9) drag(-dx, -dy);
  });
  const up = (e: PointerEvent) => { const had = ptr.delete(e.pointerId); if (e.type === "pointerup" && had && moved < 10 && !ptr.size) { const id = hit(e.offsetX, e.offsetY); if (id) tap(id); } if (!ptr.size) pinch = 0; };
  on("pointerup", up); on("pointercancel", up);
  on("wheel", (e) => { e.preventDefault(); if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 60 && !e.deltaX) zoomAt(cam.z * Math.exp(-clamp(e.deltaY, -60, 60) * (e.ctrlKey ? .012 : .0035)), e.offsetX, e.offsetY); else drag(e.deltaX, e.deltaY); }, { passive: false });
  return cam;
}

export interface Walker {
  /** How far along the road he is, and where that is. dir: 0 towards us, 1 away, 2 left, 3 right. walk: null while he stands. */
  s: number; x: number; y: number; dir: number; walk: number | null;
  readonly going: boolean;
  step(dt: number): void;
  /** Along the road to a stop. False when another walk took over. */
  go(place: string): Promise<boolean>;
  /** There at once, unless he is on his way somewhere. */
  put(place: string): void;
}
export const facing = (dx: number, dy: number): number => Math.abs(dx) > Math.abs(dy) * 1.1 ? (dx < 0 ? 2 : 3) : dy < 0 ? 1 : 0;

export function walker(plan: Pick<Layout, "road" | "far" | "spots">, at: string, still: boolean): Walker {
  let trip: { to: number; v: number; done(ok: boolean): void } | null = null;
  const spotOf = (id: string) => plan.spots.find((s) => s.id === id), first = spotOf(at) ?? plan.spots[0]!;
  const stand = (p: Layout["spots"][number]) => { me.s = p.s; [me.x, me.y] = p.stand; me.walk = null; me.dir = 0; };
  const me: Walker = {
    s: 0, x: 0, y: 0, dir: 0, walk: null,
    get going() { return !!trip; },
    step(dt) {
      if (!trip) return;
      const left = trip.to - me.s, go = Math.min(Math.abs(left), trip.v * dt); me.s += Math.sign(left) * go;
      const p = along(plan, me.s); me.x = p.x; me.y = p.y; me.dir = left < 0 ? facing(-p.dx, -p.dy) : facing(p.dx, p.dy); me.walk = (me.walk ?? 0) + dt * 3.4 * (trip.v / 92) ** .7;
      if (Math.abs(left) - go < .5) { const { done } = trip; trip = null; me.walk = null; me.dir = 0; done(true); }
    },
    go(id) {
      const p = spotOf(id); trip?.done(false); trip = null; if (!p) return Promise.resolve(false);
      const d = Math.abs(p.s - me.s); if (d < 2 || still) { stand(p); return Promise.resolve(true); }
      return new Promise((done) => { trip = { to: p.s, v: clamp(d / 1.5, 95, 900), done }; });
    },
    put(id) { const p = spotOf(id); if (p && !trip) stand(p); },
  };
  stand(first);
  return me;
}
