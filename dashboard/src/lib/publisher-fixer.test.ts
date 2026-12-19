// Run: pnpm test (from dashboard/)
// Fix it against a stub claude CLI: the answer's shape, the numbers check and
// its one retry, what the prompt carries, and the playbook's prompt part.
// No real CLI call, never the cockpit's database.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = process.env.MANA_DASHBOARD_ROOT || process.cwd();
assert.ok(fs.existsSync(path.join(root, "db", "schema.sql")), "run from dashboard/ (or set MANA_DASHBOARD_ROOT)");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "publisher-fixer-test-"));
const stub = path.join(tmp, "claude");
// Answers in order: answer1 for the first call, answer2 for the second.
fs.writeFileSync(stub, `#!/bin/sh
dir="$(dirname "$0")"
n=$(cat "$dir/count" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$dir/count"
for a in "$@"; do last="$a"; done
printf '%s' "$last" > "$dir/prompt$n.txt"
cat "$dir/answer$n"
`, { mode: 0o755 });
process.env.MANA_CLAUDE_BIN = stub;
process.env.MANA_DASHBOARD_ROOT = root;
process.env.MANA_DB_PATH = path.join(tmp, "test.db");

const { checkFixAnswer, newNumbers, buildFixPrompt, fixPost, echoesTitle } = await import("./publisher-fixer");
const { promptPart } = await import("./publisher-playbook");

const envelope = (answer: unknown) => JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(answer) });
const answersAre = (...answers: unknown[]) => {
  for (const f of fs.readdirSync(tmp)) if (/^(answer|prompt)\d+|^count$/.test(f)) fs.rmSync(path.join(tmp, f));
  answers.forEach((a, i) => fs.writeFileSync(path.join(tmp, `answer${i + 1}`), envelope(a)));
};
const calls = () => Number(fs.readFileSync(path.join(tmp, "count"), "utf8"));
const prompt = (n: number) => fs.readFileSync(path.join(tmp, `prompt${n}.txt`), "utf8");

const topic = { name: "Voice agents", language: "en", formality: "du" };
const draft = "Our voice agent paused for 2 seconds before every answer.\n\nWe moved it to Retell and the pause went away.";
const base = { body: draft, topic, playbook: "- One post, one point." };

// The answer's shape: a body without placeholders; lists capped; a known format or none.
assert.ok("problem" in checkFixAnswer({}));
assert.ok("problem" in checkFixAnswer({ body: "It cut [NEEDS PROOF: by how much] of the pauses." }));
const shaped = checkFixAnswer({ body: " b ", changes: ["a", 1, "b", "c", "d", "e", "f"], questions: ["q1", "q2", "q3", "q4"], hooks: ["h1", "h2", "h3"], format: "teach" });
assert.ok("value" in shaped);
if ("value" in shaped) {
  assert.equal(shaped.value.body, "b");
  assert.deepEqual(shaped.value.changes, ["a", "b", "c", "d", "e"]);
  assert.equal(shaped.value.questions.length, 3);
  assert.equal(shaped.value.hooks.length, 2);
  assert.equal(shaped.value.format, "teach");
}
const unknownShape = checkFixAnswer({ body: "b", format: "essay" });
assert.ok("value" in unknownShape && unknownShape.value.format === null);

// Numbers: only the ones the draft, his answers or the proof hold.
assert.deepEqual(newNumbers({ body: draft }, "It paused for 2 seconds."), []);
assert.deepEqual(newNumbers({ body: draft }, "It paused for 2 seconds on 40% of calls."), ["40"]);
assert.deepEqual(newNumbers({ body: draft, answers: [{ question: "How many calls?", answer: "About 300 a day" }] }, "300 calls a day, 2 seconds each."), []);
assert.deepEqual(newNumbers({ body: draft, proofs: [{ id: 1, title: "Pickup rose to 92%" }] }, "Pickup went to 92%."), []);

// The prompt carries the playbook, the draft, his note and answers, and the shape rule.
const p = buildFixPrompt({ ...base, note: "punchier start", answers: [{ question: "How long was the pause?", answer: "2 seconds" }] });
assert.match(p, /One post, one point/);
assert.match(p, /Our voice agent paused/);
assert.match(p, /punchier start/);
assert.match(p, /Q: How long was the pause\?\n {2}A: 2 seconds/);
assert.match(p, /Name the post's shape/);
assert.match(buildFixPrompt({ ...base, format: "proof" }), /Keep that shape and answer "format":"proof"/);
assert.doesNotMatch(buildFixPrompt({ ...base, topic: { ...topic, language: "en" } }), /German addresses/);
assert.match(buildFixPrompt({ ...base, topic: { ...topic, language: "de", formality: "sie" } }), /German addresses the reader as "Sie"/);

// A clean edit comes back as is, in one call.
answersAre({ body: "The pause was the problem.\n\n2 seconds of dead air on every answer.", changes: ["Led with the pause"], questions: ["How many calls a day?"], hooks: ["h1", "h2"], format: "story" });
const clean = await fixPost(base);
assert.equal(calls(), 1);
assert.equal(clean.format, "story");
assert.deepEqual(clean.questions, ["How many calls a day?"]);
assert.deepEqual(clean.warnings, []);

// A shape the caller set stays.
answersAre({ body: "Dead air cost calls.", changes: [], questions: [], hooks: [], format: "proof" });
assert.equal((await fixPost({ ...base, format: "take" })).format, "take");

// An opening that restates the title gets one more pass, told why.
const title = "we're in 2026 most businesses are too busy to automate";
assert.ok(echoesTitle("In 2026, most businesses are too busy to automate.\n\nMore.", title));
assert.ok(!echoesTitle("A clinic missed 41 calls last Tuesday. Nobody noticed.", title));
assert.ok(!echoesTitle("Too busy.", "short"));
assert.match(buildFixPrompt({ ...base, title }), /Never open by restating his title/);
answersAre(
  { body: "In 2026, most businesses are too busy to automate.\n\nRest.", changes: [], questions: [], hooks: [], format: "take" },
  { body: "The owner who needs automation most has no hour to set it up.\n\nRest.", changes: [], questions: [], hooks: [], format: "take" },
);
const retried = await fixPost({ ...base, title });
assert.equal(calls(), 2);
assert.match(prompt(2), /only restates his title/);
assert.match(retried.body, /^The owner who needs/);

// The playbook's prompt part: no front matter, comments or sources.
assert.equal(promptPart("---\ntitle: x\n---\n# Playbook\n<!-- note -->\nRule one.\n\n\n\nRule two.\n\n## Sources\n- a link\n"), "# Playbook\n\nRule one.\n\nRule two.");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("publisher-fixer: ok");
