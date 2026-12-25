// Run with pnpm exec unrun src/lib/whatsapp-pictures.test.ts. Which photos of a chat go to Claude, what they're called, and
// what a message reads as when its photo can't be had (whatsapp-pictures.ts). The photos are made here and the watcher that
// keeps them is a stand-in on this machine.
import assert from "node:assert/strict";
import sharp from "sharp";
import { MAX_IMAGE_BYTES, MAX_IMAGE_SIDE } from "./image-storage";
import { colourOf, photo, photoServer, type Colour } from "./photo-standin";
import { watcherFile } from "./whatsapp";
import type { Picture } from "./whatsapp-actions";
import { photosToShow, PICTURES, withPhotos } from "./whatsapp-pictures";

const colours: Colour[] = ["red", "green", "blue", "yellow", "purple", "black"];
const album = Object.fromEntries(await Promise.all(colours.map(async (c) => [c, await photo(c)] as const))) as Record<Colour, Awaited<ReturnType<typeof photo>>>;
const watcher = await photoServer(...Object.values(album));
const fetch = (key: string): Promise<Buffer> => watcherFile(watcher.url, key, "the-secret");

interface M { id: string; text: string; picture?: Picture }
const said = (id: string, text: string, colour?: Colour): M => ({ id, text: [colour && "[a photo]", text].filter(Boolean).join("\n"), ...(colour ? { picture: album[colour].picture } : {}) });
const named = (keys: string[]): string[] => keys.map((k) => colours.find((c) => album[c].picture.key === k)!);
const shown = async (images: Array<{ name: string; type: string; data: string }>): Promise<string[]> => Promise.all(images.map(async (i) => `${i.name} ${i.type} ${await colourOf(Buffer.from(i.data, "base64"))}`));

// The turn runner logs nothing here; what this module says about a photo it couldn't show is checked below.
const logs: string[] = [];
const log = console.error;
console.error = (...a: unknown[]) => { logs.push(a.join(" ")); };

