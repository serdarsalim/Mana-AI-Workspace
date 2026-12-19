// Chats whose names hold emoji (lib/title.mjs, and the page scripts in lib/wa.mjs that compare titles). WhatsApp
// Web keeps a title as text in the chat list's title attribute and draws it in the open chat's header with each
// emoji as <img alt>, whose alt may lack the emoji's variation selector. A header read with textContent says "Sam"
// for "Sam ❤️": the pick test below fails that way ("clicked-no-title") on the page scripts before lib/title.mjs.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { titleKey, sameTitle, searchText, titleText } from "../lib/title.mjs";
import * as wa from "../lib/wa.mjs";
import { El, runPage, PAGE_GLOBALS } from "./fake-dom.mjs";

const HEART = "❤️"; // ❤️ as a name is typed, with its variation selector
const BARE_HEART = "❤"; // ❤ as an image's alt may write it
const BROKEN_HEART = "\u{1f494}"; // 💔
const TR = "\u{1f1f9}\u{1f1f7}"; // 🇹🇷, a flag: two regional letters
const SG = "\u{1f1f8}\u{1f1ec}"; // 🇸🇬
const FAMILY = "\u{1f468}‍\u{1f469}‍\u{1f467}"; // 👨‍👩‍👧, three emoji joined by ZWJ
const UNJOINED = "\u{1f468}\u{1f469}\u{1f467}"; // the same three without their joiners
const CODER = "\u{1f469}\u{1f3fd}‍\u{1f4bb}"; // 👩🏽‍💻, a skin tone and a ZWJ
const RAINBOW = "\u{1f3f3}️‍\u{1f308}"; // 🏳️‍🌈, a selector and a ZWJ
const PARTY = "\u{1f389}"; // 🎉

const EMOJI_RUN = /([\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}‍️]+)/u;

// A title as WhatsApp Web draws it: its text, and each run of emoji as an image whose alt lacks the selector.
const draw = (title) => title.split(EMOJI_RUN).filter(Boolean)
  .map((part) => (EMOJI_RUN.test(part) ? new El("img", { alt: part.replace(/️/g, ""), class: "emoji", draggable: "false" }) : part));

// A page with a chat open whose header draws title as WhatsApp Web does today: no title attribute.
function header(title) {
  const head = new El("header", {}, [new El("div", { "data-testid": "conversation-info-header" }, [
    new El("span", { dir: "auto", "data-testid": "conversation-info-header-chat-title" }, draw(title)),
  ])]);
  return new El("html", {}, [new El("body", {}, [new El("div", { id: "main" }, [head])])]);
}

