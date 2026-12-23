// Mana's one conversation with its owner, in whichever window he writes (docs/decisions/0057-one-mana-one-conversation.md).
//
// The record is one ordinary cockpit thread, flagged main in its metadata. Each message says which window it was written
// in, as tool_calls.channel; one that doesn't is from the cockpit.
//
// A Claude session belongs to a window, not to the conversation: its prompt and its tools are set when it starts, and
// differ per window. The thread's metadata keeps one for each, sessions.<channel>: its id, when it was last used, its
// prompt's hash, how much it holds and the last message it has seen. What was said in another window since then goes in
// front of his next message (Turn.carried), so he can start something in one and go on in the other. A session makes
// way for a new one after QUIET_MS without a message, above FULL_TOKENS, when its prompt changed, and when a turn on it
// failed or was cut off. The new one gets the last exchanges in the same way, so he doesn't notice. Older talk isn't
// carried; recall finds what he said in it.
//
// A turn, in any window:
//   const turn = beginTurn("cockpit", systemPrompt);  // before his message goes into the record
//   addMessage({ threadId: turn.threadId, role: "user", content, toolCalls: { channel: "cockpit" } });
//   ...Claude runs on turn.sessionId (resumed when turn.resume), with turn.carried in front of his words...
//   addMessage({ threadId: turn.threadId, role: "mentor", content: answer, toolCalls: { channel: "cockpit" } });
//   endTurn(turn, { tokens });                        // or { failed: true }
// When Claude no longer has the session, renewSession(turn) gives the same turn a new one.
import { createHash, randomUUID } from "node:crypto";
import { createThread, currentUser, db, readThread } from "./db";
import { OWNER } from "./owner";
import type { MessageRole, ToolCalls } from "../types";

export type Channel = "cockpit" | "whatsapp";
const WINDOW: Record<Channel, string> = { cockpit: "in the cockpit", whatsapp: "on WhatsApp" };

export const QUIET_MS = 3 * 3_600_000;
export const FULL_TOKENS = 60_000;
export const CARRY_EXCHANGES = 12;
export const CARRY_CHARS = 12_000; // about 3000 tokens
/** The latest message from each side nearly whole, since "put that in my notes" is about it; older ones shorter. */
const LATEST_CHARS = 4_000;
const OLDER_CHARS = 1_000;
const QUOTE_CHARS = 300;
/** A turn that began longer ago isn't running any more, whatever became of it. */
const RUNNING_MS = 15 * 60_000;

/** One window's Claude session, in the thread's metadata. Times in ms. */
export interface ChannelSession {
  id: string;
  /** When it was last used. */
  at: number;
  /** The hash of the system prompt it started with. */
  prompt: string;
  /** The last message of the conversation it has seen, or had in front of it. */
  seen: number;
  /** How much it held at its last turn (the prompt of that turn's last model call). */
  tokens?: number | null;
  /** The turn running on it: when it began, and the last message before it. */
  open?: { at: number; after: number };
}
type Sessions = Partial<Record<Channel, ChannelSession>>;

/** What a turn runs on. */
export interface Turn {
  channel: Channel;
  threadId: number;
  sessionId: string;
  /** The session has run before: Claude resumes it. */
  resume: boolean;
  /** What was said that the session hasn't seen, as a block to put in front of his words, or "". */
  carried: string;
  /** The last message before this turn. */
  after: number;
}

// ── the record ───────────────────────────────────────────────────────────

interface MainRow { id: number; metadata: string | null }
const findMain = db.prepare<{ user_login: string }, MainRow>(`
  SELECT id, metadata FROM threads
  WHERE user_login = @user_login AND CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.main') END = 1
  ORDER BY id LIMIT 1
`);
const flagMain = db.prepare<{ id: number | bigint; user_login: string }>(
  `UPDATE threads SET metadata = json_set(COALESCE(metadata, '{}'), '$.main', json('true')) WHERE id = @id AND user_login = @user_login`,
);

