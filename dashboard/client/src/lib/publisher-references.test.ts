import assert from "node:assert/strict";
import { test } from "node:test";
import { findPublisherReference } from "./publisher-references";

const draft = `I built a CRM.\n\nThat CRM is Acme: It keeps automation in one place.\n\nI can fix it fast when a rule fails.`;

test("Publisher references find exact quoted copy", () => {
  const match = findPublisherReference(draft, "I can fix it fast");
  assert.equal(draft.slice(match?.start, match?.end), "I can fix it fast");
});

test("Publisher references accept an ellipsis as a compact prefix", () => {
  const match = findPublisherReference(draft, "That CRM is Acme: It keeps…");
  assert.equal(draft.slice(match?.start, match?.end), "That CRM is Acme: It keeps");
});

test("Publisher references tolerate punctuation changes in a review", () => {
  const match = findPublisherReference(draft, "That CRM is Acme. It keeps");
  assert.equal(draft.slice(match?.start, match?.end), "That CRM is Acme: It keeps");
});

test("Publisher references do not guess from generic unmatched copy", () => {
  assert.equal(findPublisherReference(draft, "the decision-speed paragraph"), null);
});
