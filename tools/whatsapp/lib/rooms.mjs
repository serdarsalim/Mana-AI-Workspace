// One chat, whichever account asks. A group both the owner and Mana's own account are in has an entry in each account's
// groups.json, but it is one chat: one set of sheets, one project, one set of instructions, the owner's entry's. A room
// names it: { account: "owner" | "mana", name }, "mana" only for a group the owner's account isn't watching.
import { chatType, phoneOf, waTitle } from "./jid.mjs";
import { sameTitle } from "./title.mjs";
import { sheetLinks } from "./sheet-links.mjs";
import { projectOf } from "./triage.mjs";

const nameOf = (g) => String(g?.name ?? "").trim();
/** Two entries, one on each account, for the same group. WhatsApp Web shows no group's id, so its title says it. */
export const sameChat = (a, b) => chatType(a) !== "contact" && chatType(b) !== "contact" && sameTitle(waTitle(a), waTitle(b));

/** The entry Mana's own account has for a chat of the owner's, or null: a group both are in, or the owner's chat with Mana. */
export const manaEntryOf = (g, { chats, phone }) => (phone && phoneOf(g) === phone ? null : chats.find((c) => sameChat(c, g)) ?? null);

// A message's own id, the same on every account that got it: WhatsApp Web's ids are that, or hold it.
const messageId = (id) => /^(?:true|false)_[^_]+_([^_]+)/.exec(String(id))?.[1] ?? String(id);
/** Whether both accounts read a message of it, which proves that two groups with one title are the same. The title alone
 *  doesn't: anyone can give a group the name of one of the owner's, and add Mana to it. */
export function sameMessages(a, b) {
  const ids = new Set(a.map((m) => messageId(m.id)));
  return b.some((m) => ids.has(messageId(m.id)));
}
/** Which of these messages of one account are among the other's, by ids → their ids here. */
export function idsHere(messages, ids) {
  const there = new Set([...ids].map(messageId));
  return messages.filter((m) => there.has(messageId(m.id))).map((m) => m.id);
}

/** The room a chat is, or null when neither list has it. groups: the owner's entries; mana: readManaAccount's. proven(m, g):
 *  whether Mana's entry m and the owner's g are the same group for sure; one that isn't is a room of its own. */
export function roomOf(account, name, { groups, mana, proven = () => true }) {
  const own = groups.find((g) => nameOf(g) === name);
  if (account !== "mana") return own ? { account: "owner", name } : null;
  const m = mana.chats.find((c) => nameOf(c) === name);
  if (!m) return null;
  const both = groups.find((g) => sameChat(m, g) && proven(m, g));
  return both ? { account: "owner", name: nameOf(both) } : { account: "mana", name };
}

/** Whether a chat is a group for sure: by its id, by WhatsApp having called it one, or by two people writing in it whose
 *  names aren't the chat's. */
export function isGroupChat(g, rec, msgs) {
  const type = chatType(g);
  if (type || rec?.group) return type === "group" || (type !== "contact" && rec?.group === true);
  const senders = new Set(msgs.filter((m) => !m.out && m.sender).map((m) => m.sender));
  return senders.size > 1 && !senders.has(waTitle(g));
}

/**
 * Every chat a sheet can belong to, with what's known of it (lib/sheet-links.mjs settle).
 * o: { groups (the owner's), mana, state (the owner's), manaState (Mana's, only read), sheetOf(name) → the sheet an older
 *      entry named, or null }
 */
export function roomList({ groups, mana, state, manaState, sheetOf = () => null }) {
  const one = (account, g, st, trusted) => {
    const msgs = (st?.messages ?? []).filter((m) => m?.group === nameOf(g));
    const seen = new Set();
    return {
      account, name: nameOf(g), group: isGroupChat(g, st?.gate?.[nameOf(g)], msgs), trusted, project: projectOf(g), context: String(g.context ?? ""),
      links: msgs.flatMap(sheetLinks).filter((l) => { const k = `${l.id}/${l.gid}`; return !seen.has(k) && seen.add(k); }),
      sheet: account === "owner" ? sheetOf(nameOf(g)) : null,
    };
  };
  const owners = groups.map((g) => {
    const room = one("owner", g, state, true);
    // The same group on Mana's account may have read a link the owner's hasn't.
    const m = manaEntryOf(g, mana);
    const of = (st, x) => (st?.messages ?? []).filter((y) => y?.group === nameOf(x));
    return m && sameMessages(of(state, g), of(manaState, m)) ? { ...room, links: [...room.links, ...one("mana", m, manaState, true).links] } : room;
  });
  // Anyone can write to Mana's number or add it to a group they named themselves: only one the owner let in counts.
  const manas = mana.chats.filter((c) => nameOf(c) && c.access !== "ignored" && !groups.some((g) => sameChat(c, g)))
    .map((c) => one("mana", c, manaState, c.access === "open")).filter((r) => r.group);
  return [...owners, ...manas];
}
