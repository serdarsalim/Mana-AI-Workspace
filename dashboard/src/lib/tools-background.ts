// Saves the Tools screen's background (lib/tools-background-model.ts says what may be saved).
//
// A picture gets two copies of its own, made here from the sharpest one Mana has: a large one and an upright one for
// phones, both small enough for a slow line. The library's copy is too small to fill a Mac's screen, and with its own
// copies the background survives the picture being deleted from the library. A picture is saved only once its copies
// are there, so the page never has to show one that isn't.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp, { type Channels, type Sharp } from "sharp";
import { getSetting, setSetting } from "./db";
import { LARGE_IMAGE_SIDE } from "./image-storage";
import {
  BACKGROUND_KEYS, BACKGROUND_PICTURES_KEY, BACKGROUND_THEMES, BLUR_KEYS, SHADE_BANDS, SHADE_COLUMNS, SHADE_ROWS, hexOf,
  isPictureValue, parseBackground, parseBackgroundPictures, parseBlur, shadeOf, type BackgroundPicture, type BackgroundTheme, type Rgb,
} from "./tools-background-model";

export const LARGE_BYTES = 300 * 1024;
const SMALL_WIDTH = 1080, SMALL_HEIGHT = 1800;
export const SMALL_BYTES = 180 * 1024;
// Width to height of the phone copy: the widest screen it has to cover, an iPhone SE's above the tab bar.
const SMALL_SHAPE = 0.62;

/** Said to whoever sent the value: nothing was saved. */
export class BackgroundError extends Error {}

type PerTheme = Partial<Record<BackgroundTheme, string>>;
export type BackgroundChanges = PerTheme & { blur?: PerTheme };
const PREFIX = "cockpit.tools_background";
export const isBackgroundSetting = (key: string): boolean => key.startsWith(PREFIX);

/** The background part of a settings change, checked. Null when there is none. */
export function backgroundChanges(body: Record<string, unknown>): BackgroundChanges | null {
  const changes: BackgroundChanges = {};
  for (const key of Object.keys(body).filter(isBackgroundSetting)) {
    const blurred = BACKGROUND_THEMES.find((t) => BLUR_KEYS[t] === key);
    if (blurred) {
      const blur = parseBlur(body[key]);
      if (!blur) throw new BackgroundError(`${key} takes a whole number from 0 (sharp) to 100.`);
      changes.blur = { ...changes.blur, [blurred]: blur };
      continue;
    }
    const theme = BACKGROUND_THEMES.find((t) => BACKGROUND_KEYS[t] === key);
    if (!theme) throw new BackgroundError(`Set ${BACKGROUND_KEYS.light} or ${BACKGROUND_KEYS.dark}, not ${key}.`);
    const value = parseBackground(body[key]);
    if (!value) throw new BackgroundError(`${key} takes "default", "stars", one of Mana's own photos ("photo:dunes"), a colour like "#3f5873" or a picture in Mana's uploads ("/api/uploads/<id>.webp").`);
    changes[theme] = value;
  }
  return Object.keys(changes).length ? changes : null;
}

export interface BackgroundFiles {
  /** The uploads folder, where the copies go. */
  dir: string;
  /** The sharpest bytes there are of a file in it. Rejects when it isn't there. */
  read: (file: string) => Promise<Buffer>;
}

// One change at a time: a slow picture must not land on top of the colour picked after it.
let queue: Promise<unknown> = Promise.resolve();
export function saveBackground(changes: BackgroundChanges, files: BackgroundFiles): Promise<void> {
  const run = queue.then(() => save(changes, files));
  queue = run.catch(() => undefined);
  return run;
}

async function save({ blur = {}, ...changes }: BackgroundChanges, files: BackgroundFiles): Promise<void> {
  const pictures = parseBackgroundPictures(getSetting(BACKGROUND_PICTURES_KEY));
  const made: BackgroundPicture[] = [];
  try {
    for (const value of new Set(Object.values(changes))) {
      if (!isPictureValue(value) || (pictures[value] && await onDisk(pictures[value], files.dir))) continue;
      made.push(pictures[value] = await makePicture(value, files));
    }
  } catch (e) {
    await remove(made, files.dir);
    throw e;
  }
  for (const [theme, value] of Object.entries(changes)) setSetting(BACKGROUND_KEYS[theme as BackgroundTheme], value);
  for (const [theme, value] of Object.entries(blur)) setSetting(BLUR_KEYS[theme as BackgroundTheme], value);
  const shown = new Set(BACKGROUND_THEMES.map((theme) => getSetting(BACKGROUND_KEYS[theme])));
  const kept = Object.entries(pictures).filter(([value]) => shown.has(value));
  setSetting(BACKGROUND_PICTURES_KEY, JSON.stringify(Object.fromEntries(kept)));
  await remove(Object.entries(pictures).filter(([value]) => !shown.has(value)).map(([, picture]) => picture), files.dir);
}

