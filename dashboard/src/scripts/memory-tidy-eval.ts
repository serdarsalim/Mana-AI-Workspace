// Score the weekly tidy-up's second look (lib/memory-judge.ts) on a past run.
//
//   pnpm memory:tidy <run>        (on the Pro; run ids are in .memory/consolidation)
//
// The truth is what happened later to each memory the run flagged: confirmed
// means it was right as written, revised means partly out of date, forgotten
// means wrong. What the run merged or replaced has no later verdict and is
// listed as such. Each one is judged again with the evidence of that day:
// nothing recorded after the run, and every memory as it stood then. Reads only. MANA_TIDY_DETAIL=1 prints every verdict; it quotes memories.
import { promises as fs } from "node:fs";
import path from "node:path";
import { runResponses } from "../lib/ai";
import { evidenceFrom, secondLook } from "../lib/memory-consolidate";
import { readAllFacts, type Fact, type LogEntry } from "../lib/memory-facts";
import { embedPassage, neighbours } from "../lib/memory-index";
import type { Known, Suspect } from "../lib/memory-judge";
import { toKnown } from "../lib/memory-service";
import { manaPaths } from "../lib/paths";

const vault = manaPaths().vault;
const run = process.argv[2] || "";
const report = JSON.parse(await fs.readFile(path.join(vault, ".memory/consolidation", `${path.basename(run)}.json`), "utf8"));
const at = report.at as string;
const log = (await fs.readFile(path.join(vault, ".memory/facts/log.jsonl"), "utf8")).split("\n").filter(Boolean).map(l => JSON.parse(l) as LogEntry & { at: string });
const facts = new Map((await readAllFacts(vault)).map(f => [f.id, f]));

// Each memory's status when the run began: what the first change since then overwrote.
const then = new Map<string, string>();
for (const f of facts.values()) if ((f.recorded_at || "") <= at) then.set(f.id, f.status);
const undone = new Set<string>();
for (const e of log) {
  if (e.at < at || undone.has(e.id) || !then.has(e.id) || !["check", "merge", "supersede", "forget", "reactivate"].includes(e.op)) continue;
  undone.add(e.id);
  then.set(e.id, e.prev?.status || "active");
}
const truth = new Map<string, "right" | "partly" | "wrong">();
for (const e of log.filter(e => e.at > at && e.run !== run)) {
  if (e.op === "reactivate" && e.by !== "distill") truth.set(e.id, "right");
  if (e.op === "supersede" && e.superseded_by) truth.set(e.id, "partly");
  if (e.op === "forget") truth.set(e.id, "wrong");
}

const suspects: Suspect[] = [];
const names = new Map<string, string>();
const known = (f: Fact): Known => ({ ...toKnown(f), status: "active" });
const filter = { must: [{ key: "status", match: { any: ["active", "superseded", "needs_check"] } }] };
async function suspect(id: string, was: string | undefined, suspicion: string, partnerId?: string, twin?: string) {
  const fact = facts.get(id), partner = partnerId ? facts.get(partnerId) : undefined;
  if (!fact || !was) return;
  names.set(id, was);
  const near = (await neighbours(vault, await embedPassage(fact.text), filter, 60))
    .filter(n => n.payload.ref === "chunk" ? n.payload.status === "active" && (n.payload.observed_at || "") <= at : then.get(n.id) === "active");
  suspects.push({ fact: known(fact), suspicion, evidence: evidenceFrom(known(fact), near, partner && known(partner)), ...(twin ? { twin } : {}) });
}
for (const c of report.checks || report.doubts) await suspect(c.id, truth.get(c.id), c.reason || c.note);
for (const m of report.merged) await suspect(m.dropped, "merged", `repeats another memory: ${m.reason}`, m.kept, m.kept);
for (const r of report.superseded) await suspect(r.old, "replaced", `replaced by a newer memory: ${r.reason}`, r.by);
const started = Date.now();
const errors: string[] = [];
// MANA_TIDY_MODEL asks a GPT model over the cockpit's own OpenAI connection instead of the memory providers.
const model = process.env.MANA_TIDY_MODEL, effort = (process.env.MANA_TIDY_EFFORT || "low") as "low";
const verdicts = await secondLook(suspects, errors, model ? async (messages, contract) => contract.validate((await runResponses({
  call: "memory", model, effort, instructions: messages[0]!.content, input: messages[1]!.content, schema: { name: "second_look", schema: contract.schema, strict: true }, timeoutMs: 120_000,
})).text) : undefined);
const table: Record<string, Record<string, number>> = {};
for (const [i, s] of suspects.entries()) {
  const v = verdicts[i]?.verdict ?? "no answer", was = names.get(s.fact.id)!;
  (table[was] ??= {})[v] = (table[was]![v] || 0) + 1;
  if (process.env.MANA_TIDY_DETAIL === "1") console.log("DETAIL " + JSON.stringify({ id: s.fact.id, was, ...verdicts[i], text: s.fact.text, suspicion: s.suspicion, evidence: s.evidence }));
}
console.log(`${suspects.length} flagged memories from ${run}, ${Math.round((Date.now() - started) / 1000)} s, ${errors.length} errors`, errors.slice(0, 2));
console.table(table);
console.log(`true memories taken out of recall: ${(table.right?.replaced || 0)} of ${Object.values(table.right || {}).reduce((a, b) => a + b, 0)} (the run itself: all of them)`);
process.exit(0);
