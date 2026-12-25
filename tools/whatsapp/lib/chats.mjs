// What the cockpit's WhatsApp page shows (watcher.mjs GET /chats and GET /messages): the chats, each with a
// preview, and one chat's messages with what Mana did about them. All of it comes from what the watcher keeps:
// the messages in state.json (the last 30 days) and, once a page goes past those, in the archive (lib/archive.mjs), the
// drafts (lib/drafts.mjs), and triage.jsonl and skipped.jsonl, whose lines name the message ids each triage handled.
// Nothing is guessed: a message whose triage left no line it can find says only that it was checked, and one that got
// into the archive without a triage says nothing.
//
// What Mana did with incoming messages (an outcome per batch: the page shows it under the batch's last incoming
// message):
//   filed          the triage put issues in a sheet, or found them there: rows [{ no, row, gid, sheet, updated, known,
//                  asked, task, note }], sheets [{ id, name, gid }] (those it wrote in or found them in), range. no: the
//                  row's number; sheet: the spreadsheet it's in, none for an issue only noted (no: Mana's own number then)
//                  or asked about; updated: it went on with a row already there; known: a finished row had answered it,
//                  nothing was written; asked: Mana wasn't sure which project it's about, nothing was written, and the
//                  owner picks (i: its place among the batch's issues, problem, and the batch's key); task: the
//                  issue has its task in the owner's week; note: its note's file name in Notes (lib/actions.mjs). A line
//                  from before a line named its sheets: the chat's log, else no sheets.
//   noted          issues and no sheet: issues [{ no, updated, asked, task, note }] (no: Mana's own number, lib/state.mjs
//                  noteIssues)
//                  Both also carry look, what Mana found out about them, one per project (lib/looks.mjs): [{ project,
//                  running: true }], [{ project, error }] or [{ project, at, text, items }]. The reply it got ready is one
//                  of the page's suggested (suggestedReplies): a draft of the owner's, not part of what was found
//   not-issue      the triage found no issue: reasons, Claude's reasons (at most 3)
//   sheet-off      the chat isn't sorted (lib/pipeline.mjs): read, never triaged
//   checked        triaged, but no line about it is left (the logs are read from their last 4 MB)
//   baseline       on screen when the watcher first read the chat (history and firstRead): never triaged
//   history        older history WhatsApp Web loaded late (history): never triaged
//   paused         came in while the owner had the chat paused, or waited for a triage when he paused it (paused): never
//                  acted on (lib/state.mjs notePause)
//   waiting        not triaged yet: after, when the thread will have been quiet long enough
//   waiting-voice  its thread waits for a voice note's transcript: until, at the latest
//   retry          the last triage failed: at, its next try; error
//
// What a chat's Replies did about a message (lib/replies.mjs), as its reply, only when there's something to say: an
// @mana Mana didn't answer (status "none": Claude had nothing to answer; "error"),
// or a question whose draft answer failed ("error"). A sent answer, and a draft waiting for the owner, show as themselves.
//
// Pure functions on plain data, plus readTail, so test/chats.test.mjs covers them without Chrome.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { when } from "./archive.mjs";
import { splitNoteLine } from "./drafts.mjs";
import { DONE_MARK, holdsThread, isPostedBack, shortNote, summaryOf, WAIT_MS } from "./voice.mjs";
import { identityOf } from "./jid.mjs";
import { PAUSED_REASON } from "./state.mjs";
import { OFF_REASON } from "./pipeline.mjs";

