// The watcher's memory, ~/.mana/whatsapp/state.json: the messages it has read in the last 30 days (triaged or not,
// and the rows it never handles: a chat's first read and late history, marked history; an older one is in the archive,
// lib/archive.mjs), the last 2000 message ids per group so a re-read never counts a message twice, when each group
// was last read, the triage's failures (for the backoff), Claude's last answer per group (so a retry
// after a failed sheet write doesn't pay for the same answer again), and the issues Mana numbers itself, those with no
// sheet to go in (issues). What Mana is still looking into (looks, lib/looks.mjs), and the owner's projects as the cockpit
// last named them (apps). Also the chats the owner paused (paused: since when), the ones resumed whose next read
// keeps what came in meanwhile as history (rebase: when they were resumed), and since when each chat's reply
// switches are on (replies, lib/replies.mjs), and the suggested replies the owner sent or discarded (suggested: when,
// by their id, lib/chats.mjs suggestedReplies). On Mana's own account also the numbers whose chat the owner confirmed as
// his own (owners, lib/gate.mjs). Plain functions on a plain object, plus the file I/O, so test/state.test.mjs covers it
// without Chrome.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { voiceOnArrival, voiceSkipped, countPending } from "./voice.mjs";
import { cleanPhone } from "./jid.mjs";

export const KEEP_MS = 30 * 24 * 60 * 60 * 1000; // how long a message stays here, in a file that's rewritten whole at every save
export const KEEP_IDS = 2000;
const CUT_MIN = 500; // WhatsApp Web cuts a message at about 770 characters: a shorter one ending "…" was written so
// A row dated this long before the group's last read was on screen back then (or should have been):
// WhatsApp Web loaded older history, it isn't news.
export const HISTORY_MARGIN_MS = 6 * 60 * 60 * 1000;
// Triage retries: after the first failure 2 minutes, after the second 5; from the third, an hour each,
// with one Telegram ping.
export const RETRY_MS = [2 * 60 * 1000, 5 * 60 * 1000];
export const PAUSE_MS = 60 * 60 * 1000;
export const ANSWER_TTL_MS = 24 * 60 * 60 * 1000;
export const ANSWER_VERSION = 2;

// Why a paused chat's messages weren't acted on: the skipped line's reason (lib/chats.mjs shows it as "paused").
export const PAUSED_REASON = "the chat was paused";

export function emptyState() {
  return { version: 1, messages: [], ids: {}, lastRead: {}, failures: {}, answers: {}, chatIds: {}, renamed: {}, renames: [], issues: {}, paused: {}, rebase: {}, added: {}, replies: {}, gate: {}, owners: {}, avatars: {}, faces: {}, words: {}, looks: {}, suggested: {}, apps: null };
}

const plain = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const times = (v) => Object.fromEntries(Object.entries(plain(v)).filter(([k, x]) => k && Number.isFinite(x) && x > 0));

