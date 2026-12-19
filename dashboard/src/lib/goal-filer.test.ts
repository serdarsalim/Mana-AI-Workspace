// The filer's own logic only; it imports the database module, so point that
// at a throwaway file first.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { FilerGoal } from "./goal-filer";

const dir = mkdtempSync(path.join(tmpdir(), "mana-goal-filer-"));
process.env.MANA_DASHBOARD_ROOT = process.cwd();
process.env.MANA_DB_PATH = path.join(dir, "test.db");
const { filerPrompt, readPick } = await import("./goal-filer");

const goals: FilerGoal[] = [
  { id: 3, title: "A business that pays the bills", definition: "Acme and Globex", keyResults: [{ id: 30, title: "3 Retell businesses on Acme" }] },
  { id: 4, title: "Tell your story", keyResults: [{ id: 40, title: "Post on LinkedIn 3x a week" }] },
];

test("the prompt lists every goal and its open key results with their numbers", () => {
  const p = filerPrompt("DM the Retell posters", goals);
  assert.match(p, /Goal 3: A business that pays the bills \(Acme and Globex\)/);
  assert.match(p, /KR 40: Post on LinkedIn 3x a week/);
  assert.match(p, /Task:\nDM the Retell posters$/);
});

test("a pick names a listed goal, with a key result only from that goal", () => {
  assert.deepEqual(readPick({ goal: 3, kr: 30 }, goals), { goalId: 3, keyResultId: 30 });
  assert.deepEqual(readPick({ goal: "4", kr: null }, goals), { goalId: 4, keyResultId: null });
  assert.deepEqual(readPick({ goal: 3, kr: 40 }, goals), { goalId: 3, keyResultId: null });
});

test("no goal, an unknown goal or no answer files nothing", () => {
  assert.equal(readPick({ goal: null, kr: null }, goals), null);
  assert.equal(readPick({ goal: 99 }, goals), null);
  assert.equal(readPick(null, goals), null);
});
