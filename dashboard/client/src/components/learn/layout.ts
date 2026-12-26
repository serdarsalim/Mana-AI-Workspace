// Turns a path into places: an islet for every chapter, one road through all stops, bridges between the islets. Pure, and
// the same for the same path, so nothing about how a path looks is ever saved or drawn by hand. Every look draws from it.
import type { Kind, Land, Look } from "@shared/learn-path";
import type { IslandMap } from "./look";

export type XY = [number, number];
export interface Spot { id: string; kind: Kind; look?: Look; x: number; y: number; stand: XY; islet: number; /** how far along the road */ s: number }
export interface Islet { id: string; land: Land; x: number; y: number; w: number; h: number; from: number; to: number }
export interface Layout {
  w: number; h: number; seed: number; spots: Spot[]; islets: Islet[];
  road: XY[]; far: number[];
  /** Land, as soft ovals: middle and size. */
  blobs: [number, number, number, number][];
  /** The lighthouse at the end of the road. */
  beacon: XY;
}

// to the next stop, up or down to it, over the water to the next islet, to the next row (more on a phone, where the signs need it), sea around it all
const STEP = 78, RISE = 54, REACH = 172, ROW = 236, TALL = 300, EDGE = 150;
const LANDS: Land[] = ["meadow", "blossom", "pines", "orchard", "autumn", "harbour"];

export const seeded = (s: number) => (): number => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

/** A soft line through points, about one point every step units. */
export function smooth(p: XY[], step = 5): XY[] {
  const out: XY[] = [], n = p.length, at = (i: number) => p[Math.max(0, Math.min(n - 1, i))]!;
  for (let i = 0; i < n - 1; i++) {
    const a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2), k = Math.max(2, Math.round(Math.hypot(c[0] - b[0], c[1] - b[1]) / step));
    for (let j = 0; j < k; j++) { const t = j / k; out.push([0, 1].map((q) => .5 * (2 * b[q]! + (c[q]! - a[q]!) * t + (2 * a[q]! - 5 * b[q]! + 4 * c[q]! - d[q]!) * t * t + (3 * b[q]! - a[q]! - 3 * c[q]! + d[q]!) * t * t * t)) as XY); }
  }
  out.push(p[n - 1]!);
  return out;
}

/** How many islets fit in one row so that everything is as large as possible. */
function columns(widths: number[], aspect: number): number {
  let most = 0, cols = 1;
  for (let c = 1; c <= widths.length; c++) {
    const rows = Math.ceil(widths.length / c), w = Math.max(...Array.from({ length: rows }, (_, r) => widths.slice(r * c, r * c + c).reduce((a, b) => a + b + REACH, -REACH))) + 150, h = rows * ROW + 40, size = Math.min(aspect / w, 1 / h);
    if (size > most) { most = size; cols = c; }
  }
  return cols;
}

/** All that the shape of the window decides: the islets in a row, and the distance between rows. A phone gets one islet per row. */
export function rowsOf(map: IslandMap, aspect: number): { cols: number; deep: number } {
  return aspect < .8 ? { cols: 1, deep: TALL } : { cols: columns(map.islets.map((c) => (c.places.length - 1) * STEP), aspect), deep: ROW };
}

