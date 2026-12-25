import assert from "node:assert/strict";
import { test } from "node:test";
import { grown } from "./dock-magnify";

const PARTS = [true, true, true, true, true, true, false, true]; // six apps, the line, the app list
const TILE = 48, BASE = 200;
const height = (sizes: number[]): number => PARTS.reduce((h, icon, i) => h + (icon ? TILE * sizes[i]! + 8 : 9), 12);
const HEIGHT = height(PARTS.map(() => 1));

test("at rest nothing grows and the Dock stays put", () => {
  assert.deepEqual(grown(PARTS, TILE, BASE, BASE + 90, 0), { sizes: PARTS.map(() => 1), top: BASE });
});
test("the icon under the pointer is the largest, its neighbours less, far ones not at all", () => {
  const { sizes } = grown(PARTS, TILE, BASE, BASE + 6 + 56 * 2 + 28, .75);
  assert.equal(sizes[2], 1.75);
  assert.ok(sizes[1]! > 1 && sizes[1]! < sizes[2]! && Math.abs(sizes[1]! - sizes[3]!) < 1e-9);
  assert.equal(sizes[5], 1);
  assert.equal(sizes[6], 1, "the line never grows");
});
test("the icon under the pointer at rest is the one under it when grown", () => {
  for (let y = BASE + 7; y < BASE + HEIGHT - 7; y += 3) {
    const at = (sizes: number[], top: number): number => { let e = top + 6, i = 0; while (i < PARTS.length - 1 && y >= e + (PARTS[i] ? TILE * sizes[i]! + 8 : 9)) { e += PARTS[i] ? TILE * sizes[i]! + 8 : 9; i++; } return i; };
    const { sizes, top } = grown(PARTS, TILE, BASE, y, .75);
    assert.equal(at(sizes, top), at(PARTS.map(() => 1), BASE), `at ${y}`);
  }
});
test("the Dock grows away from the pointer, never off its near end", () => {
  assert.ok(Math.abs(grown(PARTS, TILE, BASE, BASE, .75).top - BASE) < 1e-9);
  const { sizes, top } = grown(PARTS, TILE, BASE, BASE + HEIGHT, .75);
  assert.ok(Math.abs(top + height(sizes) - (BASE + HEIGHT)) < 1e-6);
});
