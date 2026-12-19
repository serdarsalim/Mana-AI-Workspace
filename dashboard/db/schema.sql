-- Mana cockpit local state
-- SQLite via better-sqlite3.
-- One file in dashboard/db/ (src/lib/paths.ts names it)
-- Single-user. No auth. No multi-tenancy.
-- All durable knowledge still lives in the markdown vault; this DB is for
-- conversational state and operational tracking — things that don't deserve
-- a markdown file each but do deserve persistence and queryability.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ─────────────────────────────────────────────────────────────────────────────
-- THREADS
-- A thread is one logical conversation with the mentor. Threads survive
-- across cockpit reloads. Daily check-ins and the Friday weekly close are
-- threads. Open-ended planning conversations are threads.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS threads (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  title           TEXT,                       -- short summary, generated after first exchange
  kind            TEXT NOT NULL,              -- 'chat' | 'daily_check' | 'weekly_close' | 'goal_session'
  focus_goal_id   INTEGER REFERENCES goals(id) ON DELETE SET NULL,
  started_at      INTEGER NOT NULL,           -- unix seconds
  last_msg_at     INTEGER NOT NULL,
  closed_at       INTEGER,                    -- null if active; set when the thread is explicitly closed
  summary         TEXT,                       -- written by the mentor at thread close, indexable
  metadata        TEXT                        -- JSON: anything contextual the mentor wants to remember
);

CREATE INDEX IF NOT EXISTS idx_threads_kind ON threads(kind);
CREATE INDEX IF NOT EXISTS idx_threads_last_msg ON threads(last_msg_at DESC);
CREATE INDEX IF NOT EXISTS idx_threads_focus_goal ON threads(focus_goal_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- MESSAGES
-- Every turn in every thread. Both the owner's input and the mentor's response.
-- Tool calls (record_observation etc.) are stored as JSON so the conversation
-- can be replayed exactly.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS messages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id     INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  role          TEXT NOT NULL,                 -- 'user' | 'mentor' | 'system'
  content       TEXT NOT NULL,                 -- the message text
  tool_calls    TEXT,                          -- JSON array of tool invocations + results
  visuals_rendered TEXT,                       -- (deprecated; was used by the removed iframe-based visual surface)
  tokens_in     INTEGER,                       -- prompt tokens (mentor messages only)
  tokens_out    INTEGER,                       -- completion tokens (mentor messages only)
  created_at    INTEGER NOT NULL,
  private       INTEGER NOT NULL DEFAULT 0    -- 1 if content was wrapped in <private> tags (excluded from search)
);

CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at DESC);

-- Full-text search over message bodies — for the mentor querying past conversation
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  content,
  content='messages',
  content_rowid='id'
);

CREATE TRIGGER IF NOT EXISTS messages_fts_insert AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, content) VALUES (new.id, new.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_delete AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.id, old.content);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_update AFTER UPDATE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.id, old.content);
  INSERT INTO messages_fts(rowid, content) VALUES (new.id, new.content);
END;

-- (Removed: an earlier "visuals" table from the iframe-based right-pane
-- experiment. Replaced by the three-tier ops surface — north_stars,
-- long-term goals, weekly_commitments — below. Existing DBs retain the
-- table harmlessly; new boots don't create it.)

-- ─────────────────────────────────────────────────────────────────────────────
-- GOALS
-- Active goal tracking. North stars are encoded in the markdown vault as
-- the philosophy; here is where actual ongoing goals (smaller-than-north-star)
-- live with state. The mentor's daily check loops over rows where status='active'.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS goals (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  title           TEXT NOT NULL,
  definition      TEXT NOT NULL,                -- what does success look like
  north_star      TEXT,                         -- 'automation' | 'storytelling' | null if cross-cutting
  status          TEXT NOT NULL DEFAULT 'active', -- 'active' | 'paused' | 'shipped' | 'killed'
  daily_focus     INTEGER NOT NULL DEFAULT 1,   -- if 1, mentor checks on this every day
  target_date     TEXT,                         -- YYYY-MM-DD optional deadline
  created_at      INTEGER NOT NULL,
  closed_at       INTEGER,
  closure_note    TEXT                          -- why it ended (shipped what, or why killed)
);

CREATE INDEX IF NOT EXISTS idx_goals_status ON goals(status);
CREATE INDEX IF NOT EXISTS idx_goals_daily ON goals(daily_focus, status);

-- ─────────────────────────────────────────────────────────────────────────────
-- DAILY CHECKINS
-- One row per (goal, date). Lets the mentor see streaks and drift per goal
-- without re-deriving from observations every time.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS daily_checkins (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  goal_id          INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  date             TEXT NOT NULL,               -- YYYY-MM-DD in KL time
  did_progress     INTEGER NOT NULL,            -- 1 = yes, 0 = no
  mentor_message   TEXT,                        -- what the mentor said that day
  user_response    TEXT,                        -- the owner's reply
  thread_id        INTEGER REFERENCES threads(id) ON DELETE SET NULL,
  created_at       INTEGER NOT NULL,
  UNIQUE(goal_id, date)
);

