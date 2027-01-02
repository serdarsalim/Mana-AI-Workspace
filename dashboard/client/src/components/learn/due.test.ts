/** What he reads about the days on a path, from long before the first one until after the last.
 * Run: npx unrun client/src/components/learn/due.test.ts */
import assert from "node:assert/strict";
import { nextPrize, pace, type LearnPath, type Try } from "../../../../src/learn-path";
import { stands, takes, today, waits, wants } from "./due";

/** One prize a month. Each hangs on the one stop of its chapter. */
const pathOf = (...prizes: [name: string, by?: string][]): LearnPath => ({ title: "Ten minutes", goal: "Give a talk.", chapters: prizes.map(([name, by], i) => ({ id: `c${i}`, title: "Later", skill: "Do it", prize: { name, thing: "gift" }, ...(by ? { by } : {}), stops: [{ id: `s${i}`, kind: "do", title: "Do it", minutes: 45, test: true, planned: true }] })) });
const path = pathOf(["An opening you can use", "2027-01-31"], ["Three stories to tell", "2027-02-28"], ["A film, and what they said about it", "2027-03-31"]);
/** The first n prizes are in his bag. */
const has = (n: number): Try[] => Array.from({ length: n }, (_, i) => ({ id: i, stop: `s${i}`, score: 1, parts: { done: 1 }, at: i }));
const plain = (s: string): string => s.replaceAll("\u00a0", " ").trim();
const bag = (now: string, n = 0, p = path): string => plain(stands(pace(p, has(n), now)!, p.chapters.length, now).join(" "));
const list = (now: string, n = 0): string => plain(wants(nextPrize(path, has(n))!, now));

assert.equal(today(new Date(2027, 0, 2, 23, 59)), "2027-01-02");
assert.equal(today(new Date(2027, 11, 31, 0, 1)), "2027-12-31");

// ── On top of his bag ──
assert.equal(bag("2027-01-02"), "On pace. Next: “An opening you can use”, 29 days left.");
assert.equal(bag("2027-01-29"), "On pace. Next: “An opening you can use”, 2 days left.");
assert.equal(bag("2027-01-30"), "On pace. Next: “An opening you can use”, due tomorrow.");
assert.equal(bag("2027-01-31"), "On pace. Next: “An opening you can use”, due today.");
assert.equal(bag("2027-02-01"), "1 outcome is overdue. “An opening you can use” was due on 31 Jan.");
assert.equal(bag("2027-02-01", 1), "On pace. Next: “Three stories to tell”, 27 days left.");
assert.equal(bag("2027-03-01"), "2 outcomes are overdue. The first, “An opening you can use”, was due on 31 Jan.");
assert.equal(bag("2027-04-01", 2), "1 outcome is overdue. “A film, and what they said about it” was due on 31 Mar.", "the day after the last one");
for (const now of ["2027-01-02", "2027-04-01"]) assert.equal(bag(now, 3), "All 3 outcomes are in your bag.");
assert.equal(bag("2027-01-02", 1, pathOf(["A talk", "2027-01-31"])), "The outcome is in your bag.");

// ── Under each prize ──
const under = (now: string, by: string): string[] => [waits(true, by, now), waits(false, by, now)].map(plain);
for (const now of ["2027-01-02", "2027-01-31"]) assert.deepEqual(under(now, "2027-01-31"), ["Next, by 31 Jan", "Later, by 31 Jan"]);
assert.deepEqual(under("2027-02-01", "2027-01-31"), ["Next, was due on 31 Jan", "Was due on 31 Jan"]);
assert.deepEqual(under("2027-12-30", "2028-01-31"), ["Next, by 31 Jan 2028", "Later, by 31 Jan 2028"], "another year is named");
assert.deepEqual([undefined, "2027-01-31", "2027-01-30"].map((by) => plain(takes(by, "2027-01-31"))), ["You take this with you", "You take this with you, by 31 Jan", "It was due on 30 Jan"]);

// ── In the list of his paths ──
assert.equal(list("2027-01-31"), "Next: “An opening you can use”, by 31 Jan");
assert.equal(list("2027-02-01"), "1 outcome is overdue. “An opening you can use” was due on 31 Jan.");
assert.equal(list("2027-03-01"), "2 outcomes are overdue. The first, “An opening you can use”, was due on 31 Jan.");
assert.equal(list("2027-03-01", 2), "Next: “A film, and what they said about it”, by 31 Mar");
assert.deepEqual([nextPrize(path, has(3)), nextPrize(pathOf(["A talk"]), [])], [undefined, undefined], "nothing to say when he has them all, or without days");

console.log("learn due: ok");
