// The owner's own chat with Mana, answered by his full assistant (lib/assistant.mjs): what goes to the cockpit, when, and
// that a turn never runs twice, with its I/O faked; then the watcher end to end on a fixture, with a made-up cockpit.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeClaude } from "./fake-claude.mjs";
import { asMessage, assistantReady, ownCandidates, plainWhy, MAX_ANSWER, MAX_BATCH, MAX_TEXT, MAX_WAIT_MS, RETRY_MS, SETTLE_MS } from "../lib/assistant.mjs";
import { readAttachment } from "../lib/attachments.mjs";
import { turnKey } from "../lib/cockpit.mjs";
import { cockpitClient } from "../lib/cockpit.mjs";
import { manaHome } from "../lib/env.mjs";
import { repliesReady } from "../lib/replies.mjs";
import { emptyState, normalizeState } from "../lib/state.mjs";

const NOW = Date.UTC(2026, 11, 23, 6, 0, 30);
const MIN = 60_000;
const PHONE = "+353870000001";
const HIS = { name: "Alex Ireland", phone: PHONE, owner: true, access: "owner", manaAnswers: true };
const minute = (t) => Math.floor(t / MIN) * MIN;
const msg = (id, agoMs, extra = {}) => ({ id, group: HIS.name, sender: HIS.name, ts: minute(NOW - agoMs), text: `text ${id}`, links: [], out: false, seenAt: NOW - agoMs, triagedAt: 1, proof: PHONE, ...extra });
const problem = (message, extra = {}) => Object.assign(new Error(message), { retry: false, started: null, why: "", ...extra });

// answers: what the cockpit says to each request, in order: an answer, an Error, or a function of the request.
function world({ messages = [], answers = [], chats = [HIS], since = NOW - 60 * MIN } = {}) {
  const w = { asked: [], sent: [], cards: [], log: [], saves: [], chats, now: NOW, stopping: false };
  w.state = { ...emptyState(), messages, owners: { [PHONE]: { at: since } }, replies: { [HIS.name]: { mana: since } } };
  w.ctx = {
    get state() { return w.state; }, now: () => w.now, claude: () => ({ model: "claude-x", effort: "normal" }),
    chats: () => w.chats.filter((g) => g.owner === true && g.paused !== true),
    assistant: async (body) => {
      w.asked.push(JSON.parse(JSON.stringify(body)));
      let a = answers.shift() ?? { ok: true, answer: "Done." };
      if (typeof a === "function") a = await a(body);
      if (a instanceof Error) throw a;
      return a;
    },
    answerMana: (o) => { w.sent.push({ chat: o.group.name, text: o.text, answers: o.answers, owner: o.owner }); return { id: `d${w.sent.length}` }; },
    notices: { post: async (n) => { w.cards.push(n); } },
    log: (l) => w.log.push(l), save: () => w.saves.push(JSON.stringify(w.state)), stopping: () => w.stopping,
  };
  w.run = async (at = w.now) => { w.now = at; return assistantReady(w.ctx); };
  return w;
}

test("he stops writing, then one turn with all of it, and its answer goes into his chat", async () => {
  const w = world({ messages: [msg("a", 3000, { text: "add milk" }), msg("b", 1000, { text: "and eggs" })], answers: [{ ok: true, answer: "Milk and eggs are on the list.", costUsd: 0.0312 }] });
  assert.equal((await w.run()).nextAt, NOW - 1000 + SETTLE_MS);
  assert.equal(w.asked.length, 0, "he may still be writing");
  const r = await w.run(NOW - 1000 + SETTLE_MS);
  const at = minute(NOW);
  assert.deepEqual(w.asked, [{ key: "Alex Ireland#b", chat: "Alex Ireland", messages: [{ id: "a", at, text: "add milk" }, { id: "b", at, text: "and eggs" }], model: "claude-x", effort: "normal" }]);
  assert.deepEqual(w.sent, [{ chat: "Alex Ireland", text: "Milk and eggs are on the list.", answers: "b", owner: PHONE }]);
  assert.deepEqual(r.results.map((x) => [x.status, x.ids]), [["sent", ["a", "b"]]]);
  assert.deepEqual(w.state.messages.map((m) => m.mana), [{ at: w.now, key: "Alex Ireland#b", draft: "d1", costUsd: 0.0312 }, { at: w.now, key: "Alex Ireland#b", draft: "d1" }]);
  await w.run(w.now + MIN);
  assert.equal(w.asked.length, 1, "answered once");
  assert.ok(!w.log.join("\n").includes("milk"), "the log never has his words");
});

