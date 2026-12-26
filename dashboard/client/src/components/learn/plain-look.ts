// Learn's pictures when no extension brings its own, or when the browser can't draw the other ones: a plain sea chart with
// the route on it, and people in plain shapes. Two-dimensional canvases, nothing to download.
import type { Land, Look } from "@shared/learn-path";
import { camera, walker } from "./camera";
import { layOut } from "./layout";
import type { Crowd, Island, IslandOptions, IslandState, LearnLook } from "./look";

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const blend = (a: string, b: string, t: number): string => `#${[1, 3, 5].map((i) => Math.round(mix(parseInt(a.slice(i, i + 2), 16), parseInt(b.slice(i, i + 2), 16), t)).toString(16).padStart(2, "0")).join("")}`;

const FAIR = "#ecc7a8", TAN = "#d3a17b", BROWN = "#9a6b4d", DARK = "#2f2a35", UMBER = "#4a3630", GREY = "#a3a1a9", WHITE = "#eceae4";
interface Person { skin: string; head: "short" | "long" | "curls" | "plaits" | "scarf" | "cap" | "hat"; hair: string; cloth: string; beard?: string; lip?: string; specs?: string }
/** The people a path can name (LOOKS), in plain shapes: what is on the head, the clothes, a beard, glasses. hair is the scarf's or the cap's colour too. */
const PEOPLE: Record<Look | "you", Person> = {
  shopkeeper: { skin: TAN, head: "short", hair: DARK, cloth: "#5f8f7b", lip: DARK }, manager: { skin: FAIR, head: "long", hair: UMBER, cloth: "#b56f80", specs: DARK },
  professor: { skin: FAIR, head: "short", hair: GREY, cloth: "#6b7787", beard: GREY }, director: { skin: TAN, head: "short", hair: GREY, cloth: "#4b5b75", lip: GREY },
  engineer: { skin: BROWN, head: "short", hair: DARK, cloth: "#5b7aa6", specs: WHITE }, designer: { skin: TAN, head: "scarf", hair: "#c57f48", cloth: "#7a6a5a" },
  student: { skin: FAIR, head: "short", hair: "#b5653b", cloth: "#5f8f7b" }, founder: { skin: TAN, head: "short", hair: UMBER, cloth: "#a8715a", beard: UMBER },
  doctor: { skin: TAN, head: "scarf", hair: "#6d93bb", cloth: "#dfe4ea" }, hotelier: { skin: FAIR, head: "cap", hair: "#83786a", cloth: "#6f5f4f", lip: GREY },
  colleague: { skin: BROWN, head: "curls", hair: "#3a2a26", cloth: "#b08a4a" }, elder: { skin: TAN, head: "hat", hair: WHITE, cloth: "#6b7787", beard: WHITE },
  mother: { skin: FAIR, head: "scarf", hair: "#bd8296", cloth: "#8a6f9e", specs: DARK }, neighbour: { skin: TAN, head: "scarf", hair: "#6c9a78", cloth: "#a8715a" },
  guest: { skin: BROWN, head: "hat", hair: WHITE, cloth: "#4b5b75", beard: DARK }, girl: { skin: FAIR, head: "plaits", hair: "#6b4a34", cloth: "#b08a4a" },
  you: { skin: TAN, head: "short", hair: DARK, cloth: "#3a62c2" },
};

