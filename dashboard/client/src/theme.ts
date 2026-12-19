// Appearance: light / dark / auto, where "auto" follows the sun at the user's
// location. We never ask for geolocation — we map the browser's IANA timezone
// (Intl) to approximate coordinates and run a standard sunrise/sunset calc.
// Ported from the educationstate-timeoff app; adapted to Mana's `data-theme`
// attribute (rather than a `.dark` class) and its cockpit.theme storage key.

export type ThemeMode = "light" | "dark" | "auto";

export const MODE_KEY = "cockpit.theme"; // "auto" | "light" | "dark"
export const RESOLVED_KEY = "cockpit.theme.dark"; // "1" | "0", cached for no-flash paint

export function isThemeMode(v: unknown): v is ThemeMode {
  return v === "light" || v === "dark" || v === "auto";
}

export function readMode(): ThemeMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return isThemeMode(v) ? v : "auto";
  } catch {
    return "auto";
  }
}

// ── Sunrise / sunset (NOAA algorithm, adapted from SunCalc — public domain) ──
const rad = Math.PI / 180;
const dayMs = 86_400_000;
const J1970 = 2440588;
const J2000 = 2451545;
const e = rad * 23.4397; // obliquity of the ecliptic
const J0 = 0.0009;
const H0 = -0.833 * rad; // sun's angular radius + atmospheric refraction

const toJulian = (d: Date) => d.valueOf() / dayMs - 0.5 + J1970;
const fromJulian = (j: number) => new Date((j + 0.5 - J1970) * dayMs);
const toDays = (d: Date) => toJulian(d) - J2000;

const solarMeanAnomaly = (d: number) => rad * (357.5291 + 0.98560028 * d);
function eclipticLongitude(M: number) {
  const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  return M + C + rad * 102.9372 + Math.PI;
}
const declination = (l: number) => Math.asin(Math.sin(l) * Math.sin(e));
const solarTransitJ = (ds: number, M: number, L: number) =>
  J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
const hourAngle = (h: number, phi: number, dec: number) =>
  Math.acos((Math.sin(h) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec)));

export function sunTimes(date: Date, lat: number, lng: number): { sunrise: Date; sunset: Date } | null {
  const lw = rad * -lng;
  const phi = rad * lat;
  const d = toDays(date);
  const n = Math.round(d - J0 - lw / (2 * Math.PI));
  const ds = J0 + (0 + lw) / (2 * Math.PI) + n;
  const M = solarMeanAnomaly(ds);
  const L = eclipticLongitude(M);
  const dec = declination(L);
  const Jnoon = solarTransitJ(ds, M, L);
  const w0 = hourAngle(H0, phi, dec);
  if (Number.isNaN(w0)) return null; // polar day or night
  const Jset = solarTransitJ(J0 + (w0 + lw) / (2 * Math.PI) + n, M, L);
  const Jrise = Jnoon - (Jset - Jnoon);
  return { sunrise: fromJulian(Jrise), sunset: fromJulian(Jset) };
}

// ── Where are we? Resolve coords from the IANA timezone ──────────────────────
export function currentTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

export function coordsForTimezone(tz: string): { lat: number; lng: number } {
  const hit = TZ_COORDS[tz];
  if (hit) return { lat: hit[0], lng: hit[1] };
  // Fallback: derive longitude from the UTC offset (15°/hr), temperate latitude.
  let lng = 0;
  try {
    lng = -new Date().getTimezoneOffset() / 4;
  } catch {
    lng = 0;
  }
  return { lat: 40, lng };
}

function prefersDark(): boolean {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

export function resolveDark(mode: ThemeMode, now: Date = new Date()): boolean {
  if (mode === "dark") return true;
  if (mode === "light") return false;
  const { lat, lng } = coordsForTimezone(currentTimezone());
  const today = sunTimes(now, lat, lng);
  if (!today) return prefersDark(); // polar day/night
  return now < today.sunrise || now >= today.sunset;
}

// The next moment "auto" flips value, so callers can set one precise timer.
export function nextAutoFlip(now: Date = new Date()): Date | null {
  const { lat, lng } = coordsForTimezone(currentTimezone());
  const today = sunTimes(now, lat, lng);
  if (!today) return null;
  if (now < today.sunrise) return today.sunrise;
  if (now < today.sunset) return today.sunset;
  const tomorrow = sunTimes(new Date(now.getTime() + dayMs), lat, lng);
  return tomorrow ? tomorrow.sunrise : null;
}

// IANA timezone -> [lat, lng]. Representative coords (≈ zone.tab anchor city).
const TZ_COORDS: Record<string, [number, number]> = {
  "Asia/Kuala_Lumpur": [3.14, 101.69],
  "Europe/Dublin": [53.33, -6.25],
  "Europe/Istanbul": [41.01, 28.96],
  "Europe/Vienna": [48.21, 16.37],
  "Europe/London": [51.51, -0.13],
  "Europe/Lisbon": [38.72, -9.14],
  "Europe/Madrid": [40.42, -3.7],
  "Europe/Paris": [48.85, 2.35],
  "Europe/Berlin": [52.52, 13.41],
  "Europe/Rome": [41.9, 12.5],
  "Europe/Athens": [37.98, 23.73],
  "Europe/Moscow": [55.76, 37.62],
  "America/New_York": [40.71, -74.01],
  "America/Chicago": [41.88, -87.63],
  "America/Denver": [39.74, -104.99],
  "America/Los_Angeles": [34.05, -118.24],
  "America/Sao_Paulo": [-23.55, -46.63],
  "Africa/Cairo": [30.04, 31.24],
  "Asia/Jerusalem": [31.78, 35.22],
  "Asia/Dubai": [25.2, 55.27],
  "Asia/Karachi": [24.86, 67.0],
  "Asia/Kolkata": [22.57, 88.36],
  "Asia/Bangkok": [13.76, 100.5],
  "Asia/Jakarta": [-6.21, 106.85],
  "Asia/Singapore": [1.35, 103.82],
  "Asia/Hong_Kong": [22.32, 114.17],
  "Asia/Shanghai": [31.23, 121.47],
  "Asia/Tokyo": [35.68, 139.69],
  "Australia/Sydney": [-33.87, 151.21],
  "Pacific/Auckland": [-36.85, 174.76],
};
