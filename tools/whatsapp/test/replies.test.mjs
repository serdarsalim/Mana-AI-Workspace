// lib/replies.mjs: a chat's Replies. Who asks Alex something, who wrote @mana, when a batch is due, the hourly
// limit, and that a draft answer only ever waits for Alex. Claude and the draft queue are fakes.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mentionsMana, isManaText, looksLikeQuestion, namesOwner, asksOwner, noteReplies, repliesReady, cleanAnswer,
  MANA_SYSTEM, ASK_SYSTEM, MANA_MAX_AGE_MS, ASK_SETTLE_MS, ASK_GAP_MS, RETRY_MS, HOUR_MS, ROOM_TRIES,
  languageOf, ownersIds, roomThread, sendsItself, callsMana,
} from "../lib/replies.mjs";
import { emptyState } from "../lib/state.mjs";

const G = "Teklif Portali";
const NOW = Date.UTC(2026, 11, 9, 6, 0);
const SEC = 1000;
const MIN = 60_000;
const GROUP_JID = "120363041234567890@g.us";
const chat = (extra = {}) => ({ name: G, jid: GROUP_JID, project: "Portal", context: "Prices: the Pro plan is 40 EUR a month.", ...extra });
const msg = (id, agoMs, extra = {}) => ({ id, group: G, sender: "Elif", ts: NOW - agoMs, text: `text ${id}`, links: [], out: false, seenAt: NOW - agoMs, triagedAt: null, ...extra });

// A state with the chat's switches on since an hour ago, and a ctx whose Claude answers with `answers` in turn.
// room: what the cockpit answers, in turn: a result, or an error to throw. Without it every answer comes from the thread.
function world({ messages = [], answers = [], room = null, since = NOW - HOUR_MS, sentIds = [], queue = {} } = {}) {
  const state = emptyState();
  state.messages = messages;
  state.replies[G] = { mana: since, ask: since };
  const calls = [];
  const asked = [];
  const queued = [];
  const lines = [];
  const cards = [];
  const ctx = {
    state,
    cfg: { claudeBin: "claude", model: "m", capUsd: 0.25, names: ["Alex"] },
    now: () => NOW,
    run: async (o) => {
      calls.push(o);
      const a = answers.shift() ?? { answer: "{}" };
      return { answer: "", costUsd: 0.01, error: null, ...a };
    },
    ...(room ? { room: async (g, o) => {
      asked.push({ chat: g.name, ...structuredClone(o) });
      const r = room.shift() ?? { answer: "ok" };
      if (r instanceof Error) throw r;
      return { did: [], costUsd: 0.05, ...r };
    } } : {}),
    sentIds: () => new Set(sentIds),
    answerMana: (o) => { queued.push({ kind: "mana", ...o }); return queue.mana ?? { id: `d${queued.length}` }; },
    draftAnswer: (o) => { queued.push({ kind: "ask", ...o }); return queue.ask ?? { id: `d${queued.length}` }; },
    // Mana's Notifications (lib/notices.mjs): a batch given up on is a card.
    notices: { post: async (n) => { cards.push(n); }, clear: async () => {} },
    log: (l) => lines.push(l),
    save: () => {},
    stopping: () => false,
  };
  return { state, ctx, calls, asked, queued, lines, cards };
}

test("@mana: its own word in the message's own text, any case; never in a quote, never inside another word", () => {
  for (const t of ["@mana", "@Mana what's the price?", "hey @MANA?", "(@mana) price", "@mana, ne zaman?", "@mana: and the deadline", "Selam @Mana nasılsın"]) assert.equal(mentionsMana(t), true, t);
  for (const t of ["@manager please", "x@mana", "mana what's up", "write to a@mana.io", "(reply to: Elif: @mana hi) thanks", ""]) assert.equal(mentionsMana(t), false, t);
  assert.equal(mentionsMana("(reply to: Mana: 40 EUR) @mana and yearly?"), true, "a reply to Mana's answer that asks again");
});

test("Mana's own words start \"Mana:\", and are never answered", () => {
  for (const t of ["Mana: 40 EUR a month", "*Mana*: hi", " mana : x", "(reply to: Elif: ok) Mana: done"]) assert.equal(isManaText(t), true, t);
  for (const t of ["Manager: x", "Hi Mana: x", "Ask @mana: x"]) assert.equal(isManaText(t), false, t);
});

test("a question, in Turkish, English or German, and what isn't one", () => {
  const yes = ["Yarın gelir misin", "Bu tamam mı", "Neden çalışmıyor", "Ne zaman biter", "Kaç tane kaldı", "Onay gitti mi acaba", "Hi Alex, could you send it", "Can you check the server", "When is the demo", "Kannst du das prüfen", "Wann ist das fertig", "ok?"];
  const no = ["Teşekkürler", "Will do", "Thanks Alex", "ok", "Tamamdır, mail attım", "Danke dir"];
  for (const t of yes) assert.equal(looksLikeQuestion(t), true, t);
  for (const t of no) assert.equal(looksLikeQuestion(t), false, t);
});

