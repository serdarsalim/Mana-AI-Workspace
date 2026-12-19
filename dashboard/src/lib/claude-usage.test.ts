// Run: pnpm test
// Fixture: a real `claude -p --input-format stream-json --output-format
// stream-json` session (Haiku 4.5, CLI 2.1.291), trimmed to the events that
// carry usage. Turn 1 reads two files (three model calls); turn 2 is a plain
// reply on the same warm process.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { TurnUsageTracker, contextWindowFromModelUsage, type TurnContext } from "./claude-usage";

const here = path.dirname(fileURLToPath(import.meta.url));
const events = readFileSync(path.join(here, "__fixtures__/claude-stream-tool-loop.jsonl"), "utf8")
  .trim().split("\n").map((l) => JSON.parse(l) as { type: string; usage?: Record<string, number> });

const tracker = new TurnUsageTracker("claude-haiku-4-5-20251001");
const turns: TurnContext[] = [];
for (const e of events) {
  const t = tracker.observe(e);
  if (t) turns.push(t);
}

assert.equal(turns.length, 2, "one TurnContext per result event");

// Turn 1: calls were 10+13796+7449, 8+21245+179, 8+21424+146. Context is the
// last call (21578), not the result event's sum (26+56465+7774 = 64265).
const [t1, t2] = turns as [TurnContext, TurnContext];
assert.equal(t1.startTokens, 21255);
assert.equal(t1.contextTokens, 21578);
const r1 = events.filter((e) => e.type === "result")[0]!;
const summed = (r1.usage!.input_tokens ?? 0) + (r1.usage!.cache_read_input_tokens ?? 0) + (r1.usage!.cache_creation_input_tokens ?? 0);
assert.ok(summed > 3 * 20_000, "fixture really has the summed-usage problem");

// Turn 2 starts from what turn 1 left behind, plus the new message.
assert.equal(t2.startTokens, 21669);
assert.equal(t2.contextTokens, 21669);
assert.ok(t2.contextTokens! < t1.contextTokens! + 1000, "no growth from re-counted cache");

// Window comes from the CLI, not a hardcoded 200k guess.
assert.equal(t1.contextWindow, 200_000);
assert.equal(
  contextWindowFromModelUsage({ "claude-haiku-4-5-20251001": { contextWindow: 200_000 }, "claude-opus-5-5": { contextWindow: 1_000_000 } }, "claude-opus-5-5"),
  1_000_000,
);
assert.equal(contextWindowFromModelUsage({}, "x"), null);

console.log("claude-usage: ok");
