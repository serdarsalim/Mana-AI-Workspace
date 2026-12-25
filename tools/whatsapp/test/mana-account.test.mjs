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
import { doneText, postBack } from "../lib/voice.mjs";
import { manaIsIn, newChats, ownEntry, readChats, readManaAccount, stateReader, writtenByMana, MAX_CHATS } from "../lib/mana-account.mjs";
import { manaHome, ownerHome } from "../lib/env.mjs";
import { callsMana, namesMana, repliesReady, CONTEXT_PER_HOUR, FOLLOW_MS, HOUR_MS, MAYBE_PER_HOUR, RETRY_MS } from "../lib/replies.mjs";
import { emptyState } from "../lib/state.mjs";
import { atMost } from "../lib/turns.mjs";

const G = "Portal team";
const NOW = Date.UTC(2026, 11, 23, 6, 0);
const MIN = 60_000;
const group = (extra = {}) => ({ name: G, jid: "120363041234567890@g.us", replies: "live", ...extra });
const msg = (id, agoMs, extra = {}) => ({ id, group: G, sender: "Elif", ts: NOW - agoMs, text: `text ${id}`, links: [], out: false, seenAt: NOW - agoMs, triagedAt: null, ...extra });

function world({ messages, answers = [], own = false, now = NOW, fromMana } = {}) {
  const state = emptyState();
  state.messages = messages;
  for (const name of new Set([G, ...messages.map((m) => m.group)])) state.replies[name] = { mana: NOW - HOUR_MS, ask: NOW - HOUR_MS };
  const calls = [];
  const judged = [];
  const queued = [];
  const cards = [];
  const ctx = {
    state, own, fromMana, cfg: { claudeBin: "claude", model: "m", capUsd: 0.25, names: ["Alex"] }, now: () => now,
    // The answers say what comes back for the message itself; judged first, one with an answer is for Mana.
    run: async (o) => {
      if (/"mine"/.test(o.prompt)) { judged.push(o); return answers[0]?.error ? answers.shift() : { answer: JSON.stringify({ mine: answers.length > 0 }), costUsd: 0.01, error: null }; }
      calls.push(o);
      return { answer: '{"answer":""}', costUsd: 0.01, error: null, ...answers.shift() };
    },
    sentIds: () => new Set(),
    answerMana: (o) => { queued.push(o); return { id: `d${queued.length}` }; },
    draftAnswer: (o) => { queued.push({ draft: true, ...o }); return { id: `a${queued.length}` }; },
    notices: { post: async (n) => { cards.push(n); } }, log: () => {}, save: () => {}, stopping: () => false,
  };
  return { ctx, calls, judged, queued, cards, state };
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
  assert.match(w.judged[0].prompt, /Decide whether a >> message talks to you/);
  assert.match(w.judged[0].prompt, /\n>> \[[^\]]+\] Elif: Mana, deadline ne zaman\?/);
  const sure = world({ messages: [msg("q", MIN, { text: "@mana deadline?" })], answers: [{ answer: '{"answer":"Cuma."}' }] });
  await repliesReady([group()], sure.ctx);
  assert.deepEqual([sure.judged.length, sure.calls.length], [0, 1], "an @mana is a call: nothing to judge");
});

test("plain Mana that isn't for Mana: silence, no card, asked once, and only so often an hour", async () => {
  const w = world({ messages: [msg("q", MIN, { text: "bunun ne mana ifade ettiğini bilmiyorum" })] });
  assert.deepEqual((await repliesReady([group()], w.ctx)).results.map((x) => x.status), ["none"]);
  await repliesReady([group()], w.ctx);
  assert.deepEqual([w.judged.length, w.calls.length, w.queued.length, w.cards.length], [1, 0, 0, 0]);
  const failing = world({ messages: [msg("q", MIN, { text: "di mana?", mana: { at: NOW - RETRY_MS, error: "overloaded", tries: 1 } })], answers: [{ error: "overloaded" }] });
  assert.deepEqual((await repliesReady([group()], failing.ctx)).results.map((x) => x.status), ["failed"]);
  assert.equal(failing.cards.length, 0, "a plain word that couldn't be judged isn't worth a card");
  const done = Array.from({ length: MAYBE_PER_HOUR }, (_, i) => msg(`n${i}`, 20 * MIN, { text: "di mana", mana: { at: NOW - 20 * MIN, none: true } }));
  const many = world({ messages: [...done, msg("m", MIN, { text: "di mana?" }), ] });
  await repliesReady([group()], many.ctx);
  assert.equal(many.judged.length, 0);
  const called = world({ messages: [...done, msg("m", MIN, { text: "@mana?" })], answers: [{ answer: '{"answer":"Yes"}' }] });
  await repliesReady([group()], called.ctx);
  assert.equal(called.queued.length, 1, "an @mana still gets through");
});

