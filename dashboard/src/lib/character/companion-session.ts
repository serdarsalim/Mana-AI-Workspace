// One conversation that never ends, without context fatigue (R2).
//
// To him it's one conversation. Underneath, each day is a conversation id
// (companion:YYYY-MM-DD), and inside a day the model session is warm for
// speed but rotated every ~12 exchanges or past a token threshold, so it
// never piles up. Continuity across a rotation comes from memory and the
// last few exchanges, not from a growing thread.
//
// Extract first: exchanges older than the last few may not be in memory
// yet, because idle extraction waits for 30 quiet minutes. So when a
// session reaches its limit, extraction of those exchanges starts at once
// (he's reading the reply), and the next turn waits for it, briefly,
// before opening the new session. If it isn't done in time, the new
// session's first turn carries those exchanges as text instead, so
// nothing falls through the gap either way.
//
// Coming back after a break is a rotation too. After 30 quiet minutes the
// day so far has gone to memory (idle extraction), and resuming the old
// thread would have the model carry on as if he never left. So his next
// message opens a new session, and the last few exchanges arrive labelled
// with how long ago they were.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

export interface SessionState {
  conversation: string;
  sessionId: string;
  /** Exchanges answered in this session. */
  exchanges: number;
  /** Estimated tokens the session holds: every package and reply sent through it. */
  tokens: number;
  startedAt: string;
  lastAt: string;
  /** Set once the session hit a limit: the next turn opens a new one. */
  rotateReason: string | null;
  /** A fingerprint of the instructions it started with. A resumed session keeps its first system prompt, so new instructions need a new session. */
  prompt?: string;
}

export interface RotationTuning {
  /** Exchanges per model session. */
  maxExchanges: number;
  /** Tokens per model session (packages and replies). */
  maxTokens: number;
  /** Exchanges carried into a new session as text. */
  carryExchanges: number;
  /** How long a turn waits for the pre-rotation extraction. */
  extractWaitMs: number;
  /** Quiet this long and he's been away: his next message opens a new
   * session, and the turn says how long it's been. The same 30 minutes as
   * idle extraction. */
  awayMs: number;
}

export const DEFAULT_ROTATION: RotationTuning = { maxExchanges: 12, maxTokens: 24_000, carryExchanges: 4, extractWaitMs: 4_000, awayMs: 30 * 60_000 };

export interface Begin {
  sessionId: string;
  resume: boolean;
  /** First turn of this session: it needs the recent exchanges as text. */
  fresh: boolean;
  /** Why the previous session ended, when this turn opened a new one. */
  rotated: string | null;
  /** True when the pre-rotation extraction hadn't finished in time. */
  extractionPending: boolean;
  /** Messages extracted before rotation, by index: the new session's carry starts after this. */
  savedThrough: number;
  /** When the last exchange before this turn ended, today or on an earlier
   * day. Null when there's no record of one. */
  lastAt: string | null;
}

/** Splits a day's messages into what a fresh session carries and what
 * must be in memory first. `carry` exchanges = 2 * carry messages. */
export function splitForRotation<T>(messages: T[], carryExchanges: number): { older: T[]; recent: T[] } {
  const keep = Math.min(messages.length, carryExchanges * 2);
  return { older: messages.slice(0, messages.length - keep), recent: messages.slice(messages.length - keep) };
}

export class SessionRotator {
  private sessions = new Map<string, SessionState>();
  private extractions = new Map<string, Promise<unknown>>();
  private loaded = false;
  /** The id the next new session takes, chosen early (next()) so its model
   * process can start before the message that opens it. */
  private upcoming: string | null = null;

  constructor(
    /** <dataDir>/sessions.json, so a restart resumes the same session. Null keeps it in memory. */
    private file: string | null,
    /** Writes messages to memory: Character.recordConversation for that conversation. */
    private extract: (conversation: string, messagesThrough: number) => Promise<unknown>,
    public t: RotationTuning = DEFAULT_ROTATION,
    private newId: () => string = randomUUID,
  ) {}

  private async load(): Promise<void> {
    if (this.loaded || !this.file) { this.loaded = true; return; }
    this.loaded = true;
    try {
      const raw = JSON.parse(await fs.readFile(this.file, "utf8")) as SessionState[];
      for (const s of raw) this.sessions.set(s.conversation, s);
    } catch { /* first run */ }
  }

