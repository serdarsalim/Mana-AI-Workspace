-- Learn tool schema. Additive only — runs every cockpit startup.
-- Private mode: learn_skills carries user_login; lessons scope through their
-- skill (every lesson query joins learn_skills and checks user_login).

CREATE TABLE IF NOT EXISTS learn_skills (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login   TEXT NOT NULL,
  topic        TEXT NOT NULL,                            -- what to learn ("read a pond and catch a big fish")
  mission      TEXT,                                     -- the concrete quest behind it
  known        TEXT,                                     -- what the learner already knows
  success      TEXT,                                     -- what success looks like
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done', 'archived')),
  path_status  TEXT NOT NULL DEFAULT 'pending' CHECK (path_status IN ('pending', 'ready', 'failed')),
  emoji        TEXT,                                     -- filled by the async path generator
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  completed_at INTEGER                                   -- set when status → done
);

CREATE TABLE IF NOT EXISTS learn_lessons (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_id  INTEGER NOT NULL,
  seq       INTEGER NOT NULL DEFAULT 0,                  -- order within the path
  title     TEXT NOT NULL,
  exercise  TEXT,                                        -- the do-this-now task, 5-15 minutes
  status    TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'done', 'skipped')),
  done_at   INTEGER,
  note      TEXT                                         -- what the learner reported back
);

-- Checks: retrieval items generated per lesson. Each is a question or "prove
-- it" challenge that resurfaces on a spaced schedule (SM-2). A lesson goes
-- todo→done once; its checks keep coming back until they stick — that gap is
-- what turns "I did it once" into "I can still do it". Scoped through skill_id.
CREATE TABLE IF NOT EXISTS learn_checks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_id      INTEGER NOT NULL,
  lesson_id     INTEGER,                                  -- the lesson that spawned it
  kind          TEXT NOT NULL DEFAULT 'recall' CHECK (kind IN ('recall', 'choice')),
  prompt        TEXT NOT NULL,                            -- the question / challenge
  answer        TEXT,                                     -- model answer / what-good-looks-like (recall)
  choices       TEXT,                                     -- JSON array of options (choice kind)
  correct       INTEGER,                                  -- index of the right choice (choice kind)
  -- SM-2 spaced-repetition state
  ease          REAL    NOT NULL DEFAULT 2.5,
  interval_days INTEGER NOT NULL DEFAULT 0,
  reps          INTEGER NOT NULL DEFAULT 0,               -- consecutive successful recalls
  lapses        INTEGER NOT NULL DEFAULT 0,
  due_at        INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  last_grade    INTEGER,                                  -- 0 again · 1 hard · 2 good · 3 easy
  last_reviewed_at INTEGER,
  created_at    INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

-- One row per review answered — the raw event log. Streaks derive from the
-- distinct local days present here; XP sums over the grades.
CREATE TABLE IF NOT EXISTS learn_reviews (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login   TEXT NOT NULL,
  check_id     INTEGER NOT NULL,
  grade        INTEGER NOT NULL,                          -- 0..3
  reviewed_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);

-- Badges earned, one row each. Awarded server-side the moment a milestone
-- trips; stored (not recomputed) so we can show "earned on X" and toast once.
CREATE TABLE IF NOT EXISTS learn_badges (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login   TEXT NOT NULL,
  badge_key    TEXT NOT NULL,
  earned_at    INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  UNIQUE (user_login, badge_key)
);

CREATE INDEX IF NOT EXISTS idx_learn_skills_user ON learn_skills(user_login, status);
CREATE INDEX IF NOT EXISTS idx_learn_lessons_skill ON learn_lessons(skill_id, seq);
CREATE INDEX IF NOT EXISTS idx_learn_checks_skill ON learn_checks(skill_id);
CREATE INDEX IF NOT EXISTS idx_learn_checks_due ON learn_checks(due_at);
CREATE INDEX IF NOT EXISTS idx_learn_reviews_user ON learn_reviews(user_login, reviewed_at);

-- Journal: the ship log. One row per artifact or event (quest started, proof
-- passed, gate passed, shipped, shelved, unblock asked). Dated things made,
-- never days opened. Carries user_login directly. Added 2026-10-22 with the
-- quest redesign; new columns on learn_skills/learn_lessons are added by
-- migrateLearnColumns() in db.ts because this file re-runs every boot.
CREATE TABLE IF NOT EXISTS learn_journal (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  skill_id    INTEGER,
  lesson_id   INTEGER,
  kind        TEXT NOT NULL DEFAULT 'proof' CHECK (kind IN ('started', 'proof', 'gate', 'shipped', 'shelved', 'unblock', 'note')),
  text        TEXT NOT NULL,
  url         TEXT,
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_learn_journal_user ON learn_journal(user_login, created_at);
