// Opening the right chat (README "Which chat is which"). WhatsApp Web opens a chat only through its search: the
// watcher types the chat's title (lib/jid.mjs waTitle) and clicks a result whose title is exactly that. Two
// chats may carry one title (two contacts called Ahmet), and a chat may be renamed, so before a read or a send
// the open chat is checked against what groups.json knows about it (its WhatsApp id, its number):
//
// - A chat that knows who it is: each result with its title is opened in turn until one checks out ("match").
//   None does: "mismatch" (all were other chats), or "unconfirmed" (one or more showed nothing to check). A
//   contact found under none of them is looked for by its number, which finds it under a new name (retitled).
// - A chat that doesn't know yet (an entry from before ids, or one typed by hand): one result is that chat, and
//   what it shows is learned (learn: { jid, phone }). Two or more results are opened and compared: the same
//   chat listed twice is fine, two chats are "ambiguous" and nothing is read or sent until the owner picks one.
//
// What the open chat shows comes from three page scripts (lib/wa.mjs), passed in as io so the tests can stand
// in for the page: io.open(text, { index, force, any }) → JS_OPEN_CHAT's { result, count, title };
// io.facts() → JS_CHAT_FACTS's { title, jid, via }, clicking nothing; io.info() → JS_CONTACT_INFO's { phone,
// group, sure }, which clicks the header and is asked only when the rest can't decide.
//
// The owner's own chat with Mana (lib/assistant.mjs) is held to more, since what's said there is answered with his
// memory: openProven and readProven, at the end.
import { cleanJid, cleanPhone, phoneOf, waTitle, hasIdentity, identityMatch } from "./jid.mjs";
import { sameTitle } from "./title.mjs";

const OPENED = new Set(["opened", "already"]);

// What a chat's facts say about it, as one key: its id, else its number. null when they say nothing.
export const factsKey = (f) => cleanJid(f?.jid) || (cleanPhone(f?.phone) ? `tel:${cleanPhone(f.phone)}` : null);
// The same for an entry in groups.json.
export const identityKey = (c) => cleanJid(c?.jid) || (phoneOf(c) ? `tel:${phoneOf(c)}` : null);

// What the entry doesn't know yet and the facts say: { jid?, phone? }, or null.
export function learnable(entry, facts) {
  const out = {};
  const jid = cleanJid(facts?.jid);
  if (jid && !cleanJid(entry?.jid)) out.jid = jid;
  const phone = cleanPhone(facts?.phone);
  if (phone && !phoneOf(entry) && !(jid || "").endsWith("@g.us") && !phoneOf({ jid: out.jid || entry?.jid })) out.phone = phone;
  return Object.keys(out).length ? out : null;
}