export function normalizeState(s) {
  if (!s || typeof s !== "object") return emptyState();
  const ids = {};
  for (const [g, list] of Object.entries(plain(s.ids))) if (Array.isArray(list)) ids[g] = list.filter((x) => typeof x === "string");
  return {
    version: 1,
    messages: Array.isArray(s.messages) ? s.messages.filter((m) => m && typeof m.id === "string" && typeof m.group === "string") : [],
    ids,
    lastRead: plain(s.lastRead),
    // One from a version that kept the error itself is tried again at once, and says so meanwhile. An answer from then is
    // asked for again: it says of an issue where it goes in other words.
    failures: Object.fromEntries(Object.entries(plain(s.failures)).filter(([, f]) => f && typeof f === "object").map(([k, f]) => [k, typeof f.says === "string" ? f : { count: Number(f.count) || 1, nextAt: 0, says: "Mana is trying again now.", at: Number(f.at) || 0, notified: f.notified === true }])),
    answers: Object.fromEntries(Object.entries(plain(s.answers)).filter(([, a]) => a?.version === ANSWER_VERSION)),
    // Which WhatsApp chat each name stood for (lib/open.mjs identityKey), so a chat renamed in groups.json keeps
    // its messages (renameChat); renamed: the old names and the new, for the triage logs' lines (lib/chats.mjs). renames:
    // each rename with its time, for the archive's (lib/archive.mjs nameNow).
    chatIds: strings(s.chatIds),
    renamed: strings(s.renamed),
    renames: (Array.isArray(s.renames) ? s.renames : []).filter((r) => typeof r?.from === "string" && typeof r.to === "string" && Number(r.at) > 0),
    issues: plain(s.issues),
    looks: Object.fromEntries(Object.entries(plain(s.looks)).filter(([, v]) => v && typeof v === "object" && typeof v.chat === "string")),
    suggested: times(s.suggested),
    // Since when each chat not read yet is on the list (noteAdded).
    added: times(s.added),
    apps: Array.isArray(s.apps?.list) ? { at: Number(s.apps.at) || 0, list: s.apps.list } : null,
    avatars: plain(s.avatars),
    // A chat's senders' photos in WhatsApp: { [chat]: { [sender]: { key?, checkedAt } } } (lib/attachments.mjs).
    faces: Object.fromEntries(Object.entries(plain(s.faces)).map(([k, v]) => [k, plain(v)])),
    // The names and terms whisper is told before a chat's voice note: { [chat]: [{ word, fixed, at, guess? }] } (lib/voice-words.mjs).
    words: Object.fromEntries(Object.entries(plain(s.words)).filter(([k, v]) => k && Array.isArray(v)).map(([k, v]) => [k, v.filter((w) => typeof w?.word === "string")])),
    // Mana's own account: what the owner was told of a chat he hasn't let in (lib/gate.mjs).
    gate: Object.fromEntries(Object.entries(plain(s.gate)).filter(([k, v]) => k && v && typeof v === "object" && !Array.isArray(v))),
    // The chats he confirmed as his own, by number: { at (since when), unproven? (reads in a row that couldn't prove it) }.
    owners: Object.fromEntries(Object.entries(plain(s.owners)).filter(([k, v]) => k === cleanPhone(k) && Number(v?.at) > 0)),
    paused: times(s.paused),
    rebase: times(s.rebase),
    replies: Object.fromEntries(Object.entries(plain(s.replies)).map(([k, v]) => [k, times(v)]).filter(([, v]) => Object.keys(v).length)),
  };
}

const strings = (v) => Object.fromEntries(Object.entries(plain(v)).filter(([k, x]) => k && typeof x === "string" && x));

// A chat renamed in groups.json, the same WhatsApp chat under a new name: what the watcher keeps under the old
// name moves to the new one (its messages, the ids it has seen, when it was read, a triage's failure and its
// cached answer). Its archived messages keep the old name, and are found by renames. Returns how many messages moved.
export function renameChat(state, from, to, at = Date.now()) {
  if (!from || !to || from === to) return 0;
  let moved = 0;
  for (const m of state.messages) if (m.group === from) { m.group = to; moved++; }
  if (state.ids[from]) state.ids[to] = [...new Set([...(state.ids[to] || []), ...state.ids[from]])].slice(-KEEP_IDS);
  if (state.lastRead[from] != null) state.lastRead[to] = Math.max(Number(state.lastRead[to]) || 0, Number(state.lastRead[from]) || 0);
  for (const k of ["failures", "answers", "issues", "paused", "rebase", "added", "replies", "gate", "avatars", "faces", "words"]) if (state[k][from] != null && state[k][to] == null) state[k][to] = state[k][from];
  for (const k of ["ids", "lastRead", "failures", "answers", "issues", "paused", "rebase", "added", "replies", "gate", "avatars", "faces", "words"]) delete state[k][from];
  for (const l of Object.values(state.looks)) if (l.chat === from) l.chat = to;
  for (const [old, now] of Object.entries(state.renamed)) if (now === from) state.renamed[old] = to;
  state.renamed[from] = to;
  delete state.renamed[to];
  state.renames.push({ from, to, at });
  return moved;
}

