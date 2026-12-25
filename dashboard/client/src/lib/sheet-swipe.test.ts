import assert from "node:assert/strict";
import { test } from "node:test";
import { closes } from "./sheet-swipe";

test("a quarter of the way closes it, less springs back", () => {
  assert.equal(closes(210, 800, 0), true);
  assert.equal(closes(150, 800, 0.1), false);
});
test("a flick closes it from anywhere, a tap never does", () => {
  assert.equal(closes(40, 800, 0.9), true);
  assert.equal(closes(5, 800, 2), false);
});
test("pulled down and pushed back up again stays", () => {
  assert.equal(closes(300, 800, -0.6), false);
});
