// Every newly stored image uses WebP. Keep headroom below the blog bucket's
// 400 KiB object limit, including for legacy images sent during publishing.
import sharp from "sharp";
export const MAX_IMAGE_BYTES = 384 * 1024;
export const MAX_IMAGE_SIDE = 1568;
/** Kept beside the stored copy when a picture may fill a whole screen: the Tools background (lib/tools-background.ts). */
export const LARGE_IMAGE_SIDE = 2560;
export const imageSize = (bytes: number): string => `${Math.ceil(bytes / 1024)} KB`;
/** [longest side, WebP quality], tried in turn until the file is small enough. */
const STEPS = [[MAX_IMAGE_SIDE, 80], [MAX_IMAGE_SIDE, 65], [1280, 60], [1024, 55], [768, 50]] as const;

export async function prepareStoredImage(raw: Buffer): Promise<{ buf: Buffer; ext: "webp"; width: number; height: number }> {
  try {
    const meta = await sharp(raw, { animated: true }).metadata();
    const height = meta.pageHeight ?? meta.height ?? 0;
    if (meta.format === "webp" && raw.length <= MAX_IMAGE_BYTES && (meta.width ?? 0) <= MAX_IMAGE_SIDE && height <= MAX_IMAGE_SIDE && !meta.orientation) {
      return { buf: raw, ext: "webp", width: meta.width ?? 0, height };
    }
    for (const [side, quality] of STEPS) {
      const { data, info } = await sharp(raw, { animated: true }).rotate()
        .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
        .webp({ quality, effort: 4 }).toBuffer({ resolveWithObject: true });
      if (data.length <= MAX_IMAGE_BYTES) return { buf: data, ext: "webp", width: info.width, height: info.pageHeight ?? info.height };
    }
  } catch {
    throw new Error(`Could not convert this image (${imageSize(raw.length)}) to WebP. Try a JPEG, PNG or WebP file. Nothing was uploaded.`);
  }
  throw new Error(`This image (${imageSize(raw.length)}) could not be compressed below ${imageSize(MAX_IMAGE_BYTES)}. Try a smaller image or a still frame of the animation. Nothing was uploaded.`);
}

/** The picture at up to 2560px, or null when it's no bigger than the stored copy already is. */
export async function prepareLargeImage(raw: Buffer): Promise<Buffer | null> {
  const meta = await sharp(raw).metadata();
  const side = Math.max(meta.width ?? 0, meta.height ?? 0);
  if (side <= MAX_IMAGE_SIDE) return null;
  // Sized by the browser already: a second round of compression would only take detail away.
  if (meta.format === "webp" && side <= LARGE_IMAGE_SIDE && !meta.orientation && raw.length <= 2 * 1024 * 1024) return raw;
  return sharp(raw).rotate()
    .resize({ width: LARGE_IMAGE_SIDE, height: LARGE_IMAGE_SIDE, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 84, effort: 4 }).toBuffer();
}

/** The most pixels a picture for Claude may have before it's made small: a phone's largest photo fits, and a file made to fill
 *  the memory when it's opened doesn't. */
const MAX_LOOK_PIXELS = 50_000_000;
/** How a JPEG, PNG, GIF, WebP and AVIF file starts. */
const PICTURE = /^(?:\xff\xd8\xff|\x89PNG\r\n|GIF8[79]a|RIFF[^]{4}WEBP|[^]{4}ftypavi[fs])/;

/** A picture for Claude to look at, from somebody else's file: one still, upright, on white where it was see-through, within
 *  MAX_IMAGE_SIDE and MAX_IMAGE_BYTES. Always made anew, so nothing else that was in the file comes along. Throws when it can't
 *  be read, or is of a kind no chat shows as a picture: what it's called is the sender's word, so its first bytes say it. */
export async function imageForClaude(raw: Buffer): Promise<{ buf: Buffer; type: "image/webp" }> {
  if (!PICTURE.test(raw.toString("latin1", 0, 12))) throw new Error("it isn't a picture");
  for (const [side, quality] of STEPS) {
    const buf = await sharp(raw, { limitInputPixels: MAX_LOOK_PIXELS }).timeout({ seconds: 5 }).rotate()
      .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" }).webp({ quality, effort: 4 }).toBuffer();
    if (buf.length <= MAX_IMAGE_BYTES) return { buf, type: "image/webp" };
  }
  throw new Error(`it stays above ${imageSize(MAX_IMAGE_BYTES)}`);
}
