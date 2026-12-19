import assert from "node:assert/strict";
import { test } from "node:test";
import { LIST_W, MARGIN, MIN_H, MIN_W, defaultBox, fitBox, isMoved, moveBox, parseBox, resetBox, resizeBox, toggleList } from "./chat-box";

const VW = 1600;
const VH = 1000;

test("the box opens docked on the bottom edge, in the right corner", () => {
  const b = defaultBox(VH);
  assert.equal(b.mode, "open");
  assert.equal(b.right, 24);
  assert.equal(b.bottom, 0);
});

test("let go near the bottom edge and the box docks onto it", () => {
  const up = moveBox(defaultBox(VH), 0, -200, VW, VH);
  assert.equal(up.bottom, 200);
  assert.equal(moveBox(up, 0, 190, VW, VH).bottom, 0);
});

test("dragging the title bar moves the box and never off screen", () => {
  const b = defaultBox(VH);
  const moved = moveBox(b, -300, -100, VW, VH);
  assert.equal(moved.right, 324);
  assert.equal(moved.bottom, 100);
  const far = moveBox(b, 5000, 5000, VW, VH);
  assert.equal(far.right, MARGIN);
  assert.equal(far.bottom, 0);
  const farLeft = moveBox(b, -5000, -5000, VW, VH);
  assert.equal(farLeft.right, VW - b.w - MARGIN);
  assert.equal(farLeft.bottom, VH - b.h - MARGIN);
});

test("resizing from the top-left grows the box and keeps the corner in place", () => {
  const b = defaultBox(VH);
  const r = resizeBox(b, "nw", -100, -50, VW, VH);
  assert.equal(r.w, b.w + 100);
  assert.equal(r.h, b.h + 50);
  assert.equal(r.right, b.right);
  assert.equal(r.bottom, b.bottom);
});

test("resizing from the right edge moves the right side, not the left", () => {
  const b = { ...defaultBox(VH), right: 400 };
  const r = resizeBox(b, "e", 100, 0, VW, VH);
  assert.equal(r.w, b.w + 100);
  assert.equal(r.right, 300);
});

test("the box never shrinks below its minimum size", () => {
  const r = resizeBox(defaultBox(VH), "nw", 2000, 2000, VW, VH);
  assert.equal(r.w, MIN_W);
  assert.equal(r.h, MIN_H);
});

test("a smaller browser window pulls the box back on screen", () => {
  const b = { ...defaultBox(VH), right: 1000, bottom: 40, w: 500 };
  const f = fitBox(b, 1100, 700);
  assert.ok(f.right + f.w <= 1100 - MARGIN);
  assert.ok(f.bottom + f.h <= 700 - MARGIN);
});

test("opening the chat list widens the box to the left; closing gives it back", () => {
  const b = defaultBox(VH);
  const open = toggleList(b, VW, VH);
  assert.equal(open.list, true);
  assert.equal(open.w, b.w + LIST_W);
  assert.equal(open.right, b.right);
  const closed = toggleList(open, VW, VH);
  assert.equal(closed.list, false);
  assert.equal(closed.w, b.w);
});

test("with the list open the box can't shrink past list plus chat", () => {
  const open = toggleList(defaultBox(VH), VW, VH);
  assert.equal(resizeBox(open, "w", 5000, 0, VW, VH).w, MIN_W + LIST_W);
});

test("reset puts a moved, resized box back in its corner and keeps the list", () => {
  const moved = resizeBox(moveBox(toggleList(defaultBox(VH), VW, VH), -400, -200, VW, VH), "n", 0, -80, VW, VH);
  assert.equal(isMoved(moved, VW, VH), true);
  const r = resetBox(moved, VW, VH);
  assert.equal(isMoved(r, VW, VH), false);
  assert.equal(r.list, true);
  assert.deepEqual([r.right, r.bottom, r.w, r.h], [24, 0, 400 + LIST_W, 600]);
});

test("a saved box is read back; a broken one falls back to the default", () => {
  const saved = { mode: "max", right: 40, bottom: 30, w: 500, h: 600 };
  assert.deepEqual(parseBox(JSON.stringify(saved), VH, "open"), saved);
  assert.equal(parseBox("{bad", VH, "min").mode, "min");
  assert.equal(parseBox(JSON.stringify({ mode: "huge" }), VH, "open").mode, "open");
});
