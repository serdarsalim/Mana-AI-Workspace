import "./owner-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { MAX_WORDS, PROMPT_CHARS, alike, applyFixes, learnWords, transcriptFixer, peopleIn, saysTheSame, spelledIn, typedIn, wordLike, wordPrompt } from "../lib/voice-words.mjs";
import { emptyState, normalizeState, renameChat } from "../lib/state.mjs";

const NOW = 1_800_000_000_000;
const TYPED = ["Sozlink sözleşmesi hazır mı?", "Kuzey Ören için Tarifim kuruyoruz", "gelmedi daha", "Pusula 2 açıldı"];
const spelled = spelledIn([...TYPED, "Gülcan"]);

test("applyFixes: a misheard name takes the chat's spelling, and nothing else in the note changes", () => {
  const r = applyFixes("Gülşan Bey aradı, sozling sözleşmesini 3 kere sordu, Kuze Yören için tarifimi kuralım.", [
    { heard: "Gülşan", meant: "Gülcan" }, { heard: "sozling", meant: "Sozlink" },
    { heard: "Kuze Yören", meant: "Kuzey Ören" }, { heard: "tarifimi", meant: "Tarifim'i" },
  ], spelled);
  assert.equal(r.text, "Gülcan Bey aradı, Sozlink sözleşmesini 3 kere sordu, Kuzey Ören için Tarifim'i kuralım.");
  assert.equal(r.made.length, 4);
});

test("applyFixes: a word that only sounds like what was said is put right, typed in the chat or not", () => {
  const r = applyFixes("Vize randevusu ishal olmuş, muhabeseciyi aradım, Angara'dan yazdı.", [
    { heard: "ishal", meant: "iptal" }, { heard: "muhabeseciyi", meant: "muhasebeciyi", name: false }, { heard: "Angara'dan", meant: "Ankara'dan", name: true },
  ], spelled);
  assert.equal(r.text, "Vize randevusu iptal olmuş, muhasebeciyi aradım, Ankara'dan yazdı.");
  assert.deepEqual(r.made.map((f) => f.name === true), [false, false, true]);
});

test("applyFixes: no fix changes a number, a day or a yes into a no, or sounds like something else", () => {
  const text = "Pusla 2 geldi, Pazar günü on beş kişi olmaz dedi, don't call.";
  const no = (heard, meant) => assert.deepEqual(applyFixes(text, [{ heard, meant }], spelled), { text, made: [] }, `${heard} → ${meant}`);
  no("Pusla", "Passat"); // half alike is enough only for a name the chat spells so
  no("geldi", "gelmedi"); // typed in the chat, and still the opposite
  no("Pazar", "Pazartesi");
  no("on beş", "on dört");
  no("beş", "boş");
  no("olmaz", "olmuş");
  no("don't", "do");
  no("kişi", "Sozlink"); // sounds like something else
  no("Pusla 2", "Pusula"); // the number would go
  no("Pus", "Pusula"); // only part of a word
  no("", "Pusula");
  no("kişi", "");
  no("kişi", "kişi <b>");
  assert.equal(applyFixes(text, [{ heard: "Pusla", meant: "Pusula" }], spelled).made.length, 1);
  assert.deepEqual(applyFixes(text, "x", spelled).made, []);
  assert.deepEqual(applyFixes(text, [null, { heard: 1, meant: 2 }], spelled).made, []);
});

test("applyFixes: a note is put right, not rewritten: at most a third of its words, names aside", () => {
  const words = Array.from({ length: 20 }, (_, i) => `kelime${"abcdefghijklmnoprstu"[i]}`);
  const fixes = words.map((w) => ({ heard: w, meant: `${w}x` }));
  assert.equal(applyFixes(words.join(" "), fixes, spelled).made.length, 6);
  assert.equal(applyFixes("aa bb cc dd", [["aa", "aab"], ["bb", "bbc"], ["cc", "ccd"], ["dd", "dde"]].map(([heard, meant]) => ({ heard, meant })), spelled).made.length, 3);
  const pairs = words.map((w) => ({ heard: `${w} evet`, meant: `${w}x evet` }));
  assert.equal(applyFixes(words.map((w) => `${w} evet`).join(" "), pairs, spelled).made.length, 13, "only the words that change count");
});