export const PAGE = 100; // messages per page, unless the caller asks for n
export const MAX_PAGE = 200;
export const PREVIEW_CHARS = 80;
const ASKED_CHARS = 400; // of an issue the page asks about
export const RECENT = 50; // incoming message times per chat in the list, for the page's unread count
export const TAIL_BYTES = 4 * 1024 * 1024;
export const PER_GROUP = 10_000; // message ids per chat the index keeps; the oldest go first
export const MAX_TEXT = 4000;
export const MAX_DRAFTS = 100;
const OPEN = new Set(["pending", "approved"]);
const VOICE = new Set(["pending", "done", "failed", "skipped"]);

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const short = (v, max) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};
// A transcribed note's text without its marker (lib/voice.mjs doneText).
const transcriptOf = (m) => (String(m.text ?? "").startsWith(DONE_MARK) ? String(m.text).slice(DONE_MARK.length).trim() : "");

/** A quoted reply as the watcher reads it, "(reply to: <the quoted message>) <text>" (lib/wa.mjs JS_READ_MESSAGES):
 * { quote, text }, the quote's end found by its brackets (the quote is cut at 200 characters, so the first ") "
 * when they don't add up). quote is "" for any other text. */
export function splitQuote(text) {
  const s = String(text ?? "");
  const head = "(reply to: ";
  if (!s.startsWith(head)) return { quote: "", text: s };
  let depth = 1;
  for (let i = head.length; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")" && --depth === 0) return { quote: s.slice(head.length, i).trim(), text: s.slice(i + 1).trim() };
  }
  const at = s.indexOf(") ", head.length);
  return at < 0 ? { quote: "", text: s } : { quote: s.slice(head.length, at).trim(), text: s.slice(at + 2).trim() };
}
// The same for a reply that couldn't quote its voice note and names it on a line of its own (lib/drafts.mjs replyText): the
// page shows that line as it shows a quote, apart from the text.
function quoteOf(row) {
  const q = splitQuote(row);
  if (q.quote) return q;
  const { note, text } = splitNoteLine(row);
  return { quote: note, text };
}
const draftAt = (d) => Number(d.sentAt) || Number(d.decidedAt) || Number(d.createdAt) || 0;
const num = (v) => (v === "" || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
// Only what says something: no nulls, no false flags, no empty strings.
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== false && v !== ""));

/** The range the Sheets API says it wrote, "Issues!B25:K26" or "'Tab 2'!B25:K25": its first row, or null. */
export function writtenRow(range) {
  const m = /!\$?[A-Za-z]{1,3}\$?(\d+)(?::\$?[A-Za-z]{1,3}\$?\d+)?$/.exec(String(range ?? ""));
  return m ? Number(m[1]) : null;
}

/** The end of a file, from its first whole line: "" when there is no file. */
export function readTail(file, bytes = TAIL_BYTES) {
  let fd;
  try { fd = openSync(file, "r"); } catch (e) { if (e.code === "ENOENT") return ""; throw e; }
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString("utf8");
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    closeSync(fd);
  }
}

// --- Which triage handled which message ----------------------------------------------------------------

// What the chat's switches did for an issue: its week task, its note (lib/actions.mjs). A failure shows nothing here:
// the log and the ping say it.
function acted(it) {
  const task = isObj(it.task) && it.task.id != null && !it.task.error;
  const note = isObj(it.note) && typeof it.note.name === "string" && !it.note.error ? short(it.note.name, 200) : "";
  return { ...(task ? { task: true } : {}), ...(note ? { note } : {}) };
}

const flags = (it, i) => ({ ...(it.updated === true ? { updated: true } : {}), ...(it.known === true ? { known: true } : {}), ...(it.asked === true ? { asked: true, i, problem: short(it.problem, ASKED_CHARS) } : {}), ...acted(it) });

