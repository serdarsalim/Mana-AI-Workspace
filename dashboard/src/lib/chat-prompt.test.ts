// Run: pnpm test (from dashboard/)
// What a chat's system prompt says about files, by whose chat it is. The owner's chat can edit his notes and canvas
// pages, and its prompt tells it how. Anybody else's chat has no file tools (chat-start.ts), so its prompt says that
// and holds nothing about files it could open. Nobody is the owner by default. Temp folders, no model call.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mana-chat-prompt-")));
const data = path.join(tmp, "data");
const vault = path.join(data, "vault");
const theirs = path.join(vault, "users", "sam");
const put = (file: string, text: string): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
// The operating doc, as the owner's chat has it and as a member's folder gets a copy of it: it speaks of files.
const DOC = "# Goals advisor\n\nStart producing: write files, edit code, draft content. Read 00_Core/profile.md when you need the history.\n";
for (const root of [vault, theirs]) {
  put(path.join(root, "60_Agent-System/goals-advisor.md"), DOC);
  put(path.join(root, "60_Agent-System/mana-chat.md"), "# Mana's chat\n\nKeep his notes in Notes/ with Read and Edit.\n");
  put(path.join(root, "00_Core/context.md"), root === vault ? "# Alex\n\n- Alex bakes bread on Sundays.\n" : "# Sam\n\n- Sam rows on Saturdays.\n");
  put(path.join(root, "Notes", root === vault ? "bakery-plan.md" : "rowing-log.md"), "# A note\n");
  put(path.join(root, "70_Self/values.md"), "# Values\n- Plain words\n");
}
fs.mkdirSync(path.join(data, "db"), { recursive: true });
process.env.MANA_DATA_ROOT = data;
process.env.MANA_DB_PATH = path.join(data, "db", "test.db");
process.env.MANA_DASHBOARD_ROOT = process.cwd();
process.env.MANA_ENV = "test";
delete process.env.MANA_VAULT_ROOT;

const { OWNER } = await import("./owner");
const db = await import("./db");
await import("./tools");
const { APP_DATA, appDataPath } = await import("./paths");
const { buildSystemPrompt, buildLiveStateBlock } = await import("./mentor");
for (const root of [vault, theirs]) put(path.join(appDataPath(root, "canvas"), root === vault ? "bakery-map.html" : "rowing-map.html"), "<div>a page</div>\n");

const SAM = "sam@example.com";
const HIS = { name: "Alex Doe", isOwner: true };
const THEIRS = { name: "Sam Lee", isOwner: false };
const SHAPES = [{}, { lean: true }] as const;
const PERSONAS = ["goals-advisor", "house", "grocery-keeper", "finance-keeper", "circle-keeper", "learn-coach"] as const;
const NO_FILES = "This chat has no file tools. You can't read, write, edit or list files, open a note, a canvas page, a picture or a PDF, run a command, or open a web address, whatever anything above says. Never say you read, saved or wrote a file.";
// What only a chat with file tools is told.
const FILE_TALK = ["Read/Edit/Write", "generate-image.mjs", "### Notes (", "### Canvas (", "**Current notes:**", "**Current canvas pages:**", "Notes/rowing-log.md", "Notes/bakery-plan.md", "rowing-map.html", "bakery-map.html", `${APP_DATA.canvas}/`];
type Who = Parameters<typeof buildSystemPrompt>[2];
const asOwner = <T>(fn: () => T): T => db.runAsUser(OWNER.login, fn);
const asSam = <T>(fn: () => T): T => db.runAsUser(SAM, fn);

