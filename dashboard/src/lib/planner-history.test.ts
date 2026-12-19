// Run with pnpm exec unrun src/lib/planner-history.test.ts. No live DB.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { PlannerHistory } from "./planner-history";

const db = new Database(":memory:");
db.exec(readFileSync(new URL("../../db/schema.sql", import.meta.url), "utf8"));
for (const table of ["goals", "key_results", "weekly_commitments", "goal_events", "threads"]) {
  db.exec(`ALTER TABLE ${table} ADD COLUMN user_login TEXT`);
}
const history = new PlannerHistory(db);
const write = (action: () => unknown, group?: string, user = "a", client = "tab") => history.record(user, client, group, action);
const undo = () => history.step("a", "tab", "undo");
const redo = () => history.step("a", "tab", "redo");
const row = (table: string, id: number) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
db.exec(`INSERT INTO goals (id,title,definition,created_at,user_login) VALUES (1,'Goal','Goal',1,'a');
  INSERT INTO key_results (id,goal_id,title,created_at,user_login) VALUES (1,1,'KR',1,'a');
  INSERT INTO weekly_commitments (id,week,title,goal_id,key_result_id,created_at,user_login) VALUES (1,'2026-W43','Task',1,1,1,'a');
  INSERT INTO ideas (id,text,created_at,user_login) VALUES (1,'Parked',1,'a'),(2,'Other user',1,'b');`);

// Hide, redo, and a fresh edit invalidating redo.
write(() => db.exec("UPDATE ideas SET hidden=1 WHERE id=1"));
assert.equal(undo(), true); assert.equal(row("ideas", 1)!.hidden, 0);
assert.equal(redo(), true); assert.equal(row("ideas", 1)!.hidden, 1);
undo();
write(() => db.exec("UPDATE ideas SET text='Renamed' WHERE id=1"));
assert.equal(redo(), false); undo();

// A Parked -> Weekly move is one step and restores the same IDs.
write(() => db.exec("INSERT INTO weekly_commitments (id,week,title,created_at,user_login) VALUES (2,'2026-W43','Parked',1,'a')"), "move");
write(() => db.exec("DELETE FROM ideas WHERE id=1"), "move");
undo(); assert.equal(row("ideas", 1)!.text, "Parked"); assert.equal(row("weekly_commitments", 2), undefined);
redo(); assert.equal(row("ideas", 1), undefined); assert.equal(row("weekly_commitments", 2)!.title, "Parked");
undo();

// Deleting a KR clears links. Undo restores the KR and its original links.
write(() => db.exec("DELETE FROM key_results WHERE id=1"));
assert.equal(row("weekly_commitments", 1)!.key_result_id, null);
undo(); assert.equal(row("weekly_commitments", 1)!.key_result_id, 1);
redo(); undo();

// Permanent goal deletion restores its children and linked weekly rows.
write(() => db.exec("DELETE FROM goals WHERE id=1"));
assert.equal(row("key_results", 1), undefined);
undo(); assert.equal(row("goals", 1)!.title, "Goal"); assert.equal(row("weekly_commitments", 1)!.goal_id, 1);
assert.deepEqual(db.pragma("foreign_key_check"), []);
redo(); undo();

// Completion timestamps and archived status round-trip with the item.
write(() => db.exec("UPDATE weekly_commitments SET done=1, completed_at=100 WHERE id=1"));
undo(); assert.equal(row("weekly_commitments", 1)!.completed_at, null);
redo(); assert.equal(row("weekly_commitments", 1)!.done, 1); undo();
write(() => db.exec("UPDATE goals SET status='killed', closed_at=100 WHERE id=1"));
undo(); assert.equal(row("goals", 1)!.status, "active");
redo(); assert.equal(row("goals", 1)!.closed_at, 100); undo();

// No history for another user/tab, and unrelated agent edits are preserved.
assert.equal(history.step("b", "tab", "undo"), false);
assert.equal(history.step("a", "other-tab", "undo"), false);
write(() => db.exec("UPDATE ideas SET hidden=1 WHERE id=1"));
db.exec("UPDATE ideas SET text='Agent edit' WHERE id=1; UPDATE ideas SET text='Private' WHERE id=2");
undo(); assert.equal(row("ideas", 1)!.text, "Agent edit"); assert.equal(row("ideas", 2)!.text, "Private");
redo(); undo();

// Same-field conflicts refuse the whole action and keep it on the stack.
write(() => db.exec("UPDATE ideas SET text='Mine' WHERE id=1"));
db.exec("UPDATE ideas SET text='Changed elsewhere' WHERE id=1");
assert.throws(undo, /changed elsewhere/);
assert.equal(row("ideas", 1)!.text, "Changed elsewhere");
db.exec("UPDATE ideas SET text='Mine' WHERE id=1"); assert.equal(undo(), true);

// Undoing creation must not cascade-delete a child added later by an agent.
write(() => db.exec("INSERT INTO goals (id,title,definition,created_at,user_login) VALUES (2,'New','New',1,'a')"));
db.exec("INSERT INTO key_results (id,goal_id,title,created_at,user_login) VALUES (2,2,'Later KR',1,'a')");
assert.throws(undo, /changed elsewhere/); assert.ok(row("key_results", 2));
db.close();
console.log("Planner history: hide, edits, moves, deletes, links, redo, isolation, and conflicts passed.");
