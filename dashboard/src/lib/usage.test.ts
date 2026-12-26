import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { APP_GUIDE, UsageError, appGuideBlock, deviceOf, recordUsageEvents, usageSummary } from "./usage";

// Only the columns usageSummary reads; the real tables have more.
const db = new Database(":memory:");
db.exec(`
CREATE TABLE goals (id INTEGER PRIMARY KEY, title TEXT, user_login TEXT);
CREATE TABLE key_results (id INTEGER PRIMARY KEY, goal_id INTEGER, title TEXT, done INTEGER DEFAULT 0, completed_at INTEGER);
CREATE TABLE weekly_commitments (id INTEGER PRIMARY KEY, title TEXT, goal_id INTEGER, done INTEGER DEFAULT 0, created_at INTEGER, completed_at INTEGER, user_login TEXT, recurring INTEGER DEFAULT 0);
CREATE TABLE threads (id INTEGER PRIMARY KEY, title TEXT, tool TEXT, user_login TEXT);
CREATE TABLE messages (id INTEGER PRIMARY KEY, thread_id INTEGER, role TEXT, created_at INTEGER);
CREATE TABLE quran_reader (user_login TEXT PRIMARY KEY, surah INTEGER, ayah INTEGER, reciter TEXT, updated_at INTEGER);
CREATE TABLE quran_pins (user_login TEXT PRIMARY KEY, page INTEGER, updated_at INTEGER);
CREATE TABLE quran_notes (user_login TEXT, surah INTEGER, ayah INTEGER, notes TEXT, updated_at INTEGER);
CREATE TABLE publisher_drafts (id INTEGER PRIMARY KEY, user_login TEXT, pillar TEXT, status TEXT, created_at INTEGER, posted_at INTEGER, impressions INTEGER, reactions INTEGER, comments INTEGER);
CREATE TABLE clips (id INTEGER PRIMARY KEY, created_at TEXT, posted_at TEXT);
CREATE TABLE ideas (id INTEGER PRIMARY KEY, user_login TEXT, text TEXT, created_at INTEGER);
CREATE TABLE learn_paths (id INTEGER PRIMARY KEY, user_login TEXT, title TEXT);
CREATE TABLE learn_tries (id INTEGER PRIMARY KEY, user_login TEXT, path_id INTEGER, at INTEGER);
CREATE TABLE finance_transactions (id INTEGER PRIMARY KEY, user_login TEXT, recurring_id INTEGER, created_at INTEGER);
CREATE TABLE grocery_items (id INTEGER PRIMARY KEY, added_by TEXT, added_at INTEGER, bought_at INTEGER);
CREATE TABLE circle_actions (id INTEGER PRIMARY KEY, user_login TEXT, created_at INTEGER, done_at INTEGER);
CREATE TABLE usage_events (id INTEGER PRIMARY KEY AUTOINCREMENT, user_login TEXT NOT NULL, app TEXT NOT NULL, action TEXT NOT NULL, item TEXT, value REAL, meta TEXT, device TEXT, at INTEGER NOT NULL);
`);

const ME = "me@example.com", OTHER = "wife@example.com";
// 2 Dec 2026, 10:00 in Singapore (02:00 UTC).
const T = Date.UTC(2026, 11, 2, 2) / 1000;
db.prepare("INSERT INTO quran_reader VALUES (?,?,?,?,?)").run(ME, 3, 152, "matrood", T);
db.prepare("INSERT INTO quran_pins VALUES (?,?,?)").run(ME, 107, T - 86400);
db.prepare("INSERT INTO quran_notes VALUES (?,?,?,?,?)").run(ME, 2, 75, "a note", T - 3600);
db.prepare("INSERT INTO quran_notes VALUES (?,?,?,?,?)").run(OTHER, 4, 176, "hers", T);
db.prepare("INSERT INTO threads VALUES (1, 'Explain Quran Aal-i-Imran 3:53', 'quran', ?)").run(ME);
db.prepare("INSERT INTO threads VALUES (2, 'Review draft', 'publisher', ?)").run(ME);
for (const [tid, at] of [[1, T], [1, T + 60], [2, T - 7 * 86400]]) db.prepare("INSERT INTO messages (thread_id, role, created_at) VALUES (?, 'user', ?)").run(tid, at);
db.prepare("INSERT INTO messages (thread_id, role, created_at) VALUES (1, 'mentor', ?)").run(T + 5);
db.prepare("INSERT INTO goals VALUES (1, 'A business that pays the bills', ?)").run(ME);
db.prepare("INSERT INTO weekly_commitments (title, goal_id, done, created_at, completed_at, user_login) VALUES ('Ship price', 1, 1, ?, ?, ?)").run(T - 86400, T, ME);
db.prepare("INSERT INTO weekly_commitments (title, goal_id, done, created_at, user_login, recurring) VALUES ('Weekly copy', 1, 0, ?, ?, 1)").run(T, ME);
db.prepare("INSERT INTO clips (created_at, posted_at) VALUES ('2026-12-02 03:00:00', NULL)").run();
db.prepare("INSERT INTO grocery_items (added_by, added_at) VALUES (?, ?)").run(OTHER, T);

