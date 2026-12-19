// The action journal (R5): every action the companion runs, with what it
// changed and how to take it back.
//
// It's diff-based. Before an action the journal reads the planner rows the
// action can touch; after it, it reads them again. The difference is the
// action's effect, whatever verb it was:
//
//   - nothing changed       the action failed, even if Mana said nothing
//                           (an unknown id makes executeOps a silent no-op)
//   - some of a unit failed the part that ran is rolled back at once, so a
//                           park never leaves the task in two places
//   - undo                  recreate what was deleted (text, week, done,
//                           goal and key-result links, position), revert
//                           what was modified, delete what was created.
//                           Only if nobody changed those rows since.
//
// Recreated rows get new ids (SQLite assigns them); the journal remembers
// the mapping so a later undo still finds them.
//
// A change to one of the Workshop's agent docs is journaled the same way,
// with the doc as it was: undo puts it back if nobody changed it since.
// A change to one of his notes keeps its passages too: he types in the note
// around it, so apply and undo land by passage when the rest has moved on.
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { docHash, reapplyHunks, type AgentDocs, type Hunk, type NoteFiles } from "./companion-docs";
import type { NoteMutation, NoteSnapshot } from "./companion-note-crud";
import { applyShopping, undoShopping, type ShoppingChange, type ShoppingStore } from "./companion-grocery";
import { targetOf, type ParsedOps, type PlannedUnit } from "./companion-ops";
import type { ActionNote, CommitmentRow, GoalRow, IdeaRow, IsoWeek, KeyResultRow, LiveAgentEvent, Planner, RowKind, RowRef } from "./companion-types";

type Row = GoalRow | KeyResultRow | CommitmentRow | IdeaRow;

export interface Snapshot {
  goals: Record<number, GoalRow>;
  krs: Record<number, KeyResultRow>;
  /** goal id -> its key results, in order */
  krOrder: Record<number, number[]>;
  commitments: Record<number, CommitmentRow>;
  /** week -> its tasks, in order */
  weekOrder: Record<string, number[]>;
  ideas: Record<number, IdeaRow>;
  ideaOrder: number[];
}

export function snapshot(p: Planner, weeks: Iterable<IsoWeek>): Snapshot {
  const s: Snapshot = { goals: {}, krs: {}, krOrder: {}, commitments: {}, weekOrder: {}, ideas: {}, ideaOrder: [] };
  for (const g of p.goals()) {
    s.goals[g.id] = { ...g };
    const krs = p.keyResults(g.id);
    s.krOrder[g.id] = krs.map(k => k.id);
    for (const k of krs) s.krs[k.id] = { ...k };
  }
  for (const w of new Set(weeks)) {
    const list = p.commitments(w);
    s.weekOrder[w] = list.map(c => c.id);
    for (const c of list) s.commitments[c.id] = { ...c };
  }
  const ideas = p.ideas();
  s.ideaOrder = ideas.map(i => i.id);
  for (const i of ideas) s.ideas[i.id] = { ...i };
  return s;
}

const TABLES: Array<[RowKind, keyof Snapshot]> = [["goal", "goals"], ["kr", "krs"], ["commitment", "commitments"], ["idea", "ideas"]];
const FIELDS: Record<RowKind, string[]> = {
  goal: ["title", "status", "north_star", "target_date"],
  kr: ["title", "done", "target_date", "goal_id"],
  commitment: ["title", "week", "done", "goal_id", "key_result_id"],
  idea: ["text", "hidden"],
};

const WEEK_MS = 7 * 86_400_000;

/** The ISO week n weeks from this one. */
export function shiftWeek(week: IsoWeek, n: number): IsoWeek {
  const [y, w] = week.split("-W").map(Number) as [number, number];
  const jan4 = Date.UTC(y, 0, 4);
  const monday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * 86_400_000 + (w - 1) * WEEK_MS + n * WEEK_MS;
  const thursday = new Date(monday + 3 * 86_400_000);
  const ty = thursday.getUTCFullYear();
  const tj4 = Date.UTC(ty, 0, 4);
  const firstMonday = tj4 - ((new Date(tj4).getUTCDay() + 6) % 7) * 86_400_000;
  return `${ty}-W${String(Math.floor((monday - firstMonday) / WEEK_MS) + 1).padStart(2, "0")}` as IsoWeek;
}

export interface Change { kind: RowKind; id: number; type: "created" | "deleted" | "modified"; before?: Row; after?: Row; fields?: string[]; index?: number }

function indexIn(s: Snapshot, kind: RowKind, row: Row): number {
  if (kind === "idea") return s.ideaOrder.indexOf(row.id);
  if (kind === "commitment") return (s.weekOrder[(row as CommitmentRow).week] ?? []).indexOf(row.id);
  if (kind === "kr") return (s.krOrder[(row as KeyResultRow).goal_id] ?? []).indexOf(row.id);
  return -1;
}

