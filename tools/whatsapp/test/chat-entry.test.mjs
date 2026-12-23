import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contextHash, doesOf, foldEntry } from "../lib/chat-entry.mjs";

// The cockpit's tests read the same cases (dashboard/src/lib/whatsapp-model.ts folds as this does).
const CASES = JSON.parse(readFileSync(new URL("./fold-cases.json", import.meta.url), "utf8"));

for (const c of CASES) {
  test(`fold: ${c.name}`, () => {
    const before = structuredClone(c.old);
    const r = foldEntry(c.old);
    assert.deepEqual(r, { entry: c.new, sheet: c.sheet });
    assert.deepEqual(c.old, before, "the given entry is left alone");
    assert.deepEqual(foldEntry(r.entry), { entry: c.new, sheet: null }, "folding twice changes nothing");
  });
}

test("fold: what isn't an entry comes back as it is", () => {
  for (const g of [null, "x", 3, []]) assert.deepEqual(foldEntry(g), { entry: g, sheet: null });
});

test("doesOf: what was understood counts while it's of the instructions there are, else all auto", () => {
  const context = "Only answer questions about prices.";
  const does = { of: contextHash(context), file: "off", tasks: "off", briefs: "auto", notes: [] };
  assert.equal(contextHash(context).length, 16);
  assert.deepEqual(doesOf({ context, does }), { file: "off", tasks: "off", briefs: "auto" });
  const auto = { file: "auto", tasks: "auto", briefs: "auto" };
  assert.deepEqual(doesOf({ context: `${context} And file bugs.`, does }), auto);
  assert.deepEqual(doesOf({ context }), auto);
  assert.deepEqual(doesOf({ context, does: { ...does, file: "never" } }), { file: "auto", tasks: "off", briefs: "auto" });
  assert.deepEqual(doesOf(undefined), auto);
});
