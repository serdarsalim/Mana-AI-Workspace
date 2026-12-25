// Run with pnpm exec unrun src/lib/circle-sync.test.ts. Circles from the watched chats and the calendar: who a person
// is linked to, which days count as talking, what happens to those days when a link changes, and when it has been a
// while. Uses a temporary database and folder.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CalendarEvent } from "../types";

const dir = mkdtempSync(path.join(tmpdir(), "mana-circle-"));
process.env.MANA_DASHBOARD_ROOT = process.cwd();
process.env.MANA_DB_PATH = path.join(dir, "test.db");
const LOGIN = "circle-test@example.com";
process.env.MANA_OWNER_LOGIN = LOGIN;

const { db, runAsUser } = await import("./db");
db.exec(readFileSync(path.join(process.cwd(), "..", "tools", "circle", "schema.sql"), "utf8"));
const { addNote, addPersonToCircle, createPerson, deletePerson, getPerson, getPersonDetail, listPeople, patchPerson, removePersonFromCircle, resolveCircleId } = await import("./circle");
const { createCircleSync, linkOf, metAt, readWhatsapp, sameName, talkDays, waNames } = await import("./circle-sync");
const { lastContact, overdueBy, rhythmOf } = await import("./circle-model");

const as = <T>(fn: () => T): T => runAsUser(LOGIN, fn);
const ZONE = "Asia/Shanghai";
const at = (iso: string): number => Date.parse(`${iso}+08:00`);
const home = path.join(dir, "whatsapp");
mkdirSync(home);
mkdirSync(`${home}-mana`);
writeFileSync(path.join(`${home}-mana`, "env"), "WA_PHONE=+6500000009\n");
const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from("PNG....")]);
const write = (messages: unknown[], groups: unknown[] = [
  { name: "Sam Rivera", phone: "+65 9123 4567" }, { name: "Dana", phone: "+6590000001" }, { name: "Mana", phone: "+6500000009" }, { name: "Site crew" },
]) => {
  writeFileSync(path.join(home, "groups.json"), JSON.stringify({ groups }));
  writeFileSync(path.join(home, "state.json"), JSON.stringify({ messages, avatars: { "Sam Rivera": { key: "sam.jpg" }, "Site crew": { key: "group.jpg" } }, faces: { "Site crew": { "Öykü Şahin": { key: "oyku.jpg" } } } }));
};
const msg = (group: string, sender: string, when: string, text = "hi") => ({ group, sender, ts: at(when), text, out: sender === "me" });
const MESSAGES = [
  msg("Sam Rivera", "Sam Rivera", "2026-12-01T23:30:00"), msg("Sam Rivera", "me", "2026-12-02T00:10:00"),
  msg("Dana", "me", "2026-12-03T10:00:00", "Mana: I'll pass it on"),
  msg("Site crew", "Öykü Şahin", "2026-12-04T10:00:00"), // he wrote nothing that day
  msg("Site crew", "Öykü Şahin", "2026-12-05T10:00:00"), msg("Site crew", "me", "2026-12-05T11:00:00"),
  msg("Mana", "Mana", "2026-12-05T11:00:00"), msg("Site crew", "Mana", "2026-12-05T11:05:00"),
  msg("A chat he stopped watching", "Kim Park", "2026-12-06T11:00:00"),
];

