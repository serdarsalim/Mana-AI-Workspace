// Downscale a picked/pasted image to a max square and encode as WebP, so a
// large source photo lands as a small avatar instead of being rejected. Falls
// back to JPEG if the browser won't do WebP, or to the raw file if canvas is
// unavailable. Returns a data: URL the photo endpoints already accept.
//
// (settings-general has its own copy sized for the 24px profile pic; this is the
// general version. Consolidate if a third caller appears.)
export async function compressImage(file: File, maxSide = 400, quality = 0.85): Promise<string> {
  const canvas = await drawScaled(file, maxSide);
  if (!canvas) return await fileToDataUrl(file);
  const webp = canvas.toDataURL("image/webp", quality);
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", quality);
}

/** Same downscale as compressImage, as a Blob for raw uploads (no base64, a
 *  third smaller on the wire). Returns the original file when it can't be
 *  decoded here (HEIC outside Safari) or when re-encoding wouldn't shrink it. */
export async function compressImageBlob(file: File, maxSide = 1600, quality = 0.85): Promise<Blob> {
  let canvas: HTMLCanvasElement | null;
  try { canvas = await drawScaled(file, maxSide); } catch { return file; }
  if (!canvas) return file;
  const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas!.toBlob(resolve, type, quality));
  let blob = await encode("image/webp");
  if (!blob || blob.type !== "image/webp") blob = await encode("image/jpeg");
  return blob && blob.size < file.size ? blob : file;
}

async function drawScaled(file: File, maxSide: number): Promise<HTMLCanvasElement | null> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("could not decode image"));
      i.src = objectUrl;
    });
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    return canvas;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}
