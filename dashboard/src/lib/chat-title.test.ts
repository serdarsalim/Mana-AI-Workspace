// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { cleanTitle, fallbackTitle, isSmallTalk } from "./chat-title";

// A question about a note selection is titled by his own words, not the quote.
assert.equal(
  fallbackTitle('Selected in the note "Recursive self improvement":\n> What full independence would need\n\nlete\'s change this title'),
  "lete's change this title",
);
// Same for a selection from an earlier reply in the chat.
assert.equal(fallbackTitle("Selected in your reply:\n> kill it.\n\nwhy kill it?"), "why kill it?");
// Only a quote: the quote stands in.
assert.equal(fallbackTitle('Selected in the note "X":\n> What full independence would need'), "What full independence would need");
// Plain messages pass through, cut at a word near 60 characters.
assert.equal(fallbackTitle("say hi"), "say hi");
const long = fallbackTitle("improve the workflow portion of acme significantly so it can substitute for the activity manager");
assert.ok(long.length <= 61 && long.endsWith("…") && !long.includes("substitute for the"), long);

assert.equal(cleanTitle('"Review UI."'), "Review UI");
assert.equal(cleanTitle("Title: Plan Upwork outreach\n"), "Plan Upwork outreach");
assert.equal(cleanTitle(""), null);
assert.equal(cleanTitle("NONE"), null);

// A greeting or a "you there?" names nothing; a real topic does.
for (const m of ["hi bro", "hellooo", "you there?", "Hey Mana!", "selam", "good morning bro", "are you there?"]) assert.equal(isSmallTalk(m), true, m);
for (const m of ["how are my goals?", "can you control anything in the office", "hi, add milk to grocery", "what do you think of the publisher"]) assert.equal(isSmallTalk(m), false, m);

assert.equal(cleanTitle("This is far too long to be a title for anything at all really"), null);

console.log("chat-title: ok");