test("on Mana's own account: no prefix, a one-to-one chat needs no name, a group does", async () => {
  const dm = { name: "+60 12-345 6789", replies: "live" };
  assert.equal(callsMana({ text: "what's new?" }, dm, true), "sure");
  assert.equal(callsMana({ text: "what's new?" }, dm, false), "", "the owner's own chats never work that way");
  assert.equal(callsMana({ text: "what's new?" }, group(), true), "context", "judged by the conversation");
  assert.equal(callsMana({ text: "👍" }, group(), true), "", "nothing to judge in an emoji");
  assert.equal(callsMana({ text: "@You what's new?" }, group(), true), "sure", "a tapped mention of the account");
  assert.equal(callsMana({ text: "(reply to: You: Cuma.) and yearly?" }, group(), true), "maybe", "a reply to Mana's message");
  const w = world({ own: true, answers: [{ answer: '{"answer":"Friday."}' }], messages: [msg("mine", 3 * MIN, { out: true, sender: "", text: "Ask me, Mana, anytime" }), msg("q", MIN, { text: "@mana when?" })] });
  await repliesReady([group()], w.ctx);
  assert.deepEqual(w.queued.map((q) => [q.text, q.answers]), [["Friday.", "q"]], "and it never answers itself");
  assert.match(w.calls[0].prompt, /\] Mana: Ask me, Mana, anytime/);
  assert.match(w.calls[0].systemPrompt, /from your own account/);
});

test("a group Mana's account is in: a message without its name is judged with the thread, and answered when it's for Mana", async () => {
  const messages = [msg("a", 3 * MIN, { text: "Mana, are you there?", mana: { at: NOW - 3 * MIN, draft: "d0" } }), msg("b", 2 * MIN, { out: true, sender: "", text: "I'm here." }), msg("q", MIN, { text: "Stay where you are, ok?" })];
  const w = world({ own: true, messages, answers: [{ answer: '{"answer":"Ok."}' }] });
  await repliesReady([group()], w.ctx);
  assert.deepEqual(w.queued.map((q) => [q.text, q.answers]), [["Ok.", "q"]]);
  assert.match(w.judged[0].prompt, /Decide whether a >> message talks to you\. Nobody has to write your name/);
  const talk = world({ own: true, messages: [msg("x", MIN, { text: "Elif, did you send the file?" })] });
  assert.deepEqual((await repliesReady([group()], talk.ctx)).results.map((r) => r.status), ["none"]);
  assert.deepEqual([talk.state.messages[0].mana.context, talk.queued.length, talk.cards.length], [true, 0, 0]);
  await repliesReady([group()], talk.ctx);
  assert.equal(talk.judged.length, 1, "judged once");
});

test("ordinary talk has a limit of its own: past it a message is let go, and Mana's name still gets through", async () => {
  const done = Array.from({ length: CONTEXT_PER_HOUR }, (_, i) => msg(`n${i}`, 20 * MIN, { mana: { at: NOW - 20 * MIN - i, none: true, context: true } }));
  const talk = world({ own: true, messages: [...done, msg("m", MIN, { text: "see you tomorrow" })] });
  await repliesReady([group()], talk.ctx);
  assert.equal(talk.judged.length, 0);
  const named = world({ own: true, messages: [...done, msg("m", MIN, { text: "Mana, when?" })], answers: [{ answer: '{"answer":"Friday."}' }] });
  await repliesReady([group()], named.ctx);
  assert.equal(named.queued.length, 1);
});

