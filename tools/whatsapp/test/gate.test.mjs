// Who may talk with Mana's own account (docs/decisions/0056): lib/gate.mjs with its I/O faked, then the watcher end to
// end on a fixture, without WhatsApp.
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
import { accessOf, addedBy, decideAccess, gateReady, gateView, mayTalk, ownerPhones, release, settleHeld, wantsLine, GAP_MS, GROUP_SETTLE_MS, PER_HOUR, SETTLE_MS, TELL_AGAIN_MS } from "../lib/gate.mjs";
import { manaCandidates } from "../lib/replies.mjs";
import { gateMessage } from "../lib/telegram-messages.mjs";
import { emptyState, normalizeState, renameChat } from "../lib/state.mjs";
import { manaHome } from "../lib/env.mjs";

const NOW = Date.UTC(2026, 11, 23, 6, 0);
const MIN = 60_000;
const NEW = { name: "+44 7700 900123", phone: "+447700900123", access: "held" };
const TEAM = { name: "Portal team", access: "held" };
const msg = (id, agoMs, extra = {}) => ({ id, group: NEW.name, sender: "+44 7700 900123", ts: NOW - agoMs, text: `text ${id}`, links: [], out: false, seenAt: NOW - agoMs, triagedAt: 1, ...extra });

function world({ messages = [], gate = {}, answers = [], known = () => "", held = () => true, now = NOW } = {}) {
  const w = { calls: [], queued: [], hellos: [], dropped: [], told: [], opened: [] };
  w.state = { ...emptyState(), messages, gate };
  w.ctx = {
    state: w.state, cfg: { claudeBin: "claude", model: "m", capUsd: 0.25 }, now: () => now,
    run: async (o) => { w.calls.push(o); return { answer: '{"wants":"A recruiter asking for a call","reply":"Hi, I\'m Alex\'s assistant."}', costUsd: 0.01, error: null, ...answers.shift() }; },
    ownerNames: () => ["Alex Ireland"], held, known,
    open: (name, why) => w.opened.push([name, why]),
    suggest: (o) => { w.queued.push(o); return { id: `s${w.queued.length}` }; },
    hello: (o) => { w.hellos.push(o); return { id: `h${w.hellos.length}` }; },
    drop: (id) => w.dropped.push(id), tell: (o) => w.told.push(o), log: () => {}, save: () => {}, stopping: () => false,
  };
  return w;
}

test("the owner is known by his number, never by a name or a chat that calls itself his number", () => {
  const phones = ownerPhones("+353 87 000 0001, +90 500 000 00 01, junk");
  assert.deepEqual(phones, ["+353870000001", "+905000000001"]);
  assert.equal(accessOf({ name: "Alex Ireland", phone: "+353870000001" }, phones), "owner");
  assert.equal(accessOf({ name: "Alex Ireland" }, phones), "held");
  assert.equal(accessOf({ name: "+353 87 000 0001", phone: "+353870000001" }, phones), "held");
  assert.deepEqual(["open", "ignored", undefined, "owner"].map((access) => accessOf({ name: "x", access }, phones)), ["open", "ignored", "held", "held"], "nobody is made the owner in the file");
  assert.deepEqual(["owner", "open", "held", "ignored"].map((access) => mayTalk({ access })), [true, true, false, false]);
});

