// Listening, the one way a chat gets read: a stretch of listening (lib/listen.mjs listenUntil) with a fake
// clock and fake page waits, the loop around it (listener) with a scripted fake watcher, and the page
// scripts (wa.mjs JS_CHAT_ROWS, JS_WAIT_CHANGE, JS_WAIT_STOP, JS_LISTEN_CHECK) on the fake DOM with a
// MutationObserver that fires when a test says so. Real Chrome is checked by hand (README, "Listening").
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { listenUntil, listener, checkProblem, human, jitter, MIN_GAP_MS, PICKUP_MIN_MS, PICKUP_MAX_MS, CHECK_MS, FIRST_CHECK_MS, BACKOFF_MS, DOWN_PING_MS, NOT_LINKED_MS, READ_RETRY_MS } from "../lib/listen.mjs";
import { JS_CHAT_ROWS, JS_WAIT_CHANGE, JS_WAIT_STOP, JS_LISTEN_CHECK, JS_CHAT_FACTS, JS_LIST_ROWS, chatResults } from "../lib/wa.mjs";
import { El, runPage } from "./fake-dom.mjs";
import { plainOf } from "../lib/telegram.mjs";
import { stoppedReadingMessage } from "../lib/telegram-messages.mjs";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// --- listenUntil -----------------------------------------------------------------------------------

// A clock that moves only when told, a rest that ends when told, and page waits answered one by one.
function rig({ left = 90_000 } = {}) {
  const r = { t: 1_000_000, waits: [], sleeps: [], changes: [] };
  r.now = () => r.t;
  r.until = r.t + left;
  r.resting = new Promise((ok) => { r.endRest = ok; });
  r.wait = (ms) => new Promise((ok, no) => { r.waits.push({ ms, ok, no }); });
  r.sleep = (ms) => new Promise((ok) => { r.sleeps.push({ ms, ok }); });
  r.onChange = (names, at) => r.changes.push({ names, at });
  r.run = (extra = {}) => listenUntil({ resting: r.resting, until: r.until, wait: r.wait, sleep: r.sleep, now: r.now, onChange: r.onChange, ...extra });
  return r;
}

// Whether p has settled yet, without waiting for it.
async function settled(p) {
  let done = false;
  p.then(() => { done = true; }, () => { done = true; });
  await tick(5);
  return done;
}

test("listenUntil: a change after the gap starts the read at once, and is heard once", async () => {
  const r = rig();
  const p = r.run({ gapUntil: () => r.t - 1 });
  await tick();
  assert.equal(r.waits.length, 1);
  assert.equal(r.waits[0].ms, 90_000, "the wait runs until the next check");
  r.t += 30_000;
  r.waits[0].ok({ result: "change", names: ["Automation Check"] });
  assert.deepEqual(await p, { why: "change", names: ["Automation Check"], at: r.t });
  assert.deepEqual(r.changes, [{ names: ["Automation Check"], at: r.t }]);
  assert.equal(r.sleeps.length, 0, "no gap left to wait out");
});

test("listenUntil: a heard change waits its pickup pause before the read, even long after the gap", async () => {
  const r = rig();
  const p = r.run({ gapUntil: () => r.t - 1, pickup: () => 4321 });
  await tick();
  r.t += 30_000;
  r.waits[0].ok({ result: "change", names: ["Automation Check"] });
  await tick();
  assert.equal(r.sleeps.length, 1);
  assert.equal(r.sleeps[0].ms, 4321, "the pickup pause, not zero");
  assert.equal(await settled(p), false, "no read before the pause ends");
  r.sleeps[0].ok();
  assert.equal((await p).why, "change");
});

test("jitter: whole ms between min and max, both ends reachable", () => {
  assert.equal(jitter(PICKUP_MIN_MS, PICKUP_MAX_MS, () => 0), PICKUP_MIN_MS);
  assert.equal(jitter(PICKUP_MIN_MS, PICKUP_MAX_MS, () => 0.999999999), PICKUP_MAX_MS);
  for (let i = 0; i < 200; i++) {
    const v = jitter(PICKUP_MIN_MS, PICKUP_MAX_MS);
    assert.ok(Number.isInteger(v) && v >= PICKUP_MIN_MS && v <= PICKUP_MAX_MS, String(v));
  }
});

test("listenUntil: a change inside the gap after the last read waits the gap out", async () => {
  const r = rig();
  const readEnded = r.t;
  const p = r.run({ gapUntil: () => readEnded + MIN_GAP_MS });
  await tick();
  r.t += 2000;
  r.waits[0].ok({ result: "change", names: ["Alex Domurcuk"] });
  await tick();
  assert.equal(r.changes.length, 1, "heard (and logged) at once");
  assert.equal(r.sleeps.length, 1);
  assert.equal(r.sleeps[0].ms, MIN_GAP_MS - 2000);
  assert.equal(await settled(p), false, "no read inside the gap");
  r.sleeps[0].ok();
  assert.equal((await p).why, "change");
});

