// What the cockpit's WhatsApp page shows (watcher.mjs GET /chats and GET /messages): the chats, each with a
// preview, and one chat's messages with what Mana did about them. All of it comes from what the watcher keeps:
// state.json's messages (30 days), the drafts (lib/drafts.mjs), and triage.jsonl and skipped.jsonl, whose lines
// name the message ids each triage handled. Nothing is guessed: a message whose triage left no line it can find
// says only that it was checked.
//
// What Mana did with incoming messages (an outcome per batch: the page shows it under the batch's last incoming
// message):
//   filed          the triage wrote sheet rows: rows [{ no, row, updated, task, note }] (no: the No column's number;
//                  row: the sheet's row, the item's own row when the triage line has one, else from range, the range
//                  the Sheets API says it wrote, "Issues!A47:H48"; updated: true when it updated a row already there;
//                  task: true when the issue has its task in the owner's week; note: its plan note's file name in Notes;
//                  both only with the chat's switches on, lib/actions.mjs)
//   noted          the chat's sheet is off and its task or note switch on: the triage found issues, issues [{ no,
//                  updated, task, note }] (no: Mana's own number for the issue, lib/state.mjs noteIssues)
//   not-issue      the triage found no issue: reasons, Claude's reasons (at most 3)
//   sheet-off      nothing is switched on for the chat (What Claude can do): read, never triaged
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
// @mana Mana didn't answer (status "limit": its hourly most was reached; "none": Claude had nothing to answer; "error"),
// or a question whose draft answer failed ("error"). A sent answer, and a draft waiting for the owner, show as themselves.
//
// Pure functions on plain data, plus readTail, so test/chats.test.mjs covers them without Chrome.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { triageOn } from "./triage.mjs";
import { DONE_MARK, holdsThread, transcribeOf, WAIT_MS } from "./voice.mjs";
import { identityOf } from "./jid.mjs";
import { PAUSED_REASON } from "./state.mjs";

export const PAGE = 100; // messages per page, unless the caller asks for n
export const MAX_PAGE = 200;
export const PREVIEW_CHARS = 80;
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
const when = (m) => Number(m.ts) || Number(m.seenAt) || 0;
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

function triageBatch(line, at) {
  const items = (Array.isArray(line.items) ? line.items : []).filter(isObj);
  const issues = items.filter((i) => i.kind === "issue");
  if (issues.length && line.sheet === false) {
    return { kind: "noted", at, issues: issues.map((it) => ({ no: num(it.no), ...(it.updated === true ? { updated: true } : {}), ...acted(it) })) };
  }
  if (issues.length) {
    // Each issue's own row when the line has it (an update's is the row it changed); an older line's issues were all
    // new rows, one after the other from the range's first.
    const first = writtenRow(line.range);
    let k = 0;
    const rows = issues.map((it) => {
      const updated = it.updated === true;
      const own = num(it.row);
      const row = own != null && own > 0 ? own : !updated && first != null ? first + k : null;
      if (!updated) k++;
      return { no: num(it.no), row, ...(updated ? { updated: true } : {}), ...acted(it) };
    });
    return { kind: "filed", at, range: typeof line.range === "string" ? line.range : "", rows };
  }
  const reasons = items.map((s) => short(s.reason, 160)).filter(Boolean).slice(0, 3);
  return { kind: "not-issue", at, reasons };
}

// Read, never triaged: nothing switched on for the chat (lib/pipeline.mjs OFF_REASON); older lines say the sheet was off.
const OFF = new Set(["nothing switched on for this chat", "sheet off for this chat"]);

