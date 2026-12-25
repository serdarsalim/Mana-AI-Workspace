// The Tools screen's background: only what Mana comes with, a colour or an upload can be saved, and an upload is saved
// with copies made for the screen.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import sharp from "sharp";
import { LARGE_IMAGE_SIDE } from "./image-storage";
import {
  backgroundOf, dimFor, luminance, parseBackground, parseBackgroundPictures, parseBlur, photoUrl, photoValue, rgbOf, shadeOf,
  BACKGROUND_PICTURES_KEY, GALLERY, SHADE_BANDS, SHADE_COLUMNS, SHADE_ROWS, type Rgb,
} from "./tools-background-model";

const LIGHT = "cockpit.tools_background.light", DARK = "cockpit.tools_background.dark", LIGHT_BLUR = "cockpit.tools_background.light_blur";
const upload = (ext = "webp") => `/api/uploads/${randomUUID()}.${ext}`;

// ── What may be saved ──
for (const ok of ["default", "stars", "photo:dunes", "#3f5873", upload(), upload("png"), upload("jpg"), upload("jpeg"), upload("gif")]) assert.equal(parseBackground(ok), ok);
assert.equal(parseBackground(" #3F5873 "), "#3f5873");
const id = randomUUID();
for (const no of [
  "", "none", "Default!", "photo:", "photo:nowhere", "dunes", "photo:dunes?w=1", "photo:https://example.com/a.jpg", "red", "#fff", "#3f58731", "3f5873", "rgb(1,2,3)", null, undefined, 7, true, {}, ["default"],
  "https://example.com/a.webp", "//example.com/a.webp", `https://example.com/api/uploads/${id}.webp`, "data:image/png;base64,AAAA", "javascript:alert(1)",
  `/api/uploads/tmp/${id}.webp`, `/api/uploads/../${id}.webp`, `/api/uploads/${id}.webp?x=1`, `/api/uploads/${id}.webp")`, `/api/uploads/${id}.svg`, `/api/uploads/${id}.pdf`,
  "/api/uploads/a.webp", `/api/media/thumbs/${id}.webp`, `/api/uploads/${id}.webp\n#ffffff`,
]) assert.equal(parseBackground(no), null, String(no));

for (const [given, saved] of [["0", "0"], [" 40 ", "40"], [100, "100"], ["007", "7"]] as const) assert.equal(parseBlur(given), saved);
for (const no of ["", "-1", "101", "4.5", "40px", 0.5, null, undefined, true, [40], "1e2"]) assert.equal(parseBlur(no), null, String(no));

