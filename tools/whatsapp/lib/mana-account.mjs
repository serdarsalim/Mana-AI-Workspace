// Mana's own WhatsApp account (docs/decisions/0053), a second watcher beside the owner's with its own folder, port and
// Chrome. This file has what the two need from each other and what differs on Mana's side. Pure but for the three that read.
//
// - Mana's account has no picked list: every chat in WhatsApp's chat list is watched (newChats finds them, watcher.mjs
//   writes them into its groups.json), and Mana answers in the ones the owner lets in (gate.mjs).
// - The owner's watcher reads Mana's list (readManaAccount), so in a chat Mana is in itself, it never answers from the
//   owner's account too (manaIsIn), and it knows Mana's messages there (writtenByMana).
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { chatType, cleanPhone, phoneOf, waTitle } from "./jid.mjs";
import { sameTitle } from "./title.mjs";
import { foldEntry } from "./chat-entry.mjs";
import { normalizeState } from "./state.mjs";
import { PORTS, manaHome, readEnvFile } from "./env.mjs";

/** How far back a chat Mana just found may have called it: whoever adds Mana to a group and writes to it at once is
 *  answered, and what the group said before that isn't. */
export const NEW_CHAT_MS = 10 * 60_000;
export const MAX_CHATS = 200;

// Rows that aren't chats with people: WhatsApp's own announcements, its AI, and the account's chat with itself.
const NOT_PEOPLE = /^(?:whatsapp(?: business)?|meta ai)$|\((?:you|siz|sen)\)$/i;

/** The chats in WhatsApp's list that groups.json doesn't have yet, as entries for it. rows: JS_RECENT_CHATS's results. */
export function newChats(groups, rows) {
  const out = [];
  for (const row of rows || []) {
    const name = String(row?.name ?? "").trim();
    if (!name || name.length > 100 || NOT_PEOPLE.test(name) || groups.length + out.length >= MAX_CHATS) continue;
    if ([...groups, ...out].some((g) => sameTitle(waTitle(g), name) || String(g.name).trim() === name)) continue;
    const phone = cleanPhone(name);
    out.push({ name, ...(phone ? { phone } : {}) });
  }
  return out;
}

/** An entry as Mana's own account uses it: it answers where the owner let it in (lib/gate.mjs), and does none of his work
 *  (issues, tasks, voice notes). */
export const ownEntry = (g) => ({ ...foldEntry(g).entry, replies: "live", voice: "me" });

/** The chats in an account's folder, as entries: for the other account, which only reads them. */
export function readChats(dir) {
  try {
    const data = JSON.parse(readFileSync(join(dir, "groups.json"), "utf8"));
    if (Array.isArray(data?.groups)) return data.groups.filter((g) => typeof g?.name === "string").map((g) => foldEntry(g).entry);
  } catch { /* no such account yet, or a file being written: the next read has it */ }
  return [];
}

/** The other account's state.json, only ever read: → () => { messages, renamed, gate }, from memory while the file is the
 *  same. Nothing in it when it can't be read. */
export function stateReader(dir) {
  const file = join(dir, "state.json");
  let had = { key: "", state: {} };
  return () => {
    try {
      const { mtimeMs, size } = statSync(file);
      const key = `${mtimeMs}/${size}`;
      if (key !== had.key) had = { key, state: normalizeState(JSON.parse(readFileSync(file, "utf8"))) };
    } catch { /* as it was last */ }
    return had.state;
  };
}

/** What the owner's watcher knows of Mana's account: { chats: its entries, phone: its number (WA_PHONE in its env file),
 *  port: its watcher's (WA_PORT there) }. */
export function readManaAccount(home) {
  const dir = manaHome(home);
  const env = readEnvFile(join(dir, "env"));
  return { chats: readChats(dir), phone: cleanPhone(env.WA_PHONE), port: Number(env.WA_PORT) || PORTS.mana };
}

/** Whether Mana's own account is in this chat of the owner's: the owner's chat with Mana itself, or a group both are in.
 *  WhatsApp Web shows no group's id, so a group is known by its title, as everywhere here. */
export function manaIsIn(g, { chats, phone }) {
  if (phone && phoneOf(g) === phone) return true;
  if (chatType(g) === "contact") return false;
  return chats.some((c) => chatType(c) !== "contact" && sameTitle(waTitle(c), waTitle(g)));
}

/** Whether a message in the owner's chat came from Mana's own account: its number, or its name there. */
export function writtenByMana(m, { phone }) {
  if (m?.out) return false;
  const who = String(m?.sender ?? "").replace(/^~\s*/, "").trim();
  return /^mana$/i.test(who) || (!!phone && cleanPhone(who) === phone);
}