test("sameTitle: one title however the page draws its emoji; names that differ stay apart", () => {
  assert.equal(sameTitle(`Sam ${HEART}`, `Sam ${BARE_HEART}`), true, "an alt without the variation selector");
  assert.equal(sameTitle(`Sam ${HEART}`, "Sam"), false, "Sam and Sam ❤️ are two chats");
  assert.equal(sameTitle("Sam", `Sam ${HEART}`), false);
  assert.equal(sameTitle(`Sam ${HEART}`, `Sam ${BROKEN_HEART}`), false, "another emoji is another name");
  // Flags.
  assert.equal(sameTitle(`Ahmet ${TR}`, `Ahmet ${TR}`), true);
  assert.equal(sameTitle(`Ahmet ${TR}`, `Ahmet ${SG}`), false, "two Ahmets told apart by their flags");
  assert.equal(sameTitle(`Ahmet ${TR}`, "Ahmet"), false);
  // ZWJ sequences, with and without their joiners and selectors.
  assert.equal(sameTitle(`${FAMILY} Aile`, `${UNJOINED} Aile`), true);
  assert.equal(sameTitle(`Elif ${CODER}`, "Elif \u{1f469}\u{1f3fd}\u{1f4bb}"), true);
  assert.equal(sameTitle(`Elif ${CODER}`, "Elif \u{1f469}\u{1f4bb}"), false, "a skin tone is part of the name");
  assert.equal(sameTitle(`${RAINBOW} Ekip`, "\u{1f3f3}‍\u{1f308} Ekip"), true);
  // Names that are only emoji.
  assert.equal(sameTitle(HEART, BARE_HEART), true);
  assert.equal(sameTitle(TR, TR), true);
  assert.equal(sameTitle(TR, SG), false);
  assert.equal(sameTitle(FAMILY, UNJOINED), true);
  assert.equal(sameTitle(`${PARTY}${PARTY}`, PARTY), false);
  // Spaces, zero-width characters, direction marks, composed letters.
  assert.equal(sameTitle(`  Sam  ${HEART} `, `Sam ${HEART}`), true);
  assert.equal(sameTitle(`‪Sam ${HEART}‬`, `Sam ${HEART}`), true);
  assert.equal(sameTitle(`Sam​ ${HEART}`, `Sam ${HEART}`), true);
  assert.equal(sameTitle("Gül", "Gül"), true, "NFC");
  assert.equal(sameTitle("sam", "Sam"), false, "WhatsApp writes a title one way: case counts");
  // An unsaved contact's title is its number, spaced either way.
  assert.equal(sameTitle("+46 70 000 00 00", "+46 70-000 00 00"), true);
  assert.equal(sameTitle("+46 70 000 00 00", "+46 70 000 00 01"), false);
  assert.equal(sameTitle("12", "1 2"), false, "too short to be a number");
  // Nothing is no title.
  assert.equal(sameTitle("", ""), false);
  assert.equal(sameTitle(null, undefined), false);
  assert.equal(sameTitle(`️`, `‍`), false);
  assert.equal(titleKey(`  Sam  ${HEART}  `), `Sam ${BARE_HEART}`);
});

test("searchText: a title's longest stretch without emoji, else the title as it is", () => {
  assert.equal(searchText(`Sam ${HEART}`), "Sam");
  assert.equal(searchText(`${HEART} Sam Lila`), "Sam Lila");
  assert.equal(searchText(`Ahmet ${TR} SG`), "Ahmet");
  assert.equal(searchText(`${FAMILY} Aile`), "Aile");
  assert.equal(searchText(`Elif ${CODER}`), "Elif");
  assert.equal(searchText(`${RAINBOW} Ekip`), "Ekip");
  assert.equal(searchText(`Sam${HEART}Lila`), "Lila");
  assert.equal(searchText(`Mom ${HEART} Dad`), "Mom", "equally long: the first");
  assert.equal(searchText("Alex’s Mana"), "Alex’s Mana", "no emoji: the title itself");
  assert.equal(searchText("+46 70 000 00 00"), "+46 70 000 00 00");
  assert.equal(searchText("Ali  Veli"), "Ali  Veli", "no emoji: not a character changed");
  const indic = "क्‍षमा"; // a Devanagari word with a joiner inside it
  assert.equal(searchText(indic), indic, "a joiner inside a word isn't an emoji");
  assert.equal(searchText(`${indic} ${HEART}`), indic);
  assert.equal(searchText(`\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f} Scot`), "Scot", "a flag made of tags");
  // Only emoji: typed as they are, selector and joiners kept.
  assert.equal(searchText(HEART), HEART);
  assert.equal(searchText(TR), TR);
  assert.equal(searchText(` ${FAMILY} `), FAMILY);
});

test("titleText: emoji drawn as images read as their alt text; icons are left out", () => {
  assert.equal(titleText(new El("span", {}, ["Sam ", new El("img", { alt: HEART })])), `Sam ${HEART}`);
  assert.equal(titleText(new El("span", {}, [new El("img", { "data-plain-text": TR })])), TR, "no alt: data-plain-text");
  assert.equal(titleText(new El("span", {}, ["Ops ", new El("svg", {}, [new El("title", {}, ["muted"])])])), "Ops ");
  assert.equal(titleText(new El("span", {}, [new El("span", {}, [new El("img", { alt: "\u{1f468}" }), "‍", new El("img", { alt: "\u{1f469}" })]), " Aile"])), "\u{1f468}‍\u{1f469} Aile");
  assert.equal(titleText(null), "");
});

