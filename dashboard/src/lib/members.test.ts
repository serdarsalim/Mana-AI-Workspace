// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { createMemberStore, normalizeEmail, MemberError } from "./members";

const OWNER = "owner@example.com";
let t = 1_800_000_000;
const clock = () => t;

// normalizeEmail
assert.equal(normalizeEmail("  Dana@Example.COM "), "dana@example.com");
assert.equal(normalizeEmail("not an email"), null);
assert.equal(normalizeEmail(""), null);
assert.equal(normalizeEmail(42), null);

// First boot carries over everyone who already used Mana, minus the owner and invite-link logins.
{
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE messages (id INTEGER PRIMARY KEY, user_login TEXT, created_at INTEGER)`);
  db.prepare(`INSERT INTO messages (user_login, created_at) VALUES (?, 1), (?, 5), (?, 9), (?, 2), (?, 3)`).run(OWNER, "wife@gmail.com", "wife@gmail.com", "tarik@guests.mana", null);
  const m = createMemberStore(db, OWNER, clock);
  assert.deepEqual(m.list().map((r) => [r.login, r.status, r.ai, r.last_seen]), [["wife@gmail.com", "active", "on", 9]]);
  assert.equal(m.access("wife@gmail.com"), "member");
  assert.equal(m.access("tarik@guests.mana"), null);

  // A second boot doesn't seed again: someone removed stays removed.
  m.remove("wife@gmail.com");
  db.prepare(`INSERT INTO messages (user_login) VALUES (?)`).run("late@gmail.com");
  const again = createMemberStore(db, OWNER, clock);
  assert.equal(again.access("wife@gmail.com"), null);
  assert.equal(again.get("late@gmail.com"), null);
}

// Add, AI switch, rename, remove, restore.
{
  const db = new Database(":memory:");
  const m = createMemberStore(db, OWNER, clock);
  assert.equal(m.access(OWNER), "owner");
  assert.equal(m.access("OWNER@example.com "), "owner");
  assert.equal(m.aiAllowed(OWNER), true);
  assert.equal(m.access("stranger@gmail.com"), null);
  assert.equal(m.access(""), null);
  assert.equal(m.aiAllowed("stranger@gmail.com"), false);

  const dana = m.add({ email: " Dana@Gmail.com", name: "  Dana   Lovelace ", ai: "off" });
  assert.equal(dana.login, "dana@gmail.com");
  assert.equal(dana.display_name, "Dana Lovelace");
  assert.equal(m.access("dana@gmail.com"), "member");
  assert.equal(m.aiAllowed("dana@gmail.com"), false);

  assert.throws(() => m.add({ email: "dana@gmail.com" }), MemberError);
  assert.throws(() => m.add({ email: OWNER }), MemberError);
  assert.throws(() => m.add({ email: "nope" }), MemberError);
  assert.throws(() => m.add({ email: "x@y.com", ai: "maybe" }), MemberError);

  assert.equal(m.setAi("dana@gmail.com", "on").ai, "on");
  assert.equal(m.aiAllowed("dana@gmail.com"), true);
  assert.equal(m.rename("dana@gmail.com", "Dana").display_name, "Dana");
  assert.throws(() => m.setAi("ghost@gmail.com", "on"), MemberError);

  t += 10;
  const gone = m.remove("dana@gmail.com");
  assert.equal(gone.status, "removed");
  assert.equal(gone.removed_at, t);
  assert.equal(m.access("dana@gmail.com"), null);
  assert.equal(m.aiAllowed("dana@gmail.com"), false, "a removed member never gets AI, whatever the switch says");

  // Adding a removed member back keeps their row and name, takes the new AI choice.
  const back = m.add({ email: "dana@gmail.com", ai: "off" });
  assert.equal(back.status, "active");
  assert.equal(back.removed_at, null);
  assert.equal(back.display_name, "Dana");
  assert.equal(back.ai, "off");
  m.remove("dana@gmail.com");
  assert.equal(m.restore("dana@gmail.com").status, "active");

  // Active members list before removed ones.
  m.add({ email: "zed@gmail.com" });
  m.remove("zed@gmail.com");
  m.add({ email: "bob@gmail.com" });
  assert.deepEqual(m.list().map((r) => r.login), ["dana@gmail.com", "bob@gmail.com", "zed@gmail.com"]);
}

// touch: at most one write a minute per door, never for removed members.
{
  const db = new Database(":memory:");
  const m = createMemberStore(db, OWNER, clock);
  m.add({ email: "dana@gmail.com" });
  m.touch("dana@gmail.com", "google");
  const first = m.get("dana@gmail.com")!;
  assert.equal(first.last_seen, t);
  assert.equal(first.last_door, "google");
  t += 30;
  m.touch("dana@gmail.com", "google");
  assert.equal(m.get("dana@gmail.com")!.last_seen, first.last_seen);
  m.touch("dana@gmail.com", "tailscale");
  assert.equal(m.get("dana@gmail.com")!.last_door, "tailscale");
  m.remove("dana@gmail.com");
  t += 120;
  m.touch("dana@gmail.com", "google");
  assert.equal(m.get("dana@gmail.com")!.last_door, "tailscale");
  m.touch(OWNER, "google"); // no row, no error
}

console.log("members: ok");
