// Who is writing, in any WhatsApp chat Mana is in (docs/decisions/0110). Circles is the one list of people, so somebody
// in it is the same person in every chat, on the owner's account and on Mana's own.
//
// Two things keep one chat's talk out of another, and neither is a sentence asking Claude to be discreet:
// - KnownPerson is all that ever leaves this file for a chat: name, role, company, languages and how to address them, each
//   cut down to that by its own rule. Notes, to-dos, other details, what Projects has on them and when they last talked
//   aren't in the type, and what somebody said anywhere isn't read into it.
// - Only people who write in the chat's own thread are looked up.
//
// Who somebody is: by number first. WhatsApp Web shows a group's member under the name the account saved them by, or
// their number when it saved none, or "~" and a name they chose themselves; never an id. So:
// 1. Their number, as shown, or that of the one contact chat with this very full name on the same account.
// 2. On the owner's account, the name his own phone saved them by, when Circles is linked to it (0079, 0097). A message in a
//    group both accounts are in has the same id on each, so what his account calls its sender counts on Mana's too.
// 3. His yes to a suggestion (samePerson).
// A first name alone, a name they chose themselves, and a name that fits two people never say who somebody is.

import { circlePeople, listFacts, suggestSame, type CirclePerson, type FactRow } from "./circle";
import { sameName, readWhatsapp, type WaData } from "./circle-sync";
import { listClients } from "./clients";
import { OWNER } from "./owner";
import { manaHome } from "./whatsapp";
import type { RoomRequest } from "./whatsapp-actions";
import { cleanPhone } from "./whatsapp-model";
import { keepGoing } from "./whatsapp-turns";

/** What goes with a person into any chat. shown: how this chat names them. */
export interface KnownPerson { shown: string[]; name: string; role?: string; company?: string; languages?: string[]; address?: string }

export type Candidate = CirclePerson & { facts: Array<Pick<FactRow, "label" | "value">>; client?: string };
/** The two accounts' chats, null for one that isn't there. */
export interface Accounts { owner: WaData | null; mana: WaData | null }
/** Somebody in Circles this sender may be, for the owner to say. label and value: the detail his yes puts on their page. */
export interface Maybe { person: number; name: string; shown: string; label: string; value: string }

const MARKS = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
const tidy = (v: unknown): string => String(v ?? "").replace(MARKS, "").normalize("NFC").replace(/\s+/g, " ").trim();
/** More than one word: a first name alone says nothing. */
const isFull = (name: string): boolean => sameName(name).includes(" ");
const only = <T>(list: T[]): T | null => (list.length === 1 ? list[0]! : null);
// A message's own id, the same on every account that got it (tools/whatsapp/lib/rooms.mjs messageId).
const messageId = (id: unknown): string => /^(?:true|false)_[^_]+_([^_]+)/.exec(String(id))?.[1] ?? String(id);

/** The detail that keeps his yes for a name in one chat, when WhatsApp shows no number there. */
export const sameIn = (chat: string): string => `Same person in "${tidy(chat)}"`;

// ── who somebody is ──────────────────────────────────────────────────────

/** Whether this name on the owner's own WhatsApp is theirs: the one he picked, the one Circles is linked to, or their own
 *  full name. "" is his no. */
function theirName(p: Candidate, name: string): boolean {
  if (!isFull(name)) return false;
  const key = sameName(name);
  if (p.wa_name != null) return sameName(p.wa_name) === key;
  return sameName(p.wa_link ?? "") === key || sameName(p.name) === key;
}

function byNumber(number: string, people: Candidate[], owner: WaData | null): Candidate | null {
  const theirs = people.filter((p) => cleanPhone(p.phone) === number);
  if (theirs.length) return only(theirs);
  // Nobody has the number on their page, but it may be a chat of the owner's that Circles is linked to.
  const names = (owner?.chats ?? []).filter((c) => c.direct && c.phone === number).flatMap((c) => [c.name, c.title]);
  return only(people.filter((p) => !cleanPhone(p.phone) && names.some((n) => theirName(p, n))));
}

