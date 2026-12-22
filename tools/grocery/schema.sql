-- Grocery tool schema. Additive only — runs every cockpit startup.
-- Shared mode: NO user_login column. Every resident sees the same rows.

CREATE TABLE IF NOT EXISTS grocery_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('shopping', 'pantry', 'used')) DEFAULT 'shopping',
  quantity    TEXT,                                    -- freeform: "2 kg", "a bunch"
  category    TEXT,                                    -- freeform: "produce", "spices"
  notes       TEXT,
  added_by    TEXT,                                    -- Tailscale login of whoever added it
  added_at    INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  bought_at   INTEGER,                                 -- set when status → pantry
  used_at     INTEGER,                                 -- set when status → used
  list        TEXT NOT NULL DEFAULT 'grocery'          -- 'grocery' (perishables) or 'buy' (durable to-buy)
              CHECK (list IN ('grocery', 'buy'))
);

-- sort_order, shelf_life_days, and emoji are added lazily via ALTER in db.ts
-- (ensureGrocerySchema) on first grocery call. emoji is guessed from the item
-- name — see dashboard/src/lib/grocery-emoji.ts. The `list` column is also
-- ALTERed in lenient (no-CHECK) form there for tables that predate it.

CREATE INDEX IF NOT EXISTS idx_grocery_status ON grocery_items(status);
CREATE INDEX IF NOT EXISTS idx_grocery_list ON grocery_items(list);
CREATE INDEX IF NOT EXISTS idx_grocery_added_at ON grocery_items(added_at);

-- Track list content changes, including removal of the last item. Sorting and
-- background icon or shelf-life estimates do not change this timestamp.
CREATE TABLE IF NOT EXISTS grocery_list_edits (
  list TEXT PRIMARY KEY NOT NULL,
  edited_at TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS grocery_list_edit_insert AFTER INSERT ON grocery_items
BEGIN
  INSERT INTO grocery_list_edits (list, edited_at)
  VALUES (COALESCE(NEW.list, 'grocery'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(list) DO UPDATE SET edited_at = excluded.edited_at;
END;

CREATE TRIGGER IF NOT EXISTS grocery_list_edit_update AFTER UPDATE ON grocery_items
WHEN OLD.name IS NOT NEW.name OR OLD.status IS NOT NEW.status
  OR OLD.quantity IS NOT NEW.quantity OR OLD.category IS NOT NEW.category
  OR OLD.notes IS NOT NEW.notes OR OLD.list IS NOT NEW.list
  OR OLD.bought_at IS NOT NEW.bought_at OR OLD.used_at IS NOT NEW.used_at
BEGIN
  INSERT INTO grocery_list_edits (list, edited_at)
  SELECT COALESCE(OLD.list, 'grocery'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE OLD.list IS NOT NEW.list
  ON CONFLICT(list) DO UPDATE SET edited_at = excluded.edited_at;
  INSERT INTO grocery_list_edits (list, edited_at)
  VALUES (COALESCE(NEW.list, 'grocery'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(list) DO UPDATE SET edited_at = excluded.edited_at;
END;

CREATE TRIGGER IF NOT EXISTS grocery_list_edit_delete AFTER DELETE ON grocery_items
BEGIN
  INSERT INTO grocery_list_edits (list, edited_at)
  VALUES (COALESCE(OLD.list, 'grocery'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  ON CONFLICT(list) DO UPDATE SET edited_at = excluded.edited_at;
END;