const surahName = (n: number) => ({ 2: "Al-Baqara", 3: "Aal-i-Imran" } as Record<number, string>)[n] ?? null;
const win = { from: "2026-11-03", to: "2026-12-02", surahName };

// Quran: what the reader stores, with names and the reciter's full name, and only his own notes.
const quran = usageSummary(db, ME, { app: "quran", ...win }) as any;
assert.equal(quran.app, "Quran reader");
assert.match(quran.about.does, /Saheeh International/);
assert.match(quran.about.records, /Not recorded/);
assert.deepEqual(quran.usage.readingPosition, { surah: "3 Aal-i-Imran", ayah: 152, savedOn: "2026-12-02" });
assert.equal(quran.usage.reciter, "Abdullah Al-Matrood");
assert.equal(quran.usage.notesTotal, 1);
assert.deepEqual(quran.usage.notedVerses, ["2 Al-Baqara:75"]);
assert.equal(quran.usage.verseQuestions, 2);
assert.deepEqual(quran.usage.versesAsked, { "3:53": 2 });
assert.equal(quran.usage.activity.last, "2026-12-02");

// Chat counts only his messages and says where each thread was opened from.
const chat = usageSummary(db, ME, { app: "chat", ...win }) as any;
assert.equal(chat.usage.messages, 3);
assert.deepEqual(chat.usage.openedFrom, { quran: 2, publisher: 1 });

// Goals: a recurring copy isn't a new task; done counts.
const goals = usageSummary(db, ME, { app: "goals", ...win }) as any;
assert.equal(goals.usage.tasksCreated, 1);
assert.equal(goals.usage.recurringCopies, 1);
assert.equal(goals.usage.tasksDone, 1);

// Clips store UTC text; household grocery added by someone else isn't his.
assert.equal((usageSummary(db, ME, { app: "clips", ...win }) as any).usage.clipped, 1);
const grocery = usageSummary(db, ME, { app: "grocery", ...win }) as any;
assert.equal(grocery.usage.addedByYou, 0);
assert.equal(grocery.usage.addedByOthers, 1);

// Learn: every try at a stop counts, and only his own.
db.prepare("INSERT INTO learn_paths VALUES (1, ?, 'Speak so people remember')").run(ME);
for (const [who, at] of [[ME, T], [ME, T - 86400], [ME, T - 40 * 86400], [OTHER, T]]) db.prepare("INSERT INTO learn_tries (user_login, path_id, at) VALUES (?, 1, ?)").run(who, at);
assert.deepEqual((usageSummary(db, ME, { app: "learn", ...win }) as any).usage, {
  tries: 2, paths: ["Speak so people remember"],
  activity: { total: 2, activeDays: 2, perWeek: { "2026-W49": 2 }, last: "2026-12-02" },
});

// A window that ends before the activity sees none of it.
assert.equal((usageSummary(db, ME, { app: "quran", from: "2026-11-01", to: "2026-11-20", surahName }) as any).usage.verseQuestions, 0);

