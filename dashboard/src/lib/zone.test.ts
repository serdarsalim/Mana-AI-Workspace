// Run: pnpm test (from dashboard/)
// Clock arithmetic in a named zone, including a daylight-saving week.
import assert from "node:assert/strict";
import { dayStart, isoWeekStart, isoWeekday, isoWeekName, localYmd, offsetLabel, zonedToSec } from "./zone";

const utc = (y: number, m: number, d: number, h = 0, min = 0) => Date.UTC(y, m - 1, d, h, min) / 1000;

// Singapore: UTC+8 all year.
assert.equal(dayStart("2026-10-05", "Asia/Singapore"), utc(2026, 10, 4, 16));
assert.equal(offsetLabel(utc(2026, 7, 1), "Asia/Singapore"), "+08:00");

// Vienna: summer time ends Sunday 25 Oct 2026, 03:00 → 02:00.
const V = "Europe/Vienna";
assert.equal(offsetLabel(utc(2026, 10, 20), V), "+02:00");
assert.equal(offsetLabel(utc(2026, 10, 27), V), "+01:00");
const mon = isoWeekStart(utc(2026, 10, 25, 12), V); // Sunday after the change
assert.equal(mon, utc(2026, 10, 18, 22)); // Monday 19 Oct, 00:00 CEST
assert.equal(isoWeekStart(utc(2026, 10, 26, 12), V), utc(2026, 10, 25, 23)); // Monday 26 Oct, 00:00 CET
assert.equal(isoWeekday(utc(2026, 10, 25, 22, 30), V), 7); // 23:30 Sunday in Vienna
assert.equal(isoWeekday(utc(2026, 10, 25, 23, 30), V), 1); // 00:30 Monday
assert.equal(zonedToSec(2026, 10, 26, 9, 0, V), utc(2026, 10, 26, 8));
assert.equal(zonedToSec(2026, 10, 19 + 7, 0, 0, V), utc(2026, 10, 25, 23)); // day overflow
assert.equal(localYmd(utc(2026, 12, 31, 23, 30), V), "2027-01-01");
assert.equal(isoWeekName(utc(2026, 12, 31, 23, 30), V), "2026-W53");

console.log("zone tests passed");
