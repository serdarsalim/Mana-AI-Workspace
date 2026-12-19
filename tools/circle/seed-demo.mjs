// Seed a few dummy people into the Circle tool so it looks alive on first run.
// Celebrities, clearly not real contacts. Idempotent: skips a person who's
// already present (by name) for the owner. Run on the Pro:
//   node tools/circle/seed-demo.mjs
//
// Writes directly to the cockpit SQLite as the owner login (Circle is per-user).
// Requires the circle_* tables to exist already — boot the cockpit once first.

import path from "node:path";
import { createRequire } from "node:module";
import { manaPaths } from "../../mcp/src/paths.js";

// The cockpit's DB (mcp/src/paths.js); better-sqlite3 lives in dashboard/node_modules.
const { dashboard: DASHBOARD_ROOT, db: DB_PATH } = manaPaths();
const require = createRequire(path.join(DASHBOARD_ROOT, "package.json"));
const Database = require("better-sqlite3");
const OWNER = (process.env.MANA_OWNER_LOGIN || "").toLowerCase();
if (!OWNER) { console.error("seed-demo: set MANA_OWNER_LOGIN to the owner's login"); process.exit(1); }

const db = new Database(DB_PATH);
const nowSec = Math.floor(Date.now() / 1000);
const daysFromNow = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const daysAgo = (d) => nowSec - d * 86400;

// Ensure the four default circles exist for the owner.
const haveCircles = db.prepare(`SELECT COUNT(*) c FROM circle_circles WHERE user_login = ?`).get(OWNER).c;
if (!haveCircles) {
  const ins = db.prepare(`INSERT OR IGNORE INTO circle_circles (user_login, name, sort_order) VALUES (?, ?, ?)`);
  ["Family", "Friends", "Work", "New"].forEach((n, i) => ins.run(OWNER, n, i));
  console.log("seeded default circles");
}
const circleId = (name) => db.prepare(`SELECT id FROM circle_circles WHERE user_login = ? AND name = ?`).get(OWNER, name)?.id ?? null;

const insPerson = db.prepare(`INSERT INTO circle_people
  (user_login, name, circle_id, title, company, location, bio, next_meet_date, next_meet_notify, last_talked_at, last_met_at)
  VALUES (@user, @name, @circle, @title, @company, @location, @bio, @next, @notify, @talked, @met)`);
const insFact = db.prepare(`INSERT INTO circle_facts (user_login, person_id, label, value) VALUES (?, ?, ?, ?)`);
// title column is added lazily by the cockpit; tolerate either shape.
let insNote;
try {
  insNote = db.prepare(`INSERT INTO circle_notes (user_login, person_id, kind, title, body, occurred_on) VALUES (?, ?, ?, ?, ?, ?)`);
} catch {
  db.exec(`ALTER TABLE circle_notes ADD COLUMN title TEXT`);
  insNote = db.prepare(`INSERT INTO circle_notes (user_login, person_id, kind, title, body, occurred_on) VALUES (?, ?, ?, ?, ?, ?)`);
}
const insAction = db.prepare(`INSERT INTO circle_actions (user_login, person_id, body) VALUES (?, ?, ?)`);