test("who asks Alex: in a contact chat any question; in a group also a message naming him or answering his", () => {
  const contact = { name: "Elif", phone: "+60 12-345 6789" };
  assert.equal(asksOwner({ text: "Saat kaçta?" }, contact), true);
  assert.equal(asksOwner({ text: "Thanks Alex" }, contact), false, "naming him in his own chat asks nothing");
  const group = chat();
  for (const text of ["Alex the server is down", "Alex'a sordum", "@You check this", "(reply to: You: deploy edildi) tamamdır", "Elif, how is it?"]) assert.equal(asksOwner({ text }, group), true, text);
  for (const text of ["ok", "Elif teşekkürler", "(reply to: Murat: deploy) tamamdır", "Alexcım"]) assert.equal(asksOwner({ text }, group), false, text);
  assert.equal(namesOwner("Morgan bey bakar mısınız", ["Alex", "Morgan"]), true, "WA_MY_NAMES adds names");
  assert.equal(asksOwner({ text: "Murat bakabilir" }, { name: "No id yet" }), false, "a chat Mana can't tell is taken for a group");
});

test("since when: his own calls from when a chat is watched, others' from Suggest or Live on, again after a Resume", () => {
  const s = emptyState();
  assert.equal(noteReplies(s, [{ name: G, replies: "off" }, { name: "Shared", replies: "suggest", manaHere: true }, { name: "Not hers", replies: "live", manaHere: true, manaAccess: "ignored" }], NOW), true);
  assert.deepEqual(s.replies, { [G]: { mana: NOW }, Shared: { ask: NOW }, "Not hers": { mana: NOW, ask: NOW } });
  noteReplies(s, [{ name: G, replies: "live" }], NOW + 1);
  assert.deepEqual(s.replies, { [G]: { mana: NOW, ask: NOW + 1 } });
  assert.equal(noteReplies(s, [{ name: G, replies: "suggest" }], NOW + 2), false, "nothing changed");
  noteReplies(s, [{ name: G, replies: "live" }], NOW + 3, [G]);
  assert.deepEqual(s.replies, { [G]: { mana: NOW + 3, ask: NOW + 3 } }, "resumed: only what comes after counts");
  noteReplies(s, [{ name: G, replies: "off" }], NOW + 4);
  assert.deepEqual(s.replies, { [G]: { mana: NOW + 3 } });
  noteReplies(s, [], NOW + 5);
  assert.deepEqual(s.replies, {});
});

test("@mana: answered on the first pass, from the knowledge base and the thread, with no tools, and starts \"Mana: \"", async () => {
  const w = world({
    messages: [msg("q0", 5 * MIN, { text: "Merhaba" }), msg("q1", 0, { text: "@mana Pro paket ne kadar?" })],
    answers: [{ answer: 'Sure:\n{"answer": "Mana: Pro paket ayda 40 EUR."}', costUsd: 0.021 }],
  });
  const r = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual(r.results.map((x) => [x.kind, x.status, x.ids]), [["mana", "sent", ["q1"]]]);
  assert.equal(r.nextAt, Infinity);
  assert.deepEqual(w.queued.map((q) => [q.kind, q.text, q.answers]), [["mana", "Mana: Pro paket ayda 40 EUR.", "q1"]]);
  const call = w.calls[0];
  assert.deepEqual([call.mcpConfig, call.capUsd, call.systemPrompt], ["", 0.25, MANA_SYSTEM], "no tools, the reply cap");
  assert.match(call.prompt, /Prices: the Pro plan is 40 EUR a month\./);
  assert.match(call.prompt, /\n>> \[2026-12-09 \d\d:\d\d UTC\+08:00\] Elif: @mana Pro paket ne kadar\?/);
  assert.match(call.prompt, /\n\[2026-12-09 \d\d:\d\d UTC\+08:00\] Elif: Merhaba/);
  assert.deepEqual(w.state.messages[1].mana, { at: NOW, draft: "d1", costUsd: 0.021 });
  assert.equal(w.state.messages[0].mana, undefined);
  const again = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual([again.results, w.calls.length], [[], 1], "answered once");
});

test("@mana: a fresh mention goes ahead while an earlier failed call waits for its retry", async () => {
  const failedAt = NOW - 4 * SEC;
  const w = world({
    messages: [
      msg("retry", 5 * SEC, { text: "@mana hi", mana: { at: failedAt, error: "overloaded", tries: 1 } }),
      msg("fresh", 0, { text: "@mana another question" }),
    ],
    answers: [{ answer: '{"answer":"Fresh answer"}' }, { answer: '{"answer":"Retried answer"}' }],
  });
  const r = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual(r.results.map((x) => x.ids), [["fresh"]]);
  assert.equal(r.nextAt, failedAt + RETRY_MS);
  assert.equal(w.state.messages[0].mana.tries, 1);

  w.ctx.now = () => r.nextAt;
  const retried = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual(retried.results.map((x) => x.ids), [["retry"]]);
  assert.deepEqual(w.queued.map((q) => q.answers), ["fresh", "retry"]);
});

