// What Circles makes of a person's dates: how often he wants to be in touch, how often they normally are, when they last
// were, and who to reach out to now. Pure and dependency-free, so the server (Mana's snapshot), the page (via @shared)
// and the website's demo say the same thing.

export interface Contact {
  rhythm_days?: number | null; // null: his circle's default; 0: he wants none
  usual_days?: number | null; // how often they normally are in touch (usualGap)
  last_talked_at: number | null; // unix seconds
  last_met_at: number | null;
  next_meet_date: string | null; // yyyy-mm-dd
}

export const RHYTHMS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 7, label: "Every week" },
  { days: 14, label: "Every 2 weeks" },
  { days: 30, label: "Every month" },
  { days: 90, label: "Every 3 months" },
  { days: 180, label: "Twice a year" },
  { days: 0, label: "No rhythm" },
];

// A person he hasn't set a rhythm for follows their circle. Circles not named here (Work, New, the ones he follows)
// have none, so nobody there is ever called overdue on Mana's own idea.
const CIRCLE_RHYTHM: Readonly<Record<string, number>> = { family: 30, friends: 90 };

/** How often he wants to be in touch, in days; 0 for no rhythm. circles: the names of the person's circles. */
export function rhythmOf(p: Pick<Contact, "rhythm_days">, circles: readonly string[]): number {
  if (p.rhythm_days != null) return p.rhythm_days;
  const own = circles.map((c) => CIRCLE_RHYTHM[c.trim().toLowerCase()]).filter((d): d is number => d !== undefined);
  return own.length ? Math.min(...own) : 0;
}

export function rhythmLabel(days: number): string {
  return RHYTHMS.find((r) => r.days === days)?.label ?? `Every ${days} days`;
}

/** The last time they talked or met, or null when Mana doesn't know. */
export function lastContact(p: Pick<Contact, "last_talked_at" | "last_met_at">): number | null {
  return Math.max(p.last_talked_at ?? 0, p.last_met_at ?? 0) || null;
}

/** Somebody he only follows (a scholar, a writer): there's no keeping in touch with them. */
export function followsOnly(circles: readonly string[]): boolean {
  return circles.length > 0 && circles.every((c) => c.trim().toLowerCase() === "following");
}

const dayNumber = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/** How often two people normally are in touch, in days: the middle one of the quiet stretches in the year before their
 *  last contact. Days close together are one conversation, so only a break of more than 3 days is a stretch. Fewer than 3
 *  of those say nothing (null), except between people who hardly ever break off. days: yyyy-mm-dd, each once, oldest first. */
export function usualGap(days: readonly string[]): number | null {
  const all = days.map(dayNumber);
  const year = all.filter((d) => d >= all.at(-1)! - 365);
  const quiet = year.slice(1).map((d, i) => d - year[i]!).filter((gap) => gap > 3).sort((a, b) => a - b);
  if (quiet.length < 3) return year.length >= 30 ? 3 : null;
  const mid = quiet.length >> 1;
  return Math.round(quiet.length % 2 ? quiet[mid]! : (quiet[mid - 1]! + quiet[mid]!) / 2);
}

/** On how many days of each of the last 12 months they were in touch, this month last. days, today: yyyy-mm-dd. */
export function byMonth(days: readonly string[], today: string): Array<{ month: string; days: number }> {
  const [y, m] = today.split("-").map(Number) as [number, number];
  return Array.from({ length: 12 }, (_, i) => {
    const month = new Date(Date.UTC(y, m - 12 + i, 1)).toISOString().slice(0, 7);
    return { month, days: days.filter((d) => d.startsWith(month)).length };
  });
}

// Gone quiet: this many times longer than normal for the two of them, and never in less than 3 weeks, which can be a
// holiday. (why: docs/decisions/0099-circles-opens-with-who-to-reach-out-to.md)
const QUIET = { times: 3, least: 21 };

/** After how many days without contact it's time, and why: the rhythm he wants, or sooner when they normally are in
 *  touch much more often than that. A rhythm he set for somebody himself is kept as it is. Null for no rhythm. */
export function dueAfter(p: Pick<Contact, "rhythm_days" | "usual_days">, circles: readonly string[]): { days: number; why: "rhythm" | "usual" } | null {
  const rhythm = rhythmOf(p, circles);
  if (!rhythm) return null;
  const quiet = p.rhythm_days == null && p.usual_days ? Math.max(QUIET.least, QUIET.times * p.usual_days) : rhythm;
  return quiet < rhythm ? { days: quiet, why: "usual" } : { days: rhythm, why: "rhythm" };
}

/** How far past that they are: 1 is just due, 2 is twice as long. 0 when it isn't due, when a catch-up is planned, or
 *  when Mana doesn't know the last time (not knowing is no reason to nag). today: yyyy-mm-dd. */
export function overdueBy(p: Contact, circles: readonly string[], nowSec: number, today: string): number {
  const due = dueAfter(p, circles);
  const last = lastContact(p);
  if (!due || !last || followsOnly(circles) || (p.next_meet_date && p.next_meet_date >= today)) return 0;
  const times = (nowSec - last) / 86400 / due.days;
  return times >= 1 ? times : 0;
}

/** Why he'd reach out to somebody now: the day he planned to catch up has come and they haven't been in touch since, or
 *  it has been too long (by: overdueBy). */
export type Reason = { why: "planned"; day: string } | { why: "rhythm" | "usual"; by: number };

/** Who to reach out to now, the most pressing first: what he planned, then who it has been too long with by the most.
 *  dayOf: the day (yyyy-mm-dd) a moment falls on where he is. */
export function reachOut<P extends Contact>(people: readonly P[], circlesOf: (p: P) => readonly string[], nowSec: number, dayOf: (sec: number) => string): Array<{ p: P; reason: Reason }> {
  const today = dayOf(nowSec);
  const out = people.flatMap((p): Array<{ p: P; reason: Reason }> => {
    const circles = circlesOf(p);
    const last = lastContact(p);
    const planned = p.next_meet_date;
    if (planned && planned <= today && !(last && dayOf(last) >= planned) && !followsOnly(circles)) return [{ p, reason: { why: "planned", day: planned } }];
    const by = overdueBy(p, circles, nowSec, today);
    return by ? [{ p, reason: { why: dueAfter(p, circles)!.why, by } }] : [];
  });
  // A planned day comes before anything else, the oldest first: day numbers less a million are below every -by.
  const place = (r: Reason): number => (r.why === "planned" ? dayNumber(r.day) - 1e6 : -r.by);
  return out.sort((a, b) => place(a.reason) - place(b.reason));
}