// A state file that isn't JSON is moved aside and the watcher starts fresh: with no ids, every group's
// next read is a baseline again, so nothing old gets triaged.
export function loadState(file, log = () => {}) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return emptyState(); throw e; }
  try {
    return normalizeState(JSON.parse(text));
  } catch (e) {
    const aside = `${file}.bad-${Date.now()}`;
    try { renameSync(file, aside); } catch { /* leave it */ }
    log(`error state: ${file} didn't parse (${e.message}); moved it to ${aside} and started fresh`);
    return emptyState();
  }
}

export function saveState(file, state) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  renameSync(tmp, file);
}

// The cut-off for mergeRead's historyBefore: 0 (none) until the group has been read once.
export function historyCutoff(state, group) {
  const last = Number(state.lastRead[group]) || 0;
  return last ? last - HISTORY_MARGIN_MS : 0;
}

// A row the watcher keeps but never handles, marked history: on screen at the chat's first read (firstRead
// too), or history WhatsApp Web loaded late. It is triaged already (triagedAt), so no triage ever reads it,
// and a voice note in it is never fetched or transcribed. It is kept so the cockpit, and agents through Mana's
// whatsapp_messages, see the conversation as it was, with what Mana did about each message: nothing, and why.
function updatePresentation(message, row) {
  if (row.attachment) message.attachment = message.attachment?.key ? message.attachment : row.attachment;
  if (row.reactions?.length) message.reactions = row.reactions;
  else delete message.reactions;
  if (row.forwarded === true) message.forwarded = true; // once seen it stays, whatever a later read misses
}

// A message kept with only its start, "…" at the end, gets the rest once a read has it: the same text going on.
function fillCut(message, row) {
  if (message.voice || !/…\s*$/.test(message.text)) return;
  const plain = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const start = plain(message.text).replace(/\s*…$/, "");
  const whole = plain(row.text);
  if (start.length < CUT_MIN || whole.length <= start.length + 1 || !whole.startsWith(start)) return;
  message.text = String(row.text);
  if (Array.isArray(row.links)) message.links = row.links.map(String);
}

function historyMessage(r, group, ts, now, firstRead) {
  const m = {
    id: r.id, group, sender: String(r.sender ?? ""), ts, text: String(r.text ?? ""),
    links: Array.isArray(r.links) ? r.links.map(String) : [], out: !!r.out, seenAt: now, triagedAt: now, history: true,
    ...(firstRead ? { firstRead: true } : {}),
  };
  const voice = voiceSkipped(r);
  if (voice) Object.assign(m, voice);
  updatePresentation(m, r);
  return m;
}

// The times of a first read's rows, in screen order. The page gives a row without a meta line (a voice note)
// today's date with its own HH:MM, too late for a note days old; a row is never later than the one under it
// on screen, so each takes at most the next row's time. Rows with no time take the first known one, else now.
function baselineTimes(list, now) {
  const ts = list.map((r) => (Number(r.ts) > 0 ? Number(r.ts) : 0));
  const first = ts.find((t) => t > 0) || now;
  let next = Infinity;
  for (let i = ts.length - 1; i >= 0; i--) {
    if (!ts[i]) continue;
    ts[i] = Math.min(ts[i], next);
    next = ts[i];
  }
  let last = first;
  return ts.map((t) => (t ? (last = t) : last));
}