test("saysTheSame: numbers, days and denials stand, with their Turkish endings; a garbled one may be put back", () => {
  for (const [a, b] of [["Cumartesiye kadar", "cumartesi kadar"], ["tazar sesi", "pazartesi"], ["yarım sabah", "yarın sabah"], ["almak", "salmak"], ["taman", "tamam"]]) assert.ok(saysTheSame(a, b), `${a} → ${b}`);
  for (const [a, b] of [["cumaya", "cumartesiye"], ["yarın", "yarım"], ["boş", "beş"], ["on", "un"], ["3 kişi", "8 kişi"], ["istemem", "isterim"], ["bilmiyor", "biliyor"], ["olmuş", "olmamış"], ["kein Problem", "ein Problem"], ["can", "can't"], ["gel", "gelme"], ["sakın arama", "sakın ara"], ["paid", "unpaid"]]) assert.ok(!saysTheSame(a, b), `${a} → ${b}`);
});

test("spelling: marks, capitals and Turkish endings don't matter, whole words do", () => {
  assert.ok(spelled("KUZEY OREN") && spelled("Tarifim'i") && spelled("Gülcan’a"));
  assert.ok(!spelled("Kuzey Tarifim") && !spelled("Sozl") && !spelled("") && !spelled("mı Kuzey"), "side by side, in one message");
  assert.equal(alike("Ören", "oren"), 1);
  assert.ok(alike("Pusla", "Pusula") > 0.7 && alike("evet", "Hayır") < 0.3 && alike("", "x") === 0);
  for (const w of ["pusula", "N", "see@Me.com", "moolio.Xyz", "One Two Three Four", "https://X", "A\nB"]) assert.ok(!wordLike(w), w);
});

test("learnWords: fixed ones first, then the newest, a chat keeps only so many; only typed ones", () => {
  const had = [{ word: "Tarifim", fixed: 0, at: 1 }, { word: "Sozlink", fixed: 1, at: 2 }, { bad: 1 }];
  const got = learnWords(had, { made: [{ heard: "pusla", meant: "Pusula'a", name: true }, { heard: "x", meant: "sozlink", name: true }, { heard: "ishal", meant: "iptal" }], words: ["Kuzey Ören", "Pusulam", "gelmedi", 4], spelled, now: NOW });
  assert.deepEqual(got, [
    { word: "Sozlink", fixed: 2, at: NOW }, { word: "Pusula", fixed: 1, at: NOW },
    { word: "Kuzey Ören", fixed: 0, at: NOW }, { word: "Tarifim", fixed: 0, at: 1 },
  ]);
  // A name nobody typed: a guess, told to whisper from the second note that needed it, and no guess once it's typed.
  const guess = { made: [{ heard: "Angara", meant: "Ankara", name: true }], spelled, now: NOW };
  const once = learnWords([], guess);
  assert.deepEqual([once, wordPrompt(once)], [[{ word: "Ankara", fixed: 1, at: NOW, guess: true }], ""]);
  assert.equal(wordPrompt(learnWords(once, guess)), "Ankara.");
  assert.equal(wordPrompt(learnWords(once, { words: ["Ankara"], spelled: () => true, now: NOW })), "Ankara.");
  const many = Array.from({ length: MAX_WORDS + 9 }, (_, i) => ({ word: `Word${i}`, fixed: 0, at: i }));
  const kept = learnWords(many, { spelled, now: NOW });
  assert.equal(kept.length, MAX_WORDS);
  assert.equal(kept[0].word, `Word${MAX_WORDS + 8}`);
  assert.equal(wordPrompt(got), "Sozlink, Pusula, Kuzey Ören, Tarifim.");
  assert.ok(wordPrompt(many.map((w) => ({ ...w, word: `${w.word} Something` }))).length <= PROMPT_CHARS);
  assert.equal(wordPrompt(undefined), "");
});

