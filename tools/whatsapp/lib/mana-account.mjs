// Mana's own WhatsApp account (docs/decisions/0053), a second watcher beside the owner's with its own folder, port and
// Chrome. This file has what the two need from each other and what differs on Mana's side. Pure but for readManaAccount.
//
// - Mana's account has no picked list: every chat in WhatsApp's chat list is watched (newChats finds them, watcher.mjs
//   writes them into its groups.json), and Mana answers in all of them.
// - The owner's watcher reads Mana's list (readManaAccount), so in a chat Mana is in itself, it never answers from the
//   owner's account too (manaIsIn), and it knows Mana's messages there (writtenByMana).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chatType, cleanPhone, phoneOf, waTitle } from "./jid.mjs";
import { sameTitle } from "./title.mjs";
import { manaHome, readEnvFile } from "./env.mjs";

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
    out.push({ name, sheetEnabled: false, ...(phone ? { phone } : {}) });
  }
  return out;
}

/** An entry as Mana's own account uses it: it always answers, and does none of the owner's work (sheet, tasks, notes,
 *  drafts, transcripts). */
export const ownEntry = (g) => ({ ...g, manaAnswers: true, draftAnswers: false, sheetEnabled: false, tasksEnabled: false, notesEnabled: false, transcribe: undefined });

/** What the owner's watcher knows of Mana's account: { chats: its entries, phone: its number (WA_PHONE in its env file) }. */
export function readManaAccount(home) {
  const dir = manaHome(home);
  let chats = [];
  try {
    const data = JSON.parse(readFileSync(join(dir, "groups.json"), "utf8"));
    if (Array.isArray(data?.groups)) chats = data.groups.filter((g) => typeof g?.name === "string");
  } catch { /* no account of its own yet, or a file being written: the next read has it */ }
  return { chats, phone: cleanPhone(readEnvFile(join(dir, "env")).WA_PHONE) };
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
