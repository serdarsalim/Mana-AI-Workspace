// The owner's timezone, from /api/me (the server reads it from the owner file).
// Chat timestamps are read in it, so they show the owner's clock wherever the
// browser is, and so does Publisher's week. Until /api/me answers, the
// browser's own zone.
import { setWeekZone } from "@shared/lib/publisher-week";

let zone: string | undefined;
setWeekZone(Intl.DateTimeFormat().resolvedOptions().timeZone);

export const ownerTimeZone = (): string | undefined => zone;

export function setOwnerTimeZone(tz: unknown): void {
  if (typeof tz !== "string" || !tz) return;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    zone = tz;
    setWeekZone(tz);
  } catch {
    // An unknown zone keeps the browser's.
  }
}