CREATE INDEX IF NOT EXISTS idx_checkins_goal_date ON daily_checkins(goal_id, date DESC);

-- ─────────────────────────────────────────────────────────────────────────────
-- WEEKLY CLOSES
-- One row per ISO week. The Friday three-check report. Persisted so next
-- week's mentor can reference last week's commitment and verdict.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS weekly_closes (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  week                TEXT NOT NULL UNIQUE,    -- ISO week, e.g. "2026-W21"
  closed_at           INTEGER NOT NULL,
  thread_id           INTEGER REFERENCES threads(id) ON DELETE SET NULL,
  -- Per-goal numbers, JSON: {"automation": {"reps": 3, "drift_days": 0}, ...}
  goal_state          TEXT NOT NULL,
  -- What the owner said he'd do this week (set at last week's close)
  stated_commitment   TEXT,
  -- What actually happened (mentor's reading of the data)
  observed_reality    TEXT,
  verdict             TEXT NOT NULL,           -- 'honest' | 'half-honest' | 'drift'
  rule_written        TEXT,                    -- the rule named at this close, often proposed as a 40_Patterns entry
  next_commitment     TEXT                     -- what he commits to for the coming week
);

CREATE INDEX IF NOT EXISTS idx_weekly_closes_week ON weekly_closes(week DESC);