test("@mana: a fresh mention keeps its own retry when an earlier retry is already due", async () => {
  const w = world({
    messages: [
      msg("retry", MIN, { text: "@mana hi", mana: { at: NOW - RETRY_MS, error: "overloaded", tries: 1 } }),
      msg("fresh", 0, { text: "@mana another question" }),
    ],
    answers: [{ error: "overloaded" }, { error: "overloaded" }],
  });
  const r = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual(r.results.map((x) => [x.ids, x.status]), [[["fresh"], "retry"], [["retry"], "failed"]]);
  assert.equal(r.nextAt, NOW + RETRY_MS);
  assert.equal(w.state.messages[1].mana.tries, 1);
});

test("@mana: never Mana's own message, nor a send for someone else; Alex's own @mana is answered", async () => {
  const w = world({
    messages: [
      msg("own-answer", 2 * MIN, { out: true, text: "Mana: ask @mana anytime" }),
      msg("agent-sent", 90 * SEC, { out: true, text: "From the agent: try @mana" }),
      msg("own", 60 * SEC, { out: true, sender: "", text: "@mana Pro paketin fiyatı?" }),
    ],
    sentIds: ["agent-sent"],
    answers: [{ answer: '{"answer":"40 EUR"}' }],
  });
  const r = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual(r.results.map((x) => x.ids), [["own"]]);
  assert.match(w.calls[0].prompt, /\] Mana: Mana: ask @mana anytime/, "Claude reads Mana's own answer as Mana's");
});

test("@mana: answered however often Mana answered here in the last hour, whoever asks", async () => {
  const done = Array.from({ length: 200 }, (_, i) => msg(`a${i}`, 20 * MIN, { text: "@mana x", mana: { at: NOW - 20 * MIN, draft: `old${i}` } }));
  for (const who of [{}, { out: true, sender: "" }]) {
    const w = world({ messages: [...done, msg("q", 30 * SEC, { text: "@mana one more", ...who })], answers: [{ answer: '{"answer":"ok"}' }] });
    assert.deepEqual((await repliesReady([chat({ replies: "live" })], w.ctx)).results.map((x) => x.status), ["sent"]);
  }
});

test("@mana: a failed call is tried once more, then given up with the reason; an empty answer sends nothing", async () => {
  const w = world({ messages: [msg("q", 30 * SEC, { text: "@mana hi" })], answers: [{ error: "claude failed: overloaded", costUsd: 0 }, { error: "claude failed: overloaded" }] });
  let r = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual([r.results[0].status, r.nextAt], ["retry", NOW + RETRY_MS]);
  w.ctx.now = () => NOW + RETRY_MS;
  r = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.equal(r.results[0].status, "failed");
  assert.deepEqual(w.state.messages[0].mana, { at: NOW + RETRY_MS, error: "claude failed: overloaded", tries: 2, final: true, costUsd: 0.01 });
  assert.equal(w.queued.length, 0);
  // Given up: one card in Mana's Notifications, opening the chat; the try before it made none.
  assert.equal(w.cards.length, 1);
  assert.deepEqual({ ...w.cards[0], key: w.cards[0].key.replace(/[0-9a-f]{12}$/, "<tag>") }, { key: "reply:<tag>", title: `Mana couldn't answer @mana in ${G}: Claude said: overloaded.`, chat: G });
  const q = world({ messages: [msg("q", 30 * SEC, { text: "@mana hi" })], answers: [{ answer: '{"answer":"Yes"}' }], queue: { mana: { error: "the chat was paused" } } });
  await repliesReady([chat({ replies: "live" })], q.ctx);
  assert.deepEqual(q.cards.map((c) => c.title), [`Mana couldn't answer @mana in ${G}: Mana couldn't queue its answer.`]);

  const e = world({ messages: [msg("q", 30 * SEC, { text: "@mana 👍" })], answers: [{ answer: '{"answer":""}' }] });
  assert.deepEqual((await repliesReady([chat({ replies: "live" })], e.ctx)).results.map((x) => x.status), ["none"]);
  assert.equal(e.queued.length, 0);
  assert.equal(e.state.messages[0].mana.none, true);
});

test("@mana: only what came after the switch, not history or a pause, not too old, not in a paused chat", async () => {
  const w = world({
    since: NOW - 10 * MIN,
    messages: [
      msg("before", 20 * MIN, { text: "@mana early", seenAt: NOW - 11 * MIN }),
      msg("history", 60 * SEC, { text: "@mana old", history: true, triagedAt: NOW }),
      msg("paused", 60 * SEC, { text: "@mana paused", paused: true, triagedAt: NOW }),
      msg("late", MANA_MAX_AGE_MS + MIN, { text: "@mana catch-up", seenAt: NOW - 60 * SEC }),
      msg("voice", 60 * SEC, { text: "[voice note, transcribing]", voice: { status: "pending" } }),
      msg("unheard", 60 * SEC, { text: "[voice note, not transcribed: Mana was off]", voice: { status: "failed" } }),
    ],
  });
  assert.deepEqual((await repliesReady([chat({ replies: "live" })], w.ctx)).results, []);
  const p = world({ messages: [msg("q", 60 * SEC, { text: "@mana hi" })] });
  assert.deepEqual((await repliesReady([chat({ replies: "live", paused: true })], p.ctx)).results, []);
});

