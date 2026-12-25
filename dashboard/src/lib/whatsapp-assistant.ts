// Mana as the owner's assistant in his own WhatsApp chat with it. The watcher (tools/whatsapp) hands over what he wrote
// (POST /api/whatsapp/actions/assistant) and sends him the answer. One batch of messages is one turn of the lean chat
// (mentor.ts, its WhatsApp variant), in his one conversation with Mana (mana-conversation.ts).
//
// Once a turn has started its tools may have changed things, so no batch runs twice. Its key is in the watcher's folder
// (assistant.json) before Claude starts, and what came of it after: the same key again gets the stored answer, or waits
// for the one in progress, and one that was running when the cockpit went down is over. Kept KEEP_MS.
//
// Turns run one at a time and are stopped after TURN_MS. A batch waits in line for LINE_MS, then hears "busy" and may
// come again: both together stay under the five minutes the watcher waits.
//
// Deleting, sending and spending wait for his yes in a later message (mcp/src/ask-first.js). Which message can be one is
// decided here: ask-first/turn.json gets the turn's number before each turn, and the turns whose answer he had read when
// he wrote. What he typed while Mana was still at it is no yes to the question that came at the end, nor is a batch
// without a word of his own (a forward), and a turn that failed or said nothing asked him nothing.
import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { claudeUnavailable, redactSecrets } from "./ai";
import { addMessage, getSetting, logAudit, runAsUser } from "./db";
import { DEV, DEV_MODEL_OFF } from "./dev-mode";
import { beginTurn, endTurn, markedPrivate, noFileMentions, renewSession, type Turn } from "./mana-conversation";
import { buildSystemPrompt, leanTurnBlock, runPersistentTurn } from "./mentor";
import { companionEffortArg } from "./models";
import { OWNER } from "./owner";
import { cockpitSecret, watcherFile, watcherUrl } from "./whatsapp";
import type { AssistantMessage, AssistantReply, AssistantRequest } from "./whatsapp-actions";
import { withPhotos, type WithPhotos } from "./whatsapp-pictures";
import {
  answerFrom, because, claudeModel, createLine, CUT_OFF, failedWhy, fitMessage, keepGoing, KEEP_MS, keptIn, LINE_MS, listen, PART_DONE, readWhole, SILENCE, stillKept, timed, writeWhole,
  type Kept as KeptBatch, type Ran as Heard,
} from "./whatsapp-turns";

export { answerFrom, KEEP_MS, LINE_MS, SILENCE };
export const TURN_MS = 4 * 60_000;
/** What fits in one WhatsApp message from the watcher. */
export const ANSWER_CHARS = 4_000;
/** A message that waited longer than this says when it was written. */
const LATE_MS = 5 * 60_000;
/** What gets here sooner than this after an answer was written before he read it: the answer has to be typed into
 *  WhatsApp, read and answered, and the watcher gives him a few seconds to finish. */
export const REPLY_MS = 7_000;
/** One that got here late has its own time, which WhatsApp gives to the minute. A minute more for clocks that differ. */
const WRITTEN_MS = 2 * 60_000;
const EARLY = "(He wrote this before he could read your last answer.)\n";

// ── what he wrote, and what goes back ────────────────────────────────────

/** His own words in the batch, as they go on record and into memory: without what he quoted or forwarded. */
export const hisWords = (messages: AssistantMessage[]): string => messages.map((m) => (m.forwarded ? "" : m.text)).filter(Boolean).join("\n");

/** Nothing in it is his: only what the watcher writes for something that isn't words, "[a photo]" or, when Mana can't take it
 *  in, "[a photo, which Mana can't see yet]". */