-- ─────────────────────────────────────────────────────────────────────────────
-- AUDIT
-- A tiny trail for tool calls that mutate the vault (record_observation,
-- propose_memory_update, etc.) when fired from the mentor surface. Mostly
-- for debugging — durable knowledge audit lives in the markdown vault itself.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS audit (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id    INTEGER REFERENCES threads(id) ON DELETE SET NULL,
  message_id   INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  tool         TEXT NOT NULL,
  params       TEXT,                            -- JSON
  result       TEXT,                            -- JSON
  succeeded    INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_created ON audit(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_tool ON audit(tool, created_at DESC);

-- ─────────────────────────────────────────────────────────────────────────────
-- KEY RESULTS — measurable bits under a long-term goal.
-- A goal without key results is just a wish; KRs make it operable.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS key_results (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  goal_id     INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  done        INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_kr_goal ON key_results(goal_id, sort_order);

-- ─────────────────────────────────────────────────────────────────────────────
-- WEEKLY COMMITMENTS — 1-3 things you said you'd do this week.
-- Each commitment ladders into a long-term goal (or is orphan if you skip).
-- The week column is ISO-week e.g. "2026-W21" so they slice by calendar week.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS weekly_commitments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  week            TEXT NOT NULL,
  title           TEXT NOT NULL,
  goal_id         INTEGER REFERENCES goals(id) ON DELETE SET NULL,
  key_result_id   INTEGER REFERENCES key_results(id) ON DELETE SET NULL,
  done            INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  completed_at    INTEGER
);

CREATE INDEX IF NOT EXISTS idx_commit_week ON weekly_commitments(week, done);
CREATE INDEX IF NOT EXISTS idx_commit_goal ON weekly_commitments(goal_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- SETTINGS — generic key/value store for cockpit-level preferences.
-- Single-user system, so no scoping. Theme, default view, etc.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- ─────────────────────────────────────────────────────────────────────────────
-- TOOL_PREFS — live placement overlay on top of the tool.json manifests.
-- The manifest declares defaultPlacement; this table holds the user's toggle
-- (cockpit ↔ standalone) and grid ordering. Keyed by tool name (the stable
-- slug). A tool with no row here falls back to its manifest default.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS tool_prefs (
  name       TEXT PRIMARY KEY,
  placement  TEXT,
  sort_order INTEGER,
  updated_at INTEGER NOT NULL
);

-- ─────────────────────────────────────────────────────────────────────────────
-- NORTH STARS — the identity-level goals. CRUD'd from the cockpit so the owner
-- can refine/add/retire them without editing the vault markdown. Seeded once
-- on first boot from the vault's stated north stars.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS north_stars (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,    -- normalized lowercase for tag matching
  symbol      TEXT,                    -- optional unicode symbol shown on items pointing at this star
  color       TEXT,                    -- optional preset color id ('orange','blue','green',...) for the dot
  created_at  INTEGER NOT NULL,
  archived_at INTEGER
);

-- ─────────────────────────────────────────────────────────────────────────────
-- GOAL EVENTS — history trail per long-term goal. Created on every patchGoal
-- call so we can show "this goal was renamed / restarred / restated when".
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS goal_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  goal_id     INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  event       TEXT NOT NULL,            -- 'created' | 'rename' | 'status' | 'star' | 'target_date' | 'delete'
  from_value  TEXT,
  to_value    TEXT,
  changed_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_goal_events_goal ON goal_events(goal_id, changed_at DESC);

-- ─────────────────────────────────────────────────────────────────────────────
-- NOTIFICATIONS — the shared bell primitive. Any tool drops a row here (via
-- notify()) or exposes a derived producer that computes "what's due right now"
-- from DB state + date (see notifications.ts). Scoped per user_login like goals.
-- dedup_key keeps a recurring reminder (e.g. this week's review) from piling up:
-- a producer upserts on (user_login, dedup_key) so re-running on every fetch is
-- idempotent. action is JSON the client interprets to route a click, e.g.
-- {"type":"persona","persona":"goals-advisor"} or {"type":"url","href":"..."}.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS notifications (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login   TEXT NOT NULL,
  source       TEXT NOT NULL,            -- tool/system name that produced it ('system','goals','grocery',...)
  kind         TEXT NOT NULL,            -- stable slug for the rule ('monday-standup','weekly-review-due',...)
  title        TEXT NOT NULL,
  body         TEXT,
  action       TEXT,                     -- JSON describing what a click does (nullable)
  dedup_key    TEXT,                     -- unique-per-user recurring identity; NULL = always-distinct one-off
  created_at   INTEGER NOT NULL,
  read_at      INTEGER,                  -- set when surfaced/opened
  dismissed_at INTEGER                   -- set when cleared; dismissed rows never re-surface
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_login, dismissed_at, created_at DESC);

-- ─────────────────────────────────────────────────────────────────────────────
-- ideas — scratchpad of raw ideas the user can hide/show individually.
-- hidden = 1 means muted in the UI but still readable by the agent.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS ideas (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login TEXT NOT NULL,
  text       TEXT NOT NULL,
  hidden     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ideas_user ON ideas(user_login, created_at DESC);
-- Partial unique index: at most one *live* (not dismissed) notification per
-- (user, dedup_key). Producers rely on this for idempotent upserts.
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedup
  ON notifications(user_login, dedup_key)
  WHERE dedup_key IS NOT NULL AND dismissed_at IS NULL;
-- Dedup lookups check every row (live or dismissed): a dismissed key stays
-- dismissed, so producers that re-run on each fetch can't resurrect it.
CREATE INDEX IF NOT EXISTS idx_notifications_dedup_any
  ON notifications(user_login, dedup_key)
  WHERE dedup_key IS NOT NULL;

-- ─────────────────────────────────────────────────────────────────────────────
-- Guest access — invite links that mint cookie-backed member sessions for
-- people OUTSIDE the tailnet (friends reaching the cockpit over the public
-- web). A redeemed invite creates a guest_session; the session's synthetic
-- login flows through the same member pipeline as a tailscale identity
-- (scoped vault users/<slug>/, restricted personas + agent toolset).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS guest_invites (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  token      TEXT NOT NULL UNIQUE,
  label      TEXT NOT NULL,                 -- who it's for ("Tarik")
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  expires_at INTEGER,                       -- null = never expires
  max_uses   INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  revoked    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS guest_sessions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  secret       TEXT NOT NULL UNIQUE,        -- random cookie value; the lookup key
  invite_id    INTEGER,
  login        TEXT NOT NULL,               -- synthetic, e.g. tarik@guests.mana
  display_name TEXT NOT NULL,
  created_at   INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  last_seen    INTEGER,
  revoked      INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_guest_sessions_secret ON guest_sessions(secret);

-- ─────────────────────────────────────────────────────────────────────────────
-- Scheduled job runs. Every launchd memory job runs through
-- dashboard/scripts/run-job.sh, which posts one row per run here. The cockpit
-- cards failures (one per job per day) and an hourly check cards jobs with no
-- recent success. Registry and cadence: src/lib/jobs.ts.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS job_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  job         TEXT NOT NULL,
  host        TEXT,
  status      TEXT NOT NULL CHECK (status IN ('ok', 'failed')),
  exit_code   INTEGER,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  summary     TEXT
);

CREATE INDEX IF NOT EXISTS idx_job_runs_job ON job_runs(job, finished_at DESC);

-- Short, private practice sessions. Legacy Learn quests have their own tables.
CREATE TABLE IF NOT EXISTS learn_practice (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login    TEXT NOT NULL,
  topic         TEXT NOT NULL,
  mode          TEXT NOT NULL CHECK (mode IN ('understand', 'apply', 'rehearse')),
  title         TEXT NOT NULL,
  exercise_json TEXT NOT NULL,
  answer        TEXT,
  feedback_json TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE INDEX IF NOT EXISTS idx_learn_practice_user ON learn_practice(user_login, updated_at DESC, id DESC);

-- Usage log: one row per meaningful action in Mana's own apps (a surah
-- listened to, an app or note opened). Written by the client in batches
-- (POST /api/usage/events), read only on demand (usage_get) and by the weekly
-- usage report. Never summarised into memory; guests are never logged.
-- app/action are short slugs; value is a number (seconds, verses); meta JSON.
CREATE TABLE IF NOT EXISTS usage_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  app         TEXT NOT NULL,
  action      TEXT NOT NULL,
  item        TEXT,
  value       REAL,
  meta        TEXT,
  device      TEXT,
  at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_events_user_app ON usage_events(user_login, app, at);
