import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE_SIZE, layoutSpots, moveToPage, pageCount, parseSpots, swapSpots, trimSpots } from "./tool-grid";

const NAMES = ["notes", "goals", "finance", "learn"];

test("with nothing saved, the tools fill one screen from the top", () => {
  const spots = layoutSpots(NAMES, null);
  assert.deepEqual(spots.slice(0, 4), NAMES);
  assert.equal(spots.length, PAGE_SIZE);
  assert.equal(layoutSpots(NAMES, null, true).length, 2 * PAGE_SIZE); // arranging adds an empty screen
});

test("a saved layout keeps its gaps, so an app can sit lower down", () => {
  const saved = ["notes", null, null, null, null, null, null, null, "goals"];
  const spots = layoutSpots(NAMES, saved);
  assert.equal(spots[8], "goals");
  assert.equal(spots[1], "finance"); // tools the save doesn't know take free spots
  assert.equal(spots[2], "learn");
});

test("a tool that no longer exists leaves its spot empty", () => {
  const spots = layoutSpots(["notes"], ["guests", "notes"]);
  assert.deepEqual(spots.slice(0, 2), [null, "notes"]);
});

test("an app saved past the first screen opens a second screen", () => {
  const saved: (string | null)[] = Array(PAGE_SIZE + 3).fill(null);
  saved[PAGE_SIZE + 2] = "notes";
  const spots = layoutSpots(["notes"], saved);
  assert.equal(spots[PAGE_SIZE + 2], "notes");
  assert.equal(pageCount(spots), 2);
});

test("an app moves to the first free spot of another screen, or a new one", () => {
  const spots = layoutSpots(NAMES, null);
  const moved = moveToPage(spots, "goals", 1);
  assert.equal(moved[1], null);
  assert.equal(moved[PAGE_SIZE], "goals");
});

test("a screen left empty closes up when saved", () => {
  const spots: (string | null)[] = Array(3 * PAGE_SIZE).fill(null);
  spots[0] = "a"; spots[2 * PAGE_SIZE + 1] = "b";
  const saved = trimSpots(spots);
  assert.equal(saved[0], "a");
  assert.equal(saved[PAGE_SIZE + 1], "b");
  assert.equal(saved.length, PAGE_SIZE + 2);
});

test("moving into an empty spot leaves the old spot empty", () => {
  const spots = swapSpots(["notes", "goals", null], 0, 2);
  assert.deepEqual(spots, [null, "goals", "notes"]);
});

test("the save drops trailing empty spots; a broken save is ignored", () => {
  assert.deepEqual(trimSpots(["a", null, "b", null, null]), ["a", null, "b"]);
  assert.equal(parseSpots("{bad"), null);
  assert.deepEqual(parseSpots('["a",null,3]'), ["a", null, null]);
});
