// The Tools screen's background: what can be saved, and how the server (lib/tools-background.ts) and the page
// (the client's lib/tools-background.ts) read it. No imports, so both sides load this one file.

export type BackgroundTheme = "light" | "dark";
export const BACKGROUND_THEMES: readonly BackgroundTheme[] = ["light", "dark"];

/** One setting per theme: "default" (the picture Mana comes with), "stars", "photo:<id>" (one of GALLERY), a colour
 *  (#rrggbb), or a picture in Mana's uploads. */
export const BACKGROUND_KEYS: Readonly<Record<BackgroundTheme, string>> = {
  light: "cockpit.tools_background.light",
  dark: "cockpit.tools_background.dark",
};
/** How soft a photo is, per theme: "0" (sharp) to "100". */
export const BLUR_KEYS: Readonly<Record<BackgroundTheme, string>> = {
  light: "cockpit.tools_background.light_blur",
  dark: "cockpit.tools_background.dark_blur",
};
/** What the server made of the chosen pictures: { "<the saved value>": BackgroundPicture }. Only the server writes it. */
export const BACKGROUND_PICTURES_KEY = "cockpit.tools_background.pictures";

export interface BackgroundPicture {
  /** Up to 2560px on its long side. */
  large: string;
  /** The middle of it, for a phone held upright. */
  small: string;
  /** Its average colour, there before the picture has loaded. */
  color: string;
}

// ── The photos Mana offers ───────────────────────────────────────────────────

/** A photo from Pexels (free to use, no credit needed). The browser gets it from Pexels itself, whose servers are near
 *  everybody and which it asks once a year: the file never crosses the line to Mana's own server. */
export interface GalleryPhoto {
  id: string;
  name: string;
  /** Its number on Pexels: https://www.pexels.com/photo/<number>/ */
  pexels: number;
  /** Its average colour, there before the photo has loaded. */
  color: string;
  /** Full of fine detail, so it's too heavy at 2560px. */
  detailed?: true;
}

/** Brightest first. */
export const GALLERY: ReadonlyArray<{ name: string; photos: readonly GalleryPhoto[] }> = [
  { name: "Nature", photos: [
    { id: "ridges", name: "Ridges", pexels: 16735431, color: "#8b969c" },
    { id: "sunset-hills", name: "Sunset hills", pexels: 15506949, color: "#94939d" },
    { id: "green-hills", name: "Green hills", pexels: 33718274, color: "#688771" },
    { id: "dunes", name: "Dunes", pexels: 5604853, color: "#a3826c" },
    { id: "sea", name: "Sea", pexels: 27651134, color: "#0d7e98" },
    { id: "blue-hour", name: "Blue hour", pexels: 376368, color: "#1e435c" },
    { id: "milky-way", name: "Milky Way", pexels: 9202295, color: "#39485e" },
    { id: "snow-peak", name: "Snow peak", pexels: 18957645, color: "#1e2a35" },
    { id: "desert-night", name: "Desert night", pexels: 17877136, color: "#071e31" },
  ] },
  { name: "Mosques", photos: [
    { id: "hagia-sophia", name: "Hagia Sophia", pexels: 7539810, color: "#9c9d99" },
    { id: "suleymaniye", name: "Süleymaniye", pexels: 17567121, color: "#a09594" },
    { id: "medina", name: "Medina", pexels: 34246953, color: "#8e7882" },
    { id: "putra", name: "Putra", pexels: 122253, color: "#666b7e" },
    { id: "sheikh-zayed", name: "Sheikh Zayed", pexels: 8238178, color: "#84676f" },
    { id: "dome-of-the-rock", name: "Dome of the Rock", pexels: 1659294, color: "#3b5370" },
    { id: "minarets", name: "Minarets", pexels: 10732972, color: "#523e47" },
    { id: "blue-tiles", name: "Blue tiles", pexels: 8936602, color: "#164768", detailed: true },
    { id: "camlica", name: "Çamlıca", pexels: 20816769, color: "#0f1415" },
  ] },
];

const PHOTO = "photo:";
export const photoValue = (photo: GalleryPhoto): string => PHOTO + photo.id;
const photoOf = (value: string): GalleryPhoto | undefined =>
  value.startsWith(PHOTO) ? GALLERY.flatMap((group) => group.photos).find((photo) => photoValue(photo) === value) : undefined;

/** The photo cut to a size, straight from Pexels. */
export const photoUrl = ({ pexels }: GalleryPhoto, width: number, height: number): string =>
  `https://images.pexels.com/photos/${pexels}/pexels-photo-${pexels}.jpeg?auto=compress&cs=tinysrgb&w=${width}&h=${height}&fit=crop`;

// ── What can be saved ────────────────────────────────────────────────────────

const COLOR = /^#[0-9a-f]{6}$/;
const UPLOAD = /^\/api\/uploads\/[a-f0-9-]{36}\.(?:webp|png|jpe?g|gif)$/;

