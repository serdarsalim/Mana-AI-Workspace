// Every newly stored image uses WebP. Keep headroom below the blog bucket's
// 400 KiB object limit, including for legacy images sent during publishing.
import sharp from "sharp";
export const MAX_IMAGE_BYTES = 384 * 1024;
export const MAX_IMAGE_SIDE = 1568;
/** Kept beside the stored copy when a picture may fill a whole screen: the Tools background (lib/tools-background.ts). */
export const LARGE_IMAGE_SIDE = 2560;
export const imageSize = (bytes: number): string => `${Math.ceil(bytes / 1024)} KB`;

export async function prepareStoredImage(raw: Buffer): Promise<{ buf: Buffer; ext: "webp"; width: number; height: number }> {
  try {
    const meta = await sharp(raw, { animated: true }).metadata();
    const height = meta.pageHeight ?? meta.height ?? 0;
    if (meta.format === "webp" && raw.length <= MAX_IMAGE_BYTES && (meta.width ?? 0) <= MAX_IMAGE_SIDE && height <= MAX_IMAGE_SIDE && !meta.orientation) {
      return { buf: raw, ext: "webp", width: meta.width ?? 0, height };
    }
    for (const [side, quality] of [[1568, 80], [1568, 65], [1280, 60], [1024, 55], [768, 50]]) {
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
