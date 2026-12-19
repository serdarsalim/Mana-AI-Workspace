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
