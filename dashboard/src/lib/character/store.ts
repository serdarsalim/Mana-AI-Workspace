// The self-memory on disk: one Markdown file per memory with frontmatter,
// readable in Obsidian or any editor, plus an append-only log of every
// change. Lives in its own vault folder (default 70_Self/), apart from
// Mana's facts about the person, which this module only reads.
//
//   values.md            2-3 lines of values. The only hand-written file.
//   self.md              the current self-description, in its own words
//   self-history/        every earlier version, so a change can be traced
//   episodes/YYYY-MM/    episodes, one file each
//   reflections/         conclusions drawn during sleep
//   points/              the ledger of what it raised and how it went
//   sleep/               one short report per sleep
//   log.jsonl            every create, recall, rewrite and fade
//   .state.json          sleep bookkeeping
//   .cache/              derived embeddings, safe to delete
//
// Frontmatter values are JSON, which is also valid YAML, so the files need
// no YAML parser (the same trick as dashboard/src/lib/memory-facts.ts).
// The cockpit is the only writer; every write is atomic (tmp + rename).
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DEFAULT_VALUES, EPISODE_KINDS, LANDED, MEMORY_STATUSES, POINT_STATUSES, REFLECTION_KINDS, type MemoryRecord, type Point, type SelfDescription } from "./types";

const MEMORY_FIELDS = ["id", "type", "kind", "importance", "created_at", "conversation", "last_recalled_at", "recall_count", "stability", "status", "point", "landed", "cites", "supersedes", "superseded_by", "version", "consolidated"] as const;
const POINT_FIELDS = ["id", "status", "created_at", "updated_at", "reopened_at", "withdrawn_at", "raised"] as const;
const DETAIL_HEADING = "\n\n## Detail\n";

export interface State {
  lastSleep: string | null;
  lastReflection: string | null;
  sleeps: number;
  /** New reflections exist that the self-description hasn't been rewritten from yet. */
  selfPending: boolean;
  /** Conversation id -> number of turns already extracted into episodes. */
  extracted: Record<string, number>;
}

export interface LogEntry {
  at: string;
  op: "create" | "recall" | "rewrite" | "fade-detail" | "fade" | "supersede" | "point" | "self" | "sleep";
  id?: string;
  [key: string]: unknown;
}

/** A stable uuid-shaped id from content, so the same memory always gets the same id. */
export function contentId(...parts: Array<string | number | null | undefined>): string {
  const h = createHash("sha256").update(parts.map(p => String(p ?? "")).join("␟")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function serializeFront(front: Record<string, unknown>, body: string): string {
  const lines = Object.entries(front).map(([k, v]) => `${k}: ${JSON.stringify(v ?? null)}`);
  return `---\n${lines.join("\n")}\n---\n${body.trim()}\n`;
}

export function parseFront(raw: string): { front: Record<string, unknown>; body: string } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { front: {}, body: raw.trim() };
  const front: Record<string, unknown> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!kv) continue;
    const v = kv[2]!.trim();
    // Hand-edited plain scalars are accepted on read.
    try { front[kv[1]!] = v === "" || v === "~" ? null : JSON.parse(v); }
    catch { front[kv[1]!] = v.replace(/^'(.*)'$/, "$1"); }
  }
  return { front, body: m[2]!.trim() };
}

const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown, fallback: number): number => (Number.isFinite(Number(v)) && v !== null ? Number(v) : fallback);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);

export function serializeMemory(m: MemoryRecord): string {
  const front = Object.fromEntries(MEMORY_FIELDS.map(k => [k, m[k]]));
  return serializeFront(front, m.detail ? `${m.text.trim()}${DETAIL_HEADING}${m.detail.trim()}` : m.text);
}

