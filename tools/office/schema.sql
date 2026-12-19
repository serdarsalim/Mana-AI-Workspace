-- Office tool schema. Additive only — runs every cockpit startup.
-- Private mode: scoped by user_login (only the owner has an office).
--
-- A catalog of the apps/projects the owner builds (their my-portfolio on the laptop).
-- Mana holds the catalog so it knows what they're working on and how each piece
-- maps to a goal. It does NOT read the laptop's filesystem — the catalog is kept
-- current via the office-keeper agent / MCP, or by hand in the panel.

CREATE TABLE IF NOT EXISTS office_apps (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  name        TEXT NOT NULL,
  path        TEXT,                                    -- e.g. my-portfolio/cookingapp
  purpose     TEXT,                                    -- one line: what it's for
  goal        TEXT,                                    -- which goal/north-star it serves (freeform)
  stack       TEXT,                                    -- e.g. "Next.js + Supabase"
  repo        TEXT,                                    -- optional repo URL
  icon        TEXT,                                    -- app's own logo as a data URL, filled by sync-portfolio
  docs        TEXT,                                    -- JSON [{file, content?}] of the repo's markdown, filled by sync-portfolio
  shares      TEXT,                                    -- areas shared with other apps, one per line: "login: language-schools"
  status      TEXT NOT NULL CHECK (status IN ('active','paused','idea','shipped','archived')) DEFAULT 'active',
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updated_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_office_apps_user ON office_apps(user_login, status);