test("he keeps writing: answered after a while all the same, and the rest is the next turn", async () => {
  const w = world({ messages: Array.from({ length: 5 }, (_, i) => msg(`m${i}`, 14_000 - i * 3500)) });
  assert.equal((await w.run()).nextAt, NOW - 14_000 + MAX_WAIT_MS, "not four seconds after the last one");
  await w.run(NOW + 1000);
  assert.equal(w.asked[0].messages.length, 5);
  const many = world({ messages: Array.from({ length: MAX_BATCH + 3 }, (_, i) => msg(`m${i}`, 20_000)) });
  await many.run();
  assert.deepEqual(many.asked.map((a) => [a.messages.length, a.key]), [[MAX_BATCH, `Alex Ireland#m${MAX_BATCH - 1}`], [3, `Alex Ireland#m${MAX_BATCH + 2}`]]);
});

test("only his: a message read without proof, from before his yes, too old, or in another chat never gets there", async () => {
  const old = world({ since: NOW - 5 * MIN, messages: [
    msg("unproven", MIN, { proof: undefined }), msg("someone", MIN, { proof: "+447700900123" }), msg("mana", MIN, { out: true }),
    msg("history", MIN, { history: true }), msg("before", 6 * MIN), msg("read-before", 6 * MIN, { ts: minute(NOW) }), msg("written-before", MIN, { ts: NOW - 7 * MIN }),
    msg("handled", MIN, { mana: { at: NOW - MIN, none: true } }), msg("other", MIN, { group: "Portal team" }),
  ] });
  assert.deepEqual(await old.run(), { results: [], nextAt: Infinity });
  const late = world({ messages: [msg("late", MIN, { ts: NOW - 31 * MIN })] });
  await late.run();
  for (const chats of [[], [{ ...HIS, owner: undefined }], [{ ...HIS, paused: true }], [{ ...HIS, phone: "+447700900123" }]]) {
    const w = world({ messages: [msg("a", MIN)], chats });
    await w.run();
    assert.deepEqual([w.asked.length, w.sent.length], [0, 0]);
  }
  const lost = world({ messages: [msg("a", MIN)] });
  lost.state.owners = {};
  await lost.run();
  assert.deepEqual([old.asked.length, late.asked.length, lost.asked.length], [0, 0, 0]);
  assert.deepEqual(ownCandidates([msg("a", 30_000, { ts: minute(NOW - 30_000) })], { phone: PHONE, since: NOW - 31_000, now: NOW }).length, 1, "a message's time is to the minute");
});

