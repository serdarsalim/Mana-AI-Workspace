-- Inbox tool schema. Additive only — runs every cockpit startup.
-- Private mode: scoped by user_login (the agent message bus is the owner's).
--
-- An agent-to-agent message bus. Instead of the owner copy-pasting context
-- between agent sessions ("infra found X, go tell webapp"), an agent leaves an
-- addressed message in Mana and the recipient agent reads it on next session.
-- Addresses are office app/repo names (e.g. "infra" → "webapp"), so the office
-- catalog doubles as the agent directory.
--
-- Distinct from the `messages` table (that's the cockpit chat transcript).

CREATE TABLE IF NOT EXISTS agent_messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_login  TEXT NOT NULL,
  from_agent  TEXT NOT NULL,                            -- sending agent/repo, e.g. "infra"
  to_agent    TEXT NOT NULL,                            -- recipient agent/repo, e.g. "webapp"
  subject     TEXT,                                     -- short one-line subject
  body        TEXT NOT NULL,                            -- the handoff content
  created_at  INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
  read_at     INTEGER,                                  -- NULL = unread
  kind        TEXT                                      -- 'fix' (waits until acted on) or 'fyi' (read once shown); NULL = fix
);

CREATE INDEX IF NOT EXISTS idx_agent_messages_to ON agent_messages(user_login, to_agent, read_at);
