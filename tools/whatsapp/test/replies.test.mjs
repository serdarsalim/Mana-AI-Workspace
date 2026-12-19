// lib/replies.mjs: a chat's Replies. Who asks Alex something, who wrote @mana, when a batch is due, the hourly
// limit, and that a draft answer only ever waits for Alex. Claude and the draft queue are fakes.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mentionsMana, isManaText, looksLikeQuestion, namesOwner, asksOwner, noteReplies, repliesReady, cleanAnswer,
  MANA_SYSTEM, ASK_SYSTEM, MANA_PER_HOUR, MANA_MAX_AGE_MS, ASK_SETTLE_MS, ASK_GAP_MS, RETRY_MS, HOUR_MS,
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
function world({ messages = [], answers = [], since = NOW - HOUR_MS, sentIds = [], queue = {} } = {}) {
  const state = emptyState();
  state.messages = messages;
  state.replies[G] = { mana: since, ask: since };
  const calls = [];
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
    sentIds: () => new Set(sentIds),
    answerMana: (o) => { queued.push({ kind: "mana", ...o }); return queue.mana ?? { id: `d${queued.length}` }; },
    draftAnswer: (o) => { queued.push({ kind: "ask", ...o }); return queue.ask ?? { id: `d${queued.length}` }; },
    // Mana's Notifications (lib/notices.mjs): a batch given up on is a card.
    notices: { post: async (n) => { cards.push(n); }, clear: async () => {} },
    log: (l) => lines.push(l),
    save: () => {},
    stopping: () => false,
  };
  return { state, ctx, calls, queued, lines, cards };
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

test("since when: a switch counts from when it's seen on, again after a Resume, and is forgotten when off", () => {
  const s = emptyState();
  assert.equal(noteReplies(s, [{ name: G, manaAnswers: true }, { name: "Off" }], NOW), true);
  assert.deepEqual(s.replies, { [G]: { mana: NOW } });
  assert.equal(noteReplies(s, [{ name: G, manaAnswers: true, draftAnswers: true }], NOW + 1), true);
  assert.deepEqual(s.replies, { [G]: { mana: NOW, ask: NOW + 1 } });
  assert.equal(noteReplies(s, [{ name: G, manaAnswers: true, draftAnswers: true }], NOW + 2), false, "nothing changed");
  noteReplies(s, [{ name: G, manaAnswers: true, draftAnswers: true }], NOW + 3, [G]);
  assert.deepEqual(s.replies, { [G]: { mana: NOW + 3, ask: NOW + 3 } }, "resumed: only what comes after counts");
  noteReplies(s, [{ name: G, draftAnswers: true }], NOW + 4);
  assert.deepEqual(s.replies, { [G]: { ask: NOW + 3 } });
  noteReplies(s, [], NOW + 5);
  assert.deepEqual(s.replies, {});
});

test("@mana: answered on the first pass, from the knowledge base and the thread, with no tools, and starts \"Mana: \"", async () => {
  const w = world({
    messages: [msg("q0", 5 * MIN, { text: "Merhaba" }), msg("q1", 0, { text: "@mana Pro paket ne kadar?" })],
    answers: [{ answer: 'Sure:\n{"answer": "Mana: Pro paket ayda 40 EUR."}', costUsd: 0.021 }],
  });
  const r = await repliesReady([chat({ manaAnswers: true })], w.ctx);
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
  const again = await repliesReady([chat({ manaAnswers: true })], w.ctx);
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
  const r = await repliesReady([chat({ manaAnswers: true })], w.ctx);
  assert.deepEqual(r.results.map((x) => x.ids), [["fresh"]]);
  assert.equal(r.nextAt, failedAt + RETRY_MS);
  assert.equal(w.state.messages[0].mana.tries, 1);

  w.ctx.now = () => r.nextAt;
  const retried = await repliesReady([chat({ manaAnswers: true })], w.ctx);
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
  const r = await repliesReady([chat({ manaAnswers: true })], w.ctx);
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
  const r = await repliesReady([chat({ manaAnswers: true })], w.ctx);
  assert.deepEqual(r.results.map((x) => x.ids), [["own"]]);
  assert.match(w.calls[0].prompt, /\] Mana: Mana: ask @mana anytime/, "Claude reads Mana's own answer as Mana's");
});

