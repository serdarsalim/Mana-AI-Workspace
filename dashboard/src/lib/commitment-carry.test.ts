// Monday pull and weekly repeat together (Alex, 2026-11-29: a repeating task
// duplicated or broke "always on a Monday when I click pull from last week").
// Run with pnpm exec unrun src/lib/commitment-carry.test.ts. Uses a temporary
// SQLite database and never touches Mana's dev or production data.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "mana-commitment-carry-"));
process.env.MANA_DASHBOARD_ROOT = process.cwd();
process.env.MANA_DB_PATH = path.join(dir, "test.db");
process.env.MANA_OWNER_LOGIN = "carry-test@example.com";

const {
  createWeeklyCommitment, weeklyCommitments, setCommitmentDone, spawnRecurring, carryOverUndone,
  carryableUndone, setCommitmentRecurring, carryCommitment, doneByWeek, createGoal, createKeyResult, runAsUser, db,
} = await import("./db");

// Each case runs as its own user, so one case's repeating task can't spawn into another's weeks.
let n = 0;
const own = (name: string, fn: () => void) => test(name, () => runAsUser(`case${++n}@example.com`, fn));

after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const titles = (week: string) => weeklyCommitments(week as never).map((c) => `${c.title}${c.done ? " ✓" : ""}`).sort();
const W = (n: number) => `2030-W${String(n).padStart(2, "0")}` as never;

own("Monday: opening the week, then pulling, leaves one copy of a missed repeating task", () => {
  const r = createWeeklyCommitment({ week: W(10), title: "Gym", recurring: true });
  createWeeklyCommitment({ week: W(10), title: "Call Jordan" });
  // Opening the new week makes this week's copy first (as the Weekly tab does).
  assert.equal(spawnRecurring(W(11)), 1);
  assert.deepEqual(carryableUndone(W(10), W(11)).map((c) => c.title), ["Call Jordan"], "the pull button counts only the one-off");
  assert.equal(carryOverUndone(W(10), W(11)), 1);
  assert.deepEqual(titles(W(11)), ["Call Jordan", "Gym"]);
  assert.deepEqual(titles(W(10)), ["Gym"], "last week keeps its copy, unticked, as the week it was missed");
  assert.equal(weeklyCommitments(W(10))[0]!.id, r);
});

own("a pull before the week was opened still gives one copy", () => {
  createWeeklyCommitment({ week: W(20), title: "Review pipeline", recurring: true });
  assert.equal(carryOverUndone(W(20), W(21)), 0);
  assert.deepEqual(titles(W(21)), ["Review pipeline"]);
  assert.equal(spawnRecurring(W(21)), 0, "opening the week afterwards adds nothing");
  assert.deepEqual(titles(W(21)), ["Review pipeline"]);
});

own("several Mondays in a row: one copy a week, done or not", () => {
  createWeeklyCommitment({ week: W(30), title: "Post on LinkedIn", recurring: true });
  for (let w = 31; w <= 34; w++) {
    spawnRecurring(W(w));
    carryOverUndone(W(w - 1), W(w));
    assert.deepEqual(titles(W(w)), ["Post on LinkedIn"], `week ${w}`);
    if (w % 2) setCommitmentDone(weeklyCommitments(W(w))[0]!.id, true);
  }
  assert.deepEqual(titles(W(33)), ["Post on LinkedIn ✓"]);
  assert.deepEqual(titles(W(34)), ["Post on LinkedIn"]);
});

own("a task done last week isn't pulled and the series carries on", () => {
  const r = createWeeklyCommitment({ week: W(40), title: "Invoice", recurring: true });
  setCommitmentDone(r, true);
  spawnRecurring(W(41));
  assert.equal(carryOverUndone(W(40), W(41)), 0);
  assert.deepEqual(titles(W(40)), ["Invoice ✓"]);
  assert.deepEqual(titles(W(41)), ["Invoice"]);
});

own("turning repeat off on last week's copy stops the series, this week's copy included", () => {
  const r = createWeeklyCommitment({ week: W(45), title: "Standup", recurring: true });
  spawnRecurring(W(46));
  setCommitmentRecurring(r, false);
  assert.equal(weeklyCommitments(W(46))[0]!.recurring, 0);
  assert.equal(spawnRecurring(W(47)), 0);
  assert.deepEqual(titles(W(47)), []);
  // Its unfinished copy in the new week is a plain task now, and still nothing doubles.
  assert.equal(carryOverUndone(W(45), W(46)), 0, "last week's copy stays: this week already has one");
  assert.deepEqual(titles(W(46)), ["Standup"]);
});

own("a plain unfinished task still moves on a pull", () => {
  createWeeklyCommitment({ week: W(50), title: "Renew domain" });
  assert.equal(carryOverUndone(W(50), W(51)), 1);
  assert.deepEqual(titles(W(50)), []);
  assert.deepEqual(titles(W(51)), ["Renew domain"]);
});

own("each pull counts, so a task pulled week after week stands out", () => {
  const id = createWeeklyCommitment({ week: W(60), title: "Write the case study" });
  for (let w = 61; w <= 63; w++) carryOverUndone(W(w - 1), W(w));
  assert.equal(weeklyCommitments(W(63))[0]!.carried, 3);
  assert.equal(weeklyCommitments(W(63))[0]!.id, id);
});