test("a voice note is answered like a typed message once it's text: Claude judges whether it talks to Mana", async () => {
  const heard = (words) => ({ text: `[voice, transcribed] ${words}`, voice: { status: "done", seconds: 20 } });
  // Its name as speech recognition writes it, in a chat on Suggest: the answer waits for Alex.
  const w = world({ messages: [msg("v", 2 * MIN, heard("Mâna, bunu nasıl bağlayacağım?"))], answers: [{ answer: '{"mine":true}' }, { answer: '{"needs":false,"language":"tr","answer":"Önce hesabı açın."}' }] });
  assert.deepEqual((await repliesReady([chat({ replies: "suggest" })], w.ctx)).results.map((x) => [x.kind, x.status, x.ids]), [["mana", "drafted", ["v"]]]);
  assert.match(w.calls[0].prompt, />> \[[^\]]+\] Elif: \[voice, transcribed\] Mâna, bunu/);
  assert.match(w.calls[0].prompt, /"Mana" may be misheard too, as "Mâna"/);
  // No name in it, but Mana spoke a few minutes before.
  const near = world({ messages: [msg("m", 7 * MIN, { out: true, text: "Mana: Sağ kolunuz yeter." }), msg("v", 2 * MIN, heard("Peki ne yapmam lazım"))], answers: [{ answer: '{"mine":false}' }] });
  await repliesReady([chat({ replies: "suggest" })], near.ctx);
  assert.equal(near.calls.length, 1, "judged from the conversation");
  // Nobody spoke to Mana and nothing is asked: the mark its text starts with is no word of the message.
  const quiet = world({ messages: [msg("v", 5 * MIN, heard("Ben çıktım, görüşürüz"))] });
  assert.deepEqual([(await repliesReady([chat({ replies: "suggest" })], quiet.ctx)).results, quiet.calls.length], [[], 0]);
  assert.equal(callsMana({ text: "[voice, transcribed] ", voice: { status: "done" } }, chat(), true), "", "an empty one calls nobody");
  // A question to Alex, spoken.
  const q = world({ messages: [msg("v", 3 * MIN, heard("Can you check the portal"))], answers: [{ answer: '{"reply":"On it.","to":"Elif","reason":"asks Alex"}' }] });
  assert.deepEqual((await repliesReady([chat({ replies: "suggest" })], q.ctx)).results.map((x) => [x.kind, x.status]), [["ask", "drafted"]]);
});

test("a question to Alex gets a draft that waits for him: never Mana's own send", async () => {
  const w = world({
    messages: [msg("q0", 10 * MIN, { sender: "Murat", text: "Deploy bitti" }), msg("q1", 3 * MIN, { text: "Alex, portal yarın açılır mı?" })],
    answers: [{ answer: '{"reply":"Evet, yarın sabah açıyoruz.","to":"Elif","reason":"asks Alex about the launch"}', costUsd: 0.03 }],
  });
  const r = await repliesReady([chat({ replies: "suggest" })], w.ctx);
  assert.deepEqual(r.results.map((x) => [x.kind, x.status, x.ids]), [["ask", "drafted", ["q1"]]]);
  assert.deepEqual(w.queued.map((q) => [q.kind, q.text, q.answers]), [["ask", "Evet, yarın sabah açıyoruz.", "q1"]], "draftAnswer, never answerMana");
  assert.equal(w.calls[0].systemPrompt, ASK_SYSTEM);
  assert.match(w.calls[0].prompt, /"Alex \(me\)" is Alex/);
  assert.match(w.calls[0].prompt, /\n>> \[[^\]]+\] Elif: Alex, portal yarın açılır mı\?/);
  assert.deepEqual(w.state.messages[1].ask, { at: NOW, draft: "d1", costUsd: 0.03 });
});

test("a question: waits for 2 quiet minutes and 10 minutes after the chat's last call; Alex's own answer ends it", async () => {
  const fresh = world({ messages: [msg("q", 60 * SEC, { text: "Can you check?" })] });
  assert.equal((await repliesReady([chat({ replies: "suggest" })], fresh.ctx)).nextAt, NOW - 60 * SEC + ASK_SETTLE_MS);
  const gap = world({ messages: [msg("old", 20 * MIN, { text: "Where?", ask: { at: NOW - 5 * MIN, none: true } }), msg("q", 3 * MIN, { text: "Can you check?" })] });
  assert.equal((await repliesReady([chat({ replies: "suggest" })], gap.ctx)).nextAt, NOW - 5 * MIN + ASK_GAP_MS);
  const answered = world({ messages: [msg("q", 4 * MIN, { text: "Can you check?" }), msg("me", 3 * MIN, { out: true, sender: "", text: "Bakıyorum" })] });
  const r = await repliesReady([chat({ replies: "suggest" })], answered.ctx);
  assert.deepEqual([r.results.map((x) => x.status), answered.calls.length, answered.state.messages[0].ask.answered], [["answered"], 0, true]);
  const none = world({ messages: [msg("q", 4 * MIN, { text: "Elif, how is it?" })], answers: [{ answer: '{"reply":"","to":"","reason":"asks Elif"}' }] });
  assert.deepEqual((await repliesReady([chat({ replies: "suggest" })], none.ctx)).results.map((x) => x.status), ["none"]);
  assert.equal(none.queued.length, 0);
});