/** The conversation's thread, made when there's none yet (or he deleted it). The owner's alone: a family member's request can't reach it. */
export function mainThread(): number {
  if (currentUser() !== OWNER.login) throw new Error("Mana's one conversation is the owner's.");
  return db.transaction((): number => {
    const found = findMain.get({ user_login: currentUser() });
    if (found) return found.id;
    const { id } = createThread({ title: "Mana", persona: "house", lean: true });
    flagMain.run({ id, user_login: currentUser() });
    return Number(id);
  }).immediate();
}

const setSession = db.prepare<{ id: number; path: string; session: string; user_login: string }>(
  `UPDATE threads SET metadata = json_set(COALESCE(metadata, '{}'), @path, json(@session)) WHERE id = @id AND user_login = @user_login`,
);
const dropSession = db.prepare<{ id: number; path: string; user_login: string }>(
  `UPDATE threads SET metadata = json_remove(metadata, @path) WHERE id = @id AND user_login = @user_login`,
);
const pathOf = (channel: Channel): string => `$.sessions.${channel}`;
const save = (id: number, channel: Channel, session: ChannelSession): void => {
  setSession.run({ id, path: pathOf(channel), session: JSON.stringify(session), user_login: currentUser() });
};

function sessionsOf(threadId: number): Sessions {
  const raw = readThread(threadId)?.metadata.sessions;
  const out: Sessions = {};
  if (!raw || typeof raw !== "object") return out;
  for (const channel of Object.keys(WINDOW) as Channel[]) {
    const s = (raw as Record<string, unknown>)[channel] as ChannelSession | undefined;
    if (s && typeof s.id === "string" && Number.isFinite(s.at) && Number.isFinite(s.seen)) out[channel] = s;
  }
  return out;
}

const lastId = db.prepare<{ id: number; user_login: string }, { id: number | null }>(
  `SELECT MAX(id) AS id FROM messages WHERE thread_id = @id AND user_login = @user_login`,
);
const markFailed = db.prepare<{ id: number; after: number; channel: Channel; user_login: string }>(`
  UPDATE messages SET tool_calls = json_set(COALESCE(tool_calls, '{}'), '$.failed', json('true'))
  WHERE thread_id = @id AND user_login = @user_login AND role = 'user' AND id > @after
    AND COALESCE(json_extract(tool_calls, '$.channel'), 'cockpit') = @channel
`);
/** The turn still open on a session didn't get to its end: his messages in it say so from now on. */
const cutOff = (id: number, channel: Channel, session: ChannelSession | undefined): void => {
  if (session?.open) markFailed.run({ id, after: session.open.after, channel, user_login: currentUser() });
};

// ── what was said earlier ────────────────────────────────────────────────

interface Said { id: number; role: MessageRole; content: string; tool_calls: string | null; created_at: number; private: 0 | 1 }
const saidBetween = db.prepare<{ id: number; since: number; upTo: number; user_login: string }, Said>(`
  SELECT id, role, content, tool_calls, created_at, private FROM messages
  WHERE thread_id = @id AND user_login = @user_login AND role IN ('user', 'mentor') AND id > @since AND id <= @upTo
  ORDER BY id DESC LIMIT 200
`);