own("a repeating task moved on by hand never counts as pulled", () => {
  const id = createWeeklyCommitment({ week: W(70), title: "Weekly review", recurring: true });
  carryCommitment(id, W(71));
  carryCommitment(id, W(72));
  assert.equal(weeklyCommitments(W(72))[0]!.carried, 0);
});

own("an exact preplanned task becomes the occurrence without losing its completion or position", () => {
  const series = createWeeklyCommitment({ week: W(10), title: "3 LinkedIn posts this week", recurring: true });
  createWeeklyCommitment({ week: W(11), title: "Check inbox" });
  const planned = createWeeklyCommitment({ week: W(11), title: "3 LinkedIn posts this week" });
  setCommitmentDone(planned, true);
  const before = weeklyCommitments(W(11))[1]!;

  assert.equal(spawnRecurring(W(11)), 1);
  assert.equal(spawnRecurring(W(11)), 0, "reopening the week does not insert another occurrence");
  assert.deepEqual(weeklyCommitments(W(11))[1], { ...before, series_id: series, recurring: 1 });
  assert.equal(spawnRecurring(W(12)), 1);
  assert.equal(weeklyCommitments(W(12))[0]!.done, 0, "completion applies only to its own week");
});

own("turning on Repeat for a matching planned row links it to the series", () => {
  const series = createWeeklyCommitment({ week: W(10), title: "LinkedIn", recurring: true });
  const planned = createWeeklyCommitment({ week: W(12), title: "LinkedIn" });
  setCommitmentRecurring(planned, true);
  assert.equal(weeklyCommitments(W(12))[0]!.series_id, series);
  assert.equal(spawnRecurring(W(11)), 1, "linking a future week still allows an earlier occurrence");
  assert.equal(spawnRecurring(W(12)), 0);
  assert.equal(carryCommitment(planned, W(11)), false, "moving onto another occurrence is rejected");
  assert.equal(weeklyCommitments(W(12))[0]!.id, planned);
});

own("ambiguous and recently added same-title tasks stay separate", () => {
  const series = createWeeklyCommitment({ week: W(10), title: "Repeated title", recurring: true });
  createWeeklyCommitment({ week: W(11), title: "Repeated title" });
  createWeeklyCommitment({ week: W(11), title: "Repeated title" });
  assert.equal(spawnRecurring(W(11)), 1);
  assert.equal(weeklyCommitments(W(11)).filter(c => c.series_id === null).length, 2);

  const recent = createWeeklyCommitment({ week: W(12), title: "Repeated title" });
  db.prepare("UPDATE weekly_commitments SET created_at = ? WHERE id = ?").run(Date.UTC(2030, 3, 1) / 1000, recent);
  assert.equal(spawnRecurring(W(12)), 1);
  assert.equal(weeklyCommitments(W(12)).find(c => c.id === recent)!.series_id, null);
  assert.equal(weeklyCommitments(W(12)).filter(c => c.series_id === series).length, 1);
  assert.throws(
    () => db.prepare("UPDATE weekly_commitments SET series_id = ? WHERE id = ?").run(series, recent),
    /UNIQUE constraint failed/,
  );
});

own("a one-off already planned into this week isn't pulled in on top of itself", () => {
  // Planned ahead as separate copies, one per week, never set to repeat.
  createWeeklyCommitment({ week: W(20), title: "3 LinkedIn posts" });
  createWeeklyCommitment({ week: W(21), title: "3 LinkedIn posts" });
  createWeeklyCommitment({ week: W(20), title: "Call Jordan" });
  assert.deepEqual(carryableUndone(W(20), W(21)).map((c) => c.title), ["Call Jordan"]);
  assert.equal(carryOverUndone(W(20), W(21)), 1);
  assert.deepEqual(titles(W(21)), ["3 LinkedIn posts", "Call Jordan"]);
  assert.deepEqual(titles(W(20)), ["3 LinkedIn posts"], "last week's copy stays as the week it was missed");
});

own("tasks finished per goal and week: linked straight or through a key result, ticked ones only", () => {
  const goal = Number(createGoal({ title: "Ship the shop", definition: "Orders come in" } as never));
  const other = Number(createGoal({ title: "Read more", definition: "A book a month" } as never));
  const kr = Number(createKeyResult({ goalId: goal, title: "Checkout works" }));
  const add = (week: number, title: string, link: object, done = true) =>
    setCommitmentDone(Number(createWeeklyCommitment({ week: W(week), title, ...link })), done);
  add(40, "Too long ago", { goalId: goal });
  add(41, "Write the copy", { goalId: goal });
  add(41, "Test a payment", { keyResultId: kr });
  add(42, "Fix the receipt", { goalId: goal });
  add(42, "Never got to it", { goalId: goal }, false);
  add(42, "No goal", {});
  assert.deepEqual(doneByWeek(W(41)).get(goal), { [W(41)]: 2, [W(42)]: 1 });
  assert.equal(doneByWeek(W(41)).get(other), undefined, "a goal with nothing finished isn't listed");
});
