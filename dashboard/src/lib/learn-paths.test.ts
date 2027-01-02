// Run: pnpm test (from dashboard/)
// Learning paths on the server: whose they are, what a try is worth, which recordings stay, and what he sees while
// Claude writes. Claude is a stand-in that answers when the test lets it. No model call, no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dashboard = fileURLToPath(new URL("../../", import.meta.url));

// ── A path, small ──
const order = (id: string) => ({ id, kind: "order", title: "Put it in order", minutes: 3, ask: "What comes first?", items: ["Listen", "Ask", "Offer"], why: "People buy from who listened." });
const speak = (id: string) => ({ id, kind: "speak", title: "Say it", minutes: 5, test: true, ask: "Explain it to a hotel owner.", to: ["hotelier"], seconds: [40, 90], points: ["The point", "One example"], tip: "Stop after each point." });
const later = (id: string) => ({ id, kind: "teach", title: "Later", minutes: 15, planned: true });
const chapter = (id: string, stops: object[]) => ({ id, title: "One point", skill: "Say one thing and stop", prize: { name: "A 60-second talk", thing: "mic" }, stops });
const path = (title: string) => ({ title, goal: "Make one point in 90 seconds.", chapters: [chapter("one", [order("steps"), speak("say")]), chapter("two", [later("p1"), { ...later("p2"), test: true }])] });

/** What a call was refused with. */
async function refused(work: () => unknown): Promise<{ status: number; message: string; problems?: string[] }> {
  try { await work(); } catch (e) { if (e instanceof Error && "status" in e) return e as unknown as { status: number; message: string; problems?: string[] }; throw e; }
  throw new Error("it went through");
}

// ── Dev mode: this file again, started below in a process of its own, since the mode is set when a module loads ──
if (process.argv[2] === "dev") {
  const { db } = await import("./db");
  await import("./tools");
  const { DEV } = await import("./dev-mode");
  const { askForChapter, askForPath, learnPaths, savePath } = await import("./learn-paths");
  assert.equal(DEV, true);
  const said = { status: 409, message: "This copy of Mana can't reach Claude. The ready-made paths work without it." };
  const no = async (work: () => unknown) => { const { status, message } = await refused(work); return { status, message }; };
  assert.deepEqual(await no(() => askForPath({ goal: "Speak well" })), said);
  const { id } = savePath(path("Speak"));
  assert.deepEqual(await no(() => askForChapter(id, "two")), said);
  assert.deepEqual(learnPaths().paths.map((p) => p.title), ["Speak"], "a goal nobody can work on leaves nothing behind");
  assert.equal(existsSync(process.env.MANA_CLAUDE_BIN + ".asked"), false, "and nothing was started");
  db.close();
  process.exit(0);
}

