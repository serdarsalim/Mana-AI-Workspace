// Which WhatsApp account and which chat whatsapp_draft means (docs/decisions/0073).
//
// Two watchers can run on this machine (tools/whatsapp, docs/decisions/0053): the owner's account and Mana's own,
// each with its folder, its port and its own list of chats a draft may go to (groups.json: the watched chats and
// sendTo). An agent's text goes out from Mana's account, the owner's own words from his. This file reads both lists
// from the watchers' files and finds the chat a caller named in the chosen one.
//
// The watcher stays the gate: whatsapp_draft sends it a name taken from its own list, and it checks that name again,
// exactly, before it keeps a draft. Nothing here can make a chat sendable that the watcher doesn't allow.
//
// A caller rarely knows a chat's exact spelling ("Alex and Mana" for "Alex ve Mana"), so resolveChat is forgiving,
// but only ever among the chats of that one list, and it refuses when two of them fit.
//
// Pure but for accountChats and manaPort, which read. whatsapp-chats.test.js covers it.
import { promises as fs } from "node:fs";
import path from "node:path";

/** The watchers' loopback ports when nothing sets them (tools/whatsapp/lib/env.mjs PORTS). */
export const PORTS = { owner: 8846, mana: 8847 };
/** The folder of Mana's own account, beside the owner's (tools/whatsapp/lib/env.mjs manaHome). */
export const manaHome = (ownerHome) => `${ownerHome}-mana`;

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return null; }
}

