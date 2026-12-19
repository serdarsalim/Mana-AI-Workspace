CREATE TABLE IF NOT EXISTS quran_notes (
  user_login TEXT NOT NULL,
  surah INTEGER NOT NULL CHECK (surah BETWEEN 1 AND 114),
  ayah INTEGER NOT NULL CHECK (ayah >= 1),
  notes TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (user_login, surah, ayah)
);
CREATE TABLE IF NOT EXISTS quran_reader (
  user_login TEXT PRIMARY KEY,
  surah INTEGER NOT NULL DEFAULT 1 CHECK (surah BETWEEN 1 AND 114),
  ayah INTEGER NOT NULL DEFAULT 1 CHECK (ayah >= 1),
  reciter TEXT NOT NULL DEFAULT 'matrood',
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
-- The page he pinned to come back to (one per member), apart from the
-- reading spot, which moves as he reads.
CREATE TABLE IF NOT EXISTS quran_pins (
  user_login TEXT PRIMARY KEY,
  page INTEGER NOT NULL CHECK (page BETWEEN 1 AND 604),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE TABLE IF NOT EXISTS quran_pin_history (
  user_login TEXT NOT NULL,
  page INTEGER NOT NULL CHECK (page BETWEEN 1 AND 604),
  saved_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  PRIMARY KEY (user_login, page)
);
-- Keep existing pins and their original dates when introducing history.
INSERT OR IGNORE INTO quran_pin_history (user_login, page, saved_at)
  SELECT user_login, page, updated_at FROM quran_pins;