function triageBatch(line, at) {
  const items = (Array.isArray(line.items) ? line.items : []).filter(isObj);
  const all = items.filter((i) => i.kind === "issue");
  const issues = all.filter((i) => i.dropped !== true); // the owner said these are nothing to file
  const place = new Map(all.map((it, i) => [it, i]));
  const key = typeof line.key === "string" ? line.key : "";
  if (issues.length && line.sheet === false) return { kind: "noted", at, key, issues: issues.map((it) => ({ no: num(it.no), ...flags(it, place.get(it)) })) };
  if (issues.length) {
    const sheets = (Array.isArray(line.sheets) ? line.sheets : []).filter((s) => isObj(s) && typeof s.id === "string").map((s) => ({ id: s.id, name: short(s.name, 200), gid: s.gid ?? null }));
    // Each issue's own row when the line has it (an update's is the row it changed); an older line's issues were all
    // new rows, one after the other from the range's first.
    const first = sheets.length ? null : writtenRow(line.range);
    let k = 0;
    const rows = issues.map((it) => {
      const own = num(it.row);
      const row = own != null && own > 0 ? own : it.updated !== true && first != null ? first + k : null;
      if (it.updated !== true) k++;
      return { no: num(it.no), row, ...(typeof it.sheet === "string" ? { sheet: it.sheet, ...(it.gid != null ? { gid: String(it.gid) } : {}) } : {}), ...flags(it, place.get(it)) };
    });
    return { kind: "filed", at, key, range: typeof line.range === "string" ? line.range : "", rows, ...(sheets.length ? { sheets } : {}) };
  }
  const reasons = items.map((s) => short(s.reason, 160)).filter(Boolean).slice(0, 3);
  return { kind: "not-issue", at, reasons };
}

/** A batch's line with one of its issues filed, or left out, since the owner said where it goes. */
function placedIn(line, by) {
  const items = [...(Array.isArray(line.items) ? line.items : [])];
  const at = items.map((it, i) => (isObj(it) && it.kind === "issue" ? i : -1)).filter((i) => i >= 0)[by.placed];
  const item = Array.isArray(by.items) ? by.items[0] : null;
  if (at == null || !isObj(item)) return line;
  // One he left out stays an issue in its place, so the others keep their numbers.
  items[at] = item.kind === "issue" ? item : { ...items[at], asked: false, dropped: true, reason: item.reason };
  const sheets = [...(Array.isArray(line.sheets) ? line.sheets : []), ...(Array.isArray(by.sheets) ? by.sheets : [])];
  const { sheet: _s, ...rest } = line;
  return { ...rest, items, ...(sheets.length ? { sheets: [...new Map(sheets.map((s) => [s.id, s])).values()] } : { sheet: false }) };
}

/** The line File as issue writes (watcher.mjs POST /raise): the message as a batch of its own, with one issue the owner
 *  is asked about, so the page's card shows under that message. Its key says which message. m: { id, sender?, text }. */
export const raisedKey = (id) => `raised:${id}`;
export function raisedLine({ group, m, at }) {
  return {
    at, key: raisedKey(m.id), group, ids: [m.id], raised: true, sheet: false, costUsd: 0,
    items: [{ kind: "issue", project: null, sure: false, asked: true, problem: short(m.text, ASKED_CHARS), who: short(m.sender, 200) }],
  };
}

/** What a look's line says, for its batch. */
function lookOf(l) {
  const project = short(l.project, 200);
  if (l.error) return { project, error: short(l.error, 300) };
  return { project, at: num(l.at), text: String(l.text ?? "").slice(0, MAX_TEXT), ...(l.reply ? { reply: String(l.reply).slice(0, MAX_TEXT) } : {}), items: Array.isArray(l.items) ? l.items : [] };
}

// Read, never triaged (lib/pipeline.mjs OFF_REASON), in the words of every line that's still in the log.
const OFF = new Set([OFF_REASON, "nothing switched on for this chat", "sheet off for this chat"]);

