// The door a learning path comes in through: what is right gets in clean, what is wrong is named with its place.
import assert from "node:assert/strict";
import { best, change, closeness, pace, passMark, proofs, score, standing, stopsOf, VOICE, type StopOf, type Try } from "../learn-path";
import { checkPath, FORMAT } from "./learn-path-check";

const ask = () => ({ ask: "What comes first?", options: ["The point", "The history"], right: 0, why: "People remember what they hear first." });
const good = () => ({
  title: "Speak so people remember", goal: "Make one point in 90 seconds and have it repeated back.",
  chapters: [{
    id: "one", title: "One point", skill: "Say one thing — and stop", prize: { name: "A 60-second talk", thing: "mic" }, extra: "dropped",
    stops: [
      { id: "see", kind: "watch", title: "Watch a talk start", minutes: 6, video: "Unzc731iCUY", by: "Patrick Winston, MIT", from: 60, to: 300, asks: [ask()] },
      { id: "client", kind: "talk", title: "Ask before you offer", minutes: 8, who: { look: "hotelier", name: "Hans", about: "runs a small hotel" }, opening: "We need a chatbot.", turns: 5,
        facts: [{ id: "calls", text: "Calls ring out at dinner time" }, { id: "money", text: "Each missed call costs 120 euros" }, { id: "wife", text: "His wife answers mail at night" }],
        questions: [{ id: "q1", text: "What happened last time a guest couldn't reach you?", reply: "Friday, nobody picked up.", finds: ["calls"], trust: 1 }, { id: "q2", text: "What did that cost you?", reply: "A weekend.", finds: ["money"], after: "q1" }, { id: "q3", text: "Who answers mail?", reply: "My wife, at eleven.", finds: ["wife"] },
          ...[4, 5, 6, 7, 8, 9].map((n) => ({ id: `q${n}`, text: `Weak question ${n}`, reply: "Hm.", trust: -1 }))],
        offers: [{ text: "Answer the phone at dinner time", right: true, reply: "When can you start?" }, { text: "A chatbot", reply: "We'll think about it." }] },
      { id: "say", kind: "speak", title: "Say it", minutes: 5, test: true, ask: "Explain it to a hotel owner.", to: ["hotelier"], seconds: [40, 90], points: ["The point", "One example"], tip: "Stop after each point." },
    ],
  }],
});

const { path, problems } = checkPath(good());
assert.deepEqual(problems, undefined);
assert.equal(path!.chapters[0]!.skill, "Say one thing, and stop", "a long dash becomes a comma");
assert.ok(!("extra" in path!.chapters[0]!), "what the format doesn't know is dropped");