test("live: an @mana is Mana's to answer, a question to Alex his draft", async () => {
  const w = world({
    messages: [msg("m", 3 * MIN, { text: "@mana fiyat ne?" }), msg("q", 3 * MIN, { sender: "Murat", text: "Alex, toplantı kaçta?" })],
    answers: [{ answer: '{"answer":"40 EUR"}' }, { answer: '{"reply":"15:00","to":"Murat","reason":"x"}' }],
  });
  const r = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual(r.results.map((x) => [x.kind, x.ids]), [["mana", ["m"]], ["ask", ["q"]]]);
  assert.deepEqual(w.queued.map((q) => [q.kind, q.answers]), [["mana", "m"], ["ask", "q"]]);
});

test("the owner's Claude for all chats answers and drafts; without one, WA_MODEL at the CLI's own effort", async () => {
  const w = world({
    messages: [msg("m", 3 * MIN, { text: "@mana fiyat ne?" }), msg("q", 3 * MIN, { sender: "Murat", text: "Alex, toplantı kaçta?" })],
    answers: [{ answer: '{"answer":"40 EUR"}' }, { answer: '{"reply":"15:00","to":"Murat","reason":"x"}' }],
  });
  const asked = [];
  w.ctx.claude = () => { asked.push(1); return { model: "claude-haiku-5-5", effort: "low" }; };
  await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.equal(asked.length, 2);
  assert.deepEqual(w.calls.map((c) => [c.model, c.effort]), [["claude-haiku-5-5", "low"], ["claude-haiku-5-5", "low"]]);
  const plain = world({ messages: [msg("m", 3 * MIN, { text: "@mana fiyat ne?" })], answers: [{ answer: '{"answer":"40 EUR"}' }] });
  await repliesReady([chat({ replies: "live" })], plain.ctx);
  assert.deepEqual([plain.calls[0].model, plain.calls[0].effort], ["m", "normal"]);
});

test("cleanAnswer: Claude's own \"Mana:\" start goes, a long answer is cut", () => {
  assert.equal(cleanAnswer("  Mana: 40 EUR "), "40 EUR");
  assert.equal(cleanAnswer("*Mana*: x"), "x");
  assert.equal(cleanAnswer("x".repeat(2000)).length, 1500);
  assert.equal(cleanAnswer(undefined), "");
});

// --- The room -----------------------------------------------------------------------------------------------------

const refusal = (o) => Object.assign(new Error("the cockpit said no"), { retry: false, started: null, why: "", ...o });

test("an @mana goes to the cockpit with the thread and what's marked; what it did is noted on the messages", async () => {
  const w = world({
    messages: [msg("q0", 5 * MIN, { text: "Row 9 is fixed" }), msg("me", 4 * MIN, { out: true, sender: "", text: "Thanks" }), msg("q1", 0, { text: "@mana set 9 to done", links: ["https://a.example/9"] })],
    room: [{ answer: "Mana: No 9 is Done now, it was Open.", did: [{ did: "changed", from: ["q1"], no: "9" }] }],
  });
  const r = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual(r.results.map((x) => [x.status, x.ids]), [["sent", ["q1"]]]);
  assert.deepEqual([w.calls.length, w.asked.length], [0, 1], "a sure call needs no judging");
  assert.deepEqual(w.asked[0], {
    chat: G, key: `owner/${G}#q1`, sender: "Elif", asks: ["q1"], thread: [
      { id: "q0", at: NOW - 5 * MIN, sender: "Elif", text: "Row 9 is fixed" }, { id: "me", at: NOW - 4 * MIN, sender: "Alex Morgan", text: "Thanks", mine: true, owner: true },
      { id: "q1", at: NOW, sender: "Elif", text: "@mana set 9 to done\nhttps://a.example/9" },
    ],
  });
  assert.deepEqual(w.queued.map((q) => [q.kind, q.text, q.answers]), [["mana", "Mana: No 9 is Done now, it was Open.", "q1"]]);
  const [q0, , q1] = w.state.messages;
  assert.deepEqual([q0.did, q1.did, q1.mana], [undefined, ["changed"], { at: NOW, room: `owner/${G}#q1`, draft: "d1", costUsd: 0.05 }]);
});

