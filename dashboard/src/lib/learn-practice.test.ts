import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSamplePayload, PRACTICE_TOPIC_LIMIT, selfGuidedExercise } from "../learn-practice";

const temp = mkdtempSync(join(tmpdir(), "mana-practice-test-"));
try {
  const bin = join(temp, "test-coach");
  writeFileSync(bin, `#!/usr/bin/env node
const prompt = process.argv.at(-1);
const result = prompt.includes("Give feedback in the language") ?
  { observation: "You gave the listener a concrete first scene.", nextMove: "Explain why the decision mattered.", ready: true } :
  { title: "Make a story concrete", goal: "Open with a specific moment.", example: "Start with a scene.", prompt: "Open a story in one sentence.", hint: "Name where you were.", criteria: "Give a time and place." };
console.log(JSON.stringify({ result }));
`, { mode: 0o700 });
  process.env.MANA_CLAUDE_BIN = bin;
  process.env.MANA_DB_PATH = ":memory:";
  process.env.MANA_DASHBOARD_ROOT = fileURLToPath(new URL("../../", import.meta.url));
  process.env.MANA_ENV = "test"; // not dev mode, so the coach runs; test mode needs no owner file
  const { db, runAsUser } = await import("./db");
  const { getPractice, listPractice, reviewPractice, startPractice } = await import("./learn-practice");
  const alice = <T>(fn: () => T) => runAsUser("alice@example.test", fn);
  const bob = <T>(fn: () => T) => runAsUser("bob@example.test", fn);

  const saved = db.prepare(`
    INSERT INTO learn_practice (user_login, topic, mode, title, exercise_json)
    VALUES ('alice@example.test', 'A saved topic', 'apply', 'A saved exercise', ?)
  `).run(JSON.stringify({
    ...selfGuidedExercise("apply", false), selfGuided: undefined,
    starterJson: '{"event":"call.ended","call":{"id":"c42","duration":38}}',
  }));
  const sample = alice(() => getPractice(Number(saved.lastInsertRowid)));
  assert.ok(sample.exercise.starterJson);
  assert.equal("criteria" in sample.exercise, false);
  assert.match(checkSamplePayload("{").observation, /400/);
  assert.match(checkSamplePayload("null").observation, /422/);
  const miss = await alice(() => reviewPractice(sample.id, { answer: sample.exercise.starterJson, attempts: 0 }));
  assert.equal(miss.feedback?.ready, false);
  assert.equal(miss.attempts, 1);
  const corrected = '{"event":"call.ended","call":{"id":"c42","duration_seconds":38}}';
  const pass = await alice(() => reviewPractice(sample.id, { answer: corrected, attempts: 1 }));
  assert.equal(pass.feedback?.ready, true);
  assert.equal(alice(() => getPractice(sample.id)).answer, corrected);
  await assert.rejects(alice(() => reviewPractice(sample.id, { answer: corrected, attempts: 0 })), { status: 409 });

  const description = ["I want to learn how to identify trees in my neighbourhood.",
    "I can recognise a few common leaves, but I'd like to use several other clues too.",
    "Help me practice describing what I observe so I can explain the reasoning to somebody else."].join("\n\n");
  await assert.rejects(alice(() => startPractice({ topic: "x".repeat(PRACTICE_TOPIC_LIMIT + 1), mode: "understand" })), { status: 400 });
  const custom = await alice(() => startPractice({ topic: description, mode: "rehearse" }));
  assert.ok(description.length > 160);
  assert.equal(custom.topic, description);
  assert.equal(alice(() => getPractice(custom.id)).topic, description);
  assert.equal(custom.title, "Make a story concrete");
  await assert.rejects(alice(() => startPractice({ previousId: custom.id })), { status: 409 });
  const review = await alice(() => reviewPractice(custom.id, { answer: "On Tuesday, I was in the car.", attempts: 0 }));
  assert.equal(review.feedback?.nextMove, "Explain why the decision mattered.");
  const next = await alice(() => startPractice({ previousId: custom.id }));
  assert.equal(next.topic, custom.topic);
  assert.equal(next.mode, custom.mode);
  assert.equal(next.attempts, 0);
  assert.equal(alice(listPractice).length, 3);
  assert.deepEqual(bob(listPractice), []);
  assert.throws(() => bob(() => getPractice(custom.id)), { status: 404 });
  await assert.rejects(bob(() => reviewPractice(custom.id, { answer: "A response", attempts: 0 })), { status: 404 });
  await assert.rejects(bob(() => startPractice({ previousId: custom.id })), { status: 404 });
  console.log("Learn practice: runnable payload, custom sessions, feedback, retry, continuation, and private ownership verified.");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