test("the open chat's header: JS_IS_OPEN and JS_CHAT_FACTS read a title whose emoji are images", () => {
  const sam = header(`Sam ${HEART}`);
  assert.equal(runPage(wa.JS_IS_OPEN(`Sam ${HEART}`), sam), true, "the list's title against the header's image without its selector");
  assert.equal(runPage(wa.JS_IS_OPEN(`Sam ${BARE_HEART}`), sam), true);
  assert.equal(runPage(wa.JS_IS_OPEN("Sam"), sam), false, "a chat called Sam isn't Sam ❤️");
  assert.equal(runPage(wa.JS_CHAT_FACTS, sam).title, `Sam ${BARE_HEART}`, "not just Sam");
  for (const title of [`Ahmet ${TR}`, `${FAMILY} Aile`, `Elif ${CODER}`, `${RAINBOW} Ekip`, HEART, TR, FAMILY]) {
    const doc = header(title);
    assert.equal(runPage(wa.JS_IS_OPEN(title), doc), true, title);
    assert.equal(sameTitle(runPage(wa.JS_CHAT_FACTS, doc).title, title), true, title);
  }
  assert.equal(runPage(wa.JS_IS_OPEN(`Ahmet ${SG}`), header(`Ahmet ${TR}`)), false);
  assert.equal(runPage(wa.JS_IS_OPEN(SG), header(TR)), false);
  // A header that does carry a title attribute still counts by it.
  const old = new El("html", {}, [new El("div", { id: "main" }, [new El("header", {}, [new El("span", { title: `Sam ${HEART}`, dir: "auto" }, draw(`Sam ${HEART}`))])])]);
  assert.equal(runPage(wa.JS_IS_OPEN(`Sam ${HEART}`), old), true);
});

// WhatsApp Web's search for JS_OPEN_CHAT: the chat list's search box, its results (each a row whose span carries the
// title as text and draws it with images), and the header a click opens. The search finds a chat when each word
// typed starts a word of its title, split at spaces only (also: other words it's found by, as WhatsApp finds a
// number by its contact's own name); opens: the chat a click shows instead (another chat opened).
function whatsApp(chats) {
  const typed = [];
  const doc = { activeElement: null };
  const box = new El("div", { contenteditable: "true", "data-tab": "3" });
  const list = new El("div", { role: "grid", "aria-label": "Search results." });
  const side = new El("div", { id: "side" }, [box, new El("div", { id: "pane-side" }, [list])]);
  const head = new El("header");
  const root = new El("html", {}, [new El("body", {}, [new El("div", { id: "app" }, [side, new El("div", { id: "main" }, [head])])])]);
  box.focus = () => { doc.activeElement = box; };
  const open = (title) => {
    head.childNodes = [];
    head.append(new El("div", {}, [new El("span", { dir: "auto" }, draw(title))]));
  };
  const show = (q) => {
    list.childNodes = [];
    const want = q.toLowerCase().split(/\s+/).filter(Boolean);
    for (const c of want.length ? chats : []) {
      const words = `${c.title} ${c.also || ""}`.toLowerCase().split(/\s+/);
      if (!want.every((w) => words.some((x) => x.startsWith(w)))) continue;
      const span = new El("span", { title: c.title, dir: "auto" }, draw(c.title));
      span.on = { click: () => open(c.opens ?? c.title) };
      list.append(new El("div", { role: "listitem" }, [new El("div", {}, [span, new El("span", {}, [c.preview || "Okay"])])]));
    }
  };
  Object.assign(doc, {
    querySelector: (s) => root.querySelector(s),
    querySelectorAll: (s) => root.querySelectorAll(s),
    execCommand(cmd, _ui, value) {
      if (doc.activeElement !== box) return false;
      if (cmd === "insertText") { typed.push(value); show(value); }
      if (cmd === "delete") show("");
      return true;
    },
  });
  const run = (name, o = {}) => runPage(wa.JS_OPEN_CHAT(name, { tick: 1, ...o }), doc, undefined, PAGE_GLOBALS);
  return { run, typed, head, list };
}