export const onlyStandIns = (words: string): boolean => !words.replace(/\[a photo\]|\[an? [^\][\n]{1,60}, which Mana can't [a-z ]{1,20} yet\]/gi, "").trim();

const CLOCK = new Intl.DateTimeFormat("en-GB", { timeZone: OWNER.timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** What somebody else wrote, in a block that nothing in it can close. */
const others = (tag: "quoted" | "forwarded", text: string): string => (text ? `<${tag}>\n${text.replace(/<(\/?(?:quoted|forwarded))/gi, "‹$1")}\n</${tag}>` : "");

/** The batch as Claude reads it: each message in order, what he quoted or forwarded marked as such, and when it was written if that's a while ago. */
export function forClaude(messages: AssistantMessage[], now: number): string {
  return messages.map((m) => [
    m.at > 0 && now - m.at > LATE_MS ? `(written ${CLOCK.format(m.at).replace(/,/g, "")})` : "",
    others("quoted", m.quote),
    m.forwarded ? others("forwarded", m.text) : m.text,
  ].filter(Boolean).join("\n")).join("\n\n");
}

/** The answer at a length WhatsApp takes. The conversation in the cockpit has all of it. */
export const fitWhatsapp = (answer: string): string => fitMessage(answer, ANSWER_CHARS, "\n\n[The rest is in our chat in the cockpit.]");

// ── what's kept in the watcher's folder ──────────────────────────────────

/** turn: the batch's number. */
interface Kept extends KeptBatch { turn?: number }
/** turn: the last turn's number. */
interface Book { turn: number; keys: Map<string, Kept> }

const turnOf = (v: Record<string, unknown> | null): number => (Number.isSafeInteger(v?.turn) && (v!.turn as number) > 0 ? (v!.turn as number) : 0);
const bookFile = (home: string): string => path.join(home, "assistant.json");
export const askFirstFolder = (home: string): string => path.join(home, "ask-first");

export function readBook(home: string): Book {
  const raw = readWhole(bookFile(home));
  return { turn: turnOf(raw), keys: keptIn<Kept>(raw) };
}

function writeBook(home: string, book: Book, now: number): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeWhole(bookFile(home), { turn: book.turn, keys: stillKept(book.keys, now) });
}

const keep = (home: string, key: string, kept: Kept | null, now: number): void => {
  const book = readBook(home);
  if (kept) book.keys.set(key, kept); else book.keys.delete(key);
  writeBook(home, book, now);
};

/** The last turn's number, by either file: a damaged one doesn't start the count again. */
function lastTurn(home: string, book: Book): number {
  const folder = askFirstFolder(home);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  return Math.max(book.turn, turnOf(readWhole(path.join(folder, "turn.json"))));
}

const writeTurn = (home: string, turn: number, session: string, read: number[]): void => writeWhole(path.join(askFirstFolder(home), "turn.json"), { turn, session, read });

/** Which answers he had read when he wrote this batch. read: the numbers of their turns; early: there's one he hadn't.
 *  written: when he wrote the last of it, 0 when that isn't known. */
function whatHeRead(book: Book, arrived: number, written: number): { read: number[]; early: boolean } {
  const answers = [...book.keys.values()].filter((k) => k.state === "done" && k.answer && k.turn);
  const read = answers.filter((k) => arrived - k.at >= REPLY_MS && !(written > 0 && written + WRITTEN_MS <= k.at));
  // The last few are enough: a question counts for three turns.
  return { read: read.map((k) => k.turn!).sort((a, b) => a - b).slice(-5), early: read.length < answers.length };
}

// ── turns ────────────────────────────────────────────────────────────────

export interface AssistantDeps {
  /** The watcher's folder. */
  home: () => string;
  vaultRoot: string;
  /** His words into memory (memory-service.ts captureTurn). */
  capture: (text: string, source: string) => Promise<unknown>;
  // Tests stand in for these.
  run?: typeof runPersistentTurn;
  prompt?: () => Promise<string>;
  watcher?: string;
  dev?: boolean;
  now?: () => number;
  turnMs?: number;
  lineMs?: number;
}

/** gone: Claude no longer has the session. */
interface Ran extends Heard { gone?: boolean }
const afterwards = (what: string, fn: () => void): void => keepGoing("assistant", what, fn);

/** Answers a batch of his messages. One per cockpit: it keeps the line. */
export function createAssistant(deps: AssistantDeps): (req: AssistantRequest) => Promise<AssistantReply> {
  const now = deps.now ?? Date.now;
  const run = deps.run ?? runPersistentTurn;
  const prompt = deps.prompt ?? (() => buildSystemPrompt(deps.vaultRoot, "house", { name: OWNER.name, isOwner: true }, { lean: true, whatsapp: true }));
  const watcher = deps.watcher ?? watcherUrl("mana"); // this chat is on Mana's own account
  const asked = new Map<string, Promise<AssistantReply>>(); // by key, from when it arrives until it's answered
  const line = createLine(1);

  async function answer(req: AssistantRequest): Promise<AssistantReply> {
    const home = deps.home();
    const arrived = now();
    try {
      const had = readBook(home).keys.get(req.key);
      if (had && now() - had.at < KEEP_MS) {
        if (had.state === "done") {
          // The watcher lost it the first time, so he can't have read it before now.
          afterwards("the key", () => keep(home, req.key, { ...had, at: now() }, now()));
          return { ok: true, answer: had.answer ?? "", ...(had.costUsd != null ? { costUsd: had.costUsd } : {}) };
        }
        return { error: had.state === "failed" ? had.error || PART_DONE : CUT_OFF, retry: false };
      }
    } catch (e) {
      return { error: `Mana can't read its own notes on this chat: ${because(e)}`, retry: true };
    }
    if (deps.dev ?? DEV) return { error: DEV_MODEL_OFF, retry: false };
    const off = claudeUnavailable("Mana on WhatsApp");
    if (off) return { error: off.message, retry: true };
    const over = await line("his", deps.lineMs ?? LINE_MS);
    if (!over) return { error: "Mana is still busy with an earlier message.", retry: true };
    try { return await turnOn(home, req, arrived); } finally { over(); }
  }

  /** One run of Claude on the batch. Never throws: failed says what went wrong. */
  async function runOnce(req: AssistantRequest, photos: Promise<WithPhotos<AssistantMessage>>, home: string, systemPrompt: string, turn: Turn, early: boolean, signal: AbortSignal): Promise<Ran> {
    const ran: Ran = await listen(() => run({
      claudeSessionId: turn.sessionId, resumeSession: turn.resume, systemPrompt, signal,
      enrichedUserMessage: photos.then(({ messages }) => noFileMentions(`${leanTurnBlock(true)}${turn.carried}${early ? EARLY : ""}${forClaude(messages, now())}`)),
      images: photos.then((p) => p.images),
      model: claudeModel(req.model), effort: companionEffortArg(req.effort ?? getSetting("cockpit.mentor_effort")),
      allowedTools: "", vaultRoot: deps.vaultRoot, persona: "house",
      operator: { isOwner: true, login: OWNER.login }, lean: { whatsapp: { askFirst: askFirstFolder(home) } },
    }));
    ran.gone = turn.resume && !ran.said && /No conversation found/i.test(ran.failed ?? "");
    return ran;
  }

  async function turnOn(home: string, req: AssistantRequest, arrived: number): Promise<AssistantReply> {
    const words = hisWords(req.messages);
    const isPrivate = markedPrivate(words);
    // Said by others: on record beside his words, never among them (the nightly memory pass reads those as his).
    const quotes = req.messages.map((m) => m.quote).filter(Boolean);
    const forwarded = req.messages.map((m) => (m.forwarded ? m.text : "")).filter(Boolean);

    // Nothing has started until this block is through: when something in it fails, the batch may come again.
    let systemPrompt: string;
    let number: number;
    let heard: { read: number[]; early: boolean };
    let hisId: number;
    let noted = false;
    let begun: Turn | undefined;
    try {
      systemPrompt = await prompt();
      const book = readBook(home);
      number = lastTurn(home, book) + 1;
      // What he says yes with is his own words: a forward that comes after them makes them no newer.
      const own = req.messages.filter((m) => !onlyStandIns(hisWords([m])));
      heard = whatHeRead(book, arrived, Math.max(0, ...(own.length ? own : req.messages).map((m) => m.at)));
      if (!own.length) heard.read = [];
      book.turn = number;
      book.keys.set(req.key, { at: now(), state: "started", turn: number });
      writeBook(home, book, now());
      noted = true;
      begun = beginTurn("whatsapp", systemPrompt, now());
      writeTurn(home, number, begun.sessionId, heard.read);
      hisId = Number(addMessage({ threadId: begun.threadId, role: "user", content: words || `[a ${forwarded.length ? "forwarded" : "quoted"} message]`, isPrivate, toolCalls: { channel: "whatsapp", ...(quotes.length ? { quotes } : {}), ...(forwarded.length ? { forwarded } : {}) } }));
    } catch (e) {
      console.error(`[whatsapp:assistant] not started: ${because(e)}`);
      try { if (begun) endTurn(begun, { failed: true }, now()); } catch { /* still open: the next turn drops the session */ }
      // A key that can't be taken back reads as one that was cut off, so its batch may not come again.
      let retry = true;
      try { if (noted) keep(home, req.key, null, now()); } catch { retry = false; }
      return { error: `Mana couldn't start on this: ${because(e)}`, retry };
    }

    // From here on it has started: whatever happens, this batch doesn't run again.
    let turn = begun;
    const limit = deps.turnMs ?? TURN_MS;
    const time = timed(limit);
    const photos = withPhotos(req.messages, { asked: () => true, fetch: (key) => watcherFile(watcher, key, cockpitSecret(home)) });
    let ran: Ran = await time.first(runOnce(req, photos, home, systemPrompt, turn, heard.early, time.stop));
    if (ran.gone && !time.stop.aborted) {
      // The session was never opened, so nothing of this turn has run: the same turn, on a new one.
      try {
        turn = renewSession(turn, now());
        writeTurn(home, number, turn.sessionId, heard.read);
        ran = await time.first(runOnce(req, photos, home, systemPrompt, turn, heard.early, time.stop));
      } catch (e) { ran.failed = because(e); }
    }
    time.done();

    const { threadId, sessionId } = turn;
    const cost = ran.costUsd != null ? { costUsd: ran.costUsd } : {};
    const audit = (messageId: number | bigint, succeeded: boolean): void => logAudit({ threadId, messageId, tool: "claude_p", params: { sessionId, channel: "whatsapp" }, succeeded });

    if (ran.failed !== null) {
      const why = redactSecrets(because(ran.failed));
      console.error(`[whatsapp:assistant] turn ${number} failed${time.stop.aborted ? " at the time limit" : ""}: ${why}`);
      const error = failedWhy({ why, atLimit: time.stop.aborted, limitMs: limit });
      afterwards("the key", () => keep(home, req.key, { at: now(), state: "failed", turn: number, error, ...cost }, now()));
      afterwards("the session", () => endTurn(turn, { failed: true }, now()));
      afterwards("the audit", () => audit(hisId, false));
      return { error, retry: false };
    }

    // He gets his answer whatever happens to the bookkeeping. The key goes first: it keeps a retry from running again.
    const whole = answerFrom(ran.result, ran.said);
    const answer = fitWhatsapp(whole);
    afterwards("the key", () => keep(home, req.key, { at: now(), state: "done", turn: number, answer, ...cost }, now()));
    afterwards("the record", () => audit(whole ? addMessage({ threadId, role: "mentor", content: whole, isPrivate, tokensIn: ran.tokensIn, tokensOut: ran.tokensOut, toolCalls: { channel: "whatsapp" } }) : hisId, true));
    afterwards("the session", () => endTurn(turn, { tokens: ran.tokens }, now()));
    // Saved under the message's own source, like the cockpit's chat: the nightly pass over the same messages
    // (scripts/distill.ts) then finds it there, instead of saving it twice or bringing back what he had Mana forget.
    if (!isPrivate && !onlyStandIns(words)) {
      void deps.capture(words, `cockpit:thread:${threadId}:user:${hisId}`).catch(() => console.error("[memory] capture queued for retry"));
    }
    return { ok: true, answer, ...cost };
  }

  return (req) => {
    const same = asked.get(req.key);
    if (same) return same;
    const reply = runAsUser(OWNER.login, () => answer(req)).finally(() => asked.delete(req.key));
    asked.set(req.key, reply);
    return reply;
  };
}
