// A key result dropped on another goal moves there, at the place it was dropped, and its tasks follow it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "mana-kr-move-"));
process.env.MANA_DB_PATH = join(dir, "mana.db");
try {
  const { createGoal, createKeyResult, createWeeklyCommitment, getCommitment, keyResults, reorderKeyResult } = await import("./db");
  const a = createGoal({ title: "A", definition: "" });
  const b = createGoal({ title: "B", definition: "" });
  const [a1, a2, a3] = ["a1", "a2", "a3"].map((title, i) => createKeyResult({ goalId: a, title, sortOrder: i }));
  const [b1, b2] = ["b1", "b2"].map((title, i) => createKeyResult({ goalId: b, title, sortOrder: i }));
  const task = createWeeklyCommitment({ week: "2026-W52", title: "do a2", keyResultId: a2! });
  const titles = (g: number | bigint): string[] => keyResults(g).map((k) => k.title);
  const orders = (g: number | bigint): number[] => keyResults(g).map((k) => k.sort_order);

  // Between b1 and b2.
  reorderKeyResult(a2!, 1, b);
  assert.deepEqual(titles(a), ["a1", "a3"]);
  assert.deepEqual(titles(b), ["b1", "a2", "b2"]);
  assert.deepEqual([orders(a), orders(b)], [[0, 1], [0, 1, 2]], "both goals are renumbered");
  assert.equal(Number(getCommitment(task)?.goal_id), Number(b), "its task now sits under the goal it moved to");
  assert.equal(Number(getCommitment(task)?.key_result_id), Number(a2));

  // Dropped on the goal itself: last. Past the end is last too.
  reorderKeyResult(a1!, 99, b);
  assert.deepEqual(titles(b), ["b1", "a2", "b2", "a1"]);
  // Its own goal named: a plain reorder, as before.
  reorderKeyResult(a1!, 0, b);
  assert.deepEqual(titles(b), ["a1", "b1", "a2", "b2"]);
  reorderKeyResult(b2!, 0);
  assert.deepEqual(titles(b), ["b2", "a1", "b1", "a2"]);
  // A goal that isn't there moves nothing.
  reorderKeyResult(a3!, 0, 9999);
  assert.deepEqual([titles(a), titles(b)], [["a3"], ["b2", "a1", "b1", "a2"]]);
  void b1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("Key results: one dropped on another goal moves there with its tasks.");