test("in the owner's chats a message without the name is for Mana only soon after Mana spoke", async () => {
  const said = (agoMs) => msg("b", agoMs, { out: true, sender: "", text: "Mana: Cuma." });
  const soon = world({ messages: [said(2 * MIN), msg("q", MIN, { text: "peki saat kaçta?" })], answers: [{ answer: '{"answer":"Beşte."}' }] });
  await repliesReady([group()], soon.ctx);
  assert.deepEqual(soon.queued.map((q) => q.text), ["Mana: Beşte."]);
  const mine = world({ messages: [said(2 * MIN), msg("q", MIN, { out: true, sender: "", text: "peki saat kaçta?" })], answers: [{ answer: '{"answer":"Beşte."}' }] });
  await repliesReady([group()], mine.ctx);
  assert.equal(mine.queued.length, 1, "the owner goes on with Mana too");
  for (const messages of [[said(FOLLOW_MS + 2 * MIN), msg("q", MIN, { text: "peki saat kaçta?" })], [msg("q", MIN, { text: "peki saat kaçta?" })]]) {
    const w = world({ messages });
    await repliesReady([group()], w.ctx);
    assert.equal(w.judged.length + w.calls.length, 0);
  }
});

test("on Mana's own account: answered however often it answered in the last hour, here or elsewhere", async () => {
  const done = (g) => Array.from({ length: 200 }, (_, i) => msg(`${g}${i}`, 20 * MIN, { group: g, mana: { at: NOW - 20 * MIN, draft: `${g}${i}` } }));
  const w = world({ own: true, messages: [...done(G), ...done("Others"), msg("q", MIN, { text: "@mana hi" })], answers: [{ answer: '{"answer":"Hi."}' }] });
  assert.deepEqual((await repliesReady([group()], w.ctx)).results.map((x) => x.status), ["sent"]);
});

test("the owner's account where Mana is: nothing drafted for an @mana, nor for what Mana's account wrote", async () => {
  const w = world({ messages: [msg("m", 10 * MIN, { text: "@mana when?" }), msg("x", 10 * MIN, { sender: "~ Mana", text: "Which one do you mean?" })], fromMana: (m) => writtenByMana(m, { phone: null }) });
  await repliesReady([group({ manaHere: true })], w.ctx);
  assert.deepEqual([w.judged.length + w.calls.length, w.queued.length], [0, 0]);
});