const PEOPLE = [
  {
    name: "Jack Dorsey", circle: "Work", title: "Founder", company: "Block",
    location: "San Francisco", bio: "Potential believer in the self-hosted, own-your-data thesis behind Mana. Hard to get time with, so every conversation has to earn it.",
    next: daysFromNow(9), notify: 1, talked: daysAgo(12), met: daysAgo(40),
    facts: [
      ["occupation", "Co-founded Twitter and Block"],
      ["into", "Bitcoin, fasting, cold plunges"],
      [null, "Famously runs a near-empty calendar"],
      [null, "Vegan, one meal a day"],
    ],
    notes: [
      ["talk", "Caught up on Nostr and protocols", "Long call about decentralized social. He's all-in on protocols over platforms, thinks the app layer is a trap. Wants to see what Mana looks like as a protocol, not a product.", daysAgo(12)],
      ["diary", "First impression", "Quiet, precise, says very little but every sentence lands. Worth listening to twice. Doesn't do small talk, so come with something real.", daysAgo(12)],
    ],
    actions: [["Send him the Mana one-pager and the self-hosting thesis"]],
  },
  {
    name: "Dave Chappelle", circle: "Friends", title: "Comedian", company: null,
    location: "Yellow Springs, Ohio", bio: "One of those people you can call out of nowhere and pick right back up. Keeps a small, loyal circle.",
    next: null, notify: 1, talked: daysAgo(30), met: daysAgo(30),
    facts: [
      ["occupation", "Stand-up comedian"],
      ["from", "Washington DC, lives in Ohio"],
      [null, "Hosts cornfield shows near his farm"],
    ],
    notes: [
      ["diary", "How he is in person", "Generous host, deeply principled about his craft. Talks slow, thinks fast. Hosts cornfield shows near the farm and treats everyone like a guest.", daysAgo(30)],
    ],
    actions: [],
  },
  {
    name: "Tucker Carlson", circle: "New", title: "Broadcaster", company: null,
    location: "Maine", bio: "Met once, still figuring out if there's a real connection or just a polite intro.",
    next: null, notify: 1, talked: daysAgo(3), met: null,
    facts: [
      ["occupation", "Broadcaster, runs his own media network"],
      [null, "Big into fly fishing"],
    ],
    notes: [
      ["talk", "Intro at the media event", "Brief intro at a media thing. Said to follow up if the automation angle matures. Friendly, curious about self-hosted tools.", daysAgo(3)],
    ],
    actions: [],
  },
];

const exists = db.prepare(`SELECT id FROM circle_people WHERE user_login = ? AND name = ?`);
const tx = db.transaction(() => {
  for (const p of PEOPLE) {
    if (exists.get(OWNER, p.name)) { console.log(`skip ${p.name} (already present)`); continue; }
    const info = insPerson.run({
      user: OWNER, name: p.name, circle: circleId(p.circle),
      title: p.title, company: p.company, location: p.location, bio: p.bio ?? null,
      next: p.next, notify: p.notify, talked: p.talked, met: p.met,
    });
    const pid = Number(info.lastInsertRowid);
    for (const [label, value] of p.facts) insFact.run(OWNER, pid, label, value);
    for (const [kind, title, body, on] of p.notes) insNote.run(OWNER, pid, kind, title, body, new Date(on * 1000).toISOString().slice(0, 10));
    for (const [body] of p.actions) insAction.run(OWNER, pid, body);
    console.log(`seeded ${p.name} (${p.facts.length} facts, ${p.notes.length} notes, ${p.actions.length} actions)`);
  }
});
tx();

// A couple of demo confirm-queue cards so the "to confirm" badge + review flow
// are visible. In real use these come from the nightly distill harvest; here we
// stage them by hand. One is attributed (just say yes), one is ambiguous (pick
// the person). Nothing lands on a profile until confirmed.
const havePending = db.prepare(`SELECT COUNT(*) c FROM circle_pending WHERE user_login = ?`).get(OWNER).c;
if (!havePending) {
  const jack = exists.get(OWNER, "Jack Dorsey");
  const insPend = db.prepare(`INSERT INTO circle_pending (user_login, person_id, person_hint, target_kind, suggestion, payload, source) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  if (jack) {
    insPend.run(OWNER, jack.id, "Jack Dorsey", "fact",
      "Add to Jack Dorsey: “Exploring a decentralized identity protocol”?",
      JSON.stringify({ label: "current project", value: "Exploring a decentralized identity protocol" }), "distill");
  }
  insPend.run(OWNER, null, "Dave", "note",
    "“Dave said his next run of shows starts in the fall” — who is this about?",
    JSON.stringify({ kind: "talk", body: "Next run of shows starts in the fall" }), "distill");
  console.log("seeded 2 confirm-queue cards");
}
console.log("done");
