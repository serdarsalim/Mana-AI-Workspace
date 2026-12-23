// Mana called by its plain name, and Mana's own WhatsApp account (docs/decisions/0053): lib/mana-account.mjs, what
// lib/replies.mjs does differently there, and the two watchers' own halves of it end to end, without WhatsApp.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeClaude } from "./fake-claude.mjs";
import { manaIsIn, newChats, ownEntry, readManaAccount, writtenByMana, MAX_CHATS } from "../lib/mana-account.mjs";
import { manaHome, ownerHome } from "../lib/env.mjs";
import { callsMana, namesMana, repliesReady, HOUR_MS, MAYBE_PER_HOUR, OWN_PER_HOUR, OWN_TOTAL_PER_HOUR, RETRY_MS } from "../lib/replies.mjs";
import { emptyState } from "../lib/state.mjs";

const G = "Portal team";
const NOW = Date.UTC(2026, 11, 23, 6, 0);
const MIN = 60_000;
const group = (extra = {}) => ({ name: G, jid: "120363041234567890@g.us", manaAnswers: true, ...extra });
const msg = (id, agoMs, extra = {}) => ({ id, group: G, sender: "Elif", ts: NOW - agoMs, text: `text ${id}`, links: [], out: false, seenAt: NOW - agoMs, triagedAt: null, ...extra });

function world({ messages, answers = [], own = false, now = NOW, fromMana } = {}) {
  const state = emptyState();
  state.messages = messages;
  for (const name of new Set([G, ...messages.map((m) => m.group)])) state.replies[name] = { mana: NOW - HOUR_MS, ask: NOW - HOUR_MS };
  const calls = [];
  const queued = [];
  const cards = [];
  const ctx = {
    state, own, fromMana, cfg: { claudeBin: "claude", model: "m", capUsd: 0.25, names: ["Alex"] }, now: () => now,
    run: async (o) => { calls.push(o); return { answer: '{"answer":""}', costUsd: 0.01, error: null, ...answers.shift() }; },
    sentIds: () => new Set(),
    answerMana: (o) => { queued.push(o); return { id: `d${queued.length}` }; },
    draftAnswer: (o) => { queued.push({ draft: true, ...o }); return { id: `a${queued.length}` }; },
    notices: { post: async (n) => { cards.push(n); } }, log: () => {}, save: () => {}, stopping: () => false,
  };
  return { ctx, calls, queued, cards, state };
}

test("plain Mana: a word of its own, never part of another, nor in a quote", () => {
  for (const t of ["Mana, ne zaman?", "hey mana what's up", "MANA?", "Selam Mana nasılsın", "Mana'ya soralım"]) assert.equal(namesMana(t), true, t);
  for (const t of ["manager", "manasız", "Osmana", "x.mana", "(reply to: Elif: Mana hi) thanks", ""]) assert.equal(namesMana(t), false, t);
  assert.equal(callsMana({ text: "@mana hi" }, group()), "sure");
  assert.equal(callsMana({ text: "Mana hi" }, group()), "maybe");
  assert.equal(callsMana({ text: "hi all" }, group()), "");
});

test("plain Mana from the owner's account: Claude judges it with the thread, and the answer still starts \"Mana: \"", async () => {
  const w = world({ messages: [msg("a", 2 * MIN, { text: "Teslim ne zaman?" }), msg("q", MIN, { text: "Mana, deadline ne zaman?" })], answers: [{ answer: '{"answer":"Cuma."}' }] });
  const r = await repliesReady([group()], w.ctx);
  assert.deepEqual(r.results.map((x) => x.status), ["sent"]);
  assert.equal(w.queued[0].text, "Mana: Cuma.");
  assert.match(w.calls[0].prompt, /First decide whether a >> message talks to you/);
  assert.match(w.calls[0].prompt, /or \\"\\" to stay silent/);
  assert.match(w.calls[0].prompt, /\n>> \[[^\]]+\] Elif: Mana, deadline ne zaman\?/);
  const sure = world({ messages: [msg("q", MIN, { text: "@mana deadline?" })], answers: [{ answer: '{"answer":"Cuma."}' }] });
  await repliesReady([group()], sure.ctx);
  assert.doesNotMatch(sure.calls[0].prompt, /First decide/, "an @mana is a call: nothing to judge");
});