export function parseMemory(raw: string): MemoryRecord {
  const { front: f, body } = parseFront(raw);
  const at = body.indexOf(DETAIL_HEADING.trim());
  const text = (at >= 0 ? body.slice(0, at) : body).trim();
  const detail = at >= 0 ? body.slice(at + DETAIL_HEADING.trim().length).trim() || null : null;
  const id = str(f.id);
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) throw new Error("memory id missing or malformed");
  const type = f.type === "reflection" ? "reflection" : "episode";
  const kinds: readonly string[] = type === "reflection" ? REFLECTION_KINDS : EPISODE_KINDS;
  return {
    id, type, text, detail,
    kind: (kinds.includes(String(f.kind)) ? f.kind : type === "reflection" ? "lesson" : "exchange") as MemoryRecord["kind"],
    importance: Math.min(10, Math.max(1, num(f.importance, 5))),
    created_at: str(f.created_at) || new Date(0).toISOString(),
    conversation: str(f.conversation),
    last_recalled_at: str(f.last_recalled_at),
    recall_count: num(f.recall_count, 0),
    stability: Math.max(0.1, num(f.stability, 1)),
    status: oneOf(f.status, MEMORY_STATUSES, "active"),
    point: str(f.point),
    landed: f.landed == null ? null : oneOf(f.landed, LANDED, "unknown"),
    cites: Array.isArray(f.cites) ? f.cites.map(String) : [],
    supersedes: str(f.supersedes),
    superseded_by: str(f.superseded_by),
    version: num(f.version, 1),
    consolidated: f.consolidated === true,
  };
}

export function serializePoint(p: Point): string {
  return serializeFront(Object.fromEntries(POINT_FIELDS.map(k => [k, p[k]])), p.text);
}

export function parsePoint(raw: string): Point {
  const { front: f, body } = parseFront(raw);
  const id = str(f.id);
  if (!id) throw new Error("point id missing");
  return {
    id, text: body,
    status: oneOf(f.status, POINT_STATUSES, "open"),
    raised: Array.isArray(f.raised) ? (f.raised as Point["raised"]) : [],
    reopened_at: str(f.reopened_at),
    withdrawn_at: str(f.withdrawn_at),
    created_at: str(f.created_at) || new Date(0).toISOString(),
    updated_at: str(f.updated_at) || new Date(0).toISOString(),
  };
}

const README = `# Self

This folder is the character's memory of itself: what it said to you, how it
landed, where it was wrong, what it changed its mind about, and what it
concluded. It writes all of it. You can read all of it.

- \`values.md\` is the only file you write. Keep it to two or three lines.
- \`self.md\` is its self-description, in its own words, rewritten during sleep.
  Don't edit it. If you think it's wrong about itself, tell it so in
  conversation; the disagreement becomes part of its record.
- \`episodes/\`, \`reflections/\` and \`points/\` are its memories. Details fade
  unless they come up again, the way yours do. \`log.jsonl\` records every change.
- \`sleep/\` has one short report per consolidation run.
`;

async function writeAtomic(file: string, data: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, data, { mode: 0o600 });
  await fs.rename(tmp, file);
}

async function readDirFiles(dir: string): Promise<string[]> {
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
  const out: string[] = [];
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await readDirFiles(abs));
    else if (e.isFile() && e.name.endsWith(".md")) out.push(abs);
  }
  return out.sort();
}

const queues = new Map<string, Promise<unknown>>();

export class SelfStore {
  readonly root: string;
  memories = new Map<string, MemoryRecord>();
  points = new Map<string, Point>();
  self: SelfDescription = { text: "", version: 0, written_at: null, based_on: [], why: null };
  values = DEFAULT_VALUES;
  state: State = { lastSleep: null, lastReflection: null, sleeps: 0, selfPending: false, extracted: {} };
  /** Files that failed to parse on the last load; reported, never overwritten. */
  problems: string[] = [];

  constructor(root: string) { this.root = path.resolve(root); }

  /** Writes run one at a time per folder, like Mana's capture queue. */
  serial<T>(action: () => Promise<T>): Promise<T> {
    const prev = queues.get(this.root) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(action);
    queues.set(this.root, next.catch(() => {}));
    return next;
  }

  memoryFile(m: Pick<MemoryRecord, "id" | "type" | "created_at">): string {
    return m.type === "reflection"
      ? path.join(this.root, "reflections", `${m.id}.md`)
      : path.join(this.root, "episodes", m.created_at.slice(0, 7), `${m.id}.md`);
  }

