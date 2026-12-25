import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GAP, MIN_SIZE, TITLE_H, centerRect, closeWin, emptyDesk, findWin, frontId, hiddenIds, liftRect, minimizeWin, moveRect, openWin, parseDesk, placeWin,
  raise, resizeRect, setHref, setZone, shownRect, toggleFill, zoneAt, zoneRect, type Desk, type Rect,
} from "./window-manager";

// A 1512 by 982 screen: the Dock takes 80 on the left, the top bar 28.
const AREA: Rect = { x: 80, y: 28, w: 1432, h: 954 };
const O = { size: { w: 900, h: 640 } };
const open = (...ids: string[]): Desk => ids.reduce((d, id) => openWin(d, id, AREA, O), emptyDesk());
const inside = (r: Rect, a: Rect = AREA): boolean => r.x >= a.x && r.y >= a.y && r.x + r.w <= a.x + a.w && r.y + r.h <= a.y + a.h;

test("an app opens in the middle, and the next one a step from it so both title bars show", () => {
  const d = open("goals", "quran");
  const [a, b] = d.wins.map((w) => w.rect) as [Rect, Rect];
  assert.ok(Math.abs(a.x + a.w / 2 - (AREA.x + AREA.w / 2)) <= 1);
  assert.ok(b.x > a.x && b.y > a.y && b.y - a.y < TITLE_H);
  assert.equal(frontId(d), "quran");
});

test("many windows all open whole on screen, never exactly on top of each other", () => {
  const d = open("a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l");
  for (const w of d.wins) assert.ok(inside(w.rect), `${w.id} is inside`);
  assert.equal(new Set(d.wins.map((w) => `${w.rect.x},${w.rect.y}`)).size, d.wins.length);
});

test("a corner app opens in its corner, whatever is in front", () => {
  const d = openWin(open("goals"), "chat", AREA, { size: { w: 420, h: 600 }, corner: "se" });
  const r = findWin(d, "chat")!.rect;
  assert.equal(r.x + r.w, AREA.x + AREA.w - GAP);
  assert.equal(r.y + r.h, AREA.y + AREA.h - GAP);
});

test("opening an open app brings it forward and never reorders the page's elements", () => {
  const d = openWin(open("goals", "quran", "books"), "goals", AREA, O, "#/app/goals");
  assert.deepEqual(d.wins.map((w) => w.id), ["goals", "quran", "books"]);
  assert.deepEqual(d.stack, ["quran", "books", "goals"]);
  assert.equal(findWin(d, "goals")!.href, "#/app/goals");
});

test("clicking the window already in front changes nothing at all", () => {
  const d = open("goals", "quran");
  assert.equal(raise(d, "quran"), d);
  assert.equal(raise(d, "nothing"), d);
});

test("closing gives the front to the one behind, and the app opens again where it was", () => {
  let d = placeWin(open("goals", "quran"), "quran", { x: 300, y: 200, w: 700, h: 500 }, AREA);
  d = closeWin(d, "quran");
  assert.equal(frontId(d), "goals");
  assert.equal(findWin(d, "quran"), undefined);
  assert.deepEqual(findWin(openWin(d, "quran", AREA, O), "quran")!.rect, { x: 300, y: 200, w: 700, h: 500 });
});

test("a minimized window gives up the front, and comes back in front", () => {
  let d = minimizeWin(open("goals", "quran"), "quran");
  assert.equal(frontId(d), "goals");
  d = raise(d, "quran");
  assert.equal(frontId(d), "quran");
  assert.equal(findWin(d, "quran")!.min, false);
  assert.equal(frontId(minimizeWin(minimizeWin(d, "quran"), "goals")), null);
});

test("the green button fills the screen beside the Dock, and again puts it back", () => {
  const d = open("goals"), before = findWin(d, "goals")!.rect;
  const full = toggleFill(d, "goals"), r = shownRect(findWin(full, "goals")!, AREA);
  assert.deepEqual(r, { x: AREA.x, y: AREA.y + GAP, w: AREA.w - GAP, h: AREA.h - 2 * GAP });
  assert.deepEqual(shownRect(findWin(toggleFill(full, "goals"), "goals")!, AREA), before);
});

test("centering gives a window its own size back, in the middle", () => {
  const d = open("goals"), own = shownRect(findWin(d, "goals")!, AREA);
  const r = centerRect(findWin(setZone(d, "goals", "right"), "goals")!, AREA);
  assert.deepEqual([r.w, r.h], [own.w, own.h]);
  assert.ok(Math.abs(r.x - AREA.x - (AREA.x + AREA.w - r.x - r.w)) <= 1);
  assert.ok(Math.abs(r.y - AREA.y - (AREA.y + AREA.h - r.y - r.h)) <= 1);
});

test("two halves sit side by side with a gap, and quarters fill the same space", () => {
  const l = zoneRect("left", AREA), r = zoneRect("right", AREA), full = zoneRect("fill", AREA);
  assert.ok(r.x - (l.x + l.w) >= GAP && r.x - (l.x + l.w) <= GAP + 1);
  assert.equal(r.x + r.w, full.x + full.w);
  const nw = zoneRect("nw", AREA), se = zoneRect("se", AREA);
  assert.ok(nw.y === full.y && se.y + se.h === full.y + full.h && se.y > nw.y + nw.h);
});