test("plain Mana that isn't for Mana: silence, no card, asked once, and only so often an hour", async () => {
  const w = world({ messages: [msg("q", MIN, { text: "bunun ne mana ifade ettiğini bilmiyorum" })] });
  assert.deepEqual((await repliesReady([group()], w.ctx)).results.map((x) => x.status), ["none"]);
  await repliesReady([group()], w.ctx);
  assert.deepEqual([w.calls.length, w.queued.length, w.cards.length], [1, 0, 0]);
  const failing = world({ messages: [msg("q", MIN, { text: "di mana?", mana: { at: NOW - RETRY_MS, error: "overloaded", tries: 1 } })], answers: [{ error: "overloaded" }] });
  assert.deepEqual((await repliesReady([group()], failing.ctx)).results.map((x) => x.status), ["failed"]);
  assert.equal(failing.cards.length, 0, "a plain word that couldn't be judged isn't worth a card");
  const done = Array.from({ length: MAYBE_PER_HOUR }, (_, i) => msg(`n${i}`, 20 * MIN, { text: "di mana", mana: { at: NOW - 20 * MIN, none: true } }));
  const many = world({ messages: [...done, msg("m", MIN, { text: "di mana?" }), ] });
  await repliesReady([group()], many.ctx);
  assert.equal(many.calls.length, 0);
  const called = world({ messages: [...done, msg("m", MIN, { text: "@mana?" })], answers: [{ answer: '{"answer":"Yes"}' }] });
  await repliesReady([group()], called.ctx);
  assert.equal(called.queued.length, 1, "an @mana still gets through");
});

test("on Mana's own account: no prefix, a one-to-one chat needs no name, a group does", async () => {
  const dm = { name: "+60 12-345 6789", manaAnswers: true };
  assert.equal(callsMana({ text: "what's new?" }, dm, true), "sure");
  assert.equal(callsMana({ text: "what's new?" }, dm, false), "", "the owner's own chats never work that way");
  assert.equal(callsMana({ text: "what's new?" }, group(), true), "");
  assert.equal(callsMana({ text: "@You what's new?" }, group(), true), "sure", "a tapped mention of the account");
  assert.equal(callsMana({ text: "(reply to: You: Cuma.) and yearly?" }, group(), true), "maybe", "a reply to Mana's message");
  const w = world({ own: true, answers: [{ answer: '{"answer":"Friday."}' }], messages: [msg("mine", 3 * MIN, { out: true, sender: "", text: "Ask me, Mana, anytime" }), msg("q", MIN, { text: "@mana when?" })] });
  await repliesReady([group()], w.ctx);
  assert.deepEqual(w.queued.map((q) => [q.text, q.answers]), [["Friday.", "q"]], "and it never answers itself");
  assert.match(w.calls[0].prompt, /\] Mana: Ask me, Mana, anytime/);
  assert.match(w.calls[0].systemPrompt, /from your own account/);
});

test("on Mana's own account: its limits, per chat and in all of them", async () => {
  const done = (n, g) => Array.from({ length: n }, (_, i) => msg(`${g}${i}`, 20 * MIN, { group: g, mana: { at: NOW - 20 * MIN, draft: `${g}${i}` } }));
  const chat = world({ own: true, messages: [...done(OWN_PER_HOUR, G), msg("q", MIN, { text: "@mana hi" })] });
  assert.deepEqual((await repliesReady([group()], chat.ctx)).results.map((x) => x.status), ["limit"]);
  const all = world({ own: true, messages: [...done(OWN_TOTAL_PER_HOUR, "Others"), msg("q", MIN, { text: "@mana hi" })] });
  assert.deepEqual((await repliesReady([group()], all.ctx)).results.map((x) => x.status), ["limit"]);
});

test("the owner's account where Mana is: nothing drafted for an @mana, nor for what Mana's account wrote", async () => {
  const w = world({ messages: [msg("m", 10 * MIN, { text: "@mana when?" }), msg("x", 10 * MIN, { sender: "~ Mana", text: "Which one do you mean?" })], fromMana: (m) => writtenByMana(m, { phone: null }) });
  await repliesReady([group({ manaAnswers: false, manaHere: true, draftAnswers: true })], w.ctx);
  assert.deepEqual([w.calls.length, w.queued.length], [0, 0]);
});

test("which chats are new in Mana's WhatsApp, and which rows aren't chats with people", () => {
  const rows = ["Portal team", "+60 12-345 6789", "Family ❤️", "WhatsApp", "WhatsApp Business", "Meta AI", "+65 9000 0000 (You)", "", "Family ❤️"].map((name) => ({ name }));
  assert.deepEqual(newChats([{ name: "Portal team" }], rows), [
    { name: "+60 12-345 6789", sheetEnabled: false, phone: "+60123456789" }, { name: "Family ❤️", sheetEnabled: false },
  ]);
  assert.deepEqual(newChats([{ name: "+60123456789" }], [{ name: "+60 12-345 6789" }]), [], "the same number spaced another way");
  assert.equal(newChats(Array.from({ length: MAX_CHATS }, (_, i) => ({ name: `c${i}` })), [{ name: "one more" }]).length, 0);
  assert.deepEqual([ownEntry({ name: "A", draftAnswers: true, sheetEnabled: true }).manaAnswers, ownEntry({ name: "A", draftAnswers: true }).draftAnswers], [true, false]);
});