test("off: only his own @mana. Suggest: someone else's call waits for his Send. His account is quiet where Mana's own is", async () => {
  const messages = () => [msg("hers", 2 * MIN, { text: "@mana what's open?" }), msg("his", 60 * SEC, { out: true, sender: "", text: "@mana what's open?" }), msg("name", 30 * SEC, { out: true, sender: "", text: "mana, and closed?" })];
  const run = async (entry) => {
    const w = world({ messages: messages(), room: [{ answer: "Three" }, { answer: "Three" }] });
    const r = await repliesReady([chat(entry)], w.ctx);
    return r.results.map((x) => [x.status, ...x.ids]).concat(w.queued.map((q) => q.kind));
  };
  // Hers came before his own message: he has answered it himself, as far as Mana can tell.
  assert.deepEqual(await run({ replies: "off" }), [["sent", "his"], "mana"]);
  assert.deepEqual(await run({ replies: "off", manaHere: true }), []);
  assert.deepEqual(await run({ replies: "live", manaHere: true }), []);
  assert.deepEqual(await run({ replies: "live", manaHere: true, manaAccess: "ignored" }), [["sent", "his"], "mana"], "Mana doesn't read it from its own account");
  const w = world({ messages: [msg("hers", 0, { text: "@mana what's open?" })], room: [{ answer: "Three" }] });
  assert.deepEqual((await repliesReady([chat({ replies: "suggest" })], w.ctx)).results.map((x) => x.status), ["drafted"]);
  assert.deepEqual(w.queued.map((q) => [q.kind, q.text]), [["ask", "Mana: Three"]]);
  const quiet = world({ messages: [msg("hers", 0, { text: "@mana what's open?" })], room: [] });
  assert.deepEqual([(await repliesReady([chat({ replies: "off" })], quiet.ctx)).results, quiet.asked], [[], []]);
  assert.deepEqual([sendsItself({ replies: "live" }, {}), sendsItself({ replies: "suggest" }, {}), sendsItself({ replies: "off" }, { out: true }), sendsItself({ replies: "live", manaHere: true }, { out: true }), sendsItself({}, {}, true)], [true, false, true, false, true]);
});

test("a plain \"mana\" is judged first, by a small call; only one that's for Mana goes to the cockpit", async () => {
  const w = world({ messages: [msg("q", 0, { text: "Mana, row 9 bitti" })], answers: [{ answer: '{"mine": true}', costUsd: 0.004 }], room: [{ answer: "Tamam" }] });
  await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.match(w.calls[0].prompt, /"mine" is true when one talks to you/);
  assert.deepEqual([w.asked.length, w.state.messages[0].mana.costUsd], [1, 0.054]);
  for (const answer of ['{"mine": false}', '{"mine": "yes"}']) {
    const no = world({ messages: [msg("q", 0, { text: "kelimenin mana farkı var" })], answers: [{ answer }], room: [] });
    assert.deepEqual((await repliesReady([chat({ replies: "live" })], no.ctx)).results.map((x) => x.status), ["none"]);
    assert.deepEqual([no.asked.length, no.queued.length], [0, 0]);
  }
});

test("no turn runs twice: the key is on the messages before the cockpit is asked, and goes with every retry", async () => {
  const w = world({ messages: [msg("q", 0, { text: "@mana add a row" })], room: [refusal({ retry: true, started: false, why: "busy" }), { answer: "Added" }] });
  const ask = w.ctx.room;
  w.ctx.room = (g, o) => { assert.deepEqual([w.state.messages[0].mana.waiting, w.state.messages[0].mana.room], [true, o.key]); return ask(g, o); };
  let r = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual([r.results.map((x) => x.status), r.nextAt, w.queued.length], [["retry"], NOW + RETRY_MS, 0]);
  assert.deepEqual((await repliesReady([chat({ replies: "live" })], w.ctx)).results, [], "not before its time");
  w.state.messages.push(msg("new", -RETRY_MS, { text: "@mana and another", mana: { at: NOW, none: true } }));
  w.ctx.now = () => NOW + RETRY_MS;
  r = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual([r.results.map((x) => x.status), w.asked[1].key, w.asked[1].asks], [["sent"], w.asked[0].key, ["q"]]);
  // Stopped in the middle: the next start asks for the same turn.
  const s = world({ messages: [msg("q", 0, { text: "@mana add a row" })], room: [{ answer: "Added" }, { answer: "Added" }] });
  let on = true;
  s.ctx.stopping = () => !on;
  const real = s.ctx.room;
  s.ctx.room = async (g, o) => { const x = await real(g, o); on = false; return x; };
  assert.deepEqual((await repliesReady([chat({ replies: "live" })], s.ctx)).results.map((x) => x.status), ["stopped"]);
  Object.assign(s.ctx, { room: real, stopping: () => false });
  assert.deepEqual((await repliesReady([chat({ replies: "live" })], s.ctx)).results.map((x) => x.status), ["sent"]);
  assert.deepEqual([s.asked[0].key === s.asked[1].key, s.queued.length], [true, 1]);
  // Paused, or turned off, since: it's left alone.
  const off = world({ messages: [msg("q", 0, { text: "@mana add a row", mana: { at: NOW, room: "k", waiting: true } })], room: [] });
  delete off.state.replies[G].ask;
  assert.deepEqual((await repliesReady([chat({ replies: "off" })], off.ctx)).results.map((x) => x.status), ["off"]);
  assert.deepEqual([off.asked.length, off.state.messages[0].mana], [0, { at: NOW, skipped: "off" }]);
});