  /** Creates the folder on first use and reads everything into memory. */
  async load(): Promise<this> {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    const exists = (rel: string) => fs.stat(path.join(this.root, rel)).then(() => true, () => false);
    if (!await exists("README.md")) await writeAtomic(path.join(this.root, "README.md"), README);
    if (!await exists("values.md")) await writeAtomic(path.join(this.root, "values.md"), `${DEFAULT_VALUES}\n`);

    this.problems = [];
    this.memories.clear();
    for (const file of [...await readDirFiles(path.join(this.root, "episodes")), ...await readDirFiles(path.join(this.root, "reflections"))]) {
      try { const m = parseMemory(await fs.readFile(file, "utf8")); this.memories.set(m.id, m); }
      catch (e) { this.problems.push(`${path.relative(this.root, file)}: ${(e as Error).message}`); }
    }
    this.points.clear();
    for (const file of await readDirFiles(path.join(this.root, "points"))) {
      try { const p = parsePoint(await fs.readFile(file, "utf8")); this.points.set(p.id, p); }
      catch (e) { this.problems.push(`${path.relative(this.root, file)}: ${(e as Error).message}`); }
    }
    const values = await fs.readFile(path.join(this.root, "values.md"), "utf8").catch(() => DEFAULT_VALUES);
    this.values = values.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith("#") && !l.startsWith("<!--")).slice(0, 3).join("\n") || DEFAULT_VALUES;
    const self = await fs.readFile(path.join(this.root, "self.md"), "utf8").catch(() => "");
    if (self) {
      const { front, body } = parseFront(self);
      this.self = { text: body, version: num(front.version, 1), written_at: str(front.written_at), based_on: Array.isArray(front.based_on) ? front.based_on.map(String) : [], why: str(front.why) };
    }
    const state = await fs.readFile(path.join(this.root, ".state.json"), "utf8").then(JSON.parse).catch(() => ({}));
    this.state = { lastSleep: state.lastSleep ?? null, lastReflection: state.lastReflection ?? null, sleeps: state.sleeps ?? 0, selfPending: state.selfPending === true, extracted: state.extracted ?? {} };
    return this;
  }

  async saveMemory(m: MemoryRecord): Promise<void> {
    this.memories.set(m.id, m);
    await writeAtomic(this.memoryFile(m), serializeMemory(m));
  }

  async savePoint(p: Point): Promise<void> {
    this.points.set(p.id, p);
    await writeAtomic(path.join(this.root, "points", `${p.id}.md`), serializePoint(p));
  }

  /** The old version goes to self-history/ before the new one replaces it. */
  async saveSelf(next: SelfDescription): Promise<void> {
    if (this.self.version > 0) {
      const name = `v${String(this.self.version).padStart(4, "0")}-${(this.self.written_at || "unknown").slice(0, 10)}.md`;
      await writeAtomic(path.join(this.root, "self-history", name), serializeFront({ version: this.self.version, written_at: this.self.written_at, based_on: this.self.based_on, why: this.self.why }, this.self.text));
    }
    this.self = next;
    await writeAtomic(path.join(this.root, "self.md"), serializeFront({ version: next.version, written_at: next.written_at, based_on: next.based_on, why: next.why }, next.text));
  }

  async selfHistory(): Promise<SelfDescription[]> {
    const files = await readDirFiles(path.join(this.root, "self-history"));
    const out: SelfDescription[] = [];
    for (const file of files) {
      const { front, body } = parseFront(await fs.readFile(file, "utf8"));
      out.push({ text: body, version: num(front.version, 0), written_at: str(front.written_at), based_on: Array.isArray(front.based_on) ? front.based_on.map(String) : [], why: str(front.why) });
    }
    return out.sort((a, b) => a.version - b.version);
  }

  async saveState(): Promise<void> {
    await writeAtomic(path.join(this.root, ".state.json"), JSON.stringify(this.state, null, 2) + "\n");
  }

  async writeSleepReport(name: string, markdown: string): Promise<string> {
    const rel = path.join("sleep", `${name}.md`);
    await writeAtomic(path.join(this.root, rel), markdown);
    return rel;
  }

  async log(entries: LogEntry | LogEntry[]): Promise<void> {
    const list = Array.isArray(entries) ? entries : [entries];
    if (!list.length) return;
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    await fs.appendFile(path.join(this.root, "log.jsonl"), list.map(e => JSON.stringify(e)).join("\n") + "\n", { mode: 0o600 });
  }

  async readLog(): Promise<LogEntry[]> {
    const raw = await fs.readFile(path.join(this.root, "log.jsonl"), "utf8").catch(() => "");
    return raw.split("\n").filter(Boolean).map(l => JSON.parse(l) as LogEntry);
  }

  active(): MemoryRecord[] {
    return [...this.memories.values()].filter(m => m.status === "active");
  }
}
