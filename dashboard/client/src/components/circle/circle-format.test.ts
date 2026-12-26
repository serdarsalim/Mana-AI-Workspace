import assert from "node:assert/strict";
import { ago, dayText, every, findPeople, initials, lastText, offered, reasonText, roleLine } from "./circle-format";

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime() / 1000;
const now = at(2026, 12, 24, 1);
assert.equal(ago(at(2026, 12, 23, 23), now), "yesterday", "two hours ago, but the day before");
assert.equal(ago(at(2026, 12, 24, 0), now), "today");
assert.equal(ago(at(2026, 12, 19), now), "5 days ago");
assert.equal(ago(at(2026, 12, 10), now), "2 weeks ago");
assert.equal(ago(at(2026, 6, 26), now), "5 months ago");
assert.equal(ago(at(2025, 12, 20), now), "1 year ago");
assert.equal(dayText("2026-06-30", now), "30 June");
assert.equal(dayText("2027-01-02", now, true).endsWith("2027"), true);
assert.equal(roleLine({ title: "Product Leader, Nartio", company: "Nartio" }), "Product Leader, Nartio");
assert.equal(roleLine({ title: "Founder", company: "Marble Crust" }), "Founder, Marble Crust");
assert.equal(roleLine({ title: null, company: "Marble Crust" }), "Marble Crust");
assert.equal(initials("Azra"), "AZ");
assert.equal(initials("Öykü Can Şahin"), "ÖŞ");
assert.deepEqual(offered("Ida Demir", ["Deniz Gürsoy", "Elif", "Ida Lila"], new Set(["Deniz Gürsoy"])), ["Ida Lila", "Elif"]);

assert.deepEqual([3, 6, 9, 14, 18, 23, 25, 37, 48, 90, 200, 400].map(every),
  ["every few days", "every week", "every week", "every 2 weeks", "every 3 weeks", "every 3 weeks", "every month", "every month", "every 2 months", "every 3 months", "every 7 months", "every year"]);
const her = { last_talked_at: at(2026, 11, 5), last_met_at: at(2026, 6, 1), next_meet_date: null, usual_days: 16 };
assert.equal(lastText(her, now), "Talked 7 weeks ago");
assert.equal(lastText({ ...her, last_met_at: at(2026, 12, 22) }, now), "Met 2 days ago");
const why = (reason: Parameters<typeof reasonText>[1]) => reasonText(her, reason, "Every 3 months", now);
assert.equal(why({ why: "usual", by: 1.2 }), "Talked 7 weeks ago, usually every 2 weeks");
assert.equal(why({ why: "rhythm", by: 1.2 }), "Talked 7 weeks ago, you want every 3 months");
assert.equal(why({ why: "planned", day: "2026-12-24" }), "You planned to catch up today");
assert.equal(why({ why: "planned", day: "2026-12-01" }), "You planned to catch up on 1 December");

const people = [{ name: "Işıl Öztürk", job: "Baker" }, { name: "Gül Baker", job: null }, { name: "Ida Lila", job: "Nurse in Izmir" }];
const find = (q: string) => findPeople(people, q, (p) => [p.job]).map((p) => p.name);
assert.deepEqual(find("isil"), ["Işıl Öztürk"], "typed without the Turkish letters");
assert.deepEqual(find("baker"), ["Gül Baker", "Işıl Öztürk"], "names first, then what they do");
assert.deepEqual([find("ida izmir"), find("ida baker"), find("  ")], [["Ida Lila"], [], people.map((p) => p.name)]);
console.log("circle-format.test.ts passed");
