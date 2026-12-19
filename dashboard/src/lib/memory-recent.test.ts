// unrun src/lib/memory-recent.test.ts
// The "Saved lately" list in Settings → Memory: newest first, only what is
// still remembered, long texts clipped, in pages.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { newFact, saveFact } from "./memory-facts";
import { recentFacts } from "./memory-service";

const vault = await fs.mkdtemp(path.join(os.tmpdir(), "mana-recent-"));
try {
  assert.deepEqual(await recentFacts(vault), { total: 0, facts: [] }, "an empty memory lists nothing");
  const at = (minute: number) => `2026-11-27T08:${String(minute).padStart(2, "0")}:00.000Z`;
  const fact = (text: string, minute: number, extra = {}) =>
    saveFact(vault, newFact({ text, domain: "work", source: "test", writer_agent: "claude-code", recorded_at: at(minute), ...extra }));
  await fact("Oldest fact.", 1, { project: "acme" });
  await fact("Flagged for a check, still remembered.", 2, { status: "needs_check", domain: "family", writer_agent: "distill" });
  await fact("Replaced by a newer version.", 3, { status: "superseded" });
  await fact("He asked Mana to forget this.", 4, { status: "forgotten" });
  await fact("", 5, { status: "pending_consent" });
  await fact(`Long. ${"word ".repeat(200)}`, 6);

  const all = await recentFacts(vault);
  assert.equal(all.total, 3, "superseded, forgotten and empty pointer facts are left out");
  assert.deepEqual(all.facts.map(f => f.at), [at(6), at(2), at(1)], "newest first");
  const [long, flagged, oldest] = all.facts;
  assert.ok(long!.clipped && long!.text.length <= 401 && long!.text.endsWith("…"), "a long fact is clipped");
  assert.deepEqual([flagged!.domain, flagged!.by, flagged!.clipped], ["family", "distill", undefined]);
  assert.deepEqual([oldest!.text, oldest!.project], ["Oldest fact.", "acme"]);
  assert.match(oldest!.id, /^[a-f0-9-]{36}$/);

  const page = await recentFacts(vault, { limit: 1, offset: 1 });
  assert.deepEqual([page.total, page.facts.length, page.facts[0]!.at], [3, 1, at(2)], "pages by limit and offset");
} finally {
  await fs.rm(vault, { recursive: true, force: true });
}
console.log("memory-recent: ok");