function skippedBatch(line, at) {
  if (OFF.has(line.reason)) return { kind: "sheet-off", at };
  if (line.reason === PAUSED_REASON) return { kind: "paused", at };
  if (/^only .+'s own messages$/.test(String(line.reason ?? ""))) return { kind: "own", at };
  return { kind: "checked", at, reason: short(line.reason, 160) };
}

// The triage and skipped lines by message id, per chat: add(kind, line) for each line as it's written, load(kind,
// text) for a log's tail at the start. A look's line goes to the batch it's about. A line without ids (a triage's skip, repeated from its triage line) adds
// nothing.
// A line about one issue the owner said where to file (placed: which of its batch's issues) changes its batch.
export function batchIndex({ perGroup = PER_GROUP } = {}) {
  const groups = new Map();
  const lines = new WeakMap(); // a triaged batch → its line, as it stands
  const batchOf = (group, ids, key) => ids.map((id) => groups.get(group)?.get(id)).find((b) => b && b.key === key);
  const add = (kind, line) => {
    if (!isObj(line) || !Array.isArray(line.ids) || !line.ids.length) return null;
    const group = typeof line.group === "string" ? line.group.trim() : "";
    const at = Date.parse(line.at);
    if (!group || !Number.isFinite(at)) return null;
    if (isObj(line.look)) {
      const batch = batchOf(group, line.ids, line.key);
      if (!batch) return null;
      const look = lookOf(line.look);
      const of = line.look.of ?? null; // of one issue the owner placed: beside what was found about the others
      batch.look = [...(batch.look ?? []).filter((l) => l.project !== look.project || (l.of ?? null) !== of), { ...look, ...(of != null ? { of } : {}) }];
      return batch;
    }
    let was = null;
    if (Number.isInteger(line.placed)) {
      was = batchOf(group, line.ids, line.key);
      const before = was && lines.get(was);
      if (!before) return null;
      line = placedIn(before, line);
    }
    const batch = kind === "triage" ? triageBatch(line, at) : skippedBatch(line, at);
    if (kind === "triage") lines.set(batch, line);
    if (was?.look) batch.look = was.look;
    let ids = groups.get(group);
    if (!ids) groups.set(group, (ids = new Map()));
    for (const id of line.ids) {
      if (typeof id !== "string" || !id) continue;
      ids.delete(id); // newest last, so the oldest go first
      ids.set(id, batch);
    }
    for (const id of ids.keys()) {
      if (ids.size <= perGroup) break;
      ids.delete(id);
    }
    return batch;
  };
  const load = (kind, text) => {
    let n = 0;
    for (const raw of String(text || "").split("\n")) {
      if (!raw.trim()) continue;
      let line;
      try { line = JSON.parse(raw); } catch { continue; }
      if (add(kind, line)) n++;
    }
    return n;
  };
  // A chat renamed in groups.json (lib/state.mjs renameChat): its lines, written under the old name, count for
  // the new one.
  const rename = (from, to) => {
    const old = groups.get(from);
    if (!old || from === to) return;
    const now = groups.get(to) || new Map();
    for (const [id, batch] of old) if (!now.has(id)) now.set(id, batch);
    groups.set(to, now);
    groups.delete(from);
  };
  /** The line of a chat's batch, as it stands, or null. */
  const line = (group, key) => lines.get([...(groups.get(group)?.values() ?? [])].find((b) => b.key === key) ?? {}) ?? null;
  return { add, load, rename, line, get: (group, id) => groups.get(group)?.get(id) ?? null, size: (group) => groups.get(group)?.size ?? 0 };
}

// --- One chat's page -----------------------------------------------------------------------------------

// The untriaged messages' outcome, the same for all of them: one thread.
function waitingOutcome(group, open, { failures, quietMs, voiceWaitMs, now, sorts }) {
  if (!group) return { kind: "checked", reason: "the chat isn't watched any more" };
  if (group.paused === true) return { kind: "paused" };
  if (!sorts(group)) return { kind: "sheet-off" };
  const held = open.filter((m) => holdsThread(m, now, voiceWaitMs));
  if (held.length) return { kind: "waiting-voice", until: Math.max(...held.map((m) => (Number(m.seenAt) || 0) + voiceWaitMs)) };
  const f = failures?.[group.name];
  if (f && Number(f.nextAt) > now) return { kind: "retry", at: Number(f.nextAt), error: short(f.says, 200) };
  return { kind: "waiting", after: Math.max(...open.map((m) => Number(m.seenAt) || 0)) + quietMs };
}

function voiceOf(m, draftsById) {
  const v = m.voice;
  if (!isObj(v)) return null;
  const status = VOICE.has(v.status) ? v.status : "pending";
  const secs = Number(v.seconds);
  const out = { status, ...(Number.isFinite(secs) && secs > 0 ? { seconds: Math.round(secs) } : {}) };
  if (status === "done") {
    out.transcript = transcriptOf(m).slice(0, MAX_TEXT);
    const s = isObj(v.summary) ? v.summary : null;
    const summary = summaryOf(m);
    if (summary) out.summary = summary.slice(0, MAX_TEXT);
    else if (s?.error && !shortNote(m, transcriptOf(m))) out.summaryError = short(s.error, 120);
  }
  if (status === "failed" && v.error) out.error = short(v.error, 120);
  if (isObj(v.reply)) {
    const kind = v.reply.kind === "summary" ? "summary" : "transcript";
    if (v.reply.error) out.reply = { kind, status: "error", error: short(v.reply.error, 200) };
    else if (typeof v.reply.draft === "string") {
      const d = draftsById.get(v.reply.draft);
      // A draft gone from the queue (decided drafts stay 7 days) says nothing more than the transcript does.
      if (d) out.reply = compact({ kind, status: d.status, draft: d.id, error: d.error ? short(d.error, 200) : null, quote: d.quote });
    }
  }
  return out;
}

// asker: who sent the message a Replies draft answers (answers), when Mana still has it.
const pageDraft = (d, asker = null) => compact({
  id: d.id, text: d.text, from: d.from, by: d.by, status: d.status, createdAt: d.createdAt,
  expiresAt: d.status === "pending" ? d.expiresAt : null, decidedAt: d.decidedAt, sentAt: d.sentAt,
  error: d.error, kind: d.kind, replyTo: d.replyTo, direct: d.direct, quote: d.quote, dev: d.dev, approval: d.approval,
  answers: d.answers, asker, mana: d.mana,
});

function replyOf(m) {
  const [kind, r] = isObj(m.mana) ? ["mana", m.mana] : isObj(m.ask) ? ["ask", m.ask] : [];
  if (!r) return null;
  if (r.context) return null; // ordinary talk that was only checked for being meant for Mana
  if (kind === "mana" && r.none) return { kind, status: "none" };
  if (r.error && r.final) return { kind, status: "error", error: short(r.error, 200) };
  return null;
}

/** The replies Mana got ready for what was reported in a chat (lib/looks.mjs), oldest first: [{ id, project, at, text }].
 *  The owner puts one in his composer or discards it. done: the ones he sent or discarded (state.suggested). */
export function suggestedReplies({ name, messages, index, done = {} }) {
  const batches = new Set(messages.filter((m) => m.group === name).map((m) => index?.get(name, m.id)).filter((b) => b?.look));
  return [...batches]
    .flatMap((b) => b.look.filter((l) => l.reply).map((l) => ({ id: [b.key, l.project, l.of ?? "", l.at ?? ""].join(":"), project: l.project, at: l.at ?? b.at, text: l.reply })))
    .filter((s) => !Object.hasOwn(done, s.id))
    .sort((a, b) => a.at - b.at);
}

/** A batch as the page gets it: with the looks still running, and the sheet an older line didn't name. */
function shownBatch({ at: _at, key, ...b }, name, { log, looks }) {
  const running = key ? Object.values(looks).filter((l) => l.chat === name && l.batch === key).map((l) => ({ project: short(l.app?.name, 200), running: true })) : [];
  const look = [...(b.look ?? []).map(({ reply: _reply, ...l }) => l), ...running.filter((r) => !b.look?.some((l) => l.project === r.project))];
  const old = b.kind === "filed" && !b.sheets && log;
  const asks = (b.rows ?? b.issues ?? []).some((r) => r.asked); // the page answers by the batch's key
  return { ...b, ...(asks ? { key } : {}), ...(old ? { sheets: [log], rows: b.rows.map((r) => ({ ...r, sheet: log.id })) } : {}), ...(look.length ? { look } : {}) };
}

// The first n of a list that's made as it's read, and no more of it made.
function firstOf(list, n) {
  const out = [];
  for (const x of list) if (out.push(x) === n) break;
  return out;
}

/**
 * One chat's messages, oldest first: the last n (default 100, at most 200) before the message before (an id), with
 * what Mana did about them (batches, by the key each incoming message carries) and its drafts. The first page (no
 * before) carries every open draft (pending, approved) and suggested reply (suggestedReplies); every page carries the decided drafts of its own stretch of
 * time that didn't become one of its messages. → { code: 200, page } or { code: 404, error }.
 * messages: state.json's. archive({ from, skip }): the chat's older ones, newest first (lib/archive.mjs readArchive), asked
 * for only when the page goes past those, and read only as far as the page goes.
 * page: { chat: { name, kind, title, jid, phone, type, paused?, manaHere? }, messages, batches, drafts, suggested?, more }. sendTo:
 * groups.json's sendTo as entries (lib/jid.mjs sendToList). faces: the chat's senders' photos (state.faces), so every
 * message of theirs shows the same one. sorts(group): whether the chat's messages are sorted. log: the sheet the chat's
 * issues go in, { id, name, gid } or null, for lines that don't say. looks: those that haven't come back (state.looks).
 * suggested: the suggested replies the owner is done with (state.suggested).
 * fromMana(m): whether Mana's own account wrote it. A message that only repeats a voice note on the page is posted: the page
 * shows the text once, on the note.
 * mana(group): on the owner's account, the chat on Mana's own, { name, access }, or null.
 */
export function chatPage({ gate = () => null, mana = () => null, sorts = () => true, log = null, looks = {}, suggested = {}, faces = {}, name, groups = [], sendTo = [], messages = [], fromMana = () => false, archive = () => [], drafts = [], index, failures = {}, quietMs = 0, voiceWaitMs = WAIT_MS, now, n, before }) {
  const group = groups.find((g) => g.name === name) || null;
  const only = sendTo.find((c) => c.name === name) || null;
  const chatDrafts = drafts.filter((d) => d.chat === name);
  const kind = group ? "watched" : only || chatDrafts.length ? "send-only" : null;
  if (!kind) return { code: 404, error: "no such chat" };
  const held = group ? gate(group) : null;
  const chat = { name, kind, ...identityOf(group || only || {}), ...(group?.paused === true ? { paused: true } : {}), ...(held ? { gate: held } : {}), ...(group && mana(group) ? { manaHere: mana(group) } : {}) };
  const all = messages.filter((m) => m.group === name).sort((a, b) => when(a) - when(b));
  const here = new Set(all.map((m) => m.id));
  const size = Math.min(MAX_PAGE, Math.max(1, Number.isInteger(n) && n > 0 ? n : PAGE));
  const from = before && !here.has(before) ? before : ""; // it's in the archive, and so is all before it
  const end = from ? 0 : before ? all.findIndex((m) => m.id === before) : all.length;
  const start = Math.max(0, end - size);
  const shown = all.slice(start, end);
  let more = start > 0;
  let hi = before && !from ? when(all[end]) : Infinity;
  if (!more) {
    // The rest of the page and one more, which says whether it goes on. With from, that message itself comes first.
    const room = size - shown.length;
    const old = firstOf(archive({ from, skip: here }), room + (from ? 2 : 1));
    if (from) {
      if (!old.length) return { code: 200, page: { chat, messages: [], batches: {}, drafts: [], more: false } };
      hi = when(old.shift());
    }
    more = old.length > room;
    shown.unshift(...old.slice(0, room).reverse());
  }

  const draftsById = new Map(chatDrafts.map((d) => [d.id, d]));
  const byWaId = new Map(chatDrafts.filter((d) => d.status === "sent" && d.waId).map((d) => [d.waId, d]));
  const attached = new Set([...all, ...shown].map((m) => byWaId.get(m.id)?.id).filter(Boolean));
  const open = all.filter((m) => !m.triagedAt && !m.history);
  const waiting = open.length ? waitingOutcome(group, open, { failures, quietMs, voiceWaitMs, now, sorts }) : null;
  const batches = {};
  const out = shown.map((m) => {
    const voice = voiceOf(m, draftsById);
    const q = voice ? { quote: "", text: "" } : quoteOf(m.text);
    const msg = {
      id: m.id, ts: when(m), sender: String(m.sender ?? ""), out: !!m.out,
      text: q.text.slice(0, MAX_TEXT), ...(q.quote ? { quote: q.quote } : {}),
      ...(Array.isArray(m.links) && m.links.length ? { links: m.links.slice(0, 20).map(String) } : {}),
      ...(voice ? { voice } : {}),
      ...(!voice && (m.out || fromMana(m)) && isPostedBack(m, shown) ? { posted: true } : {}),
      ...(m.attachment ? { attachment: m.attachment } : {}),
      ...(!m.out && Object.hasOwn(faces, m.sender) && faces[m.sender]?.key ? { avatar: faces[m.sender].key } : {}),
      ...(m.reactions?.length ? { reactions: m.reactions } : {}),
    };
    const d = byWaId.get(m.id);
    if (d) msg.sent = compact({ by: d.direct ? "owner" : "mana", draft: d.id, from: d.from, kind: d.kind, quote: d.quote, dev: d.dev, approval: d.approval, mana: d.mana, answers: d.answers });
    const reply = replyOf(m);
    if (reply) msg.reply = reply;
    if (m.out) return msg;
    let key;
    let outcome;
    if (m.paused) {
      key = `paused:${m.triagedAt}`;
      outcome = { kind: "paused" };
    } else if (m.history) {
      const kind = m.firstRead ? "baseline" : "history";
      key = `${kind}:${m.triagedAt}`;
      outcome = { kind };
    } else if (m.triagedAt || !here.has(m.id)) { // one that was archived without a triage waits for none any more
      const b = index?.get(name, m.id);
      if (b && b.kind !== "own") {
        key = `${b.kind}:${b.at}`;
        outcome = batches[key] ?? shownBatch(b, name, { log, looks });
      } else if (m.triagedAt) {
        key = `checked:${m.triagedAt}`;
        outcome = { kind: "checked" };
      }
    } else {
      key = "waiting";
      outcome = waiting;
    }
    if (outcome) {
      batches[key] ??= outcome;
      msg.batch = key;
    }
    return msg;
  });

  const lo = more ? when(shown[0]) : -Infinity;
  const pageDrafts = chatDrafts
    .filter((d) => !attached.has(d.id) && (OPEN.has(d.status) ? !before : draftAt(d) >= lo && draftAt(d) < hi))
    .sort((a, b) => draftAt(a) - draftAt(b))
    .slice(-MAX_DRAFTS)
    .map((d) => pageDraft(d, d.answers ? all.find((m) => m.id === d.answers)?.sender || null : null));
  const replies = before ? [] : suggestedReplies({ name, messages: all, index, done: suggested });
  return { code: 200, page: { chat, messages: out, batches, drafts: pageDrafts, ...(replies.length ? { suggested: replies } : {}), more } };
}

// --- The list ------------------------------------------------------------------------------------------

/** A visible snippet of a stored voice note, for a chat list or search preview. */
export const voicePreviewText = (m) => summaryOf(m) || transcriptOf(m);

function preview(m) {
  const voice = isObj(m.voice);
  const text = voice ? voicePreviewText(m) : quoteOf(m.text).text || (m.links?.length ? m.links[0] : "");
  const secs = Number(m.voice?.seconds);
  return {
    id: m.id, ts: when(m), sender: String(m.sender ?? ""), out: !!m.out, text: short(text, PREVIEW_CHARS),
    ...(voice ? { voice: { status: VOICE.has(m.voice.status) ? m.voice.status : "pending", ...(Number.isFinite(secs) && secs > 0 ? { seconds: Math.round(secs) } : {}) } } : {}),
  };
}

/**
 * The chats for the page's list, newest activity first: the watched chats, then the send-only ones (groups.json's
 * sendTo, and any chat a draft was queued for). Previews only, never a whole message: last (the newest message, or
 * for a send-only chat its newest draft), recent (the times of its last 50 incoming messages, for the unread count),
 * pending (drafts waiting for the owner). Every chat says who it is as far as groups.json knows: title, jid, phone and
 * type (lib/jid.mjs identityOf), null each when it doesn't; a paused one says paused. gate(group): on Mana's own account,
 * whether Mana may talk there (lib/gate.mjs gateView). mana(group): as in chatPage.
 */
export function chatList({ gate = () => null, mana = () => null, groups = [], sendTo = [], messages = [], drafts = [], failures = {}, avatars = {} }) {
  const watched = new Map(groups.map((g) => [g.name, { name: g.name, kind: "watched", project: String(g.project ?? ""), ...identityOf(g), last: null, recent: [], pending: 0, ...(failures[g.name] ? { failing: true } : {}), ...(g.paused === true ? { paused: true } : {}), ...(gate(g) ? { gate: gate(g) } : {}), ...(mana(g) ? { manaHere: mana(g) } : {}) }]));
  const others = new Map();
  for (const c of sendTo) if (!watched.has(c.name)) others.set(c.name, { name: c.name, kind: "send-only", allowed: true, ...identityOf(c), last: null, pending: 0 });
  const newest = new Map();
  for (const m of messages) {
    const c = watched.get(m.group);
    if (!c) continue;
    const t = when(m);
    const was = newest.get(m.group);
    if (!was || t >= when(was)) newest.set(m.group, m);
    if (!m.out && !m.history) c.recent.push(t);
  }
  for (const group of groups) {
    const m = newest.get(group.name);
    if (m) watched.get(group.name).last = preview(m);
  }
  for (const c of watched.values()) {
    c.recent = c.recent.sort((a, b) => a - b).slice(-RECENT);
    const avatar = Object.hasOwn(avatars, c.name) ? avatars[c.name]?.key : null;
    if (avatar) c.avatar = avatar;
  }
  const lastDraft = new Map();
  for (const d of drafts) {
    let c = watched.get(d.chat) || others.get(d.chat);
    if (!c) others.set(d.chat, (c = { name: d.chat, kind: "send-only", allowed: false, ...identityOf({}), last: null, pending: 0 }));
    if (d.status === "pending") c.pending++;
    const was = lastDraft.get(d.chat);
    if (!was || draftAt(d) >= draftAt(was)) lastDraft.set(d.chat, d);
  }
  for (const c of others.values()) {
    const d = lastDraft.get(c.name);
    if (d) c.last = { id: d.id, ts: draftAt(d), sender: "", out: true, text: short(d.text, PREVIEW_CHARS), draft: d.status };
  }
  const activity = (c) => Math.max(c.last?.ts || 0, lastDraft.has(c.name) ? draftAt(lastDraft.get(c.name)) : 0);
  const order = (a, b) => activity(b) - activity(a) || a.name.localeCompare(b.name);
  return { chats: [...watched.values()].sort(order), sendOnly: [...others.values()].sort(order) };
}
