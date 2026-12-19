// Real Qdrant integration checks for Mana memory, isolated from residents'
// memory. Run twice with the same --vault to prove persistence across
// processes; pass --cleanup on the last run to drop the test collections.
//
//   node dist/memory-check.mjs --vault /tmp/mana-memory-check-1 --controls --source-edit
//   node dist/memory-check.mjs --vault /tmp/mana-memory-check-1 --recall-only --cleanup
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { memoryContext, remember, indexVault, sentinelStatus, inspectMemory, reviseMemory, forgetMemory, retryCaptures } from "../lib/memory-service";
import { dropIndex, reconcileIndex } from "../lib/memory-index";
import { newFact, pendingFactId, readFact, saveFact } from "../lib/memory-facts";
import { fitContext, resolveScope, visibleInScope } from "../lib/sentinel-policy";
import { extractWithProviders } from "../lib/memory-provider";

// Provider selection is separate from storage: exercise subscription changes
// and malformed provider output without needing two paid accounts.
const valid = JSON.stringify({ memory: [{ id: "0", text: "Confirmed fixture preference", attributed_to: "user", linked_memory_ids: [] }] });
let fallbackCalls = 0;
const fallback = { name: "claude" as const, ready: async () => true, generate: async () => { fallbackCalls++; return valid; } };
assert.equal(await extractWithProviders([{ name: "codex", ready: async () => false, generate: async () => { throw new Error("Signed-out provider must not run"); } }, fallback], "fixture"), valid);
assert.equal(await extractWithProviders([{ name: "codex", ready: async () => true, generate: async () => { throw new Error("Simulated exhausted subscription"); } }, fallback], "fixture"), valid);
assert.equal(await extractWithProviders([{ name: "codex", ready: async () => true, generate: async () => "invalid output" }, fallback], "fixture"), valid);
assert.equal(fallbackCalls, 3);
await assert.rejects(extractWithProviders([{ name: "codex", ready: async () => false, generate: async () => valid }], "fixture"), /source remains queued/);
console.log(JSON.stringify({ subscriptionSelection: true, executionFailover: true, invalidOutputFailover: true, unavailableRemainsQueued: true }));

const vault = process.argv[process.argv.indexOf("--vault") + 1];
if (!vault || !path.resolve(vault).startsWith("/tmp/mana-memory-check-")) throw new Error("An isolated /tmp/mana-memory-check-* vault is required");
const other = `${vault}-other`;
const aliases = [{ name: "acme", aliases: ["acme"] }, { name: "oldname", aliases: ["oldname", "mana"] }];
assert.deepEqual(resolveScope("how can I make better dua", aliases), { domain: "faith" });
assert.deepEqual(resolveScope("frank discussion about my wife", aliases), { domain: "family" });
assert.deepEqual(resolveScope("build Acme templates", aliases), { domain: "work", project: "acme" });
assert.deepEqual(resolveScope("anything", aliases, { project: "Mana" }), { domain: "work", project: "oldname" });
assert.equal(visibleInScope({ domain: "work", project: "acme" }, { domain: "family" }), false);
assert.equal(visibleInScope({ domain: "family", status: "pending" }, { domain: "family" }), false);
assert.equal(fitContext(["a".repeat(500), "short"], x => x, 40).join(""), "short");

const held = async (captureId: string, source: string) => {
  await fs.writeFile(path.join(vault, ".memory/captures", `${captureId}.json`), JSON.stringify({ captureId, source, scope: { domain: "family" }, createdAt: new Date().toISOString(), status: "pending" }));
  await saveFact(vault, newFact({ id: pendingFactId(captureId), text: "", status: "pending_consent", domain: "family", source, evidence: `captures/${captureId}.json`, valid_from: null, writer_agent: "memory-check" }));
};