/** aspect: width over height of the window it is for. */
export function layOut(map: IslandMap, aspect: number): Layout {
  const rand = seeded(map.seed), { cols, deep } = rowsOf(map, aspect);
  const spots: Spot[] = [], via: XY[] = [], blobs: Layout["blobs"] = [], islets: Islet[] = [];
  let x = 0, y = 0;
  map.islets.forEach((c, i) => {
    const row = Math.floor(i / cols), d = row % 2 ? -1 : 1, first = i % cols === 0, last = i % cols === cols - 1, k = c.places.length;
    // high or low first: whoever comes from the row above arrives high, whoever leaves for the row below leaves low
    const phase = first && i ? 1 : last ? (k - 1) % 2 : rand() < .5 ? 1 : 0, y0 = row * deep + (rand() - .5) * 18;
    if (i) {
      const was = spots.at(-1)!;
      if (first) { const o = -d; via.push([was.x + o * 42, was.y + 17], [was.x + o * 58, was.y + 52]); x = was.x; y = y0 + ((phase) % 2 ? 0 : RISE); via.push([x + o * 58, y - 34], [x + o * 44, y + 4]); blobs.push([x + o * 44, y - 4, 34, 40], [was.x + o * 40, was.y + 14, 36, 34]); }
      else x = was.x + d * REACH;
    }
    const from = spots.length;
    c.places.forEach((p, j) => {
      if (j) x += d * (STEP + (rand() - .5) * 8);
      y = y0 + ((j + phase) % 2 ? 0 : RISE) + (rand() - .5) * 10;
      spots.push({ id: p.id, kind: p.kind, ...(p.look ? { look: p.look } : {}), x, y, stand: [x - 4, y + 13], islet: i, s: 0 });
      via.push([x - 4, y + 13]);
      blobs.push([x, y - 4, 60, 50]);
    });
    const mine = spots.slice(from), xs = mine.map((s) => s.x), mid = (Math.min(...xs) + Math.max(...xs)) / 2;
    blobs.push([mid, y0 + RISE / 2, (Math.max(...xs) - Math.min(...xs)) / 2 + 26, 62]);
    islets.push({ id: c.id, land: c.land ?? LANDS[(i + (map.seed & 3)) % LANDS.length]!, x: Math.min(...xs) - 62, y: Math.min(...mine.map((s) => s.y)) - 84, w: Math.max(...xs) - Math.min(...xs) + 124, h: Math.max(...mine.map((s) => s.y)) - Math.min(...mine.map((s) => s.y)) + 134, from, to: spots.length - 1 });
  });

  // the first step from the landing place, and the way on to the lighthouse
  const a = spots[0]!, z = spots.at(-1)!, out = (islets.length > 1 && spots.length > 1 && z.x < spots.at(-2)!.x) ? -1 : 1, beacon: XY = [z.x + out * 82, z.y - 10];
  via.unshift([a.x - 62, a.y + 18]); blobs.push([a.x - 50, a.y + 6, 40, 34]);
  via.push([z.x + out * 40, z.y + 14], [beacon[0] - out * 14, beacon[1] + 10]); blobs.push([beacon[0], beacon[1], 44, 38]);

  // everything moves so that the picture starts at 0, 0
  const L = Math.min(...blobs.map((b) => b[0] - b[2])) - EDGE, T = Math.min(...blobs.map((b) => b[1] - b[3])) - EDGE, w = Math.ceil((Math.max(...blobs.map((b) => b[0] + b[2])) + EDGE - L) / 8) * 8, h = Math.ceil((Math.max(...blobs.map((b) => b[1] + b[3])) + EDGE - T) / 8) * 8;
  for (const s of spots) { s.x -= L; s.y -= T; s.stand = [s.stand[0] - L, s.stand[1] - T]; }
  for (const c of islets) { c.x -= L; c.y -= T; }
  for (const b of blobs) { b[0] -= L; b[1] -= T; }
  beacon[0] -= L; beacon[1] -= T;
  const road = smooth(via.map(([p, q]) => [p - L, q - T] as XY)), far = [0];
  for (let i = 1; i < road.length; i++) far.push(far[i - 1]! + Math.hypot(road[i]![0] - road[i - 1]![0], road[i]![1] - road[i - 1]![1]));
  let from = 0;
  for (const s of spots) { let near = Infinity; for (let i = from; i < road.length; i++) { const e = Math.hypot(road[i]![0] - s.stand[0], road[i]![1] - s.stand[1]); if (e < near) { near = e; from = i; } else if (e > near + 60) break; } s.s = far[from]!; }
  return { w, h, seed: map.seed, spots, islets, road, far, blobs, beacon };
}

/** Where the road is after s units, and which way it runs there. */
export function along(plan: Pick<Layout, "road" | "far">, s: number): { x: number; y: number; dx: number; dy: number } {
  const { road, far } = plan;
  let a = 0, b = far.length - 1;
  while (b - a > 1) { const m = a + b >> 1; if (far[m]! <= s) a = m; else b = m; }
  const p = road[a]!, q = road[b]!, k = Math.max(0, Math.min(1, (s - far[a]!) / (far[b]! - far[a]! || 1)));
  return { x: p[0] + (q[0] - p[0]) * k, y: p[1] + (q[1] - p[1]) * k, dx: q[0] - p[0], dy: q[1] - p[1] };
}
