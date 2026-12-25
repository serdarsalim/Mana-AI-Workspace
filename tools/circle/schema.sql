-- Circle tool schema. Additive only — runs every cockpit startup.
-- Private mode, scoped by user_login: each resident has their own people.
-- (Default circles are seeded per-user lazily in lib/circle.ts, not here,
-- because schema.sql isn't user-aware.)

-- User-managed circle list (Family / Friends / Work / New seeded per-user).
CREATE TABLE IF NOT EXISTS circle_circles (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  name        TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  UNIQUE (user_login, name)
);

-- People. Most fields optional — only name is required. circle_id null = "New".
CREATE TABLE IF NOT EXISTS circle_people (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login       TEXT NOT NULL,
  name             TEXT NOT NULL,
  circle_id        INTEGER,                 -- FK circle_circles.id; null = unsorted/New
  photo            TEXT,                    -- base64 data URL, or null → initials avatar
  title            TEXT,
  heard_as         TEXT,                    -- how dictation writes their name when it gets it wrong
  company          TEXT,
  location         TEXT,
  email            TEXT,
  phone            TEXT,
  tags             TEXT,                    -- JSON array of freeform tags
  bio              TEXT,                    -- standing freeform bio/intro line
  next_meet_date   TEXT,                    -- yyyy-mm-dd; null = none scheduled
  next_meet_notify INTEGER NOT NULL DEFAULT 1, -- fire a reminder on the day?
  last_talked_at   INTEGER,                 -- unix; bumped when you discuss them
  last_met_at      INTEGER,                 -- unix; in-person, set deliberately
  rhythm_days      INTEGER,                 -- how often to be in touch; null = the circle's default, 0 = none
  wa_name          TEXT,                    -- the WhatsApp name he picked; null = found by itself, '' = not linked
  wa_link          TEXT,                    -- the WhatsApp name in use
  wa_photo         TEXT,                    -- data URL; shown when photo is null
  wa_photo_key     TEXT,                    -- which WhatsApp photo that is
  created_at       INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at       INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

-- Multi-circle membership. circle_people.circle_id stays as the "primary"
-- circle (keeper verbs, grouping fallback); this table holds the full set.
-- Backfilled from circle_id lazily in lib/circle.ts.
CREATE TABLE IF NOT EXISTS circle_memberships (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  person_id   INTEGER NOT NULL,
  circle_id   INTEGER NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  UNIQUE (user_login, person_id, circle_id)
);

-- The days they were in touch, from the WhatsApp chats he watches and his calendar
-- (lib/circle-sync.ts). WhatsApp messages are kept 30 days; these days stay.
CREATE TABLE IF NOT EXISTS circle_touches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  person_id   INTEGER NOT NULL,
  day         TEXT NOT NULL,                -- yyyy-mm-dd, in the owner's time zone
  source      TEXT NOT NULL CHECK (source IN ('whatsapp','calendar')),
  at          INTEGER NOT NULL,             -- unix; the day's last message, or the meeting's start
  UNIQUE (user_login, person_id, day, source)
);

-- Hard facts (label set, e.g. occupation/birthdate/spouse) AND loose
-- "things I know" bullets (label null). Only filled facts ever render.
CREATE TABLE IF NOT EXISTS circle_facts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  person_id   INTEGER NOT NULL,
  label       TEXT,                         -- null = freeform bullet
  value       TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at  INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

-- Timeline: interaction notes ('talk' — what you discussed) and the diary
-- layer ('diary' — your subjective read on them).
CREATE TABLE IF NOT EXISTS circle_notes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  person_id   INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('talk','diary')) DEFAULT 'talk',
  title       TEXT,                         -- short heading for the entry
  body        TEXT NOT NULL,
  occurred_on TEXT,                         -- yyyy-mm-dd; null = use created_at
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
-- `title` is added lazily via ALTER in lib/circle.ts for tables created before
-- this column existed (the framework re-runs this file but won't ALTER).

-- Action items you owe a person (or they owe you). Open ones surface the
-- person in the "needs you" view.
CREATE TABLE IF NOT EXISTS circle_actions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  person_id   INTEGER NOT NULL,
  body        TEXT NOT NULL,
  done        INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  done_at     INTEGER
);

-- The confirm queue. Uncertain captures (from distill harvest or the keeper)
-- land here as proposals — nothing touches a profile until confirmed.
-- person_id null = ambiguous attribution (UI shows a person picker).
CREATE TABLE IF NOT EXISTS circle_pending (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  person_id   INTEGER,                      -- null = couldn't attribute
  person_hint TEXT,                         -- raw name/reference from the source
  target_kind TEXT NOT NULL CHECK (target_kind IN ('fact','note','action','meet','person')),
  suggestion  TEXT NOT NULL,               -- human-readable card line
  payload     TEXT NOT NULL,               -- JSON: the fields to apply on confirm
  source      TEXT,                         -- 'distill' | 'keeper' | etc.
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE INDEX IF NOT EXISTS idx_circle_people_user    ON circle_people(user_login);
CREATE INDEX IF NOT EXISTS idx_circle_people_circle  ON circle_people(circle_id);
CREATE INDEX IF NOT EXISTS idx_circle_memberships_person ON circle_memberships(person_id);
CREATE INDEX IF NOT EXISTS idx_circle_touches_person ON circle_touches(person_id);
CREATE INDEX IF NOT EXISTS idx_circle_facts_person   ON circle_facts(person_id);
CREATE INDEX IF NOT EXISTS idx_circle_notes_person   ON circle_notes(person_id);
CREATE INDEX IF NOT EXISTS idx_circle_actions_person ON circle_actions(person_id);
CREATE INDEX IF NOT EXISTS idx_circle_pending_user   ON circle_pending(user_login);