const inDir = (dir: string, url: string) => path.join(dir, path.basename(url));
const onDisk = (p: BackgroundPicture, dir: string) =>
  Promise.all([p.large, p.small].map((url) => fs.access(inDir(dir, url)))).then(() => true, () => false);
const remove = (pictures: BackgroundPicture[], dir: string) =>
  Promise.all(pictures.flatMap((p) => [p.large, p.small]).map((url) => fs.unlink(inDir(dir, url)).catch(() => undefined)));

async function makePicture(value: string, { dir, read }: BackgroundFiles): Promise<BackgroundPicture> {
  let raw: Buffer;
  try { raw = await read(path.basename(value)); } catch { throw new BackgroundError("That picture isn't in Mana any more. Choose another one."); }
  let versions: Awaited<ReturnType<typeof backgroundVersions>>;
  try { versions = await backgroundVersions(raw); } catch { throw new BackgroundError("That picture can't be opened. Choose another one."); }
  const write = async (buf: Buffer) => {
    const file = `${randomUUID()}.webp`;
    await fs.writeFile(path.join(dir, file), buf, { mode: 0o600 });
    return `/api/uploads/${file}`;
  };
  const { large, small, color } = versions;
  return { large: await write(large), small: await write(small), color };
}

/** The two copies, darkened where the app names need it, and their average colour. */
export async function backgroundVersions(raw: Buffer): Promise<{ large: Buffer; small: Buffer; color: string }> {
  // Upright and opaque, once: every try at a size below starts from these pixels.
  const whole: Pixels = await sharp(raw).rotate().flatten({ background: "#ffffff" }).toColourspace("srgb")
    .resize({ width: LARGE_IMAGE_SIDE, height: LARGE_IMAGE_SIDE, fit: "inside", withoutEnlargement: true })
    .raw().toBuffer({ resolveWithObject: true });
  const { width, height } = whole.info;
  const across = Math.min(width, Math.max(1, Math.round(height * SMALL_SHAPE)));
  const middle: Pixels = await open(whole).extract({ left: Math.floor((width - across) / 2), top: 0, width: across, height })
    .raw().toBuffer({ resolveWithObject: true });
  await shade(whole);
  await shade(middle);
  const fit = Math.min(1, SMALL_WIDTH / across, SMALL_HEIGHT / height);
  const [large, small, cells] = await Promise.all([
    encode(whole, width, height, LARGE_BYTES),
    encode(middle, across * fit, height * fit, SMALL_BYTES),
    sample(whole, 32, 32),
  ]);
  const mean = (c: number) => cells.reduce((sum, rgb) => sum + rgb[c]!, 0) / cells.length;
  return { large, small, color: hexOf([mean(0), mean(1), mean(2)]) };
}

type Pixels = { data: Buffer; info: { width: number; height: number; channels: Channels } };
const open = ({ data, info: { width, height, channels } }: Pixels): Sharp => sharp(data, { raw: { width, height, channels } });

/** The picture as a few colours, row by row. */
async function sample(pixels: Pixels, columns: number, rows: number): Promise<Rgb[]> {
  const { data, info: { channels } } = await open(pixels).resize(columns, rows, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  const at = (i: number, c: number) => data[i * channels + Math.min(c, channels - 1)]!;
  return Array.from({ length: columns * rows }, (_, i) => [at(i, 0), at(i, 1), at(i, 2)] as const);
}

async function shade(pixels: Pixels): Promise<void> {
  const dim = shadeOf(await sample(pixels, SHADE_COLUMNS, SHADE_ROWS));
  if (!dim.some(Boolean)) return;
  const { data, info: { width, height, channels } } = pixels, row = width * channels;
  for (let y = 0; y < height; y++) {
    const at = Math.min(SHADE_BANDS - 1, Math.max(0, ((y + 0.5) / height) * SHADE_BANDS - 0.5)), above = Math.floor(at), below = Math.min(SHADE_BANDS - 1, above + 1);
    const left = 1 - (dim[above]! + (dim[below]! - dim[above]!) * (at - above));
    for (let i = y * row; i < (y + 1) * row; i++) data[i] = data[i]! * left + 0.5;
  }
}

/** The best WebP of a picture at this size within the bytes: it gives up quality first, then as much size as it has to. */
async function encode(pixels: Pixels, width: number, height: number, maxBytes: number): Promise<Buffer> {
  const attempt = (scale: number, quality: number) => open(pixels)
    .resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), { fit: "fill" })
    .webp({ quality, effort: 4 }).toBuffer();
  let out = Buffer.alloc(0);
  for (const quality of [80, 70, 60, 50, 42]) {
    out = await attempt(1, quality);
    if (out.length <= maxBytes) return out;
  }
  for (let scale = 1; out.length > maxBytes && scale > 0.1;) out = await attempt(scale *= Math.sqrt(maxBytes / out.length) * 0.95, 46);
  return out;
}
