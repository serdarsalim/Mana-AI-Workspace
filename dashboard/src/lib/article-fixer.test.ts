// Run: pnpm test (from dashboard/)
// The article pass against a stub claude CLI: the answer's shape, the title
// echo retry, and what the prompt carries. No real CLI call.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = process.env.MANA_DASHBOARD_ROOT || process.cwd();
assert.ok(fs.existsSync(path.join(root, "db", "schema.sql")), "run from dashboard/ (or set MANA_DASHBOARD_ROOT)");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "article-fixer-test-"));
const stub = path.join(tmp, "claude");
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

const { checkArticleAnswer, buildArticlePrompt, fixArticle, titleOf } = await import("./article-fixer");
const { sectionsOf } = await import("./publisher-playbook");

const envelope = (answer: unknown) => JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(answer) });
const answersAre = (...answers: unknown[]) => {
  for (const f of fs.readdirSync(tmp)) if (/^(answer|prompt)\d+|^count$/.test(f)) fs.rmSync(path.join(tmp, f));
  answers.forEach((a, i) => fs.writeFileSync(path.join(tmp, `answer${i + 1}`), envelope(a)));
};
const calls = () => Number(fs.readFileSync(path.join(tmp, "count"), "utf8"));
const prompt = (n: number) => fs.readFileSync(path.join(tmp, `prompt${n}.txt`), "utf8");

const note = "# Most businesses are too busy to automate\n\nvoice agents need setup time. owners don't have it.";
const base = { markdown: note, playbook: "## Structure\n- Headings every 200 words.", postRules: "## Never\n- Openers: Here's the thing" };

assert.equal(titleOf(note), "Most businesses are too busy to automate");
assert.ok("problem" in checkArticleAnswer({}));
assert.ok("problem" in checkArticleAnswer({ markdown: "No title line" }));
assert.equal((checkArticleAnswer({ markdown: " # T\n\nBody ", questions: ["a", "b", "c", "d"] }) as { value: { questions: string[] } }).value.questions.length, 3);

const p = buildArticlePrompt({ ...base, note: "make it practical" });
assert.match(p, /Headings every 200 words/);
assert.match(p, /Here's the thing/);
assert.match(p, /voice agents need setup time/);
assert.match(p, /make it practical/);
assert.match(p, /never restate the title/);

// Images: kept by default; replace asks for a plan of pictures inside the article.
assert.match(p, /keep every image he placed/);
assert.match(buildArticlePrompt({ ...base, images: "replace" }), /plan two or three pictures/);
assert.match(buildArticlePrompt({ ...base, images: "remove" }), /remove every image/i);
const planned = checkArticleAnswer({ markdown: "# T\n\nB", images: [{ heading: "## Every project gets a mailbox", show: "a letter waiting" }, { heading: "x" }, 3] });
assert.deepEqual((planned as { value: { images: unknown[] } }).value.images, [{ heading: "Every project gets a mailbox", show: "a letter waiting" }]);

// The post playbook's voice parts, by heading.
assert.equal(sectionsOf("# P\n\n## Length\nshort\n\n## Never\n- x\n\n## Checklist\n1. y", ["Never", "Sentences"]), "## Never\n- x");

// A clean pass: one call.
answersAre({ markdown: "# Too busy to automate\n\n_Setup, not price, stops owners._\n\nA clinic owner asked me for one free afternoon in March.\n\n## Why", reply: "ok", image: "the line", changes: [], questions: [] });
const clean = await fixArticle(base);
assert.equal(calls(), 1);
assert.equal(clean.image, "the line");

// An opening that restates the title gets one more pass, told why.
answersAre(
  { markdown: "# Most businesses are too busy to automate\n\n_Summary._\n\nMost businesses are too busy to automate.\n\n## Why", changes: [], questions: [] },
  { markdown: "# Most businesses are too busy to automate\n\n_Summary._\n\nThe owner who needs it most has no hour to set it up.", changes: [], questions: [] },
);
const retried = await fixArticle(base);
assert.equal(calls(), 2);
assert.match(prompt(2), /only restates the title/);
assert.match(retried.markdown, /no hour to set it up/);

fs.rmSync(tmp, { recursive: true, force: true });
console.log("article-fixer: ok");
