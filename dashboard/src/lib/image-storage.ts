// Every newly stored image uses WebP. Keep headroom below the blog bucket's
// 400 KiB object limit, including for legacy images sent during publishing.
import sharp from "sharp";
export const MAX_IMAGE_BYTES = 384 * 1024;
export const MAX_IMAGE_SIDE = 1568;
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
