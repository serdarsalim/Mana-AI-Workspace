// Calendar shaping: week bounds on his clock, Google events → rows, and one
// row per invite when it reached both calendars. Never touches n8n.
import assert from "node:assert/strict";
// The owner's two accounts, as the owner file's calendar block names them.
process.env.MANA_CALENDAR_WORK = "alex@acme.example";
process.env.MANA_CALENDAR_PERSONAL = "alex@example.com";
const { weekMonday, weekRange, shapeEvent, mergeEvents, sampleWeek } = await import("./calendar");

assert.equal(weekMonday("2026-W47"), "2026-11-16");
assert.equal(weekMonday("2026-W01"), "2025-12-29");
assert.deepEqual(weekRange("2026-W47"), { from: "2026-11-16T00:00:00+08:00", to: "2026-11-23T00:00:00+08:00" });

const g = {
  id: "abc", iCalUID: "uid1@google.com", summary: " Oguz / Alex ", status: "confirmed",
  start: { dateTime: "2026-11-19T15:00:00+08:00" }, end: { dateTime: "2026-11-19T15:45:00+08:00" },
  organizer: { email: "oguz@x.com" }, hangoutLink: "https://meet.google.com/aaa",
  attendees: [
    { email: "oguz@x.com", organizer: true, responseStatus: "accepted" },
    { email: "alex@example.com", self: true, responseStatus: "tentative" },
    { email: "room@resource.calendar.google.com", resource: true, responseStatus: "accepted" },
  ],
};
const shaped = shapeEvent(g, "alex@example.com")!;
assert.equal(shaped.title, "Oguz / Alex");
assert.equal(shaped.myResponse, "tentative");
assert.equal(shaped.meetUrl, "https://meet.google.com/aaa");
assert.equal(shaped.attendees.length, 2, "rooms are not guests");
assert.equal(shapeEvent({ ...g, status: "cancelled" }, "primary"), null, "cancelled events drop");
assert.equal(shapeEvent({ ...g, eventType: "workingLocation" }, "primary"), null, "working-location blocks drop");
assert.equal(shapeEvent({ id: "d", start: { date: "2026-11-21" }, end: { date: "2026-11-22" } }, "primary"), null, "all-day entries (holidays, birthdays) drop");

// Same invite on both calendars: his firmer answer wins; then the work calendar.
const onWork = shapeEvent({ ...g, id: "w", attendees: [{ email: "alex@acme.example", self: true, responseStatus: "needsAction" }] }, "primary")!;
const onGmail = shapeEvent({ ...g, id: "m", attendees: [{ email: "alex@example.com", self: true, responseStatus: "accepted" }] }, "alex@example.com")!;
const merged = mergeEvents([onWork, onGmail]);
assert.equal(merged.length, 1);
assert.equal(merged[0]!.id, "m");
// Recurring instances share an iCalUID but keep their own rows.
const later = { ...onWork, start: "2026-11-26T15:00:00+08:00" };
assert.equal(mergeEvents([onWork, later]).length, 2);
assert.ok(mergeEvents([later, onWork])[0]!.start < later.start, "sorted by start");

const sample = sampleWeek("2026-W47");
assert.ok(sample.length >= 5);
assert.ok(sample.every((e) => e.start >= "2026-11-15T16:00:00.000Z" && e.start < "2026-11-23"), "sample sits inside the week");

console.log("calendar: week bounds, event shaping and invite merging hold.");

// The chat's block: KL times, who, his unanswered invites, and honest about being read-only.
{
  const { formatMeetingsForChat } = await import("./calendar");
  const block = formatMeetingsForChat([shaped], { source: "live", days: 7 });
  assert.match(block, /Thu 19 Nov 15:00–15:45 · Oguz \/ Alex · on personal \(Gmail\) · with oguz@x\.com · his answer: answered maybe · video call/);
  assert.match(block, /video call · personal\/abc$/m, "each line ends with its ref");
  assert.match(block, /cal-block account=personal/);
  assert.match(formatMeetingsForChat([], { source: "sample", days: 7 }), /made-up sample week[\s\S]*\(no meetings\)/);
}
console.log("calendar: the chat's meetings block reads right.");

{
  const { parseRef, toInstant, parseGuests, newEventBody, parseAccount } = await import("./calendar");
  assert.deepEqual(parseRef("personal/abc_20261116T103000Z"), { account: "personal", calendarId: "alex@example.com", id: "abc_20261116T103000Z" });
  assert.throws(() => parseRef("abc"), /work\/<id>/);
  assert.throws(() => parseAccount("gmail"), /work .*personal/);
  assert.equal(toInstant("2026-11-20T14:00", "start"), "2026-11-20T06:00:00.000Z", "bare times are his clock");
  assert.equal(toInstant("2026-11-20T14:00:00Z", "start"), "2026-11-20T14:00:00.000Z");
  assert.throws(() => toInstant("tomorrow", "start"), /2026-11-20T14:00/);
  assert.deepEqual(parseGuests("a@x.com, b@y.com,a@x.com"), ["a@x.com", "b@y.com"]);
  assert.throws(() => parseGuests("jordan"), /isn't an email/);
  const body = newEventBody({ account: "work", title: "Demo", start: "2026-11-20T06:00:00.000Z", end: "2026-11-20T07:00:00.000Z", guests: ["a@x.com"], meet: true });
  assert.deepEqual(body.attendees, [{ email: "a@x.com" }]);
  assert.ok((body.conferenceData as { createRequest: unknown }).createRequest, "meet=yes asks Google for a Meet link");
  assert.equal(newEventBody({ account: "work", title: "Focus", start: "x", end: "y" }).attendees, undefined, "a block has no guests");
}
console.log("calendar: refs, times, guests and new-event bodies hold.");
