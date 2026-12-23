// Captured facts: the canonical store for memories that don't live in an
// authored vault file. One markdown file per fact under .memory/facts/ with
// YAML frontmatter, plus an append-only log.jsonl of every change, so any
// edit can be traced and reversed. The vector index is derived from these
// files and the vault (memory-index.ts) and can be rebuilt at any time.
//
// .memory/ is gitignored: facts never reach the vault repo. backup-db.sh
// copies them to the private backup repo.
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { MemoryDomain } from "./sentinel-policy";

export const FACT_KINDS = ["fact", "state", "event", "preference", "decision", "pattern"] as const;
export const FACT_STATUSES = ["active", "superseded", "forgotten", "pending_consent", "needs_check"] as const;
export type FactKind = typeof FACT_KINDS[number];
export type FactStatus = typeof FACT_STATUSES[number];

export interface Fact {
  id: string;
  text: string;
  kind: FactKind;
  domain: MemoryDomain;
  project: string | null;
  /** Where the statement came from: a conversation, transcript or file pointer. */
  source: string;
  /** Pointer to the private evidence, e.g. captures/<captureId>.json. */
  evidence: string | null;
  observed_at: string | null;
  recorded_at: string;
  valid_from: string | null;
  valid_to: string | null;
  status: FactStatus;
  /** With status needs_check: what is in doubt, shown next to the memory wherever it's recalled. */
  doubt: string | null;
  supersedes: string | null;
  superseded_by: string | null;
  /** The agent that wrote it (MCP clientInfo name, "cockpit", "distill"...). */
  writer_agent: string;
  authorization: string | null;
  last_confirmed_at: string | null;
}

// Frontmatter field order. `text` is the markdown body.
const FIELDS = ["id", "kind", "domain", "project", "source", "evidence", "observed_at", "recorded_at", "valid_from", "valid_to", "status", "doubt", "supersedes", "superseded_by", "writer_agent", "authorization", "last_confirmed_at"] as const;
const DOMAINS: MemoryDomain[] = ["work", "family", "faith", "wellbeing", "general"];

// Every value is written as a JSON string, which is also a valid YAML
// double-quoted scalar, so the files stay readable YAML without a parser
// dependency. Hand-edited plain scalars are accepted on read.
export function serializeFact(fact: Fact): string {
  const front = FIELDS.map(k => `${k}: ${fact[k] === null ? "null" : JSON.stringify(String(fact[k]))}`).join("\n");
  return `---\n${front}\n---\n${fact.text.trim()}\n`;
}

export function parseFact(raw: string): Fact {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) throw new Error("fact file has no frontmatter");
  const values: Record<string, string | null> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!kv) continue;
    const v = kv[2]!.trim();
    values[kv[1]!] = v === "null" || v === "~" || v === "" ? null : v.startsWith("\"") ? JSON.parse(v) : v.replace(/^'(.*)'$/, "$1");
  }
  const fact = { ...Object.fromEntries(FIELDS.map(k => [k, values[k] ?? null])), text: m[2]!.trim() } as unknown as Fact;
  if (!fact.id || !/^[a-f0-9-]{36}$/.test(fact.id)) throw new Error("fact id missing or malformed");
  if (!FACT_STATUSES.includes(fact.status)) throw new Error(`unknown fact status ${fact.status}`);
  if (!FACT_KINDS.includes(fact.kind)) fact.kind = "fact";
  if (!DOMAINS.includes(fact.domain)) fact.domain = "general";
  if (!fact.recorded_at) fact.recorded_at = fact.observed_at || new Date(0).toISOString();
  if (!fact.source) fact.source = "unknown";
  if (!fact.writer_agent) fact.writer_agent = "unknown";
  return fact;
}

export function newFact(input: Pick<Fact, "text" | "domain" | "source" | "writer_agent"> & Partial<Fact>): Fact {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), kind: "fact", project: null, evidence: null,
    observed_at: now, recorded_at: now, valid_from: input.observed_at ?? now, valid_to: null,
    status: "active", doubt: null, supersedes: null, superseded_by: null, authorization: null, last_confirmed_at: null,
    ...input,
  };
}

