// Which WhatsApp chat is which. A chat in groups.json (a watched one, or a send-only one in sendTo) has Mana's
// name for it, and may have WhatsApp's own id for it (jid: "6591234567@c.us" a contact by number, "…@lid" a
// contact WhatsApp keeps by an anonymous id, "120363…@g.us" a group), a contact's number (phone, "+6591234567")
// and WhatsApp's title when that isn't the name (title). The id and the number are what tell two chats with one
// title apart (two contacts called Ahmet): the watcher opens a chat by typing its title into WhatsApp's search,
// then checks the open chat's id, or its number, before it reads or sends (watcher.mjs openChat, README "Which
// chat is which").
//
// The same rules as the cockpit's (dashboard/src/lib/whatsapp-model.ts: cleanJid, cleanPhone, chatType,
// phoneOf, waTitle, sendToList). Pure functions, covered by test/jid.test.mjs.

export const JID_RE = /^\d{5,24}(?:-\d{5,24})?@(?:c\.us|g\.us|lid)$/;

// The id tidied (s.whatsapp.net is c.us written another way), or null when it isn't one.
export function cleanJid(v) {
  const s = String(v ?? "").trim().toLowerCase().replace(/@s\.whatsapp\.net$/, "@c.us");
  return JID_RE.test(s) ? s : null;
}

// The chat's id inside a message row's data-id, as older builds of WhatsApp Web wrote it:
// "false_6591234567@c.us_3EB0…" or, in a group, "false_120363…@g.us_3EB0…_6591234567@c.us". null for a bare id
// ("3EB0…", today's build) or anything else.
export function jidOfDataId(dataId) {
  const m = /^(?:true|false)_([^_\s]+@[a-z.]+)_/.exec(String(dataId ?? ""));
  return m ? cleanJid(m[1]) : null;
}

// A number as "+6591234567" from what WhatsApp shows ("+65 9123 4567"); null unless it has 6 to 15 digits.
export function cleanPhone(v) {
  const s = String(v ?? "").trim();
  if (!/^\+?[\d\s().-]+$/.test(s)) return null;
  const digits = s.replace(/\D/g, "");
  return digits.length >= 6 && digits.length <= 15 ? `+${digits}` : null;
}

// "group" or "contact" from an id, else "contact" for a chat with a number (a group has none); null otherwise.
export function chatType(c) {
  const j = cleanJid(c?.jid);
  return j ? (j.endsWith("@g.us") ? "group" : "contact") : phoneOf(c) ? "contact" : null;
}

// A contact's number: its own, else the one in a c.us id.
export function phoneOf(c) {
  const own = cleanPhone(c?.phone);
  if (own) return own;
  const j = cleanJid(c?.jid);
  return j?.endsWith("@c.us") ? cleanPhone(j.slice(0, -5)) : null;
}

// What the watcher types into WhatsApp's search and finds in the chat's header: the title, else the name.
export function waTitle(c) {
  return typeof c?.title === "string" && c.title.trim() ? c.title.trim() : String(c?.name ?? "").trim();
}

// Whether a chat knows who it is: an id or a number to check the open chat against.
export const hasIdentity = (c) => !!(cleanJid(c?.jid) || phoneOf(c));

// Does what the open chat showed (facts: { jid, phone }, either null) belong to the chat c?
// → "match", "mismatch", or "unknown" (nothing to compare: c knows nothing, or the page showed nothing that c
// knows). Ids are compared first; a lid id says nothing about a number, so then the numbers are.
export function identityMatch(c, facts) {
  const want = { jid: cleanJid(c?.jid), phone: phoneOf(c) };
  const got = { jid: cleanJid(facts?.jid), phone: phoneOf(facts) };
  if (want.jid && got.jid) {
    if (want.jid === got.jid) return "match";
    // A contact's c.us id and its lid id are the same chat written two ways: only the numbers can tell.
    const bothContacts = !want.jid.endsWith("@g.us") && !got.jid.endsWith("@g.us");
    if (!(bothContacts && (want.jid.endsWith("@lid") || got.jid.endsWith("@lid")))) return "mismatch";
  }
  if (want.phone && got.phone) return want.phone === got.phone ? "match" : "mismatch";
  return "unknown";
}

// groups.json's sendTo as entries ({ name, title?, jid?, phone? }; the file may hold bare names), and what's
// wrong with the ones left out, one sentence each.
export const MAX_SEND_TO = 100;
export function sendToList(raw) {
  const chats = [];
  const problems = [];
  if (raw == null) return { chats, problems };
  if (!Array.isArray(raw)) return { chats, problems: ["sendTo must be a list"] };
  if (raw.length > MAX_SEND_TO) return { chats, problems: [`sendTo holds at most ${MAX_SEND_TO} chats`] };
  for (const x of raw) {
    const o = x && typeof x === "object" && !Array.isArray(x) ? x : { name: x };
    const name = typeof o.name === "string" ? o.name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim() : "";
    if (!name || name.length > 100) { problems.push(`${String(JSON.stringify(x)).slice(0, 40)} is not a chat name`); continue; }
    if (chats.some((c) => c.name === name)) continue;
    const c = { name };
    if (o.title != null && o.title !== "") {
      if (typeof o.title !== "string" || !o.title.trim() || o.title.length > 200) { problems.push(`${name}: title must be text`); continue; }
      if (o.title.trim() !== name) c.title = o.title.trim();
    }
    if (o.jid != null && o.jid !== "") {
      const j = cleanJid(o.jid);
      if (!j) { problems.push(`${name}: jid is not a WhatsApp id: ${String(o.jid).slice(0, 40)}`); continue; }
      c.jid = j;
    }
    if (o.phone != null && o.phone !== "") {
      const p = cleanPhone(o.phone);
      if (!p) { problems.push(`${name}: phone is not a number: ${String(o.phone).slice(0, 40)}`); continue; }
      c.phone = p;
    }
    const twin = c.jid ? chats.find((d) => d.jid === c.jid) : undefined;
    if (twin) { problems.push(`${name} is the same WhatsApp chat as ${twin.name}`); continue; }
    chats.push(c);
  }
  return { chats, problems };
}

// One sendTo entry as the file keeps it: a bare name when that's all there is.
export const sendToEntry = (c) => (c.title || c.jid || c.phone ? c : c.name);

// What a chat's entry says about who it is, for the cockpit's list and page.
export const identityOf = (c) => ({ title: typeof c?.title === "string" && c.title ? c.title : null, jid: cleanJid(c?.jid), phone: phoneOf(c), type: chatType(c) });
