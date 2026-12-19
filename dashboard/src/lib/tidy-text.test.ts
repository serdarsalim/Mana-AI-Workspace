import assert from "node:assert/strict";
import { test } from "node:test";
import { devTidy, readTidy, tidyPrompt } from "./tidy-text";

test("prompt carries the item and the keep-my-words rule", () => {
  const p = tidyPrompt("post on the blog");
  assert.match(p, /Keep the writer's own words/);
  assert.ok(p.endsWith("post on the blog"));
});

test("readTidy takes the plain answer", () => {
  assert.equal(readTidy("Generate caricatures and post on LinkedIn.", "generate caritcatures and post on linkedin"), "Generate caricatures and post on LinkedIn.");
});

test("readTidy drops a label and wrapping quotes the original didn't have", () => {
  assert.equal(readTidy('Fixed: "Review Documenso in the portal"', "review documenso in portal"), "Review Documenso in the portal");
});

test("readTidy keeps quotes the original had", () => {
  assert.equal(readTidy('"Call Back" means what?', '"call back" means what'), '"Call Back" means what?');
});

test("readTidy folds line breaks into one paragraph", () => {
  assert.equal(readTidy("Ask them\nwhat they use now.", "ask them what they use now"), "Ask them what they use now.");
});

test("readTidy refuses empty and runaway answers", () => {
  assert.equal(readTidy("  ", "x"), null);
  assert.equal(readTidy("a".repeat(200), "short task"), null);
});

test("devTidy only fixes capitals and spacing", () => {
  assert.equal(devTidy("  analyse my  tasks "), "Analyse my tasks");
});
