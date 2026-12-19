import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TYPES = new Map(Object.entries({
  jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  mp4: "video/mp4", webm: "video/webm", ogg: "audio/ogg", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav",
  pdf: "application/pdf", bin: "application/octet-stream",
}));
const MAX_BYTES = 8 * 1024 * 1024;

// Only media elements already loaded in the verified chat. A WhatsApp blob stays inside Chrome.
export const PAGE_ATTACHMENT = `(row) => {
  const item = [...row.querySelectorAll("img, video, audio, a[download]")].find((el) => {
    if (el.closest('[aria-label*="uoted"], [data-testid*="reaction"]')) return false;
    const src = el.currentSrc || el.getAttribute("src") || el.getAttribute("href") || "";
    return src.startsWith("blob:");
  });
  if (!item) return null;
  const kind = { IMG: "image", VIDEO: "video", AUDIO: "audio" }[item.tagName] || "file";
  return { kind, src: item.currentSrc || item.getAttribute("src") || item.getAttribute("href"), name: item.getAttribute("download") || "" };
}`;

function assetScript(id, photo) {
  return `(async () => {
    const row = ${id ? `[...document.querySelectorAll("#main div[data-id]")].find((el) => el.dataset.id === ${JSON.stringify(id)})` : 'document.querySelector("#main header")'};
    if (!row) return null;
    const found = ${!photo ? `(${PAGE_ATTACHMENT})(row)` : `(() => {
      const img = [...row.querySelectorAll(${JSON.stringify(id ? '[data-testid*="avatar"] img, img[data-testid*="avatar"]' : 'img')})].find((el) => el.naturalWidth > 24 && el.naturalHeight > 24 && /^(blob:|https:\\/\\/[^/]+\\.whatsapp\\.net\\/)/i.test(el.currentSrc || el.src));
      return img ? { src: img.currentSrc || img.src, kind: "image" } : null;
    })()`};
    if (!found) return null;
    const result = await fetch(found.src, { signal: AbortSignal.timeout(3500), referrerPolicy: "no-referrer" });
    if (!result.ok) return null;
    const length = Number(result.headers.get("content-length"));
    const max = ${photo ? 256 * 1024 : MAX_BYTES};
    if (length > max) return null;
    const file = await result.blob();
    if (!file.size || file.size > max) return null;
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    return { data, type: file.type, kind: found.kind, name: found.name };
  })()`;
}

export function readAttachment(dir, key) {
  const ext = /^[a-f0-9]{64}\.([a-z0-9]+)$/.exec(key || "")?.[1];
  const type = TYPES.get(ext);
  if (!type) return null;
  try { return { body: readFileSync(join(dir, key)), type }; }
  catch (error) { if (error.code !== "ENOENT") throw error; return null; }
}

export async function captureAttachment(evaluate, dir, id, { photo = false } = {}) {
  const asset = await evaluate(assetScript(id, photo), 4500).catch(() => null);
  if (!asset?.data) return null;
  const type = asset.type?.split(";", 1)[0]?.toLowerCase();
  const ext = [...TYPES].find(([, mime]) => mime === type)?.[0] ?? "bin";
  if (photo && !TYPES.get(ext).startsWith("image/")) return null;
  const body = Buffer.from(asset.data, "base64");
  if (!body.length || body.length > MAX_BYTES) return null;
  const key = `${createHash("sha256").update(body).digest("hex")}.${ext}`;
  const kind = ["image", "video", "audio"].find((value) => TYPES.get(ext).startsWith(`${value}/`)) ?? "file";
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, key);
  if (!existsSync(path)) writeFileSync(path, body, { mode: 0o600 });
  return { key, kind, ...(asset.name ? { name: asset.name.slice(0, 180) } : {}) };
}

export function sweepAttachments(dir, messages, avatars, now) {
  if (!existsSync(dir)) return;
  const kept = new Set([...messages.flatMap((message) => [message.attachment?.key, message.avatar]), ...Object.values(avatars).map((avatar) => avatar?.key)]);
  for (const key of readdirSync(dir)) {
    const path = join(dir, key);
    if (!kept.has(key) && now - statSync(path).mtimeMs > 60 * 60 * 1000) rmSync(path, { force: true });
  }
}