function skippedBatch(line, at) {
  if (OFF.has(line.reason)) return { kind: "sheet-off", at };
  if (line.reason === PAUSED_REASON) return { kind: "paused", at };
  if (/^only .+'s own messages$/.test(String(line.reason ?? ""))) return { kind: "own", at };
  return { kind: "checked", at, reason: short(line.reason, 160) };
}

// The triage and skipped lines by message id, per chat: add(kind, line) for each line as it's written, load(kind,
// text) for a log's tail at the start. A line without ids (a triage's skip, repeated from its triage line) adds
// nothing.
export function batchIndex({ perGroup = PER_GROUP } = {}) {
  const groups = new Map();
  const add = (kind, line) => {
    if (!isObj(line) || !Array.isArray(line.ids) || !line.ids.length) return null;
    const group = typeof line.group === "string" ? line.group.trim() : "";
    const at = Date.parse(line.at);
    if (!group || !Number.isFinite(at)) return null;
    const batch = kind === "triage" ? triageBatch(line, at) : skippedBatch(line, at);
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
  return { add, load, rename, get: (group, id) => groups.get(group)?.get(id) ?? null, size: (group) => groups.get(group)?.size ?? 0 };
}

// --- One chat's page -----------------------------------------------------------------------------------

// The untriaged messages' outcome, the same for all of them: one thread.
function waitingOutcome(group, open, { failures, quietMs, voiceWaitMs, now }) {
  if (!group) return { kind: "checked", reason: "the chat isn't watched any more" };
  if (group.paused === true) return { kind: "paused" };
  if (!triageOn(group)) return { kind: "sheet-off" };
  const held = open.filter((m) => holdsThread(m, now, voiceWaitMs));
  if (held.length) return { kind: "waiting-voice", until: Math.max(...held.map((m) => (Number(m.seenAt) || 0) + voiceWaitMs)) };
  const f = failures?.[group.name];
  if (f && Number(f.nextAt) > now) return { kind: "retry", at: Number(f.nextAt), error: short(f.error, 200) };
  return { kind: "waiting", after: Math.max(...open.map((m) => Number(m.seenAt) || 0)) + quietMs };
}

function voiceOf(m, draftsById, textSettings) {
  const v = m.voice;
  if (!isObj(v)) return null;
  const status = VOICE.has(v.status) ? v.status : "pending";
  const secs = Number(v.seconds);
  const out = { status, ...(Number.isFinite(secs) && secs > 0 ? { seconds: Math.round(secs) } : {}) };
  if (status === "done") {
    if (textSettings.transcript) out.transcript = transcriptOf(m).slice(0, MAX_TEXT);
    if (textSettings.summary) {
      const s = isObj(v.summary) ? v.summary : null;
      if (typeof s?.text === "string" && s.text.trim()) out.summary = s.text.trim().slice(0, MAX_TEXT);
      else if (s?.error) out.summaryError = short(s.error, 120);
    }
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
  if (kind === "mana" && r.skipped === "limit") return { kind, status: "limit" };
  if (kind === "mana" && r.none) return { kind, status: "none" };
  if (r.error && r.final) return { kind, status: "error", error: short(r.error, 200) };
  return null;
}

/**
 * One chat's messages, oldest first: the last n (default 100, at most 200) before the message before (an id), with
 * what Mana did about them (batches, by the key each incoming message carries) and its drafts. The first page (no
 * before) carries every open draft (pending, approved); every page carries the decided drafts of its own stretch of
 * time that didn't become one of its messages. → { code: 200, page } or { code: 404, error }.
 * page: { chat: { name, kind, title, jid, phone, type, paused? }, messages, batches, drafts, more }. sendTo: groups.json's
 * sendTo as entries (lib/jid.mjs sendToList).
 */
export function chatPage({ name, groups = [], sendTo = [], messages = [], drafts = [], index, failures = {}, quietMs = 0, voiceWaitMs = WAIT_MS, now, n, before }) {
  const group = groups.find((g) => g.name === name) || null;
  const only = sendTo.find((c) => c.name === name) || null;
  const chatDrafts = drafts.filter((d) => d.chat === name);
  const kind = group ? "watched" : only || chatDrafts.length ? "send-only" : null;
  if (!kind) return { code: 404, error: "no such chat" };
  const chat = { name, kind, ...identityOf(group || only || {}), ...(group?.paused === true ? { paused: true } : {}) };
  const all = messages.filter((m) => m.group === name).sort((a, b) => when(a) - when(b));
  const size = Math.min(MAX_PAGE, Math.max(1, Number.isInteger(n) && n > 0 ? n : PAGE));
  let end = all.length;
  if (before) {
    end = all.findIndex((m) => m.id === before);
    // Gone (kept 30 days): nothing older to give.
    if (end < 0) return { code: 200, page: { chat, messages: [], batches: {}, drafts: [], more: false } };
  }
  const start = Math.max(0, end - size);
  const shown = all.slice(start, end);

  const draftsById = new Map(chatDrafts.map((d) => [d.id, d]));
  const byWaId = new Map(chatDrafts.filter((d) => d.status === "sent" && d.waId).map((d) => [d.waId, d]));
  const attached = new Set(all.map((m) => byWaId.get(m.id)?.id).filter(Boolean));
  const open = all.filter((m) => !m.triagedAt && !m.history);
  const waiting = open.length ? waitingOutcome(group, open, { failures, quietMs, voiceWaitMs, now }) : null;
  const batches = {};
  const textSettings = transcribeOf(group);
  const out = shown.map((m) => {
    const voice = voiceOf(m, draftsById, textSettings);
    const q = voice ? { quote: "", text: "" } : splitQuote(m.text);
    const msg = {
      id: m.id, ts: when(m), sender: String(m.sender ?? ""), out: !!m.out,
      text: q.text.slice(0, MAX_TEXT), ...(q.quote ? { quote: q.quote } : {}),
      ...(Array.isArray(m.links) && m.links.length ? { links: m.links.slice(0, 20).map(String) } : {}),
      ...(voice ? { voice } : {}),
      ...(m.attachment ? { attachment: m.attachment } : {}),
      ...(m.avatar ? { avatar: m.avatar } : {}),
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
    } else if (m.triagedAt) {
      const b = index?.get(name, m.id);
      if (b && b.kind !== "own") {
        key = `${b.kind}:${b.at}`;
        const { at: _at, ...rest } = b;
        outcome = rest;
      } else {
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

  const lo = start > 0 ? when(shown[0]) : -Infinity;
  const hi = before ? when(all[end]) : Infinity;
  const pageDrafts = chatDrafts
    .filter((d) => !attached.has(d.id) && (OPEN.has(d.status) ? !before : draftAt(d) >= lo && draftAt(d) < hi))
    .sort((a, b) => draftAt(a) - draftAt(b))
    .slice(-MAX_DRAFTS)
    .map((d) => pageDraft(d, d.answers ? all.find((m) => m.id === d.answers)?.sender || null : null));
  return { code: 200, page: { chat, messages: out, batches, drafts: pageDrafts, more: start > 0 } };
}

// --- The list ------------------------------------------------------------------------------------------

/** A visible snippet of a stored voice note, for a chat list or search preview. */
export function voicePreviewText(m, textSettings) {
  const rawSummary = m.voice?.summary?.text;
  const summary = textSettings.summary && typeof rawSummary === "string" ? rawSummary.trim() : "";
  return summary || (textSettings.transcript ? transcriptOf(m) : "");
}

function preview(m, textSettings) {
  const voice = isObj(m.voice);
  const text = voice ? voicePreviewText(m, textSettings) : splitQuote(m.text).text || (m.links?.length ? m.links[0] : "");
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
 * type (lib/jid.mjs identityOf), null each when it doesn't; a paused one says paused.
 */
export function chatList({ groups = [], sendTo = [], messages = [], drafts = [], failures = {}, avatars = {} }) {
  const watched = new Map(groups.map((g) => [g.name, { name: g.name, kind: "watched", project: String(g.project ?? ""), ...identityOf(g), last: null, recent: [], pending: 0, ...(failures[g.name] ? { failing: true } : {}), ...(g.paused === true ? { paused: true } : {}) }]));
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
    if (m) watched.get(group.name).last = preview(m, transcribeOf(group));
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
