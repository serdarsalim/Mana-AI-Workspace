// The owner's Google calendars, read through n8n on the server.
//
// n8n holds the Google login and nothing else: its "Mana calendar" workflow is
// a thin proxy (POST {requests:[{method, path, query?, body?}]} → {results:
// [{status, data}]}) that only reaches the owner's two calendars. Everything about
// events lives here, in git: which calendars, merging an invite that landed on
// both, what counts as the owner's answer. The two accounts are the owner file's
// calendar.work and calendar.personal. The proxy's URL and shared key sit in
// ~/.mana/calendar.env on the server (MANA_CALENDAR_URL, MANA_CALENDAR_KEY).
//
// Dev reads the real calendar through a loopback tunnel up.sh opens, and
// never writes to it; without the tunnel it serves a sample week.

import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEV } from "./dev-mode";
import { OWNER } from "./owner";
import { offsetLabel, zonedToSec } from "./zone";
import type { CalendarAttendee, CalendarEvent, CalendarResponse, CalendarWeek, IsoWeek } from "../types";

/** The owner's personal calendar, shared into the work login; "primary" when none is set. */
const PERSONAL_CALENDAR = OWNER.calendar.personal ?? "primary";
/** The work calendar (primary) and the personal one shared into it. */
export const CALENDARS: readonly string[] = PERSONAL_CALENDAR === "primary" ? ["primary"] : ["primary", PERSONAL_CALENDAR];
// Every wall-clock time here is on the owner's clock (the owner file's timeZone).
const ZONE = OWNER.timeZone;
/** "2026-11-20" and "14:00" on the owner's clock, as an ISO time with that moment's offset. */
function ownerIso(ymd: string, hhmm = "00:00"): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const [h, mi] = hhmm.split(":").map(Number) as [number, number];
  return `${ymd}T${hhmm}:00${offsetLabel(zonedToSec(y, m, d, h, mi, ZONE), ZONE)}`;
}
const CACHE_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;

// ── config ──────────────────────────────────────────────────────────────────

function calendarEnv(): { url: string; key: string } | null {
  const file = process.env.MANA_CALENDAR_ENV || path.join(os.homedir(), ".mana", "calendar.env");
  const env: Record<string, string> = {};
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch { return null; }
  const url = process.env.MANA_CALENDAR_URL || env.MANA_CALENDAR_URL || "";
  const key = process.env.MANA_CALENDAR_KEY || env.MANA_CALENDAR_KEY || "";
  return url && key ? { url, key } : null;
}

// ── week range ──────────────────────────────────────────────────────────────

/** Monday of an ISO week as YYYY-MM-DD. */
export function weekMonday(week: IsoWeek): string {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) throw new Error(`bad week ${week}`);
  const jan4 = new Date(Date.UTC(Number(m[1]), 0, 4));
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() || 7) - 1) + (Number(m[2]) - 1) * 7);
  return monday.toISOString().slice(0, 10);
}