// Pause (the chat's settings in the cockpit, groups.json paused: true): the watcher doesn't open, read or act on the
// chat. groups: groups.json's usable entries. A chat seen paused for the first time gets paused[name], and its
// messages still waiting for a triage are marked done, paused, never acted on. A chat seen resumed loses it and
// gets rebase[name] = now: its next read keeps what came in meanwhile as history, marked paused (mergeRead's
// rebase), so nothing sent during the pause is acted on (the owner's call, 2026-12-08; docs/decisions/0040).
// A chat gone from the list forgets both. → { paused: [{ name, ids }], resumed: [names] }, what changed.
export function notePause(state, groups, now) {
  const out = { paused: [], resumed: [] };
  const names = new Set();
  for (const g of groups) {
    names.add(g.name);
    const was = state.paused[g.name] != null;
    if (g.paused === true && !was) {
      state.paused[g.name] = now;
      delete state.rebase[g.name];
      const ids = [];
      for (const m of state.messages) {
        if (m.group !== g.name || m.history || m.triagedAt) continue;
        m.triagedAt = now;
        m.paused = true;
        ids.push(m.id);
      }
      delete state.answers[g.name];
      out.paused.push({ name: g.name, ids });
    } else if (g.paused !== true && was) {
      delete state.paused[g.name];
      state.rebase[g.name] = now;
      out.resumed.push(g.name);
    }
  }
  for (const k of ["paused", "rebase"]) for (const name of Object.keys(state[k])) if (!names.has(name)) delete state[k][name];
  return out;
}

// A chat's first read comes up to 2 minutes after the owner adds it, and what's written in between is news, not history
// (mergeRead's since). added[name]: when a chat not read yet was first seen on the list; it goes once the chat is read, or
// gone from the list. → whether anything changed.
export function noteAdded(state, groups, now) {
  const waiting = new Set(groups.map((g) => g.name).filter((name) => !state.ids[name]));
  let changed = false;
  for (const name of Object.keys(state.added)) if (!waiting.has(name)) { delete state.added[name]; changed = true; }
  for (const name of waiting) if (!state.added[name]) { state.added[name] = now; changed = true; }
  return changed;
}

// Where a first read's news starts: the first row sent since the chat was added, by its minute, as WhatsApp's times are.
// A time still to come is a voice note's from days ago under today's date (baselineTimes), so it's no news.
function newsFrom(list, ts, since, now) {
  const from = since > 0 ? list.findIndex((r, i) => Number(r.ts) > 0 && ts[i] >= since - (since % 60_000) && ts[i] <= now) : -1;
  return from < 0 ? list.length : from;
}

// Rows read from a group's chat (JS_READ_MESSAGES's shape: id, ts, sender, text, links, out, forwarded; a fixture
// may add seenAt). Ids not seen before become messages, except:
// - a group's first read is a baseline (unless baseline is false): its rows are kept as history (history and
//   firstRead), so switching the watcher on, or adding a group, doesn't triage the chat's history. What was sent
//   since the chat was added (since, noteAdded) is news all the same. A first read with no rows doesn't count, so
//   a chat that hadn't drawn yet gets its baseline next time.
// - rows dated before historyBefore are history WhatsApp Web loaded late: kept as history, not news.
// - after a pause (rebase: when the chat was resumed), rows dated up to then, or with no time, came in while it
//   was paused: kept as history marked paused, never acted on.
// A message with no time (ts 0) takes the time it was seen. A voice note's row (voice: true, or a fixture's
// { status }) keeps a voice field and gets its marker as text (lib/voice.mjs); voiceOff says why this
// chat's notes aren't transcribed ("" when they are). Only fresh messages are returned in fresh.
export function mergeRead(state, group, rows, now, { baseline = true, historyBefore = 0, voiceOff = "", rebase = 0, since = 0 } = {}) {
  const list = (rows || []).filter((r) => r && typeof r.id === "string" && r.id);
  const result = { fresh: [], baseline: 0, history: 0, paused: 0, onScreen: list.length };
  let known = state.ids[group];
  if (!known && baseline) {
    if (!list.length) return result;
    const times = baselineTimes(list, now);
    const from = newsFrom(list, times, since, now);
    const kept = new Set();
    list.slice(0, from).forEach((r, i) => {
      if (kept.has(r.id)) return;
      kept.add(r.id);
      state.messages.push(historyMessage(r, group, times[i], now, true));
    });
    known = state.ids[group] = [...kept].slice(-KEEP_IDS);
    result.baseline = known.length;
    if (from === list.length) return result;
  }
  const ids = known ? [...known] : [];
  const seen = new Set(ids);
  const stored = new Map(state.messages.filter((m) => m.group === group).map((m) => [m.id, m]));
  const late = [];
  for (const r of list) {
    if (seen.has(r.id)) {
      const message = stored.get(r.id);
      if (message) {
        updatePresentation(message, r);
        fillCut(message, r);
      }
      continue;
    }
    seen.add(r.id);
    ids.push(r.id);
    const ts = Number(r.ts) > 0 ? Number(r.ts) : 0;
    if (ts && historyBefore && ts < historyBefore) {
      result.history++;
      late.push(historyMessage(r, group, ts, now, false));
      continue;
    }
    if (rebase > 0 && (!ts || ts <= rebase)) {
      result.paused++;
      late.push({ ...historyMessage(r, group, ts || now, now, false), paused: true });
      continue;
    }
    const seenAt = Number(r.seenAt) > 0 ? Number(r.seenAt) : now;
    const m = {
      id: r.id, group, sender: String(r.sender ?? ""), ts: ts || seenAt, text: String(r.text ?? ""),
      links: Array.isArray(r.links) ? r.links.map(String) : [], out: !!r.out, seenAt, triagedAt: null,
    };
    const voice = voiceOnArrival(r, now, voiceOff);
    if (voice) Object.assign(m, voice);
    updatePresentation(m, r);
    result.fresh.push(m);
  }
  state.ids[group] = ids.slice(-KEEP_IDS);
  state.messages.push(...late, ...result.fresh);
  return result;
}