/** Head and shoulders. The middle of the face is at x, y; r is a little more than from there to the chin. */
function bust(g: CanvasRenderingContext2D, who: Look | "you", x: number, y: number, r: number): void {
  const p = PEOPLE[who], ink = "#3b3546", round = Math.PI * 2;
  const shape = (c: string, draw: () => void) => { g.fillStyle = c; g.beginPath(); draw(); g.fill(); }, oval = (c: string, cx: number, cy: number, w: number, h: number) => shape(c, () => g.ellipse(cx, cy, w, h, 0, 0, round));
  g.save(); g.translate(x, y); g.scale(r, r);
  if (p.head === "long") shape(p.hair, () => g.roundRect(-.86, -.6, 1.72, 1.86, .55));
  if (p.head === "curls") for (let i = 0; i < 10; i++) { const a = Math.PI * (.94 + i * 1.12 / 9); oval(p.hair, Math.cos(a) * .64, Math.sin(a) * .72 - .1, .29, .29); }
  shape(p.cloth, () => { g.moveTo(-1.42, 2.5); g.bezierCurveTo(-1.42, 1.36, -.95, 1.2, -.3, 1.02); g.lineTo(.3, 1.02); g.bezierCurveTo(.95, 1.2, 1.42, 1.36, 1.42, 2.5); });
  if (p.head === "plaits") for (const s of [-1, 1]) oval(p.hair, s * .78, .82, .17, .62);
  if (p.head === "scarf") {
    shape(blend(p.hair, "#241d33", .16), () => { g.moveTo(-.9, .1); g.bezierCurveTo(-.96, .9, -1.02, 1.2, -.84, 1.42); g.quadraticCurveTo(0, 1.96, .84, 1.42); g.bezierCurveTo(1.02, 1.2, .96, .9, .9, .1); });
    oval(p.hair, 0, .02, .92, 1.08); oval(p.skin, 0, .1, .62, .74);
  } else {
    shape(blend(p.skin, "#5a3324", .2), () => g.roundRect(-.26, .5, .52, .74, .22)); oval(p.skin, 0, 0, .68, .88);
    if (p.beard) { shape(p.beard, () => { g.moveTo(-.7, -.1); g.bezierCurveTo(-.74, .8, -.42, 1.12, 0, 1.12); g.bezierCurveTo(.42, 1.12, .74, .8, .7, -.1); g.bezierCurveTo(.6, .3, .42, .3, 0, .27); g.bezierCurveTo(-.42, .3, -.6, .3, -.7, -.1); }); oval(blend(p.skin, "#5a3324", .45), 0, .52, .17, .05); }
    const cap = p.head === "cap" || p.head === "hat";
    shape(cap && !p.beard ? GREY : p.beard ?? p.hair, () => { g.ellipse(0, -.08, .74, .88, 0, Math.PI, 0); g.quadraticCurveTo(.62, -.5, .12, -.52); g.quadraticCurveTo(-.5, -.48, -.74, -.08); });
    if (cap) { shape(p.hair, () => g.ellipse(0, -.42, p.head === "cap" ? .86 : .75, .6, 0, Math.PI, 0)); shape(blend(p.hair, "#4a4038", .24), () => g.roundRect(p.head === "cap" ? -.98 : -.75, -.5, 1.5, .14, .06)); }
  }
  if (p.lip) oval(p.lip, 0, .37, .3, .1);
  for (const s of [-1, 1]) { oval(ink, s * .25, .07, .055, .07); if (p.specs) { g.strokeStyle = p.specs; g.lineWidth = .065; g.beginPath(); g.ellipse(s * .27, .07, .21, .2, 0, 0, round); g.stroke(); } }
  if (p.specs) { g.beginPath(); g.moveTo(-.07, .04); g.lineTo(.07, .04); g.stroke(); }
  g.restore();
}

const crowd: LearnLook["crowd"] = ({ canvas, people, still }): Crowd => {
  const g = canvas.getContext("2d")!, here = people.map(() => .7); let mood = .6, clapping = false, resting = false, running = true, last = 0, size = 0, drawn: HTMLCanvasElement[] = [];
  const loop = (now: number) => {
    if (!running || resting) return; requestAnimationFrame(loop); if (now - last < 50) return; last = now;
    const r = Math.min(3, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
    if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) {
      canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); size = Math.min(h * .24, w / people.length / 2.35);
      // each person once, so that somebody who fades out fades as a whole
      drawn = people.map((p) => { const c = document.createElement("canvas"); c.width = Math.ceil(size * 3 * r); c.height = Math.ceil(size * 3.7 * r); const d = c.getContext("2d")!; d.scale(r, r); bust(d, p, size * 1.5, size * 1.2, size); return c; });
    }
    g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h);
    drawn.forEach((c, i) => {
      const at = here[i] = mix(here[i]!, clapping || mood >= .22 + (i * 37 % 60) / 100 ? 1 : .15, still ? 1 : .08);
      // they sit at the front edge; who is lost turns aside and sinks back
      g.save(); g.globalAlpha = .4 + .6 * at; g.translate(w * (i + .5) / people.length, h + size * (.5 - .22 * at) + (still ? 0 : Math.sin(now / (clapping ? 120 : 1100) + i * 2) * (clapping ? 3 : .8))); g.rotate((1 - at) * (i % 2 ? .13 : -.13)); g.drawImage(c, -size * 1.5, -size * 3.7, size * 3, size * 3.7); g.restore();
    });
  };
  requestAnimationFrame(loop);
  return { mood(m) { mood = m; }, clap(on) { clapping = on; }, rest(on) { if (on === resting) return; resting = on; if (!on) requestAnimationFrame(loop); }, stop() { running = false; } };
};