const temp = mkdtempSync(join(tmpdir(), "mana-paths-test-"));
const quiet = console.error;
try {
  // Mana's code with only the Learn tool in it, and three ready-made paths of which one can be used.
  const learn = join(temp, "code/tools/learn"), ready = join(learn, "paths"), uploads = join(temp, "uploads");
  mkdirSync(ready, { recursive: true });
  for (const file of ["tool.json", "schema.sql"]) cpSync(join(dashboard, "../tools/learn", file), join(learn, file));
  writeFileSync(join(ready, "talk-well.json"), JSON.stringify(path("Talk well")));
  writeFileSync(join(ready, "broken.json"), JSON.stringify({ ...path("Broken"), goal: "" }));
  writeFileSync(join(ready, "Read me.json"), JSON.stringify(path("Not a name")));
  // Claude waits while the hold file is there. It can't do the goal "Break it".
  const bin = join(temp, "claude"), hold = join(temp, "hold");
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require("node:fs"), prompt = process.argv.at(-1);
fs.appendFileSync(process.argv[1] + ".asked", "x");
process.on("exit", () => fs.appendFileSync(process.argv[1] + ".done", "x"));
while (fs.existsSync(${JSON.stringify(hold)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
const answer = prompt.includes("Break it") ? {} : prompt.includes('reached the chapter "two"') ? ${JSON.stringify(chapter("two", [order("p1"), speak("p2")]))} : ${JSON.stringify(path("Written"))};
console.log(JSON.stringify({ result: JSON.stringify(answer) }));
`, { mode: 0o700 });
  Object.assign(process.env, { MANA_CLAUDE_BIN: bin, MANA_DB_PATH: ":memory:", MANA_DASHBOARD_ROOT: dashboard, MANA_CODE_ROOT: join(temp, "code"), MANA_UPLOAD_DIR: uploads, MANA_ENV: "test" });
  const { db, runAsUser } = await import("./db");
  await import("./tools");   // makes the tables, as the server does on start
  const { makeAiConfig, setAiConfig } = await import("./ai");
  const { checkPath } = await import("./learn-path-check");
  const { addTry, archivePath, askForChapter, askForPath, bringBack, learnPaths, openPath, rangeOf, readTake, replacePath, savePath, saveTake, startReadyMade } = await import("./learn-paths");
  const alice = <T>(fn: () => T) => runAsUser("alice@example.test", fn), bob = <T>(fn: () => T) => runAsUser("bob@example.test", fn);
  const errors: string[] = [];
  console.error = (...a: unknown[]) => { errors.push(a.join(" ")); };

  // ── Paths ──
  assert.deepEqual(alice(learnPaths), { paths: [], open: null, starters: [{ name: "talk-well", title: "Talk well", goal: "Make one point in 90 seconds.", stops: 4, minutes: 38, things: ["mic", "mic"] }] });
  assert.ok(errors.some((e) => /broken\.json can't be used: goal: missing/.test(e)));
  const bad = await refused(() => alice(() => savePath({ ...path("Bad"), chapters: [chapter("one", [order("steps")])] })));
  assert.deepEqual([bad.status, bad.problems], [400, ["chapters[0].stops: 1 given, needs 2 to 7", "chapters[0].stops: the last stop has to be the chapter's test (test: true)"]]);
  for (const name of ["../talk-well", "broken", "Read me", "nothing", 1, null]) assert.equal((await refused(() => alice(() => startReadyMade(name)))).status, 404);
  assert.deepEqual(alice(learnPaths).paths, [], "nothing of that was saved");

  const first = alice(() => startReadyMade("talk-well")), second = alice(() => savePath(path("Second")));
  assert.deepEqual(first, { id: first.id, status: "ready", path: checkPath(path("Talk well")).path, tries: [] });
  assert.equal(alice(learnPaths).open?.id, second.id);
  alice(() => openPath(first.id));
  assert.equal(alice(learnPaths).open?.id, first.id, "the one opened last, within the same second too");
  alice(() => archivePath(second.id));
  alice(() => archivePath(second.id));
  assert.deepEqual(alice(learnPaths).paths.map((p) => p.id), [first.id]);
  assert.equal((await refused(() => alice(() => openPath(second.id)))).status, 404);

  // ── Tries ──
  const well = { seconds: 60, wpm: 145, pauses: 9, melody: 3.4 };
  const sorted = alice(() => addTry(first.id, { stop: "steps", parts: { right: 1, of: 2 }, score: 1, at: 5, who: " Hans ", link: "https://example.com/a" }));
  assert.deepEqual({ ...sorted, at: 0 }, { id: sorted.id, stop: "steps", score: .5, parts: { right: 1, of: 2 }, at: 0, who: "Hans", link: "https://example.com/a" }, "the server says what it is worth");
  assert.ok(Math.abs(sorted.at - Date.now() / 1000) < 5, "and when it was, in seconds");
  const photo = "/api/uploads/0b7c1f7e-5d0c-4a57-9f0e-2f6a4a1f7c11.webp", better = alice(() => addTry(first.id, { stop: "steps", parts: { right: 2, of: 2 }, link: photo }));
  assert.deepEqual([better.score, better.link], [1, photo], "a photo he sent to Mana is proof too");
  assert.deepEqual(alice(learnPaths).paths[0], { id: first.id, title: "Talk well", goal: "Make one point in 90 seconds.", status: "ready", stops: 4, done: 1, updated: alice(learnPaths).paths[0]!.updated });
  assert.deepEqual(alice(() => openPath(first.id)).tries.map((t) => t.score), [.5, 1]);
  const parts = { right: 1, of: 1 };
  for (const body of [
    { stop: "p1", parts }, { stop: "nowhere", parts }, { parts }, { stop: "steps" }, { stop: "steps", parts: [1] }, { stop: "steps", parts: { right: "1" } }, { stop: "steps", parts: { right: null } },
    { stop: "steps", parts: { "a name": 1 } }, { stop: "steps", parts: { ["x".repeat(25)]: 1 } }, { stop: "steps", parts: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`n${i}`, i])) },
    { stop: "steps", parts, who: "x".repeat(61) }, { stop: "steps", parts, link: "http://example.com" }, { stop: "steps", parts, link: "javascript:alert(1)" }, { stop: "steps", parts, link: `https://example.com/${"x".repeat(300)}` },
    { stop: "steps", parts, link: "/api/goals" }, { stop: "steps", parts, link: photo.replace("uploads/", "uploads/../") }, { stop: "steps", parts, link: photo.replace(".webp", ".csv") },
  ]) assert.equal((await refused(() => alice(() => addTry(first.id, body)))).status, 400, JSON.stringify(body).slice(0, 80));
  assert.equal(alice(() => openPath(first.id)).tries.length, 2, "and none of those was written down");

  // ── Recordings ──
  // As the page packs them: 8-bit mu-law, whose fmt chunk is two bytes longer than a plain WAV's.
  const wav = (seconds: number, fill = 0): Buffer => {
    const data = Buffer.alloc(Math.round(8000 * seconds), fill), head = Buffer.alloc(46);
    head.write("RIFF", 0); head.writeUInt32LE(38 + data.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(18, 16); head.writeUInt16LE(7, 20); head.writeUInt16LE(1, 22);
    head.writeUInt32LE(8000, 24); head.writeUInt32LE(8000, 28); head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34); head.write("data", 38); head.writeUInt32LE(data.length, 42);
    return Buffer.concat([head, data]);
  };
  const files = () => existsSync(join(uploads, "learn")) ? readdirSync(join(uploads, "learn")) : [];
  const say = (wpm: number) => alice(() => addTry(first.id, { stop: "say", parts: { ...well, wpm } })).id;
  const one = say(205);
  assert.equal((await refused(() => alice(() => saveTake(one, Buffer.from("not a recording, just a long enough text to look at"))))).status, 400);
  assert.equal((await refused(() => alice(() => saveTake(one, wav(0))))).status, 400);
  assert.equal((await refused(() => alice(() => saveTake(one, Buffer.concat([wav(1), Buffer.alloc(10 * 1024 * 1024)]))))).status, 413);
  assert.deepEqual(files(), []);
  assert.deepEqual(await alice(() => saveTake(one, wav(.1, 1))), { takes: [one] });
  assert.deepEqual(await alice(() => saveTake(one, wav(.2, 9))), { takes: [one] }, "sent again: the first one stays");
  const heard = (id: number) => { const t = alice(() => readTake(id)); return readFileSync(t.file).subarray(t.start, t.end + 1); };
  assert.ok(heard(one).equals(wav(.1, 1)));
  assert.match(files()[0]!, /^[0-9a-f-]{36}\.wav$/);
  assert.equal(statSync(join(uploads, "learn")).mode & 0o777, 0o700);
  assert.equal(statSync(join(uploads, "learn", files()[0]!)).mode & 0o777, 0o600);

  // First, best and the two latest stay. The second one is the best until the fifth, which is as good and newer.
  const [two, three, four, five] = [say(145), say(190), say(200), say(150)];
  for (const [id, stay] of [[two, [one, two]], [three, [one, two, three]], [four, [one, two, three, four]], [five, [one, four, five]]] as const) assert.deepEqual(await alice(() => saveTake(id, wav(.1, id))), { takes: stay });
  assert.equal(files().length, 3);
  assert.ok(heard(four).equals(wav(.1, four)) && heard(five).equals(wav(.1, five)));
  for (const id of [two, three]) assert.equal((await refused(() => alice(() => readTake(id)))).status, 404);
  const spoken = alice(() => openPath(first.id)).tries.filter((t) => t.stop === "say");
  assert.deepEqual(spoken.map((t) => [t.id, t.parts["wpm"], !!t.take]), [[one, 205, true], [two, 145, false], [three, 190, false], [four, 200, true], [five, 150, true]], "every measurement stays");

  // Safari asks for parts.
  const size = wav(.1).length, part = (range?: string) => alice(() => readTake(five, range));
  assert.deepEqual(part().headers, { "content-type": "audio/wav", "content-length": size, "accept-ranges": "bytes", "cache-control": "private, max-age=31536000, immutable" });
  assert.deepEqual([part("bytes=0-1").status, part("bytes=0-1").headers["content-range"], part("bytes=0-1").headers["content-length"]], [206, `bytes 0-1/${size}`, 2]);
  assert.deepEqual([part(`bytes=${size}-`).status, part(`bytes=${size}-`).headers], [416, { "content-range": `bytes */${size}` }]);
  for (const [header, want] of [[undefined, null], ["bytes=2-5", { start: 2, end: 5 }], ["bytes=6-", { start: 6, end: 9 }], ["bytes=-3", { start: 7, end: 9 }], ["bytes=-30", { start: 0, end: 9 }], ["bytes=4-99", { start: 4, end: 9 }], ["bytes=10-", "outside"], ["bytes=-0", "outside"], ["bytes=-", null], ["bytes=0-1,4-5", null], ["items=0-1", null]] as const) assert.deepEqual(rangeOf(header, 10), want, String(header));

  // A copy of the database without the files (dev) offers no recording it doesn't have.
  rmSync(join(uploads, "learn"), { recursive: true });
  assert.ok(alice(() => openPath(first.id)).tries.every((t) => !t.take));
  assert.equal((await refused(() => alice(() => readTake(five)))).status, 404);
  const six = say(150);
  assert.deepEqual(await alice(() => saveTake(six, wav(.1, 6))), { takes: [six] });

  // ── Somebody else ──
  for (const work of [() => openPath(first.id), () => archivePath(first.id), () => bringBack(first.id), () => addTry(first.id, { stop: "steps", parts }), () => askForChapter(first.id, "two"), () => saveTake(six, wav(.1)), () => readTake(six)]) assert.equal((await refused(() => bob(work))).status, 404);
  assert.deepEqual([bob(learnPaths).paths, bob(learnPaths).open], [[], null]);
  assert.equal(alice(() => openPath(first.id)).tries.length, 8);
  alice(() => archivePath(first.id));
  assert.deepEqual(alice(learnPaths).paths.map((p) => p.id), []);
  assert.equal(alice(() => bringBack(first.id)).tries.length, 8, "put away by mistake: everything comes back");
  assert.equal(alice(learnPaths).open?.id, first.id);

  // ── Three at a time ──
  const carol = <T>(fn: () => T) => runAsUser("carol@example.test", fn), whole = (title: string) => ({ ...path(title), chapters: [chapter("one", [order("steps"), speak("say")])] });
  const full = async (work: () => unknown) => { const { status, message } = await refused(() => carol(work)); return [status, message]; }, FULL = [409, "Three paths at a time. Finish one or put one away, then start the next."];
  const [away, ended] = ["One", "Two", "Three"].map((title) => carol(() => savePath(whole(title)).id)) as [number, number, number];
  for (const work of [() => savePath(path("Four")), () => startReadyMade("talk-well"), () => askForPath({ goal: "A fourth" })]) assert.deepEqual(await full(work), FULL, "from the page, a ready-made one, or written by Claude");
  assert.equal(carol(learnPaths).paths.length, 3, "a fourth leaves nothing behind");
  carol(() => archivePath(away));
  const fourth = carol(() => savePath(path("Four")).id);
  assert.deepEqual(await full(() => bringBack(away)), FULL, "its place went to another path");
  // A finished path stays on the list with what it left him, and takes no place. Nor does one that couldn't be written.
  carol(() => addTry(ended, { stop: "steps", parts }));
  carol(() => addTry(ended, { stop: "say", parts: well }));
  assert.equal(carol(() => bringBack(away)).id, away, "one is finished, so there is room again");
  db.prepare("INSERT INTO learn_paths (user_login, title, status, error) VALUES ('carol@example.test', 'Never written', 'failed', 'It failed.')").run();
  assert.deepEqual([carol(learnPaths).paths.length, await full(() => savePath(path("Five")))], [5, FULL]);
  carol(() => archivePath(fourth));
  assert.equal(carol(() => bringBack(fourth)).id, fourth, "put away and undone");
  assert.equal(alice(learnPaths).paths.length, 1, "each person has three of their own");

  // ── While Claude writes ──
  const until = async (what: string, done: () => boolean) => { for (let i = 0; !done(); i++) { assert.ok(i < 1000, what); await new Promise((r) => setTimeout(r, 10)); } };
  const status = (id: number) => alice(learnPaths).paths.find((p) => p.id === id)?.status;
  const count = (what: "asked" | "done") => { try { return readFileSync(`${bin}.${what}`, "utf8").length; } catch { return 0; } };
  for (const body of [{}, { goal: "  " }, { goal: 5 }, { goal: "x".repeat(2001) }, { goal: "Speak", now: "x".repeat(2001) }, { goal: "Speak", minutes: "15" }, { goal: "Speak", minutes: 2 }, { goal: "Speak", minutes: 7.5 }]) assert.equal((await refused(() => alice(() => askForPath(body)))).status, 400);
  setAiConfig(makeAiConfig({ claude: "off", openai: "off" }));
  const off = await refused(() => alice(() => askForPath({ goal: "Speak" })));
  setAiConfig(null);
  assert.deepEqual([off.status, off.message.startsWith("Mana's AI is off"), alice(learnPaths).paths.length], [503, true, 1], "he hears it at once, and no dead path stays behind");
  writeFileSync(hold, "");
  const goal = `Speak well in meetings, ${"and answer questions ".repeat(5)}`.trim();
  const asked = alice(() => askForPath({ goal, now: "I freeze", minutes: 15 }));
  assert.deepEqual(asked, { id: asked.id, status: "writing", path: null, tries: [], brief: { goal, now: "I freeze", minutes: 15 } });
  const listed = alice(learnPaths);
  assert.deepEqual([listed.open?.id, listed.paths[0]!.title, listed.paths[0]!.goal, listed.paths[0]!.stops], [asked.id, "Speak well in meetings, and answer questions and answer que…", goal, 0]);
  assert.equal((await refused(() => alice(() => askForPath({ goal: "Another" })))).status, 409);
  assert.equal((await refused(() => alice(() => askForChapter(first.id, "two")))).status, 409);
  const hers = bob(() => askForPath({ goal: "Bob's own" }));
  // Taken back: he doesn't have to wait for it, and what still comes of it is dropped.
  alice(() => archivePath(asked.id));
  const again = alice(() => askForPath({ goal: "Speak well" }));
  rmSync(hold);
  await until("the path gets written", () => status(again.id) === "ready" && bob(learnPaths).paths[0]!.status === "ready");
  assert.deepEqual(alice(() => openPath(again.id)), { id: again.id, status: "ready", path: checkPath(path("Written")).path, tries: [] });
  assert.equal(bob(() => openPath(hers.id)).path?.title, "Written");
  await until("the one he took back is done too", () => count("asked") === 3 && count("done") === 3);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((db.prepare("SELECT path_json FROM learn_paths WHERE id = ?").get(asked.id) as { path_json: string | null }).path_json, null);

  // A chapter: the path stays playable meanwhile, and his tries stay.
  alice(() => addTry(again.id, { stop: "steps", parts }));
  assert.equal((await refused(() => alice(() => askForChapter(again.id, "three")))).status, 404);
  assert.equal(alice(() => askForChapter(again.id, "one")).writing, undefined, "written already");
  writeFileSync(hold, "");
  const writing = alice(() => askForChapter(again.id, "two"));
  assert.deepEqual([writing.status, writing.writing, writing.path?.title], ["ready", "two", "Written"]);
  assert.equal(alice(() => askForChapter(again.id, "two")).writing, "two", "asked twice, written once");
  alice(() => addTry(again.id, { stop: "say", parts: well }));
  rmSync(hold);
  await until("the chapter gets written", () => !alice(() => openPath(again.id)).writing);
  const done = alice(() => openPath(again.id));
  assert.ok(done.path!.chapters[1]!.stops.every((s) => !("planned" in s)));
  assert.deepEqual([done.tries.length, done.error], [2, undefined]);
  assert.equal(alice(() => addTry(again.id, { stop: "p1", parts })).score, 1);

  // It goes wrong: a path that never was is failed and can be asked for again, a path with a chapter missing stays.
  const broken = alice(() => askForPath({ goal: "Break it" }));
  await until("the path fails", () => status(broken.id) !== "writing");
  assert.deepEqual(alice(() => openPath(broken.id)), { id: broken.id, status: "failed", path: null, tries: [], error: "Mana couldn't write this path. Try again, or say the goal in other words.", brief: { goal: "Break it" } });
  assert.ok(errors.some((e) => e.includes(`writing path ${broken.id} failed: the path still breaks the format`)), "the log says why");
  const half = alice(() => savePath({ ...path("Break it"), goal: "Break it" }));
  alice(() => askForChapter(half.id, "two"));
  await until("the chapter fails", () => !alice(() => openPath(half.id)).writing);
  const missing = alice(() => openPath(half.id));
  assert.deepEqual([missing.status, missing.error, missing.path?.chapters.length], ["ready", "Mana couldn't write the next chapter. Try again.", 2]);
  writeFileSync(hold, "");
  assert.equal(alice(() => askForChapter(half.id, "two")).error, undefined, "trying again starts clean");
  rmSync(hold);
  await until("the chapter fails again", () => !alice(() => openPath(half.id)).writing);

  // ── New content in a path he has ──
  const dora = <T>(fn: () => T) => runAsUser("dora@example.test", fn), row = (id: number) => db.prepare("SELECT * FROM learn_paths WHERE id = ?").get(id) as Record<string, unknown>;
  const same = dora(() => savePath(path("January"))).id, latest = dora(() => savePath(path("Another"))).id;
  const tries = [{ stop: "steps", parts, who: "Hans" }, { stop: "say", parts: well }].map((t) => dora(() => addTry(same, t)));
  db.prepare("UPDATE learn_paths SET brief_json = ?, error = 'The last chapter failed.', updated_at = 5 WHERE id = ?").run(JSON.stringify({ goal: "Speak" }), same);
  // The speaking stop goes and another one comes. A planned one may turn into something else: nobody has tried it.
  const fresh = { ...path("February"), goal: "Give a talk.", chapters: [chapter("one", [order("steps"), speak("aloud")]), chapter("two", [order("p1"), { ...later("p2"), test: true }])] };
  const was = row(same);
  assert.deepEqual(dora(() => replacePath(same, fresh)), { id: same, status: "ready", path: checkPath(fresh).path, tries: [tries[0]] }, "the page gets the tries at the stops that are there");
  const { updated_at: stamped, ...now } = row(same);
  assert.deepEqual({ ...now, updated_at: 5 }, { ...was, title: "February", path_json: JSON.stringify(checkPath(fresh).path), error: null }, "what he asked for and when he opened it stay");
  assert.ok(Math.abs(Number(stamped) - Date.now() / 1000) < 5);
  const all = dora(learnPaths), shown = all.paths.find((p) => p.id === same)!;
  assert.deepEqual([all.open?.id, shown.title, shown.goal, shown.stops, shown.done], [latest, "February", "Give a talk.", 4, 1], "the page still opens on the path he opened last");
  const late = await refused(() => dora(() => addTry(same, { stop: "say", parts: well })));
  assert.deepEqual([late.status, late.message], [400, "This path doesn't have that stop. If it changed since you opened it, open Learn again."], "he was at the stop when it went");
  assert.deepEqual(dora(() => replacePath(same, path("January"))).tries, tries, "its tries aren't: they count again when it is back");

  // What can't be taken changes nothing.
  const kept = row(same), wrong = async (...chapters: object[]) => { const { status, problems } = await refused(() => dora(() => replacePath(same, { ...fresh, chapters }))); return [status, problems]; };
  assert.deepEqual(await wrong(chapter("one", [order("steps")])), [400, ["chapters[0].stops: 1 given, needs 2 to 7", "chapters[0].stops: the last stop has to be the chapter's test (test: true)"]]);
  assert.deepEqual(await wrong(chapter("one", [order("say"), speak("steps")])), [400, ["stop say: has tries as speak, and they would count for this order. Give it an id of its own", "stop steps: has tries as order, and they would count for this speak. Give it an id of its own"]]);
  for (const work of [() => bob(() => replacePath(same, fresh)), () => dora(() => replacePath(99999, fresh))]) assert.equal((await refused(work)).status, 404);
  assert.deepEqual(row(same), kept);
  dora(() => archivePath(same));
  assert.equal((await refused(() => dora(() => replacePath(same, fresh)))).status, 404, "not one he put away");
  assert.deepEqual(dora(() => bringBack(same)).tries, tries);

  // Not while Claude writes on it. His other paths can change meanwhile.
  writeFileSync(hold, "");
  assert.equal(dora(() => askForChapter(latest, "two")).writing, "two");
  assert.equal((await refused(() => dora(() => replacePath(latest, fresh)))).status, 409);
  assert.equal(dora(() => replacePath(same, fresh)).path?.title, "February");
  rmSync(hold);
  await until("the chapter gets written", () => !dora(() => openPath(latest)).writing);
  assert.equal(dora(() => replacePath(latest, fresh)).path?.title, "February");
  // One that couldn't be written gets its content from an agent. With three going nothing is added, so nothing is refused.
  const dead = dora(() => askForPath({ goal: "Break it" })).id;
  await until("the path fails", () => dora(() => openPath(dead)).status === "failed");
  assert.deepEqual(dora(() => replacePath(dead, fresh)), { id: dead, status: "ready", path: checkPath(fresh).path, tries: [] });
  assert.equal(row(dead)["brief_json"], JSON.stringify({ goal: "Break it" }));
  assert.equal((await refused(() => dora(() => savePath(fresh)))).status, 409);
  assert.equal(dora(() => replacePath(same, path("March"))).path?.title, "March");

  // ── What a path wants next, in the list ──
  const next = () => dora(learnPaths).paths.find((p) => p.id === same)!.next;
  assert.equal(next(), undefined, "a path without days");
  dora(() => replacePath(same, { ...path("March"), chapters: [{ ...chapter("one", [order("steps"), speak("loud")]), by: "2027-01-31" }, { ...chapter("two", [order("p1"), speak("film")]), prize: { name: "A film", thing: "film" }, by: "2027-02-28" }] }));
  assert.deepEqual(next(), { name: "A 60-second talk", by: ["2027-01-31", "2027-02-28"] });
  dora(() => addTry(same, { stop: "loud", parts: well }));
  assert.deepEqual(next(), { name: "A film", by: ["2027-02-28"] });
  dora(() => addTry(same, { stop: "film", parts: well }));
  assert.equal(next(), undefined, "he has them all");

  // Mana restarted in the middle: nobody is writing this row any more.
  const { lastInsertRowid } = db.prepare("INSERT INTO learn_paths (user_login, title, status, brief_json, opened_at) VALUES ('alice@example.test', 'Cut off', 'writing', ?, ?)").run(JSON.stringify({ goal: "Speak" }), Math.floor(Date.now() / 1000) + 60);
  const cut = alice(learnPaths);
  assert.deepEqual([cut.open?.id, cut.open?.status, cut.open?.error, cut.open?.brief], [Number(lastInsertRowid), "failed", "The writing stopped before the path was done. Start it again.", { goal: "Speak" }]);
  assert.equal((db.prepare("SELECT status FROM learn_paths WHERE id = ?").get(lastInsertRowid) as { status: string }).status, "failed");

  // ── Dev mode ──
  const env: NodeJS.ProcessEnv = { ...process.env, MANA_ENV: "dev", MANA_DATA_ROOT: join(temp, "dev"), MANA_CLAUDE_BIN: join(temp, "claude-in-dev") };
  for (const name of ["MANA_VAULT_ROOT", "MANA_DB_PATH", "MANA_UPLOAD_DIR", "MANA_PRIVATE_BOOKS_DIR", "MANA_OPENAI_AUTH_PATH", "MANA_PROPOSAL_DIR", "MANA_DASHBOARD_ROOT", "MANA_CODE_ROOT"]) delete env[name];
  cpSync(bin, join(temp, "claude-in-dev"));
  mkdirSync(join(temp, "dev/db"), { recursive: true });
  const dev = spawnSync(join(dashboard, "node_modules/.bin/unrun"), [join(dashboard, "src/lib/learn-paths.test.ts"), "dev"], { cwd: dashboard, env, encoding: "utf8", timeout: 60_000 });
  assert.equal(dev.status, 0, `${dev.stdout}\n${dev.stderr}`.slice(-1500));

  // ── The paths that really come with Mana ──
  const shipped = join(dashboard, "../tools/learn/paths");
  for (const file of existsSync(shipped) ? readdirSync(shipped).filter((f) => f.endsWith(".json")) : []) assert.equal(checkPath(JSON.parse(readFileSync(join(shipped, file), "utf8"))).problems, undefined, file);

  console.log("learn-paths: ok");
} finally {
  console.error = quiet;
  rmSync(temp, { recursive: true, force: true });
}
