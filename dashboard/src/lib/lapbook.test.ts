import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LapShelf } from "./lapbook";

const dataDir = new URL("../../data/lapbook", import.meta.url).pathname;
const shelf = new LapShelf(dataDir);
const books = shelf.list();
assert.deepEqual(books.map(b => b.id), ["turkey", "malaysia", "austria", "english"], "the books in the exporter's order");
assert.deepEqual(books.map(b => b.lang), ["tr", "ms", "de", "en"]);
for (const b of books) {
  assert.ok(b.cards.length > 50, `${b.id} has its cards`);
  for (const c of b.cards) {
    assert.equal(c.img, `/api/lapbook/${b.id}/cards/${c.k}.webp?v=${c.v}`);
    assert.equal(c.audio, `/api/lapbook/${b.id}/audio/${c.k}.mp3?v=${c.v}`);
    assert.match(c.bg, /^#[0-9a-f]{3,8}$/i);
    assert.ok(c.v, `${b.id}/${c.k} carries a version`);
  }
}
const first = books[0]!.cards[0]!;
const pic = shelf.file("turkey", "cards", first.k, "webp");
assert.ok(pic && existsSync(pic.path) && pic.path.endsWith(`/turkey/cards/${first.k}.webp`), "a card's picture");
assert.equal(pic.type, "image/webp");
assert.equal(pic.version, first.v);
assert.equal(shelf.file("turkey", "audio", first.k, "mp3")?.type, "audio/mpeg", "and its word");

// Only what books.json names: no other book, card, folder or file type.
assert.equal(shelf.file("turkey", "cards", first.k, "mp3"), null, "a picture is a .webp");
assert.equal(shelf.file("turkey", "audio", first.k, "webp"), null, "a word is an .mp3");
assert.equal(shelf.file("turkey", "books", first.k, "webp"), null);
assert.equal(shelf.file("narnia", "cards", first.k, "webp"), null);
assert.equal(shelf.file("turkey", "cards", "nothere", "webp"), null);
assert.equal(shelf.file("..", "cards", first.k, "webp"), null);
assert.equal(shelf.file("turkey", "cards", "../../books", "webp"), null);
assert.equal(shelf.file("turkey/../malaysia", "cards", first.k, "webp"), null);

// A card shows only with both its files; bad ids, keys and colours are dropped or replaced.
const dir = mkdtempSync(path.join(tmpdir(), "lapbook-"));
mkdirSync(path.join(dir, "home", "cards"), { recursive: true });
mkdirSync(path.join(dir, "home", "audio"), { recursive: true });
copyFileSync(pic.path, path.join(dir, "home", "cards", "cat.webp"));
copyFileSync(shelf.file("turkey", "audio", first.k, "mp3")!.path, path.join(dir, "home", "audio", "cat.mp3"));
copyFileSync(pic.path, path.join(dir, "home", "cards", "dog.webp")); // no word recorded yet
const list = path.join(dir, "books.json");
writeFileSync(list, JSON.stringify({ books: [
  { id: "home", name: "Home", lang: "en", cards: [
    { k: "cat", w: "Cat", bg: "url(x)", snd: "meow", v: "abc123" },
    { k: "dog", w: "Dog", bg: "#fff", snd: "pop", v: "def456" },
    { k: "../cat", w: "Cat", bg: "#fff", snd: "pop", v: "1" },
  ], todo: ["Bird", 3] },
  { id: "../up", name: "Up", lang: "en", cards: [{ k: "cat", w: "Cat", bg: "#fff", snd: "pop", v: "1" }] },
] }));
const small = new LapShelf(dir);
assert.deepEqual(small.list().map(b => b.id), ["home"]);
assert.deepEqual(small.list()[0]!.cards.map(c => c.k), ["cat"], "dog waits for its word");
assert.equal(small.list()[0]!.cards[0]!.bg, "#fff4e0", "a colour that isn't one falls back");
assert.deepEqual(small.list()[0]!.todo, ["Bird"]);
assert.equal(small.file("home", "cards", "dog", "webp"), null);

// A new export shows up without a restart.
writeFileSync(list, JSON.stringify({ books: [{ id: "home", name: "Our home", lang: "en", cards: [{ k: "cat", w: "Kitty", bg: "#ffeedd", snd: "meow", v: "abc124" }] }] }));
utimesSync(list, new Date(), new Date(Date.now() + 5000));
assert.equal(small.list()[0]!.name, "Our home");
assert.equal(small.list()[0]!.cards[0]!.audio, "/api/lapbook/home/audio/cat.mp3?v=abc124");
assert.equal(small.file("home", "cards", "cat", "webp")?.version, "abc124");

// No books.json, no books.
assert.deepEqual(new LapShelf(path.join(dir, "missing")).list(), []);
console.log("lapbook ok");
