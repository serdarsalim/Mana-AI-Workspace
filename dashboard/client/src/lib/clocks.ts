// The cities whose time the desktop's top bar shows, and how a time reads there. Kept in Mana's settings, so they follow
// the person to every computer.

export const CLOCKS_SETTING = "cockpit.clocks";

const known = (zone: string): boolean => { try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; } };

/** The saved zones, in order. Anything that isn't a zone is left out. */
export function parseClocks(raw: string | undefined): string[] {
  let v: unknown;
  try { v = JSON.parse(raw || "[]"); } catch { return []; }
  return Array.isArray(v) ? [...new Set(v.filter((z): z is string => typeof z === "string" && !!z && known(z)))] : [];
}

/** "Europe/Dublin" is Dublin, "America/Argentina/Buenos_Aires" is Buenos Aires. */
export const cityOf = (zone: string): string => zone.split("/").at(-1)!.replaceAll("_", " ");

/** 05:02, on a 24-hour clock as a second time zone is read. */
export const timeIn = (zone: string, at: Date): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" }).format(at);

/** Whether it's another day there: "yesterday", "tomorrow", or nothing. */
export function dayIn(zone: string, at: Date, here?: string): "" | "yesterday" | "tomorrow" {
  const day = (timeZone?: string): string => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  const there = day(zone), mine = day(here);
  return there === mine ? "" : there < mine ? "yesterday" : "tomorrow";
}

/** Zones matching what's typed, by city first, then by region. */
export function findZones(query: string, zones: readonly string[], limit = 6): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const city = zones.filter((z) => cityOf(z).toLowerCase().startsWith(q));
  return [...city, ...zones.filter((z) => !city.includes(z) && z.toLowerCase().replaceAll("_", " ").includes(q))].slice(0, limit);
}
