// unrun src/lib/memory-doubt.test.ts
// A repeat counts from the day it was said. The nightly distill reads
// transcripts that can be weeks old: one repeating a memory now in doubt, or
// one since replaced or dropped, is old news and brings nothing back.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendLog, newFact, readAllFacts, readFact, saveFact, type Fact } from "./memory-facts";
import { pointsFor } from "./memory-index";
import { remember } from "./memory-service";

const vault = await fs.mkdtemp(path.join(os.tmpdir(), "mana-doubt-"));
try {
  const fact = async (text: string, extra: Partial<Fact> = {}) => { const f = newFact({ text, domain: "work", source: "test", writer_agent: "test", observed_at: "2026-10-01T00:00:00.000Z", ...extra }); await saveFact(vault, f); return f; };
  const heard = (text: string, observedAt: string) => remember(vault, { text, source: `transcript of ${observedAt}`, domain: "work", infer: false, observedAt, writerAgent: "distill" });

  const doubted = await fact("The signing tool is DocSign.", { status: "needs_check", doubt: "Replaced in November." });
  await appendLog(vault, { op: "check", id: doubted.id, by: "consolidation" });
  await heard(doubted.text, "2026-10-20T00:00:00.000Z");
  const still = (await readFact(vault, doubted.id))!;
  assert.deepEqual([still.status, still.doubt, still.last_confirmed_at], ["needs_check", "Replaced in November.", "2026-10-20T00:00:00.000Z"]);

  const current = await fact("The office is in Vienna.", { last_confirmed_at: "2026-11-05T00:00:00.000Z" });
  await heard(current.text, "2026-10-20T00:00:00.000Z");
  assert.equal((await readFact(vault, current.id))!.last_confirmed_at, "2026-11-05T00:00:00.000Z", "an older repeat doesn't move the date back");

  await fact("Invoices go out on Fridays.", { status: "superseded", valid_to: "2026-11-01T00:00:00.000Z" });
  await fact("The logo is green.", { status: "forgotten", valid_to: "2026-11-01T00:00:00.000Z" });
  await heard("Invoices go out on Fridays.", "2026-10-20T00:00:00.000Z");
  await heard("The logo is green.", "2026-10-20T00:00:00.000Z");
  assert.equal((await readAllFacts(vault)).length, 4, "nothing replaced or dropped came back");

  // The note travels with the memory into the index, and only there.
  const raw = async (f: Fact) => pointsFor(`.memory/facts/${f.id}.md`, await fs.readFile(path.join(vault, `.memory/facts/${f.id}.md`), "utf8"), [], {})[0]!.payload;
  assert.equal((await raw(doubted)).doubt, "Replaced in November.");
  assert.ok(!("doubt" in await raw(current)));
} finally {
  await fs.rm(vault, { recursive: true, force: true });
}
console.log("memory-doubt: ok");
