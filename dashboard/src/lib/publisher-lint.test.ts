// Run: pnpm test
// Publisher draft checks: the fold, number tracing, placeholders.
import assert from "node:assert/strict";
import { foldPreview, untracedNumbers, placeholders, lintDraft, publishBlockers, parseClaimCheck } from "./publisher-lint";

// Three short lines fit on a phone; the fourth is behind "see more".
assert.deepEqual(foldPreview("one\ntwo\nthree\nfour"), { shown: "one\ntwo\nthree", cut: true });
assert.deepEqual(foldPreview("one\ntwo"), { shown: "one\ntwo", cut: false });
// A blank line uses a whole line too.
assert.equal(foldPreview("hook\n\nsecond\n\nthird").shown, "hook\n\nsecond");
// A long first line wraps and is cut at a word boundary.
{
  const r = foldPreview("word ".repeat(60));
  assert.equal(r.cut, true);
  assert.ok(r.shown.length <= 141 && !r.shown.endsWith(" "));
}

const proofs = [{ id: 1, title: "Latency went from 2.4s to 0.9s", detail: "1,180 calls a month" }];
// Numbers the proof holds pass, in either thousands format; new ones don't.
assert.deepEqual(untracedNumbers("From 2.4s to 0.9s. 1180 calls.", proofs), []);
assert.deepEqual(untracedNumbers("We saved 40% in 3 weeks.", proofs), ["40", "3"]);
// Digits inside words aren't numbers.
assert.deepEqual(untracedNumbers("Small B2B teams feel it most.", proofs), []);
// List markers are structure, not claims.
assert.deepEqual(untracedNumbers("1. Fix the pause\n2. Then the voice", proofs), []);

assert.deepEqual(placeholders("We cut costs by [NEEDS PROOF: the number]."), ["[NEEDS PROOF: the number]"]);

// The publish gate: only real blockers. Claims and numbers aren't checked any more.
{
  const body = "Latency went from 2.4s to 0.9s.\n\nThe pause matters more than the voice.";
  assert.deepEqual(publishBlockers(body), []);
  // Warnings don't block: a long hook, a link, short length.
  assert.deepEqual(publishBlockers(`${"A very long opening line that keeps going well past the fold on any phone screen at all, really"}\nhttps://example.com`), []);
  // Numbers that aren't in any proof don't block.
  assert.deepEqual(publishBlockers("We saved 40% in 3 weeks."), []);
  // Over LinkedIn's hard cap blocks.
  assert.deepEqual(publishBlockers("word ".repeat(700)), ["3499 characters, over LinkedIn's 3000"]);
}
// Links: in the body they cost reach; in the first comment they're where they belong.
{
  const key = (body: string, firstComment?: string) => lintDraft({ body, proofs, firstComment }).find((c) => c.key === "link")?.level;
  assert.equal(key("Read more at https://example.com"), "warn");
  assert.equal(key("Read more at https://example.com", "https://example.com"), "warn");
  assert.equal(key("Link in the first comment.", "https://example.com"), "pass");
  assert.equal(key("No link anywhere."), "pass");
  // A first comment over LinkedIn's cap, or with a placeholder, blocks.
  const body = "Latency went from 2.4s to 0.9s.";
  assert.deepEqual(publishBlockers(body, "x".repeat(1300)), ["First comment is 1300 characters, over LinkedIn's 1250"]);
  assert.deepEqual(publishBlockers(body, "https://example.com/a_b(1)"), []);
}

// Stored verdicts parse, and junk reads as missing.
assert.equal(parseClaimCheck(null), null);
assert.equal(parseClaimCheck("not json"), null);
assert.equal(parseClaimCheck(JSON.stringify({ at: 1, hash: "x" })), null);
assert.deepEqual(parseClaimCheck(JSON.stringify({ at: 1, hash: "x", unsupported: [] })), { at: 1, hash: "x", unsupported: [] });

console.log("publisher-lint: ok");