test("listenUntil: the stretch ending inside the pause doesn't cut it short", async () => {
  const r = rig();
  const p = r.run({ gapUntil: () => r.t - 1, pickup: () => 6000 });
  await tick();
  r.waits[0].ok({ result: "change", names: ["A"] });
  await tick();
  r.endRest();
  assert.equal(await settled(p), false, "the read still waits its pause");
  r.sleeps[0].ok();
  assert.equal((await p).why, "change");
});

test("listenUntil: a quiet wait that runs out starts another for what's left; the rest ending says time", async () => {
  const r = rig();
  const p = r.run();
  await tick();
  r.t += 60_000;
  r.waits[0].ok({ result: "timeout" });
  await tick();
  assert.equal(r.waits.length, 2);
  assert.equal(r.waits[1].ms, 30_000);
  r.endRest();
  assert.deepEqual(await p, { why: "time" });
  assert.equal(r.changes.length, 0);
});

test("listenUntil: a read started elsewhere ends the rest, before a wait or during one", async () => {
  const r = rig();
  assert.deepEqual(await r.run({ busy: () => true }), { why: "read" });
  assert.equal(r.waits.length, 0, "no wait while a read runs");
  const p = r.run();
  await tick();
  r.waits[0].ok({ result: "stopped" });
  assert.deepEqual(await p, { why: "read" });
});

test("listenUntil: under a second left, the stretch is over at once, with no wait", async () => {
  const r = rig({ left: 500 });
  assert.deepEqual(await r.run(), { why: "time" });
  assert.equal(r.waits.length, 0);
});

test("listenUntil: a page that can't be listened to is a problem at once, with no second try", async () => {
  const cases = [
    [{ result: "gone" }, /chat list went away/],
    [{ result: "no-rows" }, /rows apart/],
    [{ result: "replaced" }, /another wait/],
    [{ result: "sideways" }, /answered sideways/],
    [null, /answered nothing/],
    [new Error("Execution context was destroyed."), /wait failed: Execution context was destroyed/],
  ];
  for (const [answer, why] of cases) {
    const r = rig();
    const p = r.run();
    await tick();
    r.t += 5000;
    if (answer instanceof Error) r.waits[0].no(answer);
    else r.waits[0].ok(answer);
    const out = await p;
    assert.equal(out.why, "problem", String(why));
    assert.match(out.problem, why);
    assert.equal(r.waits.length, 1, `${why}: no second try`);
  }
});

test("listenUntil: a wait that runs out at once is a problem, not a loop", async () => {
  const r = rig();
  const p = r.run();
  await tick();
  r.waits[0].ok({ result: "timeout" });
  const out = await p;
  assert.equal(out.why, "problem");
  assert.match(out.problem, /ended at once/);
  assert.equal(r.waits.length, 1);
});

test("listenUntil: the rest ending first leaves the wait behind and says time", async () => {
  const r = rig();
  const p = r.run();
  await tick();
  r.endRest();
  assert.deepEqual(await p, { why: "time" });
  r.waits[0].no(new Error("chrome closed")); // answered late: handled, no unhandled rejection
  await tick();
});

// --- listener ------------------------------------------------------------------------------------

// A fake watcher around listener(): the page's state, the checks' answers, the stretches of listening and
// the reads' outcomes are scripted; the clock moves only by naps and stretches that run out.
function world({ names = ["Automation Check", "Alex Domurcuk"], page = "linked" } = {}) {
  const w = {
    t: 1_000_000, page, gen: 1, names: [...names], stopping: false,
    probes: [], probeCalls: [], stretches: [], stretchMs: [], reads: [], naps: [], pings: [], msgs: [], logs: [], stops: 0, cards: [],
    readAnswer: (list) => list.map((name) => ({ name, ok: true })),
  };
  w.ctl = listener({
    supervise: async () => w.page,
    generation: () => w.gen,
    names: () => [...w.names],
    probe: async (running) => { w.probeCalls.push(running); return w.probes.length ? w.probes.shift() : ""; },
    read: async (list, why) => { w.reads.push({ names: [...list], why, t: w.t }); return w.readAnswer(list, why); },
    listen: async (until) => {
      if (w.slow) await tick(1); // a real stretch takes time; run() needs the timers to get a turn
      w.stretchMs.push(until - w.t);
      const a = w.stretches.length ? w.stretches.shift() : { why: "time" };
      if (a.why === "time") w.t = until;
      return a;
    },
    stopWait: () => { w.stops++; },
    nap: async (ms) => { w.naps.push(ms); w.t += ms; },
    // Telegram's messages as Alex reads them, and whole.
    ping: (msg) => { w.pings.push(plainOf(msg.html)); w.msgs.push(msg); },
    // Mana's Notifications: each card posted, and each prefix cleared, in order.
    notify: (n) => { w.cards.push(n); },
    clear: (prefix) => { w.cards.push(`clear ${prefix}`); },
    cockpitUrl: "https://app.example.com",
    log: (line) => { w.logs.push(line); },
    now: () => w.t,
    stopping: () => w.stopping,
  });
  w.steps = async (n) => { for (let i = 0; i < n; i++) await w.ctl.step(); };
  w.whys = () => w.reads.map((r) => r.why);
  return w;
}
const BOTH = ["Automation Check", "Alex Domurcuk"];