test("@mana: at most MANA_PER_HOUR answers per chat in any hour; past it, not answered and no Claude", async () => {
  const done = Array.from({ length: MANA_PER_HOUR }, (_, i) => msg(`a${i}`, (50 - i) * MIN, { text: "@mana x", mana: { at: NOW - (50 - i) * MIN, draft: `old${i}` } }));
  const w = world({ messages: [...done, msg("q", 30 * SEC, { text: "@mana one more" })] });
  const r = await repliesReady([chat({ manaAnswers: true })], w.ctx);
  assert.deepEqual(r.results.map((x) => x.status), ["limit"]);
  assert.deepEqual([w.calls.length, w.state.messages.at(-1).mana], [0, { at: NOW, skipped: "limit" }]);
  assert.match(w.lines.join("\n"), /Mana answered 5 times here in the last hour/);
  // An hour on, the first answers no longer count.
  const later = world({ messages: [...done.map((m) => ({ ...m, mana: { ...m.mana, at: m.mana.at - 15 * MIN } })), msg("q", 30 * SEC, { text: "@mana one more" })], answers: [{ answer: '{"answer":"ok"}' }] });
  assert.deepEqual((await repliesReady([chat({ manaAnswers: true })], later.ctx)).results.map((x) => x.status), ["sent"]);
});

test("@mana: a failed call is tried once more, then given up with the reason; an empty answer sends nothing", async () => {
  const w = world({ messages: [msg("q", 30 * SEC, { text: "@mana hi" })], answers: [{ error: "claude failed: overloaded", costUsd: 0 }, { error: "claude failed: overloaded" }] });
  let r = await repliesReady([chat({ manaAnswers: true })], w.ctx);
  assert.deepEqual([r.results[0].status, r.nextAt], ["retry", NOW + RETRY_MS]);
  w.ctx.now = () => NOW + RETRY_MS;
  r = await repliesReady([chat({ manaAnswers: true })], w.ctx);
  assert.equal(r.results[0].status, "failed");
  assert.deepEqual(w.state.messages[0].mana, { at: NOW + RETRY_MS, error: "claude failed: overloaded", tries: 2, final: true, costUsd: 0.01 });
  assert.equal(w.queued.length, 0);
  // Given up: one card in Mana's Notifications, opening the chat; the try before it made none.
  assert.equal(w.cards.length, 1);
  assert.deepEqual({ ...w.cards[0], key: w.cards[0].key.replace(/[0-9a-f]{12}$/, "<tag>") }, { key: "reply:<tag>", title: `Mana couldn't answer @mana in ${G}: Claude said: overloaded.`, chat: G });
  const q = world({ messages: [msg("q", 30 * SEC, { text: "@mana hi" })], answers: [{ answer: '{"answer":"Yes"}' }], queue: { mana: { error: "the chat was paused" } } });
  await repliesReady([chat({ manaAnswers: true })], q.ctx);
  assert.deepEqual(q.cards.map((c) => c.title), [`Mana couldn't answer @mana in ${G}: Mana couldn't queue its answer.`]);

  const e = world({ messages: [msg("q", 30 * SEC, { text: "@mana 👍" })], answers: [{ answer: '{"answer":""}' }] });
  assert.deepEqual((await repliesReady([chat({ manaAnswers: true })], e.ctx)).results.map((x) => x.status), ["none"]);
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
      msg("voice", 60 * SEC, { text: "[voice, transcribed] at mana", voice: { status: "done" } }),
    ],
  });
  assert.deepEqual((await repliesReady([chat({ manaAnswers: true })], w.ctx)).results, []);
  const p = world({ messages: [msg("q", 60 * SEC, { text: "@mana hi" })] });
  assert.deepEqual((await repliesReady([chat({ manaAnswers: true, paused: true })], p.ctx)).results, []);
  const off = world({ messages: [msg("q", 60 * SEC, { text: "@mana hi" })] });
  assert.deepEqual((await repliesReady([chat({ draftAnswers: true })], off.ctx)).results.map((x) => x.kind), [], "the switch is off: an @mana that asks nothing of Alex isn't drafted either");
});

test("a question to Alex gets a draft that waits for him: never Mana's own send", async () => {
  const w = world({
    messages: [msg("q0", 10 * MIN, { sender: "Murat", text: "Deploy bitti" }), msg("q1", 3 * MIN, { text: "Alex, portal yarın açılır mı?" })],
    answers: [{ answer: '{"reply":"Evet, yarın sabah açıyoruz.","to":"Elif","reason":"asks Alex about the launch"}', costUsd: 0.03 }],
  });
  const r = await repliesReady([chat({ draftAnswers: true })], w.ctx);
  assert.deepEqual(r.results.map((x) => [x.kind, x.status, x.ids]), [["ask", "drafted", ["q1"]]]);
  assert.deepEqual(w.queued.map((q) => [q.kind, q.text, q.answers]), [["ask", "Evet, yarın sabah açıyoruz.", "q1"]], "draftAnswer, never answerMana");
  assert.equal(w.calls[0].systemPrompt, ASK_SYSTEM);
  assert.match(w.calls[0].prompt, /"Alex \(me\)" is Alex/);
  assert.match(w.calls[0].prompt, /\n>> \[[^\]]+\] Elif: Alex, portal yarın açılır mı\?/);
  assert.deepEqual(w.state.messages[1].ask, { at: NOW, draft: "d1", costUsd: 0.03 });
});