/** Somebody by how one account shows them: the person, and the number when it's known. */
function onAccount(shown: string, d: WaData | null, own: boolean, people: Candidate[], owner: WaData | null): { person: Candidate | null; number: string | null } {
  if (!shown || shown.startsWith("~")) return { person: null, number: null };
  const contacts = isFull(shown) ? (d?.chats ?? []).filter((c) => c.direct && tidy(c.title) === shown) : [];
  if (contacts.length > 1) return { person: null, number: null };
  const number = cleanPhone(shown) ?? contacts[0]?.phone ?? null;
  if (number) return { person: byNumber(number, people, owner), number };
  return { person: own ? only(people.filter((p) => theirName(p, shown))) : null, number: null };
}

/** Everybody but the owner who writes in a chat's thread: who Mana knows, and who may be somebody it knows. */
export function whoIsHere(req: Pick<RoomRequest, "account" | "chat" | "thread">, people: Candidate[], accounts: Accounts): { known: Map<string, Candidate>; maybe: Maybe[] } {
  const here = accounts[req.account];
  const entry = here?.chats.find((c) => tidy(c.name) === tidy(req.chat));
  // The same group on the owner's account, by its title and then by the messages both have.
  const title = tidy(entry?.title ?? req.chat);
  const twins = req.account === "mana" && !entry?.direct ? new Set((accounts.owner?.chats ?? []).filter((c) => !c.direct && tidy(c.title) === title).map((c) => c.name)) : new Set<string>();
  const his = new Map(twins.size ? accounts.owner!.messages.filter((m) => !m.out && twins.has(String(m.group))).map((m) => [messageId(m.id), tidy(m.sender)]) : []);

  const senders = new Map<string, string[]>();
  for (const m of req.thread) if (!m.mine && !m.owner && tidy(m.sender)) senders.set(m.sender, [...(senders.get(m.sender) ?? []), m.id]);
  const known = new Map<string, Candidate>();
  const maybe: Maybe[] = [];
  for (const [sender, ids] of senders) {
    const shown = tidy(sender);
    const bare = shown.replace(/^~\s*/, "");
    // A chat with one person has their number, for whoever writes there under the chat's own title. A group the watcher took
    // for one has a number too, and nobody in it has the group's title.
    const theirs = !!entry?.direct && !!entry.phone && (shown === title || cleanPhone(shown) === entry.phone || (senders.size === 1 && cleanPhone(title) === entry.phone));
    const at = theirs ? { person: byNumber(entry!.phone!, people, accounts.owner), number: entry!.phone } : { person: null, number: null };
    const seen = at.number ? at : onAccount(shown, here, req.account === "owner", people, accounts.owner);
    const named = [...new Set(ids.map((id) => his.get(messageId(id))).filter((n): n is string => !!n))];
    const there = named.length === 1 ? onAccount(named[0]!, accounts.owner, true, people, accounts.owner) : { person: null, number: null };
    const number = seen.number ?? there.number;
    const found = [...new Set([seen.person, there.person].filter((p): p is Candidate => !!p))];
    // Two answers, two names on the owner's account, or another number than the person has: then nobody.
    const fits = (p: Candidate): boolean => !number || !cleanPhone(p.phone) || cleanPhone(p.phone) === number;
    const said = found.length || named.length > 1 ? null : only(people.filter((p) => p.facts.some((f) => f.label === sameIn(req.chat) && sameName(f.value) === sameName(bare))));
    const person = found.length > 1 || named.length > 1 ? null : found[0] ?? said;
    if (person && fits(person)) { known.set(sender, person); continue; }
    if (found.length || named.length > 1 || !isFull(bare) || cleanPhone(bare)) continue;
    const alike = only(people.filter((p) => sameName(p.name) === sameName(bare)));
    if (!alike || alike.wa_name === "" || !fits(alike)) continue;
    maybe.push({ person: alike.id, name: alike.name, shown, ...(number ? { label: "phone", value: number } : { label: sameIn(req.chat), value: bare }) });
  }
  return { known, maybe };
}

// ── what goes with them ──────────────────────────────────────────────────