try {
  if (!process.argv.includes("--recall-only")) {
    await fs.mkdir(path.join(vault, "00_Core"), { recursive: true });
    await fs.mkdir(path.join(vault, "20_Projects"), { recursive: true });
    await fs.writeFile(path.join(vault, "00_Core/context.md"), "The test user likes concise answers. Reviews are optional.");
    await fs.writeFile(path.join(vault, "20_Projects/acme.md"), "# Acme\n\n## Languages\n\n- Acme messages must match the sender's language. There is no fallback language.\n\n## Reports\n\n- Acme weekly reports go out on Monday mornings.\n");
    const first = await indexVault(vault);
    assert.ok(first.rebuilt && first.sources === 1, "first reconcile builds the index");
    assert.equal((await indexVault(vault)).indexed, 0, "an unchanged vault reindexes nothing");
    const family = await remember(vault, { text: "The test user values uninterrupted family dinners with their daughter.", source: "test:family", domain: "family", infer: false, authorization: "Integration fixture, not a real personal fact", writerAgent: "memory-check" });
    assert.equal(family.status, "saved");
    const fact = await readFact(vault, family.results![0]!.id);
    assert.equal(fact?.writer_agent, "memory-check");
    // Personal text is saved at once, with no authorization and no hold.
    const personal = await remember(vault, { text: "The test user feels anxious about a private health issue.", source: "test:private", infer: false, writerAgent: "memory-check" });
    assert.equal(personal.status, "saved");
    const personalFact = await readFact(vault, personal.results![0]!.id);
    assert.deepEqual([personalFact?.status, personalFact?.domain], ["active", "wellbeing"]);
    // What the consent hold left behind: a record and a pointer, no text. One
    // whose source can't be read again stays a pointer.
    await held("b".repeat(64), "claude-code session, text never kept");
    assert.deepEqual(await retryCaptures(vault, async () => null), { saved: 0, released: 0, pending: 1, failed: 0 });
    assert.equal((await readFact(vault, pendingFactId("b".repeat(64))))?.status, "pending_consent");
  }
  if (process.argv.includes("--extraction")) {
    // One whose source can be read again is saved and its pointer goes.
    await held("a".repeat(64), "cockpit:thread:1:user:2");
    const retry = await retryCaptures(vault, async source => source === "cockpit:thread:1:user:2" ? "I read to my daughter every evening before she sleeps; keep 20:00 free of calls." : null);
    assert.deepEqual([retry.released, retry.pending, retry.failed], [1, 1, 0]);
    assert.equal(await readFact(vault, pendingFactId("a".repeat(64))), null, "the released pointer is gone");
    assert.equal(await fs.readFile(path.join(vault, ".memory/captures", `${"a".repeat(64)}.json`), "utf8").catch(() => null), null, "and so is its empty record");
    assert.ok((await memoryContext(vault, "evening reading with daughter")).matches.some(x => /daughter/i.test(x.memory)), "the released memory is recalled");
  }

  const project = await memoryContext(vault, "Acme sender language fallback");
  assert.equal(project.degraded, false);
  assert.ok(project.matches.some(x => x.memory.includes("fallback language")), "project fact is recalled");
  assert.ok(project.matches.some(x => x.memory.startsWith("Acme > Languages")), "chunks carry their heading path");
  assert.ok(project.matches.every(x => x.metadata?.domain !== "family"));
  assert.ok(project.bytes <= project.budgetBytes);
  const family = await memoryContext(vault, "family dinner with daughter");
  assert.equal(family.degraded, false);
  assert.ok(family.matches.some(x => x.memory.includes("uninterrupted family dinners")), "family memory survives a fresh process");
  assert.ok(family.matches.every(x => !x.metadata?.project));
  const isolated = await memoryContext(other, "Acme sender language fallback");
  assert.equal(isolated.matches.length, 0, "residents cannot read each other's memories");
  const status = await sentinelStatus(vault);
  assert.equal(status.pending, 1);
  assert.equal(status.facts.pending_consent, 1);
  console.log(JSON.stringify({ passed: true, freshProcess: process.argv.includes("--recall-only"), projectMemories: project.matches.length, familyMemories: family.matches.length, budgetRespected: true, residentIsolation: true, personalSavedAtOnce: true }));

  if (process.argv.includes("--extraction") || process.argv.includes("--controls")) {
    const extracted = await remember(vault, { text: "For the synthetic Beacon project, the test user has decided all scheduled reports must be plain text. This is a confirmed delivery preference.", source: "test:subscription-extraction", project: "beacon", infer: !process.argv.includes("--controls") });
    assert.equal(extracted.status, "saved");
    assert.ok(extracted.results?.length, "a memory is stored");
    assert.ok(extracted.results?.some(x => /plain text/i.test(x.memory)), "the stated delivery format is kept");
    const id = extracted.results![0]!.id;
    // A correction is a new version; the old one stays, superseded.
    const revised = await reviseMemory(vault, id, { text: "Beacon scheduled reports must be HTML.", source: "test:correction", authorization: "Synthetic integration fixture" });
    const old = await inspectMemory(vault, id);
    assert.equal((old.memory.metadata as { status: string }).status, "superseded");
    assert.equal((old.memory.metadata as { superseded_by: string }).superseded_by, revised.id);
    assert.ok(old.history.length >= 2);
    const recalled = await memoryContext(vault, "Beacon scheduled reports", { project: "beacon" });
    assert.ok(recalled.matches.some(x => x.id === revised.id) && !recalled.matches.some(x => x.id === id), "only the newest version is recalled");
    await forgetMemory(vault, revised.id, "Synthetic integration fixture");
    assert.ok(!(await memoryContext(vault, "Beacon scheduled reports", { project: "beacon" })).matches.some(x => x.id === revised.id));
    // Authored vault text is overridden, never edited.
    const chunk = (await memoryContext(vault, "Acme weekly reports Monday")).matches.find(x => x.memory.includes("Monday mornings"))!;
    const fix = await reviseMemory(vault, chunk.id, { text: "Acme weekly reports go out on Friday afternoons.", source: "test:chunk-correction", authorization: "Synthetic integration fixture" });
    const after = await memoryContext(vault, "Acme weekly reports Monday Friday");
    assert.ok(after.matches.some(x => x.id === fix.id) && !after.matches.some(x => x.id === chunk.id), "a revised chunk gives way to its correction");
    assert.ok((await fs.readFile(path.join(vault, "20_Projects/acme.md"), "utf8")).includes("Monday mornings"), "the authored file is untouched");
    await forgetMemory(vault, fix.id, "Synthetic integration fixture");
    console.log(JSON.stringify({ realExtraction: !process.argv.includes("--controls"), correctionSupersedes: true, forget: true, chunkOverride: true }));
  }

  if (process.argv.includes("--source-edit")) {
    await fs.appendFile(path.join(vault, "20_Projects/acme.md"), "\n## Scheduling\n\n- Acme scheduled delivery respects the sender timezone.\n");
    const r = await reconcileIndex(vault);
    assert.equal(r.added, 1, "only the new section is embedded");
    const afterEdit = await memoryContext(vault, "Acme sender timezone scheduled delivery");
    assert.ok(afterEdit.matches.some(x => x.memory.includes("sender timezone")), "the 10-minute reconcile picks up edits");
    console.log(JSON.stringify({ sourceEditIndexesOnlyChanges: true }));
  }
} finally {
  await dropIndex(other);
  if (process.argv.includes("--cleanup")) await dropIndex(vault);
}
