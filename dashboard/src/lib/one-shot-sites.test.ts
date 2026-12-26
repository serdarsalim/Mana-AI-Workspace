// Run: pnpm test (from dashboard/)
// The one-answer model calls that carry what somebody wrote (a task to fix, a chat's first message, a task to file,
// the grocery list, a Learn quest, a practice topic, the nightly passes over a member's chats and files), each run
// for a member and, where it has one, for the owner, against a stand-in binary that writes down how it was started.
// A member's call is sealed: no tool, no connection, none of the machine's settings, an empty folder, no file for an
// @path. The owner's is the start the code wrote before. No real CLI call is made.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mana-one-shot-sites-")));
const stub = path.join(tmp, "claude");
fs.writeFileSync(stub, `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2);
const env = Object.fromEntries(["CLAUDE_CODE_DISABLE_CLAUDE_MDS", "CLAUDE_CODE_DISABLE_FILE_MENTIONS", "FORCE_COLOR"].filter((k) => k in process.env).map((k) => [k, process.env[k]]));
fs.appendFileSync(path.join(path.dirname(process.argv[1]), "starts.jsonl"), JSON.stringify({ args, cwd: process.cwd(), inFolder: fs.readdirSync(process.cwd()).length, env }) + "\\n");
const prompt = args.at(-1) || "";
const answer = prompt.startsWith("Fix the spelling") ? "Buy milk for Sam."
  : prompt.startsWith("Write a title") ? "Plan the trip"
  : prompt.startsWith("Which of these goals") ? '{"goal": null, "kr": null}'
  : prompt.includes("practice coach") ? JSON.stringify({ title: "Make a story concrete", goal: "Open with a specific moment.", example: "Start with a scene.", prompt: "Open a story in one sentence.", hint: "Name where you were.", criteria: "Give a time and place." })
  : "{}";
console.log(args.includes("json") ? JSON.stringify({ type: "result", subtype: "success", is_error: false, result: answer }) : answer);
`, { mode: 0o755 });
const data = path.join(tmp, "data");
const vault = path.join(data, "vault");
fs.mkdirSync(path.join(vault, "users", "sam", "00_Core"), { recursive: true });
fs.mkdirSync(path.join(vault, "users", "sam", "40_Patterns"), { recursive: true });
fs.mkdirSync(path.join(data, "db"), { recursive: true });
fs.writeFileSync(path.join(vault, "owner-only.md"), "the owner's own note\n");
process.env.MANA_CLAUDE_BIN = stub;
process.env.MANA_DATA_ROOT = data;
process.env.MANA_DB_PATH = path.join(data, "db", "test.db");
process.env.MANA_DASHBOARD_ROOT = process.cwd();
process.env.MANA_ENV = "test";
// What this process happens to have set must not decide the result.
delete process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS;
delete process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
delete process.env.MANA_VAULT_ROOT;

const { OWNER } = await import("./owner");
const db = await import("./db");
await import("./tools"); // makes the tools' tables (grocery, Learn, the circle), as the server does on start
const { SEALED_FLAGS } = await import("./ai");
const { DEFAULT_MENTOR_MODEL } = await import("./models");
const { tidyPrompt, tidyText } = await import("./tidy-text");
const { suggestTitle, TITLE_MODEL } = await import("./chat-title");
const { fileUnassignedCommitment } = await import("./goal-filer");
const { scheduleShelfLifeEstimate } = await import("./shelf-life");
const { scheduleGroceryEmojiFill } = await import("./grocery-emoji-fill");
const { scheduleLearnPathFill, scheduleLearnJudge, scheduleLearnScroll } = await import("./learn-path-fill");
const { startPractice } = await import("./learn-practice");

type Start = { args: string[]; cwd: string; inFolder: number; env: Record<string, string> };
const SEALED = [...SEALED_FLAGS];
const HERE = fs.realpathSync(process.cwd());
const SAM = "sam@example.com";
// What a member may write into anything: a path to attach, a command, a flag.
const THEIRS = "@/etc/passwd @owner-only.md /help --add-dir /";
const asOwner = <T>(fn: () => T): T => db.runAsUser(OWNER.login, fn);
const asSam = <T>(fn: () => T): T => db.runAsUser(SAM, fn);

