// Run: pnpm test (from dashboard/)
// The AI layer's claude runner against a stub binary: the JSON envelope, the
// pinned model, one retry on a malformed answer, and errors that carry their
// cause. Also the writer's and judge's shape checks. No real CLI call is made.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-cli-test-"));
const stub = path.join(tmp, "claude");
fs.writeFileSync(stub, `#!/bin/sh
dir="$(dirname "$0")"
printf '%s\\n' "$@" > "$dir/args.txt"
n=$(cat "$dir/count" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$dir/count"
case "$(cat "$dir/mode")" in
  ok) cat "$dir/a1" ;;
  retry) if [ "$n" -eq 1 ]; then cat "$dir/a1"; else cat "$dir/a2"; fi ;;
  error) echo "keychain locked for this session" >&2; cat "$dir/a1"; exit 1 ;;
  crash) echo "Segmentation fault: something deep" >&2; exit 139 ;;
esac
`, { mode: 0o755 });
process.env.MANA_CLAUDE_BIN = stub;
process.env.MANA_DB_PATH = path.join(tmp, "test.db"); // the writer imports db.ts; keep it off the real one
process.env.MANA_DASHBOARD_ROOT ||= process.cwd();

const cli = await import("./claude");
const writer = await import("../publisher-writer");

const envelope = (result: string, extra: Record<string, unknown> = {}) => JSON.stringify({ type: "result", subtype: "success", is_error: false, result, ...extra });
const setup = (mode: string, a1: string, a2 = "") => {
  fs.writeFileSync(path.join(tmp, "mode"), mode);
  fs.writeFileSync(path.join(tmp, "a1"), a1);
  fs.writeFileSync(path.join(tmp, "a2"), a2);
  fs.rmSync(path.join(tmp, "count"), { force: true });
};
const calls = () => Number(fs.readFileSync(path.join(tmp, "count"), "utf8"));
const args = () => fs.readFileSync(path.join(tmp, "args.txt"), "utf8").trim().split("\n");

// JSON in an answer: whole, fenced, after prose, with braces inside strings.
assert.deepEqual(cli.extractJsonObject('{"a":1}'), { a: 1 });
assert.deepEqual(cli.extractJsonObject('```json\n{"a":1}\n```'), { a: 1 });
assert.deepEqual(cli.extractJsonObject('Here it is: {"body":"a } b {","n":[1]} and more {x}'), { body: "a } b {", n: [1] });
assert.deepEqual(cli.extractJsonObject('{bad} then {"ok":true}'), { ok: true });
assert.equal(cli.extractJsonObject("no json here"), null);
assert.equal(cli.extractJsonObject("[1,2]"), null);

// The envelope's result comes back; the model is pinned and JSON output asked for.
setup("ok", envelope("hello"));
assert.equal(await cli.runClaude(["-p", "--tools", "", "the prompt"]), "hello");
{
  const a = args();
  assert.equal(a[0], "-p");
  assert.equal(a[a.indexOf("--output-format") + 1], "json");
  assert.equal(a[a.indexOf("--model") + 1], cli.PUBLISHER_MODEL);
  assert.equal(a[a.length - 1], "the prompt");
}

// The CLI's own error and the stderr tail end up in the thrown message.
setup("error", envelope("Not logged in · Please run /login", { is_error: true }));
await assert.rejects(cli.runClaude(["-p", "x"]), (e: Error) => e.message.includes("Not logged in") && e.message.includes("keychain locked"));
setup("crash", "");
await assert.rejects(cli.runClaude(["-p", "x"]), (e: Error) => e.message.includes("code 139") && e.message.includes("Segmentation fault"));

// A malformed answer is asked for once more; a good second answer wins.
const good = { body: "Hook\n\nBody", hooks: ["Other hook"], proof_ids: [1, 99] };
setup("retry", envelope("Sorry, here you go: {\"body\": "), envelope(JSON.stringify(good)));
const post = await writer.generatePost({ topic: { name: "t", language: "en", formality: "du" }, pillar: "take", proofs: [{ id: 1, kind: "result", title: "x", detail: null, quote: null, occurred_on: null, shareable: 1 }], samples: [] });
assert.equal(calls(), 2);
assert.deepEqual(post, { body: "Hook\n\nBody", hooks: ["Other hook"], proofIds: [1] }); // 99 was never given to it
// Two bad answers: the error says why, and it stops there.
setup("retry", envelope('{"body": ""}'), envelope('{"body": "x", "hooks": "not a list", "proof_ids": []}'));
await assert.rejects(writer.generatePost({ topic: { name: "t", language: "en", formality: "du" }, pillar: "take", proofs: [], samples: [] }),
  (e: Error) => e.message.includes("hooks isn't a list") && e.message.includes("asked twice"));
assert.equal(calls(), 2);

// The judge's shape.
assert.deepEqual(writer.checkJudgeAnswer({ unsupported: [{ sentence: " A. ", why: "no proof" }, { sentence: "" }] }), { value: [{ sentence: "A.", why: "no proof" }] });
assert.ok("problem" in writer.checkJudgeAnswer({ unsupported: "none" }));
assert.ok("problem" in writer.checkJudgeAnswer({ unsupported: [{ why: "x" }] }));
setup("ok", envelope('{"unsupported": []}'));
assert.deepEqual((await writer.judgeClaims("Hook\n\nBody", [])).unsupported, []);

// The writer prompt: last month's best openings ride along as style evidence, never as proof.
{
  const base = { topic: { name: "t", language: "en", formality: "du" }, pillar: "take" as const, proofs: [], samples: [] };
  assert.ok(!writer.buildWriterPrompt(base).includes("WHAT LANDED"));
  const p = writer.buildWriterPrompt({ ...base, landed: { hooks: [{ hook: "We answered 4,000 calls", format: "proof" }], bestFormat: "proof" } });
  assert.ok(p.includes("WHAT LANDED LAST MONTH"));
  assert.ok(p.includes("Don't repeat their wording."));
  assert.ok(p.includes('- "We answered 4,000 calls" (Case study)'));
  assert.ok(p.includes("Case study posts got the most views on average."));
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ai/claude: ok");
