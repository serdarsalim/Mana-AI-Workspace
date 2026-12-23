// The owner of this Mana, as the watcher needs them: what prompts and logs call them, their clock, the key their
// own column goes by in a sheet, and the cockpit's public address for Telegram's buttons. All from the owner file
// (mcp/src/owner.js reads it, with its env overrides). Tests pin these through MANA_OWNER_* (test/owner-env.mjs).
import { readFileSync } from "node:fs";
import { OWNER } from "../../../mcp/src/owner.js";

/** What the owner is called in prompts, logs and their chats: the owner file's firstName. */
export const ME = OWNER.firstName;

/** Their full name, as the cockpit knows them: who their own messages are from in what it's asked. */
export const FULL_NAME = OWNER.name;

/** The owner's clock, for "Sent 14:05" and a chat without a timeZone of its own. */
export const TIME_ZONE = OWNER.timeZone;

/** ME folded to a key: a sheet's column named after the owner is their decision column (lib/sheet-cells.mjs). */
export const ME_KEY = String(ME).normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ı/g, "i").toLowerCase()
  .replace(/[^a-z0-9#]+/g, " ").trim();

/** The cockpit's public address (owner file publicUrl, or MANA_PUBLIC_URL), "" when it has none. */
export function publicUrl(env = process.env, file = OWNER.file) {
  const ok = (v) => (typeof v === "string" && /^https?:\/\/[^\s/]+/i.test(v.trim()) ? v.trim().replace(/\/+$/, "") : "");
  if (ok(env.MANA_PUBLIC_URL)) return ok(env.MANA_PUBLIC_URL);
  try {
    return ok(JSON.parse(readFileSync(file, "utf8"))?.publicUrl);
  } catch {
    return "";
  }
}