test("listener: attaching reads every watched chat once to catch up; after that, nothing is read without a change", async () => {
  const w = world();
  await w.steps(1);
  assert.deepEqual(w.probeCalls, [false], "the page is checked before anything is read");
  assert.deepEqual(w.reads.map(({ names, why }) => ({ names, why })), [{ names: BOTH, why: "catch-up" }]);
  assert.equal(w.ctl.listening(), false, "not until a check has seen the wait run");
  await w.steps(1);
  assert.deepEqual(w.stretchMs, [FIRST_CHECK_MS], "the first check comes right after attaching");
  assert.deepEqual(w.probeCalls, [false, true]);
  assert.equal(w.ctl.listening(), true);
  await w.steps(30);
  assert.equal(w.reads.length, 1, "an hour of quiet reads nothing");
  assert.ok(w.stretchMs.slice(1).every((ms) => ms === CHECK_MS), "a liveness check every CHECK_MS");
  assert.equal(w.probeCalls.filter(Boolean).length, 31);
  assert.deepEqual(w.naps, []);
  assert.deepEqual(w.pings, []);
});

test("listener: a change reads only the chats that changed", async () => {
  const w = world();
  await w.steps(2);
  w.stretches.push({ why: "change", names: ["Alex Domurcuk"], at: w.t });
  await w.steps(1);
  assert.deepEqual(w.reads.map(({ names, why }) => ({ names, why })), [{ names: BOTH, why: "catch-up" }, { names: ["Alex Domurcuk"], why: "change" }]);
  w.stretches.push({ why: "read" }); // a read from elsewhere (POST /poll) ended the stretch
  await w.steps(2);
  assert.equal(w.reads.length, 2, "that read was the other one's; this loop just listens again");
});

test("listener: a fresh Chrome or a reloaded page attaches again, with a catch-up read", async () => {
  const w = world();
  await w.steps(2);
  w.gen++;
  await w.steps(1);
  assert.deepEqual(w.whys(), ["catch-up", "catch-up"]);
  assert.deepEqual(w.reads[1].names, BOTH);
  assert.deepEqual(w.probeCalls.at(-1), false, "attaching checks the page first");
  await w.steps(1);
  assert.equal(w.ctl.listening(), true);
  assert.deepEqual(w.pings, []);
});

test("listener: logged out waits for the scan without pinging (it has its own ping); a re-link catches up", async () => {
  const w = world();
  await w.steps(2);
  w.page = "qr";
  await w.steps(3);
  assert.deepEqual(w.naps, [NOT_LINKED_MS, NOT_LINKED_MS, NOT_LINKED_MS]);
  assert.equal(w.ctl.listening(), false);
  assert.equal(w.ctl.problem(), null, "the cockpit shows the scan, not a listening problem");
  w.page = "linked";
  await w.steps(2);
  assert.deepEqual(w.whys(), ["catch-up", "catch-up"]);
  assert.equal(w.ctl.listening(), true);
  assert.deepEqual(w.pings, []);
});