test("a question: waits for 2 quiet minutes and 10 minutes after the chat's last call; Alex's own answer ends it", async () => {
  const fresh = world({ messages: [msg("q", 60 * SEC, { text: "Can you check?" })] });
  assert.equal((await repliesReady([chat({ draftAnswers: true })], fresh.ctx)).nextAt, NOW - 60 * SEC + ASK_SETTLE_MS);
  const gap = world({ messages: [msg("old", 20 * MIN, { text: "Where?", ask: { at: NOW - 5 * MIN, none: true } }), msg("q", 3 * MIN, { text: "Can you check?" })] });
  assert.equal((await repliesReady([chat({ draftAnswers: true })], gap.ctx)).nextAt, NOW - 5 * MIN + ASK_GAP_MS);
  const answered = world({ messages: [msg("q", 4 * MIN, { text: "Can you check?" }), msg("me", 3 * MIN, { out: true, sender: "", text: "Bakıyorum" })] });
  const r = await repliesReady([chat({ draftAnswers: true })], answered.ctx);
  assert.deepEqual([r.results.map((x) => x.status), answered.calls.length, answered.state.messages[0].ask.answered], [["answered"], 0, true]);
  const none = world({ messages: [msg("q", 4 * MIN, { text: "Elif, how is it?" })], answers: [{ answer: '{"reply":"","to":"","reason":"asks Elif"}' }] });
  assert.deepEqual((await repliesReady([chat({ draftAnswers: true })], none.ctx)).results.map((x) => x.status), ["none"]);
  assert.equal(none.queued.length, 0);
});

test("both switches on: an @mana is Mana's to answer, a question to Alex his draft", async () => {
  const w = world({
    messages: [msg("m", 3 * MIN, { text: "@mana fiyat ne?" }), msg("q", 3 * MIN, { sender: "Murat", text: "Alex, toplantı kaçta?" })],
    answers: [{ answer: '{"answer":"40 EUR"}' }, { answer: '{"reply":"15:00","to":"Murat","reason":"x"}' }],
  });
  const r = await repliesReady([chat({ manaAnswers: true, draftAnswers: true })], w.ctx);
  assert.deepEqual(r.results.map((x) => [x.kind, x.ids]), [["mana", ["m"]], ["ask", ["q"]]]);
  assert.deepEqual(w.queued.map((q) => [q.kind, q.answers]), [["mana", "m"], ["ask", "q"]]);
});

test("the chat's Claude answers its @mana and drafts its answers; without one, WA_MODEL at the CLI's own effort", async () => {
  const w = world({
    messages: [msg("m", 3 * MIN, { text: "@mana fiyat ne?" }), msg("q", 3 * MIN, { sender: "Murat", text: "Alex, toplantı kaçta?" })],
    answers: [{ answer: '{"answer":"40 EUR"}' }, { answer: '{"reply":"15:00","to":"Murat","reason":"x"}' }],
  });
  const asked = [];
  w.ctx.claude = (g) => { asked.push(g.name); return { model: "claude-haiku-4-5-20251001", effort: "low" }; };
  await repliesReady([chat({ manaAnswers: true, draftAnswers: true })], w.ctx);
  assert.deepEqual(asked, [G, G]);
  assert.deepEqual(w.calls.map((c) => [c.model, c.effort]), [["claude-haiku-4-5-20251001", "low"], ["claude-haiku-4-5-20251001", "low"]]);
  const plain = world({ messages: [msg("m", 3 * MIN, { text: "@mana fiyat ne?" })], answers: [{ answer: '{"answer":"40 EUR"}' }] });
  await repliesReady([chat({ manaAnswers: true })], plain.ctx);
  assert.deepEqual([plain.calls[0].model, plain.calls[0].effort], ["m", "normal"]);
});

test("cleanAnswer: Claude's own \"Mana:\" start goes, a long answer is cut", () => {
  assert.equal(cleanAnswer("  Mana: 40 EUR "), "40 EUR");
  assert.equal(cleanAnswer("*Mana*: x"), "x");
  assert.equal(cleanAnswer("x".repeat(2000)).length, 1500);
  assert.equal(cleanAnswer(undefined), "");
});