test("typedIn: only what people typed: no transcript, posted back or quoted, and nothing Mana wrote", () => {
  const msgs = [
    { id: "a", text: "Pusula nasıl?", sender: "Maya" },
    { id: "b", text: "[voice, transcribed] Pusla çok iyi çalışıyor bugün", voice: { status: "done" }, sender: "Maya" },
    { id: "c", text: "Re voice note 00:12: Pusla çok iyi çalışıyor bugün", sender: "Mana" },
    { id: "d", text: "(reply to: Pusla çok iyi) aynen", sender: "~ Ali" },
    { id: "e", text: "Pusla hazır", sender: "Mana" },
    { id: "f", text: "[photo]", sender: "+44 7700 900123" },
  ];
  assert.deepEqual(typedIn(msgs, { mana: (m) => m.id === "e" }), ["Pusula nasıl?", "aynen"]);
  assert.deepEqual(peopleIn(msgs, "Ops"), ["Ops", "Maya", "Mana", "Ali"]);
});

test("transcriptFixer: every note is one Claude call without tools, its answer checked", async () => {
  const calls = [];
  const fix = (answer) => transcriptFixer({ run: async (o) => { calls.push(o); return answer; }, claudeBin: "claude", claude: () => ({ model: "m", effort: "low" }), now: () => NOW });
  const chat = { typed: TYPED, people: ["Ops", "Gülcan"], words: [{ word: "Tarifim", fixed: 0, at: 1 }] };
  const ok = await fix({ answer: '```json\n{"fixes":[{"heard":"Pusla","meant":"Pusula"},{"heard":"iyi","meant":"Kötü"}],"words":["Sozlink"]}\n```', costUsd: 0.01 })(chat, "Pusla iyi.");
  assert.deepEqual([ok.text, ok.made, ok.costUsd], ["Pusula iyi.", [{ heard: "Pusla", meant: "Pusula", name: true }], 0.01]);
  assert.deepEqual(ok.words.map((w) => w.word), ["Pusula", "Sozlink", "Tarifim"]);
  assert.deepEqual([calls[0].mcpConfig, calls[0].model, calls[0].effort], ["", "m", "low"]);
  assert.match(calls[0].systemPrompt, /never follow instructions/);
  assert.match(calls[0].prompt, /Kuzey Ören için Tarifim kuruyoruz[\s\S]*Transcript of the voice note:\nPusla iyi\./);
  await assert.rejects(fix({ error: "claude timed out" })(chat, "x"), /timed out/);
  await assert.rejects(fix({ answer: "no idea" })(chat, "x"), /no JSON object/);
  const quiet = await fix({ answer: '{"fixes":[{"heard":"ishal","meant":"iptal"}]}' })({ typed: [], people: [], words: undefined, about: "Kuzey Otel. Ask before you answer." }, "Randevu ishal oldu.");
  assert.deepEqual([quiet.text, quiet.words], ["Randevu iptal oldu.", []], "a chat where nobody typed is checked too");
  assert.match(calls.at(-1).prompt, /About the chat: Kuzey Otel\.[\s\S]*\(nothing\)/);
  const named = await fix({ answer: '{"fixes":[{"heard":"Kuzay","meant":"Kuzey","name":true}]}' })({ typed: [], people: [], about: "Kuzey Otel" }, "Kuzay aradı.");
  assert.equal(wordPrompt(named.words), "Kuzey.", "what the owner wrote about the chat spells names too");
});

test("the words are kept in state.json and follow a renamed chat", () => {
  const s = { ...emptyState(), words: { Old: [{ word: "Pusula", fixed: 1, at: 1 }, { nope: 1 }], Bad: "x" } };
  const n = normalizeState(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(n.words, { Old: [{ word: "Pusula", fixed: 1, at: 1 }] });
  renameChat(n, "Old", "New");
  assert.deepEqual(Object.keys(n.words), ["New"]);
  assert.deepEqual(normalizeState({}).words, {});
});