/** The week on his clock: Monday 00:00 to the next Monday 00:00, on the owner's clock. */
export function weekRange(week: IsoWeek): { from: string; to: string } {
  const mon = weekMonday(week);
  const next = new Date(`${mon}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 7);
  return { from: ownerIso(mon), to: ownerIso(next.toISOString().slice(0, 10)) };
}

// ── shaping Google's events ─────────────────────────────────────────────────

interface GoogleEvent {
  id?: string; iCalUID?: string; status?: string; summary?: string; location?: string; htmlLink?: string; hangoutLink?: string;
  start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string };
  organizer?: { email?: string; self?: boolean };
  attendees?: { email?: string; displayName?: string; responseStatus?: string; self?: boolean; organizer?: boolean; resource?: boolean }[];
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  eventType?: string;
}

const RESPONSES: CalendarResponse[] = ["accepted", "declined", "tentative", "needsAction"];
const asResponse = (v: unknown): CalendarResponse => (RESPONSES.includes(v as CalendarResponse) ? (v as CalendarResponse) : "needsAction");

export function shapeEvent(g: GoogleEvent, calendarId: string): CalendarEvent | null {
  if (!g.id || g.status === "cancelled") return null;
  // Working-location and out-of-office blocks aren't meetings.
  if (g.eventType && g.eventType !== "default") return null;
  // All-day entries are holidays, birthdays and out-of-office, not meetings.
  if (!g.start?.dateTime) return null;
  const allDay = false;
  const start = g.start.dateTime;
  const end = g.end?.dateTime ?? start;
  if (!start || !end) return null;
  const attendees: CalendarAttendee[] = (g.attendees ?? [])
    .filter((a) => a.email && !a.resource)
    .map((a) => ({ email: a.email!, name: a.displayName ?? null, response: asResponse(a.responseStatus), self: !!a.self, organizer: !!a.organizer }));
  const me = attendees.find((a) => a.self);
  const video = g.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri ?? g.hangoutLink ?? null;
  return {
    id: g.id,
    calendarId,
    uid: g.iCalUID || g.id,
    title: (g.summary || "").trim() || "(no title)",
    start, end, allDay,
    location: g.location?.trim() || null,
    meetUrl: video,
    htmlLink: g.htmlLink ?? null,
    organizer: g.organizer?.email ?? null,
    attendees,
    myResponse: me && !me.organizer ? me.response : null,
  };
}

const ANSWER_RANK: Record<string, number> = { accepted: 3, tentative: 2, needsAction: 1, declined: 0 };

/** One row per invite, even when it reached both calendars. The copy where he
 *  answered most firmly wins, then his work calendar's. Sorted by start. */
export function mergeEvents(events: CalendarEvent[]): CalendarEvent[] {
  const byKey = new Map<string, CalendarEvent>();
  for (const e of events) {
    // Recurring instances share an iCalUID; the start tells them apart.
    const key = `${e.uid}|${e.start}`;
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, e); continue; }
    const rank = (x: CalendarEvent) => (x.myResponse === null ? 4 : ANSWER_RANK[x.myResponse] ?? 0) * 2 + (x.calendarId === "primary" ? 1 : 0);
    if (rank(e) > rank(prev)) byKey.set(key, e);
  }
  return [...byKey.values()].sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || a.title.localeCompare(b.title));
}

// ── talking to n8n ──────────────────────────────────────────────────────────

interface ProxyRequest { method: "GET" | "POST" | "PATCH" | "DELETE"; path: string; query?: Record<string, string | number | boolean>; body?: unknown }
interface ProxyResult { status: number; data: unknown }

const isLoopbackUrl = (url: string) => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//.test(url);

async function callProxy(requests: ProxyRequest[]): Promise<ProxyResult[]> {
  const cfg = calendarEnv();
  if (!cfg) throw new Error("calendar link isn't set up");
  // Dev may look, never touch: a write would email real guests from a sandbox.
  if (DEV && requests.some((r) => r.method !== "GET")) throw new Error("dev mode: calendar changes are off (MANA_ENV=dev)");
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Mana-Key": cfg.key },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`n8n answered ${res.status}`);
  const out = (await res.json()) as { results?: ProxyResult[] };
  if (!Array.isArray(out.results) || out.results.length !== requests.length) throw new Error("n8n sent an unexpected answer");
  return out.results;
}

const eventsPath = (calendarId: string) => `/calendars/${encodeURIComponent(calendarId)}/events`;

async function fetchLive(week: IsoWeek): Promise<CalendarEvent[]> {
  const { from, to } = weekRange(week);
  const results = await callProxy(CALENDARS.map((c) => ({
    method: "GET" as const,
    path: eventsPath(c),
    query: { timeMin: from, timeMax: to, singleEvents: true, orderBy: "startTime", maxResults: 250 },
  })));
  const all: CalendarEvent[] = [];
  results.forEach((r, i) => {
    const cal = CALENDARS[i]!;
    if (r.status !== 200) throw new Error(`Google answered ${r.status} for ${cal === "primary" ? "the work calendar" : cal}`);
    for (const g of ((r.data as { items?: GoogleEvent[] })?.items ?? [])) {
      const e = shapeEvent(g, cal);
      if (e) all.push(e);
    }
  });
  return mergeEvents(all);
}

// ── the week, cached ────────────────────────────────────────────────────────

const cache = new Map<IsoWeek, CalendarWeek>();

/** His meetings for a week. Cached five minutes; `fresh` skips the cache. A
 *  failed read keeps serving the last good copy with the error attached. */
export async function calendarWeek(week: IsoWeek, opts: { fresh?: boolean } = {}): Promise<CalendarWeek> {
  const cfg = calendarEnv();
  // Dev reads the real calendar when up.sh opened its loopback tunnel; otherwise a sample week.
  if (DEV && !(cfg && isLoopbackUrl(cfg.url))) return { week, source: "sample", events: sampleWeek(week), fetchedAt: Date.now() };
  if (!cfg) return { week, source: "off", events: [], fetchedAt: Date.now() };
  const hit = cache.get(week);
  if (hit && !hit.error && !opts.fresh && Date.now() - hit.fetchedAt < CACHE_MS) return hit;
  try {
    const out: CalendarWeek = { week, source: "live", events: await fetchLive(week), fetchedAt: Date.now() };
    cache.set(week, out);
    if (cache.size > 12) cache.delete(cache.keys().next().value!);
    return out;
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error(`[calendar] ${week}: ${error}`);
    // Dev with its tunnel down: show the sample week rather than an empty card.
    if (DEV && !hit) return { week, source: "sample", events: sampleWeek(week), fetchedAt: Date.now() };
    return hit ? { ...hit, error } : { week, source: "live", events: [], error, fetchedAt: Date.now() };
  }
}

// ── dev sample ──────────────────────────────────────────────────────────────

const SAMPLE_WORK = OWNER.calendar.work ?? "owner@work.example";
const SAMPLE_PERSONAL = OWNER.calendar.personal ?? "owner@personal.example";

/** A believable week for dev: a weekly client call, a demo, an interview, a
 *  declined invite and an all-day block, placed relative to the week asked for. */
export function sampleWeek(week: IsoWeek, now = Date.now()): CalendarEvent[] {
  const mon = weekMonday(week);
  const at = (day: number, hhmm: string) => {
    const d = new Date(ownerIso(mon, hhmm));
    d.setUTCDate(d.getUTCDate() + day);
    return d.toISOString();
  };
  const me = (response: CalendarResponse, email = SAMPLE_PERSONAL): CalendarAttendee => ({ email, name: null, response, self: true, organizer: false });
  const guest = (email: string, name: string, organizer = false): CalendarAttendee => ({ email, name, response: "accepted", self: false, organizer });
  const ev = (id: string, title: string, day: number, from: string, to: string, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
    id: `sample-${id}`, calendarId: "primary", uid: `sample-${id}@mana`, title, start: at(day, from), end: at(day, to), allDay: false,
    location: null, meetUrl: "https://meet.google.com/sample", htmlLink: null, organizer: SAMPLE_WORK, attendees: [], myResponse: null, ...extra,
  });
  return mergeEvents([
    ev("weekly", `Jordan : ${OWNER.firstName} Weekly`, 0, "18:30", "19:00", { attendees: [guest("jordan@example.com", "Jordan", true), me("accepted", SAMPLE_WORK)], myResponse: "accepted", organizer: "jordan@example.com" }),
    ev("demo", "Acme demo: Northwind Logistics", 1, "15:00", "15:45", { attendees: [guest("ops@northwind.example", "Dana Ops")] }),
    ev("interview", "Interview: Senior Automation Engineer", 2, "16:00", "17:00", { calendarId: PERSONAL_CALENDAR, attendees: [guest("talent@acme.example", "Acme Talent", true), me("needsAction")], myResponse: "needsAction", organizer: "talent@acme.example" }),
    ev("consult", "MY/SG consultation: Jac", 3, "15:00", "15:30", { calendarId: PERSONAL_CALENDAR, attendees: [guest("jac@example.com", "Jac")] }),
    ev("declined", "Vendor webinar", 3, "20:00", "21:00", { attendees: [guest("events@vendor.example", "Vendor", true), me("declined")], myResponse: "declined", organizer: "events@vendor.example", meetUrl: null }),
    ev("prep", "Proposal review with Ezgi", 4, "11:00", "11:30", { attendees: [guest("ezgi@example.com", "Ezgi")] }),
    ev("review", "Weekly review", 6, "20:00", "20:30", { calendarId: PERSONAL_CALENDAR, meetUrl: null }),
    ...todaySample(week, now),
  ]);
}

/** Dev only feels real when today has meetings too: a busy day of ten, six
 *  already over, one happening now and two more later, when `now` falls inside
 *  the week asked for. */
function todaySample(week: IsoWeek, now: number): CalendarEvent[] {
  const from = Date.parse(ownerIso(weekMonday(week)));
  if (now < from || now >= from + 7 * 86_400_000) return [];
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  const make = (id: string, title: string, start: number, mins: number, who: CalendarAttendee[]): CalendarEvent => ({
    id: `sample-${id}`, calendarId: "primary", uid: `sample-${id}@mana`, title,
    start: new Date(start).toISOString(), end: new Date(start + mins * 60_000).toISOString(), allDay: false,
    location: null, meetUrl: "https://meet.google.com/sample", htmlLink: null, organizer: SAMPLE_WORK, attendees: who, myResponse: null,
  });
  const guest = (email: string, name: string): CalendarAttendee => ({ email, name, response: "accepted", self: false, organizer: false });
  const h = 3_600_000;
  return [
    make("standup", "Acme standup", hour - 10 * h, 15, [guest("oguz@example.com", "Oguz"), guest("dana@example.com", "Dana")]),
    make("retell", "Retell API review", hour - 9 * h, 45, [guest("support@retellai.example", "Retell")]),
    make("lunch", "Lunch with Jordan", hour - 7 * h, 60, [guest("jordan@example.com", "Jordan")]),
    make("hotel", "Hotel Alpenblick demo", hour - 5 * h, 30, [guest("gm@alpenblick.example", "Martin"), guest("frontdesk@alpenblick.example", "Lea")]),
    make("hiring", "Hiring: automation engineer", hour - 4 * h, 45, [guest("candidate@example.com", "Aylin")]),
    make("invest", "Investor update prep", hour - 2 * h, 30, []),
    make("now", "Globex onboarding: Retell partner", hour, 60, [guest("ops@partner.example", "Mira"), guest("cto@partner.example", "Ken")]),
    make("next", "Globex pipeline check-in", hour + 3_600_000, 45, [guest("jordan@example.com", "Jordan"), guest("ezgi@example.com", "Ezgi"), guest("yagmur@example.com", "Yağmur")]),
    make("later", `Oguz / ${OWNER.firstName} 1:1`, hour + 2 * 3_600_000, 30, [guest("oguz@example.com", "Oguz")]),
  ];
}

// ── for the chat ────────────────────────────────────────────────────────────

const KL = ZONE;
const klDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { timeZone: KL, weekday: "short", day: "numeric", month: "short" });
const klTime = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: KL, hour: "2-digit", minute: "2-digit" });
const ANSWER_TEXT: Record<CalendarResponse, string> = { accepted: "accepted", tentative: "answered maybe", needsAction: "not answered yet", declined: "declined" };

/** The chat's view of his calendar: one line per meeting, on the owner's clock. */
export function formatMeetingsForChat(events: CalendarEvent[], opts: { source: CalendarWeek["source"]; error?: string; days: number }): string {
  const head = [
    "<calendar>",
    `<!-- ${OWNER.firstName}'s meetings for the next ${opts.days} days, ${ZONE} time. Two accounts: work = ${ACCOUNT_EMAIL.work}, personal = ${ACCOUNT_EMAIL.personal}.`,
    "     Declined invites and all-day entries are left out. Each line ends with its ref (work/<id> or personal/<id>).",
    "",
    "     You can change his calendar with these markers (times are his clock, YYYY-MM-DDTHH:MM):",
    "       [[ops: cal-block account=personal start=2026-11-20T14:00 end=2026-11-20T16:00 | Deep work]]      time for himself, no guests",
    "       [[ops: cal-invite account=work start=... end=... guests=a@x.com,b@y.com meet=yes | Title]]   invites people (emails them)",
    "       [[ops: cal-move event=REF start=... end=...]]   (start alone keeps the length; title=\"...\" renames)",
    "       [[ops: cal-cancel event=REF]]                   only his own events; guests are told",
    "       [[ops: cal-answer event=REF answer=accepted|declined|tentative]]   someone else's invite",
    "",
    "     Which account: his words win. Otherwise his business, clients, demos and partners go on work;",
    "     family, personal life, job interviews and recruiters go on personal. A change to an existing event always",
    "     uses the ref's account. Blocks of time for himself default to personal (he chose this). Say which account you used.",
    "     Guests get real emails: before cal-invite, before moving or cancelling anything with guests, and before",
    "     declining, say exactly what will go out and to whom, and wait for his yes. Blocking his own time needs no",
    "     confirmation when he asked for it. Resolve \"tomorrow\", \"after lunch\" etc. against the snapshot time,",
    "     check the lines below for clashes, and mention any. Never guess an email address; ask. -->",
  ];
  if (opts.source === "sample") head.push("<!-- dev mode: this is a made-up sample week, not his real calendar -->");
  if (opts.error) head.push(`<!-- the calendar couldn't be refreshed (${opts.error}); this may be stale or incomplete -->`);
  const lines = events.map((e) => {
    const others = e.attendees.filter((a) => !a.self).map((a) => a.name || a.email);
    const bits = [
      `${klDay(e.start)} ${klTime(e.start)}–${klTime(e.end)}`,
      e.title,
      accountOf(e.calendarId) === "work" ? "on work" : "on personal (Gmail)",
      others.length ? `with ${others.slice(0, 6).join(", ")}${others.length > 6 ? ` +${others.length - 6}` : ""}` : "",
      e.myResponse && e.myResponse !== "accepted" ? `his answer: ${ANSWER_TEXT[e.myResponse]}` : "",
      e.location ? `at ${e.location}` : "",
      e.meetUrl ? "video call" : "",
      refOf(e),
    ].filter(Boolean);
    return `- ${bits.join(" · ")}`;
  });
  return [...head, ...(lines.length ? lines : ["(no meetings)"]), "</calendar>", ""].join("\n");
}