const STAMP = new Intl.DateTimeFormat("en-GB", { timeZone: OWNER.timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max).trimEnd()} [cut here]` : text);
const parse = (json: string | null): ToolCalls => {
  try { return (json && (JSON.parse(json) as ToolCalls)) || {}; } catch { return {}; }
};
const channelOf = (tool: ToolCalls): Channel => (Object.hasOwn(WINDOW, String(tool.channel)) ? (tool.channel as Channel) : "cockpit");

/** He keeps a message to the window he wrote it in with <private>…</private>. */
export const markedPrivate = (text: string): boolean => /<private>[\s\S]*<\/private>/i.test(text);

/** The Claude CLI takes @word at the start of a word for a file to attach. A word joiner in front keeps it a word, and it
 *  reads the same. */
export const noFileMentions = (text: string): string => text.replace(/(^|[^\p{L}\p{N}_\u2060])@(?=\S)/gu, "$1\u2060@");

/** Texts others wrote, kept with his message (tool_calls.quotes, .forwarded). Without straight quotes: those mark where they end. */
const others = (v: unknown): string[] => (Array.isArray(v) ? v : []).filter((t): t is string => typeof t === "string" && !!t.trim()).map((t) => t.trim().replace(/"/g, "”"));

// One message as a line. What it goes on with is indented, so nothing written in a message passes for the next one, it
// can't close the block, and it attaches no file. What he forwarded is said nowhere else, so it gets the room his own
// words leave.
function line(m: Said, tool: ToolCalls, max: number): string {
  const own = clip(m.content.trim(), max);
  const forwarded = clip(others(tool.forwarded).join('", "'), Math.max(QUOTE_CHARS, max - own.length));
  const text = [
    ...others(tool.quotes).map((q) => `[quoting: "${clip(q.replace(/\s+/g, " "), QUOTE_CHARS)}"]`),
    forwarded ? `[forwarded: "${forwarded}"]` : "",
    own,
    tool.attachments?.length ? "[a file came with it]" : "",
    tool.failed === true ? "[this went wrong before you were done with it: part of it may have happened]" : "",
  ].filter(Boolean).join("\n").replace(/<(\/?earlier-conversation)/gi, "‹$1").replace(/\n/g, "\n  ");
  return `[${STAMP.format(m.created_at * 1000).replace(/,/g, "")}, ${WINDOW[channelOf(tool)]}] ${m.role === "user" ? OWNER.firstName : "You"}: ${noFileMentions(text)}`;
}

/** A message's text for a model that gets the conversation as plain messages (GPT), with what he quoted or forwarded. */
export function withPassages(content: string, tool: ToolCalls | null): string {
  const passage = (kind: string, list: string[]): string[] => list.map((t) => `[${kind}: "${clip(t, OLDER_CHARS)}"]`);
  return [...passage("quoting", others(tool?.quotes)), ...passage("forwarded", others(tool?.forwarded)), content].filter(Boolean).join("\n");
}

/**
 * What goes in front of his message, and up to which message the session has seen everything then. A session that goes on
 * has this window's talk already, so it gets what was said in the others after `since`. A new one (since null) gets it
 * all. What another window is still answering waits for the next turn, so it arrives whole. Private messages and the
 * answers to them stay out.
 */
function earlier(threadId: number, channel: Channel, sessions: Sessions, o: { since: number | null; upTo: number; now: number }): { block: string; seen: number } {
  const running = new Map<Channel, number>();
  for (const [c, s] of Object.entries(sessions) as Array<[Channel, ChannelSession]>) {
    if (c !== channel && s.open && o.now - s.open.at < RUNNING_MS) running.set(c, s.open.after);
  }
  const seen = Math.min(o.upTo, ...running.values());
  const secret = new Set<Channel>();
  const said: Array<{ m: Said; tool: ToolCalls }> = [];
  for (const m of saidBetween.all({ id: threadId, since: o.since ?? 0, upTo: o.upTo, user_login: currentUser() }).reverse()) {
    const tool = parse(m.tool_calls);
    const where = channelOf(tool);
    if (m.role === "user") { if (m.private) secret.add(where); else secret.delete(where); }
    if (m.private || secret.has(where)) continue;
    if (o.since !== null && where === channel) continue;
    if (m.id > (running.get(where) ?? Infinity)) continue;
    if (!m.content.trim() && !tool.attachments?.length) continue;
    said.push({ m, tool });
  }
  const lines: string[] = [];
  const latest = new Set<MessageRole>();
  let chars = 0;
  let exchanges = 0;
  for (const { m, tool } of [...said].reverse()) {
    const text = line(m, tool, latest.has(m.role) ? OLDER_CHARS : LATEST_CHARS);
    if (exchanges >= CARRY_EXCHANGES || chars + text.length > CARRY_CHARS) break;
    latest.add(m.role);
    chars += text.length;
    if (m.role === "user") exchanges += 1;
    lines.unshift(text);
  }
  if (!lines.length) return { block: "", seen };
  const head = `What you and ${OWNER.firstName} said before this message, oldest first. It's there so you can follow him: it has been answered, so don't answer or do any of it again.${lines.length < said.length ? " There was more before it, which recall finds." : ""}`;
  return { block: `<earlier-conversation>\n${head}\n\n${lines.join("\n")}\n</earlier-conversation>\n\n`, seen };
}

/** The conversation's last messages for a model that keeps no session (GPT gets them with every message): without his
 *  private ones and the answers to them. Nor an answer whose question isn't in the list, since that may be private. */
export function withoutPrivate<T extends { role: MessageRole; content: string; tool_calls: ToolCalls | null }>(messages: T[]): T[] {
  const open = new Set<Channel>(); // the windows whose last question isn't private
  return messages.filter((m) => {
    const where = channelOf(m.tool_calls ?? {});
    if (m.role === "user") { if (markedPrivate(m.content)) open.delete(where); else open.add(where); }
    return open.has(where);
  });
}

// ── turns ────────────────────────────────────────────────────────────────

/**
 * Starts a turn in a window: the session it runs on, going on or new, and what that session has yet to hear. Call it
 * before his message goes into the record, and endTurn when the turn is over, however it ended: a turn still open at
 * the next one was cut off (a restart), and its session isn't used again.
 */
export function beginTurn(channel: Channel, systemPrompt: string, now = Date.now()): Turn {
  const threadId = mainThread();
  const prompt = createHash("sha256").update(systemPrompt).digest("hex").slice(0, 16);
  return db.transaction((): Turn => {
    const sessions = sessionsOf(threadId);
    const last = sessions[channel];
    cutOff(threadId, channel, last);
    const goesOn = !!last && !last.open && last.prompt === prompt && now - last.at <= QUIET_MS && (last.tokens ?? 0) <= FULL_TOKENS;
    const after = lastId.get({ id: threadId, user_login: currentUser() })?.id ?? 0;
    const { block, seen } = earlier(threadId, channel, sessions, { since: goesOn ? last.seen : null, upTo: after, now });
    const sessionId = goesOn ? last.id : randomUUID();
    save(threadId, channel, { id: sessionId, at: now, prompt, seen, ...(goesOn && last.tokens ? { tokens: last.tokens } : {}), open: { at: now, after } });
    return { channel, threadId, sessionId, resume: goesOn, carried: block, after };
  }).immediate();
}

/** The window's session is over: a turn there runs without one (a GPT model), so what it holds is no longer the whole
 *  talk. Call it before his message goes into the record. */
export function forgetSession(channel: Channel): void {
  const threadId = mainThread();
  db.transaction(() => {
    cutOff(threadId, channel, sessionsOf(threadId)[channel]);
    dropSession.run({ id: threadId, path: pathOf(channel), user_login: currentUser() });
  }).immediate();
}

/** The same turn on a new session, for when Claude no longer has the one it was to resume. */
export function renewSession(turn: Turn, now = Date.now()): Turn {
  return db.transaction((): Turn => {
    const sessions = sessionsOf(turn.threadId);
    const sessionId = randomUUID();
    const { block, seen } = earlier(turn.threadId, turn.channel, sessions, { since: null, upTo: turn.after, now });
    const mine = sessions[turn.channel];
    if (mine?.id === turn.sessionId) save(turn.threadId, turn.channel, { id: sessionId, at: now, prompt: mine.prompt, seen, open: { at: now, after: turn.after } });
    return { ...turn, sessionId, resume: false, carried: block };
  }).immediate();
}

/** The turn is over. tokens: how much the session holds now. failed: his message is marked so in the record, and the
 *  next turn starts on a new session. */
export function endTurn(turn: Turn, end: { tokens?: number | null; failed?: boolean } = {}, now = Date.now()): void {
  db.transaction(() => {
    const mine = sessionsOf(turn.threadId)[turn.channel];
    // Another turn has begun in this window since. It marked this one as cut off, and what came after is its own.
    if (mine?.id !== turn.sessionId) return;
    if (end.failed) {
      cutOff(turn.threadId, turn.channel, mine);
      dropSession.run({ id: turn.threadId, path: pathOf(turn.channel), user_login: currentUser() });
    } else {
      const { open: _over, ...session } = mine;
      save(turn.threadId, turn.channel, { ...session, at: now, tokens: end.tokens ?? mine.tokens ?? null });
    }
  }).immediate();
}