test("listener: a page that stays unlinked is listening off: one ping after 2 minutes, one when it's back", async () => {
  const w = world();
  await w.steps(2);
  const since = w.t;
  w.page = "loading";
  await w.steps(1);
  assert.match(w.ctl.problem(), /isn't linked \(the page shows loading\)/);
  assert.equal(w.ctl.since(), since);
  assert.equal(w.ctl.listening(), false);
  await w.steps(11);
  assert.deepEqual(w.pings, [], "under 2 minutes: no ping");
  await w.steps(1);
  assert.equal(w.pings.length, 1);
  assert.match(w.pings[0], /^WhatsApp stopped reading at \d\d:\d\d\. Restart it in Mana\.$/);
  assert.deepEqual(w.msgs[0], stoppedReadingMessage({ since, cockpitUrl: "https://app.example.com" }), "the time it stopped, and a button to the Dashboard");
  assert.deepEqual(w.msgs[0].buttons, [[{ text: "Open in Mana", url: "https://app.example.com/#/app/whatsapp?view=dashboard" }]]);
  await w.steps(20);
  assert.equal(w.pings.length, 1, "one ping for one outage");
  assert.equal(w.reads.length, 1, "nothing read meanwhile");
  w.page = "linked";
  await w.steps(2);
  assert.deepEqual(w.whys(), ["catch-up", "catch-up"]);
  assert.equal(w.ctl.listening(), true);
  assert.equal(w.ctl.problem(), null);
  assert.equal(w.pings.length, 2);
  assert.match(w.pings[1], /^WhatsApp is reading again after \d+ min off\.$/);
  // Mana's Notifications: a card left from before the start goes once listening runs, then one card for the outage,
  // with Telegram's words, which goes when it reads again.
  assert.deepEqual(w.cards, ["clear stopped:", { key: `stopped:${since}`, title: w.pings[0] }, "clear stopped:"]);
});

test("listener: a problem backs off 5 s, 30 s, 2 min, then every 5 min; one ping; back with a catch-up and one ping", async () => {
  const w = world();
  await w.steps(2);
  const since = w.t;
  w.stretches.push({ why: "problem", problem: "the chat list went away" });
  await w.steps(1);
  assert.deepEqual(w.naps, [BACKOFF_MS[0]]);
  assert.equal(w.ctl.listening(), false);
  assert.equal(w.ctl.problem(), "the chat list went away");
  assert.equal(w.ctl.since(), since);
  assert.ok(w.logs.some((l) => l === "listen: not listening: the chat list went away"), w.logs.join("\n"));
  const rows = "can't tell the chat list's rows apart (has WhatsApp Web changed?)";
  w.probes.push(rows, rows, rows, rows);
  await w.steps(4);
  assert.deepEqual(w.naps, [5000, 30_000, 120_000, 300_000, 300_000]);
  assert.deepEqual(w.probeCalls.slice(-4), [false, false, false, false], "each try is an attach");
  assert.equal(w.reads.length, 1, "nothing is read while it can't listen: no fallback");
  assert.equal(w.pings.length, 1, "one ping, once it had lasted 2 minutes");
  assert.deepEqual(w.msgs[0], stoppedReadingMessage({ since, cockpitUrl: "https://app.example.com" }));
  assert.doesNotMatch(w.pings[0], /chat list|rows apart|WhatsApp Web changed/, "the reason is for the log and the Dashboard");
  assert.equal(w.logs.filter((l) => l.startsWith("listen: not listening")).length, 2, "said when it starts and when the reason changes");
  await w.steps(2);
  assert.deepEqual(w.whys(), ["catch-up", "catch-up"], "back: every watched chat read to catch up");
  assert.equal(w.ctl.listening(), true);
  assert.equal(w.ctl.since(), null);
  assert.equal(w.pings.length, 2);
  assert.equal(w.pings[1], "WhatsApp is reading again after 13 min off.");
  w.stretches.push({ why: "problem", problem: "the chat list went away" });
  await w.steps(1);
  assert.deepEqual(w.naps.at(-1), BACKOFF_MS[0], "a new outage starts the backoff over");
});

test("listener: the liveness check finds a dead wait: it's stopped and attaching starts over", async () => {
  const w = world();
  await w.steps(2);
  w.probes.push(checkProblem("not-running"));
  await w.steps(1);
  assert.equal(w.stops, 1, "the page's wait is ended");
  assert.equal(w.ctl.problem(), "the page's wait isn't running");
  assert.deepEqual(w.naps, [BACKOFF_MS[0]]);
  await w.steps(2);
  assert.deepEqual(w.whys(), ["catch-up", "catch-up"]);
  assert.equal(w.ctl.listening(), true);
  assert.deepEqual(w.pings, [], "back inside 2 minutes: no ping");
  assert.ok(w.logs.includes("listen: listening again (off for 7 s)"), w.logs.join("\n"));
});

test("listener: a read that failed is tried 30 s, 2 min and 5 min later, then waits for the chat's next change", async () => {
  const w = world({ names: ["A"] });
  w.readAnswer = (list) => list.map((name) => ({ name, ok: false }));
  await w.steps(12);
  assert.deepEqual(w.whys(), ["catch-up", "retry", "retry", "retry"]);
  const gaps = w.reads.slice(1).map((r, i) => r.t - w.reads[i].t);
  assert.deepEqual(gaps, READ_RETRY_MS);
  assert.ok(w.logs.some((l) => /A couldn't be read 4 times in a row; it's read at its next message/.test(l)), w.logs.join("\n"));
  await w.steps(10);
  assert.equal(w.reads.length, 4, "nothing more owed");
  w.readAnswer = (list) => list.map((name) => ({ name, ok: true }));
  w.stretches.push({ why: "change", names: ["A"], at: w.t });
  await w.steps(1);
  assert.deepEqual(w.whys().at(-1), "change");
});

test("listener: a voice note's audio due again gets its chat read then, without a change", async () => {
  const w = world({ names: ["A", "B"] });
  let owed = true;
  w.readAnswer = (list) => list.map((name) => ({ name, ok: true, againAt: name === "A" && owed ? w.t + 60_000 : null }));
  await w.steps(2);
  owed = false;
  await w.steps(1);
  assert.equal(w.stretchMs.at(-1), 60_000 - FIRST_CHECK_MS, "the stretch ends when the audio may be tried");
  await w.steps(1);
  assert.deepEqual(w.reads.at(-1).names, ["A"]);
  assert.equal(w.reads.at(-1).why, "voice note");
  await w.steps(5);
  assert.equal(w.reads.length, 2);
});

test("listener: a chat new to the watch list gets its first read; one taken off is forgotten", async () => {
  const w = world({ names: ["A"] });
  await w.steps(2);
  w.names.push("B");
  await w.steps(1);
  assert.deepEqual(w.reads.at(-1), { names: ["B"], why: "catch-up", t: w.reads.at(-1).t });
  w.readAnswer = (list) => list.map((name) => ({ name, ok: false }));
  w.stretches.push({ why: "change", names: ["B"], at: w.t });
  await w.steps(1);
  w.names = ["A"];
  await w.steps(6);
  assert.deepEqual(w.whys(), ["catch-up", "catch-up", "change"], "B's retry went with B");
});

test("listener: run() ends with the stop", async () => {
  const w = world();
  w.slow = true;
  const running = w.ctl.run();
  for (let i = 0; i < 200 && w.stretchMs.length < 3; i++) await tick(1);
  w.stopping = true;
  await running;
  assert.ok(w.stretchMs.length >= 3, String(w.stretchMs.length));
  assert.deepEqual(w.whys(), ["catch-up"]);
});

test("human: seconds, minutes, hours", () => {
  assert.equal(human(4200), "4 s");
  assert.equal(human(90_000), "2 min");
  assert.equal(human(65 * 60_000), "1 h 5 min");
  assert.equal(human(2 * 3_600_000), "2 h");
});

// --- the page scripts --------------------------------------------------------------------------------

// A chat-list row as WhatsApp Web draws one: the name and the time, then the preview and the unread badge.
function chatRow(name, { preview = "hi", time = "10:42", unread = 0, role = "listitem", icon = false, emoji = "" } = {}) {
  const previewSpan = new El("span", { title: preview, dir: "ltr" }, [preview]);
  const second = new El("div", {}, [
    icon ? new El("span", { "data-icon": "msg-dblcheck" }, [new El("svg", {}, [new El("title", {}, ["msg-dblcheck"])])]) : "",
    previewSpan,
    emoji ? new El("img", { alt: emoji }) : "",
  ]);
  if (unread) second.append(new El("span", { "aria-label": `${unread} unread messages` }, [String(unread)]));
  const row = new El("div", { role }, [new El("div", { tabindex: "-1" }, [
    new El("div", {}, [new El("span", { title: name, dir: "auto" }, [name]), new El("div", {}, [time])]),
    second,
  ])]);
  return { row, previewSpan, second };
}

// The document: #side with #pane-side's rows, and #main with the open chat's header and message rows.
function page({ rows = [], open = "", messages = [] } = {}) {
  const list = new El("div", { role: "grid", "aria-label": "Chat list" }, rows.map((r) => r.row));
  const pane = new El("div", { id: "pane-side" }, [list]);
  const side = new El("div", { id: "side" }, [pane]);
  const header = new El("header", {}, open ? [new El("span", { title: open, dir: "auto" }, [open])] : []);
  const msgs = new El("div", {}, messages.map((id) => new El("div", { "data-id": id }, ["m"])));
  const main = new El("div", { id: "main" }, [header, msgs]);
  const body = new El("body", {}, [new El("div", { id: "app" }, [side, main])]);
  const doc = new El("html", {}, [body]);
  doc.body = body;
  return { doc, list, pane, side, msgs };
}

// A MutationObserver the test fires by hand after changing the fake DOM.
function observers() {
  const all = [];
  class FakeObserver {
    constructor(cb) { this.cb = cb; this.on = false; all.push(this); }
    observe(target, opts) { this.on = true; this.target = target; this.opts = opts; }
    disconnect() { this.on = false; }
  }
  return { FakeObserver, all, fire: () => { for (const o of all) if (o.on) o.cb([]); }, live: () => all.filter((o) => o.on).length };
}

function runWait(script, doc, win, FakeObserver) {
  return new Function("document", "window", "MutationObserver", `return ${script};`)(doc, win, FakeObserver);
}

const QUICK = { settleMs: 30, checkMs: 5, tickMs: 60_000 };

test("JS_CHAT_ROWS: two chats with one title are one entry, their rows joined", () => {
  const { doc } = page({ rows: [chatRow("Ahmet", { preview: "yarın" }), chatRow("Ops"), chatRow("Ahmet", { preview: "tamam", time: "09:15" })] });
  assert.equal(runPage(JS_CHAT_ROWS(["Ahmet"]), doc).Ahmet, "Ahmet 10:42 yarın | Ahmet 09:15 tamam", "a message in either is a change");
});

test("Mana's own account leaves its chat with itself out, which carries another chat's name", () => {
  // As WhatsApp Web shows it: the account's name as the title, "(You)" in a span of its own beside it.
  const self = chatRow("Alex Singapore", { preview: "a note" });
  self.row.querySelector("span").parentNode.append(new El("span", {}, ["(You)"]));
  const { doc } = page({ rows: [chatRow("Alex Singapore", { preview: "hello you" }), self, chatRow("Ops")] });
  const found = (skipSelf) => runPage(`(${chatResults(skipSelf)})().map((r) => r.title)`, doc);
  assert.deepEqual(found(true), ["Alex Singapore", "Ops"]);
  assert.deepEqual(found(false), ["Alex Singapore", "Alex Singapore", "Ops"], "the owner's account may watch it");
});

test("JS_LIST_ROWS: each chat's title and what its row shows, nothing clicked; null while a search is typed or without a list", () => {
  const { doc, list } = page({ rows: [chatRow("Ops", { preview: "tamam" }), chatRow("Alex ve Mana", { preview: "yarın" })] });
  assert.deepEqual(runPage(JS_LIST_ROWS, doc), [{ title: "Ops", text: "Ops10:42tamam" }, { title: "Alex ve Mana", text: "Alex ve Mana10:42yarın" }]);
  assert.equal(runPage(JS_LIST_ROWS, new El("html")), null);
});

test("JS_CHAT_FACTS: the open chat's title and id, from an older build's row ids, clicking nothing and asking no WhatsApp module", () => {
  const old = page({ open: "Ahmet", messages: ["false_6591234567@c.us_3EB0AAAA", "true_6591234567@c.us_3EB0BBBB"] }).doc;
  assert.deepEqual(runPage(JS_CHAT_FACTS, old), { title: "Ahmet", jid: "6591234567@c.us", via: "data-id" });
  const bare = page({ open: "Ahmet", messages: ["3EB0AAAA", "3EB0BBBB"] }).doc;
  assert.deepEqual(runPage(JS_CHAT_FACTS, bare), { title: "Ahmet", jid: null, via: "" }, "today's bare ids say nothing");
  // WhatsApp Web's internal modules are off limits (docs/decisions/0024, 0025): a page that offers them is not asked.
  const asked = [];
  const internals = { require: (name) => { asked.push(name); return { Chat: { getModelsArray: () => [{ active: true, id: { _serialized: "6591234567@c.us" } }] } }; } };
  assert.deepEqual(runPage(JS_CHAT_FACTS, bare, undefined, { window: internals }), { title: "Ahmet", jid: null, via: "" });
  assert.deepEqual(asked, []);
  assert.deepEqual(runPage(JS_CHAT_FACTS, page({}).doc), { title: "", jid: null, via: "" }, "no chat open");
});

test("JS_CHAT_ROWS: the row's text, icons left out and emoji kept; null for a row not drawn or no chat list", () => {
  const a = chatRow("Automation Check", { preview: "Ali: the form is down", unread: 2, icon: true, emoji: "🙏" });
  const b = chatRow("Alex Domurcuk", { preview: "ok", role: "row" });
  const { doc } = page({ rows: [a, b] });
  const out = runPage(JS_CHAT_ROWS(["Automation Check", "Alex Domurcuk", "Atlas Support"]), doc);
  assert.equal(out["Automation Check"], "Automation Check 10:42 Ali: the form is down 🙏 2");
  assert.doesNotMatch(out["Automation Check"], /msg-dblcheck/, "an icon's SVG title isn't text");
  assert.equal(out["Alex Domurcuk"], "Alex Domurcuk 10:42 ok", "role=row, the older builds' rows");
  assert.equal(out["Atlas Support"], null, "not drawn");
  assert.equal(runPage(JS_CHAT_ROWS(["Automation Check"]), new El("html")), null, "no chat list");
});

test("JS_WAIT_CHANGE: a new message in a watched chat resolves with its name after the settle", async () => {
  const a = chatRow("Automation Check");
  const b = chatRow("Somebody Else");
  const { doc } = page({ rows: [b, a] });
  const o = observers();
  const win = {};
  const p = runWait(JS_WAIT_CHANGE({ names: ["Automation Check"], timeoutMs: 5000, ...QUICK }), doc, win, o.FakeObserver);
  assert.equal(o.live(), 1);
  assert.equal(o.all[0].target, doc.body);
  assert.deepEqual(o.all[0].opts, { subtree: true, childList: true, characterData: true });
  await tick(20);
  assert.equal(await settled(p), false, "nothing changed yet");
  const started = Date.now();
  a.previewSpan.childNodes[0].nodeValue = "Ali: still down";
  a.second.append(new El("span", { "aria-label": "1 unread message" }, ["1"]));
  o.fire();
  assert.deepEqual(await p, { result: "change", names: ["Automation Check"] });
  assert.ok(Date.now() - started >= QUICK.settleMs, "after the settle");
  assert.equal(o.live(), 0, "the observer is gone with the wait");
  assert.equal(win[Symbol.for("mana.wait")], null);
});

test("JS_WAIT_CHANGE: a change in a chat nobody watches does nothing; the wait runs out", async () => {
  const a = chatRow("Automation Check");
  const b = chatRow("Somebody Else");
  const { doc } = page({ rows: [a, b] });
  const o = observers();
  const p = runWait(JS_WAIT_CHANGE({ names: ["Automation Check"], timeoutMs: 150, ...QUICK }), doc, {}, o.FakeObserver);
  b.previewSpan.childNodes[0].nodeValue = "a new message";
  b.second.append(new El("span", {}, ["3"]));
  o.fire();
  assert.deepEqual(await p, { result: "timeout" });
});

test("JS_WAIT_CHANGE: a typing line that comes and goes inside the settle does nothing", async () => {
  const a = chatRow("Automation Check", { preview: "Ali: hi" });
  const { doc } = page({ rows: [a] });
  const o = observers();
  const p = runWait(JS_WAIT_CHANGE({ names: ["Automation Check"], timeoutMs: 200, settleMs: 60, checkMs: 5, tickMs: 60_000 }), doc, {}, o.FakeObserver);
  a.previewSpan.childNodes[0].nodeValue = "Ali is typing…";
  o.fire();
  await tick(20);
  a.previewSpan.childNodes[0].nodeValue = "Ali: hi";
  o.fire();
  assert.deepEqual(await p, { result: "timeout" });
});

test("JS_WAIT_CHANGE: a chat that changed since its read counts at once, with no mutation", async () => {
  const a = chatRow("Automation Check", { preview: "Ali: second message" });
  const { doc } = page({ rows: [a] });
  const o = observers();
  const baseline = { "Automation Check": "Automation Check 10:42 Ali: first message" };
  const p = runWait(JS_WAIT_CHANGE({ names: ["Automation Check"], baseline, timeoutMs: 1000, ...QUICK }), doc, {}, o.FakeObserver);
  assert.deepEqual(await p, { result: "change", names: ["Automation Check"] });
});

test("JS_WAIT_CHANGE: a row that shows up counts (its chat moved to the top); one that goes away doesn't", async () => {
  const a = chatRow("Automation Check");
  const b = chatRow("Alex Domurcuk");
  const { doc, list } = page({ rows: [b] });
  const o = observers();
  const names = ["Automation Check", "Alex Domurcuk"];
  const p = runWait(JS_WAIT_CHANGE({ names, baseline: { "Automation Check": null }, timeoutMs: 1000, ...QUICK }), doc, {}, o.FakeObserver);
  list.childNodes = []; // Alex Domurcuk scrolled out of view: no change
  o.fire();
  await tick(60);
  assert.equal(await settled(p), false);
  list.append(a.row); // Automation Check drawn at the top
  o.fire();
  assert.deepEqual(await p, { result: "change", names: ["Automation Check"] });
});

test("JS_WAIT_CHANGE: the open chat, when watched, counts a new message row even if its list row hasn't changed", async () => {
  const a = chatRow("Automation Check");
  const { doc, msgs } = page({ rows: [a], open: "Automation Check", messages: ["false_1@g.us_A", "false_1@g.us_B"] });
  const o = observers();
  const p = runWait(JS_WAIT_CHANGE({ names: ["Automation Check"], timeoutMs: 1000, ...QUICK }), doc, {}, o.FakeObserver);
  msgs.append(new El("div", { "data-id": "false_1@g.us_C" }, ["m"]));
  o.fire();
  assert.deepEqual(await p, { result: "change", names: ["Automation Check"] });
});

test("JS_WAIT_STOP ends the wait; a second wait replaces the first", async () => {
  const a = chatRow("Automation Check");
  const { doc } = page({ rows: [a] });
  const o = observers();
  const win = {};
  const first = runWait(JS_WAIT_CHANGE({ names: ["Automation Check"], timeoutMs: 5000, ...QUICK }), doc, win, o.FakeObserver);
  const second = runWait(JS_WAIT_CHANGE({ names: ["Automation Check"], timeoutMs: 5000, ...QUICK }), doc, win, o.FakeObserver);
  assert.deepEqual(await first, { result: "replaced" });
  assert.equal(o.live(), 1);
  assert.equal(new Function("window", `return ${JS_WAIT_STOP};`)(win), true);
  assert.deepEqual(await second, { result: "stopped" });
  assert.equal(o.live(), 0);
  assert.equal(new Function("window", `return ${JS_WAIT_STOP};`)(win), false, "nothing left to stop");
});

test("JS_WAIT_CHANGE: no chat list is gone at once; one that goes away is gone after two checks", async () => {
  const o = observers();
  const blank = new El("html", {}, [new El("body")]);
  blank.body = blank.childNodes[0];
  assert.deepEqual(await runWait(JS_WAIT_CHANGE({ names: ["A"], timeoutMs: 1000, ...QUICK }), blank, {}, o.FakeObserver), { result: "gone" });
  assert.equal(o.all.length, 0, "nothing was set up");
  const { doc, side } = page({ rows: [chatRow("A")] });
  const p = runWait(JS_WAIT_CHANGE({ names: ["A"], timeoutMs: 5000, settleMs: 30, checkMs: 5, tickMs: 20 }), doc, {}, o.FakeObserver);
  side.childNodes = []; // logged out: the chat list is gone
  assert.deepEqual(await p, { result: "gone" });
});

test("JS_WAIT_CHANGE: names in the list but no row around them means WhatsApp Web changed: no-rows", async () => {
  const pane = new El("div", { id: "pane-side" }, [new El("div", {}, [new El("span", { title: "A" }, ["A"])])]);
  const body = new El("body", {}, [new El("div", { id: "side" }, [pane])]);
  const doc = new El("html", {}, [body]);
  doc.body = body;
  const o = observers();
  assert.deepEqual(await runWait(JS_WAIT_CHANGE({ names: ["A"], timeoutMs: 1000, ...QUICK }), doc, {}, o.FakeObserver), { result: "no-rows" });
  assert.equal(o.all.length, 0, "nothing was set up");
});

// --- the liveness check ----------------------------------------------------------------------------

function runCheck(script, doc, win = {}) {
  return new Function("document", "window", `return ${script};`)(doc, win);
}

test("JS_LISTEN_CHECK: all well; no chat list; rows it can't tell apart; a watched name outside any row", () => {
  const a = chatRow("Automation Check");
  assert.equal(runCheck(JS_LISTEN_CHECK({ names: ["Automation Check", "Not Drawn"] }), page({ rows: [a] }).doc), "", "a watched chat not drawn is fine");
  const none = new El("html", {}, [new El("body", {}, [])]);
  assert.equal(runCheck(JS_LISTEN_CHECK({ names: ["A"] }), none), "gone");
  const bare = new El("div", { id: "pane-side" }, [new El("div", {}, [new El("span", { title: "A" }, ["A"])])]);
  assert.equal(runCheck(JS_LISTEN_CHECK({ names: ["A"] }), new El("html", {}, [new El("body", {}, [bare])])), "no-rows");
  const b = chatRow("Alex Domurcuk");
  const stray = new El("div", {}, [new El("span", { title: "Automation Check" }, ["Automation Check"])]);
  const { doc, list } = page({ rows: [b] });
  list.append(stray);
  assert.equal(runCheck(JS_LISTEN_CHECK({ names: ["Automation Check"] }), doc), "lost");
  assert.equal(runCheck(JS_LISTEN_CHECK({ names: ["Somebody Else"] }), doc), "", "an unwatched name outside a row is none of its business");
  assert.equal(checkProblem("lost"), "a watched chat's name shows outside any row (has WhatsApp Web changed?)");
  assert.equal(checkProblem(undefined), "the check answered nothing");
});

test("JS_LISTEN_CHECK with running: the wait runs and ticks; none, a finished one, or a stale tick is a problem", async () => {
  const a = chatRow("Automation Check");
  const { doc } = page({ rows: [a] });
  const o = observers();
  const win = {};
  const check = () => runCheck(JS_LISTEN_CHECK({ names: ["Automation Check"], running: true }), doc, win);
  assert.equal(check(), "not-running", "no wait at all");
  const wait = runWait(JS_WAIT_CHANGE({ names: ["Automation Check"], timeoutMs: 5000, ...QUICK }), doc, win, o.FakeObserver);
  assert.equal(check(), "", "a wait that just started");
  win[Symbol.for("mana.wait")].beat -= 20_000;
  assert.equal(check(), "stalled", "its tick hasn't run for 20 s");
  assert.equal(checkProblem("stalled"), "the page's wait stopped ticking");
  new Function("window", `return ${JS_WAIT_STOP};`)(win);
  await wait;
  assert.equal(check(), "not-running", "a wait that ended");
  assert.equal(runCheck(JS_LISTEN_CHECK({ names: ["Automation Check"] }), doc, win), "", "without running, only the chat list counts");
});
