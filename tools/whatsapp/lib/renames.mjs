// A watched group renamed in WhatsApp (docs/decisions/0054). A person's chat is found again by its number (open.mjs),
// but a group shows the page neither an id nor a number, so it's known by its title alone and a new title reads as
// another chat. What gives it away: its row in the chat list still shows the message it ended on, or WhatsApp's own
// notice of the rename. That only makes a row worth opening. The chat counts as the group when it holds messages with
// ids the group had, and never on the name or the look of the row.
//
// The page is passed in, as in open.mjs: open(title) → JS_OPEN_CHAT's { result, count }, ids(title) → the message ids
// on screen in the chat just opened (null when another chat is open).
import { waTitle, hasIdentity } from "./jid.mjs";
import { sameTitle, titleKey } from "./title.mjs";

const MIN_TEXT = 6;
const flat = (s) => titleKey(String(s ?? "")).toLowerCase();

/** What a group's row still shows after a rename: the start of its last message, or "" when that's too short to go by,
 *  or words of the watcher's own ("[voice note]"). */
export function lastWords(messages) {
  const text = flat(messages.reduce((a, m) => (!a || m.ts >= a.ts ? m : a), null)?.text);
  return text.startsWith("[") || text.length < MIN_TEXT ? "" : text.slice(0, 40).trim();
}

/** WhatsApp's notice of a rename names the group's new title in quotes, in every language it's drawn in. */
const saysItsName = (row) => new RegExp(`["“”„«»]\\s*${flat(row.title).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*["“”„«»]`).test(flat(row.text));

/** A row as looked into once: when it shows something new, it may be looked into again. */
export const rowKey = (row) => `${titleKey(row.title)}\n${flat(row.text)}`;

/** The rows that may be a watched group under a new title → [{ title, key, groups }], groups being the ones it may be.
 *  groups: the watched ones; known: every chat in Mana; rows: the chat list as drawn, [{ title, text }]; words(name):
 *  lastWords of a group; tried: the rowKeys already looked into. */
export function renamedRows({ groups, known, rows, words, tried }) {
  const missing = groups.filter((g) => !hasIdentity(g) && !rows.some((r) => sameTitle(r.title, waTitle(g))));
  if (!missing.length) return [];
  const out = [];
  for (const row of rows) {
    if (tried.has(rowKey(row)) || known.some((c) => sameTitle(waTitle(c), row.title))) continue;
    const byWords = missing.filter((g) => { const w = words(g.name); return w && flat(row.text).includes(w); });
    const may = byWords.length ? byWords : saysItsName(row) ? missing : [];
    if (may.length) out.push({ title: row.title, key: rowKey(row), groups: may });
  }
  return out;
}

/** The group that is this row's chat, or null. Only groups WhatsApp's search doesn't find any more are asked about, and
 *  only when there is one is the row's chat opened. */
export async function sameGroup({ title, groups }, { open, ids, idsOf }) {
  const gone = [];
  for (const g of groups) if ((await open(waTitle(g)))?.result === "not-found") gone.push(g);
  if (!gone.length) return null;
  const o = await open(title);
  if (!["opened", "already"].includes(o?.result) || (o.count ?? 1) > 1) return null;
  const now = new Set((await ids(title)) || []);
  const same = gone.filter((g) => idsOf(g.name).some((id) => now.has(id)));
  return same.length === 1 ? same[0] : null;
}
