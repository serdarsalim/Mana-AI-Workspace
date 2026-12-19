// Run with pnpm exec unrun src/lib/commitment-recurrence.test.ts. Uses a
// temporary SQLite database and never touches Mana's dev or production data.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "mana-commitment-recurrence-"));
process.env.MANA_DASHBOARD_ROOT = process.cwd();
process.env.MANA_DB_PATH = path.join(dir, "test.db");
process.env.MANA_OWNER_LOGIN = "recurrence-test@example.com";

const dbModule = await import("./db");
const {
  createWeeklyCommitment,
  weeklyCommitments,
  setCommitmentDone,
  spawnRecurring,
  deleteCommitmentAndFuture,
  db,
} = dbModule;

try {
  const firstId = createWeeklyCommitment({ week: "2026-W40", title: "Repeat me", recurring: true });
  setCommitmentDone(firstId, true);
  assert.equal(spawnRecurring("2026-W41"), 1);
  const second = weeklyCommitments("2026-W41")[0]!;
  assert.equal(second.done, 0);
  assert.equal(spawnRecurring("2026-W42"), 1);
  const cutoff = weeklyCommitments("2026-W42")[0]!;
  setCommitmentDone(cutoff.id, true);
  assert.equal(spawnRecurring("2026-W43"), 1);

  assert.equal(deleteCommitmentAndFuture(cutoff.id), 2);
  assert.equal(weeklyCommitments("2026-W40")[0]!.done, 1, "an earlier checked result stays checked");
  assert.equal(weeklyCommitments("2026-W41")[0]!.done, 0, "an earlier unchecked result stays unchecked");
  assert.deepEqual(weeklyCommitments("2026-W42"), [], "the selected occurrence is removed");
  assert.deepEqual(weeklyCommitments("2026-W43"), [], "materialised future occurrences are removed");
  assert.equal(spawnRecurring("2026-W44"), 0, "the series cannot regenerate after the cutoff");

  const oneOff = createWeeklyCommitment({ week: "2026-W44", title: "One-off" });
  const progress = dbModule.changeTaskProgress;
  assert.ok(progress(Number(oneOff), 0, 5));
  assert.ok(progress(Number(oneOff), 1));
  assert.ok(dbModule.carryCommitment(oneOff, "2026-W45"));
  assert.equal(dbModule.getCommitment(oneOff)?.weekly_count, 1);
  assert.equal(dbModule.getCommitment(oneOff)?.weekly_target, 5);
  assert.equal(dbModule.getCommitment(oneOff)?.recurring, 0);
  assert.equal(spawnRecurring("2026-W46"), 0);
  assert.equal(deleteCommitmentAndFuture(oneOff), 1);
  assert.deepEqual(weeklyCommitments("2026-W44"), []);

  const goalId = dbModule.createGoal({ title: "Publishing", definition: "Write" });
  const kr = dbModule.createKeyResult({ goalId, title: "Post on LinkedIn 3x/week" });
  const task = Number(createWeeklyCommitment({ week: "2026-W51", goalId, title: "3 LinkedIn posts this week", recurring: true }));
  const read = () => dbModule.getCommitment(task)!;
  assert.equal(read().key_result_id, kr);
  const step = dbModule.changeTaskProgress;
  assert.equal(step(task, 2), false);
  assert.equal(step(task, 0, 0), false);
  assert.ok(step(task, 1));
  assert.ok(step(task, 1));
  assert.equal(read().weekly_count, 2);
  assert.equal(read().done, 0);
  assert.ok(step(task, 1));
  assert.equal(read().done, 1);
  assert.ok(read().completed_at);
  assert.ok(step(task, -1));
  assert.equal(read().completed_at, null);
  assert.ok(step(task, 0, 4));
  assert.equal(spawnRecurring("2026-W52"), 1);
  const copy = weeklyCommitments("2026-W52")[0]!;
  assert.equal(copy.weekly_target, 4);
  assert.equal(copy.weekly_count, 0);
  assert.equal(read().weekly_count, 2);
  dbModule.patchCommitment(task, { goalId: null });
  assert.equal(read().key_result_id, null);
  dbModule.patchCommitment(task, { goalId });
  assert.equal(read().key_result_id, kr);
  dbModule.patchCommitment(task, { keyResultId: null });
  assert.equal(read().key_result_id, null);
  dbModule.createKeyResult({ goalId, title: "Post on LinkedIn monthly" });
  dbModule.patchCommitment(task, { goalId });
  assert.equal(read().key_result_id, null, "ambiguous results stay unlinked");
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}

console.log("Recurring commitment deletion preserves history and removes the cutoff forward.");