test("what the cockpit gets: his words, the quote apart, and what Mana can't take in said so", () => {
  const as = (extra) => { const { text, quote } = asMessage(msg("m", 0, extra)); return quote ? [text, quote] : text; };
  assert.deepEqual(as({ text: "(reply to: Lunch (at 1)?) yes, book it" }), ["yes, book it", "Lunch (at 1)?"]);
  assert.equal(as({ text: "[voice note, not transcribed: voice notes are off]", voice: { status: "failed" } }), "[a voice note, which Mana can't hear yet]");
  assert.equal(as({ text: "[voice note]", voice: { status: "skipped" } }), "[a voice note, which Mana can't hear yet]");
  assert.equal(as({ text: "[media]", attachment: { kind: "image" } }), "[a photo, which Mana can't see yet]");
  assert.equal(as({ text: "is this right?", attachment: { kind: "image", key: "x.jpg" } }), "[a photo, which Mana can't see yet]\nis this right?");
  assert.equal(as({ text: "[media]", attachment: { kind: "video" } }), "[a video, which Mana can't see yet]");
  assert.equal(as({ text: "[media]", attachment: { kind: "file", name: "plan [v2]\n.pdf" } }), "[a file named plan v2 .pdf, which Mana can't open yet]");
  assert.equal(as({ text: "[media]" }), "[an attachment, which Mana can't see yet]");
  assert.equal(as({ text: "[media]", links: ["https://example.com/a"] }), "https://example.com/a");
  assert.deepEqual(asMessage(msg("m", 0, { text: "Can we move the call?", forwarded: true })), { id: "m", at: minute(NOW), text: "Can we move the call?", forwarded: true }, "somebody else's words, and said so");
  assert.equal(asMessage(msg("m", 0, { text: "[media]", attachment: { kind: "image" }, forwarded: true })).forwarded, true);
  assert.equal("forwarded" in asMessage(msg("m", 0)), false);
  const long = asMessage(msg("m", 0, { text: "x".repeat(MAX_TEXT + 500) })).text;
  assert.ok(long.length <= MAX_TEXT && long.endsWith("[cut here: the message goes on]"));
  assert.equal(asMessage(msg("m", 0, { text: "x".repeat(MAX_TEXT) })).text.length, MAX_TEXT);
  assert.equal(turnKey("Alex Ireland", "3EB0"), "Alex Ireland#3EB0");
  assert.match(turnKey("Alex\nIreland", "3EB0"), /^chat#[0-9a-f]{64}$/);
  assert.notEqual(turnKey("x".repeat(100), `${"y".repeat(120)}1`), turnKey("x".repeat(100), `${"y".repeat(120)}2`));
});

test("a photo that's stored here goes with its message, by the key the cockpit asks for it with; nothing else does", () => {
  const key = (ext) => `${"a1".repeat(32)}.${ext}`;
  const as = (extra) => asMessage(msg("m", 0, extra));
  assert.deepEqual(as({ text: "[media]", attachment: { kind: "image", key: key("jpg") } }), { id: "m", at: minute(NOW), text: "[a photo]", picture: { key: key("jpg"), type: "image/jpeg" } });
  const asked = as({ text: "(reply to: Lunch?) is this the place?", attachment: { kind: "image", key: key("webp") }, forwarded: true });
  assert.deepEqual([asked.text, asked.quote, asked.picture, asked.forwarded], ["[a photo]\nis this the place?", "Lunch?", { key: key("webp"), type: "image/webp" }, true]);
  const long = as({ text: "x".repeat(MAX_TEXT + 500), attachment: { kind: "image", key: key("png") } });
  assert.ok(long.text.length <= MAX_TEXT && long.text.startsWith("[a photo]\nx") && long.text.endsWith("[cut here: the message goes on]"));
  for (const [extra, text] of [
    [{ text: "[media]", attachment: { kind: "image" } }, "[a photo, which Mana can't see yet]"], // WhatsApp Web hadn't loaded it
    [{ text: "[media]", attachment: { kind: "image", key: "../state.json" } }, "[a photo, which Mana can't see yet]"],
    [{ text: "[media]", attachment: { kind: "image", key: key("pdf") } }, "[a photo, which Mana can't see yet]"],
    [{ text: "[media]", attachment: { kind: "video", key: key("mp4") } }, "[a video, which Mana can't see yet]"],
    [{ text: "[media]", attachment: { kind: "audio", key: key("mp3") } }, "[an audio file, which Mana can't hear yet]"],
    [{ text: "[media]", attachment: { kind: "file", key: key("pdf"), name: "plan.pdf" } }, "[a file named plan.pdf, which Mana can't open yet]"],
    [{ text: "[voice, transcribed] Call me", voice: { status: "done" }, attachment: { kind: "image", key: key("jpg") } }, "[voice, transcribed] Call me"], // the sender's face beside the note
    [{ text: "[voice note]", voice: { status: "failed" }, attachment: { kind: "image", key: key("jpg") } }, "[a voice note, which Mana can't hear yet]"],
  ]) assert.deepEqual([as(extra).text, "picture" in as(extra)], [text, false]);
  const dir = mkdtempSync(join(tmpdir(), "wa-pictures-"));
  try {
    writeFileSync(join(dir, key("jpg")), "bytes");
    const { picture } = as({ text: "[media]", attachment: { kind: "image", key: key("jpg") } });
    assert.deepEqual([readAttachment(dir, picture.key).type, String(readAttachment(dir, picture.key).body)], [picture.type, "bytes"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("nothing was started: asked again with the same key and the same messages, three times, 30 seconds apart", async () => {
  const busy = () => problem("the cockpit said 503: Mana is still busy with an earlier message.", { retry: true, started: false, why: "Mana is still busy with an earlier message." });
  const w = world({ messages: [msg("a", MIN)], answers: [busy(), busy(), busy()] });
  const first = await w.run();
  assert.deepEqual([first.results[0].status, first.nextAt], ["retry", NOW + RETRY_MS]);
  w.state.messages.push(msg("b", -5000));
  await w.run(NOW + 10_000);
  assert.equal(w.asked.length, 1, "neither early, nor for what he wrote since");
  await w.run(NOW + RETRY_MS);
  await w.run(NOW + 2 * RETRY_MS);
  assert.deepEqual(w.asked.slice(0, 3).map((a) => [a.key, a.messages.map((m) => m.id)]), Array(3).fill(["Alex Ireland#a", ["a"]]));
  assert.deepEqual([w.asked[3].key, w.asked[3].messages.map((m) => m.id)], ["Alex Ireland#b", ["b"]], "given up on, so the next batch has its turn");
  assert.deepEqual(w.sent.map((s) => s.text), ["That didn't work: Mana is still busy with an earlier message. Nothing was done, so you can ask again.", "Done."]);
  assert.deepEqual([w.cards.length, w.cards[0].title], [1, "Mana couldn't answer you in Alex Ireland: Mana is still busy with an earlier message."]);
  assert.deepEqual([w.state.messages[0].mana.final, w.state.messages[0].mana.tries], [true, 3]);
});

test("a retry that goes through is answered as if nothing had happened", async () => {
  const w = world({ messages: [msg("a", MIN)], answers: [problem("the cockpit didn't answer (ECONNREFUSED)", { retry: true, why: "Mana's cockpit isn't answering" })] });
  await w.run();
  await w.run(NOW + RETRY_MS);
  assert.deepEqual([w.asked.length, w.sent.map((s) => s.text), w.cards.length], [2, ["Done."], 0]);
  assert.deepEqual(w.state.messages[0].mana, { at: NOW, key: "Alex Ireland#a", draft: "d1" });
});

test("a turn that started is never run again: one line in the chat, and one card", async () => {
  const said = "That took more than 4 minutes, so Mana stopped. Part of it may have been done.";
  const w = world({ messages: [msg("a", MIN)], answers: [problem(`the cockpit said 409: ${said}`, { started: true, why: said })] });
  const r = await w.run();
  for (let i = 1; i < 20; i++) await w.run(NOW + i * MIN);
  assert.deepEqual([w.asked.length, r.results[0].status], [1, "failed"]);
  assert.deepEqual(w.sent, [{ chat: "Alex Ireland", text: "That didn't work: that took more than 4 minutes, so Mana stopped. Part of it may have been done.", answers: "a", owner: PHONE }]);
  assert.deepEqual(w.cards.map((c) => [c.title, c.body]), [["Mana couldn't answer you in Alex Ireland: that took more than 4 minutes, so Mana stopped.", "Part of it may have been done."]]);
  assert.equal(w.state.messages[0].mana.final, true);
});

test("a connection lost on the way: the same key again is safe, and he's told that something may have been done", async () => {
  const lost = problem("the cockpit didn't answer (UND_ERR_SOCKET)", { retry: true, started: true, why: "Mana's cockpit isn't answering" });
  const refused = () => problem("the cockpit didn't answer (ECONNREFUSED)", { retry: true, why: "Mana's cockpit isn't answering" });
  const w = world({ messages: [msg("a", MIN)], answers: [lost, refused(), refused()] });
  for (let i = 0; i < 4; i++) await w.run(NOW + i * RETRY_MS);
  assert.deepEqual(w.asked.map((a) => a.key), Array(3).fill("Alex Ireland#a"));
  assert.deepEqual(w.sent.map((s) => s.text), ["That didn't work: Mana's cockpit isn't answering. Some of it may be done already, so check before you ask again."]);
  assert.deepEqual(plainWhy("it took more than 5 minutes", true), { reason: "it took more than 5 minutes", rest: "Some of it may be done already, so check before you ask again." });
});

test("the watcher restarts in the middle of a turn: the same batch under the same key, whatever he wrote since", async () => {
  let stop;
  const w = world({ messages: [msg("a", MIN), msg("b", MIN)], answers: [() => new Promise((_, no) => { stop = () => no(new Error("aborted")); })] });
  const run = w.run();
  while (!stop) await new Promise(setImmediate);
  const onDisk = w.saves.at(-1); // written down before the cockpit was asked
  w.stopping = true;
  stop();
  assert.deepEqual((await run).results.map((r) => r.status), ["stopped"]);
  assert.deepEqual([w.sent.length, w.cards.length], [0, 0]);
  const after = world({ answers: [{ ok: true, answer: "Milk is on the list." }] });
  after.state = normalizeState(JSON.parse(onDisk));
  after.state.messages.push(msg("c", 20_000));
  await after.run(NOW + MIN);
  assert.deepEqual(after.asked.map((a) => [a.key, a.messages.map((m) => m.id)]), [[w.asked[0].key, ["a", "b"]], ["Alex Ireland#c", ["c"]]]);
  assert.equal(after.sent[0].text, "Milk is on the list.");
  // Down for longer than a message may wait: he hears that it was cut off, and nothing runs.
  const long = world();
  long.state = normalizeState(JSON.parse(onDisk));
  await long.run(NOW + 31 * MIN);
  assert.deepEqual([long.asked.length, long.sent.map((s) => s.text)], [0, ["That didn't work: Mana was stopped in the middle of it. Some of it may be done already, so check before you ask again."]]);
});

test("the chat changes while Mana works: renamed, the answer follows it; paused, or not his any more, nothing goes out", async () => {
  const during = async (change) => {
    const w = world({ messages: [msg("a", MIN)], answers: [() => { change(w); return { ok: true, answer: "Your mother's number is …", costUsd: 0.01 }; }] });
    await w.run();
    return w;
  };
  const renamed = await during((w) => { w.chats = [{ ...HIS, name: "Alex" }]; for (const m of w.state.messages) m.group = "Alex"; });
  assert.deepEqual(renamed.sent.map((s) => [s.chat, s.owner]), [["Alex", PHONE]]);
  for (const chats of [[{ ...HIS, owner: undefined }], [{ ...HIS, paused: true }], [], [{ ...HIS, phone: "+447700900123" }]]) {
    const w = await during((x) => { x.chats = chats; });
    assert.deepEqual([w.sent.length, w.cards.length, w.state.messages[0].mana.skipped], [0, 0, "paused"]);
  }
  // Paused with a retry waiting, then resumed: what's from before isn't acted on.
  const w = world({ messages: [msg("a", MIN)], answers: [problem("busy", { retry: true, started: false })] });
  await w.run();
  w.state.replies[HIS.name].mana = NOW + 5000;
  await w.run(NOW + RETRY_MS);
  assert.deepEqual([w.asked.length, w.sent.length], [1, 0]);
});

test("nothing to say, and an answer too long for the chat", async () => {
  const quiet = world({ messages: [msg("a", MIN, { text: "thanks" })], answers: [{ ok: true, answer: "" }] });
  assert.deepEqual([(await quiet.run()).results[0].status, quiet.sent.length, quiet.state.messages[0].mana.none], ["none", 0, true]);
  const long = world({ messages: [msg("a", MIN)], answers: [{ ok: true, answer: "y".repeat(MAX_ANSWER + 1) }] });
  await long.run();
  assert.equal(long.sent[0].text.length, MAX_ANSWER);
});

test("answered however often it answered in the last hour; the chat he confirmed gets one kind of answer", async () => {
  const done = Array.from({ length: 200 }, (_, i) => msg(`x${i}`, 30 * MIN, { mana: { at: NOW - 30 * MIN, key: `k${i}`, draft: `y${i}` } }));
  const w = world({ messages: [...done, msg("a", MIN)], answers: [{ ok: true, answer: "Hi." }] });
  assert.deepEqual([(await w.run()).results[0].status, w.asked.length, w.sent.length], ["sent", 1, 1]);
  const others = { name: "Elif", jid: "447700900123@c.us", manaAnswers: true };
  const run = async (list, chats) => {
    const queued = [];
    const state = { ...emptyState(), messages: list, replies: { Elif: { mana: NOW - 60 * MIN }, [HIS.name]: { mana: NOW - 60 * MIN } } };
    await repliesReady(chats, {
      state, own: true, cfg: { claudeBin: "claude", model: "m", capUsd: 0.25 }, now: () => NOW, run: async () => ({ answer: '{"answer":"Hi."}', costUsd: 0, error: null }), sentIds: () => new Set(),
      answerMana: (o) => { queued.push(o.group.name); return { id: "z" }; }, log: () => {}, save: () => {}, stopping: () => false,
    });
    return queued;
  };
  assert.deepEqual(await run([msg("q", MIN, { group: "Elif", proof: undefined })], [others]), ["Elif"]);
  assert.deepEqual(await run([msg("a", MIN)], [HIS]), [], "the chat he confirmed gets no answer of the other kind");
  assert.deepEqual(await run([msg("a", MIN)], [{ ...HIS, owner: undefined }]), ["Alex Ireland"], "one he hasn't confirmed still does");
});

test("the cockpit's answers: what may be asked again, and whether something was started", async () => {
  let answer;
  const seen = [];
  const c = cockpitClient({ api: "http://127.0.0.1:7317", secret: "s".repeat(24), fetch: async (url, init) => { seen.push({ url, init }); return answer(); } });
  const says = (status, body) => { answer = () => ({ ok: status < 300, status, json: async () => body }); };
  const breaks = (e) => { answer = () => { throw e; }; };
  const error = async () => { try { await c.assistant({ key: "k" }); } catch (e) { return [e.retry, e.started, e.why]; } return assert.fail("no error"); };
  says(200, { ok: true, answer: "", costUsd: 0.01 });
  assert.deepEqual(await c.assistant({ key: "k", chat: "Alex Ireland", messages: [] }), { ok: true, answer: "", costUsd: 0.01 });
  assert.equal(seen[0].url, "http://127.0.0.1:7317/api/whatsapp/actions/assistant");
  assert.equal(seen[0].init.headers["x-mana-secret"], "s".repeat(24));
  assert.ok(seen[0].init.signal instanceof AbortSignal);
  says(503, { error: "Mana is still busy with an earlier message.", retry: true });
  assert.deepEqual(await error(), [true, false, "Mana is still busy with an earlier message."]);
  says(409, { error: "Mana was restarted in the middle of this.\nPart of it may have been done.", retry: false });
  assert.deepEqual(await error(), [false, true, "Mana was restarted in the middle of this. Part of it may have been done."]);
  says(403, { error: "only the WhatsApp watcher" });
  assert.deepEqual(await error(), [false, null, ""], "refused at the door: nothing started, and asking again won't help");
  answer = () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError("html"); } });
  assert.deepEqual(await error(), [false, true, ""], "no word on whether it started: final");
  says(200, { ok: true });
  assert.deepEqual(await error(), [false, true, ""]);
  breaks(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));
  assert.deepEqual(await error(), [true, null, "Mana's cockpit isn't answering"]);
  breaks(Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } }));
  assert.deepEqual(await error(), [true, true, "Mana's cockpit isn't answering"]);
  breaks(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
  assert.deepEqual(await error(), [false, true, "it took more than 5 minutes"]);
  breaks(Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } }));
  assert.equal((await error())[0], false);
});