try {
  assert.equal(PICTURES, 4);

  // ── which ones: those in the messages it answers, then the newest others ──
  const thread = [said("1", "", "red"), said("2", "", "green"), said("3", "look", "blue"), said("4", "hi"), said("5", "", "yellow"), said("6", "", "purple"), said("7", "and this?", "black")];
  const answers = (...ids: string[]) => (m: M): boolean => ids.includes(m.id);
  assert.deepEqual(named(photosToShow(thread, answers("7"))), ["black", "purple", "yellow", "blue"], "the newest");
  assert.deepEqual(named(photosToShow(thread, answers("1"))), ["red", "black", "purple", "yellow"], "an old one that is asked about comes before newer ones");
  assert.deepEqual(named(photosToShow(thread, answers("1", "2", "4"))), ["green", "red", "black", "purple"]);
  assert.deepEqual(named(photosToShow(thread, () => true)), ["black", "purple", "yellow", "blue"], "more than four asked about: the newest of them");
  assert.deepEqual(named(photosToShow([said("1", "", "red"), said("2", "", "green"), said("3", "again", "red")], answers("3"))), ["red", "green"], "a photo sent twice counts once");
  assert.deepEqual(photosToShow([said("1", "hi")], () => true), []);

  // ── what Claude reads, and what goes along: numbered in the order of the messages ──
  {
    const { messages, images } = await withPhotos(thread, { asked: answers("1"), fetch });
    assert.deepEqual(messages.map((m) => m.text), [
      "[a photo, shown to you as Photo 1]", "[a photo, not shown to you: 4 at a time is the most]", "[a photo, not shown to you: 4 at a time is the most]\nlook", "hi",
      "[a photo, shown to you as Photo 2]", "[a photo, shown to you as Photo 3]", "[a photo, shown to you as Photo 4]\nand this?",
    ]);
    assert.deepEqual(await shown(images), ["Photo 1 image/webp red", "Photo 2 image/webp yellow", "Photo 3 image/webp purple", "Photo 4 image/webp black"], "each name goes with its own photo");
    for (const i of images) {
      const file = Buffer.from(i.data, "base64");
      const { width = 0, height = 0 } = await sharp(file).metadata();
      assert.ok(file.length <= MAX_IMAGE_BYTES && Math.max(width, height) === MAX_IMAGE_SIDE, `${width}x${height}, ${file.length} bytes`);
    }
    assert.equal(thread[0]!.text, "[a photo]", "the messages it was given stay as they are");
    assert.deepEqual(named(watcher.asked.map((a) => a.key)).sort(), ["black", "purple", "red", "yellow"], "only the photos that go along are fetched");
    assert.ok(watcher.asked.every((a) => a.secret === "the-secret"));
  }
  {
    const twice = await withPhotos([said("1", "", "red"), said("2", "that one", "red")], { asked: () => true, fetch });
    assert.deepEqual([twice.messages.map((m) => m.text), await shown(twice.images)], [["[a photo, shown to you as Photo 1]", "[a photo, shown to you as Photo 1]\nthat one"], ["Photo 1 image/webp red"]]);
  }

  // ── only among the messages Claude reads ──
  {
    watcher.asked.length = 0;
    const { images } = await withPhotos(thread, { among: thread.slice(5), asked: answers("7"), fetch });
    assert.deepEqual(await shown(images), ["Photo 1 image/webp purple", "Photo 2 image/webp black"]);
    assert.equal(watcher.asked.length, 2);
  }

  // ── one that can't be had: its message says so, and the others keep names in a row ──
  assert.deepEqual(logs, []);
  {
    const gone: M = { id: "x", text: "[a photo]\n(reply to: the total) is this right?", picture: { key: `${"0".repeat(64)}.jpg`, type: "image/jpeg" } };
    const { messages, images } = await withPhotos([said("1", "", "red"), gone, said("3", "", "blue")], { asked: () => true, fetch });
    assert.deepEqual(messages.map((m) => m.text), ["[a photo, shown to you as Photo 1]", "[a photo, which Mana can't see yet]\n(reply to: the total) is this right?", "[a photo, shown to you as Photo 2]"]);
    assert.deepEqual(await shown(images), ["Photo 1 image/webp red", "Photo 2 image/webp blue"]);
    assert.deepEqual(logs.splice(0), ["[whatsapp:pictures] a photo can't be shown: the watcher answered 404"], "what went wrong, and nothing of the photo or the chat");
  }
  for (const [why, broken] of Object.entries<(key: string) => Promise<Buffer>>({
    "not a picture": async () => Buffer.from("not a picture"),
    "cut short": async (key) => (await fetch(key)).subarray(0, 200),
    empty: async () => Buffer.alloc(0),
    "no watcher": () => watcherFile("http://127.0.0.1:9", album.red.picture.key, ""),
    "throws at once": () => { throw new Error("no"); },
  })) {
    const { messages, images } = await withPhotos([said("1", "is this ripe?", "red"), said("2", "hello")], { asked: () => true, fetch: broken });
    assert.deepEqual([messages.map((m) => m.text), images], [["[a photo, which Mana can't see yet]\nis this ripe?", "hello"], []], why);
    assert.equal(logs.splice(0).length, 1, why);
  }

  // ── a chat without photos, and a watcher that marks one differently ──
  {
    watcher.asked.length = 0;
    const plain = [said("1", "hi"), said("2", "[a photo] is what I'd send")];
    const { messages, images } = await withPhotos(plain, { asked: () => true, fetch });
    assert.deepEqual([messages, images, watcher.asked], [plain, [], []], "nothing changes, and words that look like a mark are only words");
    const unmarked = await withPhotos([{ id: "1", text: "is this ripe?", picture: album.red.picture }, { id: "2", text: "", picture: album.blue.picture }], { asked: () => true, fetch });
    assert.deepEqual(unmarked.messages.map((m) => m.text), ["[a photo, shown to you as Photo 1]\nis this ripe?", "[a photo, shown to you as Photo 2]"]);
  }
} finally { console.error = log; watcher.close(); }
console.log("whatsapp pictures: which four go, their names in order, one that can't be had, and nothing else touched passed");