/** Meetings from now through the next `days` days, for the chat. Never slows a
 *  turn by more than `budgetMs`: past that it answers with nothing. */
export async function upcomingMeetingsBlock(days = 7, budgetMs = 2500): Promise<string> {
  const work = upcomingMeetings(days).then((u) => (u.source === "off" ? "" : formatMeetingsForChat(u.events, { source: u.source, ...(u.error ? { error: u.error } : {}), days })));
  const timeout = new Promise<string>((resolve) => setTimeout(() => resolve(""), budgetMs).unref());
  return Promise.race([work.catch(() => ""), timeout]);
}

/** ISO week of a moment, on his clock. */
function isoWeekOf(at: Date): IsoWeek {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: KL }).format(at).split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7)).padStart(2, "0")}` as IsoWeek;
}

// ── changing the calendar ───────────────────────────────────────────────────
//
// Two accounts: "work" is the owner file's calendar.work (the n8n login's own calendar),
// "personal" is calendar.personal (shared into it with write access). An
// event lives on one of them; Mana names it "work/<id>" or "personal/<id>".
// Changes to an existing event always happen on the calendar it's on. Only
// events he organises can be moved or cancelled; someone else's invite gets
// an answer instead. Guests hear about every change (sendUpdates=all).

export type CalendarAccount = "work" | "personal";
export const ACCOUNT_CALENDAR: Record<CalendarAccount, string> = { work: "primary", personal: PERSONAL_CALENDAR };
/** The owner's address on each account; the login when the owner file names none. */
export const ACCOUNT_EMAIL: Record<CalendarAccount, string> = { work: OWNER.calendar.work ?? OWNER.login, personal: OWNER.calendar.personal ?? OWNER.calendar.work ?? OWNER.login };
const HIS_EMAILS = new Set(Object.values(ACCOUNT_EMAIL));

export const accountOf = (calendarId: string): CalendarAccount => (calendarId === "primary" || calendarId === ACCOUNT_EMAIL.work ? "work" : "personal");
export const refOf = (e: Pick<CalendarEvent, "calendarId" | "id">) => `${accountOf(e.calendarId)}/${e.id}`;

export function parseRef(ref: string): { account: CalendarAccount; calendarId: string; id: string } {
  const m = /^(work|personal)\/([A-Za-z0-9_-]+)$/.exec(ref.trim());
  if (!m) throw new Error(`event should look like work/<id> or personal/<id>, not "${ref}"`);
  const account = m[1] as CalendarAccount;
  return { account, calendarId: ACCOUNT_CALENDAR[account], id: m[2]! };
}

export function parseAccount(v: unknown): CalendarAccount {
  if (v === "work" || v === "personal") return v;
  throw new Error(`account should be work (${ACCOUNT_EMAIL.work}) or personal (${ACCOUNT_EMAIL.personal}), not "${String(v)}"`);
}

/** "2026-11-20T14:00" is the owner's clock; a full ISO time keeps its own offset. */
export function toInstant(v: unknown, what: string): string {
  const s = String(v ?? "").trim();
  const local = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) ? ownerIso(s.slice(0, 10), s.slice(11)) : s;
  const t = Date.parse(local);
  if (!s || Number.isNaN(t)) throw new Error(`${what} should be a time like 2026-11-20T14:00 (${ZONE}), not "${s}"`);
  return new Date(t).toISOString();
}

function checkSpan(start: string, end: string): void {
  const ms = Date.parse(end) - Date.parse(start);
  if (ms <= 0) throw new Error("end must be after start");
  if (ms > 12 * 3_600_000) throw new Error("that's longer than 12 hours; split it or make it all-day in Google");
}

const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
export function parseGuests(v: unknown): string[] {
  const list = (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => String(x).trim()).filter(Boolean);
  for (const g of list) if (!EMAIL.test(g)) throw new Error(`"${g}" isn't an email address`);
  return [...new Set(list)].slice(0, 30);
}