test("someone new: nothing until they've stopped typing, then one suggestion that waits and one alert", async () => {
  const w = world({ messages: [msg("a", 20_000), msg("b", 10_000)] });
  const { nextAt } = await gateReady([NEW], w.ctx);
  assert.equal(nextAt, NOW - 10_000 + SETTLE_MS);
  assert.equal(w.calls.length, 0);
  w.ctx.now = () => NOW + MIN;
  await gateReady([NEW], w.ctx);
  assert.equal(w.calls.length, 1);
  assert.equal(w.calls[0].mcpConfig, "", "no memory");
  assert.match(w.calls[0].systemPrompt, /You know nothing about Alex's life/);
  assert.deepEqual(w.queued.map((q) => [q.text, q.answers]), [["Hi, I'm Alex's assistant.", "b"]]);
  assert.deepEqual(w.told, [{ chat: NEW.name, kind: "contact", wants: "A recruiter asking for a call", known: "", hello: false, suggested: true }]);
  await gateReady([NEW], w.ctx);
  assert.equal(w.calls.length, 1, "asked once");
});

test("they write more: the suggestion is written again after a while, the old one goes, and the owner isn't told twice in a day", async () => {
  const w = world({ messages: [msg("a", 5 * MIN, { gate: { at: NOW - 4 * MIN, draft: "s0" } }), msg("b", 2 * MIN)], gate: { [NEW.name]: { at: NOW - 4 * MIN, told: NOW - 4 * MIN, draft: "s0" } } });
  assert.equal((await gateReady([NEW], w.ctx)).nextAt, NOW - 4 * MIN + GAP_MS);
  w.ctx.now = () => NOW + GAP_MS;
  await gateReady([NEW], w.ctx);
  assert.deepEqual([w.dropped, w.queued.length, w.told.length], [["s0"], 1, 0]);
  w.state.messages.push(msg("c", 0, { seenAt: NOW + TELL_AGAIN_MS }));
  w.ctx.now = () => NOW + TELL_AGAIN_MS + MIN;
  await gateReady([NEW], w.ctx);
  assert.equal(w.told.length, 1, "the next day it is");
});

test("many strangers at once: past the hourly limit the owner is still told, without a Claude call", async () => {
  const done = Array.from({ length: PER_HOUR }, (_, i) => msg(`x${i}`, 20 * MIN, { group: `n${i}`, gate: { at: NOW - 20 * MIN - i } }));
  const w = world({ messages: [...done, msg("a", 5 * MIN)] });
  await gateReady([NEW], w.ctx);
  assert.deepEqual([w.calls.length, w.told.length, w.told[0].suggested], [0, 1, undefined]);
});

test("Claude fails: the owner is told all the same", async () => {
  const w = world({ messages: [msg("a", 5 * MIN)], answers: [{ error: "overloaded" }] });
  await gateReady([NEW], w.ctx);
  assert.deepEqual([w.told.length, w.queued.length, w.state.messages[0].gate.error], [1, 0, "overloaded"]);
});

test("let in while Claude was still reading: nothing is suggested, the message is Mana's to answer", async () => {
  const w = world({ messages: [msg("a", 5 * MIN)], held: () => false });
  await gateReady([NEW], w.ctx);
  assert.deepEqual([w.queued.length, w.told.length, w.state.messages[0].gate], [0, 0, undefined]);
});

test("someone the owner knows by number: Mana says once who it is, then holds them like anyone", async () => {
  const w = world({ messages: [msg("a", 5 * MIN)], known: () => "Dana" });
  await gateReady([NEW], w.ctx);
  assert.match(w.calls[0].prompt, /says you are Mana, Alex's assistant, and that you've passed their message on/);
  assert.deepEqual([w.hellos.length, w.queued.length, w.told[0].known, w.told[0].hello], [1, 0, "Dana", true]);
  w.state.messages.push(msg("b", 0));
  w.ctx.now = () => NOW + GAP_MS + MIN;
  await gateReady([NEW], w.ctx);
  assert.deepEqual([w.hellos.length, w.queued.length], [1, 1]);
});

test("a new group: the owner's own opens by itself, another's stays silent and he's asked once", async () => {
  assert.equal(addedBy("Alex Ireland added you"), "Alex Ireland");
  assert.equal(addedBy("Elif sizi ekledi"), "Elif");
  assert.equal(addedBy("see you"), "");
  const added = world({ gate: { [TEAM.name]: { group: true, addedBy: "Alex Ireland" } } });
  await gateReady([TEAM], added.ctx);
  assert.deepEqual(added.opened, [[TEAM.name, "Alex added Mana to it"]]);
  const writes = world({ messages: [msg("a", MIN, { group: TEAM.name, sender: "Elif" }), msg("b", MIN, { group: TEAM.name, sender: "Alex Ireland" })] });
  await gateReady([TEAM], writes.ctx);
  assert.equal(writes.opened.length, 1);
  const other = world({ messages: [msg("a", MIN, { group: TEAM.name, sender: "Elif", text: "Mana, hi" })], gate: { [TEAM.name]: { group: true, addedBy: "Elif" } } });
  assert.equal((await gateReady([TEAM], other.ctx)).nextAt, NOW + GROUP_SETTLE_MS, "he may be about to write there");
  other.ctx.now = () => NOW + GROUP_SETTLE_MS;
  await gateReady([TEAM], other.ctx);
  other.ctx.now = () => NOW + 3 * TELL_AGAIN_MS;
  await gateReady([TEAM], other.ctx);
  assert.deepEqual([other.opened, other.calls.length, other.told], [[], 0, [{ chat: TEAM.name, kind: "group", addedBy: "Elif" }]]);
});

test("a held group where someone calls Mana for sure gets a suggested reply, and the owner hears of both at once", async () => {
  const there = (id, agoMs, text) => msg(id, agoMs, { group: TEAM.name, sender: "Elif", text });
  const w = world({ messages: [there("a", 5 * MIN, "lunch?"), there("b", 4 * MIN, "@mana can you add me?")], gate: { [TEAM.name]: { group: true, addedBy: "Elif", since: NOW - 6 * MIN } }, answers: [{ answer: '{"wants":"Elif wants to be added","reply":"I\'ll pass it on to Alex."}' }] });
  await gateReady([TEAM], w.ctx);
  assert.match(w.calls[0].prompt, /^A WhatsApp group you are in and Alex hasn't let you talk in: "Portal team"/);
  assert.match(w.calls[0].prompt, /\n>> [^\n]*@mana can you add me/);
  assert.doesNotMatch(w.calls[0].prompt, />> [^\n]*lunch/);
  assert.deepEqual([w.queued.map((q) => q.text), w.hellos], [["I'll pass it on to Alex."], []]);
  assert.deepEqual(w.told, [{ chat: TEAM.name, kind: "group", addedBy: "Elif", wants: "Elif wants to be added", known: "", hello: false, suggested: true }]);
  assert.equal(gateMessage(w.told[0]).html, "Elif added Mana to the group <b>Portal team</b>. Someone there called it: Elif wants to be added. A reply is ready. It stays silent there until you let it in.");
  assert.deepEqual([w.state.messages[0].gate, w.state.messages[1].gate.draft], [undefined, "s1"]);
  // Talk that only has its name in it waits for the owner like the group does.
  w.state.messages.push(there("c", 0, "mana, hello?"));
  w.ctx.now = () => NOW + GAP_MS + MIN;
  await gateReady([TEAM], w.ctx);
  assert.equal(w.calls.length, 1);
});

test("open, paused and the owner's own chats aren't the gate's", async () => {
  const w = world({ messages: [msg("a", 5 * MIN)] });
  await gateReady([{ ...NEW, access: "open" }, { ...NEW, access: "owner" }, { ...NEW, access: "ignored" }, { ...NEW, paused: true }], w.ctx);
  assert.equal(w.calls.length + w.told.length, 0);
});

test("what the owner decides", () => {
  const draft = { id: "s1" };
  const on = (decision, extra = {}) => { const rec = { told: NOW, draft: "s1" }; return [decideAccess(decision, { access: "held", rec, draft, ...extra }), rec]; };
  assert.deepEqual(on("open"), [{ access: "open", send: "s1" }, { told: NOW }]);
  assert.deepEqual(on("open", { draft: null })[0], { access: "open" });
  assert.deepEqual(on("once"), [{ access: null, send: "s1" }, {}], "what they write next is told again");
  assert.match(on("once", { draft: null })[0].error, /no suggested reply/);
  assert.deepEqual(on("ignore")[0], { access: "ignored", drop: "s1" });
  assert.deepEqual(on("hold")[0], { access: null, drop: "s1" });
  assert.match(on("ignore", { access: "owner" })[0].error, /own chat/);
  assert.match(on("delete")[0].error, /one of open, once, ignore, hold/);
});

test("let in: with the reply sent Mana answers only what comes next, without one it answers what was written", () => {
  const messages = [msg("a", 5 * MIN, { gate: { at: NOW } }), msg("b", MIN)];
  const due = () => manaCandidates(messages, { group: NEW, since: { mana: NOW - 60 * MIN }, now: NOW, own: true }).map((m) => m.id);
  assert.deepEqual(due(), ["b"]);
  release(messages, NEW.name);
  assert.deepEqual(due(), ["a", "b"]);
  settleHeld(messages, NEW.name, NOW);
  assert.deepEqual(due(), []);
});

test("what the page and Telegram say", () => {
  assert.deepEqual(gateView(NEW, { wants: "A call", told: 1 }, { id: "s1" }), { access: "held", kind: "contact", wants: "A call", draft: "s1" });
  assert.deepEqual(gateView(TEAM, { group: true, addedBy: "Elif" }, null), { access: "held", kind: "group", addedBy: "Elif" });
  assert.deepEqual([gateView({ ...NEW, access: "open" }), gateView({ ...NEW, access: "owner" })], [{ access: "open" }, { access: "owner", confirmed: false, phone: "+447700900123" }]);
  assert.equal(gateMessage({ chat: "+44 7700 900123", kind: "contact", wants: "A recruiter <x>.", suggested: true }).html, "<b>+44 7700 900123</b> wrote to Mana: A recruiter &lt;x&gt;. A reply is ready. Nothing goes out until you decide.");
  assert.match(gateMessage({ chat: "Portal", kind: "group", addedBy: "Elif" }).html, /^Elif added Mana to the group <b>Portal<\/b>\./);
  assert.equal(wantsLine("Wants you to open https://bad.example/x now"), "Wants you to open now");
});

test("a chat's gate follows it when it's renamed, and survives a restart", () => {
  const state = { ...emptyState(), gate: { old: { told: 5 }, bad: 3 } };
  const back = normalizeState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(back.gate, { old: { told: 5 } });
  renameChat(back, "old", "new");
  assert.deepEqual(back.gate, { new: { told: 5 } });
});

const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });

test("end to end: a stranger waits, only the cockpit decides, and the reply goes out once he lets them in", async () => {
  const root = mkdtempSync(join(tmpdir(), "wa-gate-"));
  const owner = join(root, "whatsapp");
  const mana = manaHome(owner);
  mkdirSync(owner);
  mkdirSync(mana);
  const T = Date.now();
  const SECRET = "0123456789abcdef0123";
  const ME_CHAT = "Alex Ireland";
  const row = (id, sender) => ({ id, ts: T - 5 * MIN, sender, text: "hello there", links: [], out: false, seenAt: T - 5 * MIN });
  writeFileSync(join(owner, "env"), `WA_PORT=1\nWA_PHONE=+353870000001\nWA_COCKPIT_SECRET=${SECRET}\n`);
  writeFileSync(join(mana, "env"), "WA_PHONE=+6500000000\n");
  writeFileSync(join(mana, "groups.json"), JSON.stringify({ groups: [{ name: NEW.name, phone: NEW.phone }, { name: ME_CHAT, phone: "+353870000001" }] }));
  writeFileSync(join(mana, "fixture.json"), JSON.stringify({ [NEW.name]: [row("n1", NEW.name)], [ME_CHAT]: [row("o1", ME_CHAT)] }));
  writeFileSync(join(mana, "state.json"), JSON.stringify({ version: 1, replies: { [NEW.name]: { mana: T - 600_000 }, [ME_CHAT]: { mana: T - 600_000 } } }));
  const port = await freePort();
  const rooms = [];
  const cockpit = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      if (req.url.endsWith("/room")) rooms.push(JSON.parse(raw).chat);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, answer: "Hi Alex.", did: [] }));
    });
  });
  await new Promise((done) => cockpit.listen(0, "127.0.0.1", done));
  const env = { ...process.env, WA_ACCOUNT: "mana", WA_HOME: mana, WA_CLAUDE_BIN: fakeClaude(mana), FAKE_CLAUDE_MODE: "ok", FAKE_CLAUDE_ANSWER: '{"wants":"Says hello","reply":"Hi, Alex\'s assistant here.","answer":"Hi Alex."}', WA_WHISPER_BIN: join(mana, "none"), WA_PORT: String(port), WA_COCKPIT_API: `http://127.0.0.1:${cockpit.address().port}` };
  const child = spawn(process.execPath, [fileURLToPath(new URL("../watcher.mjs", import.meta.url)), "--no-chrome"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", r));
  const until = async (what, fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); } assert.fail(`${what}\n${out}`); };
  const get = (path) => fetch(`http://127.0.0.1:${port}${path}`).then((r) => r.json());
  const decide = (body, headers = { "x-mana-secret": SECRET, "x-mana-user": "alex@example.com" }) => fetch(`http://127.0.0.1:${port}/access`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const sent = () => { try { return readFileSync(join(mana, "work", "sent.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
  try {
    await until("the stranger is held and the owner told", () => out.includes("wrote to Mana") && out.includes("Mana answers, "));
    const { chats } = await get("/chats");
    const c = chats.find((x) => x.name === NEW.name);
    assert.deepEqual([c.gate.access, c.gate.wants, !!c.gate.draft, c.pending], ["held", "Says hello", true, 1]);
    assert.deepEqual(chats.find((x) => x.name === ME_CHAT).gate, { access: "owner", confirmed: false, phone: "+353870000001" }, "his by WA_PHONE, which he hasn't confirmed");
    assert.deepEqual((await until("Mana answers the owner", () => sent().length), sent().map((l) => l.chat)), [ME_CHAT], "nothing went to the stranger");
    assert.equal((await decide({ chat: NEW.name, decision: "open" }, {})).status, 403);
    assert.equal((await decide({ chat: ME_CHAT, decision: "ignore" })).status, 409);
    assert.equal((await decide({ chat: "nobody", decision: "open" })).status, 404);
    const r = await decide({ chat: NEW.name, decision: "open" });
    assert.deepEqual([r.status, (await r.json()).gate], [200, { access: "open" }]);
    assert.equal(JSON.parse(readFileSync(join(mana, "groups.json"), "utf8")).groups[0].access, "open");
    await until("the reply is sent", () => sent().some((l) => l.chat === NEW.name));
    assert.deepEqual(sent().filter((l) => l.chat === NEW.name).map((l) => [l.text, l.by]), [["Hi, Alex's assistant here.", "cockpit:alex@example.com"]]);
    assert.equal((await decide({ chat: NEW.name, decision: "ignore" })).status, 200);
    assert.deepEqual((await get(`/messages?chat=${encodeURIComponent(NEW.name)}`)).chat.gate, { access: "ignored" });
    assert.deepEqual([...new Set(rooms)], [ME_CHAT], "a chat that is held or answered by its suggestion never reaches a room");
  } finally {
    child.kill("SIGTERM");
    await exited;
    cockpit.close();
    cockpit.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }
});
