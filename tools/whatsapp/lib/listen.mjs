// Listening (README.md, "Listening"): in WhatsApp mode the one way a chat gets read. A wait runs in the page
// (wa.mjs JS_WAIT_CHANGE) and ends when a watched chat's row in the chat list changes; that chat is read
// then, after a pickup pause of 3 to 8 s and no sooner than MIN_GAP_MS after the last read ended, so the
// watcher's own reading and sending can't keep it reading. There is no read on a timer. Attaching (at the
// start, after a reload or a re-link, and after a problem) reads every watched chat once to catch up. A page
// that can't be listened to is a failure: it shows in /status and the log at once, the owner gets one Telegram
// ping and one card in Mana's Notifications when it lasts DOWN_PING_MS (the card goes once it reads again), and
// attaching is tried again with a backoff until it works.
//
// listenUntil is one stretch of listening and listener() the loop around it. Both take Chrome, the clock
// and Telegram as functions, so test/listen.test.mjs runs them without any of them.
import { readingAgainMessage, stoppedReadingMessage } from "./telegram-messages.mjs";
import { STOPPED, stoppedNotice } from "./notices.mjs";

export const SETTLE_MS = 1500; // after the first change, so a burst of messages lands in one read
export const MIN_GAP_MS = 5000; // from the end of a read to a read that a change starts
// A heard change waits a random 3 to 8 s before its read, so the chat opens at a person's pace, never at
// the same delay twice.
export const PICKUP_MIN_MS = 3000;
export const PICKUP_MAX_MS = 8000;
// A whole number of ms from min to max, both included.
export const jitter = (min, max, rand = Math.random) => min + Math.floor(rand() * (max - min + 1));
export const CHECK_MS = 120_000; // the liveness check: the page's wait still runs and the rows are found
export const FIRST_CHECK_MS = 2000; // after attaching: the first check confirms the wait runs
export const WAIT_OVERRUN_MS = 15_000; // a wait outlives its stretch, so the check finds it running
export const WAIT_SLACK_MS = 10_000; // the evaluate's own timeout, over the page's
export const BACKOFF_MS = [5000, 30_000, 120_000, 300_000]; // tries at attaching again; then every 5 minutes
export const DOWN_PING_MS = 120_000; // not listening this long sends the owner one Telegram ping
export const NOT_LINKED_MS = 10_000; // how often the page is checked while it loads or shows a QR
export const READ_RETRY_MS = [30_000, 120_000, 300_000]; // a chat whose read failed; then its next change
const AT_ONCE_MS = 1000; // a wait that runs out sooner than this is broken, not quiet
const LOGGED_OUT = "WhatsApp Web is logged out";

const PROBLEMS = {
  gone: "the chat list went away",
  "no-rows": "can't tell the chat list's rows apart (has WhatsApp Web changed?)",
  replaced: "another wait took over",
  lost: "a watched chat's name shows outside any row (has WhatsApp Web changed?)",
  "not-running": "the page's wait isn't running",
  stalled: "the page's wait stopped ticking",
};

// What the liveness check's answer (wa.mjs JS_LISTEN_CHECK) means: "" when all is well, else why.
export function checkProblem(answer) {
  if (answer === "") return "";
  if (typeof answer !== "string") return "the check answered nothing";
  return PROBLEMS[answer] || `the check answered ${answer.slice(0, 80)}`;
}

