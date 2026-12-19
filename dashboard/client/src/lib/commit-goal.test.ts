import assert from "node:assert/strict";
import { test } from "node:test";
import { goalOfCommit } from "./commit-goal";

const goals = [
  { id: 1, keyResults: [{ id: 10 }] },
  { id: 2, keyResults: [{ id: 20 }] },
];
const task = (id: number, goal_id: number | null, key_result_id: number | null = null) => ({ id, goal_id, key_result_id });

test("a task finds its goal directly or through a key result", () => {
  assert.equal(goalOfCommit(task(1, 2), goals)?.id, 2);
  assert.equal(goalOfCommit(task(2, null, 10), goals)?.id, 1);
  assert.equal(goalOfCommit(task(3, null), goals), null);
  assert.equal(goalOfCommit(task(4, 99), goals), null); // an archived goal isn't listed
});
