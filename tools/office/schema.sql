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

-- Clients: who the projects are for. A client is its own record, and projects and people link to it, so a
-- client with twelve projects is written down once. Read and written by dashboard/src/lib/clients.ts. Deleting a
-- client, a project (lib/db.ts) or a person (lib/circle.ts) takes its links, never what's at the other end.
CREATE TABLE IF NOT EXISTS office_clients (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  name        TEXT NOT NULL,                           -- what the owner calls them, e.g. the trading name
  legal_name  TEXT,
  about       TEXT,                                    -- one line: what they do
  address     TEXT,
  contact     TEXT,                                    -- web, email, phone as free text
  deal        TEXT,                                    -- what they pay, one line
  signed      TEXT,                                    -- when the deal was signed, free text
  invoiced_by TEXT,
  paid        TEXT,                                    -- paid so far, free text
  to_check    TEXT,                                    -- JSON array of short strings: open doubts, shown as "To check"
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updated_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (user_login, name)
);

-- A project can have several clients, a client several projects.
CREATE TABLE IF NOT EXISTS office_client_apps (
  user_login  TEXT NOT NULL,
  client_id   INTEGER NOT NULL,                        -- office_clients.id
  app_id      INTEGER NOT NULL,                        -- office_apps.id
  UNIQUE (client_id, app_id)
);

-- Who works there. The person stays in Circles: their name and role are circle_people.name and .title, never copied.
CREATE TABLE IF NOT EXISTS office_client_people (
  user_login  TEXT NOT NULL,
  client_id   INTEGER NOT NULL,                        -- office_clients.id
  person_id   INTEGER NOT NULL,                        -- circle_people.id
  handles     TEXT,                                    -- what goes to them, one line
  sort_order  INTEGER NOT NULL DEFAULT 0,
  UNIQUE (client_id, person_id)
);
