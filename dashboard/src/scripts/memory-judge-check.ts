// Live check of the capture judge and the weekly consolidation
// (memory-judge.ts, memory-consolidate.ts) against the real embedding model,
// Qdrant and subscription provider, in an isolated vault. The model's
// choices vary, so this prints them for a human to read and asserts only
// what must always hold: a superseded fact points at its replacement and
// drops out of recall, and reverting a consolidation run restores every
// fact it touched.
//
//   MANA_VAULT_ROOT=<the vault> npx unrun src/scripts/memory-judge-check.ts
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { memoryContext, remember } from "../lib/memory-service";
import { dropIndex, reconcileIndex } from "../lib/memory-index";
import { newFact, readAllFacts, readFact, saveFact, type Fact } from "../lib/memory-facts";
import { consolidateMemory, revertConsolidation } from "../lib/memory-consolidate";

const vault = "/tmp/mana-memory-check-judge";
await fs.rm(vault, { recursive: true, force: true });
await fs.mkdir(vault, { recursive: true });
const seed = async (text: string, observed: string, extra: Partial<Fact> = {}) => {
  const f = newFact({ text, domain: "general", source: "fixture", writer_agent: "memory-judge-check", observed_at: observed, valid_from: observed, ...extra });
  await saveFact(vault, f);
  return f.id;
};
const air = await seed("Alex only ever works on the MacBook Air.", "2026-03-01T00:00:00Z");
const updates = await seed("The user prefers brief, plain-language updates with no em dashes.", "2026-08-01T00:00:00Z");
await seed("The user is building Acme, a WhatsApp follow-up product for clinics.", "2026-08-01T00:00:00Z");
// For the consolidation: a duplicate pair written before the judge existed,
// a conflict, a memory a newer one makes partly wrong, and an old situation,
// which stays as it is.
await seed("Alex's main code editor is VS Code.", "2026-05-01T00:00:00Z");
await seed("Alex mostly writes code in VS Code.", "2026-06-01T00:00:00Z");
await seed("The user's cockpit runs on port 7317.", "2026-04-01T00:00:00Z");
await seed("As of September 2026 the cockpit runs on port 7443 behind Tailscale.", "2026-09-01T00:00:00Z");
await seed("Alex's contracts are signed in DocSign at sign.acme.test, filed under Clients, and countersigned by Sam within two days.", "2026-06-01T00:00:00Z");
await seed("On 2026-08-15 Alex moved contract signing from DocSign to Documenso.", "2026-08-15T00:00:00Z");
await seed("As of March 2026, Alex is staying in Kufstein, Austria.", "2026-03-01T00:00:00Z", { kind: "state" });
try {
  await reconcileIndex(vault, { full: true });
  const say = (text: string, observedAt: string) => remember(vault, { text, source: `fixture ${observedAt}`, authorization: "memory-judge-check fixture", infer: false, observedAt, writerAgent: "memory-judge-check" });
  const cases = [
    ["changed situation", await say("Since September 2026 Alex works on both the MacBook Air and the MacBook Pro.", "2026-09-17T00:00:00Z")],
    ["repeat", await say("The user wants short, plain-language updates without em dashes.", "2026-10-01T00:00:00Z")],
    ["unrelated", await say("The user started learning to play the oud in October 2026.", "2026-10-02T00:00:00Z")],
    ["older news", await say("In January 2026 Alex worked only on a Windows desktop.", "2026-01-15T00:00:00Z")],
  ] as const;
  for (const [label, r] of cases) console.log(label.padEnd(18), JSON.stringify(r.results?.map(x => ({ action: (x as { action?: string }).action, supersedes: (x as { supersedes?: string }).supersedes, supersededBy: (x as { supersededBy?: string }).supersededBy }))));

  const old = await readFact(vault, air);
  if (old?.status === "superseded") {
    const next = await readFact(vault, old.superseded_by!);
    assert.equal(next?.supersedes, air);
    assert.equal(next?.status, "active");
    const recall = await memoryContext(vault, "which computer does Alex work on", { includeFoundation: false });
    assert.ok(!recall.matches.some(m => m.id === air), "a superseded fact must not be recalled");
    console.log("superseded fact left recall; replacement:", next?.text);
  } else console.log("note: the model did not supersede the MacBook Air fact; status", old?.status);
  console.log("confirmed repeat:", (await readFact(vault, updates))?.last_confirmed_at ?? "not confirmed");

  const snapshot = async () => Object.fromEntries((await readAllFacts(vault)).map(f => [f.id, JSON.stringify([f.status, f.kind, f.superseded_by, f.supersedes, f.valid_to, f.last_confirmed_at, f.doubt])]));
  const before = await snapshot();
  const report = await consolidateMemory(vault);
  console.log("consolidation:", JSON.stringify({ counts: report.counts, merged: report.merged.map(m => m.text), superseded: report.superseded.map(x => `${x.text} -> ${x.now}`), doubts: report.doubts.map(d => `${d.text} (${d.note})`), cleared: report.cleared, kinds: report.reclassified.map(k => k.to), errors: report.errors }, null, 1));
  const after = await snapshot();
  const touched = Object.keys(before).filter(id => before[id] !== after[id]);
  console.log(`consolidation changed ${touched.length} facts`);
  for (const d of report.doubts) {
    const seen = (await memoryContext(vault, d.text, { includeFoundation: false })).matches.find(m => m.id === d.id);
    assert.equal(seen?.metadata.doubt, d.note, "a memory in doubt stays in recall, with what is in doubt");
  }
  // An old transcript repeating a doubted memory leaves the doubt; hearing it again now settles it.
  if (report.doubts[0]) {
    const { id, text } = report.doubts[0], left = (await readFact(vault, id))!;
    await say(text, "2026-01-01T00:00:00Z");
    assert.equal((await readFact(vault, id))?.status, "needs_check");
    await say(text, new Date().toISOString());
    assert.equal((await readFact(vault, id))?.status, "active");
    await saveFact(vault, left);
  }
  const { reverted } = await revertConsolidation(vault, report.run, "memory-judge-check");
  assert.deepEqual(await snapshot(), before, "revert must restore every fact the run changed");
  console.log(`revert restored them (${reverted} log entries)`);
} finally {
  await dropIndex(vault);
  await fs.rm(vault, { recursive: true, force: true });
}
process.exit(0);