// "all": one total per app, every app listed.
const all = usageSummary(db, ME, { app: "all", ...win }) as any;
assert.deepEqual(Object.keys(all.apps).sort(), Object.keys(APP_GUIDE).sort());
assert.equal(all.apps.quran.total > 0, true);
assert.equal(all.apps.finance.total, 0);

// Finance says how often something was logged and never an amount. Agents outside may read usage through the
// memory connection (mcp/src/extras.js), which offers no finance tools.
for (const [recurring, at] of [[null, T], [null, T - 86400], [9, T]]) db.prepare("INSERT INTO finance_transactions (user_login, recurring_id, created_at) VALUES (?, ?, ?)").run(OTHER, recurring, at);
assert.deepEqual((usageSummary(db, OTHER, { app: "finance", ...win }) as any).usage, { manualTransactions: 2, recurringLogged: 1, activity: { total: 2, activeDays: 2, perWeek: { "2026-W49": 2 }, last: "2026-12-02" } });
assert.deepEqual((usageSummary(db, OTHER, { app: "all", ...win }) as any).apps.finance, { total: 2, last: "2026-12-02" });

// Bad input is a clear error, not a crash.
assert.throws(() => usageSummary(db, ME, { app: "weather" }), UsageError);
assert.throws(() => usageSummary(db, ME, { app: "quran", from: "02/12/2026" }), UsageError);
assert.throws(() => usageSummary(db, ME, { app: "quran", from: "2026-12-02", to: "2026-11-01" }), UsageError);

// The chat's app list names the Quran reader and its features.
assert.match(appGuideBlock(), /Quran reader: .*Al-Matrood.*verse/);

// ── The usage log ─────────────────────────────────────────────────────────
const NOW = T + 3600;
// Two surahs listened to on the phone: Al-Kahf finished (20 min), Al-Baqara half (5 min).
assert.equal(recordUsageEvents(db, ME, [
  { app: "quran", action: "listened", item: "18", value: 1200, meta: { from: 1, to: 110, verses: 110, reciter: "matrood", finished: true }, at: T },
  { app: "quran", action: "listened", item: "2", value: 300, meta: { from: 1, to: 40, verses: 40, reciter: "ghamdi", finished: false }, at: T + 60 },
  { app: "notes", action: "opened", item: "money-is-the-tool", at: T },
  { app: "notes", action: "opened", item: "money-is-the-tool", at: T + 5 },
  { app: "mana", action: "opened", item: "quran", at: T },
  { app: "Bad App!", action: "x" },            // not a slug: skipped
  { app: "quran", action: "listened", at: NOW + 999_999 }, // future time: stored as now
  null,
], deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari"), NOW), 6);
assert.equal((db.prepare("SELECT at FROM usage_events WHERE item IS NULL").get() as { at: number }).at, NOW);
db.prepare("DELETE FROM usage_events WHERE item IS NULL").run();
// Guests are never logged, and junk input stores nothing.
assert.equal(recordUsageEvents(db, "abc@guests.mana", [{ app: "quran", action: "listened" }], "phone", NOW), 0);
assert.equal(recordUsageEvents(db, ME, "not a list", "phone", NOW), 0);
assert.equal(deviceOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)"), "desktop");

const heard = (usageSummary(db, ME, { app: "quran", ...win }) as any).usage.listening;
assert.equal(heard.sessions, 2);
assert.equal(heard.minutes, 25);
assert.equal(heard.surahsFinished, 1);
assert.deepEqual(heard.topSurahs[0], { surah: "18", sessions: 1, minutes: 20, finished: 1 });
assert.deepEqual(heard.reciters, { "Abdullah Al-Matrood": 1, "Saad Al-Ghamdi": 1 });
assert.deepEqual(heard.devices, { phone: 2 });
assert.equal(heard.loggedSince, "2026-12-02");
assert.deepEqual((usageSummary(db, ME, { app: "notes", ...win }) as any).usage.mostOpened, [{ note: "money-is-the-tool", times: 2 }]);
assert.deepEqual((usageSummary(db, ME, { app: "all", ...win }) as any).appOpens, { quran: 1 });
// Someone else's log is not his.
assert.equal((usageSummary(db, OTHER, { app: "quran", ...win }) as any).usage.listening.sessions, 0);

console.log("usage ok");
