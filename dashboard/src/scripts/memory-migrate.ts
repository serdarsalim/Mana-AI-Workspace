// One-off: move Mem0's conversational memories into fact files.
//
// Only memories that came from conversations and transcripts move. Mem0's
// copies of vault files are not migrated: the new index derives those from
// the vault itself. Pending-consent captures become pointer facts (source
// and evidence path, no text). Ids are kept, so an id an agent already holds
// still resolves. Idempotent: existing facts are skipped, so it can run
// again right before cutover to pick up late captures.
//
//   npx unrun src/scripts/memory-migrate.ts --vault /path/to/vault [--dry-run] [--export <memories.json>]
import { promises as fs } from "node:fs";
import path from "node:path";
import { appendLog, newFact, pendingFactId, readFact, saveFact, type Fact, type FactKind } from "../lib/memory-facts";
import type { MemoryDomain } from "../lib/sentinel-policy";

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const vault = arg("--vault");
if (!vault) throw new Error("--vault is required");
const dryRun = process.argv.includes("--dry-run");
const exportFile = arg("--export") || path.join(vault, ".memory", "memories.json");

interface Mem0Item { id: string; memory: string; createdAt?: string; updatedAt?: string; metadata?: Record<string, unknown> }
const { memories } = JSON.parse(await fs.readFile(exportFile, "utf8")) as { memories: Mem0Item[] };
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const kinds: Record<string, FactKind> = { fact: "fact", experience: "event", decision: "decision", preference: "preference", pattern: "pattern" };
const isVaultCopy = (source: string) => /^\d{2}_/.test(source);

let migrated = 0, skipped = 0, pending = 0;
for (const m of memories) {
  const meta = m.metadata || {};
  const source = str(meta.source) || "unknown";
  if (isVaultCopy(source)) continue;
  if (await readFact(vault, m.id)) { skipped++; continue; }
  const observed = str(meta.observedAt) || str(meta.recordedAt) || m.createdAt || new Date().toISOString();
  const fact: Fact = {
    ...newFact({ text: m.memory.trim(), domain: (str(meta.domain) || "general") as MemoryDomain, source, writer_agent: "mem0-migration" }),
    id: m.id,
    kind: kinds[String(meta.kind)] || "fact",
    project: str(meta.project),
    evidence: str(meta.captureId) ? `captures/${meta.captureId}.json` : null,
    observed_at: observed,
    recorded_at: str(meta.recordedAt) || m.createdAt || observed,
    valid_from: observed,
    authorization: str(meta.authorization),
    last_confirmed_at: m.updatedAt && m.updatedAt !== m.createdAt ? m.updatedAt : null,
  };
  if (!dryRun) {
    await saveFact(vault, fact);
    await appendLog(vault, { op: "migrate", id: fact.id, by: "mem0-migration", from: "mem0", source });
  }
  migrated++;
  console.log(`${dryRun ? "would migrate" : "migrated"} ${fact.id} [${fact.domain}${fact.project ? `/${fact.project}` : ""}] ${fact.text.slice(0, 90).replace(/\s+/g, " ")}`);
}

// Pending-consent captures: pointers only, never the withheld text.
const capturesDir = path.join(vault, ".memory", "captures");
for (const name of (await fs.readdir(capturesDir).catch(() => [] as string[])).filter(n => n.endsWith(".json"))) {
  const c = JSON.parse(await fs.readFile(path.join(capturesDir, name), "utf8"));
  if (c.status !== "pending") continue;
  const id = pendingFactId(c.captureId);
  if (await readFact(vault, id)) { skipped++; continue; }
  const fact = newFact({ id, text: "", status: "pending_consent", domain: c.scope?.domain || "general", project: c.scope?.project ?? null, source: c.source, evidence: `captures/${c.captureId}.json`, observed_at: c.createdAt, recorded_at: c.createdAt, valid_from: null, writer_agent: "mem0-migration" });
  if (!dryRun) {
    await saveFact(vault, fact);
    await appendLog(vault, { op: "pending", id, by: "mem0-migration", source: c.source });
  }
  pending++;
  console.log(`${dryRun ? "would keep" : "kept"} pending pointer ${id} for ${c.source}`);
}
console.log(JSON.stringify({ dryRun, migrated, pending, skipped }));
