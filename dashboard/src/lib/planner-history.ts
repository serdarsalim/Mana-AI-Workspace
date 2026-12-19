import type Database from "better-sqlite3";

type Row = Record<string, string | number | null> & { id: number };
type Change = { table: string; id: number; before?: Row; after?: Row };
type Entry = { group?: string; changes: Change[] };
// Parent-first order for restoration; reverse it for deletion.
const TABLES = ["goals", "key_results", "weekly_commitments", "ideas", "goal_events", "daily_checkins", "threads"];
const REFERENCES = [
  ["goals", "key_results", "goal_id"], ["goals", "weekly_commitments", "goal_id"],
  ["goals", "goal_events", "goal_id"], ["goals", "daily_checkins", "goal_id"],
  ["goals", "threads", "focus_goal_id"], ["key_results", "weekly_commitments", "key_result_id"],
] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Per-browser undo, scoped to the authenticated user. Only changed rows/fields
 * are restored, so another tab or agent's unrelated work is never rolled back. */
export class PlannerHistory {
  private histories = new Map<string, { undo: Entry[]; redo: Entry[] }>();
  constructor(private db: Database.Database) {}

  private history(user: string, client: string) {
    const key = JSON.stringify([user, client]);
    let h = this.histories.get(key);
    if (!h) {
      if (this.histories.size >= 256) this.histories.delete(this.histories.keys().next().value!);
      h = { undo: [], redo: [] }; this.histories.set(key, h);
    }
    return h;
  }

  private snapshot(user: string): Map<string, Row[]> {
    return new Map(TABLES.map((table) => [table, this.db.prepare(table === "daily_checkins"
      ? `SELECT * FROM daily_checkins WHERE goal_id IN (SELECT id FROM goals WHERE user_login = ?) ORDER BY id`
      : `SELECT * FROM ${table} WHERE user_login = ? ORDER BY id`).all(user) as Row[]]));
  }

  record<T>(user: string, client: string, group: string | undefined, mutate: () => T): T {
    if (!client) return mutate();
    const { result, changes } = this.db.transaction(() => {
      const before = this.snapshot(user);
      const result = mutate();
      const after = this.snapshot(user);
      const changes: Change[] = [];
      for (const table of TABLES) {
        const oldRows = new Map(before.get(table)!.map(r => [r.id, r]));
        const newRows = new Map(after.get(table)!.map(r => [r.id, r]));
        for (const id of new Set([...oldRows.keys(), ...newRows.keys()])) {
          if (!same(oldRows.get(id), newRows.get(id))) changes.push({ table, id, before: oldRows.get(id), after: newRows.get(id) });
        }
      }
      return { result, changes };
    })();
    if (!changes.length) return result;
    const h = this.history(user, client);
    const previous = h.undo.at(-1);
    if (group && previous?.group === group && !h.redo.length) {
      for (const change of changes) {
        const existing = previous.changes.find(c => c.table === change.table && c.id === change.id);
        if (existing) existing.after = change.after;
        else previous.changes.push(change);
      }
      previous.changes = previous.changes.filter(c => !same(c.before, c.after));
    } else {
      h.undo.push({ group, changes });
      if (h.undo.length > 100) h.undo.shift();
    }
    h.redo = [];
    return result;
  }

  step(user: string, client: string, direction: "undo" | "redo"): boolean {
    const h = this.history(user, client);
    const source = h[direction];
    const entry = source.at(-1);
    if (!entry) return false;
    const changes = entry.changes.map(c => ({ ...c,
      expected: direction === "undo" ? c.after : c.before,
      desired: direction === "undo" ? c.before : c.after,
    }));
    const conflict = () => { throw new Error("This item changed elsewhere. Undo was left untouched to preserve that change."); };
    this.db.transaction(() => {
      for (const c of changes) {
        const row = this.db.prepare(`SELECT * FROM ${c.table} WHERE id = ?`).get(c.id) as Row | undefined;
        if (c.expected && c.desired) {
          // Compare just the fields this action changed.
          if (!row || Object.keys(c.expected).some(k => c.expected![k] !== c.desired![k] && row[k] !== c.expected![k])) conflict();
          if (row?.user_login !== undefined && row.user_login !== user) conflict();
        } else if (!same(row, c.expected)) conflict();
        if (c.expected && !c.desired) {
          for (const [parent, child, field] of REFERENCES) {
            if (parent !== c.table) continue;
            const dependents = this.db.prepare(`SELECT id FROM ${child} WHERE ${field} = ?`).all(c.id) as { id: number }[];
            for (const dependent of dependents) {
              const covered = changes.find(d => d.table === child && d.id === dependent.id);
              if (!covered || covered.desired?.[field] === c.id) conflict();
            }
          }
        }
      }
      for (const table of [...TABLES].reverse()) {
        for (const c of changes.filter(c => c.table === table && !c.desired)) {
          this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(c.id);
        }
      }
      for (const table of TABLES) {
        for (const c of changes.filter(c => c.table === table && c.desired)) {
          const row = c.desired!;
          if (!c.expected) {
            const keys = Object.keys(row);
            this.db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map(k => row[k]!));
          } else {
            const keys = Object.keys(row).filter(k => row[k] !== c.expected![k]);
            if (keys.length) this.db.prepare(`UPDATE ${table} SET ${keys.map(k => `${k} = ?`).join(",")} WHERE id = ?`).run(...keys.map(k => row[k]!), c.id);
          }
        }
      }
    })();
    source.pop();
    h[direction === "undo" ? "redo" : "undo"].push(entry);
    return true;
  }
}