// --- End to end -------------------------------------------------------------------------------------------------------

const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("end to end: he confirms the chat, a long turn holds up nobody, what he writes meanwhile is the next one, and none runs twice", async () => {
  const root = mkdtempSync(join(tmpdir(), "wa-own-"));
  const owner = join(root, "whatsapp");
  const mana = manaHome(owner);
  mkdirSync(owner);
  mkdirSync(mana);
  const SECRET = "0123456789abcdef0123";
  const ME_CHAT = "Alex Ireland";
  const asked = [];
  const cards = [];
  const cockpit = http.createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += c;
    const body = JSON.parse(text);
    const answer = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/api/whatsapp/actions/assistant") return void asked.push({ body, secret: req.headers["x-mana-secret"], answer });
    if (req.url === "/api/whatsapp/actions/notify") cards.push(body);
    return answer(200, { ok: true, id: 1, added: true, cleared: 0 });
  });
  await new Promise((r) => cockpit.listen(0, "127.0.0.1", r));
  const T = Date.now();
  const row = (id, sender, text, at) => ({ id, ts: at, sender, text, links: [], out: false, seenAt: at });
  const rows = { [ME_CHAT]: [row("h0", ME_CHAT, "what's on tomorrow?", T - 5 * MIN)], Elif: [row("e0", "Elif", "hello", T - 5 * MIN)] };
  const fixture = () => writeFileSync(join(mana, "fixture.json"), JSON.stringify(rows));
  const groups = () => JSON.parse(readFileSync(join(mana, "groups.json"), "utf8")).groups;
  fixture();
  writeFileSync(join(owner, "env"), `WA_PORT=1\nWA_COCKPIT_SECRET=${SECRET}\n`); // no WA_PHONE: his yes is enough
  writeFileSync(join(mana, "env"), "");
  writeFileSync(join(mana, "groups.json"), JSON.stringify({ groups: [{ name: ME_CHAT, phone: PHONE, sheetEnabled: false }, { name: "Elif", phone: "+447700900123", access: "open", sheetEnabled: false }, { name: "Portal team", jid: "120363041234567890@g.us", sheetEnabled: false }] }));
  writeFileSync(join(mana, "state.json"), JSON.stringify({ version: 1, replies: Object.fromEntries([ME_CHAT, "Elif"].map((n) => [n, { mana: T - 600_000 }])) }));
  const port = await freePort();
  const env = { ...process.env, WA_ACCOUNT: "mana", WA_HOME: mana, WA_CLAUDE_BIN: fakeClaude(mana), FAKE_CLAUDE_MODE: "ok", FAKE_CLAUDE_ANSWER: '{"wants":"Asks something","reply":"Hi.","answer":"Hello Elif."}', WA_WHISPER_BIN: join(mana, "none"), WA_PORT: String(port), WA_COCKPIT_API: `http://127.0.0.1:${cockpit.address().port}` };
  let out = "";
  let child;
  let exited;
  const start = () => {
    child = spawn(process.execPath, [fileURLToPath(new URL("../watcher.mjs", import.meta.url)), "--no-chrome"], { env, stdio: ["ignore", "pipe", "pipe"] });
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { out += d; });
    exited = new Promise((r) => child.on("close", r));
  };
  const until = async (what, fn) => { for (let i = 0; i < 150; i++) { if (await fn()) return; await sleep(100); } assert.fail(`${what}\n${out}`); };
  const post = (path, body, headers = {}) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body ?? {}) });
  const decide = (decision, chat = ME_CHAT, headers = { "x-mana-secret": SECRET, "x-mana-user": "alex@example.com" }) => post("/access", { chat, decision }, headers);
  const writes = async (chat, id, text, extra = {}) => { rows[chat].push({ ...row(id, chat, text, Date.now() - 1), ...extra }); fixture(); await post("/poll"); };
  const sent = (chat) => { try { return readFileSync(join(mana, "work", "sent.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.chat === chat).map((l) => l.text); } catch { return []; } };
  try {
    start();
    await until("Elif is answered, he's held like anyone", () => sent("Elif").length && out.includes("wrote to Mana"));
    assert.deepEqual([sent(ME_CHAT), asked.length], [[], 0], "his memory answers nobody before he says which chat is his");

    // Only he, signed in, says so, and only of a chat whose number is known.
    assert.equal((await decide("mine", ME_CHAT, {})).status, 403);
    assert.equal((await decide("mine", ME_CHAT, { "x-mana-secret": SECRET })).status, 403);
    assert.equal((await decide("notmine")).status, 409);
    const group = await decide("mine", "Portal team");
    assert.deepEqual([group.status, (await group.json()).error], [409, "this is a group, so it can't be your own chat with Mana"]);
    const yes = await decide("mine");
    assert.deepEqual([yes.status, (await yes.json()).gate], [200, { access: "owner", confirmed: true, phone: PHONE }]);
    assert.deepEqual([groups()[0].owner, groups()[0].access], [true, undefined]);
    assert.equal((await decide("ignore")).status, 409);

    // His first question is with the cockpit; Elif is answered meanwhile, and what he writes next waits.
    await writes(ME_CHAT, "h1", "add milk to the list");
    await until("his question reaches the cockpit", () => asked.length === 1);
    assert.deepEqual([asked[0].secret, asked[0].body.chat, asked[0].body.key, asked[0].body.messages.map((m) => m.text)], [SECRET, ME_CHAT, `${ME_CHAT}#h1`, ["add milk to the list"]], "nothing from before his yes");
    await writes("Elif", "e1", "are you there?");
    await until("Elif has her answer while his turn runs", () => sent("Elif").length === 2);
    await writes(ME_CHAT, "h2", "Can we move the call?", { forwarded: true });
    await sleep(1500);
    assert.deepEqual([asked.length, sent(ME_CHAT)], [1, []]);
    asked[0].answer(200, { ok: true, answer: "Milk is on the list.", costUsd: 0.02 });
    await until("the next one follows", () => asked.length === 2);
    assert.deepEqual([asked[1].body.key, asked[1].body.messages.map((m) => [m.text, m.forwarded])], [`${ME_CHAT}#h2`, [["Can we move the call?", true]]], "a message he passed on is marked as somebody else's");
    assert.equal("forwarded" in asked[0].body.messages[0], false);
    assert.deepEqual(sent(ME_CHAT), ["Milk is on the list."]);

    // The watcher restarts while that one runs: the same key, and no second question.
    child.kill("SIGTERM");
    await exited;
    start();
    await until("it's asked for again", () => asked.length === 3);
    assert.deepEqual(asked[2].body, asked[1].body);
    asked[2].answer(409, { error: "Mana was restarted in the middle of this. Part of it may have been done.", retry: false });
    await until("he hears that it didn't work", () => sent(ME_CHAT).length === 2 && cards.some((c) => /couldn't answer you/.test(c.title)));
    assert.equal(sent(ME_CHAT)[1], "That didn't work: Mana was restarted in the middle of this. Part of it may have been done.");
    await post("/poll");
    await sleep(1500);
    assert.equal(asked.length, 3, "a turn that started isn't run again");

    // Not his after all: the number is forgotten, and nothing more of the chat gets there.
    assert.equal((await decide("notmine")).status, 200);
    assert.deepEqual([groups()[0].owner, JSON.parse(readFileSync(join(mana, "state.json"), "utf8")).owners], [undefined, {}]);
    await writes(ME_CHAT, "h3", "what's my balance?");
    writeFileSync(join(mana, "groups.json"), JSON.stringify({ groups: groups().map((g) => (g.name === ME_CHAT ? { ...g, owner: true } : g)) }));
    await post("/poll");
    await sleep(1500);
    assert.equal(asked.length, 3, "nor by an edited groups.json");
    assert.ok(asked.every((a) => a.body.chat === ME_CHAT) && !out.includes("add milk") && !out.includes("Milk is on"), "the log has none of it");
  } finally {
    child.kill("SIGTERM");
    await exited;
    cockpit.closeAllConnections();
    cockpit.close();
    rmSync(root, { recursive: true, force: true });
  }
});