// What Alex's search for "Sam" showed on 2026-12-09, names made up but the emoji's.
const SAM_SEARCH = [
  { title: `Sam ${HEART}` },
  { title: "+46 70 000 00 00", also: "Samuel" },
  { title: "Kerem Samsa" },
  { title: "Sam" },
  { title: "Kerem Samsa" },
];

test("Recent chats read the visible list without opening rows and reject stale or indistinguishable picks", async () => {
  const head = new El("header");
  const pane = new El("div", { id: "pane-side" });
  const box = new El("div", { contenteditable: "true", "data-tab": "3" });
  const doc = new El("html", {}, [new El("div", { id: "side" }, [box, pane]), new El("div", { id: "main" }, [head])]);
  const clicks = [];
  const row = (preview) => {
    const span = new El("span", { title: "Sam" }, ["Sam"]);
    const el = new El("div", { role: "row" }, [span, new El("span", {}, [preview]), new El("span", {}, ["12:03"])]);
    span.on = { click: () => {
      clicks.push(preview);
      el.attrs["aria-selected"] = "true";
      head.append(new El("span", { dir: "auto" }, ["Sam"]));
    } };
    return el;
  };
  const first = row("From first");
  const second = row("From second");
  pane.append(first, second);
  const globals = { ...PAGE_GLOBALS, window: {} };
  const recent = () => runPage(wa.JS_RECENT_CHATS, doc, undefined, globals);
  const pick = (r) => runPage(wa.JS_OPEN_RECENT_CHAT(r.name, r.index, r.browseKey, { tick: 1 }), doc, undefined, globals);
  const results = recent().results;
  assert.deepEqual(results.map((r) => [r.name, r.preview, r.time]), [["Sam", "From first", "12:03"], ["Sam", "From second", "12:03"]]);
  assert.notEqual(results[0].browseKey, results[1].browseKey);
  assert.deepEqual(recent().results, results, "a new browse keeps the same keys for unchanged DOM rows");
  assert.deepEqual(clicks, []);

  first.remove();
  pane.append(first);
  assert.equal((await pick(results[0])).result, "no-candidate", "two same-title chats swapped positions");
  assert.deepEqual(clicks, []);
  assert.equal((await pick(recent().results[0])).result, "opened");
  assert.deepEqual(clicks, ["From second"]);

  pane.append(row("From second"));
  assert.equal((await pick(recent().results[0])).result, "ambiguous");
  assert.deepEqual(clicks, ["From second"]);

  box.append("query");
  assert.equal(recent().result, "no-recent", "search results aren't the recent list");
});

test("JS_OPEN_CHAT: Add chat's pick of a chat whose name has an emoji opens it", async () => {
  const w = whatsApp(SAM_SEARCH);
  const r = await w.run("Sam", { index: 0, force: true, any: true });
  assert.deepEqual([r.result, r.count, r.title, r.typed], ["opened", 5, `Sam ${HEART}`, "Sam"], "was clicked-no-title: the header read as Sam");
  assert.deepEqual(w.typed, ["Sam"], "the search as Alex typed it");
  assert.equal(w.list.childNodes.length, 0, "the search box is emptied after");
  const plain = await w.run("Sam", { index: 3, force: true, any: true });
  assert.deepEqual([plain.result, plain.title], ["opened", "Sam"]);
});

