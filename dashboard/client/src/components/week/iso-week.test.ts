// Run with pnpm exec unrun client/src/components/week/iso-week.test.ts from dashboard/.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMonthRows, formatWeekLabel, shiftIsoWeek } from "./iso-week";

test("weeks step across a year that has 53", () => {
  assert.equal(shiftIsoWeek("2026-W53" as never, 1), "2027-W01");
  assert.equal(shiftIsoWeek("2027-W01" as never, -1), "2026-W53");
  assert.equal(shiftIsoWeek("2026-W52" as never, -11), "2026-W41");
});

test("a month shows only the weeks it touches", () => {
  const december = buildMonthRows(2026, 11);
  assert.equal(december.length, 5);
  assert.equal(december[0]!.week, "2026-W49");
  assert.equal(december.at(-1)!.week, "2026-W53");
  assert.ok(formatWeekLabel("2026-W52" as never).startsWith("Dec 21"));
});