// ── The photos Mana offers ──
const photos = GALLERY.flatMap((group) => group.photos);
assert.equal(new Set(photos.map((p) => p.id)).size, photos.length);
assert.equal(new Set(photos.map((p) => p.pexels)).size, photos.length);
for (const p of photos) {
  assert.equal(parseBackground(photoValue(p)), photoValue(p), "every one can be saved");
  assert.match(p.color, /^#[0-9a-f]{6}$/);
  assert.ok((p.y ?? 50) >= 0 && (p.y ?? 50) <= 100);
}
assert.equal(photoUrl(photos[0]!, 1920, 1200), "https://images.pexels.com/photos/6272241/pexels-photo-6272241.jpeg?auto=compress&cs=tinysrgb&w=1920&h=1200&fit=crop");
assert.match(photoUrl(photos[0]!, 1920), /&w=1920$/, "whole: the window cuts it, once");
const sided = photos.find((p) => p.upright)!;
assert.match(photoUrl(sided, 1080, 1800), /&crop=left$/, "an upright screen gets the side the photo is of");
assert.doesNotMatch(photoUrl(sided, 1920, 1200), /crop=left/);

// ── The page reads the copies' addresses only when they are uploads ──
const good = { large: upload(), small: upload(), color: "#102030" };
const value = upload();
assert.deepEqual(parseBackgroundPictures(JSON.stringify({ [value]: good })), { [value]: good });
for (const bad of [{ ...good, large: "https://example.com/x.webp" }, { ...good, small: `${upload()}")` }, { ...good, color: "red;" }, { large: good.large }, null, 4]) {
  assert.deepEqual(parseBackgroundPictures(JSON.stringify({ [value]: bad })), {});
}
for (const raw of [undefined, null, "", "{", "[]", "3"]) assert.deepEqual(parseBackgroundPictures(raw), {});

assert.deepEqual(backgroundOf({}, "light"), { kind: "default", value: "default" });
assert.deepEqual(backgroundOf({ [LIGHT]: "https://example.com/a.webp" }, "light"), { kind: "default", value: "default" });
assert.deepEqual(backgroundOf({ [LIGHT]: "#3f5873" }, "light"), { kind: "color", value: "#3f5873", shown: "#3f5873" });
assert.deepEqual(backgroundOf({ [LIGHT]: "#ffffff" }, "light"), { kind: "color", value: "#ffffff", shown: "#999999" }, "white names need a darker one");
assert.deepEqual(backgroundOf({ [LIGHT]: "#3f5873" }, "dark"), { kind: "default", value: "default" });
assert.deepEqual(backgroundOf({ [DARK]: value, [BACKGROUND_PICTURES_KEY]: JSON.stringify({ [value]: good }) }, "dark"), { kind: "picture", value, picture: good, blur: 0 });
assert.deepEqual(backgroundOf({ [DARK]: value }, "dark"), { kind: "picture", value, picture: null, blur: 0 });
assert.deepEqual(backgroundOf({ [LIGHT]: "stars" }, "light"), { kind: "stars", value: "stars", theme: "light" });
assert.deepEqual(backgroundOf({ [LIGHT]: "photo:turquoise-lake", [LIGHT_BLUR]: "40" }, "light"), { kind: "photo", value: "photo:turquoise-lake", photo: photos[0], blur: 40 });
assert.deepEqual(backgroundOf({ [LIGHT]: "photo:turquoise-lake", [LIGHT_BLUR]: "lots" }, "light"), { kind: "photo", value: "photo:turquoise-lake", photo: photos[0], blur: 0 });
assert.deepEqual(backgroundOf({ [LIGHT]: "photo:gone" }, "light"), { kind: "default", value: "default" }, "a photo that left the list");

// ── White names on it ──
assert.equal(dimFor([20, 24, 40]), 0);
assert.equal(dimFor([255, 255, 255]), 0.4);
const sky = rgbOf("#8fb8e6"), dimmed = dimFor(sky);
assert.ok(dimmed > 0 && dimmed < 0.4, `sky: ${dimmed}`);
assert.ok(1.05 / (luminance(sky.map((c) => c * (1 - dimmed)) as unknown as typeof sky) + 0.05) >= 3);

const bands = (color: (row: number) => Rgb) => Array.from({ length: SHADE_COLUMNS * SHADE_ROWS }, (_, i) => color(Math.floor(i / SHADE_COLUMNS)));
assert.deepEqual(shadeOf(bands(() => [20, 24, 40])), Array(SHADE_BANDS).fill(0));
const halfBright = shadeOf(bands((row) => (row < SHADE_ROWS / 2 ? [255, 255, 255] : [20, 24, 40])));
assert.equal(halfBright[0], 0.4);
assert.equal(halfBright.at(-1), 0, "the dark ground stays as it is");
assert.ok(halfBright[6]! > 0 && halfBright[6]! < 0.4, "it fades out");

// ── A stock photo comes again at the size of a screen, from Pexels only ──
{
  const asked: string[] = [], realFetch = globalThis.fetch;
  const photo = { id: 7960656, width: 6000, height: 4000, url: "https://www.pexels.com/photo/dome-building-under-blue-sky-7960656/", photographer: "A", photographer_url: "https://www.pexels.com/@a",
    src: { original: "https://images.pexels.com/photos/7960656/pexels-photo-7960656.jpeg", large2x: "https://images.pexels.com/photos/7960656/pexels-photo-7960656.jpeg?auto=compress&cs=tinysrgb&dpr=2&h=650&w=940" } };
  process.env.PEXELS_API_KEY = "test";
  globalThis.fetch = (async (to: string | URL) => { asked.push(String(to)); return String(to).includes("api.pexels.com") ? Response.json(photo) : new Response("bytes"); }) as typeof fetch;
  try {
    const { downloadPexels, pexelsId } = await import("./pexels");
    const { photo: found } = await downloadPexels(7960656, LARGE_IMAGE_SIDE);
    assert.equal(asked.pop(), "https://images.pexels.com/photos/7960656/pexels-photo-7960656.jpeg?auto=compress&cs=tinysrgb&w=2560");
    await downloadPexels(7960656);
    assert.equal(asked.pop(), photo.src.large2x, "the library's own size stays what it was");
    assert.equal(pexelsId(found.credit), 7960656);
    assert.equal(pexelsId({ ...found.credit, page: "https://www.pexels.com/" }), 0);
    photo.src.original = "https://example.com/photo.jpeg";
    await assert.rejects(downloadPexels(7960656, LARGE_IMAGE_SIDE), /unexpected image address/);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.PEXELS_API_KEY;
  }
}

// ── Saving ──
const dir = mkdtempSync(join(tmpdir(), "mana-background-"));
process.env.MANA_DB_PATH = join(dir, "mana.db");
const uploads = mkdtempSync(join(tmpdir(), "mana-background-uploads-"));
try {
  const { getSetting, setSetting } = await import("./db");
  const { backgroundChanges, saveBackground, backgroundVersions, isBackgroundSetting, BackgroundError, LARGE_BYTES, SMALL_BYTES } = await import("./tools-background");

  assert.equal(backgroundChanges({ "cockpit.theme": "dark", "cockpit.tools_grid": "[]" }), null);
  assert.deepEqual(backgroundChanges({ [LIGHT]: "#3F5873", [DARK]: "default", "cockpit.theme": "dark" }), { light: "#3f5873", dark: "default" });
  assert.deepEqual(backgroundChanges({ [LIGHT]: "photo:dunes", [LIGHT_BLUR]: 40 }), { light: "photo:dunes", blur: { light: "40" } });
  assert.deepEqual(backgroundChanges({ [LIGHT_BLUR]: "0" }), { blur: { light: "0" } });
  for (const body of [{ [LIGHT_BLUR]: "very" }, { [LIGHT]: "photo:nowhere" }, { [LIGHT]: "https://example.com/a.webp" }, { [LIGHT]: "#3f5873", [DARK]: "blue" }, { [BACKGROUND_PICTURES_KEY]: "{}" }, { "cockpit.tools_background": "#3f5873" }, { [LIGHT]: null }]) {
    assert.throws(() => backgroundChanges(body), BackgroundError, JSON.stringify(body));
  }
  assert.ok(isBackgroundSetting(LIGHT) && isBackgroundSetting(BACKGROUND_PICTURES_KEY) && !isBackgroundSetting("cockpit.tools_grid"));

  const photo = async (width: number, height: number, ext = "png") => {
    const file = `${randomUUID()}.${ext}`;
    // Noise, softened: a busy photo, the hardest kind to make small.
    const buf = await sharp(randomBytes(Math.ceil(width / 4) * Math.ceil(height / 4) * 3), { raw: { width: Math.ceil(width / 4), height: Math.ceil(height / 4), channels: 3 } })
      .resize(width, height, { fit: "fill" }).toFormat(ext === "jpg" ? "jpeg" : "png").toBuffer();
    writeFileSync(join(uploads, file), buf);
    return `/api/uploads/${file}`;
  };
  const files = { dir: uploads, read: (file: string) => fs.readFile(join(uploads, file)) };
  const made = () => parseBackgroundPictures(getSetting(BACKGROUND_PICTURES_KEY));
  const count = () => readdirSync(uploads).length;

  await saveBackground({ light: "#3f5873" }, files);
  assert.equal(getSetting(LIGHT), "#3f5873");
  assert.equal(getSetting(DARK), null);

  // One of Mana's own photos needs no copies: the page gets it from Pexels.
  const none = count();
  await saveBackground({ light: "photo:dunes", blur: { light: "40" } }, files);
  assert.deepEqual([getSetting(LIGHT), getSetting(LIGHT_BLUR), made(), count()], ["photo:dunes", "40", {}, none]);
  await saveBackground({ blur: { light: "0" } }, files);
  assert.deepEqual([getSetting(LIGHT), getSetting(LIGHT_BLUR)], ["photo:dunes", "0"]);

  // A photo gets a large copy and an upright one, both small enough for a slow line.
  const wide = await photo(4000, 2500);
  const before = count();
  await saveBackground({ light: wide }, files);
  assert.equal(getSetting(LIGHT), wide);
  const copies = made()[wide]!;
  assert.equal(count(), before + 2);
  const at = (url: string) => fs.readFile(join(uploads, basename(url)));
  const large = await at(copies.large), small = await at(copies.small);
  const [l, s] = await Promise.all([sharp(large).metadata(), sharp(small).metadata()]);
  assert.ok(large.length <= LARGE_BYTES && small.length <= SMALL_BYTES, `${large.length} ${small.length}`);
  assert.equal(l.format, "webp");
  assert.ok(l.width! <= LARGE_IMAGE_SIDE && Math.abs(l.width! / l.height! - 1.6) < 0.01, `${l.width}x${l.height}`);
  assert.ok(s.width! < s.height!, "the phone's copy is upright");

  // The same photo in dark uses the copies that are there; they go once neither theme shows it.
  await saveBackground({ dark: wide }, files);
  assert.deepEqual(made()[wide], copies);
  assert.equal(count(), before + 2);
  await saveBackground({ light: "default" }, files);
  assert.equal(count(), before + 2);
  await saveBackground({ dark: "#161a24" }, files);
  assert.deepEqual(made(), {});
  assert.equal(count(), before);

  // Deleted from the library, it stays as the background, and can be sent again.
  await saveBackground({ light: wide }, files);
  await fs.unlink(join(uploads, basename(wide)));
  await saveBackground({ light: wide, dark: wide }, files);
  assert.equal(getSetting(DARK), wide);
  // But copies that went missing are made again, and that needs the picture.
  await fs.unlink(join(uploads, basename(made()[wide]!.small)));
  await assert.rejects(saveBackground({ dark: wide }, files), BackgroundError);

  // Nothing is saved, or left behind, when a picture isn't there or isn't one.
  await saveBackground({ light: "default", dark: "default" }, files);
  const fine = await photo(400, 300), broken = `/api/uploads/${randomUUID()}.webp`;
  writeFileSync(join(uploads, basename(broken)), "not a picture");
  const clean = count();
  await assert.rejects(saveBackground({ light: fine, dark: upload() }, files), /isn't in Mana/);
  await assert.rejects(saveBackground({ light: fine, dark: broken }, files), /can't be opened/);
  assert.equal(getSetting(LIGHT), "default");
  assert.equal(count(), clean);

  // A colour picked while a photo is still being made wins: it was picked last.
  const slow = { dir: uploads, read: async (file: string) => { await new Promise((r) => setTimeout(r, 50)); return files.read(file); } };
  await Promise.all([saveBackground({ light: fine }, slow), saveBackground({ light: "#5b6144" }, files)]);
  assert.equal(getSetting(LIGHT), "#5b6144");
  assert.equal(count(), clean);

  // Small pictures aren't blown up, and a see-through one is laid on white.
  const logo = await backgroundVersions(await sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());
  assert.equal((await sharp(logo.large).metadata()).width, 300);
  assert.equal(logo.color, "#999999");
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) <= 3, `${a}, not ${b}`);
  const grey = await backgroundVersions(await sharp({ create: { width: 800, height: 600, channels: 3, background: "#606060" } }).greyscale().jpeg().toBuffer());
  near(rgbOf(grey.color)[0], 0x60);

  // Black goes over the bright part of a photo only, fading out below it.
  const sunny = await sharp({ create: { width: 800, height: 900, channels: 3, background: "#263238" } })
    .composite([{ input: { create: { width: 800, height: 300, channels: 3, background: "#f4f7fa" } }, left: 0, top: 0 }]).png().toBuffer();
  const versions = await backgroundVersions(sunny);
  for (const copy of [versions.large, versions.small]) {
    const { data, info } = await sharp(copy).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const red = (y: number) => data[(Math.round(y * info.height) * info.width + (info.width >> 1)) * info.channels]!;
    near(red(0.1), 0xf4 * 0.6);
    near(red(0.8), 0x26);
    assert.ok(red(0.36) < red(0.45), "no hard edge");
  }

  setSetting(LIGHT, "default");
} finally {
  rmSync(dir, { recursive: true, force: true });
  rmSync(uploads, { recursive: true, force: true });
}
console.log("tools background: what can be saved, the copies of a photo, and the last pick wins");