export interface NewEvent { account: CalendarAccount; title: string; start: string; end: string; guests?: string[]; meet?: boolean; notes?: string }

/** Google's body for a new event. Mana marks its own events so it can find them later. */
export function newEventBody(e: NewEvent): Record<string, unknown> {
  const body: Record<string, unknown> = {
    summary: e.title,
    start: { dateTime: e.start, timeZone: ZONE },
    end: { dateTime: e.end, timeZone: ZONE },
    extendedProperties: { private: { mana: "1" } },
  };
  if (e.notes) body.description = e.notes;
  if (e.guests?.length) body.attendees = e.guests.map((email) => ({ email }));
  if (e.meet) body.conferenceData = { createRequest: { requestId: `mana-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, conferenceSolutionKey: { type: "hangoutsMeet" } } };
  return body;
}

function googleError(r: ProxyResult, doing: string): Error {
  const msg = (r.data as { error?: { message?: string } } | null)?.error?.message;
  return new Error(`Google refused to ${doing} (${r.status}${msg ? `: ${msg}` : ""})`);
}

async function one(req: ProxyRequest, doing: string, ok: number[] = [200]): Promise<ProxyResult> {
  const [r] = await callProxy([req]);
  if (!r || !ok.includes(r.status)) throw googleError(r ?? { status: 0, data: null }, doing);
  return r;
}

async function getRaw(ref: ReturnType<typeof parseRef>): Promise<GoogleEvent> {
  return (await one({ method: "GET", path: `${eventsPath(ref.calendarId)}/${ref.id}` }, "find that event")).data as GoogleEvent;
}

const isHis = (g: GoogleEvent) => !g.organizer?.email || HIS_EMAILS.has(g.organizer.email) || !!g.organizer.self;

export async function createEvent(input: NewEvent): Promise<CalendarEvent> {
  const title = input.title.trim();
  if (!title) throw new Error("the event needs a title");
  const start = toInstant(input.start, "start"), end = toInstant(input.end, "end");
  checkSpan(start, end);
  const guests = parseGuests(input.guests ?? []);
  const cal = ACCOUNT_CALENDAR[input.account];
  const r = await one({
    method: "POST", path: eventsPath(cal),
    query: { sendUpdates: guests.length ? "all" : "none", ...(input.meet ? { conferenceDataVersion: 1 } : {}) },
    body: newEventBody({ ...input, title, start, end, guests }),
  }, "create the event");
  cache.clear();
  return shapeEvent(r.data as GoogleEvent, cal)!;
}

export async function updateEvent(refText: string, change: { start?: string; end?: string; title?: string }): Promise<CalendarEvent> {
  const ref = parseRef(refText);
  const g = await getRaw(ref);
  if (!isHis(g)) throw new Error(`that's ${g.organizer?.email ?? "someone else"}'s invite; only they can move it. Answer it instead, or ask them for a new time.`);
  const patch: Record<string, unknown> = {};
  if (change.title?.trim()) patch.summary = change.title.trim();
  if (change.start || change.end) {
    const oldStart = g.start?.dateTime, oldEnd = g.end?.dateTime;
    if (!oldStart || !oldEnd) throw new Error("all-day entries can't be moved from Mana");
    const start = change.start ? toInstant(change.start, "start") : null;
    // Moving only the start keeps the length.
    const end = change.end ? toInstant(change.end, "end") : start ? new Date(Date.parse(start) + Date.parse(oldEnd) - Date.parse(oldStart)).toISOString() : null;
    const s = start ?? new Date(Date.parse(oldStart)).toISOString(), e = end ?? new Date(Date.parse(oldEnd)).toISOString();
    checkSpan(s, e);
    patch.start = { dateTime: s, timeZone: ZONE };
    patch.end = { dateTime: e, timeZone: ZONE };
  }
  if (!Object.keys(patch).length) throw new Error("nothing to change: give a new start, end or title");
  const r = await one({ method: "PATCH", path: `${eventsPath(ref.calendarId)}/${ref.id}`, query: { sendUpdates: "all" }, body: patch }, "change the event");
  cache.clear();
  return shapeEvent(r.data as GoogleEvent, ref.calendarId)!;
}

export async function cancelEvent(refText: string): Promise<{ title: string }> {
  const ref = parseRef(refText);
  const g = await getRaw(ref);
  if (!isHis(g)) throw new Error(`that's ${g.organizer?.email ?? "someone else"}'s invite; decline it instead of cancelling.`);
  await one({ method: "DELETE", path: `${eventsPath(ref.calendarId)}/${ref.id}`, query: { sendUpdates: "all" } }, "cancel the event", [200, 204, 410]);
  cache.clear();
  return { title: g.summary || "(no title)" };
}

export async function answerInvite(refText: string, answer: unknown): Promise<CalendarEvent> {
  if (answer !== "accepted" && answer !== "declined" && answer !== "tentative") throw new Error("answer should be accepted, declined or tentative");
  const ref = parseRef(refText);
  const g = await getRaw(ref);
  const me = ACCOUNT_EMAIL[ref.account];
  const attendees = g.attendees ?? [];
  const mine = attendees.find((a) => a.self || a.email === me);
  if (!mine) throw new Error("he isn't a guest on that event, so there's nothing to answer");
  if (mine.organizer) throw new Error("he organises that one; there's no invite to answer");
  mine.responseStatus = answer;
  const r = await one({ method: "PATCH", path: `${eventsPath(ref.calendarId)}/${ref.id}`, query: { sendUpdates: "all" }, body: { attendees } }, "answer the invite");
  cache.clear();
  return shapeEvent(r.data as GoogleEvent, ref.calendarId)!;
}

/** Upcoming meetings as data (for tools): now through `days` days, with refs. */
export async function upcomingMeetings(days = 7): Promise<{ source: CalendarWeek["source"]; error?: string; events: (CalendarEvent & { ref: string; account: CalendarAccount })[] }> {
  const now = Date.now(), until = now + days * 86_400_000;
  const weeks: IsoWeek[] = [];
  for (let d = 0; d <= days; d += 7) weeks.push(isoWeekOf(new Date(now + d * 86_400_000)));
  weeks.push(isoWeekOf(new Date(until)));
  const got = await Promise.all([...new Set(weeks)].map((w) => calendarWeek(w)));
  const error = got.find((g) => g.error)?.error;
  const events = mergeEvents(got.flatMap((g) => g.events))
    .filter((e) => e.myResponse !== "declined" && Date.parse(e.end) > now && Date.parse(e.start) < until)
    .map((e) => ({ ...e, ref: refOf(e), account: accountOf(e.calendarId) }));
  return { source: got[0]?.source ?? "off", ...(error ? { error } : {}), events };
}
