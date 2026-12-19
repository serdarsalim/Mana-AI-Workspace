import assert from "node:assert/strict";
import { closeMatches, like, words } from "./fuzzy-find";

assert.deepEqual(words("We didn’t ought to ‘ave trusted ‘em.").map(w => w.text), ["we", "didnt", "ought", "to", "ave", "trusted", "em"]);
assert.ok(like("did", "didnt"));
assert.ok(like("have", "ave"));
assert.ok(like("trusted", "trusted"));
assert.ok(!like("we", "were"), "short words match only themselves");

const text = "Every few minutes the old man kept repeating: ‘We didn’t ought to ‘ave trusted ‘em. I said so, Ma, didn’t I?’ Elsewhere the Party trusted nobody, and we did not know why.";
const book = words(text);
const weight = (w: string) => (w === "trusted" ? 3 : 1);
const hits = closeMatches(book, ["we", "did", "not", "have", "trusted", "him"], weight);
assert.ok(hits.length >= 1);
const best = text.slice(book[hits[0]!.from]!.start, book[hits[0]!.to]!.end);
assert.match(best, /didn’t ought to ‘ave trusted/, "the old man's line is the best match");
assert.deepEqual(closeMatches(book, ["zebra", "piano"], () => 1), []);
console.log("fuzzy-find ok");
