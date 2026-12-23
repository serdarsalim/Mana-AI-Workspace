// ISO weeks (Monday to Sunday, "2026-W52") and the dates in them, for the Goals
// page. currentIsoWeek/shiftIsoWeek match the server's isoWeek() so the
// round-trip is stable.

import type { IsoWeek } from "@shared/types";

const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export const MONTHS_FULL = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

export const DAY_HEADERS = ["M", "T", "W", "T", "F", "S", "S"] as const;

/** The ISO week a UTC date falls in. */
function isoWeekOf(date: Date): IsoWeek {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  utc.setUTCDate(utc.getUTCDate() + 4 - (utc.getUTCDay() || 7));
  const yearStart = Date.UTC(utc.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((utc.getTime() - yearStart) / DAY + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, "0")}` as IsoWeek;
}

export function currentIsoWeek(): IsoWeek {
  const d = new Date();
  return isoWeekOf(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())));
}

/** A week's Monday, at midnight UTC. */
export function mondayOfIsoWeek(week: IsoWeek): Date | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m || !m[1] || !m[2]) return null;
  // Monday of ISO week 1 is the Monday on or before Jan 4.
  const jan4 = new Date(Date.UTC(Number(m[1]), 0, 4));
  return new Date(jan4.getTime() + ((Number(m[2]) - 1) * 7 - ((jan4.getUTCDay() || 7) - 1)) * DAY);
}

export function shiftIsoWeek(week: IsoWeek, delta: number): IsoWeek {
  const monday = mondayOfIsoWeek(week);
  return monday ? isoWeekOf(new Date(monday.getTime() + delta * 7 * DAY)) : week;
}

/** "Dec 21–27", or "Dec 28 – Jan 3" across two months. */
export function formatWeekLabel(week: IsoWeek): string {
  const start = mondayOfIsoWeek(week);
  if (!start) return week;
  const end = new Date(start.getTime() + 6 * DAY);
  const from = `${MONTHS[start.getUTCMonth()]} ${start.getUTCDate()}`;
  return start.getUTCMonth() === end.getUTCMonth()
    ? `${from}–${end.getUTCDate()}`
    : `${from} – ${MONTHS[end.getUTCMonth()]} ${end.getUTCDate()}`;
}

export interface WeekRow { week: IsoWeek; days: Date[] }

export function weekRow(monday: Date): WeekRow {
  return { week: isoWeekOf(monday), days: Array.from({ length: 7 }, (_, i) => new Date(monday.getTime() + i * DAY)) };
}

/** The weeks a month touches, the first and last with a neighbour's days in them. */
export function buildMonthRows(year: number, month: number): WeekRow[] {
  const first = new Date(Date.UTC(year, month, 1));
  const last = Date.UTC(year, month + 1, 0);
  const rows: WeekRow[] = [];
  for (let monday = first.getTime() - ((first.getUTCDay() || 7) - 1) * DAY; monday <= last; monday += 7 * DAY) rows.push(weekRow(new Date(monday)));
  return rows;
}