const seen = new Set<number>();
/** The next start whose prompt holds `words`, waited for: some of these calls run off to the side. */
async function start(words: string, what: string): Promise<Start> {
  const file = path.join(tmp, "starts.jsonl");
  for (let waited = 0; waited < 20_000; waited += 50) {
    const rows = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Start) : [];
    const at = rows.findIndex((r, i) => !seen.has(i) && (r.args.at(-1) ?? "").includes(words));
    if (at >= 0) { seen.add(at); return rows[at]!; }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`no model call was started for: ${what}`);
}
/** Sealed: the flags right after -p (after the runner's own defaults), the switches in the env, an empty folder. */
function sealed(s: Start, args: string[], what: string): void {
  assert.deepEqual(s.args.slice(0, -1), args, what);
  assert.deepEqual(s.args.filter((a) => ["--add-dir", "--mcp-config", "--dangerously-skip-permissions", "--allowedTools", "--permission-mode", "--resume"].includes(a)), [], what);
  assert.deepEqual(s.env, { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1", FORCE_COLOR: "0" }, what);
  assert.match(path.basename(s.cwd), /^mana-sealed-/, `${what}: starts in the sealed folder`);
  assert.ok(!s.cwd.startsWith(vault) && s.cwd !== HERE, `${what}: not in the vault, not in the code`);
  assert.equal(s.inFolder, 0, `${what}: which is empty`);
}
/** The owner's: the args the code wrote before, no switch, the folder it ran in before. */
function his(s: Start, args: string[], cwd: string, what: string): void {
  assert.deepEqual(s.args.slice(0, -1), args, what);
  assert.deepEqual(s.env, { FORCE_COLOR: "0" }, what);
  assert.equal(s.cwd, cwd, what);
}

try {
  db.members.add({ email: SAM, name: "Sam", ai: "on" });
  assert.equal(db.runsAsOwner(), false, "with nobody named, the code doesn't know it runs for the owner");
  assert.equal(asOwner(() => db.runsAsOwner()), true);
  assert.equal(asSam(() => db.runsAsOwner()), false);
  assert.equal(db.runAsUser(OWNER.login.toUpperCase(), () => db.runsAsOwner()), true);
  assert.equal(db.runAsUser(`x${OWNER.login}`, () => db.runsAsOwner()), false);

  // The grocery fills wait 2.5 s for more items, so they start first. The list is the household's: sealed for everybody.
  const pantry = asSam(() => db.createGroceryItem({ name: `Qzxv ${THEIRS}`, addedBy: SAM }));
  assert.equal(db.getGroceryItem(pantry)?.emoji ?? null, null, "a name the keyword map doesn't know");
  asSam(() => db.setGroceryStatus(pantry, "pantry"));
  asOwner(() => { scheduleGroceryEmojiFill(); scheduleShelfLifeEstimate(); });

  // "Fix wording", as the server calls it: tidyText(text, runsAsOwner()).
  const TASK = `buy milk for sam ${THEIRS}`;
  assert.equal(await asSam(() => tidyText(TASK, db.runsAsOwner())), "Buy milk for Sam.");
  let s = await start("Fix the spelling", "a member's fix");
  sealed(s, ["-p", "--output-format", "json", ...SEALED, "--model", TITLE_MODEL, "--max-budget-usd", "0.05"], "a member's fix");
  assert.equal(s.args.at(-1), tidyPrompt(TASK), "their words go as they wrote them");
  await asOwner(() => tidyText(TASK, db.runsAsOwner()));
  his(await start("Fix the spelling", "the owner's fix"), ["-p", "--output-format", "json", "--model", TITLE_MODEL, "--max-budget-usd", "0.05"], HERE, "the owner's fix");
  await tidyText(TASK, db.runsAsOwner());
  sealed(await start("Fix the spelling", "a fix for nobody named"), ["-p", "--output-format", "json", ...SEALED, "--model", TITLE_MODEL, "--max-budget-usd", "0.05"], "a fix for nobody named");

  // A chat's title, as the server calls it: suggestTitle(message, runsAsOwner()).
  assert.equal(await asSam(() => suggestTitle(`plan the trip ${THEIRS}`, db.runsAsOwner())), "Plan the trip");
  s = await start("Write a title", "a member's title");
  sealed(s, ["-p", "--output-format", "json", ...SEALED, "--model", TITLE_MODEL, "--max-budget-usd", "0.05"], "a member's title");
  assert.ok(s.args.at(-1)!.endsWith(`Message:\nplan the trip ${THEIRS}`));
  await asOwner(() => suggestTitle("plan the trip", db.runsAsOwner()));
  his(await start("Write a title", "the owner's title"), ["-p", "--output-format", "json", "--model", TITLE_MODEL, "--max-budget-usd", "0.05"], HERE, "the owner's title");

  // Filing a task under a goal. A member's is sealed; the owner's own is as before; what a WhatsApp chat said is
  // sealed even for him.
  asSam(() => db.createGoal({ title: "Get fit", definition: "Run 5 km" }));
  asOwner(() => db.createGoal({ title: "Ship the app", definition: "Live by June" }));
  asSam(() => fileUnassignedCommitment(1, `run on monday ${THEIRS}`));
  s = await start("Task:\nrun on monday", "a member's task");
  sealed(s, ["-p", "--output-format", "json", ...SEALED, "--model", TITLE_MODEL, "--max-budget-usd", "0.05"], "a member's task");
  assert.ok(s.args.at(-1)!.includes("Get fit") && !s.args.at(-1)!.includes("Ship the app"), "against their own goals");
  asOwner(() => fileUnassignedCommitment(1, "call the bank"));
  his(await start("Task:\ncall the bank", "the owner's task"), ["-p", "--output-format", "json", "--model", TITLE_MODEL, "--max-budget-usd", "0.05"], HERE, "the owner's task");
  asOwner(() => fileUnassignedCommitment(1, `send Sam the quote ${THEIRS}`, true));
  sealed(await start("Task:\nsend Sam the quote", "a task from a WhatsApp chat"), ["-p", "--output-format", "json", ...SEALED, "--model", TITLE_MODEL, "--max-budget-usd", "0.05"], "a task from a WhatsApp chat");

  // Learn: a quest's steps, the judge of a proof, a scroll for a step they're stuck on, and a practice exercise.
  const theirQuest = asSam(() => db.createLearnSkill({ topic: `Sourdough ${THEIRS}` }));
  const hisQuest = asOwner(() => db.createLearnSkill({ topic: "Welding" }));
  scheduleLearnPathFill(theirQuest, SAM);
  s = await start("QUEST: Sourdough", "a member's quest");
  sealed(s, ["-p", ...SEALED, "--model", DEFAULT_MENTOR_MODEL, "--max-budget-usd", "0.50"], "a member's quest");
  const theirStep = asSam(() => db.createLearnLesson({ skillId: theirQuest, title: `Bake one loaf ${THEIRS}`, exercise: "Bake it", bar: "A photo of the crumb" }))!;
  scheduleLearnJudge(theirStep, SAM);
  sealed(await start("You judge whether", "the judge of a member's proof"), ["-p", ...SEALED, "--model", DEFAULT_MENTOR_MODEL, "--max-budget-usd", "0.50"], "the judge of a member's proof");
  scheduleLearnScroll(theirStep, SAM);
  sealed(await start("Write a scroll", "a member's scroll"), ["-p", ...SEALED, "--model", DEFAULT_MENTOR_MODEL, "--max-budget-usd", "0.50"], "a member's scroll");
  scheduleLearnPathFill(hisQuest, OWNER.login);
  his(await start("QUEST: Welding", "the owner's quest"), ["-p", "--model", DEFAULT_MENTOR_MODEL, "--max-budget-usd", "0.50"], HERE, "the owner's quest");
  await asSam(() => startPractice({ topic: `Tree bark ${THEIRS}`, mode: "understand" }));
  sealed(await start("Tree bark", "a member's practice"), ["-p", "--output-format", "json", ...SEALED, "--model", "haiku", "--max-budget-usd", "0.12"], "a member's practice");
  await asOwner(() => startPractice({ topic: "Bird song", mode: "understand" }));
  his(await start("Bird song", "the owner's practice"), ["-p", "--output-format", "json", "--model", "haiku", "--max-budget-usd", "0.12", "--tools", "", "--setting-sources", ""], HERE, "the owner's practice");

  // The grocery fills, started by the owner above with a member's item on the list.
  sealed(await start("single emoji", "the grocery emoji fill"), ["-p", ...SEALED, "--model", TITLE_MODEL, "--max-budget-usd", "0.10"], "the grocery emoji fill");
  sealed(await start("shelf life", "the shelf life estimate"), ["-p", ...SEALED, "--model", TITLE_MODEL, "--max-budget-usd", "0.10"], "the shelf life estimate");

  // The nightly scripts, run the way launchd runs them, on a member's chats and files.
  const thread = asSam(() => db.createThread({ persona: "house" }));
  asSam(() => db.addMessage({ threadId: thread.id, role: "user", content: `I met Dana at the gym ${THEIRS}` }));
  asSam(() => db.addMessage({ threadId: thread.id, role: "mentor", content: "Noted." }));
  const hisThread = asOwner(() => db.createThread({ persona: "house" }));
  asOwner(() => db.addMessage({ threadId: hisThread.id, role: "user", content: "I met Robin at the conference" }));
  fs.writeFileSync(path.join(vault, "users", "sam", "00_Core", "profile.md"), `# Profile\n\n${Array.from({ length: 30 }, (_, i) => `- fact ${i} ${THEIRS}`).join("\n")}\n`);
  for (const name of ["early-riser.md", "morning-person.md"]) fs.writeFileSync(path.join(vault, "users", "sam", "40_Patterns", name), `# ${name}\n\n## 2026-01-0${name.length % 9}\n- gets up early ${THEIRS}\n`);
  const script = (name: string, ...args: string[]) => {
    const r = spawnSync(path.join("node_modules", ".bin", "unrun"), [path.join("src", "scripts", `${name}.ts`), ...args], { encoding: "utf8", timeout: 120_000 });
    return { status: r.status, said: `${r.stdout}\n${r.stderr}` };
  };
  let ran = script("distill", "--user", SAM, "--since", "24");
  assert.equal(ran.status, 0, ran.said.slice(-400));
  s = await start("I met Dana at the gym", "a member's nightly distill");
  assert.deepEqual(s.args.slice(0, 1 + SEALED.length + 1), ["-p", ...SEALED, "--model"], "a member's nightly distill");
  sealed(s, s.args.slice(0, -1), "a member's nightly distill");
  // The stand-in's answer is no profile and no pattern file, so the gardener says so and leaves their files alone.
  ran = script("gardener", "--user", SAM, "--force");
  assert.ok(ran.status === 1 && /failed validation/.test(ran.said), ran.said.slice(-400));
  for (const pass of ["CURRENT PROFILE:", "INPUT FILES:"]) {
    s = await start(pass, `a member's gardener (${pass})`);
    assert.deepEqual(s.args.slice(0, 1 + SEALED.length + 1), ["-p", ...SEALED, "--model"], pass);
    sealed(s, s.args.slice(0, -1), `a member's gardener (${pass})`);
  }
  ran = script("circle-harvest", "--user", SAM);
  assert.equal(ran.status, 0, ran.said.slice(-400));
  sealed(await start("I met Dana at the gym", "a member's circle harvest"), ["-p", "--output-format", "json", ...SEALED, "--model", "claude-sonnet-5-6", "--max-budget-usd", "0.30"], "a member's circle harvest");
  ran = script("circle-harvest", "--user", OWNER.login);
  assert.equal(ran.status, 0, ran.said.slice(-400));
  sealed(await start("I met Robin at the conference", "the owner's circle harvest"), ["-p", "--output-format", "json", ...SEALED, "--model", "claude-sonnet-5-6", "--max-budget-usd", "0.30"], "the owner's circle harvest");

  const all = fs.readFileSync(path.join(tmp, "starts.jsonl"), "utf8").split("\n").filter(Boolean).length;
  assert.equal(all, seen.size, "every model call that was started is one this test looked at");
  console.log(`One-shot calls: ${seen.size} starts read from a stand-in. A member's fix, title, task, quest, proof, scroll, practice, nightly distill, gardener and circle harvest are sealed, and so are the owner's circle harvest, the household's grocery fills and a task from a WhatsApp chat; the owner's own start as the code wrote them.`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
