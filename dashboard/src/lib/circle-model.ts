// What Circles makes of a person's dates: how often he wants to be in touch, when they last were, and whether it has
// been a while. Pure and dependency-free, so the server (Mana's snapshot), the page (via @shared) and the website's
// demo say the same thing.

export interface Contact {
  rhythm_days?: number | null; // null: his circle's default; 0: he wants none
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

/** How far past the rhythm they are: 1 is just due, 2 is twice as long as he wants. 0 when it isn't due, when a
 *  catch-up is planned, or when Mana doesn't know the last time (not knowing is no reason to nag). today: yyyy-mm-dd. */
export function overdueBy(p: Contact, circles: readonly string[], nowSec: number, today: string): number {
  const rhythm = rhythmOf(p, circles);
  const last = lastContact(p);
  if (!rhythm || !last || followsOnly(circles) || (p.next_meet_date && p.next_meet_date >= today)) return 0;
  const times = (nowSec - last) / 86400 / rhythm;
  return times >= 1 ? times : 0;
}
