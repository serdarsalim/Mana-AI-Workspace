// What a turn of Mana's on WhatsApp needs, whichever it is for: the owner's own chat (whatsapp-assistant.ts), any other
// (whatsapp-room.ts), or a look into an app's code for him (whatsapp-look.ts). Once a turn has started its tools may have changed things, so what came of it is kept by its key;
// turns wait in line; and one that takes too long is stopped.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getSetting } from "./db";
import type { MentorEvent } from "../types";
import { DEFAULT_MENTOR_MODEL, normalizeModelId, providerOf } from "./models";

/** How long a turn's answer is kept for a watcher that asks again. */
export const KEEP_MS = 24 * 3_600_000;
/** How long a turn waits for others before it. */
export const LINE_MS = 45_000;
/** What the prompts have Mana write when there's nothing to say (60_Agent-System/mana-whatsapp.md, mana-room.md). */
export const SILENCE = "[no answer]";
// What people read when it didn't work: the watcher sends an error on to the chat (tools/whatsapp/lib/assistant.mjs plainWhy).
export const PART_DONE = "Some of it may be done already, so check before you ask again.";
export const CUT_OFF = `Mana was restarted in the middle of this. ${PART_DONE}`;

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const because = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim().slice(0, 200);

// ── files ────────────────────────────────────────────────────────────────

/** Written beside the file and renamed into place, for this user alone. */
export function writeWhole(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** A file's JSON: null when it isn't there or isn't JSON. One that can't be read at all throws. */
export function readWhole(file: string): Record<string, unknown> | null {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  try { const v = JSON.parse(text) as unknown; return isObject(v) ? v : null; } catch { return null; }
}

/** What came of a batch. at: when it started, and from its answer on when that was last handed over. */
export interface Kept { at: number; state: "started" | "done" | "failed"; answer?: string; costUsd?: number; error?: string }

/** The kept batches in a file's keys, by key. */
export const keptIn = <T extends Kept>(raw: Record<string, unknown> | null): Map<string, T> =>
  new Map(Object.entries(isObject(raw?.keys) ? raw.keys : {}).filter((e): e is [string, T & Record<string, unknown>] => isObject(e[1]) && Number.isFinite(e[1].at)));

/** The same as an object to write, without those past KEEP_MS. */
export const stillKept = (keys: Map<string, Kept>, now: number): Record<string, Kept> =>
  Object.fromEntries([...keys].filter(([, k]) => now - k.at < KEEP_MS));

/** The kept batches of one file, read and written whole each time. */
export function keyBook<T extends Kept>(file: string): { read: () => Map<string, T>; keep: (key: string, kept: T | null, now: number) => void } {
  const read = (): Map<string, T> => keptIn<T>(readWhole(file));
  return {
    read,
    keep(key, kept, now) {
      const keys = read();
      if (kept) keys.set(key, kept); else keys.delete(key);
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      writeWhole(file, { keys: stillKept(keys, now) });
    },
  };
}

/** Bookkeeping after a turn: what fails here is logged and changes nothing about the answer. who: "assistant", "room", "look". */
export function keepGoing(who: string, what: string, fn: () => void): void {
  try { fn(); } catch (e) { console.error(`[whatsapp:${who}] ${what} wasn't written: ${because(e)}`); }
}

// ── the line ─────────────────────────────────────────────────────────────

/** A line for turns: one at a time per name, at most `most` in all. Answers with what to call when the turn is over, or
 *  null when waitMs passed first. */
export function createLine(most: number): (name: string, waitMs: number) => Promise<(() => void) | null> {
  const inside = new Map<string, Promise<void>>();
  return async (name, waitMs) => {
    const until = Date.now() + waitMs;
    for (;;) {
      const before = inside.get(name) ?? (inside.size >= most ? Promise.race(inside.values()) : null);
      if (!before) break;
      const left = until - Date.now();
      if (left <= 0) return null;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([before, new Promise<void>((r) => { timer = setTimeout(r, left); })]);
      clearTimeout(timer);
    }
    let over!: () => void;
    inside.set(name, new Promise<void>((r) => { over = () => { inside.delete(name); r(); }; }));
    return over;
  };
}

// ── a run of Claude ──────────────────────────────────────────────────────

/** A Claude model: the one asked for, else the cockpit chat's, else the default (that chat may be on a GPT model, which has none of these tools). */
export function claudeModel(asked: string | undefined): string {
  for (const id of [asked, getSetting("cockpit.mentor_model")]) {
    if (id && /^[a-z][\w.[\]-]{1,80}$/i.test(id) && providerOf(id) === "anthropic") return normalizeModelId(id);
  }
  return DEFAULT_MENTOR_MODEL;
}

/** failed: what went wrong, null when nothing did. said: all it wrote, also between tool calls. result: its last message. */
export interface Ran { failed: string | null; said: string; result: string | null; costUsd?: number; tokens?: number | null; tokensIn?: number | null; tokensOut?: number | null }

/** One turn, heard to its end. Never throws: failed says what went wrong. */
export async function listen(run: () => AsyncIterable<MentorEvent>): Promise<Ran> {
  const ran: Ran = { failed: "claude ended without an answer", said: "", result: null };
  try {
    for await (const ev of run()) {
      if (ev.type === "text") ran.said += ev.text;
      else if (ev.type === "error") ran.failed = ev.error;
      else if (ev.type === "done") Object.assign(ran, { failed: ev.failed ?? null, result: ev.result ?? null, costUsd: ev.costUsd ?? undefined, tokens: ev.contextTokens, tokensIn: ev.tokensIn, tokensOut: ev.tokensOut });
    }
  } catch (e) {
    ran.failed = because(e);
  }
  return ran;
}

/** Gives a turn its time. stop goes off after limitMs, which kills Claude and ends its run. Should it not, the line goes
 *  on without it: whichever comes first of the run and that. */
export function timed(limitMs: number): { stop: AbortSignal; first: <T extends Ran>(run: Promise<T>) => Promise<T | Ran>; done: () => void } {
  const stop = new AbortController();
  const timers: NodeJS.Timeout[] = [];
  const stopped = new Promise<Ran>((r) => {
    timers.push(setTimeout(() => stop.abort(), limitMs), setTimeout(() => r({ failed: "claude didn't stop", said: "", result: null }), limitMs + 5_000));
  });
  return { stop: stop.signal, first: (run) => Promise.race([run, stopped]), done: () => timers.forEach(clearTimeout) };
}

/** What to tell people when a turn failed. why: without keys (redactSecrets). */
export const failedWhy = (o: { why: string; atLimit: boolean; limitMs: number }): string =>
  o.atLimit ? `It took more than ${Math.round(o.limitMs / 60_000)} minutes, so Mana stopped. ${PART_DONE}` : `Something went wrong while Mana was on this (${o.why}). ${PART_DONE}`;

/** What goes back to the chat: the turn's last message, not what it said between tool calls. "" when it has nothing to say. */
export function answerFrom(result: string | null | undefined, said: string): string {
  const text = (result?.trim() || said.trim());
  return text.replaceAll(SILENCE, "").trim();
}

/** The answer at a length a message takes, cut at the end of a line or a sentence, with tail after the cut. */
export function fitMessage(answer: string, max: number, tail: string): string {
  if (answer.length <= max) return answer;
  const cut = answer.slice(0, max - tail.length);
  const end = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(". ") + 1);
  return `${(end > cut.length / 2 ? cut.slice(0, end) : cut).trimEnd()}${tail}`;
}