// → { ok, result, count, facts: { title, jid, phone, via, group? }, learn, retitled }
//   ok: the chat is open and is the entry's (result "opened" or "already"); else result says why not:
//   "ambiguous", "mismatch", "unconfirmed", or JS_OPEN_CHAT's own ("not-found", "no-search", "clicked-no-title").
//   learn: what to write into groups.json; retitled: WhatsApp's title now, when the chat was found by its number.
// o.info: false never clicks for the contact info; o.learnInfo: an entry that knows nothing may ask the contact
// info for its number (a read does once in a while, a send always).
export async function openVerified(entry, io, o = {}) {
  const title = waTitle(entry);
  const known = hasIdentity(entry);
  const byPhone = !!phoneOf(entry);
  const infoOk = o.info !== false;
  const done = (r, facts, extra = {}) => ({ ok: true, result: r.result, count: r.count ?? null, facts, learn: learnable(entry, facts), retitled: null, ...extra });
  const fail = (result, extra = {}) => ({ ok: false, result, count: null, facts: null, learn: null, retitled: null, ...extra });

  // What the open chat shows, and whether it's the entry's chat. useInfo: ask the contact info when the rest
  // can't decide (not for a group: it has no number).
  const look = async (useInfo) => {
    const f = (await io.facts().catch(() => null)) || {};
    const facts = { title: String(f.title || "").trim(), jid: cleanJid(f.jid), phone: null, via: f.via || "" };
    // An unsaved contact's title is its number.
    if (cleanPhone(facts.title)) facts.phone = cleanPhone(facts.title);
    let v = identityMatch(entry, facts);
    // Only when it could decide something: the entry's number to compare, or, for an entry that knows nothing,
    // something to know it by.
    const helps = known ? v === "unknown" : !factsKey(facts);
    if (helps && useInfo && infoOk && !(facts.jid || "").endsWith("@g.us")) {
      const i = (await io.info().catch(() => null)) || {};
      // A group's info lists its members' numbers: none of them is the group's.
      if (i.group === true) facts.group = true;
      else if (cleanPhone(i.phone)) { facts.phone = cleanPhone(i.phone); facts.via ||= "info"; facts.sure = i.sure === true; }
      v = identityMatch(entry, facts);
    }
    return { facts, v };
  };

  // A contact that isn't under its title any more: its number finds it under the new one.
  const byNumber = async () => {
    const digits = phoneOf(entry).slice(1);
    let count = 1;
    for (let i = 0; i < count; i++) {
      const r = await io.open(digits, { index: i, force: true, any: true });
      if (!OPENED.has(r.result)) { if (i === 0) return null; continue; }
      count = Math.min(r.count ?? 1, 5);
      const { facts, v } = await look(true);
      // The same title drawn another way (its emoji as images) is no rename (lib/title.mjs).
      if (v === "match") return done(r, facts, { retitled: facts.title && !sameTitle(facts.title, title) ? facts.title : null });
    }
    return null;
  };

  // A contact with a number is looked for by its number first: that finds it whatever it's called in WhatsApp
  // now, and never lands on another chat with the same name.
  let numberTried = false;
  if (byPhone && infoOk) {
    // Already open as itself: nothing is typed.
    const cur = (await io.facts().catch(() => null)) || {};
    if (sameTitle(cur.title, title)) {
      const { facts, v } = await look(true);
      if (v === "match") return done({ result: "already", count: null }, facts);
    }
    numberTried = true;
    const found = await byNumber();
    if (found) return found;
  }

  if (known) {
    const first = await io.open(title, { index: 0 });
    if (!OPENED.has(first.result)) {
      if (first.result === "not-found" && byPhone) return (!numberTried && (await byNumber())) || fail("not-found");
      return fail(first.result);
    }
    let { facts, v } = await look(byPhone);
    if (v === "match") return done(first, facts);
    let unsure = v === "unknown";
    let count = first.count;
    let from = 1;
    if (first.result === "already" || count == null) {
      // It was open already: the search says how many chats carry the title.
      const again = await io.open(title, { index: 0, force: true });
      if (!OPENED.has(again.result)) return fail(unsure ? "unconfirmed" : "mismatch");
      ({ facts, v } = await look(byPhone));
      if (v === "match") return done(again, facts);
      unsure ||= v === "unknown";
      count = again.count;
    }
    for (let i = from; i < Math.min(count ?? 1, 5); i++) {
      const r = await io.open(title, { index: i, force: true });
      if (!OPENED.has(r.result)) continue;
      ({ facts, v } = await look(byPhone));
      if (v === "match") return done(r, facts);
      unsure ||= v === "unknown";
    }
    if (byPhone && !unsure && !numberTried) {
      const moved = await byNumber();
      if (moved) return moved;
    }
    return fail(unsure ? "unconfirmed" : "mismatch", { count: count ?? null });
  }

  // Nothing known yet: one result is the chat; more are compared.
  const first = await io.open(title, { index: 0, force: true });
  if (!OPENED.has(first.result)) return fail(first.result);
  const count = first.count ?? 1;
  if (count <= 1) {
    const { facts } = await look(!!o.learnInfo);
    return done(first, facts);
  }
  let { facts } = await look(true);
  const keys = [factsKey(facts)];
  let last = first;
  for (let i = 1; i < Math.min(count, 5); i++) {
    const r = await io.open(title, { index: i, force: true });
    if (!OPENED.has(r.result)) { keys.push(null); continue; }
    last = r;
    ({ facts } = await look(true));
    keys.push(factsKey(facts));
  }
  if (keys[0] && keys.every((k) => k === keys[0])) return done(last, facts, { count });
  return fail("ambiguous", { count });
}

// --- The owner's own chat with Mana ------------------------------------------------------------------------------------
// openVerified takes a chat's word for who it is in places a stranger can write: a title that is a number, a message's
// id, any number in the contact info. That's enough to tell two chats apart, and too little for the one chat whose
// messages reach his memory. There only WhatsApp's own number for the contact counts (lib/wa.mjs JS_CONTACT_INFO, sure),
// and nothing shown makes up for one that isn't there.

/** Why a chat of his wasn't opened that means it couldn't be shown to be his, and not that WhatsApp Web was in the way. */
export const UNPROVEN = new Set(["unconfirmed", "mismatch", "not-found"]);

/** Whether the open chat is the entry's, by its number alone. → { v: "match" | "mismatch" | "unknown", facts }. Only
 *  "match" is his chat. What the page says besides can only speak against it. */