test("which chats are new in Mana's WhatsApp, and which rows aren't chats with people", () => {
  const rows = ["Portal team", "+60 12-345 6789", "Family ❤️", "WhatsApp", "WhatsApp Business", "Meta AI", "+65 9000 0000 (You)", "", "Family ❤️"].map((name) => ({ name }));
  assert.deepEqual(newChats([{ name: "Portal team" }], rows), [
    { name: "+60 12-345 6789", phone: "+60123456789" }, { name: "Family ❤️" },
  ]);
  assert.deepEqual(newChats([{ name: "+60123456789" }], [{ name: "+60 12-345 6789" }]), [], "the same number spaced another way");
  assert.equal(newChats(Array.from({ length: MAX_CHATS }, (_, i) => ({ name: `c${i}` })), [{ name: "one more" }]).length, 0);
  assert.deepEqual(ownEntry({ name: "A", draftAnswers: true, sheetEnabled: true, context: "Be brief", access: "open" }), { name: "A", context: "Be brief", access: "open", replies: "live", voice: "me" });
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
  assert.deepEqual(readManaAccount("/nowhere"), { chats: [], phone: null, port: 8847 });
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
    writeFileSync(join(dir, "groups.json"), JSON.stringify({ groups: [{ name: G, ...(dir === owner ? { replies: "live" } : { access: "open" }) }] }));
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
    assert.match(m.out, /Mana answers, 7 chars/, m.out);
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

test("an agent's draft on Mana's own account: it waits for the owner like any draft, and Telegram says whose account it waits on", async () => {
  const root = mkdtempSync(join(tmpdir(), "wa-own-draft-"));
  const mana = manaHome(join(root, "whatsapp"));
  mkdirSync(join(root, "whatsapp"));
  mkdirSync(mana);
  const SECRET = "e2e-cockpit-secret-0123456789";
  const port = await freePort();
  writeFileSync(join(mana, "groups.json"), JSON.stringify({ groups: [{ name: G, access: "open" }] }));
  writeFileSync(join(mana, "state.json"), JSON.stringify({ version: 1, messages: [] }));
  writeFileSync(join(mana, "SNAPSHOT.json"), JSON.stringify({ pulledAt: new Date().toISOString() }));
  // Dev's copy (WA_SNAPSHOT): a send happens in the copy only and Telegram goes to the log, so the whole way is seen.
  const env = { ...process.env, WA_ACCOUNT: "mana", WA_SNAPSHOT: "1", WA_HOME: mana, WA_PORT: String(port), WA_COCKPIT_SECRET: SECRET, WA_CLAUDE_BIN: fakeClaude(mana), WA_WHISPER_BIN: join(mana, "none") };
  const child = spawn(process.execPath, [fileURLToPath(new URL("../watcher.mjs", import.meta.url))], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", r));
  const waitFor = async (re) => {
    for (let i = 0; i < 100 && !re.test(out); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, re);
  };
  const post = (path, body, headers = {}) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    await waitFor(/http: listening on/);
    // As Mana's whatsapp_draft tool queues it: no cockpit secret, so nothing lets it go by itself.
    const q = await post("/drafts", { chat: G, text: "Looking into it.", from: "mcp:claude-code" });
    assert.deepEqual([q.status, q.json.draft.status, q.json.draft.from], [201, "pending", "mcp:claude-code"]);
    await waitFor(/telegram \(dev, not sent\): Mana's own WhatsApp: Draft ready to review in \*Portal team\*\./);
    assert.doesNotMatch(out, /send \S+ → "Portal team"/, "nothing goes out before he approves it");
    assert.equal((await post("/drafts", { chat: "Not Mana's chat", text: "x", from: "mcp:claude-code" })).status, 403);
    // His yes, through the cockpit's door.
    const yes = await post(`/drafts/${q.json.draft.id}/approve`, {}, { "x-mana-secret": SECRET, "x-mana-user": "alex@example.com" });
    assert.deepEqual([yes.status, yes.json.draft.by], [200, "cockpit:alex@example.com"]);
    await waitFor(/sent in dev's copy only, nothing reached WhatsApp/);
    await waitFor(/message 1 rewritten: Mana's own WhatsApp: \*Portal team\*: ✓ Sent/);
  } finally {
    child.kill("SIGTERM");
    await exited;
    rmSync(root, { recursive: true, force: true });
  }
});

test("a transcript Mana posted: read as what the note's sender said, never as Mana's words", async () => {
  const messages = [
    msg("v", 3 * MIN, { voice: { status: "done" }, text: doneText("The demo is on Friday") }), msg("t", 2 * MIN, { out: true, sender: "", text: "(reply to: Elif Voice message) The demo is on Friday" }), msg("q", MIN, { text: "Mana, when is it?" })];
  const w = world({ own: true, messages, answers: [{ answer: '{"answer":"Friday."}' }] });
  await repliesReady([group()], w.ctx);
  assert.equal(w.queued.length, 1);
  assert.equal(w.calls[0].prompt.match(/The demo is on Friday/g).length, 1);
  assert.match(w.calls[0].prompt, /Elif: \[voice, transcribed\] The demo is on Friday/);
});

test("Mana's watcher takes a transcript from the owner's: only for a note it has itself, in a group whose notes everyone may read", async () => {
  const root = mkdtempSync(join(tmpdir(), "wa-hand-"));
  const owner = join(root, "whatsapp");
  const mana = manaHome(owner);
  mkdirSync(owner);
  mkdirSync(mana);
  const SECRET = "e2e-cockpit-secret-0123456789";
  const PRIVATE = "Family";
  const HELD = "Book club";
  const IGNORED = "Old team";
  const T = Date.now();
  const idOf = (name, who) => `${who}_1203630${name.length}@g.us_${name.replace(/ /g, "-").toUpperCase()}1_353870000001@c.us`;
  const voiceIn = (name, who) => ({ id: idOf(name, who), group: name, ts: T - MIN, seenAt: T - MIN, sender: "Elif", text: "[voice note]", links: [], out: false, triagedAt: T, voice: { status: "done" } });
  const FAKE = "Portal  team"; // somebody else's group under his group's title: his account never read a message of it
  const write = (dir, who, entry) => {
    const names = [G, PRIVATE, HELD, IGNORED, ...(who === "false" ? [FAKE] : [])];
    writeFileSync(join(dir, "groups.json"), JSON.stringify({ groups: names.map((name) => ({ name, ...entry(name) })) }));
    writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, messages: names.map((name) => voiceIn(name, who)) }));
    writeFileSync(join(dir, "fixture.json"), "{}");
  };
  write(owner, "true", (name) => ({ voice: name === PRIVATE ? "me" : "everyone" }));
  write(mana, "false", (name) => (name === HELD ? {} : { access: name === IGNORED ? "ignored" : "open" }));
  const port = await freePort();
  writeFileSync(join(mana, "env"), `WA_PORT=${port}\n`);
  writeFileSync(join(owner, "env"), `WA_COCKPIT_SECRET=${SECRET}\n`);
  assert.equal(readManaAccount(owner).port, port, "where the owner's watcher finds it");
  const env = { ...process.env, WA_ACCOUNT: "mana", WA_HOME: mana, WA_CLAUDE_BIN: fakeClaude(mana), FAKE_CLAUDE_MODE: "ok", FAKE_CLAUDE_ANSWER: "{}", WA_WHISPER_BIN: join(mana, "none") };
  const child = spawn(process.execPath, [fileURLToPath(new URL("../watcher.mjs", import.meta.url)), "--no-chrome"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", r));
  const hand = (chat, o = {}) => postBack({ port, chat, note: { id: idOf(chat, "true"), group: chat }, text: "The demo is on Friday", secret: SECRET, ...o });
  try {
    for (let i = 0; i < 100 && !out.includes("poll (fixture)"); i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual((({ ok, status, draft }) => [ok, status, draft])(await hand(G)), [true, 201, "approved"], out);
    assert.equal((await hand(HELD)).draft, "approved", "also where Mana's answers wait for the owner: everyone reads the notes there on his word");
    for (const [why, r, code] of [
      ["no secret", await hand(G, { secret: "" }), 403],
      ["a note Mana hasn't read", await hand(G, { note: { id: "true_1203630@g.us_OTHER_1@c.us", group: G } }), 409],
      ["a chat whose notes are only his", await hand(PRIVATE), 403],
      ["a group Mana ignores", await hand(IGNORED), 403],
      ["another group with that title", await hand(FAKE), 403],
      ["a chat Mana isn't in", await hand("Nowhere"), 403],
    ]) assert.deepEqual([r.ok, r.status], [false, code], `${why}: ${r.error}`);
    const lines = () => { try { return readFileSync(join(mana, "work", "sent.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
    for (let i = 0; i < 100 && lines().length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(lines().map((l) => [l.chat, l.text, l.kind, l.replyTo, l.error]), [G, HELD].map((name) => [name, "The demo is on Friday", "transcript", idOf(name, "false"), "no WhatsApp in fixture mode"]), "one each, as a reply to the note under its id here");
    const { messages } = JSON.parse(readFileSync(join(mana, "state.json"), "utf8"));
    assert.deepEqual(messages.map((m) => [m.group, m.text]), [[G, doneText("The demo is on Friday")], [PRIVATE, "[voice note]"], [HELD, doneText("The demo is on Friday")], [IGNORED, "[voice note]"], [FAKE, "[voice note]"]]);
    assert.doesNotMatch(out, /demo/, "the log has no transcript");
  } finally {
    child.kill("SIGTERM");
    await exited;
    rmSync(root, { recursive: true, force: true });
  }
});

test("the other account's files: read as they are now, never written, and nothing when they aren't there", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-other-"));
  try {
    const read = stateReader(dir);
    assert.deepEqual([read(), readChats(dir)], [{}, []]);
    writeFileSync(join(dir, "groups.json"), JSON.stringify({ groups: [{ name: G, manaAnswers: true }, { nope: 1 }] }));
    assert.deepEqual(readChats(dir).map((c) => [c.name, c.replies]), [[G, "live"]], "an older entry in today's shape");
    writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, messages: [{ id: "a", group: G, text: "hi", ts: 1, seenAt: 1, sender: "Dana", links: [], out: false }] }));
    assert.deepEqual(read().messages.map((m) => m.id), ["a"]);
    writeFileSync(join(dir, "state.json"), "{ half");
    assert.deepEqual(read().messages.map((m) => m.id), ["a"], "one being written: as it was");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("at most so many answers at a time, the rest in the order they came, a failed one making room too", async () => {
  const run = atMost(2);
  const order = [];
  const open = [];
  const job = (n) => run(() => { order.push(n); return new Promise((ok, no) => open.push(n === 1 ? () => no(new Error("no")) : () => ok(n))); }).catch((e) => e.message);
  const all = [1, 2, 3, 4].map(job);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, [1, 2]);
  open[0]();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, [1, 2, 3]);
  open[1]();
  open[2]();
  await new Promise((r) => setImmediate(r));
  open[3]();
  assert.deepEqual(await Promise.all(all), ["no", 2, 3, 4]);
});