/** What changed between two snapshots. A commitment only counts as deleted
 * if its week was watched in both (it didn't just move out of view). */
export function diff(a: Snapshot, b: Snapshot): Change[] {
  const out: Change[] = [];
  for (const [kind, table] of TABLES) {
    const A = a[table] as Record<number, Row>, B = b[table] as Record<number, Row>;
    for (const id of Object.keys(A).map(Number)) {
      const before = A[id]!, after = B[id];
      if (!after) {
        if (kind === "commitment" && !(String((before as CommitmentRow).week) in b.weekOrder)) continue;
        out.push({ kind, id, type: "deleted", before, index: indexIn(a, kind, before) });
        continue;
      }
      const fields = FIELDS[kind].filter(f => (before as unknown as Record<string, unknown>)[f] !== (after as unknown as Record<string, unknown>)[f]);
      if (fields.length) out.push({ kind, id, type: "modified", before, after, fields, index: indexIn(a, kind, before) });
    }
    for (const id of Object.keys(B).map(Number)) if (!A[id]) {
      // A commitment moved in from an unwatched week is a modification we can't see, not a creation.
      out.push({ kind, id, type: "created", after: B[id]! });
    }
  }
  return out;
}

/** An agent doc change: the doc before it, and how both versions hash, so undo knows nobody touched it since. */
export interface DocChange {
  file: string; label: string; before: string; beforeHash: string; afterHash: string;
  /** A note under Notes/, not an agent doc: undo takes its passages back. */
  note?: boolean;
  hunks?: Hunk[];
}

export interface JournalEntry {
  id: string;
  at: string;
  conversation: string | null;
  kind: "action" | "undo";
  ops: string[];
  status: "ok" | "error";
  note: string;
  error?: string;
  changes: Change[];
  undoable: boolean;
  /** action entries: when it was undone. */
  undoneAt?: string | null;
  /** undo entries: the action it undid. */
  of?: string;
  /** Rows recreated by an undo: old id -> new id. */
  remap?: Array<{ kind: RowKind; from: number; to: number }>;
  /** action entries for an agent doc change. */
  doc?: DocChange;
  shopping?: ShoppingChange[];
  noteChange?: { file: string; before: string | null; afterFile: string | null; after: string | null; trashed?: string };
}

export interface UnitResult { entry: JournalEntry; action: ActionNote; live: LiveAgentEvent | null }

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const titleOf = (r: Row | undefined) => clean(r ? ("text" in r ? r.text : r.title) : "");

// The same words Mana's own agents use for planner notes (mcp/src/server.js:
// "Parked: X", "Done: X", weekLabel, dateLabel, GOAL_STATUS_NOTE), so the
// bubble and the note beside the planner tabs read alike.
export function weekLabel(w: string, current: IsoWeek): string {
  if (w === current) return "this week";
  return `week ${Number(w.split("-W")[1])}${w.slice(0, 4) === current.slice(0, 4) ? "" : ` of ${w.slice(0, 4)}`}`;
}
export function dateLabel(ymd: string, current: IsoWeek): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(ymd.slice(0, 4) === current.slice(0, 4) ? {} : { year: "numeric" }), timeZone: "UTC" });
}
const STATUS_NOTE: Record<string, string> = { active: "Restored", paused: "Paused", shipped: "Shipped", killed: "Archived" };

/** The bubble's line for what a unit did, in plain words: titles, never ids or marker syntax. */
export function describe(unit: PlannedUnit, changes: Change[], current: IsoWeek): string {
  const op = unit.ops[0]!;
  const created = changes.find(c => c.type === "created");
  const deleted = changes.find(c => c.type === "deleted");
  const modified = changes.find(c => c.type === "modified");
  const week = (r: Row | undefined) => (r as CommitmentRow | undefined)?.week ?? current;
  if (unit.park) return `Parked: ${titleOf(deleted?.before ?? created?.after)}`;
  switch (op.verb) {
    case "add-idea": return `Added to Parked: ${titleOf(created?.after)}`;
    case "add-commitment": return week(created?.after) === current ? `Added: ${titleOf(created?.after)}` : `Added to ${weekLabel(week(created?.after), current)}: ${titleOf(created?.after)}`;
    case "add-goal": case "add-kr": return `Added: ${titleOf(created?.after)}`;
    case "promote-idea": return `Unparked: ${titleOf(deleted?.before)}`;
    case "rename-idea": case "rename-commitment": case "rename-goal": case "rename-kr": return `Renamed: ${titleOf(modified?.after)}`;
    case "hide-idea": return `Hidden: ${titleOf(modified?.before)}`;
    case "show-idea": return `Unhidden: ${titleOf(modified?.before)}`;
    case "done": return `Done: ${titleOf(modified?.before)}`;
    case "carry-commitment": return `Moved to ${weekLabel(op.args.week || current, current)}: ${titleOf(modified?.before ?? deleted?.before)}`;
    case "remove":
      if (modified?.kind === "goal") return `Archived: ${titleOf(modified.before)}`;
      return `Deleted: ${titleOf(deleted?.before)}`;
    case "remove-idea": return `Deleted: ${titleOf(deleted?.before)}`;
    case "set-goal": {
      const g = modified?.before as GoalRow | undefined, after = modified?.after as GoalRow | undefined;
      if (op.args.status && after) return `${STATUS_NOTE[after.status] ?? "Updated"}: ${titleOf(g)}`;
      if (op.args.by && after?.target_date) return `${titleOf(g)} due ${dateLabel(after.target_date, current)}`;
      return `Updated: ${titleOf(after)}`;
    }
    case "set-kr": {
      const k = modified?.after as KeyResultRow | undefined;
      if (op.args.by !== undefined && k) return k.target_date ? `${titleOf(k)} due ${dateLabel(k.target_date, current)}` : `No date: ${titleOf(k)}`;
      return `Updated: ${titleOf(k)}`;
    }
    default: return "Changed";
  }
}

