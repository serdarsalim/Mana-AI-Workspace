// Isolated SQLite round-trip for the companion adapter. Never opens the live DB.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const scratch = mkdtempSync(path.join(tmpdir(), "mana-grocery-db-"));
process.env.MANA_DASHBOARD_ROOT = process.cwd();
process.env.MANA_DB_PATH = path.join(scratch, "test.sqlite");
const { db, createGroceryItem, getGroceryItem, restoreGroceryItem, deleteGroceryItem, listGrocery, groceryLastEditedAt, patchGroceryItem } = await import("./db");
try {
  db.exec(readFileSync(path.resolve("../tools/grocery/schema.sql"), "utf8"));
  assert.equal(groceryLastEditedAt("grocery"), null);
  for (const list of ["grocery", "buy"] as const) {
    const id = createGroceryItem({ name: "4 apples", list, addedBy: "test" });
    const otherList = list === "grocery" ? "buy" : "grocery";
    const otherTime = groceryLastEditedAt(otherList);
    assert.match(groceryLastEditedAt(list)!, /^\d{4}-\d{2}-\d{2}T.*Z$/);
    const oldTime = "2000-01-01T00:00:00.000Z";
    const resetTime = db.prepare("UPDATE grocery_list_edits SET edited_at = ? WHERE list = ?");
    resetTime.run(oldTime, list);
    patchGroceryItem(id, { emoji: "🍎", shelf_life_days: 3 });
    assert.equal(groceryLastEditedAt(list), oldTime);
    patchGroceryItem(id, { quantity: "2" });
    assert.notEqual(groceryLastEditedAt(list), oldTime);
    const row = getGroceryItem(id)!;
    const snapshot = { ...row, quantity: "legacy", category: "Produce", notes: "ripe", sort_order: 9, emoji: "🍎", status: "pantry" as const, shelf_life_days: 3, bought_at: 123456, used_at: 987654 };
    restoreGroceryItem(snapshot);
    assert.deepEqual(getGroceryItem(id), snapshot);
    deleteGroceryItem(id);
    assert.equal(getGroceryItem(id), undefined);
    restoreGroceryItem(snapshot);
    assert.deepEqual(listGrocery(undefined, list), [snapshot]);
    resetTime.run(oldTime, list);
    assert.throws(() => db.transaction(() => { deleteGroceryItem(id); throw new Error("rollback"); })(), /rollback/);
    assert.deepEqual(getGroceryItem(id), snapshot);
    assert.equal(groceryLastEditedAt(list), oldTime);
    deleteGroceryItem(id);
    assert.notEqual(groceryLastEditedAt(list), oldTime);
    assert.equal(groceryLastEditedAt(otherList), otherTime);
  }
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  console.log("Shopping SQLite snapshots preserve both lists, ids, metadata and transaction rollback.");
} finally { db.close(); rmSync(scratch, { recursive: true, force: true }); }
