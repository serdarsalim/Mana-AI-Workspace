// Publisher's week: the ISO week on the owner's clock, Monday 00:00 in the
// owner's time zone, the same week weekly_review and the rest of Mana use.
// Pure, so the server (insights) and the cockpit (the This week view, via
// @shared) agree. Each side sets the zone once: the server from the owner
// file, the cockpit from /api/me.
import { isoWeekStart, isoWeekday, wallClock, zonedToSec } from "./zone";

let zone = "UTC";

/** The owner's time zone, which every week and slot here is read in. */
export function setWeekZone(z: string): void { zone = z; }

/** Monday 00:00 on the owner's clock of the ISO week holding `nowSec`, as unix seconds. */
export function ownerWeekStart(nowSec: number): number {
  return isoWeekStart(nowSec, zone);
}

/** `hour`:00 on the owner's clock, `day` days (1 = Monday) into the week starting `start`. */
function slotAt(start: number, day: number, hour: number): number {
  const w = wallClock(start, zone);
  return zonedToSec(w.y, w.m, w.d + day - 1, hour, 0, zone);
}

// ── Slots: the This week home and the editor's default schedule time ──────

const SLOT_HOUR = 9; // 09:00 on the owner's clock

// Default posting days for a weekly target (ISO weekday, 1 = Monday):
// Tuesday to Thursday first and spread out; bigger targets widen to Monday,
// Friday, then the weekend.
const DEFAULT_DAYS: Record<number, number[]> = {
  1: [3], 2: [2, 4], 3: [2, 3, 4], 4: [1, 2, 3, 4], 5: [1, 2, 3, 4, 5], 6: [1, 2, 3, 4, 5, 6], 7: [1, 2, 3, 4, 5, 6, 7],
};
const FALLBACK_DAYS = [2, 3, 4, 1, 5, 6, 7]; // when a default day is taken or past

export function defaultSlotDays(target: number): number[] {
  return DEFAULT_DAYS[Math.max(1, Math.min(7, Math.round(target)))]!;
}

/** Weekday of a time on the owner's clock: 1 = Monday … 7 = Sunday. */
export function ownerWeekday(sec: number): number {
  return isoWeekday(sec, zone);
}

export interface WeekDraft { id: number; vertical_id: number | null; status: string; scheduled_at: number | null; posted_at: number | null }
export type Slot =
  | { kind: "posted"; at: number; draftId: number }
  | { kind: "scheduled"; at: number; draftId: number }
  | { kind: "open"; at: number | null }; // at: the suggested time; null when no day is left this week

/**
 * One topic's week: what it posted and has scheduled, then open slots up to
 * its target, each with a suggested time: the default days at 09:00 on the owner's clock that
 * are still ahead and not a day the topic already posts on, then any other
 * day left. `taken` holds times other topics already use; a suggestion moves
 * three hours past them, so one profile never posts twice in the same minute.
 */
export function weekSlots(topic: { id: number; posts_per_week: number }, drafts: WeekDraft[], nowSec: number, taken: number[] = []): Slot[] {
  const start = ownerWeekStart(nowSec);
  const end = slotAt(start, 8, 0);
  const inWeek = (t: number | null): t is number => t != null && t >= start && t < end;
  const mine = drafts.filter((d) => d.vertical_id === topic.id);
  const filled: Slot[] = [
    ...mine.filter((d) => d.status === "posted" && inWeek(d.posted_at)).map((d) => ({ kind: "posted" as const, at: d.posted_at!, draftId: d.id })),
    ...mine.filter((d) => (d.status === "approved" || d.status === "posting") && inWeek(d.scheduled_at)).map((d) => ({ kind: "scheduled" as const, at: d.scheduled_at!, draftId: d.id })),
  ];
  const open = Math.max(0, topic.posts_per_week - filled.length);
  const usedDays = new Set(filled.map((s) => ownerWeekday(s.at!)));
  const busy = new Set([...taken, ...filled.map((s) => s.at!)]);
  const suggested: number[] = [];
  const tryDay = (day: number) => {
    if (suggested.length >= open || usedDays.has(day)) return;
    for (const hour of [SLOT_HOUR, SLOT_HOUR + 3, SLOT_HOUR + 6]) {
      const at = slotAt(start, day, hour);
      if (at <= nowSec + 15 * 60 || busy.has(at)) continue; // gone, or another topic's post
      suggested.push(at);
      usedDays.add(day);
      busy.add(at);
      return;
    }
  };
  for (const day of defaultSlotDays(topic.posts_per_week)) tryDay(day);
  for (const day of FALLBACK_DAYS) tryDay(day);
  suggested.sort((a, b) => a - b);
  const openSlots: Slot[] = Array.from({ length: open }, (_, i) => ({ kind: "open" as const, at: suggested[i] ?? null }));
  return [...filled, ...openSlots].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
}

/** Where "Schedule" starts: the topic's next open slot this week, else its
 * first one next week (Tuesday 09:00 when the target leaves none). */
export function nextFreeSlot(topic: { id: number; posts_per_week: number }, drafts: WeekDraft[], nowSec: number, taken: number[] = []): number {
  const thisWeek = weekSlots(topic, drafts, nowSec, taken).find((s) => s.kind === "open" && s.at != null);
  if (thisWeek?.at) return thisWeek.at;
  const nextStart = slotAt(ownerWeekStart(nowSec), 8, 0);
  const nextWeek = weekSlots(topic, drafts, nextStart, taken).find((s) => s.kind === "open" && s.at != null);
  return nextWeek?.at ?? slotAt(nextStart, 2, SLOT_HOUR);
}