  private async save(): Promise<void> {
    if (!this.file) return;
    // Only today's and yesterday's sessions matter; older ones are dropped.
    const keep = [...this.sessions.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 2);
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(keep, null, 2) + "\n", { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }

  current(conversation: string): SessionState | undefined {
    return this.sessions.get(conversation);
  }

  /** Before a turn: which session it runs in. `messages` is the day so far;
   * `prompt` fingerprints the system prompt, and a session started on other
   * instructions is replaced. */
  async begin(conversation: string, messages: number, at: string, prompt?: string): Promise<Begin> {
    await this.load();
    const lastAt = [...this.sessions.values()].reduce<string | null>((last, x) => (!last || x.lastAt > last ? x.lastAt : last), null);
    const s = this.sessions.get(conversation);
    const quiet = s ? Date.parse(at) - Date.parse(s.lastAt) : 0;
    if (s && !s.rotateReason && s.exchanges > 0 && quiet >= this.t.awayMs) s.rotateReason = `away ${Math.round(quiet / 60_000)} min`;
    if (s && !s.rotateReason && s.exchanges > 0 && prompt && s.prompt !== prompt) s.rotateReason = "new instructions";
    if (s && prompt && s.exchanges === 0) s.prompt = prompt;
    if (s && !s.rotateReason) return { sessionId: s.sessionId, resume: s.exchanges > 0, fresh: s.exchanges === 0, rotated: null, extractionPending: false, savedThrough: 0, lastAt };

    let extractionPending = false;
    let savedThrough = 0;
    const rotated = s?.rotateReason ?? null;
    if (s) {
      // Extract first. Usually already done while he read the last reply.
      const { older } = splitForRotation(Array.from({ length: messages }), this.t.carryExchanges);
      savedThrough = older.length;
      const pending = this.extractions.get(conversation) ?? (older.length ? this.startExtraction(conversation, older.length) : null);
      if (pending) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const waited = new Promise<boolean>(r => { timer = setTimeout(() => r(false), this.t.extractWaitMs); });
        const finished = await Promise.race([pending.then(() => true, () => true), waited]).finally(() => clearTimeout(timer));
        extractionPending = !finished;
      }
    }
    const sessionId = this.upcoming ?? this.newId();
    this.upcoming = null;
    const next: SessionState = { conversation, sessionId, exchanges: 0, tokens: 0, startedAt: at, lastAt: at, rotateReason: null, ...(prompt ? { prompt } : {}) };
    this.sessions.set(conversation, next);
    await this.save();
    return { sessionId: next.sessionId, resume: false, fresh: true, rotated, extractionPending, savedThrough, lastAt };
  }

  /** The session a turn at `at` would run in, without opening it: the
   * current one while it lasts, else the next new one. Same rules as
   * begin(). For starting the model process early. */
  async next(conversation: string, at: string, prompt?: string): Promise<{ sessionId: string; resume: boolean }> {
    await this.load();
    const s = this.sessions.get(conversation);
    const quiet = s ? Date.parse(at) - Date.parse(s.lastAt) : 0;
    const lasts = !!s && !s.rotateReason && !(s.exchanges > 0 && quiet >= this.t.awayMs) && !(s.exchanges > 0 && !!prompt && s.prompt !== prompt);
    if (s && lasts) return { sessionId: s.sessionId, resume: s.exchanges > 0 };
    return { sessionId: (this.upcoming ??= this.newId()), resume: false };
  }

  /** After a turn: count it, and if the session is full, start extracting
   * now so the next turn can rotate without waiting. */
  async end(conversation: string, turn: { tokens: number; at: string; messages: number; contextTokens?: number | null }): Promise<string | null> {
    const s = this.sessions.get(conversation);
    if (!s) return null;
    s.exchanges += 1;
    // The runner's own count is better than an estimate when it reports one.
    s.tokens = turn.contextTokens && turn.contextTokens > 0 ? turn.contextTokens : s.tokens + turn.tokens;
    s.lastAt = turn.at;
    if (s.exchanges >= this.t.maxExchanges) s.rotateReason = `${s.exchanges} exchanges`;
    else if (s.tokens >= this.t.maxTokens) s.rotateReason = `${s.tokens} tokens`;
    await this.save();
    if (s.rotateReason) {
      const { older } = splitForRotation(Array.from({ length: turn.messages }), this.t.carryExchanges);
      if (older.length) this.startExtraction(conversation, older.length);
    }
    return s.rotateReason;
  }

  /** Ends the session early (a failed turn, a new model or name): the next turn opens a new one, extracting first. */
  async retire(conversation: string, reason: string): Promise<void> {
    await this.load();
    const s = this.sessions.get(conversation);
    if (!s || s.rotateReason) return;
    s.rotateReason = reason;
    await this.save();
  }

  private startExtraction(conversation: string, through: number): Promise<unknown> {
    const p = this.extract(conversation, through).finally(() => { if (this.extractions.get(conversation) === p) this.extractions.delete(conversation); });
    this.extractions.set(conversation, p);
    p.catch(() => {});
    return p;
  }

  /** Waits for any extraction in flight (tests, shutdown). */
  async settle(): Promise<void> {
    await Promise.allSettled([...this.extractions.values()]);
  }
}
