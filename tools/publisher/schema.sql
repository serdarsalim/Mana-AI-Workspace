-- Publisher tool schema. Additive only — runs every cockpit startup.
-- Private mode: verticals + drafts per user_login (owner-only in v1).
--
-- A VERTICAL is one content track: its own audience, offer, voice, language,
-- and cadence ("Acme DACH" in German + "Automation builds" in English
-- run side by side). Drafts belong to a vertical.

CREATE TABLE IF NOT EXISTS publisher_verticals (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login     TEXT NOT NULL,
  name           TEXT NOT NULL,    -- tab label, e.g. "Acme DACH"
  audience       TEXT,             -- who exactly is the buyer
  offer          TEXT,             -- the offer + its #1 measurable outcome
  voice_samples  TEXT,             -- real writing samples (anti-slop voice source)
  proofs         TEXT,             -- client results with numbers
  opinions       TEXT,             -- strong industry opinions (take fuel)
  language       TEXT NOT NULL DEFAULT 'de',
  formality      TEXT NOT NULL DEFAULT 'du',
  cta            TEXT,
  extra          TEXT,             -- free-form: anything else the ghostwriter should know
  posts_per_week INTEGER NOT NULL DEFAULT 4,
  draft_hour     INTEGER NOT NULL DEFAULT 7,
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at     INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS idx_publisher_verticals_user ON publisher_verticals(user_login);

-- Kept from the pre-verticals v1 (same-day migration seeds any content into a
-- first vertical; see ensurePublisherSchema in db.ts). Unused afterwards.
CREATE TABLE IF NOT EXISTS publisher_config (
  user_login     TEXT PRIMARY KEY,
  audience       TEXT,
  offer          TEXT,
  voice_samples  TEXT,
  proofs         TEXT,
  opinions       TEXT,
  language       TEXT NOT NULL DEFAULT 'de',
  formality      TEXT NOT NULL DEFAULT 'du',
  cta            TEXT,
  posts_per_week INTEGER NOT NULL DEFAULT 4,
  draft_hour     INTEGER NOT NULL DEFAULT 7,
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at     INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS publisher_drafts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  pillar      TEXT NOT NULL CHECK (pillar IN ('proof', 'teach', 'take', 'story')),
  body        TEXT NOT NULL,      -- the full post text, hook included
  source_url  TEXT,               -- trend item the take/teach is grounded in
  source_note TEXT,               -- one line on why this topic, for the review gate
  language    TEXT NOT NULL DEFAULT 'de',
  status      TEXT NOT NULL DEFAULT 'draft'
              CHECK (status IN ('draft', 'approved', 'posting', 'posted', 'discarded')),
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  posted_at   INTEGER
);
-- vertical_id is added lazily via ALTER in db.ts (ensurePublisherSchema) so
-- tables created by the pre-verticals build migrate cleanly.

CREATE INDEX IF NOT EXISTS idx_publisher_drafts_user ON publisher_drafts(user_login, status, created_at DESC);