/** The messages prune takes out: those seen more than keepMs ago, triaged or not, and history by its own time (a first
 *  read can hold months-old messages). The watcher has them in the archive before it prunes (archiveOld). */
export function leaving(state, now, keepMs = KEEP_MS) {
  const at = (m) => (m.history ? Number(m.ts) || Number(m.seenAt) || 0 : Number(m.seenAt) || 0);
  return state.messages.filter((m) => now - at(m) >= keepMs);
}

// What's past its time goes from state.json: the messages in leaving, id lists past 2000, stale answers. Returns how many
// messages went.
export function prune(state, now, keepMs = KEEP_MS) {
  const gone = new Set(leaving(state, now, keepMs));
  state.messages = state.messages.filter((m) => !gone.has(m));
  for (const [g, ids] of Object.entries(state.ids)) if (ids.length > KEEP_IDS) state.ids[g] = ids.slice(-KEEP_IDS);
  for (const [g, a] of Object.entries(state.answers)) if (!a || !(now - a.at <= (a.tried ? keepMs : ANSWER_TTL_MS))) delete state.answers[g];
  // A suggested reply is made after the messages it answers were seen, so they're gone by then and it can't come back.
  for (const [id, t] of Object.entries(state.suggested)) if (now - t >= keepMs) delete state.suggested[id];
  // An issue goes keepMs after its last update; its chat's count stays, so a number never names two issues.
  for (const book of Object.values(state.issues)) {
    if (book && Array.isArray(book.items)) book.items = book.items.filter((it) => now - (Number(it?.updatedAt) || Number(it?.at) || 0) < keepMs);
  }
  return gone.size;
}

// ── Issues Mana numbers itself ────────────────────────────────────────────────────────────────────────────────
// An issue with no sheet to go in has no sheet No to tell an update from a new one, so Mana keeps a short book per chat:
// issues[group] = { seq, items: [{ no, at, date, who, problem, updatedAt }] }. Claude sees the recent ones as it would a
// sheet's rows and says which one an issue goes on with; each new one gets the next number. seq never goes down.

const bookOf = (state, group) => {
  const b = state.issues[group];
  return b && typeof b === "object" && Array.isArray(b.items) ? b : (state.issues[group] = { seq: Number(b?.seq) || 0, items: [] });
};