// Pending-consent pointers get an id derived from their capture, so the
// same capture arriving twice doesn't create two pointers.
export function pendingFactId(captureId: string): string {
  const h = createHash("sha256").update(`pending:${captureId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export const factsDir = (vault: string) => path.join(vault, ".memory", "facts");
export const factFile = (id: string) => `.memory/facts/${id}.md`;

async function writeAtomic(file: string, data: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, data, { mode: 0o600 });
  await fs.rename(tmp, file);
}

export async function saveFact(vault: string, fact: Fact): Promise<void> {
  await writeAtomic(path.join(vault, factFile(fact.id)), serializeFact(fact));
}

export async function removeFact(vault: string, id: string): Promise<void> {
  if (!/^[a-f0-9-]{36}$/.test(id)) return;
  await fs.rm(path.join(vault, factFile(id)), { force: true });
}

export async function readFact(vault: string, id: string): Promise<Fact | null> {
  if (!/^[a-f0-9-]{36}$/.test(id)) return null;
  const raw = await fs.readFile(path.join(vault, factFile(id)), "utf8").catch(() => null);
  return raw === null ? null : parseFact(raw);
}

export async function readAllFacts(vault: string): Promise<Fact[]> {
  const names = await fs.readdir(factsDir(vault)).catch(() => [] as string[]);
  const facts: Fact[] = [];
  for (const name of names.filter(n => /^[a-f0-9-]{36}\.md$/.test(n))) {
    try { facts.push(parseFact(await fs.readFile(path.join(factsDir(vault), name), "utf8"))); }
    catch (error) { console.error(`[memory] skipped unreadable fact ${name}: ${error instanceof Error ? error.message : error}`); }
  }
  return facts;
}

export interface LogEntry {
  op: "add" | "confirm" | "supersede" | "forget" | "revise" | "migrate" | "pending" | "release" | "override" | "merge" | "check" | "reactivate" | "classify" | "revert";
  id: string;
  by: string;
  /** The consolidation run that made the change (memory-consolidate.ts), so a whole run can be reverted. */
  run?: string;
  /** Field values before the change, for reverting it. */
  prev?: Partial<Pick<Fact, "status" | "doubt" | "kind" | "valid_to" | "superseded_by" | "last_confirmed_at">>;
  [key: string]: unknown;
}

export async function appendLog(vault: string, entry: LogEntry): Promise<void> {
  await fs.mkdir(factsDir(vault), { recursive: true, mode: 0o700 });
  await fs.appendFile(path.join(factsDir(vault), "log.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 });
}

async function readLogEntries(vault: string): Promise<Array<LogEntry & { at: string }>> {
  const raw = await fs.readFile(path.join(factsDir(vault), "log.jsonl"), "utf8").catch(() => "");
  return raw.split("\n").filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

export async function readLog(vault: string, id: string): Promise<Array<LogEntry & { at: string }>> {
  return (await readLogEntries(vault)).filter(e => e.id === id || e.supersedes === id || e.superseded_by === id);
}

export async function readRunLog(vault: string, run: string): Promise<Array<LogEntry & { at: string }>> {
  return (await readLogEntries(vault)).filter(e => e.run === run);
}

// Corrections to authored vault text. Agents can revise or forget any
// recalled memory, but authored markdown changes only through governed
// writes, so a chunk is overridden by id instead of edited. Chunk ids hash
// the chunk's content: once the source text changes, the override lapses
// with it.
export interface ChunkOverride { status: "superseded" | "forgotten"; source: string; superseded_by?: string; authorization: string; at: string }
const overridesFile = (vault: string) => path.join(factsDir(vault), "chunk-overrides.json");

export async function readOverrides(vault: string): Promise<Record<string, ChunkOverride>> {
  return fs.readFile(overridesFile(vault), "utf8").then(JSON.parse).catch(() => ({}));
}

export async function setOverride(vault: string, chunkId: string, override: ChunkOverride): Promise<void> {
  const all = await readOverrides(vault);
  all[chunkId] = override;
  await writeAtomic(overridesFile(vault), JSON.stringify(all, null, 1) + "\n");
}

const normalize = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const sameStatement = (a: string, b: string) => normalize(a) === normalize(b);