const VIEW: Record<RowKind, LiveAgentEvent["view"]> = { goal: "goals", kr: "goals", commitment: "week", idea: "ideas" };

/** Mana's error lines are for agents ("goal#12 not found ... re-read the snapshot"); his bubble gets words. */
function humanError(op: ParsedOps, raw: string | null, missing: RowRef | null): string {
  if (missing) return `there's no ${missing.kind === "kr" ? "key result" : missing.kind === "commitment" ? "task" : missing.kind} like that any more`;
  if (raw && /not found/i.test(raw)) return "that row isn't there any more";
  if (raw) return raw.replace(/\s*[—-]+\s*re-read.*$/i, "").replace(/#/g, " ").trim();
  return `Mana didn't run ${op.verb}`;
}

export interface JournalOptions {
  /** <dataDir>/journal.jsonl; null keeps it in memory. */
  file: string | null;
  now?: () => number;
  /** How long after an action the server still accepts its undo. The chip shows for 30 s. */
  undoWindowMs?: number;
  /** The Workshop's agent docs, for doc changes and their undo. */
  docs?: AgentDocs | null;
  /** His notes, for note changes and their undo. */
  notes?: NoteFiles | null;
  shopping?: ShoppingStore | null;
}

export class ActionJournal {
  private entries = new Map<string, JournalEntry>();
  private order: string[] = [];
  private remap = new Map<string, number>();
  private now: () => number;
  private undoWindowMs: number;
  private loaded = false;

  constructor(private planner: Planner, private opts: JournalOptions) {
    this.now = opts.now ?? Date.now;
    this.undoWindowMs = opts.undoWindowMs ?? 120_000;
  }

  async runNoteMutation(op: NoteMutation, snapshot: NoteSnapshot | null, conversation: string): Promise<UnitResult> {
    await this.load();
    const notes = this.opts.notes;
    const at = new Date(this.now()).toISOString(), id = createHash("sha256").update(`${at} note ${Math.random()}`).digest("hex").slice(0, 16);
    let file = op.op === "create" ? "" : op.file, afterFile: string | null = file, before: string | null = null, after: string | null = null, trashed: string | undefined;
    let error: string | null = null;
    try {
      if (!notes) throw new Error("I can't reach your notes");
      if (op.op === "create") {
        if (!notes.create) throw new Error("creating notes is unavailable");
        file = afterFile = await notes.create(op.content); after = op.content;
      } else {
        before = await notes.read(file);
        if (before === null || !snapshot || docHash(before) !== snapshot.hash) throw new Error("the note changed since I read it, so I left it");
        if (op.op === "delete") {
          if (!notes.remove) throw new Error("deleting notes is unavailable");
          trashed = await notes.remove(file); afterFile = null;
        } else if (op.op === "rename") {
          if (!notes.rename) throw new Error("renaming notes is unavailable");
          afterFile = await notes.rename(file, op.title!); after = await notes.read(afterFile);
        } else {
          after = op.op === "append" ? `${before.replace(/\s+$/, "")}\n\n${op.content!}` : op.content!;
          await notes.write(file, after);
        }
      }
    } catch (e) { error = e instanceof Error ? e.message : "I couldn't save the note"; }
    const ok = !error;
    const title = (after ?? before ?? "").split("\n").map(l => l.replace(/^#+\s*/, "").trim()).find(Boolean) || "Untitled";
    const word = op.op === "create" ? "Created" : op.op === "delete" ? "Deleted" : op.op === "rename" ? "Renamed" : "Updated";
    const note = ok ? `${word}: ${title}` : `Couldn't do that: ${error}.`;
    const entry: JournalEntry = { id, at, conversation, kind: "action", ops: [`${op.op}-note ${file}`], status: ok ? "ok" : "error", note, changes: [], undoable: ok, undoneAt: null,
      ...(ok ? { noteChange: { file, before, afterFile, after, ...(trashed ? { trashed } : {}) } } : { error: error! }) };
    await this.append(entry);
    return { entry, action: { id, ok, note, undoable: ok, refs: [], ...(ok ? { noteFile: afterFile ?? file, noteChange: { kind: op.op === "append" ? "update" : op.op, from: before !== null ? file : undefined, to: afterFile ?? undefined }, ...(op.op === "create" ? { openNote: file } : {}) } : {}) }, live: null };
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.opts.file) return;
    const raw = await fs.readFile(this.opts.file, "utf8").catch(() => "");
    for (const line of raw.split("\n").filter(Boolean).slice(-500)) {
      try { this.remember(JSON.parse(line) as JournalEntry); } catch { /* a torn last line */ }
    }
  }

  private remember(e: JournalEntry): void {
    if (e.kind === "undo" && e.of) {
      const orig = this.entries.get(e.of);
      if (orig && e.status === "ok") orig.undoneAt = e.at;
    }
    for (const r of e.remap ?? []) this.remap.set(`${r.kind}:${r.from}`, r.to);
    this.entries.set(e.id, e);
    this.order.push(e.id);
    if (this.order.length > 500) this.entries.delete(this.order.shift()!);
  }

  private async append(e: JournalEntry): Promise<void> {
    this.remember(e);
    if (!this.opts.file) return;
    await fs.mkdir(path.dirname(this.opts.file), { recursive: true, mode: 0o700 });
    await fs.appendFile(this.opts.file, JSON.stringify(e) + "\n", { mode: 0o600 });
  }

  /** The current id of a row an undo may have recreated. */
  resolve(kind: RowKind, id: number): number {
    let cur = id;
    for (let i = 0; i < 20; i++) {
      const next = this.remap.get(`${kind}:${cur}`);
      if (next === undefined) break;
      cur = next;
    }
    return cur;
  }

  get(id: string): JournalEntry | undefined { return this.entries.get(id); }

  async all(): Promise<JournalEntry[]> {
    await this.load();
    if (!this.opts.file) return this.order.map(id => this.entries.get(id)!).filter(Boolean);
    const raw = await fs.readFile(this.opts.file, "utf8").catch(() => "");
    return raw.split("\n").filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as JournalEntry]; } catch { return []; } });
  }

  private weeksFor(ops: ParsedOps[], viewWeek: IsoWeek | null | undefined): IsoWeek[] {
    const current = this.planner.isoWeek();
    const weeks = new Set<IsoWeek>([current]);
    if (viewWeek) weeks.add(viewWeek);
    for (const op of ops) {
      if (op.args.week && /^\d{4}-W\d{2}$/.test(op.args.week)) weeks.add(op.args.week as IsoWeek);
      if (op.args.commitment) { const c = this.planner.commitment(Number(op.args.commitment)); if (c) weeks.add(c.week); }
      // Deleting a key result unlinks its tasks in every week (ON DELETE SET
      // NULL). Mana has no lookup by key result, so watch the last quarter
      // and the next few weeks: undo relinks the ones it saw.
      if (op.verb === "remove" && op.args.kr) for (let n = -13; n <= 4; n++) weeks.add(shiftWeek(current, n));
    }
    return [...weeks];
  }

  /** Runs one planned unit through Mana's executor and journals it. */
  async run(unit: PlannedUnit, ctx: { conversation: string | null; viewWeek?: IsoWeek | null }): Promise<UnitResult> {
    await this.load();
    const p = this.planner;
    const at = new Date(this.now()).toISOString();
    const id = createHash("sha256").update(`${at}␟${unit.ops.map(o => o.body).join("␟")}␟${Math.random()}`).digest("hex").slice(0, 16);
    const weeks = this.weeksFor(unit.ops, ctx.viewWeek);
    const before = snapshot(p, weeks);
    const current = p.isoWeek();
    let error: string | null = null;
    let loadWeek: string | null = null;

    for (const op of unit.ops) {
      const target = targetOf(op);
      if (target) {
        const table = TABLES.find(([k]) => k === target.kind)![1];
        const exists = Number.isFinite(target.id) && !!(before[table] as Record<number, Row>)[target.id] || (target.kind === "commitment" && !!p.commitment(target.id));
        if (!exists) { error = humanError(op, null, target); break; }
      }
      const r = await p.run(op.body ?? "");
      if (!r) { error = humanError(op, null, null); break; }
      if (r.action === "error") { error = humanError(op, r.error, null); break; }
      if (r.action === "load-week") loadWeek = r.week;
    }

    const after = snapshot(p, weeks);
    let changes = diff(before, after);
    const isLoadWeek = unit.ops.length === 1 && unit.ops[0]!.verb === "load-week";
    if (!error && !changes.length && !isLoadWeek) error = "nothing changed";
    if (error && changes.length) {
      // Half a unit is worse than none: put back what did run.
      await this.applyInverse(changes);
      changes = diff(before, snapshot(p, weeks));
      if (changes.length) error += " (and part of it couldn't be put back)";
    }

    const ok = !error;
    const note = ok ? (isLoadWeek ? `Showing ${weekLabel(loadWeek ?? "", current)}` : describe(unit, changes, current)) : `Couldn't do that: ${error}.`;
    const undoable = ok && !isLoadWeek && changes.length > 0 && !changes.some(c => c.type === "deleted" && c.kind === "goal");
    const entry: JournalEntry = { id, at, conversation: ctx.conversation, kind: "action", ops: unit.ops.map(o => o.body ?? o.verb), status: ok ? "ok" : "error", note, ...(error ? { error } : {}), changes, undoable, undoneAt: null };
    await this.append(entry);

    const refs = changes.filter(c => c.type !== "deleted").map(c => ({ kind: c.kind, id: c.id }));
    const primary = changes.find(c => c.type !== "deleted") ?? changes[0];
    let live: LiveAgentEvent | null = null;
    if (ok && isLoadWeek && loadWeek) live = { type: "agent", view: "week", note, week: loadWeek as IsoWeek, changed: [] };
    else if (ok && primary) {
      const op = unit.ops[0]!;
      const filesAway = unit.park || op.verb === "hide-idea" || (op.verb === "set-goal" && ["paused", "killed"].includes(op.args.status ?? "")) || (op.verb === "remove" && !!op.args.goal);
      const view = unit.park ? "ideas" : VIEW[primary.kind];
      const week = (primary.after as CommitmentRow | undefined)?.week;
      const added = changes.find(c => c.type === "created");
      live = { type: "agent", view, note, ...(view === "week" && week ? { week } : {}), changed: refs.slice(0, 20), ...(added ? { added: { kind: added.kind, id: added.id } } : {}), stay: filesAway };
    }
    return { entry, action: { id, ok, note, undoable, refs }, live };
  }

  async runShopping(op: ParsedOps, ctx: Parameters<typeof applyShopping>[2] & { conversation: string }): Promise<UnitResult> {
    await this.load();
    const at = new Date(this.now()).toISOString();
    const id = createHash("sha256").update(`${at} shopping ${op.body} ${Math.random()}`).digest("hex").slice(0, 16);
    let effect: ReturnType<typeof applyShopping> | null = null, error: string | null = null;
    try {
      if (!this.opts.shopping) throw new Error("I can't reach Shopping from here");
      effect = applyShopping(this.opts.shopping, op, ctx);
    } catch (e) { error = e instanceof Error ? e.message : String(e); }
    const ok = !error;
    const note = effect?.note ?? `Couldn't do that: ${error}.`;
    const changes = effect?.changes ?? [];
    const entry: JournalEntry = { id, at, conversation: ctx.conversation, kind: "action", ops: [`grocery: ${op.body}`], status: ok ? "ok" : "error", note, ...(error ? { error } : {}), changes: [], shopping: changes, undoable: ok && changes.length > 0, undoneAt: null };
    await this.append(entry);
    return { entry, action: { id, ok, note, undoable: entry.undoable, refs: [], ...(effect ? { shopping: effect.view } : {}) }, live: null };
  }

  /** Writes a doc change he approved, if the doc still reads as it did when
   * the change was drafted, and journals it with the doc as it was. */
  async runDoc(d: { file: string; label: string; baseHash: string; after: string }, ctx: { conversation: string | null }): Promise<UnitResult> {
    await this.load();
    const at = new Date(this.now()).toISOString();
    const id = createHash("sha256").update(`${at}␟edit-doc ${d.file}␟${Math.random()}`).digest("hex").slice(0, 16);
    const docs = this.opts.docs;
    let error: string | null = null;
    let before = "";
    if (!docs) error = "I can't reach the agent docs from here";
    else {
      try { before = await docs.read(d.file); } catch { error = "I couldn't read that doc"; }
      if (!error && docHash(before) !== d.baseHash) error = "the doc changed since I drafted that, so I left it";
      if (!error) { try { await docs.write(d.file, d.after, `Mana: edit ${d.label}`); } catch { error = "I couldn't save it"; } }
    }
    const ok = !error;
    const note = ok ? `Updated: ${d.label}` : `Couldn't do that: ${error}.`;
    const entry: JournalEntry = {
      id, at, conversation: ctx.conversation, kind: "action", ops: [`edit-doc ${d.file}`], status: ok ? "ok" : "error", note, ...(error ? { error } : {}),
      changes: [], undoable: ok, undoneAt: null, ...(ok ? { doc: { file: d.file, label: d.label, before, beforeHash: d.baseHash, afterHash: docHash(d.after) } } : {}),
    };
    await this.append(entry);
    return { entry, action: { id, ok, note, undoable: ok, refs: [] }, live: null };
  }

  /** Writes a note change he approved. He types in the note while a draft
   * waits, so when it moved on since, the same passages change where they are
   * now; if one of them changed too, nothing is written. */
  async runNote(d: { file: string; label: string; baseHash: string; after: string; hunks: Hunk[] }, ctx: { conversation: string | null }): Promise<UnitResult> {
    await this.load();
    const at = new Date(this.now()).toISOString();
    const id = createHash("sha256").update(`${at}␟edit-note ${d.file}␟${Math.random()}`).digest("hex").slice(0, 16);
    const notes = this.opts.notes;
    let error: string | null = null;
    let before = "", after = d.after;
    if (!notes) error = "I can't reach your notes from here";
    else {
      const now = await notes.read(d.file).catch(() => null);
      if (now === null) error = "I couldn't read that note";
      else {
        before = now;
        if (docHash(now) !== d.baseHash) {
          const r = reapplyHunks(now, d.hunks);
          if (r.ok) after = r.after;
          else error = "that part of the note changed since I drafted it, so I left it";
        }
      }
      if (!error) { try { await notes.write(d.file, after); } catch { error = "I couldn't save it"; } }
    }
    const ok = !error;
    const note = ok ? `Updated: ${d.label}` : `Couldn't do that: ${error}.`;
    const entry: JournalEntry = {
      id, at, conversation: ctx.conversation, kind: "action", ops: [`edit-note ${d.file}`], status: ok ? "ok" : "error", note, ...(error ? { error } : {}),
      changes: [], undoable: ok, undoneAt: null, ...(ok ? { doc: { file: d.file, label: d.label, before, beforeHash: docHash(before), afterHash: docHash(after), note: true, hunks: d.hunks } } : {}),
    };
    await this.append(entry);
    return { entry, action: { id, ok, note, undoable: ok, refs: [], ...(ok ? { noteFile: d.file } : {}) }, live: null };
  }

  /** A step outside Mana's own data that he confirmed with a tap (publishing
   * a note to his blog). Journaled with how it went; never undone from here,
   * since what went public can't be called back. */
  async runOutside(d: { op: string; label: string; done: string; fail: string; noteFile?: string; run: () => Promise<{ url?: string | null } | void> }, ctx: { conversation: string | null }): Promise<UnitResult> {
    await this.load();
    const at = new Date(this.now()).toISOString();
    const id = createHash("sha256").update(`${at}␟${d.op}␟${Math.random()}`).digest("hex").slice(0, 16);
    let error: string | null = null, url: string | null = null;
    try { url = (await d.run())?.url ?? null; } catch (e) { error = (e instanceof Error ? e.message : String(e)).trim() || "it didn't go through"; }
    const ok = !error;
    const note = ok ? `${d.done}: ${d.label}` : `${d.fail}: ${/[.!?]$/.test(error!) ? error : `${error}.`}`;
    const entry: JournalEntry = { id, at, conversation: ctx.conversation, kind: "action", ops: [d.op], status: ok ? "ok" : "error", note, ...(error ? { error } : {}), changes: [], undoable: false, undoneAt: null };
    await this.append(entry);
    return { entry, action: { id, ok, note, undoable: false, refs: [], ...(d.noteFile ? { noteFile: d.noteFile } : {}), ...(ok && url ? { url } : {}) }, live: null };
  }

  /** Puts back what a list of changes did. Returns the ids of recreated rows. */
  private async applyInverse(changes: Change[]): Promise<Array<{ kind: RowKind; from: number; to: number }>> {
    const p = this.planner;
    const remap: Array<{ kind: RowKind; from: number; to: number }> = [];
    const map = new Map<string, number>();
    const cur = (kind: RowKind, id: number | null) => (id == null ? null : map.get(`${kind}:${id}`) ?? this.resolve(kind, id));
    const reorders: Array<() => void> = [];
    const deleted = (k: RowKind) => changes.filter(c => c.type === "deleted" && c.kind === k);

    for (const c of deleted("kr")) {
      const k = c.before as KeyResultRow;
      const to = p.createKeyResult({ goalId: cur("goal", k.goal_id)!, title: k.title });
      if (k.done) p.setKeyResultDone(to, true);
      if (k.target_date) p.setKeyResultTargetDate(to, k.target_date);
      map.set(`kr:${k.id}`, to); remap.push({ kind: "kr", from: k.id, to });
      if (c.index! >= 0) reorders.push(() => p.reorderKeyResult(to, c.index!));
    }
    for (const c of deleted("commitment")) {
      const r = c.before as CommitmentRow;
      const to = p.createCommitment({ week: r.week, title: r.title, goalId: cur("goal", r.goal_id), keyResultId: cur("kr", r.key_result_id), owner: r.owner });
      if (r.done) p.setCommitmentDone(to, true);
      map.set(`commitment:${r.id}`, to); remap.push({ kind: "commitment", from: r.id, to });
      if (c.index! >= 0) reorders.push(() => p.reorderCommitment(to, c.index!));
    }
    for (const c of deleted("idea")) {
      const r = c.before as IdeaRow;
      const to = p.createIdea(r.text);
      if (r.hidden) p.setIdeaHidden(to, true);
      map.set(`idea:${r.id}`, to); remap.push({ kind: "idea", from: r.id, to });
      if (c.index! >= 0) reorders.push(() => p.reorderIdea(to, c.index!));
    }
    for (const c of changes.filter(x => x.type === "modified")) {
      const id = cur(c.kind, c.id)!;
      const b = c.before as unknown as Record<string, unknown>;
      const f = new Set(c.fields);
      if (c.kind === "goal") {
        const g = c.before as GoalRow;
        if (f.has("title") || f.has("status")) p.patchGoal(id, { ...(f.has("title") ? { title: g.title } : {}), ...(f.has("status") ? { status: g.status } : {}) });
        if (f.has("north_star") || f.has("target_date")) p.restoreGoalFields(id, { north_star: g.north_star, target_date: g.target_date });
      } else if (c.kind === "kr") {
        if (f.has("title")) p.renameKeyResult(id, String(b.title));
        if (f.has("done")) p.setKeyResultDone(id, !!b.done);
        if (f.has("target_date")) p.setKeyResultTargetDate(id, (b.target_date as string | null) ?? null);
      } else if (c.kind === "commitment") {
        const r = c.before as CommitmentRow;
        if (f.has("week")) { p.carryCommitment(id, r.week); if (c.index! >= 0) reorders.push(() => p.reorderCommitment(id, c.index!)); }
        if (f.has("title")) p.patchCommitment(id, { title: r.title });
        if (f.has("done")) p.setCommitmentDone(id, !!r.done);
        if (f.has("goal_id") || f.has("key_result_id")) p.patchCommitment(id, { goalId: cur("goal", r.goal_id), keyResultId: cur("kr", r.key_result_id) });
      } else {
        const r = c.before as IdeaRow;
        if (f.has("text")) p.renameIdea(id, r.text);
        if (f.has("hidden")) p.setIdeaHidden(id, !!r.hidden);
      }
    }
    for (const c of changes.filter(x => x.type === "created")) {
      const id = cur(c.kind, c.id)!;
      if (c.kind === "commitment") p.deleteCommitment(id);
      else if (c.kind === "idea") p.deleteIdea(id);
      else if (c.kind === "kr") p.deleteKeyResult(id);
      else p.destroyGoal(id);
    }
    // Positions last, earliest first, once every row is back.
    const sorted = reorders.map((fn, i) => ({ fn, i }));
    for (const { fn } of sorted) fn();
    return remap;
  }

  /** Undo one action: only within the window, only once, only if its rows are as it left them. */
  async undo(actionId: string, conversation: string | null = null): Promise<{ ok: boolean; note: string; live: LiveAgentEvent | null; entry: JournalEntry | null }> {
    await this.load();
    const e = this.entries.get(actionId);
    const at = new Date(this.now()).toISOString();
    const refuse = async (why: string) => {
      const entry: JournalEntry = { id: `${actionId}-undo-${Date.now().toString(36)}`, at, conversation, kind: "undo", of: actionId, ops: [], status: "error", note: `Couldn't undo: ${why}.`, error: why, changes: [], undoable: false };
      if (e) await this.append(entry);
      return { ok: false, note: entry.note, live: null, entry: e ? entry : null };
    };
    if (!e || e.kind !== "action") return refuse("I don't have that action any more");
    if (!e.undoable) return refuse("that one can't be undone");
    if (e.undoneAt) return refuse("it's already undone");
    if (this.now() - Date.parse(e.at) > this.undoWindowMs) return refuse("it's been too long");

    if (e.noteChange) {
      const n = this.opts.notes, c = e.noteChange;
      if (!n) return refuse("I can't reach your notes");
      try {
        const current = c.afterFile ? await n.read(c.afterFile) : await n.read(c.file);
        if (current !== c.after) return refuse("the note changed since, so I left it");
        if (c.before === null) {
          if (!n.remove) return refuse("I can't undo creation here");
          await n.remove(c.file);
        } else if (c.afterFile === null) {
          if (!n.restore || !c.trashed) return refuse("I can't restore that note");
          await n.restore(c.file, c.trashed, c.before);
        } else {
          if (c.afterFile !== c.file) {
            if (await n.read(c.file) !== null || !n.move) return refuse("a note already uses its old name");
            await n.move(c.afterFile, c.file);
          }
          await n.write(c.file, c.before);
        }
      } catch { return refuse("I couldn't restore that note"); }
      const entry: JournalEntry = { id: `${actionId}-undo`, at, conversation, kind: "undo", of: actionId, ops: [], status: "ok", note: `Undone: ${e.note}`, changes: [], undoable: false,
        noteChange: { file: c.afterFile ?? c.file, before: c.after, afterFile: c.before === null ? null : c.file, after: c.before } };
      await this.append(entry);
      return { ok: true, note: entry.note, live: null, entry };
    }

    if (e.shopping?.length) {
      if (!this.opts.shopping) return refuse("I can't reach Shopping from here");
      try { undoShopping(this.opts.shopping, e.shopping); } catch (err) { return refuse(err instanceof Error ? err.message : "I couldn't restore the item"); }
      const entry: JournalEntry = { id: `${actionId}-undo`, at, conversation, kind: "undo", of: actionId, ops: [], status: "ok", note: `Undone: ${e.note}`, changes: [], shopping: e.shopping.map(c => ({ id: c.id, before: c.after, after: c.before })), undoable: false };
      await this.append(entry);
      return { ok: true, note: entry.note, live: null, entry };
    }

    if (e.doc?.note) {
      const notes = this.opts.notes;
      if (!notes) return refuse("I can't reach your notes from here");
      const now = await notes.read(e.doc.file).catch(() => null);
      if (now === null) return refuse("I couldn't read that note");
      let back = e.doc.before;
      // He kept typing after he applied it: take back just those passages.
      if (docHash(now) !== e.doc.afterHash) {
        const r = e.doc.hunks ? reapplyHunks(now, e.doc.hunks, true) : null;
        if (!r?.ok) return refuse("that part of the note changed since, so I left it");
        back = r.after;
      }
      try { await notes.write(e.doc.file, back); } catch { return refuse("I couldn't save it"); }
      const entry: JournalEntry = { id: `${actionId}-undo`, at, conversation, kind: "undo", of: actionId, ops: [], status: "ok", note: `Undone: ${e.note}`, changes: [], undoable: false };
      await this.append(entry);
      return { ok: true, note: entry.note, live: null, entry };
    }

    if (e.doc) {
      const docs = this.opts.docs;
      if (!docs) return refuse("I can't reach the agent docs from here");
      let now: string;
      try { now = await docs.read(e.doc.file); } catch { return refuse("I couldn't read that doc"); }
      if (docHash(now) !== e.doc.afterHash) return refuse("it changed since, so I left it");
      try { await docs.write(e.doc.file, e.doc.before, `Mana: undo edit ${e.doc.label}`); } catch { return refuse("I couldn't save it"); }
      const entry: JournalEntry = { id: `${actionId}-undo`, at, conversation, kind: "undo", of: actionId, ops: [], status: "ok", note: `Undone: ${e.note}`, changes: [], undoable: false };
      await this.append(entry);
      return { ok: true, note: entry.note, live: null, entry };
    }

    const p = this.planner;
    const weeks = new Set<IsoWeek>([p.isoWeek()]);
    for (const c of e.changes) for (const r of [c.before, c.after]) if (r && "week" in r) weeks.add(r.week);
    const now = snapshot(p, weeks);
    // Unchanged since: every created or modified row still reads as the action left it.
    const LINK: Record<string, RowKind> = { goal_id: "goal", key_result_id: "kr" };
    const same = (f: string, have: unknown, want: unknown) => have === want || (LINK[f] !== undefined && typeof want === "number" && have === this.resolve(LINK[f]!, want));
    for (const c of e.changes) {
      if (c.type === "deleted") continue;
      const table = TABLES.find(([k]) => k === c.kind)![1];
      const id = this.resolve(c.kind, c.id);
      const row = (now[table] as Record<number, Row>)[id] as unknown as Record<string, unknown> | undefined;
      const want = c.after as unknown as Record<string, unknown>;
      if (!row || FIELDS[c.kind].some(f => !same(f, row[f], want[f]))) return refuse("it changed since, so I left it");
      // Deleting a goal or key result it added would take whatever was added to it since.
      if (c.type === "created" && c.kind === "goal" && (Object.values(now.krs).some(k => k.goal_id === id) || Object.values(now.commitments).some(t => t.goal_id === id))) return refuse("something's been added to it since, so I left it");
      if (c.type === "created" && c.kind === "kr" && Object.values(now.commitments).some(t => t.key_result_id === id)) return refuse("a task is linked to it now, so I left it");
    }
    const remap = await this.applyInverse(e.changes);
    const restored = snapshot(p, weeks);
    const back = diff(now, restored);
    const entry: JournalEntry = { id: `${actionId}-undo`, at, conversation, kind: "undo", of: actionId, ops: [], status: "ok", note: `Undone: ${e.note}`, changes: back, undoable: false, remap };
    await this.append(entry);
    const refs = back.filter(c => c.type !== "deleted").map(c => ({ kind: c.kind, id: c.id }));
    // Undoing an add only deletes: nothing to flash, but the planner still has to refresh.
    const primary = back.find(c => c.type !== "deleted") ?? back[0];
    const week = primary?.kind === "commitment" ? ((primary.after ?? primary.before) as CommitmentRow).week : undefined;
    const live: LiveAgentEvent | null = primary ? { type: "agent", view: VIEW[primary.kind], note: entry.note, changed: refs.slice(0, 20), stay: false, ...(week ? { week } : {}) } : null;
    return { ok: true, note: entry.note, live, entry };
  }
}
