import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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

// In a group WhatsApp draws a sender's photo once, beside a run of their messages and outside the message rows: the
// nearest parent of the photo that holds rows is that run.
const PAGE_FACE = `(row) => [...document.querySelectorAll('#main [data-testid="group-chat-profile-picture"] img')].find((img) => {
  let run = img.parentElement;
  while (run && run.id !== "main" && !run.querySelector("div[data-id]")) run = run.parentElement;
  return !!run && run.id !== "main" && run.contains(row);
})`;
export const FACE_EVERY_MS = 24 * 60 * 60 * 1000; // how often a sender's photo is looked at again
export const FACE_RETRY_MS = 60 * 60 * 1000; // and when none was found
export const FACES_A_READ = 4;

/** Whose photos to take in this read: from the chat's rows on screen, one message of each sender whose photo is missing or a
 *  day old, newest first. → [{ sender, id }] */
export function facesDue(rows, faces, now) {
  const due = new Map();
  for (const r of rows) {
    if (r.out || !r.sender) continue;
    const had = Object.hasOwn(faces, r.sender) ? faces[r.sender] : null;
    if (now - (had?.checkedAt || 0) > (had?.key ? FACE_EVERY_MS : FACE_RETRY_MS)) due.set(r.sender, r.id);
  }
  return [...due].map(([sender, id]) => ({ sender, id })).reverse().slice(0, FACES_A_READ);
}

/** A sender's photo as the page shows it: the last one kept when this read found none. */
export function noteFace(faces, sender, key, now) {
  const had = Object.hasOwn(faces, sender) ? faces[sender] : null;
  const value = { ...(key || had?.key ? { key: key || had.key } : {}), checkedAt: now };
  Object.defineProperty(faces, sender, { value, writable: true, enumerable: true, configurable: true });
}

function assetScript(id, photo) {
  return `(async () => {
    const row = ${id ? `[...document.querySelectorAll("#main div[data-id]")].find((el) => el.dataset.id === ${JSON.stringify(id)})` : 'document.querySelector("#main header")'};
    if (!row) return null;
    const found = ${!photo ? `(${PAGE_ATTACHMENT})(row)` : `(() => {
      const img = [${id ? `(${PAGE_FACE})(row)` : '...row.querySelectorAll("img")'}].find((el) => el && el.naturalWidth > 24 && el.naturalHeight > 24 && /^(blob:|https:\\/\\/[^/]+\\.whatsapp\\.net\\/)/i.test(el.currentSrc || el.src));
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

const typeOf = (key) => TYPES.get(/^[a-f0-9]{64}\.([a-z0-9]+)$/.exec(key || "")?.[1]);

/** The picture a message carries, for Mana to look at: { key, type }, and the cockpit asks for the file by its key (GET
 *  /attachment). null when it has none, or its file isn't stored here. What a voice note shows as one is its sender's photo. */
export function pictureOf(m) {
  const { kind, key } = m.attachment ?? {};
  const type = kind === "image" && !m.voice ? typeOf(key) : undefined;
  return type?.startsWith("image/") ? { key, type } : null;
}

/** What a message holds besides words, said in its place to the Claude that answers. The picture itself goes along with
 *  "[a photo]" (pictureOf); the rest Mana can't take in yet. words: the message's own. "" when there's nothing else to it. */
export function standIn(m, words) {
  if (pictureOf(m)) return "[a photo]";
  const name = String(m.attachment?.name ?? "").replace(/[[\]\s]+/g, " ").trim().slice(0, 40);
  switch (m.attachment?.kind) {
    case "image": return "[a photo, which Mana can't see yet]";
    case "video": return "[a video, which Mana can't see yet]";
    case "audio": return "[an audio file, which Mana can't hear yet]";
    case undefined: return words === "[media]" && !m.links?.length ? "[an attachment, which Mana can't see yet]" : "";
    default: return `[a file${name ? ` named ${name}` : ""}, which Mana can't open yet]`;
  }
}

export function readAttachment(dir, key) {
  const type = typeOf(key);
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

/** Moves the files of messages that are about to be archived into the archive's folder, where the sweep below doesn't come.
 *  GET /attachment looks in both, so one that a message still in state.json shows too, or somebody's photo, opens as before. */
export function archiveAttachments(dir, to, messages) {
  for (const key of new Set(messages.map((m) => m.attachment?.key))) {
    if (!typeOf(key) || !existsSync(join(dir, key))) continue;
    mkdirSync(to, { recursive: true, mode: 0o700 });
    renameSync(join(dir, key), join(to, key));
  }
}

export function sweepAttachments(dir, messages, avatars, now, faces = {}) {
  if (!existsSync(dir)) return;
  const kept = new Set([...messages.flatMap((message) => [message.attachment?.key]), ...[avatars, ...Object.values(faces)].flatMap((photos) => Object.values(photos ?? {}).map((photo) => photo?.key))]);
  for (const key of readdirSync(dir)) {
    const path = join(dir, key);
    if (!kept.has(key) && now - statSync(path).mtimeMs > 60 * 60 * 1000) rmSync(path, { force: true });
  }
}