test("no cockpit: a question is answered from the thread; what needs doing gets one line in the chat's language, and a card", async () => {
  const down = () => refusal({ retry: true, started: null, why: "Mana's cockpit isn't answering" });
  const run = async (o, entry = {}, text = "@mana 9 numarayı kapat") => {
    const w = world({ messages: [msg("q", 0, { text })], room: Array.from({ length: ROOM_TRIES }, down), ...o });
    let r;
    for (let i = 0; i < ROOM_TRIES; i++) {
      const at = NOW + i * RETRY_MS;
      w.ctx.now = () => at;
      r = await repliesReady([chat({ replies: "live", ...entry })], w.ctx);
    }
    return { ...w, status: r.results[0].status };
  };
  const fine = await run({ answers: [{ answer: '{"needs": false, "language": "tr", "answer": "40 EUR"}' }] });
  assert.match(fine.calls[0].prompt, /You can only write right now/);
  assert.deepEqual([fine.status, fine.queued.map((q) => q.text), fine.cards.length], ["sent", ["Mana: 40 EUR"], 0]);
  const needs = await run({ answers: [{ answer: '{"needs": true, "language": "tr", "answer": ""}' }] });
  assert.deepEqual([needs.status, needs.queued.map((q) => q.text)], ["failed", ["Mana: Bunu şu an yapamıyorum. Lütfen biraz sonra tekrar deneyin."]]);
  assert.deepEqual(needs.cards.map((c) => c.title), [`Mana couldn't answer @mana in ${G}: Mana's cockpit isn't answering.`]);
  assert.deepEqual([needs.state.messages[0].mana.final, needs.state.messages[0].mana.draft], [true, "d1"]);
  const both = await run({ answers: [{ error: "claude failed: overloaded" }] }, {}, "@mana bitte die Zeile löschen");
  assert.deepEqual(both.queued.map((q) => q.text), ["Mana: Das kann ich gerade nicht machen. Bitte versuch es später noch einmal."]);
  // What waits for him is his to say: the card is enough.
  const draft = await run({ answers: [{ answer: '{"needs": true}' }] }, { replies: "suggest" });
  assert.deepEqual([draft.status, draft.queued.length, draft.cards.length], ["failed", 0, 1]);
});

test("a turn cut off part way: not asked again, said so, and what it did is noted", async () => {
  const w = world({ messages: [msg("q", 0, { text: "@mana add two rows" })], room: [refusal({ started: true, why: "it was stopped", did: [{ did: "added", from: ["q"], no: "10" }] })] });
  const r = await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual([r.results[0].status, w.calls.length, w.state.messages[0].did], ["failed", 0, ["added"]]);
  assert.match(w.queued[0].text, /^Mana: Something went wrong while I was doing that, and part of it may be done already/);
  assert.deepEqual((await repliesReady([chat({ replies: "live" })], w.ctx)).results, []);
});

test("a room's thread: the last messages and what's asked; with one person the chat is theirs", async () => {
  const many = Array.from({ length: 40 }, (_, i) => msg(`m${i}`, (40 - i) * MIN));
  assert.deepEqual([roomThread(many, [many[0]]).length, roomThread(many, [many[0]])[0].id], [31, "m0"]);
  assert.deepEqual(roomThread([msg("a", 0, { out: true, sender: "" })], [], true)[0].sender, "Mana");
  // A reply Mana drafted and he sent as his own says so, so Mana knows when someone asks who wrote it. Only his own sends.
  const sent = [msg("d", 2 * MIN, { out: true, text: "One sec" }), msg("e", MIN, { sender: "Maya", text: "ok" })];
  assert.deepEqual(roomThread(sent, [], false, new Set(), new Set(["d", "e"])).map((m) => m.drafted === true), [true, false]);
  assert.equal(roomThread(sent, [])[0].drafted, undefined);
  const w = world({ messages: [msg("q", 0, { sender: "Maya", text: "@mana hi" })], room: [{ answer: "" }] });
  assert.deepEqual((await repliesReady([chat({ jid: undefined, phone: "+447700900123", replies: "live" })], w.ctx)).results.map((x) => x.status), ["none"]);
  assert.equal(w.asked[0].sender, G);
});

