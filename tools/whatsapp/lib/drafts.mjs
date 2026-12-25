// The send queue, ~/.mana/whatsapp/work/drafts.jsonl. A draft is one WhatsApp message someone asked to send
// (the CLI, an agent through Mana's MCP, the cockpit, the transcriber). Nothing goes out until the owner
// approves it, and only to a chat groups.json allows. The owner's own message from the cockpit's composer is a
// draft too (addDirect): his Send is the approval, so it starts approved, and the record says it was his.
// So is an agent's message whose exact text the owner approved in his chat with that agent (addChatApproved): it
// starts approved, carries his words as approval, and Telegram is told it went, not asked.
//
// Append-only: every change writes the whole draft again as one more line, and on load the last line per
// id wins, so a crash mid-write costs at most that one change. Past 2000 lines the file is rewritten
// atomically with one line per draft still kept; decided drafts stay 7 days.
//
// A draft: { id, chat, text, from, createdAt, expiresAt, status, by, decidedAt, sentAt, waId, error, auto,
// telegram: { messageId, voice? }, key, kind, replyTo, replyAt, direct, quote }. telegram.messageId: the Telegram
// message that told the owner it waits, rewritten with its outcome (telegram.voice: on older drafts only, the voice
// note's part their message carried). key is the approval secret, 32 hex characters: older drafts' Telegram
// messages carried it in their Send and Skip, the approve page's links still take it, and publicDraft() never
// shows it. kind: "transcript" or "summary" for a voice note's reply, else null. replyTo: the voice
// note's message id it answers as a quoted reply, in its own chat (replyAt: the note's time). direct: the owner wrote it in the cockpit and sent it himself. quote: how the reply
// went out, "set" (quoted) or "fallback" (a plain message with the "Re voice note" start). approval: only on a
// draft sent on the owner's approval in an agent's chat, his words approving it (by is then "chat:<agent>"). answers: only
// on a chat's Replies (lib/replies.mjs), the id of the message it answers; mana: true on Mana's answer to an @mana, which
// goes out on its own (addManaAnswer), never on a draft answer to a question to the owner, which waits for him. owner: on
// an answer made with the owner's memory (lib/assistant.mjs), the number of the chat he confirmed as his: it goes nowhere
// else.
// status: pending → approved → sent | failed; or rejected; expired (pending past expiresAt); refused (the
// chat isn't allowed: kept, so the cockpit can show the refusal).
//
// Plain functions on a plain array, plus the file I/O, so test/drafts.test.mjs covers them without Chrome.
import { ME } from "./owner.mjs";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, appendFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { cleanJid, cleanPhone } from "./jid.mjs";

export const STATUSES = ["pending", "approved", "sent", "failed", "rejected", "expired", "refused"];
export const MAX_CHAT = 100;
export const MAX_TEXT = 4000;
export const MAX_LABEL = 40; // from, and the by a caller with the key may give
export const MAX_LOGIN = 80; // the cockpit's x-mana-user
export const KEEP_DECIDED_MS = 7 * 24 * 60 * 60 * 1000;
export const COMPACT_AT = 2000;
export const LIST_DECIDED = 50;
export const MIN_SECRET = 16;
export const ID_RE = /^[A-Za-z0-9_-]{8}$/;
export const KEY_RE = /^[0-9a-f]{32}$/;
export const KINDS = ["transcript", "summary"];
export const MAX_APPROVAL = 500; // the owner's words approving a send in an agent's chat
export const MAX_REPLY_TO = 200; // a WhatsApp message id (data-id), "false_1203...@g.us_3EB0..._447700...@c.us"
const OPEN = new Set(["pending", "approved"]);
// C0 and C1 control characters; text keeps its line breaks (\n), nothing else does.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const CONTROL_BUT_LF = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

// 8 url-safe characters for the id; 128 random bits for the key.
export const newId = () => randomBytes(6).toString("base64url");
export const newKey = () => randomBytes(16).toString("hex");