test("dragging to an edge picks a zone, and the open screen picks none", () => {
  assert.equal(zoneAt(700, 20, AREA), "fill");
  assert.equal(zoneAt(10, 500, AREA), "left");
  assert.equal(zoneAt(1511, 500, AREA), "right");
  assert.equal(zoneAt(1511, 60, AREA), "ne");
  assert.equal(zoneAt(5, 960, AREA), "sw");
  assert.equal(zoneAt(700, 500, AREA), null);
  assert.equal(zoneAt(90, 500, AREA), null, "beside the Dock is still the open screen");
  assert.equal(zoneAt(700, 981, AREA), null, "the bottom edge does nothing");
});

test("a window pulled out of a zone floats again under the pointer", () => {
  const d = setZone(placeWin(open("goals"), "goals", { x: 200, y: 100, w: 800, h: 500 }, AREA), "goals", "fill");
  const full = zoneRect("fill", AREA), px = full.x + full.w * 0.75;
  const r = liftRect(findWin(d, "goals")!, AREA, px);
  assert.deepEqual([r.w, r.h], [800, 500]);
  assert.ok(Math.abs((px - r.x) / r.w - 0.75) < 0.01);
});

test("the title bar never leaves reach: not under the top bar, not off a side or the bottom", () => {
  const r: Rect = { x: 300, y: 200, w: 800, h: 500 };
  assert.equal(moveRect(r, 0, -5000, AREA).y, AREA.y);
  assert.equal(moveRect(r, 0, 5000, AREA).y, AREA.y + AREA.h - TITLE_H);
  assert.ok(moveRect(r, 5000, 0, AREA).x < AREA.x + AREA.w - 100);
  const left = moveRect(r, -5000, 0, AREA);
  assert.ok(left.x + left.w > AREA.x + 100);
});

test("resizing moves only the edge that is dragged, down to the smallest size", () => {
  const r: Rect = { x: 300, y: 200, w: 800, h: 500 };
  assert.deepEqual(resizeRect(r, "nw", -50, -40, AREA), { x: 250, y: 160, w: 850, h: 540 });
  assert.deepEqual(resizeRect(r, "e", 60, 999, AREA), { x: 300, y: 200, w: 860, h: 500 });
  const small = resizeRect(r, "nw", 5000, 5000, AREA);
  assert.deepEqual([small.w, small.h], [MIN_SIZE.w, MIN_SIZE.h]);
  assert.equal(small.x + small.w, 1100, "the right edge stayed");
  assert.equal(resizeRect(r, "n", 0, -5000, AREA).y, AREA.y);
});

test("on a smaller screen windows are pulled in, and go back when there is room again", () => {
  const d = placeWin(open("goals"), "goals", { x: 700, y: 300, w: 800, h: 640 }, AREA), win = findWin(d, "goals")!;
  const small: Rect = { x: 80, y: 28, w: 1000, h: 700 };
  assert.ok(inside(shownRect(win, small), small));
  assert.deepEqual(shownRect(win, AREA), win.rect);
});

test("a window he pushed half off the screen stays there on the same screen", () => {
  const off = moveRect({ x: 300, y: 200, w: 800, h: 500 }, 900, 0, AREA);
  const d = placeWin(open("goals"), "goals", off, AREA);
  assert.deepEqual(shownRect(findWin(d, "goals")!, AREA), off);
});

test("a window behind a full one is hidden and can rest, until the full one is gone", () => {
  let d = toggleFill(open("goals", "quran", "books"), "books");
  assert.deepEqual([...hiddenIds(d, AREA)].sort(), ["goals", "quran"]);
  d = minimizeWin(d, "books");
  assert.deepEqual([...hiddenIds(d, AREA)], ["books"]);
});

test("the address a window is on is kept, and saying the same one again changes nothing", () => {
  const d = setHref(open("office"), "office", "#/app/office?project=shop");
  assert.equal(findWin(d, "office")!.href, "#/app/office?project=shop");
  assert.equal(setHref(d, "office", "#/app/office?project=shop"), d);
  assert.equal(setHref(d, "gone", "#/x"), d);
});

test("windows survive a reload exactly, and a broken save opens an empty desktop", () => {
  const d = minimizeWin(toggleFill(closeWin(open("goals", "quran", "books", "circle"), "circle"), "quran"), "books");
  assert.deepEqual(parseDesk(JSON.stringify(d)), d);
  for (const bad of [null, "", "nope", "[]", "7", '{"wins":7}', '{"wins":[{"id":"x"}]}', '{"wins":[{"id":"x","rect":{"x":"a"}}]}']) {
    assert.deepEqual(parseDesk(bad), emptyDesk(), String(bad));
  }
});

test("a save whose order lost a window still has it on screen", () => {
  const d = open("goals", "quran");
  const back = parseDesk(JSON.stringify({ ...d, stack: ["quran", "gone", "quran"] }));
  assert.deepEqual(back.stack, ["goals", "quran"]);
});
