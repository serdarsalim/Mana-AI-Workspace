// Members: the people the owner lets into Mana, and whether Mana's AI runs for them.
//
// Why it exists: access used to be implicit. Anyone on the tailnet became a
// member on first visit, and friends outside it came in through one-off invite
// links that minted a fake login. Now there is one list, kept by the owner on
// the Members page, and both doors read it: the Cloudflare door (Google
// sign-in at the owner's signInUrl) and Tailscale. Not on the list, or removed,
// means the wall, whichever door you knock on.
//
// The owner is never a row: he is always in and always has AI.
//
// AI is per member. "on" runs their chats, voice and nightly jobs on the
// owner's Claude subscription; "off" leaves them Mana's tools without the AI.
//
// Removing a member keeps their vault and history; it only closes the doors.
// Adding them back restores everything.

import type Database from "better-sqlite3";

export type MemberAi = "on" | "off";
export type MemberStatus = "active" | "removed";
export type Door = "google" | "tailscale";

export interface MemberRow {
  login: string;
  display_name: string;
  ai: MemberAi;
  status: MemberStatus;
  added_at: number;
  removed_at: number | null;
  last_seen: number | null;
  last_door: Door | null;
}

export type Access = "owner" | "member" | null;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lowercased, trimmed email, or null when it isn't one. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim().toLowerCase();
  return EMAIL.test(e) && e.length <= 254 ? e : null;
}

export class MemberError extends Error {}

export interface MemberStore {
  list(): MemberRow[];
  get(login: string): MemberRow | null;
  add(args: { email: unknown; name?: unknown; ai?: unknown }): MemberRow;
  setAi(login: string, ai: unknown): MemberRow;
  rename(login: string, name: unknown): MemberRow;
  remove(login: string): MemberRow;
  restore(login: string): MemberRow;
  access(login: string): Access;
  aiAllowed(login: string): boolean;
  touch(login: string, door: Door): void;
}

const now = (): number => Math.floor(Date.now() / 1000);

export function createMemberStore(db: Database.Database, ownerLogin: string, clock: () => number = now): MemberStore {
  const owner = ownerLogin.toLowerCase();
  const existed = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'members'`).get();
  db.exec(`CREATE TABLE IF NOT EXISTS members (
    login        TEXT PRIMARY KEY,
    display_name TEXT NOT NULL DEFAULT '',
    ai           TEXT NOT NULL DEFAULT 'on' CHECK (ai IN ('on', 'off')),
    status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
    added_at     INTEGER NOT NULL,
    removed_at   INTEGER,
    last_seen    INTEGER,
    last_door    TEXT
  )`);

  // First boot with the list: everyone who already uses Mana stays in, with
  // AI as before. Invite-link logins (@guests.mana) don't carry over; they
  // were never real addresses anyone can sign in with.
  if (!existed) {
    const hasMessages = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'`).get();
    if (hasMessages) {
      // Their last message stands in for "last seen" until they next come in.
      const hasTime = (db.prepare(`PRAGMA table_info(messages)`).all() as Array<{ name: string }>).some((c) => c.name === "created_at");
      const seen = db.prepare(
        `SELECT user_login AS login, ${hasTime ? "MAX(created_at)" : "NULL"} AS last FROM messages WHERE user_login IS NOT NULL GROUP BY user_login`,
      ).all() as Array<{ login: string; last: number | null }>;
      const ins = db.prepare(`INSERT OR IGNORE INTO members (login, display_name, ai, status, added_at, last_seen) VALUES (?, '', 'on', 'active', ?, ?)`);
      for (const { login, last } of seen) {
        const l = login.toLowerCase();
        if (l === owner || l.endsWith("@guests.mana") || !normalizeEmail(l)) continue;
        ins.run(l, clock(), last ?? null);
      }
    }
  }

  const byLogin = db.prepare(`SELECT * FROM members WHERE login = ?`);
  const get = (login: string): MemberRow | null => (byLogin.get(login.toLowerCase()) as MemberRow | undefined) ?? null;
  const must = (login: string): MemberRow => {
    const row = get(login);
    if (!row) throw new MemberError("No member with that email.");
    return row;
  };
  const parseAi = (raw: unknown, fallback: MemberAi): MemberAi => {
    if (raw === undefined || raw === null) return fallback;
    if (raw === "on" || raw === true) return "on";
    if (raw === "off" || raw === false) return "off";
    throw new MemberError("AI must be on or off.");
  };
  const cleanName = (raw: unknown): string => (typeof raw === "string" ? raw.trim().replace(/\s+/g, " ").slice(0, 80) : "");

  return {
    list() {
      return db.prepare(
        `SELECT * FROM members ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, added_at, login`,
      ).all() as MemberRow[];
    },

    get,

    add({ email, name, ai }) {
      const login = normalizeEmail(email);
      if (!login) throw new MemberError("That doesn't look like an email address.");
      if (login === owner) throw new MemberError("That's you. You're always in.");
      const aiValue = parseAi(ai, "on");
      const display = cleanName(name);
      const existing = get(login);
      if (existing?.status === "active") throw new MemberError(`${login} is already a member.`);
      if (existing) {
        db.prepare(`UPDATE members SET status = 'active', removed_at = NULL, ai = ?, display_name = CASE WHEN ? = '' THEN display_name ELSE ? END WHERE login = ?`)
          .run(aiValue, display, display, login);
      } else {
        db.prepare(`INSERT INTO members (login, display_name, ai, status, added_at) VALUES (?, ?, ?, 'active', ?)`)
          .run(login, display, aiValue, clock());
      }
      return must(login);
    },

    setAi(login, ai) {
      const row = must(login);
      db.prepare(`UPDATE members SET ai = ? WHERE login = ?`).run(parseAi(ai, row.ai), row.login);
      return must(row.login);
    },

    rename(login, name) {
      const row = must(login);
      db.prepare(`UPDATE members SET display_name = ? WHERE login = ?`).run(cleanName(name), row.login);
      return must(row.login);
    },

    remove(login) {
      const row = must(login);
      if (row.status !== "removed") {
        db.prepare(`UPDATE members SET status = 'removed', removed_at = ? WHERE login = ?`).run(clock(), row.login);
      }
      return must(row.login);
    },

    restore(login) {
      const row = must(login);
      db.prepare(`UPDATE members SET status = 'active', removed_at = NULL WHERE login = ?`).run(row.login);
      return must(row.login);
    },

    access(login) {
      const l = (login || "").toLowerCase().trim();
      if (!l) return null;
      if (l === owner) return "owner";
      return get(l)?.status === "active" ? "member" : null;
    },

    aiAllowed(login) {
      const l = (login || "").toLowerCase().trim();
      if (l === owner) return true;
      const row = get(l);
      return row?.status === "active" && row.ai === "on";
    },

    // At most one write a minute per member: this runs on every request.
    touch(login, door) {
      const row = get(login);
      if (!row || row.status !== "active") return;
      const t = clock();
      if (row.last_seen && t - row.last_seen < 60 && row.last_door === door) return;
      db.prepare(`UPDATE members SET last_seen = ?, last_door = ? WHERE login = ?`).run(t, door, row.login);
    },
  };
}