// "5 s", "2 min", "1 h 5 min": for the log and the pings.
export function human(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

/**
 * One stretch of listening, until `resting` resolves (until is due, or wake() cut it short) or a watched
 * chat changes. wait(ms) runs one wait in the page and resolves with its answer (wa.mjs JS_WAIT_CHANGE);
 * busy() is true while a read runs, which changes the chat list itself. onChange hears a change at once.
 * pickup() is the pause a heard change waits before its read (the longer of it and the gap counts); it
 * runs in full, so the chat opens at a person's pace. Resolves with
 *   { why: "time" }                  the stretch ran out (the wait is left running in the page)
 *   { why: "change", names, at }     a watched chat changed (at: when it was heard), once the pause is over
 *   { why: "read" }                  a read started elsewhere (POST /poll) and ended the wait
 *   { why: "problem", problem }      the page can't be listened to, said at once
 */
export async function listenUntil({ resting, until, wait, busy = () => false, gapUntil = () => 0, pickup = () => 0, onChange = () => {}, now = Date.now, sleep }) {
  let over = false;
  const done = resting.then(() => { over = true; return { result: "over" }; });
  const problem = (why) => ({ why: "problem", problem: why });
  while (!over) {
    if (busy()) return { why: "read" };
    const left = until - now();
    if (left < AT_ONCE_MS) return { why: "time" };
    const armed = now();
    let r;
    try {
      r = await Promise.race([done, wait(left)]);
    } catch (e) {
      return problem(`the page's wait failed: ${e?.message || e}`);
    }
    if (!r || typeof r !== "object") return problem("the page's wait answered nothing");
    if (r.result === "over") break;
    if (r.result === "change") {
      const names = Array.isArray(r.names) ? r.names.map(String) : [];
      const at = now();
      onChange(names, at);
      const gap = Math.max(gapUntil() - now(), pickup());
      if (gap > 0) await sleep(gap);
      return { why: "change", names, at };
    }
    if (r.result === "stopped") return { why: "read" };
    if (r.result === "timeout") {
      if (now() - armed < AT_ONCE_MS) return problem("the page's wait ended at once");
      continue;
    }
    return problem(PROBLEMS[r.result] || `the page's wait answered ${String(r.result).slice(0, 80)}`);
  }
  return { why: "time" };
}

/**
 * The watcher's loop in WhatsApp mode. Each step: Chrome up and WhatsApp Web linked; attaching when it
 * isn't attached (the page can be listened to, then a catch-up read of every watched chat); the reads owed
 * without a change; else one stretch of listening, which ends in a read of the chats that changed, a
 * problem, or the liveness check. io:
 *   supervise()        Chrome up and WhatsApp Web's state: "linked", "qr", what else the page shows, or ""
 *                      when Chrome isn't running. It opens no chat.
 *   generation()       a number that changes when Chrome starts again or the page is reloaded
 *   names()            the watched chats now
 *   probe(running)     "" when the page can be listened to, else why; running: the wait must run too
 *   read(names, why)   reads those chats; resolves with [{ name, ok, againAt? }] (againAt: a voice note's
 *                      audio wants another try then)
 *   listen(until)      listenUntil for one stretch, wired to the page
 *   stopWait()         ends the page's wait
 *   nap(ms)            a pause that the stop, a re-link or a read from elsewhere may cut short
 *   ping(message)      tells the owner in Telegram (lib/telegram-messages.mjs builds the message)
 *   notify(notice)     a card in Mana's Notifications (lib/notices.mjs); clear(prefix) takes cards away, optional
 *   cockpitUrl         Mana's address, for the message's button
 *   log(line), now(), stopping()
 *
 * The only reads without a change are owed on something known: a chat new to the watch list gets its
 * first read, a read that failed is tried again (READ_RETRY_MS, then the chat waits for its next change),
 * and a voice note whose audio wasn't there yet gets its chat read again when it may be tried.
 */
export function listener(io) {
  const s = {
    attached: false, // the catch-up read is done and the stretches of listening run
    gen: null, // generation() when attached
    running: false, // a check or a heard change showed the wait running since attaching
    down: null, // { problem, since, tries, pinged } while listening should run and doesn't
    heard: false, // listening ran once since the watcher started
    caughtUp: new Set(), // watched chats read since attaching
    owed: new Map(), // chat → { at, why, tries }: a read owed without a change
  };

  function detach() {
    s.attached = false;
    s.running = false;
  }

  // Listening is off, for this reason: said once in the log, and to the owner once it has lasted DOWN_PING_MS.
  function off(problem) {
    const t = io.now();
    const changed = !s.down || s.down.problem !== problem;
    if (!s.down) s.down = { problem, since: t, tries: 0, pinged: false };
    s.down.problem = problem;
    if (changed) io.log(`listen: not listening: ${problem}`);
    if (!s.down.pinged && t - s.down.since >= DOWN_PING_MS) {
      s.down.pinged = true;
      io.ping(stoppedReadingMessage({ since: s.down.since, cockpitUrl: io.cockpitUrl || "" }));
      io.notify?.(stoppedNotice({ since: s.down.since }));
    }
  }

  async function retry(problem) {
    detach();
    off(problem);
    const ms = BACKOFF_MS[Math.min(s.down.tries, BACKOFF_MS.length - 1)];
    s.down.tries++;
    io.log(`listen: trying again in ${human(ms)}`);
    await io.nap(ms);
  }

  // The wait runs: listening is on. A card that said it stopped is over: this outage's, or, the first time, one left
  // from before the watcher restarted.
  function on() {
    s.running = true;
    const d = s.down;
    s.down = null;
    if (d?.pinged || !s.heard) io.clear?.(STOPPED);
    s.heard = true;
    if (!d) return;
    const was = human(io.now() - d.since);
    io.log(`listen: listening again (off for ${was})`);
    if (d.pinged) io.ping(readingAgainMessage({ off: was }));
  }

  // A read's outcome per chat: what it owes later. Also for reads started elsewhere (POST /poll).
  function noteRead(results) {
    const t = io.now();
    for (const r of Array.isArray(results) ? results : []) {
      if (!r || typeof r.name !== "string") continue;
      s.caughtUp.add(r.name);
      const before = s.owed.get(r.name);
      if (!r.ok) {
        const tries = (before?.why === "retry" ? before.tries : 0) + 1;
        if (tries <= READ_RETRY_MS.length) s.owed.set(r.name, { at: t + READ_RETRY_MS[tries - 1], why: "retry", tries });
        else {
          s.owed.delete(r.name);
          io.log(`listen: ${r.name} couldn't be read ${tries} times in a row; it's read at its next message`);
        }
      } else if (Number.isFinite(r.againAt)) s.owed.set(r.name, { at: Math.max(r.againAt, t + MIN_GAP_MS), why: "voice note", tries: 0 });
      else s.owed.delete(r.name);
    }
  }

  async function read(names, why) {
    if (!names.length) return;
    for (const n of names) s.caughtUp.add(n); // tried: an aborted read ends in attaching again anyway
    noteRead(await io.read(names, why));
  }

  function dueNow(t) {
    let why = "";
    const names = [];
    for (const [name, o] of s.owed) {
      if (o.at > t || (why && o.why !== why)) continue;
      why = o.why;
      names.push(name);
    }
    return { why, names };
  }
  const nextOwed = () => Math.min(Infinity, ...[...s.owed.values()].map((o) => o.at));

  async function step() {
    const page = await io.supervise();
    if (io.stopping()) return;
    if (page !== "linked") {
      detach();
      // Logged out has its own ping (watcher.mjs setState); anything else counts as listening off.
      if (page === "qr") { if (s.down) s.down.problem = LOGGED_OUT; }
      else off(page ? `WhatsApp Web isn't linked (the page shows ${page})` : "Chrome isn't running");
      await io.nap(NOT_LINKED_MS);
      return;
    }
    if (s.attached && io.generation() !== s.gen) detach(); // a fresh Chrome or a reloaded page
    const names = io.names();
    for (const n of [...s.caughtUp]) if (!names.includes(n)) s.caughtUp.delete(n);
    for (const n of [...s.owed.keys()]) if (!names.includes(n)) s.owed.delete(n);

    if (!s.attached) {
      const problem = await io.probe(false);
      if (io.stopping()) return;
      if (problem) return retry(problem);
      s.caughtUp.clear();
      s.owed.clear();
      s.gen = io.generation();
      await read(names, "catch-up");
      if (!io.stopping()) s.attached = true;
      return;
    }

    const fresh = names.filter((n) => !s.caughtUp.has(n));
    if (fresh.length) return read(fresh, "catch-up");
    const due = dueNow(io.now());
    if (due.names.length) return read(due.names, due.why);

    const t = io.now();
    const until = Math.max(t + FIRST_CHECK_MS, Math.min(t + (s.running ? CHECK_MS : FIRST_CHECK_MS), nextOwed()));
    const r = await io.listen(until);
    if (io.stopping()) return;
    if (r.why === "change") {
      on();
      return read(r.names, "change");
    }
    if (r.why === "problem") return retry(r.problem);
    if (r.why === "time") {
      const problem = await io.probe(true);
      if (io.stopping()) return;
      if (problem) {
        io.stopWait();
        return retry(problem);
      }
      on();
    }
    // "read": a read from elsewhere had the turn; the next step listens again.
  }

  async function run() {
    while (!io.stopping()) {
      try {
        await step();
      } catch (e) {
        io.log(`error listen: ${e?.stack || e}`);
        await io.nap(BACKOFF_MS[0]);
      }
    }
  }

  return {
    run, step, noteRead, state: s,
    listening: () => s.attached && s.running && !s.down,
    problem: () => s.down?.problem ?? null,
    since: () => s.down?.since ?? null,
  };
}
