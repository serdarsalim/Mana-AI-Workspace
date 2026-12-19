import assert from "node:assert/strict";
import { cardForKey, findCards, firstLetter, foldLetter, mixCards, plain } from "./lapbook-find";

// Turkish, Malay and German letters fold into the plain keyboard's.
for (const [from, to] of [["ç", "C"], ["Ğ", "G"], ["i", "I"], ["ı", "I"], ["İ", "I"], ["ö", "O"], ["ş", "S"], ["Ü", "U"], ["ä", "A"], ["a", "A"]]) {
  assert.equal(foldLetter(from!), to, `${from} folds to ${to}`);
}
assert.equal(firstLetter("¡Hola"), "H");
assert.equal(firstLetter("Çay"), "C");
assert.equal(firstLetter("…"), "");

// A letter goes to the first card starting with it, then on to the next, round and round.
const words = ["Çay", "Cami", "Kedi", "Simit", "Şeker", "Ayva"];
assert.equal(cardForKey(words, 2, "c"), 0, "C reaches Çay first");
assert.equal(cardForKey(words, 0, "c"), 1, "pressed again, the next C");
assert.equal(cardForKey(words, 1, "C"), 0, "and round again");
assert.equal(cardForKey(words, 0, "s"), 3);
assert.equal(cardForKey(words, 3, "ş"), 4);
assert.equal(cardForKey(words, 4, "y", () => 0.99), 5, "no card starts with Y: another card at random");
// Any other key picks a card at random, never the open one.
for (const r of [0, 0.3, 0.5, 0.99]) {
  const i = cardForKey(words, 2, "z", () => r);
  assert.ok(i >= 0 && i < words.length && i !== 2, `random ${r} gave ${i}`);
}
assert.equal(cardForKey(words, 2, "Enter", () => 0), 0);
assert.equal(cardForKey(["Ayva"], 0, "z"), 0, "a one-card book stays put");

// Find ignores case and accents.
assert.equal(plain("Çiçek"), "cicek");
assert.equal(plain("IŞIK"), "isik");
assert.equal(plain("Straße"), "strasse");
assert.equal(plain("Österreich"), "osterreich");
const found = findCards([{ w: "Çay" }, { w: "Kedi" }, { w: "Çiçek" }], ["Çatal", "Oma"], " ç ");
assert.deepEqual(found.hits.map(([c, i]) => [c.w, i]), [["Çay", 0], ["Çiçek", 2]]);
assert.deepEqual(found.soon, ["Çatal"]);
assert.equal(findCards([{ w: "Kedi" }], [], "").hits.length, 1, "an empty search shows every card");
console.log("lapbook find ok");

// Shuffle keeps every card once, the greeting first and good night last.
{
  const cards = Array.from({ length: 30 }, (_, i) => i);
  const mixed = mixCards(cards);
  assert.equal(mixed[0], 0);
  assert.equal(mixed[29], 29);
  assert.deepEqual([...mixed].sort((a, b) => a - b), cards);
  assert.deepEqual(mixCards([1, 2, 3]), [1, 2, 3]);
}
