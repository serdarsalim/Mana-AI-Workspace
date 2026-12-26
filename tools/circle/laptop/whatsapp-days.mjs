#!/usr/bin/env node
// Circles from the WhatsApp app on the owner's Mac: on which days they were in touch with somebody. It reads the app's
// own database (read-only, no chat is opened, nothing is marked read), finds the chats of the people who are in Circles,
// and sends Mana those people's days. No message, no phone number and nobody who isn't in Circles leaves this Mac.
// (why: docs/decisions/0097-circles-from-the-laptops-whatsapp.md)
//
//   node whatsapp-days.mjs           send all their days
//   node whatsapp-days.mjs --ready   exit 0 when that can work from here and now, else say why and exit 1
//   node whatsapp-days.mjs --print   show what would be sent, and send nothing
//
// mana-circle-whatsapp starts it once a day, from the Claude app. macOS lets that app read other apps' data, and refuses
// a plain launchd job without asking: "unable to open database file".
// Env: MANA_COCKPIT_URL (the cockpit's address, in ~/.mana/env), and for tests MANA_WHATSAPP_DATA (the app's folder).

import { closeSync, openSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const DATA = process.env.MANA_WHATSAPP_DATA || path.join(homedir(), "Library/Group Containers/group.net.whatsapp.WhatsApp.shared");
const SEND = "/api/circle/whatsapp-days";
const APPLE = 978307200; // the app counts seconds from 2001
const QUIET = 3 * 86400; // no message from anybody for this long: the app isn't linked or isn't open
const MIN_CALL = 30; // seconds; shorter is a missed call or a "call you back"
// Not somebody talking: group events, the encryption notice, a deleted message, a missed call's line in the chat.
const NOT_TALK = "6, 10, 14, 59";

/** A name as it's compared: "Deniz Gürsoy" and "deniz gursoy" are one. The same as sameName in lib/circle-sync.ts. */
function sameName(v) {
  return String(v ?? "").toLowerCase().replace(/ı/g, "i").normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
const digits = (v) => String(v ?? "").replace(/\D/g, "").replace(/^00/, "");

/** A person's chats: the name the owner picked ("" is their no), else the link that's there, else the same number, else
 *  the same full name. A first name alone is never enough. One name can have two chats, after a new number. */
function chatsOf(person, chats) {
  if (person.wa_name === "") return [];
  const named = (n) => chats.filter((c) => sameName(c.name) === sameName(n));
  if (person.wa_name != null) return named(person.wa_name);
  if (person.wa_link) return named(person.wa_link);
  const phone = digits(person.phone);
  const byPhone = phone.length >= 8 ? chats.filter((c) => c.phone === phone) : [];
  if (byPhone.length) return byPhone;
  return sameName(person.name).includes(" ") ? named(person.name) : [];
}

const open = (file) => new DatabaseSync(path.join(DATA, file), { readOnly: true });
const localDay = (at) => { const d = new Date(at * 1000); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

/** The one-to-one chats, each with the last contact of every day: a message either way, or a call that was answered.
 *  What Mana wrote for the owner doesn't count. */
function readChats() {
  const db = open("ChatStorage.sqlite");
  const chats = new Map(); // the app's id for a chat → it
  const byJid = new Map();
  const note = (chat, at) => { const day = localDay(at); chat.days.set(day, Math.max(chat.days.get(day) ?? 0, at)); };
  try {
    for (const r of db.prepare(`SELECT Z_PK AS id, ZPARTNERNAME AS name, ZCONTACTJID AS jid FROM ZWACHATSESSION WHERE ZSESSIONTYPE = 0`).all()) {
      const chat = { name: r.name ?? "", phone: /^\d+@s\.whatsapp\.net$/.test(r.jid ?? "") ? digits(r.jid) : "", days: new Map() };
      chats.set(r.id, chat);
      if (r.jid) byJid.set(r.jid, chat);
    }
    const said = db.prepare(`SELECT ZCHATSESSION AS chat, CAST(ZMESSAGEDATE AS INTEGER) AS at FROM ZWAMESSAGE
      WHERE ZMESSAGEDATE > 0 AND ZMESSAGETYPE NOT IN (${NOT_TALK}) AND NOT (ZISFROMME = 1 AND COALESCE(ZTEXT, '') LIKE 'Mana:%')`);
    for (const r of said.all()) { const chat = chats.get(r.chat); if (chat) note(chat, r.at + APPLE); }
  } finally { db.close(); }

  // A call names its caller by number or by WhatsApp's own id; the contacts say which two are one person.
  const contacts = open("ContactsV2.sqlite");
  try {
    for (const c of contacts.prepare(`SELECT ZWHATSAPPID AS jid, ZLID AS lid FROM ZWAADDRESSBOOKCONTACT WHERE ZWHATSAPPID IS NOT NULL AND ZLID IS NOT NULL`).all()) {
      const chat = byJid.get(c.jid) ?? byJid.get(c.lid);
      if (chat) { byJid.set(c.jid, chat); byJid.set(c.lid, chat); chat.phone ||= /@s\.whatsapp\.net$/.test(c.jid) ? digits(c.jid) : ""; }
    }
  } finally { contacts.close(); }
  const calls = open("CallHistory.sqlite");
  try {
    const answered = calls.prepare(`SELECT p.ZJIDSTRING AS jid, CAST(e.ZDATE AS INTEGER) AS at FROM ZWACDCALLEVENT e
      JOIN ZWACDCALLEVENTPARTICIPANT p ON p.Z1PARTICIPANTS = e.Z_PK
      WHERE e.ZDATE > 0 AND e.ZDURATION >= ${MIN_CALL} AND COALESCE(e.ZGROUPJIDSTRING, '') = ''`);
    for (const r of answered.all()) { const chat = byJid.get(r.jid); if (chat) note(chat, r.at + APPLE); }
  } finally { calls.close(); }
  return [...chats.values()];
}

/** The newest message or call there is, from anybody. */
function newest() {
  const one = (file, sql) => { const db = open(file); try { return db.prepare(sql).get().at ?? 0; } finally { db.close(); } };
  return Math.max(
    one("ChatStorage.sqlite", `SELECT CAST(MAX(ZMESSAGEDATE) AS INTEGER) AS at FROM ZWAMESSAGE`),
    one("CallHistory.sqlite", `SELECT CAST(MAX(ZDATE) AS INTEGER) AS at FROM ZWACDCALLEVENT`),
  ) + APPLE;
}

/** What goes to Mana: each person in Circles with a chat here, and their days. */
function daysToSend(people, chats) {
  const out = [];
  for (const p of people) {
    const theirs = chatsOf(p, chats);
    const days = new Map();
    for (const c of theirs) for (const [day, at] of c.days) days.set(day, Math.max(days.get(day) ?? 0, at));
    if (days.size) out.push({ id: p.id, chat: theirs[0].name, at: [...days.values()].sort((a, b) => a - b) });
  }
  return out;
}

/** Why a send can't work for now, or "". It's where and when this runs, so the starter tries again later and nobody gets
 *  a card for it. Anything else that's wrong is left to the send itself, which fails on it and says so. */
async function notNow() {
  try {
    // An empty send changes nothing: 400 where Mana takes the days, 404 from a version that doesn't yet.
    const { status } = await fetch(process.env.MANA_COCKPIT_URL + SEND, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(20_000) });
    if (status === 404) return "this version of Mana doesn't take the days yet";
    if (status >= 500) return `Mana answered ${status}`;
  } catch { return "Mana can't be reached"; }
  try { closeSync(openSync(path.join(DATA, "ChatStorage.sqlite"), "r")); } catch (e) {
    if (e.code === "EPERM" || e.code === "EACCES") return "macOS doesn't let the app that started this read WhatsApp's files";
  }
  return "";
}

async function api(p, body) {
  const base = process.env.MANA_COCKPIT_URL;
  if (!base) throw new Error("MANA_COCKPIT_URL isn't set: put the cockpit's address in ~/.mana/env");
  for (let tries = 1; ; tries++) {
    try {
      const r = await fetch(base + p, { ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000) });
      if (r.ok) return await r.json();
      throw Object.assign(new Error(`Mana answered ${r.status} to ${p}`), { final: r.status < 500 });
    } catch (e) {
      if (e.final || tries === 3) throw e;
      await new Promise((done) => setTimeout(done, tries * 5000)); // the way to the server drops packets some evenings
    }
  }
}

async function main(flag) {
  if (flag === "--ready") {
    const why = await notNow();
    if (why) console.log(`circle-whatsapp: not now, ${why}`);
    return why ? 1 : 0;
  }
  const last = newest();
  if (Date.now() / 1000 - last > QUIET) throw new Error(`WhatsApp on this Mac has had no message since ${new Date(last * 1000).toISOString().slice(0, 10)}: open it and check it's still linked`);
  const { people } = await api("/api/circle");
  const send = daysToSend(people, readChats());
  if (flag === "--print") {
    const names = new Map(people.map((p) => [p.id, p.name]));
    for (const s of send) console.log(`${names.get(s.id)} <- ${s.chat}: ${s.at.length} days, last ${localDay(s.at.at(-1))}`);
    console.log(`${send.length} of ${people.length} people, ${JSON.stringify({ people: send }).length} bytes. Nothing was sent.`);
    return 0;
  }
  const { changed } = send.length ? await api(SEND, { people: send }) : { changed: 0 };
  console.log(`circle-whatsapp: sent the days of ${send.length} people, something new for ${changed}`);
  return 0;
}

main(process.argv[2]).then((code) => { process.exitCode = code; }, (e) => {
  console.error(`circle-whatsapp: ${e.message}`);
  process.exitCode = 1;
});