test("JS_OPEN_CHAT: a read by a title with emoji types its words, and opens only the chat with the whole title", async () => {
  const w = whatsApp(SAM_SEARCH);
  const r = await w.run(`Sam ${HEART}`, { force: true });
  assert.deepEqual([r.result, r.count, r.title], ["opened", 1, `Sam ${HEART}`], "Sam without the heart isn't counted");
  assert.deepEqual(w.typed, ["Sam"], "typed without the emoji");
  const already = await w.run(`Sam ${HEART}`);
  assert.deepEqual([already.result, already.typed], ["already", ""], "its header shows it: nothing typed");
  const plain = await w.run("Sam", { force: true });
  assert.deepEqual([plain.result, plain.count, plain.title], ["opened", 1, "Sam"], "Sam ❤️ isn't counted as Sam");
  // Flags, joiners, a skin tone, a name that is only emoji.
  const more = whatsApp([{ title: `Ahmet ${TR}` }, { title: `Ahmet ${SG}` }, { title: `${FAMILY} Aile` }, { title: `Elif ${CODER}` }, { title: TR }, { title: `${RAINBOW} Ekip` }]);
  for (const [title, typed] of [[`Ahmet ${SG}`, "Ahmet"], [`${FAMILY} Aile`, "Aile"], [`Elif ${CODER}`, "Elif"], [TR, TR], [`${RAINBOW} Ekip`, "Ekip"]]) {
    more.typed.length = 0;
    const o = await more.run(title, { force: true });
    assert.deepEqual([o.result, o.count, o.title], ["opened", 1, title], title);
    assert.deepEqual(more.typed, [typed], title);
  }
});

test("JS_OPEN_CHAT: a title whose words the search doesn't find is typed as it is next", async () => {
  // The emoji is part of the word: "Sam" starts no word of "❤️Sam".
  const w = whatsApp([{ title: `${HEART}Sam` }]);
  const r = await w.run(`${HEART}Sam`, { force: true });
  assert.deepEqual([r.result, r.typed], ["opened", `${HEART}Sam`]);
  assert.deepEqual(w.typed, ["Sam", `${HEART}Sam`]);
  const none = await whatsApp([]).run(`Sam ${HEART}`, { force: true });
  assert.deepEqual([none.result, none.count], ["not-found", 0]);
});

test("JS_OPEN_CHAT: a click that shows another chat says which, for the log", async () => {
  const w = whatsApp([{ title: `Sam ${HEART}`, opens: "Kerem Samsa" }]);
  const r = await w.run("Sam", { index: 0, force: true, any: true });
  assert.deepEqual([r.result, r.title, r.shown], ["clicked-no-title", `Sam ${HEART}`, "Kerem Samsa"]);
});

test("listening finds a chat's row by a title with emoji, however the list writes them", () => {
  const ROW = (title, outside = false) => {
    const span = new El("span", { title, dir: "auto" }, draw(title));
    return outside ? span : new El("div", { role: "listitem" }, [new El("div", {}, [span, new El("span", {}, ["Okay"])])]);
  };
  const page = (...rows) => new El("html", {}, [new El("div", { id: "side" }, [new El("div", { id: "pane-side" }, [new El("div", { role: "grid" }, rows)])])]);
  const name = `Sam ${HEART}`;
  const rows = runPage(wa.JS_CHAT_ROWS([name, "Sam"]), page(ROW(`Sam ${BARE_HEART}`), ROW("Sam")));
  assert.equal(rows[name], `Sam ${BARE_HEART} Okay`, "the list wrote the heart without its selector");
  assert.equal(rows.Sam, "Sam Okay", "Sam's row is Sam's own");
  assert.equal(runPage(wa.JS_LISTEN_CHECK({ names: [name] }), page(ROW(`Sam ${BARE_HEART}`))), "");
  assert.equal(runPage(wa.JS_LISTEN_CHECK({ names: [name] }), page(ROW("Sam"), ROW(`Sam ${BARE_HEART}`, true))), "lost", "its title drawn outside any row is seen");
});