/** Where Mana's own watcher listens: WA_PORT in its env file, else 8847 (lib/mana-account.mjs readManaAccount). */
export async function manaPort(ownerHome) {
  const text = await fs.readFile(path.join(manaHome(ownerHome), "env"), "utf8").catch(() => "");
  const n = Number(/^(?:export\s+)?WA_PORT\s*=\s*["']?(\d+)["']?\s*$/m.exec(text)?.[1]);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : PORTS.mana;
}

const jidOf = (c) => String(c?.jid ?? "").trim().toLowerCase();
// A one-to-one chat: a contact's id, or a number and no group id (tools/whatsapp/lib/jid.mjs chatType).
const isContact = (c) => /@(?:c\.us|s\.whatsapp\.net|lid)$/.test(jidOf(c)) || (!jidOf(c).endsWith("@g.us") && String(c?.phone ?? "").replace(/\D/g, "").length >= 6);

/**
 * The chats an account's watcher lets a draft go to, from its groups.json (cfg) and state.json (state):
 * [{ name, title, watched, people }]. name: Mana's name for the chat, the one the watcher takes. title: WhatsApp's
 * own, when it differs. people: who wrote there in the messages the watcher keeps (never the account itself), and
 * for a one-to-one chat the contact.
 */
export function chatsOf(cfg, state) {
  const chats = new Map();
  const add = (c, watched) => {
    const o = c && typeof c === "object" ? c : { name: c };
    const name = typeof o.name === "string" ? o.name.trim() : "";
    if (!name || name.length > 100 || chats.has(name)) return;
    const title = typeof o.title === "string" && o.title.trim() && o.title.trim() !== name ? o.title.trim() : "";
    chats.set(name, { name, title, watched, people: isContact(o) ? [name, ...(title ? [title] : [])] : [] });
  };
  for (const g of Array.isArray(cfg?.groups) ? cfg.groups : []) add(g, true);
  for (const c of Array.isArray(cfg?.sendTo) ? cfg.sendTo : []) add(c, false);
  for (const m of Array.isArray(state?.messages) ? state.messages : []) {
    const chat = m && !m.out ? chats.get(m.group) : null;
    const who = String(m?.sender ?? "").replace(/^~\s*/, "").trim();
    if (chat && who && !chat.people.includes(who)) chat.people.push(who);
  }
  return [...chats.values()];
}

/**
 * An account's chats from its folder: { there, chats }. there: the account is set up on this machine (its folder
 * exists). chats: null when its groups.json can't be read, and then the watcher alone says what is allowed.
 */
export async function accountChats(home) {
  const there = await fs.stat(home).then((s) => s.isDirectory(), () => false);
  const cfg = there ? await readJson(path.join(home, "groups.json")) : null;
  if (!cfg || typeof cfg !== "object") return { there, chats: null };
  return { there, chats: chatsOf(cfg, await readJson(path.join(home, "state.json"))) };
}

/** What whatsapp_draft calls the owner's account: his first name in lower case ("alex"), else "owner". */
export function ownerAccountKey(firstName) {
  const key = String(firstName ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i").toLowerCase().replace(/[^a-z0-9]+/g, "");
  return key && key !== "mana" && key !== "theowner" ? key : "owner";
}

// ── finding a chat without its exact spelling ──
// Only ever among the chats handed in, an account's own list: a name that fits none of them finds nothing.

const fold = (s) => String(s ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i").toLowerCase();
/** A name's words: case and accents folded, and everything that isn't a letter or a digit ("&", "-", an emoji) a gap. */
const words = (s) => fold(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
const JOINERS = new Set(["and", "ve", "und"]);
/** The words that tell two names apart: without "and" / "ve", and "oe" for "ö" read as one ("Moewe", "Möwe"). */
function core(s) {
  const all = words(s);
  const kept = all.filter((w) => !JOINERS.has(w));
  return (kept.length ? kept : all).map((w) => w.replace(/([aou])e/g, "$1"));
}
const tight = (s) => words(s).join(" ");
const loose = (s) => core(s).join(" ");
const namesOf = (c) => (c.title ? [c.name, c.title] : [c.name]);

/**
 * The chat a caller means by asked, among chats (chatsOf):
 *   { chat, how: "name" }              that very name
 *   { chat, how: "spelling" }          the one chat whose name or WhatsApp title is the same but for case, accents,
 *                                      punctuation and "and" / "ve" / "&"
 *   { chat, how: "person", who }       the one chat where somebody of that name writes (a first name is enough)
 *   { many, how }                      several fit that way: the caller has to say which
 *   { people: [{ chat, who }] }        only with people: false, a name that would have been found by who writes there
 *   { none: true }
 * people: false keeps a person's name from picking the chat: for a message that goes out with nobody looking at
 * where it lands.
 */
export function resolveChat(asked, chats, { people = true } = {}) {
  const name = String(asked ?? "").trim();
  const exact = chats.find((c) => c.name === name);
  if (exact) return { chat: exact, how: "name" };
  for (const key of [tight, loose]) {
    const want = key(name);
    const hits = want ? chats.filter((c) => namesOf(c).some((n) => key(n) === want)) : [];
    if (hits.length === 1) return { chat: hits[0], how: "spelling" };
    if (hits.length > 1) return { many: hits, how: "spelling" };
  }
  const want = core(name);
  const hits = [];
  for (const c of want.length ? chats : []) {
    const who = c.people.find((p) => { const has = core(p); return want.every((w) => has.includes(w)); });
    if (who) hits.push({ chat: c, who });
  }
  if (!hits.length) return { none: true };
  if (!people) return { people: hits };
  return hits.length === 1 ? { chat: hits[0].chat, how: "person", who: hits[0].who } : { many: hits.map((h) => h.chat), how: "person" };
}

/** How many single-letter changes turn a into b, counted up to max + 1. */
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** The chats nearest to a name that fits none: shared words, a word's start, a typo, or somebody who writes there. */
export function closest(asked, chats, max = 5) {
  const want = core(asked);
  if (!want.length) return [];
  const near = (w, has) => has.includes(w) ? 3 : has.some((h) => w.length >= 3 && h.length >= 3 && (h.startsWith(w) || w.startsWith(h))) ? 2
    : has.some((h) => w.length >= 4 && distance(w, h, 2) <= (w.length >= 8 ? 2 : 1)) ? 2 : 0;
  const score = (c) => {
    const byName = Math.max(...namesOf(c).map((n) => { const has = core(n); return want.reduce((sum, w) => sum + near(w, has), 0); }));
    const byPeople = Math.max(0, ...c.people.map((p) => { const has = core(p); return want.filter((w) => has.includes(w)).length; }));
    return byName * 2 + byPeople;
  };
  return chats.map((c, i) => ({ c, i, s: score(c) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, max).map((x) => x.c);
}

/** Chat names for a sentence: "A", "B" and 3 more. */
export function nameList(chats, max = 30) {
  if (!chats.length) return "none";
  const shown = chats.slice(0, max).map((c) => `"${c.name}"`).join(", ");
  return chats.length > max ? `${shown} and ${chats.length - max} more` : shown;
}