// A label (from, by): one line, short, no control characters.
export function cleanLabel(s, max = MAX_LABEL) {
  return String(s ?? "").replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

// The message: \r\n and \r become \n, a tab a space, other control characters go, ends trimmed.
export function cleanText(s) {
  return String(s ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(CONTROL_BUT_LF, "").trim();
}

// The text as WhatsApp may give it back: no-break spaces as spaces, runs of spaces as one, line ends
// trimmed. Used to compare the composer, and the sent row, with the draft.
export const normText = (s) => String(s ?? "").replace(/ /g, " ").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).join("\n").trim();
export const sameText = (a, b) => normText(a) === normText(b);

// Is this sent row the draft? WhatsApp Web draws *bold*, _italic_, ~strike~ and `code` without their
// marks, and a list or a quote without its "1. ", "- " or "> ", and shows a long message's start with "Read more": the start then has to match, 100 characters
// at least. The caller has already checked the row is the owner's and new since the send began.
export function sentMatches(rowText, text) {
  const plain = (s) => normText(normText(s).replace(/^(?:\d+\.|[-*>]) /gm, "").replace(/[*_~`]/g, ""));
  if (sameText(rowText, text) || plain(rowText) === plain(text)) return true;
  const shown = plain(rowText).replace(/\s*(?:…|\.\.\.)?\s*(?:Read more)?$/i, "").trim();
  return shown.length >= 100 && plain(text).startsWith(shown);
}

// The same for a quoted reply: the watcher reads such a row as "(reply to: <the quoted message>) <text>"
// (lib/wa.mjs JS_READ_MESSAGES), and the quoted part may hold brackets of its own, so every ") " is tried as
// its end.
export function sentReplyMatches(rowText, text) {
  const row = String(rowText ?? "");
  if (sentMatches(row, text)) return true;
  if (!row.startsWith("(reply to: ")) return false;
  for (let at = row.indexOf(") "); at >= 0; at = row.indexOf(") ", at + 1)) {
    if (sentMatches(row.slice(at + 2), text)) return true;
  }
  return false;
}

// A voice note's reply that couldn't quote the note says which note it answers, in bold on a line of its own, so nobody
// takes it for part of the text: "*Re voice note (1:04)*", then the text. The length is what WhatsApp shows on the note,
// the same for everyone, where a time of day would be right on one clock only (seconds: the note's, when it's known). His
// own typed reply to a message (direct, no kind) goes as he wrote it: it's his words, and it may answer any message.
export function replyText(d, seconds) {
  if (d?.direct && !d?.kind) return String(d?.text ?? "");
  const s = Math.round(Number(seconds));
  const long = s > 0 ? ` (${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")})` : "";
  return `*Re voice note${long}*\n${String(d?.text ?? "")}`;
}

/** A chat's message without that line: { note: which note it named, "" when it had none, text }. WhatsApp shows bold without
 *  its marks. Older messages have it in front of their text, with the time: "Re voice note 14:05: …". */
export function splitNoteLine(row) {
  const s = String(row ?? "");
  const m = /^\*?Re voice note(?: \((\d+:\d\d)\)\*?\s+|\*?\n\s*|(?: \d\d:\d\d)?: )/.exec(s);
  return m ? { note: `Voice note${m[1] ? ` ${m[1]}` : ""}`, text: s.slice(m[0].length) } : { note: "", text: s };
}

// A new draft's chat, text, from, kind and replyTo, cleaned; or why it can't be one (a 400).
export function checkDraft(input) {
  const o = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  if (typeof o.chat !== "string") return { error: "chat must be a string" };
  const chat = o.chat.replace(CONTROL, "").trim();
  if (!chat) return { error: "chat is empty" };
  if (chat.length > MAX_CHAT) return { error: `chat is longer than ${MAX_CHAT} characters` };
  if (typeof o.text !== "string") return { error: "text must be a string" };
  const text = cleanText(o.text);
  if (!text) return { error: "text is empty" };
  if (text.length > MAX_TEXT) return { error: `text is ${text.length} characters; at most ${MAX_TEXT}` };
  if (o.kind != null && !KINDS.includes(o.kind)) return { error: `kind must be one of ${KINDS.join(", ")}` };
  let replyTo = null;
  if (o.replyTo != null) {
    if (typeof o.replyTo !== "string" || !o.replyTo.trim() || o.replyTo.length > MAX_REPLY_TO || /[\s\u0000-\u001f\u007f-\u009f]/.test(o.replyTo.trim())) {
      return { error: "replyTo must be a message id" };
    }
    replyTo = o.replyTo.trim();
  }
  return { chat, text, from: cleanLabel(o.from) || "unknown", kind: o.kind ?? null, replyTo };
}

// Who may be sent to: groups.json's sendTo and the chats the watcher reads (an entry's own chat), by Mana's
// exact name for it (README "Which chat is which"). null when the chat is allowed, else the reason (a 403).
export function refusal(chat, sendTo, groupNames) {
  if (!sendTo.length && !groupNames.length) return "sendTo is empty and no groups are watched: nothing may be sent";
  if (sendTo.includes(chat) || groupNames.includes(chat)) return null;
  return `chat "${chat}" is not in sendTo or the watched groups`;
}

// auto: true lets the transcriber's reply skip the approval, and only that: from "transcribe", to a group
// the watcher reads (where the voice note came from), set to post its voice notes back on its own (autoChats:
// voice "everyone"), with the cockpit secret. Anything less and the flag is ignored, not refused:
// the draft waits for the owner like any other, and ignored says what was missing.
export function autoDecision({ auto, from, chat }, { groupNames, autoChats = groupNames, secretOk }) {
  if (auto !== true) return { auto: false };
  if (!secretOk) return { auto: false, ignored: "no secret" };
  if (from !== "transcribe") return { auto: false, ignored: `from "${from}" is not transcribe` };
  if (!groupNames.includes(chat)) return { auto: false, ignored: `"${chat}" is not a watched group` };
  if (!autoChats.includes(chat)) return { auto: false, ignored: `"${chat}" doesn't post voice notes back on its own` };
  return { auto: true };
}

// The cockpit's secret: at least MIN_SECRET characters, compared in constant time. Hashing both sides
// makes the lengths equal, so a wrong length takes as long as a wrong byte.
export function secretMatches(expected, given) {
  if (typeof expected !== "string" || expected.length < MIN_SECRET || typeof given !== "string" || !given) return false;
  return timingSafeEqual(createHash("sha256").update(expected).digest(), createHash("sha256").update(given).digest());
}

export function keyMatches(d, key) {
  if (typeof key !== "string" || !KEY_RE.test(key) || typeof d?.key !== "string" || d.key.length !== key.length) return false;
  return timingSafeEqual(Buffer.from(d.key), Buffer.from(key));
}

const freshId = (drafts) => {
  let id = newId();
  while (drafts.some((d) => d.id === id)) id = newId();
  return id;
};

// A new draft from a caller's input. Returns { code: 201, draft } (pending, or approved when auto holds),
// { code: 403, error, draft } (refused, and kept), or { code: 400, error } (nothing kept). autoIgnored:
// why an auto: true didn't count. replyTo counts only for a voice note in the draft's own chat: note(chat, id)
// gives that note's time, or null, and then the draft goes as a plain message (replyIgnored says why).
export function addDraft(drafts, input, { sendTo = [], groupNames = [], autoChats = groupNames, secretOk = false, note = () => null, now, ttlMs }) {
  const c = checkDraft(input);
  if (c.error) return { code: 400, error: c.error };
  const why = refusal(c.chat, sendTo, groupNames);
  const a = why ? { auto: false } : autoDecision({ auto: input.auto, from: c.from, chat: c.chat }, { groupNames, autoChats, secretOk });
  const replyAt = c.replyTo ? note(c.chat, c.replyTo) : null;
  const replyTo = Number.isFinite(replyAt) ? c.replyTo : null;
  const d = {
    id: freshId(drafts), chat: c.chat, text: c.text, from: c.from, createdAt: now, expiresAt: now + ttlMs,
    status: why ? "refused" : a.auto ? "approved" : "pending",
    by: a.auto ? `auto:${c.kind === "summary" ? "summary" : "transcribe"}` : null, decidedAt: why || a.auto ? now : null,
    sentAt: null, waId: null, error: why, auto: a.auto, telegram: { messageId: null }, key: newKey(),
    kind: c.kind, replyTo, replyAt: replyTo ? replyAt : null, direct: false, quote: null, jid: null, dev: false,
  };
  drafts.push(d);
  return {
    code: why ? 403 : 201, draft: d, ...(why ? { error: why } : {}), ...(a.ignored ? { autoIgnored: a.ignored } : {}),
    ...(c.replyTo && !replyTo ? { replyIgnored: `${c.replyTo.slice(0, 40)} is not a voice note in "${c.chat}"` } : {}),
  };
}

// The owner's own message, typed in the cockpit's composer, or a voice note's transcript or summary he posts back
// with Send to chat under the note (kind, and replyTo: the note's id; it goes out quoting the note). His Send is
// the approval, so the draft starts approved (by "cockpit:<login>", from "owner", direct), never waits, and
// nobody is asked in Telegram. The same checks as any draft: a chat outside sendTo and the watched groups is
// refused (403) and kept as no draft, since nothing was queued; bad input is a 400. A kind needs a replyTo, which must
// be a voice note in that chat (note(chat, id) gives its time, or null). A replyTo with no kind is Reply in a message's
// menu: what he typed, quoting any message of that chat the watcher has (message(chat, id), the same way).
export function addDirect(drafts, input, { sendTo = [], groupNames = [], login, note = () => null, message = note, now, ttlMs }) {
  const c = checkDraft({ chat: input?.chat, text: input?.text, from: "owner", kind: input?.kind, replyTo: input?.replyTo });
  if (c.error) return { code: 400, error: c.error };
  const why = refusal(c.chat, sendTo, groupNames);
  if (why) return { code: 403, error: why };
  const who = cleanLabel(login, MAX_LOGIN);
  if (!who) return { code: 403, error: `only ${ME}, signed in to the cockpit, sends their own messages` };
  if (c.kind && !c.replyTo) return { code: 400, error: "kind needs replyTo, the voice note it answers" };
  const replyAt = c.replyTo ? (c.kind ? note : message)(c.chat, c.replyTo) : null;
  if (c.replyTo && !Number.isFinite(replyAt)) return { code: 400, error: `that ${c.kind ? "voice note" : "message"} isn't in Mana's copy of "${c.chat}"` };
  const d = {
    id: freshId(drafts), chat: c.chat, text: c.text, from: "owner", createdAt: now, expiresAt: now + ttlMs,
    status: "approved", by: `cockpit:${who}`, decidedAt: now,
    sentAt: null, waId: null, error: null, auto: false, telegram: { messageId: null }, key: newKey(),
    kind: c.kind, replyTo: c.replyTo, replyAt: c.replyTo ? replyAt : null, direct: true, quote: null, jid: null, dev: false,
  };
  drafts.push(d);
  return { code: 201, draft: d };
}

// An agent's message whose exact text the owner approved in his chat with that agent (Mana's whatsapp_draft with
// authorization): the approval happened there, so the draft starts approved (by "chat:<agent>"), keeps his
// words as approval, and goes out without a second ask. The same chat checks as any draft; a refused chat
// keeps no draft (nothing was queued), bad input or no approval words is a 400. It never carries auto,
// kind or replyTo: it's a plain message from the agent.
export function addChatApproved(drafts, input, { sendTo = [], groupNames = [], now, ttlMs }) {
  const c = checkDraft({ chat: input?.chat, text: input?.text, from: input?.from });
  if (c.error) return { code: 400, error: c.error };
  if (typeof input?.approval !== "string") return { code: 400, error: "approval must be a string" };
  const approval = input.approval.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if (!approval) return { code: 400, error: `approval is empty: quote ${ME}'s words approving this send` };
  if (approval.length > MAX_APPROVAL) return { code: 400, error: `approval is longer than ${MAX_APPROVAL} characters` };
  const why = refusal(c.chat, sendTo, groupNames);
  if (why) return { code: 403, error: why };
  const agent = c.from.replace(/^mcp:/, "") || "agent";
  const d = {
    id: freshId(drafts), chat: c.chat, text: c.text, from: c.from, createdAt: now, expiresAt: now + ttlMs,
    status: "approved", by: cleanLabel(`chat:${agent}`, MAX_LABEL + 10), decidedAt: now,
    sentAt: null, waId: null, error: null, auto: false, telegram: { messageId: null }, key: newKey(),
    kind: null, replyTo: null, replyAt: null, direct: false, quote: null, jid: null, dev: false, approval,
  };
  drafts.push(d);
  return { code: 201, draft: d };
}

const MANA_START = /^Mana: \S/;
const cleanAnswers = (v) => (typeof v === "string" && v.trim() && v.length <= MAX_REPLY_TO && !/[\s\u0000-\u001f\u007f-\u009f]/.test(v.trim()) ? v.trim() : null);

// Mana's answer to an @mana in a watched chat that lets it go by itself (lib/replies.mjs). It goes out at once,
// with nobody asked (docs/decisions/0039: an @mana invites Mana's answer, and its "Mana: " start keeps it from passing
// as the owner's words): from "mana", by "auto:mana", auto and mana true. answers: the id of the message it answers. Only a
// watched chat (groupNames), never one that is only in sendTo. input.owner: the owner's number, when the answer was made
// with his memory. → { code: 201, draft }, or { code: 400 | 403, error } and nothing kept.
export function addManaAnswer(drafts, input, { groupNames = [], now, ttlMs, own = false }) {
  const c = checkDraft({ chat: input?.chat, text: input?.text, from: "mana" });
  if (c.error) return { code: 400, error: c.error };
  if (!own && !MANA_START.test(c.text)) return { code: 400, error: 'Mana\'s answer to @mana starts with "Mana: "' };
  if (!groupNames.includes(c.chat)) return { code: 403, error: `"${c.chat}" is not a watched chat` };
  const answers = cleanAnswers(input?.answers);
  const owner = cleanPhone(input?.owner);
  if (input?.owner != null && !owner) return { code: 400, error: "owner must be a number" };
  const d = {
    id: freshId(drafts), chat: c.chat, text: c.text, from: "mana", createdAt: now, expiresAt: now + ttlMs,
    status: "approved", by: "auto:mana", decidedAt: now, sentAt: null, waId: null, error: null, auto: true,
    telegram: { messageId: null }, key: newKey(), kind: null, replyTo: null, replyAt: null, direct: false, quote: null, jid: null, dev: false,
    mana: true, ...(answers ? { answers } : {}), ...(owner ? { owner } : {}),
  };
  drafts.push(d);
  return { code: 201, draft: d };
}

// A draft answer to a question to the owner, in a watched chat whose Replies are Suggest or Live
// (lib/replies.mjs). It waits for his approval like any draft, and nothing approves it but him: never auto. from
// "mana"; answers: the id of the message it answers. → { code: 201, draft }, or { code: 400 | 403, error } and nothing
// kept.
export function addAnswerDraft(drafts, input, { groupNames = [], now, ttlMs }) {
  const c = checkDraft({ chat: input?.chat, text: input?.text, from: "mana" });
  if (c.error) return { code: 400, error: c.error };
  if (!groupNames.includes(c.chat)) return { code: 403, error: `"${c.chat}" is not a watched chat` };
  const answers = cleanAnswers(input?.answers);
  const d = {
    id: freshId(drafts), chat: c.chat, text: c.text, from: "mana", createdAt: now, expiresAt: now + ttlMs,
    status: "pending", by: null, decidedAt: null, sentAt: null, waId: null, error: null, auto: false,
    telegram: { messageId: null }, key: newKey(), kind: null, replyTo: null, replyAt: null, direct: false, quote: null, jid: null, dev: false,
    ...(answers ? { answers } : {}),
  };
  drafts.push(d);
  return { code: 201, draft: d };
}

// The owner's answer to a pending draft: with its key, or trusted (the cockpit's secret door). who is
// stored as by. A wrong key or a draft no longer pending gives a reason and changes nothing.
export function decide(drafts, id, key, decision, who, now, { trusted = false } = {}) {
  if (decision !== "approve" && decision !== "reject") return { code: 400, error: "decision must be approve or reject" };
  const d = drafts.find((x) => x.id === id);
  if (!d) return { code: 404, error: "no such draft" };
  if (!trusted && !keyMatches(d, key)) return { code: 403, error: "wrong key" };
  if (d.status === "pending" && now >= d.expiresAt) return { code: 409, error: "already expired" };
  if (d.status !== "pending") return { code: 409, error: `already ${d.status}` };
  d.status = decision === "approve" ? "approved" : "rejected";
  d.by = cleanLabel(who, MAX_LOGIN + 20) || "unknown";
  d.decidedAt = now;
  return { code: 200, draft: d };
}

// The answer drafts (answers, not Mana's own) still waiting in a chat that the owner made needless: he wrote there himself
// after the message they answer, or after the draft was made when Mana no longer has that message. msgs: the chat's
// messages in order; ownIds: the ids of those he wrote himself. Nothing changes here: the caller skips them.
export function answeredByOwner(drafts, chat, msgs, ownIds) {
  const at = (m) => Number(m.ts) || Number(m.seenAt) || 0;
  const own = msgs.map((m, i) => ({ m, i })).filter(({ m }) => ownIds.has(m.id));
  if (!own.length) return [];
  return drafts.filter((d) => {
    if (d.status !== "pending" || d.chat !== chat || !d.answers || d.mana) return false;
    const i = msgs.findIndex((m) => m.id === d.answers);
    return own.some((o) => (i >= 0 ? o.i > i : at(o.m) > d.createdAt));
  });
}

// Pending drafts past expiresAt become expired. Returns the ones that changed.
export function expire(drafts, now) {
  const changed = [];
  for (const d of drafts) {
    if (d.status !== "pending" || now < d.expiresAt) continue;
    d.status = "expired";
    d.decidedAt = d.expiresAt;
    changed.push(d);
  }
  return changed;
}

// After a restart, a draft still approved may have gone out half way through its send. It is never sent
// again (that could send it twice): it fails, saying to look at the chat. Returns the ones that changed.
export function interrupted(drafts) {
  const changed = [];
  for (const d of drafts) {
    if (d.status !== "approved") continue;
    d.status = "failed";
    d.error = "the watcher restarted before this was confirmed sent; check the chat before sending it again";
    changed.push(d);
  }
  return changed;
}

export function markSent(d, waId, now) {
  Object.assign(d, { status: "sent", sentAt: now, waId: waId || null, error: null });
}

export function markFailed(d, error) {
  Object.assign(d, { status: "failed", error: String(error || "failed").slice(0, 300) });
}

export const pending = (drafts) => drafts.filter((d) => d.status === "pending");

// Everything but the key.
export function publicDraft(d) {
  const { key: _key, ...rest } = d;
  return structuredClone(rest);
}

// GET /drafts: every open draft (pending, approved) and the last 50 decided, newest first.
export function listPublic(drafts) {
  const newest = drafts.map((d, i) => [d, i]).sort((a, b) => b[0].createdAt - a[0].createdAt || b[1] - a[1]).map(([d]) => d);
  let decided = 0;
  return newest.filter((d) => OPEN.has(d.status) || decided++ < LIST_DECIDED).map(publicDraft);
}

export function counts(drafts) {
  const c = { pending: 0, sent: 0, failed: 0 };
  for (const d of drafts) if (d.status in c) c[d.status]++;
  return c;
}

// Decided drafts go 7 days after their last change. Returns how many went.
export function prune(drafts, now, keepMs = KEEP_DECIDED_MS) {
  const keep = drafts.filter((d) => OPEN.has(d.status) || now - Math.max(d.createdAt || 0, d.decidedAt || 0, d.sentAt || 0) < keepMs);
  const gone = drafts.length - keep.length;
  drafts.splice(0, drafts.length, ...keep);
  return gone;
}

// A line from the file, or null when it isn't a draft.
export function normalizeDraft(d) {
  if (!d || typeof d !== "object" || typeof d.id !== "string" || !ID_RE.test(d.id) || typeof d.key !== "string" || !KEY_RE.test(d.key)) return null;
  if (!STATUSES.includes(d.status) || typeof d.chat !== "string" || typeof d.text !== "string") return null;
  const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : null);
  return {
    id: d.id, chat: d.chat, text: d.text, from: typeof d.from === "string" ? d.from : "unknown",
    createdAt: num(d.createdAt) ?? 0, expiresAt: num(d.expiresAt) ?? 0, status: d.status,
    by: typeof d.by === "string" ? d.by : null, decidedAt: num(d.decidedAt), sentAt: num(d.sentAt),
    waId: typeof d.waId === "string" ? d.waId : null, error: typeof d.error === "string" ? d.error : null,
    auto: d.auto === true, telegram: { messageId: num(d.telegram?.messageId), ...(typeof d.telegram?.voice === "string" ? { voice: d.telegram.voice } : {}) }, key: d.key,
    kind: KINDS.includes(d.kind) ? d.kind : null,
    replyTo: typeof d.replyTo === "string" && d.replyTo ? d.replyTo : null, replyAt: num(d.replyAt),
    direct: d.direct === true, quote: d.quote === "set" || d.quote === "fallback" ? d.quote : null,
    // The chat's WhatsApp id when the draft was queued (lib/jid.mjs): the send goes only to a chat that has it.
    jid: cleanJid(d.jid),
    // A dev copy's send (watcher.mjs, WA_SNAPSHOT): marked sent, never typed into WhatsApp.
    dev: d.dev === true,
    // The owner's words approving it in an agent's chat (addChatApproved); absent on every other draft.
    ...(typeof d.approval === "string" && d.approval ? { approval: d.approval.slice(0, MAX_APPROVAL) } : {}),
    // A chat's Replies (addManaAnswer, addAnswerDraft): the message it answers, and whether it's Mana's own answer.
    ...(cleanAnswers(d.answers) ? { answers: cleanAnswers(d.answers) } : {}),
    ...(d.mana === true ? { mana: true } : {}),
    // An answer made with the owner's memory: his number, which its chat has to have when it's sent.
    ...(cleanPhone(d.owner) ? { owner: cleanPhone(d.owner) } : {}),
  };
}

// The drafts in the file, the last line per id winning, oldest first; lines counts every line, for the
// compaction. A line that doesn't read (a write cut off by a crash) is skipped and logged.
export function loadDrafts(file, log = () => {}) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return { drafts: [], lines: 0 }; throw e; }
  const byId = new Map();
  let lines = 0;
  let bad = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    lines++;
    let d = null;
    try { d = normalizeDraft(JSON.parse(line)); } catch { /* counted below */ }
    if (!d) { bad++; continue; }
    byId.set(d.id, d);
  }
  if (bad) log(`error drafts: ${bad} line(s) in ${file} didn't read; skipped them`);
  return { drafts: [...byId.values()].sort((a, b) => a.createdAt - b.createdAt), lines };
}

export function appendDraft(file, d) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, JSON.stringify(d) + "\n", { mode: 0o600 });
}

// One line per draft, written next to the file and renamed over it.
export function saveDrafts(file, drafts) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, drafts.map((d) => JSON.stringify(d) + "\n").join(""), { mode: 0o600 });
  renameSync(tmp, file);
}

// The file and the drafts in memory together: write(d) appends a change, and past compactAt lines the
// file is pruned and rewritten.
export function draftStore(file, { log = () => {}, now = Date.now, compactAt = COMPACT_AT } = {}) {
  const { drafts, lines } = loadDrafts(file, log);
  let count = lines;
  const compact = () => {
    const gone = prune(drafts, now());
    saveDrafts(file, drafts);
    count = drafts.length;
    return gone;
  };
  return {
    file, drafts,
    lines: () => count,
    write(d) {
      appendDraft(file, d);
      if (++count > compactAt) compact();
    },
    compact,
  };
}