test("a room gets the photos in its thread, each with its message, and a stand-in for what Mana can't take in", async () => {
  const key = `${"0f".repeat(32)}.jpg`;
  const media = (id, attachment, extra = {}) => msg(id, MIN, { text: "[media]", ...(attachment ? { attachment } : {}), ...extra });
  const w = world({ messages: [
    media("photo", { kind: "image", key }), media("caption", { kind: "image", key }, { text: "(reply to: Which one?) this button" }), media("not-loaded", { kind: "image" }), media("video", { kind: "video", key: key.replace("jpg", "mp4") }),
    media("file", { kind: "file", name: "plan.pdf" }), media("sticker"), media("link", null, { links: ["https://example.com/a"] }),
    media("voice", { kind: "image", key }, { text: "[voice, transcribed] row nine", voice: { status: "done" } }), media("pending", null, { text: "[voice note, transcribing]", voice: { status: "pending" } }),
    msg("q", 0, { text: "@mana what does it say?", links: ["https://example.com/b"] }),
  ], room: [{ answer: "It says Save" }] });
  await repliesReady([chat({ replies: "live" })], w.ctx);
  const picture = { key, type: "image/jpeg" };
  assert.deepEqual(w.asked[0].thread.map((m) => [m.id, m.text, m.picture]), [
    ["photo", "[a photo]", picture], ["caption", "[a photo]\n(reply to: Which one?) this button", picture],
    ["not-loaded", "[a photo, which Mana can't see yet]", undefined], ["video", "[a video, which Mana can't see yet]", undefined], ["file", "[a file named plan.pdf, which Mana can't open yet]", undefined],
    ["sticker", "[an attachment, which Mana can't see yet]", undefined], ["link", "https://example.com/a", undefined],
    ["voice", "[voice, transcribed] row nine", undefined], ["pending", "[voice note, transcribing]", undefined],
    ["q", "@mana what does it say?\nhttps://example.com/b", undefined],
  ]);
  assert.ok(w.asked[0].thread.every((m) => "picture" in m === !!m.picture), "no empty field where there's no photo");
});

test("a room knows which messages are the owner's own, and not by a name", async () => {
  const sayings = () => [
    msg("o", 9 * MIN, { out: true, sender: "", text: "@mana hi" }), msg("m", 8 * MIN, { out: true, sender: "", text: "Mana: Hi." }), msg("f", 7 * MIN, { out: true, sender: "", text: "from Ben", forwarded: true }),
    msg("s", 6 * MIN, { out: true, sender: "", text: "sent for an agent" }), msg("n", 5 * MIN, { sender: "Alex", text: "go on" }), msg("q", 0, { sender: "Maya", text: "@mana hi" }),
  ];
  const ids = (w) => w.asked[0].thread.filter((m) => m.owner).map((m) => m.id);
  const w = world({ messages: sayings(), room: [{ answer: "" }], sentIds: ["s"] });
  await repliesReady([chat({ replies: "live" })], w.ctx);
  assert.deepEqual(ids(w), ["o"]);
  // On Mana's own account its messages are Mana's, and which are the owner's only his own account can say.
  for (const [his, want] of [[undefined, []], [async (g, id) => (g.name === G && id === "q" ? ["n"] : []), ["n"]]]) {
    const own = world({ messages: sayings(), room: [{ answer: "" }] });
    await repliesReady([chat({})], { ...own.ctx, own: true, ...(his ? { his } : {}) });
    assert.deepEqual(ids(own), want);
  }
  const stopped = world({ messages: sayings(), room: [{ answer: "x" }] });
  let on = false;
  const r = await repliesReady([chat({})], { ...stopped.ctx, own: true, stopping: () => on, his: async () => { on = true; return []; } });
  assert.deepEqual([r.results.at(-1).status, stopped.asked.length], ["stopped", 0]);
});

test("on Mana's account the owner's messages in a shared group are known by his own account, which is waited for", async () => {
  const id = (n) => `false_1@g.us_${n}_447700900123@c.us`;
  const here = [msg(id("A1"), 0, { sender: "Alex" }), msg(id("A2"), 0, { sender: "Alex" }), msg(id("A3"), 0, { sender: "Maya" })];
  const there = [msg("true_1@g.us_A1", 0, { out: true, sender: "" }), msg("true_1@g.us_A3", 0, { sender: "Maya" })];
  let pauses = 0;
  const run = (o) => { pauses = 0; return ownersIds({ look: () => ({ here, there, reads: true }), id: id("A3"), waits: 3, pause: async () => { pauses++; }, ...o }); };
  assert.deepEqual([await run({}), pauses], [[id("A1")], 0], "one of his name that his account doesn't have as his own isn't his");
  assert.deepEqual([await run({ look: () => null }), pauses], [[], 0], "a group his account isn't in");
  assert.deepEqual([await run({ id: id("A2") }), pauses], [[id("A1")], 3], "given up on after a while");
  assert.deepEqual([await run({ id: id("A2"), look: () => ({ here, there, reads: false }) }), pauses], [[id("A1")], 0], "one his account doesn't read now");
  const late = { look: () => ({ here, reads: true, there: pauses < 2 ? there : [...there, msg("true_1@g.us_A2", 0, { out: true, sender: "" })] }), id: id("A2") };
  assert.deepEqual([await run(late), pauses], [[id("A1"), id("A2")], 2]);
});

test("the language a line goes out in", () => {
  assert.deepEqual(["Bunu ekle lütfen", "geldi mi", "Bitte füge das hinzu", "add this", "(reply to: Maya: lütfen) add it", "Ekle", "das ist ok"].map((t) => languageOf([t])), ["tr", "tr", "de", "en", "en", "tr", "de"]);
});
