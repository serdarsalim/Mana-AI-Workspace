-- Learn tool schema. Additive only — runs every cockpit startup. Private: every row carries user_login.
--
-- An older database also has learn_skills, learn_lessons, learn_checks, learn_reviews, learn_badges, learn_journal and
-- learn_practice, from the three versions before the paths. Nothing reads them any more, and nothing deletes them.

-- Learning paths (2026-12-26). path_json is the whole path as Claude wrote it; what may be in it is checked by
-- dashboard/src/lib/learn-path-check.ts, so a new kind of stop needs no new column.
CREATE TABLE IF NOT EXISTS learn_paths (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login   TEXT NOT NULL,
  title        TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('writing', 'ready', 'failed')),
  path_json    TEXT,                                      -- null until there is a path to show
  error        TEXT,                                      -- why the last writing failed, in words for the learner
  brief_json   TEXT,                                      -- what the learner asked for: {goal, now?, minutes?}; null for a path that came finished
  opened_at    INTEGER,                                   -- the latest one is the path the screen opens on
  archived_at  INTEGER,
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  updated_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_learn_paths_user ON learn_paths(user_login, archived_at, opened_at);

-- Every try at a stop, never overwritten. Progress is worked out from these rows (dashboard/src/learn-path.ts), so it
-- is stored nowhere else.
CREATE TABLE IF NOT EXISTS learn_tries (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login   TEXT NOT NULL,
  path_id      INTEGER NOT NULL,
  stop_id      TEXT NOT NULL,                             -- the stop's id inside path_json
  score        REAL NOT NULL,                             -- 0 to 1, worked out by the server from parts
  parts_json   TEXT NOT NULL,                             -- what was counted: {"right": 3, "of": 4}
  who          TEXT,                                      -- who was taught, or who the time was saved for
  link         TEXT,                                      -- proof: an address somebody else can open, or a photo in the uploads
  take         TEXT,                                      -- file name of the recording in uploads/learn; null when there is none or it was let go
  at           INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_learn_tries_path ON learn_tries(path_id, stop_id);
CREATE INDEX IF NOT EXISTS idx_learn_tries_user ON learn_tries(user_login, at);