/** A name, role or company as it's told in a chat: what stands before the first aside. "Buyer (pays late)" is "Buyer". */
function plain(v: string | null | undefined, max: number): string {
  const s = tidy(String(v ?? "").split(/\r?\n/)[0]).split(/\s*[([{,;:|]|\s[-–—]\s|–|—|(?<=\p{L}{3})(?<!\b(?:Prof|Assoc|Asst|Dipl|Ing))[.!?](?:\s|$)/u)[0]!.trim();
  return s.length <= max && /\p{L}/u.test(s) ? s : "";
}

const LANGUAGES = "ar az bg bn bs cs da de el en es et fa fi fr ga he hi hr hu id it ja ka ko ku lt lv ms nl no pa pl pt ro ru sk sl sq sr sv sw ta th tr uk ur vi zh".split(" ");
const LANGUAGE = new Map(["en", "tr", "de"].flatMap((as) => {
  const names = new Intl.DisplayNames([as], { type: "language" });
  const english = new Intl.DisplayNames(["en"], { type: "language" });
  return LANGUAGES.map((code): [string, string] => [sameName(names.of(code)!), english.of(code)!]);
}));
const LANGUAGE_LABEL = /^(?:languages?|speaks|language spoken|dil|diller|sprachen?)$/i;
const ADDRESS_LABEL = /^(?:address(?:ed)? as|how to address|hitap|hitap şekli|anrede)$/i;

/** Their languages by name alone: whatever else stands there about them stays. */
const languagesIn = (v: string): string[] => v.replace(/\([^)]*\)/g, " ").split(/[,;/&+\n]|\s(?:and|ve|und)\s/i).flatMap((x) => LANGUAGE.get(sameName(x)) ?? []);
/** How they're addressed ("Dana Hanım"): a few words and nothing else. */
const addressIn = (v: string): string => { const s = tidy(v); return s.length <= 40 && /^[\p{L}\p{M}.'’ -]+$/u.test(s) && s.split(" ").length <= 4 ? s : ""; };

/** The only way from a person's page into a chat. */
export function travels(p: Candidate, shown: string[]): KnownPerson | null {
  const name = plain(p.name, 80);
  if (!name) return null;
  const role = plain(p.title, 60);
  const company = plain(p.company, 60) || plain(p.client, 60);
  const languages = [...new Set(p.facts.filter((f) => LANGUAGE_LABEL.test(f.label?.trim() ?? "")).flatMap((f) => languagesIn(f.value)))].slice(0, 5);
  const address = p.facts.filter((f) => ADDRESS_LABEL.test(f.label?.trim() ?? "")).map((f) => addressIn(f.value)).find(Boolean);
  return { shown, name, ...(role ? { role } : {}), ...(company ? { company } : {}), ...(languages.length ? { languages } : {}), ...(address ? { address } : {}) };
}

/** The people of a turn as Claude reads them, a line each. */
export function peopleLines(people: KnownPerson[]): string {
  return people.map((p) => {
    const shown = p.shown.filter((s) => s !== p.name);
    const what = [p.role, p.company].filter(Boolean).join(", ");
    return [
      `- ${p.name}${shown.length ? `, here as ${shown.map((s) => `"${s}"`).join(" and ")}` : ""}${what ? `: ${what}` : ""}.`,
      p.languages ? `Speaks ${p.languages.join(", ")}.` : "", p.address ? `Address as "${p.address}".` : "",
    ].filter(Boolean).join(" ");
  }).join("\n");
}

// ── a turn ───────────────────────────────────────────────────────────────

/** Everybody in Circles as they're looked for. The client he put them at on Projects stands in for a missing company, when
 *  it's one. Call it as the owner. */
export function candidates(): Candidate[] {
  const at = new Map<number, string[]>();
  for (const c of listClients()) for (const p of c.people) at.set(p.id, [...(at.get(p.id) ?? []), c.name]);
  return circlePeople().filter((p) => sameName(p.name) !== sameName(OWNER.name)).map((p) => {
    const client = only(at.get(p.id) ?? []);
    return { ...p, facts: listFacts(p.id), ...(client ? { client } : {}) };
  });
}

/** Who Mana knows in this chat. Somebody it may know becomes a line to confirm in Circles. home: the owner's watcher's
 *  folder. Call it as the owner. */
export function peopleHere(req: RoomRequest, home: string): KnownPerson[] {
  const { known, maybe } = whoIsHere(req, candidates(), { owner: readWhatsapp(home), mana: readWhatsapp(manaHome(home)) });
  for (const m of maybe) keepGoing("room", "a person to confirm in Circles", () => suggestSame(m.person, `"${m.shown}" in the WhatsApp chat "${tidy(req.chat)}" may be ${m.name}. If so, Mana knows them there too.`, m.label, m.value));
  const shownAs = new Map<Candidate, string[]>();
  for (const [sender, p] of known) shownAs.set(p, [...(shownAs.get(p) ?? []), tidy(sender)]);
  return [...shownAs].flatMap(([p, shown]) => travels(p, shown) ?? []);
}