export async function prove(entry, io) {
  const want = phoneOf(entry);
  const f = (await io.facts().catch(() => null)) || {};
  const facts = { title: String(f.title || "").trim(), jid: null, phone: null, via: "info" };
  if (!want) return { v: "unknown", facts };
  const titled = cleanPhone(facts.title);
  if ((titled && titled !== want) || identityMatch(entry, { jid: f.jid }) === "mismatch") return { v: "mismatch", facts };
  // Asked twice at most: a panel that came up slowly would cost him the listener's half minute until the next read.
  for (let i = 0; i < 2; i++) {
    const info = (await io.info().catch(() => null)) || {};
    if (info.group === true) return { v: "mismatch", facts: { ...facts, group: true } };
    const phone = info.sure === true ? cleanPhone(info.phone) : null;
    if (phone) return { v: phone === want ? "match" : "mismatch", facts: { ...facts, phone, sure: true } };
  }
  return { v: "unknown", facts };
}

/** Opens the entry's chat by its number and proves it's the one. → as openVerified; "unconfirmed" when WhatsApp showed no
 *  sure number, "mismatch" when it was another chat. Its title opens nothing: another chat can have it. */
export async function openProven(entry, io) {
  const want = phoneOf(entry);
  const title = waTitle(entry);
  const fail = (result) => ({ ok: false, result, count: null, facts: null, learn: null, retitled: null });
  const done = (result, facts) => ({ ok: true, result, count: null, facts, learn: null, retitled: facts.title && !sameTitle(facts.title, title) ? facts.title : null });
  if (!want) return fail("unconfirmed");
  const cur = (await io.facts().catch(() => null)) || {};
  if (sameTitle(cur.title, title)) {
    const { v, facts } = await prove(entry, io);
    if (v === "match") return done("already", facts);
  }
  let result = "mismatch";
  let count = 1;
  for (let i = 0; i < count; i++) {
    const r = await io.open(want.slice(1), { index: i, force: true, any: true });
    if (i === 0) count = Math.min(r.count ?? 1, 5);
    if (!OPENED.has(r.result)) {
      if (count <= 1) return fail(r.result);
      continue; // another result may be his
    }
    const { v, facts } = await prove(entry, io);
    if (v === "match") return done("opened", facts);
    if (v === "unknown") result = "unconfirmed";
  }
  return fail(result);
}

/** Reads the entry's chat only as itself: proven before its rows are read and again after, since another chat, or one
 *  with the same title, may come up between, and going on from what was read there before (sameHistory). io also has
 *  rows(fresh, title) → { rows, … }; stored: the chat's messages from such reads; since: the last of them. → as openProven,
 *  with read, what io.rows gave. A chat with a new title isn't read yet: its entry takes the title first. */
export async function readProven(entry, io, { stored = [], since = 0 } = {}) {
  const o = await openProven(entry, io);
  if (!o.ok || o.retitled) return o;
  const read = await io.rows(o.result === "opened", waTitle(entry));
  const { v } = await prove(entry, io);
  if (v === "match" && sameHistory(read.rows, stored, since)) return { ...o, read };
  return { ...o, ok: false, result: v === "unknown" ? "unconfirmed" : "mismatch" };
}

/** Whether rows can be from the chat stored came from: one of its messages is there, or everything there came after since.
 *  A witness of its own beside the contact info: another chat has messages from before then, and none of these. One is
 *  known by its id, or by its minute and words, should WhatsApp ever write its ids another way. */
export function sameHistory(rows, stored, since) {
  if (!stored.length || !since) return true;
  const words = (m) => `${Number(m.ts) || 0} ${m.out === true} ${m.text}`;
  const known = new Set(stored.flatMap((m) => [m.id, words(m)]));
  return rows.some((r) => known.has(r.id) || known.has(words(r))) || !rows.some((r) => Number(r.ts) > 0 && Number(r.ts) < since - 2 * 60_000);
}

// The words for a chat that couldn't be opened as itself, for the log, a send's failure and the cockpit.
export function openProblem(result, title) {
  switch (result) {
    case "ambiguous": return `two chats are called "${title}" in WhatsApp and Mana can't tell which one is in groups.json; pick it again in Settings, or rename one of them in WhatsApp (a group shows no id or number to tell it by)`;
    case "mismatch": return `the chat called "${title}" in WhatsApp isn't the one in groups.json (its WhatsApp id or number differs)`;
    case "unconfirmed": return `couldn't confirm "${title}" is the chat in groups.json: WhatsApp showed no id or number to check`;
    case "not-found": return "chat not found";
    default: return `the chat didn't open (${result})`;
  }
}
