// Run: pnpm test (from dashboard/)
// Learn in a chat: what the chat gets to read about a path, that no answer is in it, and what its markers do. In dev
// mode, so asking for a path is refused before anything could start. No model call, no network.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dashboard = fileURLToPath(new URL("../../", import.meta.url)), temp = mkdtempSync(join(tmpdir(), "mana-learn-chat-test-")), learn = join(temp, "code/tools/learn");
const A = "SECRET ANSWER";
const path = (title: string) => ({
  title, goal: "Make one point in 90 seconds.", chapters: [
    { id: "one", title: "One point", skill: "Say one thing and stop.", prize: { name: "A 60-second talk", thing: "mic" }, stops: [
      { id: "see", kind: "watch", title: "See it done", minutes: 4, video: "Unzc731iCUY", by: "Patrick Winston", from: 265, to: 621, asks: [{ ask: "How does he begin?", options: [`${A} 1`, `${A} 2`], right: 0, why: A }] },
      { id: "meet", kind: "talk", title: "Meet her", minutes: 6, who: { look: "manager", name: "Margit", about: "runs a hotel" }, opening: A, turns: 4, facts: ["a", "b", "c"].map((id) => ({ id, text: A })), questions: Array.from({ length: 9 }, (_, i) => ({ id: `q${i}`, text: A, reply: A, ...(i < 3 ? { finds: ["abc"[i]] } : {}) })), offers: [{ text: A, right: true, reply: A }, { text: A, reply: A }] },
      { id: "say", kind: "speak", title: "Say it", minutes: 5, test: true, ask: "Explain it to a hotel owner.", to: ["hotelier"], seconds: [40, 90], points: ["The point", "One example"], tip: "Stop after each point." },
    ] },
    { id: "two", title: "For real", skill: "Do it for somebody.", prize: { name: "One tool", thing: "tools" }, stops: [
      { id: "ship", kind: "do", title: "Ship it", minutes: 60, ask: "Build one small thing.", steps: ["Build it", "Show it"], proof: "link", saves: true },
      { id: "later", kind: "teach", title: "Teach it", minutes: 15, planned: true, test: true },
    ] },
  ],
});
try {
  mkdirSync(join(learn, "paths"), { recursive: true });
  for (const file of ["tool.json", "schema.sql"]) cpSync(join(dashboard, "../tools/learn", file), join(learn, file));
  writeFileSync(join(learn, "paths", "talk-well.json"), JSON.stringify(path("Talk well")));
  mkdirSync(join(temp, "data"));
  Object.assign(process.env, { MANA_DATA_ROOT: join(temp, "data"), MANA_DB_PATH: ":memory:", MANA_DASHBOARD_ROOT: dashboard, MANA_CODE_ROOT: join(temp, "code"), MANA_UPLOAD_DIR: join(temp, "uploads"), MANA_ENV: "dev" });
  const { db, runAsUser } = await import("./db");
  await import("./tools");
  const { parseOpsMarker } = await import("./ops-marker");
  const { learnOp, learnState } = await import("./learn-chat");
  const { addTry, learnPaths, openPath, replacePath, savePath } = await import("./learn-paths");
  const alice = <T>(fn: () => T) => runAsUser("alice@example.test", fn), bob = <T>(fn: () => T) => runAsUser("bob@example.test", fn);
  /** A marker the way the chat writes it. */
  const run = (body: string, as = alice) => { const { verb, args } = parseOpsMarker(body)!; return as(() => learnOp(verb, args)); }, done = { action: "refresh", learn: true };

  // Nothing yet: it can offer the ready-made one, and start it.
  assert.match(alice(() => learnState()), /path they have open\nNone\.\n\n## Ready to start\n- starter=talk-well Talk well: Make one point in 90 seconds\. 5 stops, 90 minutes\./);
  assert.deepEqual(run("start-path starter=talk-well"), done);
  const id = alice(learnPaths).open!.id;
  assert.ok(!alice(() => learnState()).includes("## Ready to start"), "he has it now");

  // What it reads: where every stop stands, the tasks of the chapter that is next, and no answer to anything.
  alice(() => addTry(id, { stop: "see", parts: { right: 1, of: 1 } }));
  for (const wpm of [205, 150]) alice(() => addTry(id, { stop: "say", parts: { seconds: 60, wpm, pauses: 9, melody: 3.4 } }));
  let state = alice(() => learnState());
  assert.ok(!state.includes(A), "the answers stay on the page");
  for (const line of [
    `path=${id} Talk well: Make one point in 90 seconds.`, "2 of 5 stops done. Next: Meet her (stop=meet)",
    "1. One point (chapter=one): Say one thing and stop. Leaves them with: A 60-second talk (they have it)",
    "   [x] See it done (stop=see, video, 4 min) best 100% in 1 try | Patrick Winston, https://www.youtube.com/watch?v=Unzc731iCUY&t=265s. Look out for: How does he begin?",
    "   [ ] Meet her (stop=meet, client meeting, 6 min) | Margit runs a hotel",
    "   [x] Say it (stop=say, on stage, 5 min, the test) best 100% in 2 tries | Explain it to a hotel owner. Points: The point; One example. 40 to 90 seconds",
    "   [ ] Ship it (stop=ship, in real life, 60 min)", "   [ ] Teach it (stop=later, teaching somebody, 15 min, the test, only planned)",
    "- Pace: first 205, now 150 words a minute (good: 125 to 170), better than the first time",
  ]) assert.ok(state.split("\n").includes(line), `${line}\n\nin\n\n${state}`);
  // He looks at the other chapter: its tasks are written out instead.
  state = alice(() => learnState("Learning path “Talk well”, chapter “For real”, stop “Ship it” (In real life)"));
  assert.ok(state.includes("| Build one small thing. Steps: Build it; Show it") && !state.includes("Margit"));

  // Done in real life, told in the chat. Nothing else can be talked past the page.
  assert.deepEqual(run(`did-it path=${id} stop=ship who="Ayşe" link="https://example.com/tool" before=240 after=15`), done);
  const shipped = alice(() => openPath(id)).tries.at(-1)!;
  assert.deepEqual({ ...shipped, id: 0, at: 0 }, { id: 0, stop: "ship", score: 1, parts: { done: 1, before: 240, after: 15, saved: 225 }, at: 0, who: "Ayşe", link: "https://example.com/tool" });
  assert.match(alice(() => learnState()), /- Time saved for real people: 225 minutes a week/);
  for (const [marker, why] of [
    [`did-it path=${id} stop=say`, /Only a stop in real life/], [`did-it path=${id} stop=later`, /isn't in this path yet/], [`did-it path=${id} stop=nothing`, /isn't in this path yet/], [`did-it path=${id} stop=ship before=many after=2`, /minutes a week/],
    [`did-it path=${id} stop=ship link=ftp://example.com`, /starts with https/], ["did-it stop=ship", /Say which one: path=ID/], ["open-path path=99", /isn't here/], ["start-path starter=nothing", /no ready-made path/], [`write-chapter path=${id} chapter=nine`, /isn't in this path/],
    ["write-path minutes=15", /Say what you want to be able to do/], ["write-path minutes=15 | Hold a room of 50 without notes", /can't reach Claude/], [`write-chapter path=${id} chapter=two`, /can't reach Claude/],
  ] as const) { const r = run(marker); assert.ok(r?.action === "error" && why.test(r.error), `${marker}: ${JSON.stringify(r)}`); }
  assert.equal(alice(() => openPath(id)).tries.length, 4, "none of those left anything behind");
  assert.equal(run("add-goal | Not Learn's"), null);

  // Which path the page opens on, away and back.
  const second = alice(() => savePath(path("Second"))).id;
  assert.match(alice(() => learnState()), new RegExp(`path=${second} Second[^]*## Their other paths\\n- path=${id} Talk well: 3 of 5 stops done`));
  assert.deepEqual([run(`open-path path=${id}`), alice(learnPaths).open?.id], [done, id]);
  assert.deepEqual([run(`put-path-away path=${second}`), alice(learnPaths).paths.length], [done, 1]);
  assert.deepEqual([run(`bring-path-back path=${second}`), alice(learnPaths).paths.length], [done, 2]);

  // Three at a time: the chat is told, has nothing left to offer, and a fourth is refused in the words of the page.
  alice(() => savePath(path("Third")));
  state = alice(() => learnState());
  assert.ok(state.includes("They have 3 paths going") && !state.includes("## Ready to start"));
  assert.deepEqual(run("start-path starter=talk-well"), { action: "error", error: "Three paths at a time. Finish one or put one away, then start the next." });
  assert.equal(alice(learnPaths).paths.length, 3);

  // On a path with days the coach knows where they stand. One without says nothing about it.
  assert.ok(!state.includes("Schedule:") && !state.includes(", due "));
  const carol = <T>(fn: () => T) => runAsUser("carol@example.test", fn), { chapters, ...rest } = path("Six months"), dated = { ...rest, chapters: chapters.map((c, i) => ({ ...c, by: ["2027-01-31", "2027-02-28"][i] })) };
  const own = carol(() => savePath(dated)).id, on = (today: string) => carol(() => learnState("", today)).split("\n"), says = (today: string) => on(today).find((l) => l.startsWith("Schedule:"));
  assert.ok(on("2027-01-15").includes("2. For real (chapter=two): Do it for somebody. Leaves them with: One tool, due 2027-02-28"));
  for (const [today, line] of [
    ["2027-01-15", "on pace. Next outcome: A 60-second talk, due 2027-01-31, in 16 days."], ["2027-01-30", "on pace. Next outcome: A 60-second talk, due 2027-01-31, in 1 day."], ["2027-01-31", "on pace. Next outcome: A 60-second talk, due 2027-01-31, today."],
    ["2027-02-01", "1 outcome overdue. Next outcome: A 60-second talk, due 2027-01-31, 1 day ago."], ["2027-03-01", "2 outcomes overdue. Next outcome: A 60-second talk, due 2027-01-31, 29 days ago."],
  ]) assert.equal(says(today!), `Schedule: ${line}`);
  carol(() => addTry(own, { stop: "say", parts: { seconds: 60, wpm: 150, pauses: 9, melody: 3.4 } }));
  assert.ok(on("2027-02-01").includes("1. One point (chapter=one): Say one thing and stop. Leaves them with: A 60-second talk, due 2027-01-31 (they have it)"));
  assert.equal(says("2027-02-01"), "Schedule: on pace. Next outcome: One tool, due 2027-02-28, in 27 days.");
  carol(() => replacePath(own, { ...dated, chapters: dated.chapters.slice(0, 1) }));
  assert.equal(says("2027-03-01"), "Schedule: they have every outcome of this path.");
  assert.match(carol(() => learnState()), /\nSchedule: /, "without a day it takes today");

  // Somebody else neither reads it nor touches it.
  assert.ok(!bob(() => learnState()).includes(`path=${id} `));
  assert.equal(run(`did-it path=${id} stop=ship`, bob as typeof alice)?.action, "error");
  db.close();
  console.log("learn-chat: ok");
} finally { rmSync(temp, { recursive: true, force: true }); }