try {
  // ── Names ──
  assert.equal(sameName("Deniz Gürsoy"), sameName("deniz  gursoy"));
  assert.equal(sameName("Işık"), "isik");
  write(MESSAGES);
  const d = readWhatsapp(home)!;
  const names = waNames(d);
  assert.deepEqual(names.map((n) => n.name), ["Dana", "Öykü Şahin", "Sam Rivera"], "contacts and who writes in groups; not Mana, not him, not an unwatched chat");
  const p = (o: { name: string; phone?: string; wa_name?: string }) => ({ phone: null, wa_name: null, ...o });
  assert.equal(linkOf(p({ name: "Oyku Sahin" }), names)?.name, "Öykü Şahin", "the same full name");
  assert.equal(linkOf(p({ name: "Dana" }), names), null, "a first name alone is never enough");
  assert.equal(linkOf(p({ name: "Dana Lee", phone: "+65 9000 0001" }), names)?.name, "Dana", "the same number is");
  assert.equal(linkOf(p({ name: "Sam Rivera", wa_name: "" }), names), null, "his no is a no");
  assert.equal(linkOf(p({ name: "Uncle S", wa_name: "Sam Rivera" }), names)?.name, "Sam Rivera", "his pick is a yes");

  // ── Days ──
  assert.deepEqual([...talkDays(d, "Sam Rivera", ZONE).keys()], ["2026-12-01", "2026-12-02"], "days on his clock");
  assert.equal(talkDays(d, "Dana", ZONE).size, 0, "what Mana wrote for him isn't him talking");
  assert.deepEqual([...talkDays(d, "Öykü Şahin", ZONE).keys()], ["2026-12-05"], "in a group both have to write that day");

  // ── Into Circles, and out again ──
  const fetched: string[] = [];
  let events: CalendarEvent[] = [];
  const sync = createCircleSync({ home, zone: ZONE, file: async (key) => { fetched.push(key); return PNG; }, week: async () => events, now: () => at("2026-12-10T12:00:00") });
  const sam = as(() => createPerson({ name: "Sam Rivera", circle: "Friends" }));
  const dana = as(() => createPerson({ name: "Dana", circle: "Work" }));
  await as(() => sync.whatsapp());
  let row = as(() => getPerson(sam))!;
  assert.equal(row.last_talked_at, at("2026-12-02T00:10:00") / 1000);
  assert.ok(row.wa_photo?.startsWith("data:image/png;base64,") && row.photo === null, "the WhatsApp photo is kept apart from his own");
  assert.deepEqual(fetched, ["sam.jpg"], "a group's own picture is nobody's face");
  assert.equal(as(() => getPerson(dana))!.last_talked_at, null);
  await as(() => sync.whatsapp());
  assert.deepEqual(fetched, ["sam.jpg"], "nothing new, nothing done");

  write([], [{ name: "Site crew" }]); // he stops watching Sam's chat
  await as(() => sync.whatsapp());
  assert.equal(as(() => getPerson(sam))!.last_talked_at, at("2026-12-02T00:10:00") / 1000, "what's known stays");
  as(() => patchPerson(sam, { wa_name: "" }));
  await as(() => sync.whatsapp());
  row = as(() => getPerson(sam))!;
  assert.deepEqual([row.last_talked_at, row.wa_photo, row.wa_link], [null, null, null], "unlinked, everything it brought is gone");

  // ── The calendar ──
  const event = (o: Partial<CalendarEvent>): CalendarEvent => ({ id: "e", calendarId: "primary", uid: "e", title: "Sync", start: "2026-12-08T10:00:00+08:00", end: "2026-12-08T10:30:00+08:00", allDay: false, location: null, meetUrl: null, htmlLink: null, organizer: null, attendees: [], myResponse: null, ...o });
  const guest = (email: string, name: string | null, response: "accepted" | "declined" = "accepted") => ({ email, name, response, self: false, organizer: false });
  const people = [{ id: 1, name: "Sam Rivera", email: "sam@example.com", phone: null, wa_name: null, wa_link: null, wa_photo_key: null }];
  const met = (o: Partial<CalendarEvent>) => metAt(people, [event(o)], at("2026-12-10T12:00:00"), ZONE).length;
  assert.equal(met({ attendees: [guest("SAM@example.com", null)] }), 1);
  assert.equal(met({ title: "Coffee with Sam Rivera" }), 1);
  assert.equal(met({ title: "Coffee with Sam" }), 0, "Sam could be anybody");
  assert.equal(met({ attendees: [guest("sam@example.com", null, "declined")] }), 0);
  assert.equal(met({ title: "Coffee with Sam Rivera", end: "2026-12-11T10:00:00+08:00" }), 0, "not over yet");
  assert.equal(met({ attendees: Array.from({ length: 9 }, (_, i) => guest(i ? `g${i}@example.com` : "sam@example.com", null)) }), 0, "a big event isn't meeting him");
  events = [event({ title: "Lunch, Sam Rivera" })];
  await as(() => sync.calendar());
  assert.equal(as(() => getPerson(sam))!.last_met_at, at("2026-12-08T10:00:00") / 1000);

  // ── Notes count on their own day, and never move the last time back ──
  as(() => addNote(dana, "Called about the quote", "talk", "2026-11-20"));
  as(() => addNote(dana, "An older one", "talk", "2026-10-01"));
  assert.equal(new Date(as(() => getPerson(dana))!.last_talked_at! * 1000).toISOString().slice(0, 10), "2026-11-20");
  assert.equal(typeof as(() => getPersonDetail(dana))!.contact_days, "number");

  // ── Two circles: a person's page and the list say the same ──
  const friends = as(() => resolveCircleId("Friends"))!;
  as(() => addPersonToCircle(dana, friends));
  const listed = () => as(() => listPeople()).find((x) => x.id === dana)!.circle_ids;
  assert.equal(listed().length, 2);
  assert.deepEqual(as(() => getPersonDetail(dana))!.circle_ids, listed());
  as(() => removePersonFromCircle(dana, friends));
  assert.deepEqual(as(() => getPersonDetail(dana))!.circle_ids, listed());
  assert.equal(listed().length, 1);

  // ── Rhythm ──
  const now = at("2026-12-10T12:00:00") / 1000;
  const c = (o: object) => ({ rhythm_days: null, last_talked_at: now - 100 * 86400, last_met_at: null, next_meet_date: null, ...o });
  assert.equal(rhythmOf({ rhythm_days: null }, ["Work", "Friends"]), 90, "a friend from work is a friend");
  assert.equal(rhythmOf({ rhythm_days: 0 }, ["Family"]), 0, "his no beats the circle");
  assert.ok(overdueBy(c({}), ["Friends"], now, "2026-12-10") > 1);
  assert.equal(overdueBy(c({}), ["Work"], now, "2026-12-10"), 0);
  assert.equal(overdueBy(c({ last_met_at: now - 5 * 86400 }), ["Friends"], now, "2026-12-10"), 0, "meeting counts too");
  assert.equal(overdueBy(c({ next_meet_date: "2026-12-12" }), ["Friends"], now, "2026-12-10"), 0, "it's already planned");
  assert.equal(overdueBy(c({ last_talked_at: null }), ["Friends"], now, "2026-12-10"), 0, "not knowing is no reason to nag");
  assert.equal(lastContact({ last_talked_at: null, last_met_at: null }), null);

  // ── Gone means gone ──
  as(() => deletePerson(sam));
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM circle_touches WHERE person_id = ?`).get(sam) as { n: number }).n, 0);
  assert.equal(as(() => listPeople()).length, 1);
  console.log("circle-sync.test.ts passed");
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
