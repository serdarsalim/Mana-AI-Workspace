import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { imageForClaude, prepareLargeImage, prepareStoredImage, LARGE_IMAGE_SIDE, MAX_IMAGE_BYTES, MAX_IMAGE_SIDE } from "./image-storage";
const noise = await sharp(randomBytes(2000 * 1500 * 3), { raw: { width: 2000, height: 1500, channels: 3 } }).png().toBuffer();
const photo = await prepareStoredImage(noise);
const metadata = await sharp(photo.buf).metadata();
assert.equal(photo.ext, "webp"); assert.equal(metadata.format, "webp");
assert.ok(photo.buf.length <= MAX_IMAGE_BYTES);
assert.ok(photo.width <= MAX_IMAGE_SIDE && photo.height <= MAX_IMAGE_SIDE);
assert.equal(photo.width / photo.height, 4 / 3);
assert.deepEqual((await prepareStoredImage(photo.buf)).buf, photo.buf);
const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
assert.equal((await sharp((await prepareStoredImage(gif)).buf).metadata()).format, "webp");
await assert.rejects(prepareStoredImage(Buffer.from("invalid image")), /convert.*WebP.*Nothing was uploaded/);
// The larger copy: only of a picture the stored one is too small for, and as it came when the browser sized it.
const plain = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#446688" } });
assert.equal(await prepareLargeImage(await plain(MAX_IMAGE_SIDE, 900).png().toBuffer()), null);
const big = await sharp((await prepareLargeImage(await plain(4000, 3000).jpeg().toBuffer()))!).metadata();
assert.deepEqual([big.format, big.width, big.height], ["webp", LARGE_IMAGE_SIDE, 1920]);
const sized = await plain(LARGE_IMAGE_SIDE, 1600).webp().toBuffer();
assert.equal(await prepareLargeImage(sized), sized);
// For Claude to look at: one small upright still, made anew, with nothing else of the file it came from.
const look = async (raw: Buffer) => { const { buf, type } = await imageForClaude(raw); return { ...(await sharp(buf).metadata()), type, buf }; };
const busy = await look(await sharp(randomBytes(4000 * 3000 * 3), { raw: { width: 4000, height: 3000, channels: 3 } }).jpeg({ quality: 90 }).toBuffer());
assert.ok(busy.buf.length <= MAX_IMAGE_BYTES, `the hardest there is, pure noise from a 12 MP camera: ${busy.buf.length} bytes`);
const sideways = await look(await plain(3000, 2000).withExif({ IFD0: { Artist: "somebody" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer());
assert.deepEqual([sideways.type, sideways.format, sideways.width, sideways.height, sideways.exif, sideways.orientation], ["image/webp", "webp", 1045, MAX_IMAGE_SIDE, undefined, undefined], "turned upright, and no word of who took it");
const small = await sharp({ create: { width: 40, height: 30, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).webp({ lossless: true }).toBuffer();
const clear = await look(small);
assert.deepEqual([clear.width, clear.height, clear.hasAlpha], [40, 30, false], "no larger than it was");
assert.ok((await sharp(clear.buf).stats()).channels.every((c) => c.min > 250), "see-through is white, as WhatsApp shows it");
const moving = await sharp(Buffer.concat([Buffer.alloc(40 * 30 * 3, 0), Buffer.alloc(40 * 30 * 3, 255)]), { raw: { width: 40, height: 60, channels: 3, pageHeight: 30 } }).gif({ delay: [100, 100] }).toBuffer();
assert.equal((await sharp(moving).metadata()).pages, 2);
const still = await look(moving);
assert.deepEqual([still.pages ?? 1, still.height], [1, 30], "of a moving one the first picture");
for (const kind of ["jpeg", "png", "gif", "webp", "avif"] as const) assert.equal((await look(await plain(60, 40).toFormat(kind).toBuffer())).width, 60, kind);
for (const other of [await plain(60, 40).tiff().toBuffer(), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), Buffer.from("invalid image"), Buffer.alloc(0)]) {
  await assert.rejects(imageForClaude(other), /isn't a picture/, "whatever its name says, only the kinds a chat shows are opened");
}
await assert.rejects(imageForClaude(noise.subarray(0, 5000)), "one that was cut short");
await assert.rejects(imageForClaude(await plain(9000, 9000).png().toBuffer()), /pixel limit/, "81 MP in a few KB isn't opened");
console.log("image storage: noisy oversized PNG, aspect ratio, WebP passthrough, GIF, corrupt input, larger copy, a picture for Claude passed");