const wrong = (change: (p: ReturnType<typeof good>) => void): string => { const p = good(); change(p); return (checkPath(p).problems ?? []).join("\n"); };
const stop = (p: ReturnType<typeof good>, i: number) => p.chapters[0]!.stops[i] as unknown as Record<string, any>;
assert.match(wrong((p) => { stop(p, 0)["asks"][0].right = 2; }), /stops\[0\]\.asks\[0\]\.right: there is no option 2/);
assert.match(wrong((p) => { stop(p, 0)["video"] = "https://youtu.be/x"; }), /stops\[0\]\.video: not a YouTube video id/);
assert.match(wrong((p) => { stop(p, 1)["questions"][1].after = "nobody"; }), /questions\[1\]\.after/);
assert.match(wrong((p) => { stop(p, 1)["questions"][2].finds = ["calls"]; }), /no question finds wife/);
assert.match(wrong((p) => { stop(p, 1)["offers"][1].right = true; }), /exactly one is right/);
assert.match(wrong((p) => { delete stop(p, 2)["test"]; }), /last stop has to be the chapter's test/);
assert.match(wrong((p) => { stop(p, 2)["id"] = "see"; }), /two stops have the id see/);
assert.match(wrong((p) => { stop(p, 2)["kind"] = "essay"; }), /kind: must be one of/);
assert.ok(checkPath(null).problems!.length > 0 && checkPath("x").problems && checkPath({ chapters: {} }).problems);

// A chapter Claude hasn't written yet only needs its outline.
const later = good();
later.chapters.push({ ...later.chapters[0]!, id: "two", stops: [{ id: "a", kind: "cards", title: "Later", minutes: 5, planned: true }, { id: "b", kind: "teach", title: "Teach it", minutes: 15, test: true, planned: true }] } as never);
assert.equal(checkPath(later).problems, undefined);
for (const word of ["\"watch\"", "\"talk\"", "hotelier", "YouTube id", "\"by\": \"YYYY-MM-DD\"", "When the goal names a day"]) assert.ok(FORMAT.includes(word), `the prompt names ${word}`);

// ── The day a prize is due ──
/** A path of planned chapters a, b, c, one for each day. Their prizes hang on the stops a2, b2, c2. */
const due = (...days: unknown[]) => checkPath({ title: "Ten minutes", goal: "Give a talk by 31 March.", chapters: days.map((by, i) => {
  const id = "abcdefgh"[i]!;
  return { id, title: "Later", skill: "Do it", prize: { name: `Prize ${id}`, thing: "gift" }, by, stops: [{ id: `${id}1`, kind: "cards", title: "Look", minutes: 5, planned: true }, { id: `${id}2`, kind: "do", title: "Do it", minutes: 45, test: true, planned: true }] };
}) });
const dated = due("2027-01-31", "2027-02-28", "2027-03-31").path!, undated = due(undefined, null).path!;
assert.deepEqual(dated.chapters.map((c) => c.by), ["2027-01-31", "2027-02-28", "2027-03-31"], "a planned chapter has one too");
assert.ok(undated.chapters.every((c) => !("by" in c)), "none is fine");
assert.equal(due("2028-02-29", "2028-02-29").problems, undefined, "a leap year, and two prizes on one day");
for (const by of ["2027-02-29", "2027-13-01", "2027-1-31", "31 Jan 2027", "2027-01-31T09:00", "", 20270131, true]) assert.deepEqual(due(by, "2027-02-28").problems, ["chapters[0].by: must be a day on the calendar, written YYYY-MM-DD"], String(by));
assert.deepEqual(due("2027-02-28", "2027-01-31", "2027-03-31").problems, ["chapters[1].by: 2027-01-31 is earlier than 2027-02-28, the day of the chapter before it"]);
assert.deepEqual(due("2027-01-31", undefined, "2027-03-31", null).problems, [1, 3].map((i) => `chapters[${i}].by: missing. Every chapter has a day, or none has`));

// ── Scores ──
const [see, client, say] = stopsOf(path!) as [StopOf<"watch">, StopOf<"talk">, StopOf<"speak">];
assert.equal(score(see, { right: 1, of: 1 }), 1);
assert.equal(score(client, { right: 3, of: 3, fit: 1 }), 1);
assert.ok(score(client, { right: 3, of: 3 }) < .75, "all facts and the wrong offer isn't a pass");
const well = { seconds: 60, wpm: 145, pauses: 9, melody: 3.4 };
assert.equal(score(say, well), 1);
assert.ok(score(say, { ...well, wpm: 205, melody: 1.2 }) < passMark({ kind: "speak" }), "fast and flat fails");
assert.ok(score(say, { ...well, wpm: 180 }) >= passMark(say), "a little fast still passes the test");
assert.equal(closeness(80, VOICE.wpm.good, VOICE.wpm.edge), 0);
assert.ok(closeness(110, VOICE.wpm.good, VOICE.wpm.edge) > .5);

let n = 0;
const did = (s: { id: string }, parts: Record<string, number>, more: Partial<Try> = {}): Try => ({ id: ++n, at: 1000 + n, stop: s.id, parts, score: score(stopsOf(path!).find((x) => x.id === s.id)!, parts), ...more });
const tries = [did(see, { right: 0, of: 1 }), did(see, { right: 1, of: 1 }), did(say, { ...well, wpm: 205, melody: 1.2 }, { take: true }), did(say, well, { take: true })];
assert.equal(best(tries).get("say")!.parts["wpm"], 145);
const at = standing(path!, tries);
assert.deepEqual([[...at.done], at.next?.id, [...at.prizes]], [["see", "say"], "client", ["one"]]);
const lines = proofs(path!, tries);
assert.deepEqual(lines.map((l) => l.id), ["wpm", "pauses", "melody", "right"]);
assert.deepEqual(lines[0]!.points.map((p) => p.value), [205, 145]);
assert.equal(lines[0]!.points[1]!.take, 4);
assert.deepEqual(lines.map(change), [1, 0, 1, 1], "slower counts as better when he was too fast; the same is neither");
assert.equal(change(proofs(path!, [...tries, did(say, { ...well, wpm: 215 })])[0]!), -1);
assert.equal(change(proofs(path!, tries.slice(0, 1))[0]!), 0, "one measurement says nothing yet");
const gone: Try = { id: 0, at: 1, stop: "gone", parts: { ...well, right: 1, of: 1, saved: 60 }, score: 1 };
assert.deepEqual([proofs(path!, [gone, ...tries]), standing(path!, [gone, ...tries])], [lines, at], "a try at a stop the path has lost counts for nothing");

// ── Is he on pace? ──
const has = (...chapters: string[]): Try[] => chapters.map((c) => ({ id: ++n, at: 1000 + n, stop: `${c}2`, parts: { done: 1 }, score: 1 }));
/** The next prize's chapter, the days until it is due, and how many are overdue. */
const on = (today: string, ...done: string[]) => { const p = pace(dated, has(...done), today)!; return [p.next?.id, p.days, p.behind]; };
assert.equal(pace(undated, has("a"), "2027-01-02"), null, "no days, no pace");
assert.deepEqual(pace(dated, [], "2027-01-02"), { next: dated.chapters[0], days: 29, behind: 0 });
assert.deepEqual([on("2027-01-30"), on("2027-01-31"), on("2027-02-01")], [["a", 1, 0], ["a", 0, 0], ["a", -1, 1]], "the day itself still counts");
assert.deepEqual(on("2026-12-31"), ["a", 31, 0], "over new year");
assert.deepEqual(on("2027-02-01", "a"), ["b", 27, 0], "what he has is never late");
assert.deepEqual([on("2027-03-01"), on("2027-04-01")], [["a", -29, 2], ["a", -60, 3]]);
assert.deepEqual(on("2027-03-31", "a", "b"), ["c", 0, 0], "31 days, whatever the clocks do in March");
assert.deepEqual([on("2027-02-01", "b"), on("2027-03-01", "b")], [["a", -1, 1], ["a", -29, 1]], "the second one first: the first is still missing");
for (const today of ["2027-01-02", "2027-04-01"]) assert.deepEqual(pace(dated, has("a", "b", "c"), today), { next: null, days: null, behind: 0 }, "he has them all");
console.log("learn-path: ok");