const LAND: Record<Land, string> = { meadow: "#dde3c2", blossom: "#ecdcd2", pines: "#cbdccb", orchard: "#e6e0ba", autumn: "#ead5b4", harbour: "#d0dedc" };
/** Land and water around it, from far out to the hilltops: how much wider than the shore, by night, by day. */
const DEPTHS = [[36, "#182a44", "#d3e2e9"], [23, "#1d3250", "#dce9ee"], [11, "#243c5d", "#e7f0f2"]] as const, HILLS = [[0, .74], [-13, .66], [-26, .57]] as const;

async function island(o: IslandOptions): Promise<Island> {
  const { canvas, still } = o, g = canvas.getContext("2d")!, box = canvas.getBoundingClientRect(), plan = layOut(o.map, box.width / Math.max(1, box.height));
  const me = walker(plan, o.state.at, still), cam = camera({ canvas, plan, still, me, tap: o.tap });
  const lit = plan.spots.map((p) => o.state.lit[p.id] ?? 0), cheers: { x: number; y: number; t: number }[] = []; let day = o.state.day, change: { t: number; lit: number[]; to: number[]; day: number; toDay: number } | null = null;
  let resting = false, running = true, last = 0, r = 1;
  // a coast is never quite round; one shape per height, and per chapter where the colour differs
  const shape = (blobs: typeof plan.blobs, grow: number): Path2D => {
    const path = new Path2D();
    for (const [x, y, w, h] of blobs) if (Math.min(w, h) + grow > 5) { for (let i = 0; i <= 44; i++) { const a = i / 44 * Math.PI * 2, k = 1 + .055 * Math.sin(3 * a + x) + .035 * Math.sin(5 * a + y); path.lineTo(x + Math.cos(a) * (w + grow) * k, y + 4 + Math.sin(a) * (h + grow) * k); } path.closePath(); }
    return path;
  };
  const water = DEPTHS.map(([grow]) => [shape(plan.blobs, grow + .7), shape(plan.blobs, grow)] as const), coast = shape(plan.blobs, 1.5);
  const land = plan.islets.map((c, i) => ({ tone: LAND[c.land], hills: HILLS.map(([grow]) => { const mine = plan.blobs.filter(([x, y]) => plan.islets.reduce((m, q, n) => { const d = Math.hypot(x - q.x - q.w / 2, (y - q.y - q.h / 2) * 2); return d < m.d ? { d, n } : m; }, { d: Infinity, n: 0 }).n === i); return [shape(mine, grow + .5), shape(mine, grow)] as const; }) }));
  const disc = (x: number, y: number, a: number, c: string) => { g.fillStyle = c; g.beginPath(); g.arc(x, y, a, 0, Math.PI * 2); g.fill(); };
  const paint = () => {
    const [x0, y0] = cam.corner(), k = cam.z * r, tone = (night: string, light: string) => blend(night, light, day), ink = tone("#93a7c2", "#51657a"), gold = tone("#ffc861", "#d8932a"), paper = tone("#e9eef5", "#ffffff");
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = tone("#14233a", "#cbdce4"); g.fillRect(0, 0, canvas.width, canvas.height); g.setTransform(k, 0, 0, k, -x0 * k, -y0 * k); g.lineCap = g.lineJoin = "round";
    DEPTHS.forEach(([, night, light], i) => { g.fillStyle = tone("#2c4568", "#b7ccd8"); g.fill(water[i]![0]); g.fillStyle = tone(night, light); g.fill(water[i]![1]); });
    g.fillStyle = ink; g.fill(coast);
    for (const { tone: light, hills } of land) hills.forEach(([line, area], i) => { const night = blend("#3b4d63", light, .1 + i * .05); g.fillStyle = blend(night, "#8b9079", day * .8); if (i) g.fill(line); g.fillStyle = blend(night, light, day * (1 - i * .06)); g.fill(area); });
    // the way so far is lit, the rest is a dotted line
    const reached = plan.spots.reduce((m, p, i) => lit[i]! >= .7 ? Math.max(m, plan.spots[i + 1]?.s ?? Infinity) : m, plan.spots[0]!.s), line = (on: boolean) => { g.beginPath(); plan.road.forEach(([x, y], i) => { if (on === plan.far[i]! <= reached) g.lineTo(x, y); }); g.stroke(); };
    g.strokeStyle = ink; g.lineWidth = 1.7; g.setLineDash([.1, 6]); line(false); g.setLineDash([]);
    g.globalAlpha = .2 + .15 * (1 - day); g.strokeStyle = gold; g.lineWidth = 10; line(true); g.globalAlpha = 1; g.lineWidth = 2.6; line(true);
    plan.spots.forEach((p, i) => { const [x, y] = p.stand, l = lit[i]!; if (l >= .7) { g.globalAlpha = .18 + .16 * (1 - day); disc(x, y, 17, gold); g.globalAlpha = 1; } disc(x, y, 5.4, l > 0 ? gold : ink); disc(x, y, 3.6, l >= .7 ? gold : paper); });
    const whole = lit.every((v) => v >= .7), [bx, by] = plan.beacon; if (whole) { g.globalAlpha = .3; disc(bx, by - 10, 30, gold); g.globalAlpha = 1; }
    g.fillStyle = whole ? gold : paper; g.strokeStyle = ink; g.lineWidth = 1.4; g.beginPath(); g.moveTo(bx - 5, by); g.lineTo(bx - 3, by - 21); g.lineTo(bx + 3, by - 21); g.lineTo(bx + 5, by); g.closePath(); g.fill(); g.stroke(); disc(bx, by - 25, 4.2, ink); disc(bx, by - 25, 2.8, whole ? gold : paper);
    g.globalAlpha = .22; disc(me.x, me.y, 15, "#3f7be0"); g.globalAlpha = 1; disc(me.x, me.y, 7.2, "#ffffff"); disc(me.x, me.y, 5, "#3465c9");
    for (const c of cheers) if (c.t > 0) { g.globalAlpha = Math.max(0, 1 - c.t / 1.2); g.strokeStyle = gold; g.lineWidth = 1.6; g.beginPath(); g.arc(c.x, c.y, 6 + c.t * 34, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1; }
  };
  const step = (dt: number) => {
    me.step(dt); cam.step(dt); for (const c of cheers) c.t += dt; while (cheers[0] && cheers[0].t > 1.4) cheers.shift();
    if (change) { const c = change; c.t = Math.min(1, c.t + dt / 1.4); c.to.forEach((to, i) => { lit[i] = mix(c.lit[i]!, to, c.t); }); day = mix(c.day, c.toDay, c.t); if (c.t === 1) change = null; }
  };
  const loop = (now: number) => { if (!running || resting) return; requestAnimationFrame(loop); if (now - last < 15) return; const dt = Math.min(.07, (now - last) / 1000); last = now; const moves = me.going || !!change || cheers.length > 0 || cam.busy(now); step(dt); if (moves || fresh) { fresh = false; paint(); o.frame(); } };
  let fresh = true;
  const size = () => { const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight); r = Math.min(2, devicePixelRatio || 1); canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); cam.resize(w, h); paint(); o.frame(); };
  const watch = new ResizeObserver(size); size(); watch.observe(canvas); requestAnimationFrame((t) => { last = t; loop(t); });
  return {
    set(next: IslandState, animate = false) { const to = plan.spots.map((p) => next.lit[p.id] ?? 0); fresh = true; if (animate && !still) { change = { t: 0, lit: [...lit], to, day, toDay: next.day }; return; } to.forEach((v, i) => { lit[i] = v; }); day = next.day; me.put(next.at); },
    go: me.go, view(what, jump) { fresh = true; cam.view(what, jump); }, cover(...sides) { fresh = true; cam.cover(...sides); },
    spot(id) { const p = plan.spots.find((s) => s.id === id), c = plan.islets.find((s) => s.id === id); return p ? cam.place(p.stand[0], p.stand[1] - 9) : c ? cam.place(c.x + c.w / 2, c.y + 44) : cam.place(plan.beacon[0], plan.beacon[1] - 34); },
    cheer(id) { const p = plan.spots.find((s) => s.id === id); if (p && !still) for (let i = 0; i < 3; i++) cheers.push({ x: p.stand[0], y: p.stand[1], t: -i * .22 }); },
    rest(on) { if (on === resting) return; resting = on; if (!on) requestAnimationFrame((t) => { last = t; fresh = true; loop(t); }); },
    stop() { running = false; cam.stop(); watch.disconnect(); },
  };
}

export const plainLook: LearnLook = {
  island,
  face(who: Look | "you", size) {
    const c = document.createElement("canvas"), r = Math.min(3, devicePixelRatio || 1); c.width = c.height = Math.ceil(size * r); c.style.width = c.style.height = `${size}px`; c.setAttribute("aria-hidden", "true");
    const g = c.getContext("2d")!; g.scale(r, r); g.beginPath(); g.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2); g.clip(); g.fillStyle = "#dfe5ee"; g.fillRect(0, 0, size, size); bust(g, who, size / 2, size * .47, size * .33); return c;
  },
  thing: () => null, crowd,
};