test("where Mana is itself, and what it wrote there", () => {
  const account = { chats: [{ name: "Portal team" }, { name: "Elif", phone: "+353871234567" }], phone: "+6590000000" };
  assert.equal(manaIsIn({ name: "Portal team" }, account), true);
  assert.equal(manaIsIn({ name: "Portal", title: "Portal team" }, account), true, "by WhatsApp's title");
  assert.equal(manaIsIn({ name: "Mana", phone: "+65 9000 0000" }, account), true, "the owner's chat with Mana");
  assert.equal(manaIsIn({ name: "Elif", phone: "+353871234567" }, account), false, "a person both talk to isn't a chat they share");
  assert.equal(manaIsIn({ name: "Elif" }, account), false);
  assert.equal(writtenByMana({ sender: "+65 9000 0000" }, account), true);
  assert.equal(writtenByMana({ sender: "Manager" }, account), false);
  assert.equal(manaHome("/x/whatsapp"), "/x/whatsapp-mana");
  assert.equal(ownerHome("/x/whatsapp-mana"), "/x/whatsapp");
  assert.deepEqual(readManaAccount("/nowhere"), { chats: [], phone: null });
});

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test("both watchers on one group: Mana's account answers in its own name, the owner's stays silent", async () => {
  const root = mkdtempSync(join(tmpdir(), "wa-two-"));
  const owner = join(root, "whatsapp");
  const mana = manaHome(owner);
  mkdirSync(owner);
  mkdirSync(mana);
  const T = Date.now();
  const rows = JSON.stringify({ [G]: [{ id: "q1", ts: T - MIN, sender: "Elif", text: "@mana when?", links: [], out: false, seenAt: T }] });
  for (const dir of [owner, mana]) {
    writeFileSync(join(dir, "groups.json"), JSON.stringify({ groups: [{ name: G, sheetEnabled: false, ...(dir === owner ? { manaAnswers: true } : {}) }] }));
    writeFileSync(join(dir, "fixture.json"), rows);
    writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, replies: { [G]: { mana: T - 600_000 } } }));
  }
  // The owner's env holds for both, but for its port.
  writeFileSync(join(owner, "env"), "WA_PORT=1\nWA_DRAFT_TTL_HOURS=3\n");
  const start = async (home, extra) => {
    const env = { ...process.env, WA_HOME: home, WA_CLAUDE_BIN: fakeClaude(home), FAKE_CLAUDE_MODE: "ok", FAKE_CLAUDE_ANSWER: '{"answer":"Friday."}', WA_WHISPER_BIN: join(home, "none"), WA_PORT: String(await freePort()), ...extra };
    const child = spawn(process.execPath, [fileURLToPath(new URL("../watcher.mjs", import.meta.url)), "--no-chrome"], { env, stdio: ["ignore", "pipe", "pipe"] });
    const w = { out: "", port: env.WA_PORT, child };
    child.stdout.on("data", (d) => { w.out += d; });
    child.stderr.on("data", (d) => { w.out += d; });
    w.exited = new Promise((r) => child.on("close", r));
    return w;
  };
  const both = await Promise.all([start(owner, {}), start(mana, { WA_ACCOUNT: "mana" })]);
  try {
    const [o, m] = both;
    for (let i = 0; i < 100 && !(m.out.includes("failed: no WhatsApp") && o.out.includes("poll (fixture)")); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(m.out, /Mana answers a message to it, 7 chars/, m.out);
    const sent = readFileSync(join(mana, "work", "sent.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(sent.map((l) => l.text), ["Friday."], "no \"Mana: \" from its own account");
    assert.match(m.out, /Mana's own WhatsApp: /, "Telegram says which account it's about");
    await new Promise((r) => setTimeout(r, 500));
    assert.doesNotMatch(o.out, /Mana answers/, "the owner's account leaves it to Mana's");
    const [os, ms] = await Promise.all(both.map((w) => fetch(`http://127.0.0.1:${w.port}/status`).then((r) => r.json())));
    assert.deepEqual([os.account, os.groups[G].manaHere, ms.account], ["owner", true, "mana"]);
  } finally {
    for (const w of both) w.child.kill("SIGTERM");
    await Promise.all(both.map((w) => w.exited));
    rmSync(root, { recursive: true, force: true });
  }
});