/** The value as it's saved, or null when it is none of the kinds. Never an address outside Mana. */
export function parseBackground(value: unknown): string | null {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  return v === "default" || v === "stars" || photoOf(v) || COLOR.test(v) || UPLOAD.test(v) ? v : null;
}
/** The blur as it's saved, or null when it isn't a whole number from 0 to 100. */
export function parseBlur(value: unknown): string | null {
  const v = typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
  return /^\d{1,3}$/.test(v) && Number(v) <= 100 ? String(Number(v)) : null;
}
export const isPictureValue = (value: string): boolean => UPLOAD.test(value);

/** The pictures setting, without anything that isn't one: its addresses go into the page as they are. */
export function parseBackgroundPictures(raw: string | null | undefined): Record<string, BackgroundPicture> {
  let all: unknown = null;
  try { all = JSON.parse(raw || "{}"); } catch { /* none, then */ }
  const out: Record<string, BackgroundPicture> = {};
  if (!all || typeof all !== "object") return out;
  for (const [value, p] of Object.entries(all as Record<string, Partial<BackgroundPicture> | null>)) {
    if (!UPLOAD.test(value) || !UPLOAD.test(String(p?.large)) || !UPLOAD.test(String(p?.small)) || !COLOR.test(String(p?.color))) continue;
    out[value] = { large: p!.large!, small: p!.small!, color: p!.color! };
  }
  return out;
}

export type Background =
  | { kind: "default"; value: "default" }
  /** `shown` is the value, darker when white text wouldn't read on it. */
  | { kind: "color"; value: string; shown: string }
  /** The girih stars of the Goals page: on white in light, where the app names are dark, and on near-black in dark. */
  | { kind: "stars"; value: "stars"; theme: BackgroundTheme }
  | { kind: "photo"; value: string; photo: GalleryPhoto; blur: number }
  /** `picture` is null when the server hasn't made its copies (yet): the value is then the only address there is. */
  | { kind: "picture"; value: string; picture: BackgroundPicture | null; blur: number };

/** The background a list of settings holds for a theme. Nothing saved, or nothing that can be shown, is the default. */
export function backgroundOf(settings: Readonly<Record<string, string | undefined>>, theme: BackgroundTheme): Background {
  const value = parseBackground(settings[BACKGROUND_KEYS[theme]]) ?? "default";
  if (value === "default") return { kind: "default", value };
  if (COLOR.test(value)) return { kind: "color", value, shown: readable(value) };
  if (value === "stars") return { kind: "stars", value, theme };
  const blur = Number(parseBlur(settings[BLUR_KEYS[theme]]) ?? 0), photo = photoOf(value);
  if (photo) return { kind: "photo", value, photo, blur };
  return { kind: "picture", value, blur, picture: parseBackgroundPictures(settings[BACKGROUND_PICTURES_KEY])[value] ?? null };
}

// ── The app names on it are white ────────────────────────────────────────────

export type Rgb = readonly [number, number, number];
export const rgbOf = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as unknown as Rgb;
export const hexOf = (rgb: Rgb): string => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;

const linear = (c: number): number => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
export const luminance = ([r, g, b]: Rgb): number => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

// White text with its shadow reads from a contrast of 3 up. Past 40% black a photo stops looking like itself.
const READABLE = 3;
const MAX_DIM = 40;

/** A colour, as dark as white text needs it. */
export function readable(hex: string): string {
  const rgb = rgbOf(hex), left = 1 - dimFor(rgb);
  return hexOf([rgb[0] * left, rgb[1] * left, rgb[2] * left]);
}

/** How much black goes over a colour, 0 to 0.4, so white text reads on it. None when it's dark enough already. */
export function dimFor(rgb: Rgb): number {
  for (let percent = 0; percent < MAX_DIM; percent += 2) {
    const left = 1 - percent / 100;
    if (1.05 / (luminance([rgb[0] * left, rgb[1] * left, rgb[2] * left]) + 0.05) >= READABLE) return percent / 100;
  }
  return MAX_DIM / 100;
}

// A sky is often too bright for white names while the ground below it isn't, and black over all of it spoils the photo.
// So each height of the picture gets as much as its own bright parts need, and it fades out over the heights next to it.
export const SHADE_BANDS = 12;
export const SHADE_COLUMNS = 24;
export const SHADE_ROWS = 48;
const FADE = 0.1;

/** How much black each band of a picture gets, top to bottom, from the picture as 24 by 48 colours, row by row. */
export function shadeOf(cells: readonly Rgb[]): number[] {
  const size = SHADE_COLUMNS * SHADE_ROWS / SHADE_BANDS;
  const dim = Array.from({ length: SHADE_BANDS }, (_, band) => {
    const lightest = cells.slice(band * size, (band + 1) * size).sort((a, b) => luminance(b) - luminance(a));
    // Not the very brightest: the sun is one spot.
    return dimFor(lightest[Math.floor(size * 0.1)]!);
  });
  for (let i = 1; i < SHADE_BANDS; i++) dim[i] = Math.max(dim[i]!, dim[i - 1]! - FADE);
  for (let i = SHADE_BANDS - 2; i >= 0; i--) dim[i] = Math.max(dim[i]!, dim[i + 1]! - FADE);
  return dim;
}
