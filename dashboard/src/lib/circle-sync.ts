// Circles from what Mana already sees: the WhatsApp chats the owner watches, and his calendar. A person is linked to
// one WhatsApp name. The days they talked and met go into circle_touches, and their WhatsApp photo fills in when he
// hasn't chosen one. No AI, nothing is sent, and no chat is opened: this reads the watcher's files. A chat he doesn't
// watch tells Circles nothing from here (why: docs/decisions/0079-circles-from-watched-chats.md): those days
// come from the WhatsApp app on his laptop, sent by tools/circle/laptop/whatsapp-days.mjs (saveLaptopDays below).

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { CalendarEvent } from "../types";
import { linkablePeople, saveTouches, setWhatsappPhoto, type LinkablePerson } from "./circle";
import { manaHome, parseEnvFile } from "./whatsapp";
import { chatType, cleanPhone, phoneOf } from "./whatsapp-model";
import { localYmd } from "./zone";

interface Message { id?: unknown; group?: unknown; sender?: unknown; ts?: unknown; seenAt?: unknown; out?: unknown; text?: unknown }
interface Chat { name: string; title: string; direct: boolean; phone: string | null }
export interface WaData {
  chats: Chat[];
  manaNames: Set<string>; // Mana's own name, which also turns up as a sender in the groups it's in
  messages: Message[];
  avatars: Record<string, { key?: string } | undefined>;
  faces: Record<string, Record<string, { key?: string } | undefined> | undefined>;
}
/** A name in his watched chats a person can be linked to, and where it's from. */
export interface WaName { name: string; phone: string | null; chats: string[] }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const own = <T>(o: Record<string, T | undefined>, key: string): T | undefined => (Object.hasOwn(o, key) ? o[key] : undefined);
const json = (file: string): unknown => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };

/** A name as it's compared: "Deniz Gürsoy" and "deniz gursoy" are one. */
export function sameName(v: string): string {
  return v.toLowerCase().replace(/ı/g, "i").normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** The watched chats and what's kept of them, or null when the watcher has no folder here. Mana's own account and his
 *  chats with it are left out: Mana is not somebody he keeps in touch with. */
export function readWhatsapp(home: string): WaData | null {
  const groups = json(join(home, "groups.json"));
  const state = json(join(home, "state.json"));
  if (!isObject(groups) || !Array.isArray(groups.groups) || !isObject(state)) return null;
  let mana: string | null = null;
  try { mana = cleanPhone(parseEnvFile(readFileSync(join(manaHome(home), "env"), "utf8")).WA_PHONE); } catch { /* no account of its own */ }
  const all = groups.groups.filter(isObject).map((g): Chat => ({
    name: String(g.name ?? ""), title: String(g.title ?? g.name ?? ""), direct: chatType(g) === "contact", phone: phoneOf(g),
  })).filter((c) => c.name);
  const isMana = (c: Chat) => !!mana && c.phone === mana;
  return {
    chats: all.filter((c) => !isMana(c)), manaNames: new Set(all.filter(isMana).flatMap((c) => [sameName(c.name), sameName(c.title)])),
    messages: Array.isArray(state.messages) ? (state.messages as Message[]) : [],
    avatars: isObject(state.avatars) ? (state.avatars as WaData["avatars"]) : {},
    faces: isObject(state.faces) ? (state.faces as WaData["faces"]) : {},
  };
}

/** Everybody he could mean: the contacts whose chat he watches, and who writes in the groups he watches. */
export function waNames(d: WaData): WaName[] {
  const out = new Map<string, WaName>();
  const add = (name: string, chat: string, phone: string | null) => {
    const key = sameName(name);
    if (!key || d.manaNames.has(key)) return;
    const was = out.get(key);
    if (!was) out.set(key, { name, phone, chats: [chat] });
    else { if (!was.chats.includes(chat)) was.chats.push(chat); was.phone ??= phone; }
  };
  for (const c of d.chats) if (c.direct) add(c.name, c.name, c.phone);
  const groups = new Set(d.chats.filter((c) => !c.direct).map((c) => c.name));
  for (const m of d.messages) if (!m.out && groups.has(String(m.group))) add(String(m.sender ?? ""), String(m.group), null);
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The WhatsApp name a person is linked to: the one he picked ("" is his no), else the one that is surely theirs: the
 *  same number, or the same full name. A first name alone is never enough. */
export function linkOf(p: Pick<LinkablePerson, "name" | "phone" | "wa_name">, names: WaName[]): WaName | null {
  if (p.wa_name != null) return names.find((n) => sameName(n.name) === sameName(p.wa_name!)) ?? null;
  const phone = cleanPhone(p.phone);
  const byPhone = phone ? names.find((n) => n.phone === phone) : undefined;
  if (byPhone) return byPhone;
  const name = sameName(p.name);
  return name.includes(" ") ? names.find((n) => sameName(n.name) === name) ?? null : null;
}

/** Whether a link found earlier still holds when its name isn't in the chats any more (messages are kept 30 days, and he
 *  can stop watching a chat): the days it brought stay, unless he unlinked them or the person got another name. */
const stillTheirs = (p: LinkablePerson): boolean => sameName(p.wa_link ?? "") === sameName(p.wa_name ?? p.name) || (p.wa_name == null && !!p.phone);

/** The days they talked, each with its last message's time (unix seconds). In their own chat any message counts. In a
 *  group it takes both of them writing there that day, since being in one group isn't talking. What Mana wrote for him
 *  doesn't count. */
export function talkDays(d: WaData, name: string, zone: string): Map<string, number> {
  const who = sameName(name);
  const direct = new Set(d.chats.filter((c) => c.direct && [c.name, c.title].some((n) => sameName(n) === who)).map((c) => c.name));
  const groups = new Set(d.chats.filter((c) => !c.direct).map((c) => c.name));
  const days = new Map<string, number>();
  const inGroups = new Map<string, { his: boolean; at: number }>();
  for (const m of d.messages) {
    const chat = String(m.group);
    const at = Math.floor((Number(m.ts) || Number(m.seenAt) || 0) / 1000);
    if (!at || (m.out && /^Mana:/.test(String(m.text ?? "")))) continue;
    const day = localYmd(at, zone);
    if (direct.has(chat)) days.set(day, Math.max(days.get(day) ?? 0, at));
    else if (groups.has(chat) && (m.out || sameName(String(m.sender ?? "")) === who)) {
      const key = `${chat}\n${day}`;
      const was = inGroups.get(key) ?? { his: false, at: 0 };
      inGroups.set(key, m.out ? { ...was, his: true } : { ...was, at: Math.max(was.at, at) });
    }
  }
  for (const [key, g] of inGroups) {
    const day = key.slice(key.indexOf("\n") + 1);
    if (g.his && g.at) days.set(day, Math.max(days.get(day) ?? 0, g.at));
  }
  return days;
}

/** One person's days as the owner's laptop sends them: who, the chat's name there, and the last contact of each day. */
export interface LaptopDays { id: number; chat: string; at: number[] }
const FIRST = Date.UTC(2009, 0, 1) / 1000; // WhatsApp's first year: anything older is a wrong clock

/** What the laptop sent, checked, or null when it isn't that. */
export function readLaptopDays(v: unknown, nowSec: number): LaptopDays[] | null {
  if (!Array.isArray(v) || v.length > 2000) return null;
  const out: LaptopDays[] = [];
  for (const r of v) {
    if (!isObject(r) || !Number.isInteger(r.id) || typeof r.chat !== "string" || !sameName(r.chat) || r.chat.length > 200 || !Array.isArray(r.at)) return null;
    if (!r.at.every((t) => Number.isInteger(t) && (t as number) > FIRST && (t as number) < nowSec + 86400)) return null;
    out.push({ id: r.id as number, chat: r.chat, at: r.at as number[] });
  }
  return out;
}

/** Notes the days from the WhatsApp app on the owner's laptop, which has the chats Mana doesn't watch too. His no and
 *  his pick count here as they do for a watched chat, and so does a link that's already there. Returns how many people
 *  got something new. Call it as the owner. (why: docs/decisions/0097-circles-from-the-laptops-whatsapp.md) */
export function saveLaptopDays(rows: LaptopDays[], zone: string): number {
  const people = new Map(linkablePeople().map((p) => [p.id, p]));
  let changed = 0;
  for (const r of rows) {
    const p = people.get(r.id);
    const who = sameName(r.chat);
    if (!p || (p.wa_name != null && sameName(p.wa_name) !== who)) continue;
    const linked = !!p.wa_link && sameName(p.wa_link) === who;
    if (p.wa_link && !linked && stillTheirs(p)) continue;
    const days = new Map<string, number>();
    for (const t of r.at) { const day = localYmd(t, zone); days.set(day, Math.max(days.get(day) ?? 0, t)); }
    // The name as it's already written there: another spelling of it would first take its days and photo away.
    if (saveTouches(p.id, "whatsapp", linked ? p.wa_link : r.chat, days)) changed++;
  }
  return changed;
}

/** The key of their photo in the watcher's files: their own chat's, else the one beside their messages in a group. */
export function photoKey(d: WaData, name: string): string | null {
  const who = sameName(name);
  for (const c of d.chats) if (c.direct && [c.name, c.title].some((n) => sameName(n) === who)) { const key = own(d.avatars, c.name)?.key; if (key) return key; }
  for (const c of d.chats) if (!c.direct) for (const [sender, face] of Object.entries(own(d.faces, c.name) ?? {})) if (sameName(sender) === who && face?.key) return face.key;
  return null;
}

// More guests than this is an event, not meeting somebody.
const MAX_GUESTS = 8;

/** Who he met in these calendar events, once they're over: a guest by email or full name, or a full name in the title. */
export function metAt(people: LinkablePerson[], events: CalendarEvent[], nowMs: number, zone: string): Array<{ person: number; day: string; at: number }> {
  const out: Array<{ person: number; day: string; at: number }> = [];
  for (const e of events) {
    const at = Math.floor(Date.parse(e.start) / 1000);
    if (!at || !(Date.parse(e.end) <= nowMs) || e.myResponse === "declined") continue;
    const guests = e.attendees.filter((a) => !a.self);
    if (guests.length > MAX_GUESTS) continue;
    const title = ` ${sameName(e.title)} `;
    for (const p of people) {
      const name = sameName(p.name);
      const full = name.includes(" ");
      const guest = guests.find((g) => (p.email && g.email.toLowerCase() === p.email.trim().toLowerCase()) || (full && !!g.name && sameName(g.name) === name));
      if (guest ? guest.response !== "declined" : full && title.includes(` ${name} `)) out.push({ person: p.id, day: localYmd(at, zone), at });
    }
  }
  return out;
}

/** What a photo's bytes are, or null when they aren't a picture the page can show. */
export function photoType(b: Buffer): string | null {
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b.subarray(1, 4).toString("latin1") === "PNG") return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

export interface SyncDeps {
  home: string; // the owner's watcher folder
  zone: string;
  file: (key: string) => Promise<Buffer>; // a photo, from the watcher
  week: () => Promise<CalendarEvent[]>; // his meetings, this week's and last week's; [] when it isn't the real calendar
  now?: () => number;
  changed?: () => void; // somebody got a new day or another link: an open page reads again
}

const MAX_PHOTO = 400 * 1024;
const PHOTO_RETRY_MS = 10 * 60_000;
const CALENDAR_EVERY_MS = 6 * 3600_000;

/** Keeps Circles in step. whatsapp() does its work only when a watcher file or a person's link changed; the rest runs in
 *  the background and never throws. Call it as the owner. */
export function createCircleSync(deps: SyncDeps) {
  const now = deps.now ?? Date.now;
  let seen = "";
  let calendarAt = 0;
  const failed = new Map<string, number>();
  const stamp = (f: string): number => { try { return statSync(join(deps.home, f)).mtimeMs; } catch { return 0; } };

  async function photos(due: Array<{ id: number; key: string }>): Promise<void> {
    for (const { id, key } of due) {
      if (now() - (failed.get(key) ?? -Infinity) < PHOTO_RETRY_MS) continue;
      try {
        const bytes = await deps.file(key);
        const type = photoType(bytes);
        if (!type || bytes.length > MAX_PHOTO) throw new Error("not a photo the page can show");
        setWhatsappPhoto(id, key, `data:${type};base64,${bytes.toString("base64")}`);
      } catch { failed.set(key, now()); /* the watcher is down or the file is gone: tried again later, and the page shows what it has */ }
    }
  }

  return {
    /** The names he can link somebody to. */
    names(): WaName[] { const d = readWhatsapp(deps.home); return d ? waNames(d) : []; },
    whatsapp(): Promise<void> {
      const people = linkablePeople();
      const at = `${stamp("state.json")}|${stamp("groups.json")}|${people.map((p) => `${p.id}:${p.name}:${p.phone ?? ""}:${p.wa_name ?? "?"}`).join()}`;
      const same = at === seen;
      seen = at;
      const d = same ? null : readWhatsapp(deps.home);
      if (!d) return Promise.resolve();
      const names = waNames(d);
      const due: Array<{ id: number; key: string }> = [];
      let news = false;
      for (const p of people) {
        const link = linkOf(p, names);
        if (!link) { if (p.wa_link && !stillTheirs(p)) news = saveTouches(p.id, "whatsapp", null, new Map()) || news; continue; }
        news = saveTouches(p.id, "whatsapp", link.name, talkDays(d, link.name, deps.zone)) || news;
        const key = photoKey(d, link.name);
        if (key && key !== p.wa_photo_key) due.push({ id: p.id, key });
      }
      if (news) deps.changed?.();
      // A photo that couldn't be had now is due again at the next message.
      return photos(due);
    },
    async calendar(): Promise<void> {
      if (now() - calendarAt < CALENDAR_EVERY_MS) return;
      calendarAt = now();
      try {
        const met = metAt(linkablePeople(), await deps.week(), now(), deps.zone);
        for (const m of met) saveTouches(m.person, "calendar", undefined, new Map([[m.day, m.at]]));
      } catch (e) { console.error(`[circle] the calendar can't be read: ${e instanceof Error ? e.message : String(e)}`); }
    },
  };
}
