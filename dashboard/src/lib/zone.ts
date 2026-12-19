// Clock arithmetic in a named time zone (an IANA name such as Europe/Vienna),
// daylight saving included. Pure and dependency-free, so the server and the
// cockpit (via @shared) read days and weeks the same way.

const DAY = 86400;
const fmts = new Map<string, Intl.DateTimeFormat>();
function fmt(zone: string): Intl.DateTimeFormat {
  let f = fmts.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    fmts.set(zone, f);
  }
  return f;
}

/** The wall clock in `zone` at unix second `sec`. */
export function wallClock(sec: number, zone: string): { y: number; m: number; d: number; h: number; mi: number; s: number } {
  const p: Record<string, number> = {};
  for (const part of fmt(zone).formatToParts(new Date(sec * 1000))) if (part.type !== "literal") p[part.type] = Number(part.value);
  return { y: p.year!, m: p.month!, d: p.day!, h: p.hour! % 24, mi: p.minute!, s: p.second! };
}

/** Seconds `zone` is ahead of UTC at unix second `sec` (Asia/Singapore: 28800). */
export function offsetSec(sec: number, zone: string): number {
  const w = wallClock(Math.floor(sec), zone);
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) / 1000 - Math.floor(sec);
}

/** The unix second when the wall clock in `zone` shows y-m-d h:mi (m is 1-12; days may overflow). */
export function zonedToSec(y: number, m: number, d: number, h: number, mi: number, zone: string): number {
  const asUtc = Date.UTC(y, m - 1, d, h, mi) / 1000;
  let sec = asUtc - offsetSec(asUtc, zone);
  sec = asUtc - offsetSec(sec, zone); // second pass settles a daylight-saving edge
  return sec;
}

/** YYYY-MM-DD on the wall clock in `zone`. */
export function localYmd(sec: number, zone: string): string {
  const w = wallClock(sec, zone);
  return `${w.y}-${String(w.m).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
}

/** Midnight starting that wall-clock day in `zone`, as unix seconds. */
export function dayStart(ymd: string, zone: string): number {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  return zonedToSec(y, m, d, 0, 0, zone);
}

/** ISO weekday in `zone`: 1 = Monday … 7 = Sunday. */
export function isoWeekday(sec: number, zone: string): number {
  const w = wallClock(sec, zone);
  return new Date(Date.UTC(w.y, w.m - 1, w.d)).getUTCDay() || 7;
}

/** Monday 00:00 in `zone` of the ISO week holding `sec`. */
export function isoWeekStart(sec: number, zone: string): number {
  const w = wallClock(sec, zone);
  return zonedToSec(w.y, w.m, w.d - (isoWeekday(sec, zone) - 1), 0, 0, zone);
}

/** ISO week name (2026-W51) of the wall-clock day in `zone`. */
export function isoWeekName(sec: number, zone: string): string {
  const w = wallClock(sec, zone);
  const d = new Date(Date.UTC(w.y, w.m - 1, w.d));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const y = d.getUTCFullYear();
  return `${y}-W${String(Math.ceil(((d.getTime() - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7)).padStart(2, "0")}`;
}

/** "+08:00" style offset of `zone` at unix second `sec`. */
export function offsetLabel(sec: number, zone: string): string {
  const o = offsetSec(sec, zone), a = Math.abs(o);
  return `${o < 0 ? "-" : "+"}${String(Math.floor(a / 3600)).padStart(2, "0")}:${String(Math.floor((a % 3600) / 60)).padStart(2, "0")}`;
}