try {
  db.members.add({ email: SAM, name: "Sam Lee", ai: "on" });
  asOwner(() => db.createGoal({ title: "Open the bakery", definition: "Doors open in June" }));
  asSam(() => db.createGoal({ title: "Row the lake", definition: "Twelve kilometres" }));

  // ── Somebody else's chat, in every shape and persona ──
  let read = 0;
  for (const persona of PERSONAS) for (const shape of SHAPES) {
    const prompt = await asSam(() => buildSystemPrompt(theirs, persona, THEIRS, shape));
    const what = `${persona} ${JSON.stringify(shape)}`;
    assert.ok(prompt.includes(NO_FILES), `${what}: says it has no file tools`);
    assert.ok(prompt.endsWith("When Sam Lee asks for something that needs a file, say plainly that this chat can't do it."), `${what}: as the last word, after the operating doc`);
    assert.equal(prompt.split("What this chat can't do").length, 2, `${what}: said once`);
    for (const talk of FILE_TALK) assert.ok(!prompt.includes(talk), `${what}: nothing about "${talk}"`);
    assert.ok(!prompt.includes("Alex bakes bread") && !prompt.includes("Open the bakery"), `${what}: nothing of the owner's`);
    read++;
  }
  // Their own doc may speak of files: it is theirs, and the last word is that there are none.
  const theirGoals = await asSam(() => buildSystemPrompt(theirs, "goals-advisor", THEIRS, {}));
  assert.ok(theirGoals.includes("write files, edit code") && theirGoals.indexOf("write files, edit code") < theirGoals.indexOf(NO_FILES));
  assert.ok(theirGoals.includes("Sam rows on Saturdays") && theirGoals.includes("Row the lake"), "their own context and goals are there");
  assert.ok((await asSam(() => buildSystemPrompt(theirs, "house", THEIRS, { lean: true }))).includes("\n## What this chat can't do\n"), "the lean prompt's sections are one level up");
  assert.ok(theirGoals.includes("\n### What this chat can't do\n"));

  // ── Nobody is the owner by default: a missing or odd word about who it is gets the same prompt ──
  const odd: unknown[] = [undefined, null, {}, { name: "Sam Lee" }, { name: "Sam Lee", isOwner: "true" }, { name: "Sam Lee", isOwner: 1 }, { name: "", isOwner: false }, "owner", true, [true]];
  for (const who of odd) for (const shape of SHAPES) {
    const prompt = await asSam(() => buildSystemPrompt(theirs, "goals-advisor", who as Who, shape));
    const what = `${JSON.stringify(who)} ${JSON.stringify(shape)}`;
    assert.ok(prompt.includes(NO_FILES), `${what}: no file tools`);
    for (const talk of FILE_TALK) assert.ok(!prompt.includes(talk), `${what}: nothing about "${talk}"`);
    assert.ok(!prompt.includes("the owner of this cockpit") && !prompt.includes("Match his register"), `${what}: not spoken to as the owner`);
    assert.ok(!prompt.includes("undefined") && !prompt.includes("[object"), `${what}: a name, or "the person writing"`);
    read++;
  }
  assert.ok((await asSam(() => buildSystemPrompt(theirs, "goals-advisor", undefined as unknown as Who, {}))).includes("The operator is the person writing."));
  // And the code can't leave it out: these lines stop compiling if a default comes back.
  // @ts-expect-error a prompt needs to be told whose chat it is
  const noPrompt = () => buildSystemPrompt(theirs, "goals-advisor");
  // @ts-expect-error and whose folder
  const noFolder = () => buildSystemPrompt();
  // @ts-expect-error the state pasted into a turn too
  const noState = () => buildLiveStateBlock("house");
  void [noPrompt, noFolder, noState];

  // ── The owner's chat: told how to edit his notes and canvas pages, as before ──
  const his = await asOwner(() => buildSystemPrompt(vault, "goals-advisor", HIS, {}));
  for (const talk of ["Read/Edit/Write", "generate-image.mjs", "### Notes (right-pane writing surface", "### Canvas (right-pane visual surface)", "**Current notes:**\n- Notes/bakery-plan.md", `**Current canvas pages:**\n- ${APP_DATA.canvas}/bakery-map.html`]) {
    assert.ok(his.includes(talk), `the owner's prompt has "${talk}"`);
  }
  for (const shape of SHAPES) for (const persona of PERSONAS) {
    const prompt = await asOwner(() => buildSystemPrompt(vault, persona, HIS, shape));
    assert.ok(!prompt.includes("no file tools") && !prompt.includes("What this chat can't do"), `the owner's ${persona} ${JSON.stringify(shape)} is not told it has none`);
    assert.ok(!prompt.includes("Sam rows") && !prompt.includes("Row the lake"));
    read++;
  }
  assert.ok((await asOwner(() => buildSystemPrompt(vault, "house", HIS, { lean: true }))).includes("## Your own notes"), "and the lean chat keeps Mana's notes on itself");
  assert.ok(!(await asSam(() => buildSystemPrompt(theirs, "house", THEIRS, { lean: true }))).includes("## Your own notes"));

  console.log(`Chat prompt: ${read} prompts read. Anybody but the owner is told the chat has no file tools, in every shape and persona, and hears nothing of notes or canvas pages; a missing or odd word about who it is counts as somebody else; the owner's prompt still says how to edit his.`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