/** The issues noted or updated in the last `days` days → [{ no, date, who, problem }] (lib/triage.mjs noteLine): the
 *  newest up to max, then in number order. */
export function recentIssues(state, group, now, { days = 14, max = 40 } = {}) {
  const b = state.issues[group];
  if (!b || !Array.isArray(b.items)) return [];
  return b.items
    .filter((it) => it && Number.isInteger(it.no) && now - (Number(it.updatedAt) || Number(it.at) || 0) <= days * 86_400_000)
    .sort((a, c) => c.no - a.no)
    .slice(0, max)
    .sort((a, c) => a.no - c.no)
    .map((it) => ({ no: it.no, date: String(it.date ?? ""), who: String(it.who ?? ""), problem: String(it.problem ?? "") }));
}

/** A triage's issues in the book: an update naming a number the book has keeps it (updated: true), anything else
 *  gets the next number. → { items (Claude's issues, each with its no), missing (the numbers it named that the book
 *  doesn't have) }. date: the day, as the chat writes it. */
export function noteIssues(state, group, issues, { now, date }) {
  const b = bookOf(state, group);
  const items = [];
  const missing = [];
  for (const it of issues) {
    const { update, ...item } = it;
    const known = update != null ? b.items.find((x) => x.no === update) : null;
    if (update != null && !known) missing.push(update);
    if (known) {
      known.updatedAt = now;
      items.push({ ...item, no: known.no, updated: true });
      continue;
    }
    b.seq = Math.max(Number(b.seq) || 0, ...b.items.map((x) => x.no)) + 1;
    b.items.push({ no: b.seq, at: now, date, who: String(item.who ?? "").slice(0, 60), problem: String(item.problem ?? "").slice(0, 400), updatedAt: now });
    items.push({ ...item, no: b.seq });
  }
  return { items, missing };
}

export function markTriaged(state, group, ids, now) {
  const set = new Set(ids);
  for (const m of state.messages) if (m.group === group && set.has(m.id)) m.triagedAt = now;
  delete state.answers[group];
}

// voicePending: voice notes still to be transcribed (lib/voice.mjs). messages counts what the watcher read as
// news, not the history it keeps (a first read, late history).
export function groupCounts(state, group) {
  let messages = 0;
  let waiting = 0;
  for (const m of state.messages) {
    if (m.group !== group || m.history) continue;
    messages++;
    if (!m.triagedAt) waiting++;
  }
  return { messages, waiting, voicePending: countPending(state.messages, group) };
}

export function canTriage(state, group, now) {
  const f = state.failures[group];
  return !f || now >= f.nextAt;
}

// One more failure for the group. says: what the owner reads of it, a sentence. notify is true once per streak, at the
// third failure.
export function noteFailure(state, group, says, now) {
  const prev = state.failures[group] || { count: 0, notified: false };
  const count = prev.count + 1;
  const notify = count >= 3 && !prev.notified;
  state.failures[group] = { count, nextAt: now + (count >= 3 ? PAUSE_MS : RETRY_MS[count - 1]), says: String(says).slice(0, 500), at: now, notified: prev.notified || notify };
  return { ...state.failures[group], notify };
}

export function noteSuccess(state, group) {
  delete state.failures[group];
}

// Claude's answer for exactly these messages, if it was kept in the last day. One that's partly in a sheet is kept until
// the rest is (lib/filing.mjs): asked again, it would come in other words, and be filed twice.
export function cachedAnswer(state, group, ids, now) {
  const a = state.answers[group];
  if (!a || !Array.isArray(a.ids) || !(a.tried || now - a.at <= ANSWER_TTL_MS)) return null;
  if (a.ids.length !== ids.length || a.ids.some((id, i) => id !== ids[i])) return null;
  return a;
}

/** → what was kept. */
export function rememberAnswer(state, group, ids, items, costUsd, now) {
  return (state.answers[group] = { version: ANSWER_VERSION, ids: [...ids], items, costUsd, at: now });
}
