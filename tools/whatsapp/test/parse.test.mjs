import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitPrePlain, parsePrePlain, detectDateOrder, PAGE_PARSE } from "../lib/parse.mjs";
import * as wa from "../lib/wa.mjs";
import { El, runPage } from "./fake-dom.mjs";
import { JS_FETCH_VOICE } from "../lib/voice.mjs";

const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();

test("en-GB headers read day first", () => {
  assert.deepEqual(parsePrePlain("[14:05, 07/12/2026] Elif Bilir: "), { ts: at(2026, 12, 7, 14, 5), sender: "Elif Bilir" });
  assert.deepEqual(parsePrePlain("[14:05, 07/12/2026] Elif Bilir: ", "dmy"), { ts: at(2026, 12, 7, 14, 5), sender: "Elif Bilir" });
  assert.equal(parsePrePlain("[09:15, 25/11/2026] X: ", "mdy").ts, at(2026, 11, 25, 9, 15), "a first number over 12 is the day whatever the page says");
});

test("US headers read month first, with a 12-hour clock", () => {
  assert.deepEqual(parsePrePlain("[2:05 PM, 12/7/2026] Elif Bilir: ", "mdy"), { ts: at(2026, 12, 7, 14, 5), sender: "Elif Bilir" });
  assert.equal(parsePrePlain("[2:05 pm, 12/7/2026] Elif: ", "mdy").ts, at(2026, 12, 7, 14, 5), "narrow no-break space and lower case");
  assert.equal(parsePrePlain("[12:30 AM, 12/7/2026] X: ", "mdy").ts, at(2026, 12, 7, 0, 30));
  assert.equal(parsePrePlain("[12:30 PM, 12/7/2026] X: ", "mdy").ts, at(2026, 12, 7, 12, 30));
  assert.equal(parsePrePlain("[09:15, 11/25/2026] X: ", "dmy").ts, at(2026, 11, 25, 9, 15), "a second number over 12 is the day whatever the page says");
});

test("dotted, ISO and two-digit-year headers", () => {
  assert.equal(parsePrePlain("[14:05, 07.12.2026] Elif: ").ts, at(2026, 12, 7, 14, 5));
  assert.equal(parsePrePlain("[14:05, 2026-12-07] Elif: ").ts, at(2026, 12, 7, 14, 5));
  assert.equal(parsePrePlain("[14:05, 07/12/26] Elif: ").ts, at(2026, 12, 7, 14, 5));
  assert.equal(parsePrePlain("‎[14:05, 07/12/2026] Elif: ").ts, at(2026, 12, 7, 14, 5), "direction marks are dropped");
});

test("senders keep their colons; bad headers give ts 0", () => {
  assert.equal(parsePrePlain("[14:05, 07/12/2026] Dr. Who: The Return: ").sender, "Dr. Who: The Return");
  assert.equal(parsePrePlain("[14:05, 07/12/2026] +60 12-345 6789: ").sender, "+60 12-345 6789");
  assert.deepEqual(parsePrePlain("[14:05, 31/02/2026] X: "), { ts: 0, sender: "X" });
  assert.deepEqual(parsePrePlain("[25:05, 07/12/2026] X: "), { ts: 0, sender: "X" });
  assert.deepEqual(parsePrePlain("hello"), { ts: 0, sender: "" });
  assert.deepEqual(parsePrePlain(null), { ts: 0, sender: "" });
  assert.equal(splitPrePlain("[14:05, 07/12/2026]"), null, "no sender, no colon");
});

test("the page's date order comes from the dates that read one way only", () => {
  assert.equal(detectDateOrder(["[10:00, 25/11/2026] a: ", "[10:00, 07/12/2026] b: "]), "dmy");
  assert.equal(detectDateOrder(["[10:00 AM, 11/25/2026] a: ", "[10:00 AM, 12/7/2026] b: "]), "mdy");
  // Only ambiguous dates on screen (a chat that started today, 7 December): en-US's unpadded 12/7 tells
  // month first; padded 07/12 with a clock on 7 December is day first (12 July would be months back and
  // 7 December under the other order is the newest); without a clock it stays unknown.
  assert.equal(detectDateOrder(["[10:18, 12/7/2026] s: ", "[10:33, 12/7/2026] s: "]), "mdy");
  const dec7 = new Date(2026, 11, 7, 10, 40).getTime();
  assert.equal(detectDateOrder(["[10:18, 07/12/2026] s: ", "[10:33, 07/12/2026] s: "], dec7), "dmy");
  assert.equal(detectDateOrder(["[10:18, 12/07/2026] s: "], dec7), "mdy");
  assert.equal(detectDateOrder(["[10:18, 07/12/2026] s: "]), "");
  assert.equal(detectDateOrder(["[10:00, 07/12/2026] a: "]), "");
  assert.equal(detectDateOrder(["[10:00, 2026-12-25] a: "]), "");
  assert.equal(detectDateOrder([]), "");
});

test("PAGE_PARSE is self-contained: the text sent into the page parses like the module", () => {
  const page = new Function(`${PAGE_PARSE}; return { parsePrePlain, detectDateOrder };`)();
  for (const pre of ["[14:05, 07/12/2026] Elif: ", "[2:05 PM, 12/7/2026] Elif: ", "[14:05, 2026-12-07] Elif: "]) {
    assert.deepEqual(page.parsePrePlain(pre, "mdy"), parsePrePlain(pre, "mdy"));
  }
  assert.equal(page.detectDateOrder(["[10:00, 25/11/2026] a: "]), "dmy");
});

// A chat as WhatsApp Web draws it, reduced to what JS_READ_MESSAGES reads.
function message({ id, pre, text, quoted, emoji, link, media, reaction }) {
  const body = [];
  if (pre !== undefined) {
    const meta = [];
    if (quoted) meta.push(new El("div", { "aria-label": "Quoted message", role: "button" }, [new El("span", { class: "quoted-mention" }, [quoted])]));
    if (text !== undefined) meta.push(new El("span", { class: "selectable-text copyable-text", dir: "ltr" }, [new El("span", {}, [text, ...(emoji ? [new El("img", { alt: emoji, src: "data:image/gif;base64,R0lGOD" })] : [])])]));
    body.push(new El("div", { class: "copyable-text", "data-pre-plain-text": pre }, meta));
  }
  if (link) body.push(new El("a", { href: link, class: "selectable-text" }, [link]));
  if (media) body.push(new El("img", { src: "blob:https://web.whatsapp.com/5e1f" }));
  if (reaction) body.push(new El("div", { "data-testid": "reactions-container" }, [new El("img", { alt: reaction })]));
  return new El("div", { role: "row" }, [new El("div", { "data-id": id }, [new El("div", { class: "message" }, body)])]);
}

function chat(rows) {
  const main = new El("div", { id: "main" }, [new El("header", {}, [new El("span", { title: "Automation Check", dir: "auto" }, ["Automation Check"])]), ...rows]);
  return new El("html", {}, [new El("body", {}, [new El("div", { id: "side" }, []), main])]);
}

test("JS_READ_MESSAGES reads a chat: senders, times, replies, emoji, links, own messages, media", () => {
  const G = "120363000000000000@g.us";
  const doc = chat([
    new El("div", { class: "focusable-list-item" }, ["Elif added Ahmet"]), // a system line: no data-id
    message({ id: `false_${G}_3EB0A_601111@c.us`, pre: "[10:02, 25/11/2026] Elif: ", text: "Onay gitmemiş", link: "https://app.hubspot.com/contacts/1/record/0-1/2" }),
    message({ id: `false_${G}_3EB0B_602222@c.us`, pre: "[10:04, 07/12/2026] Murat: ", quoted: "Onay gitmemiş", text: "Bende de ", emoji: "🙏" }),
    message({ id: `true_${G}_3EB0C`, pre: "[10:09, 07/12/2026] Alex Morgan: ", text: "Bakıyorum", reaction: "👍" }),
    message({ id: `false_${G}_3EB0D_603333@c.us`, media: true }), // a photo with no caption: no header
    message({ id: `false_${G}_3EB0E_604444@c.us` }), // nothing readable at all
  ]);
  const rows = runPage(wa.JS_READ_MESSAGES, doc);
  assert.deepEqual(rows, [
    { id: `false_${G}_3EB0A_601111@c.us`, ts: at(2026, 11, 25, 10, 2), sender: "Elif", text: "Onay gitmemiş", links: ["https://app.hubspot.com/contacts/1/record/0-1/2"], out: false },
    { id: `false_${G}_3EB0B_602222@c.us`, ts: at(2026, 12, 7, 10, 4), sender: "Murat", text: "(reply to: Onay gitmemiş) Bende de 🙏", links: [], out: false },
    { id: `true_${G}_3EB0C`, ts: at(2026, 12, 7, 10, 9), sender: "Alex Morgan", text: "Bakıyorum", links: [], out: true, reactions: ["👍"] },
    { id: `false_${G}_3EB0D_603333@c.us`, ts: at(2026, 12, 7, 10, 9), sender: "", text: "[media]", links: [], out: false, attachment: { kind: "image" } },
  ]);
});

// The line WhatsApp Web draws in a forwarded message's bubble, beside its text: its icon, then the word in WhatsApp's language.
const icon = (name) => new El("span", { "aria-hidden": "true" }, [new El("svg", { viewBox: "0 0 24 24" }, [new El("title", {}, [name]), new El("path", {})])]);
const forwardedLine = (word, { named = true, drawn = true } = {}) => new El("div", named ? { "data-testid": "forwarded-header" } : {}, [...(drawn ? [icon("ic-fast-forward")] : []), new El("span", {}, [word])]);
function passedOn(row, line) {
  row.childNodes[0].append(line);
  return row;
}

// A long message: its start, then the button that shows the next part, named in the page whatever its word is.
function longMessage(id, parts, word = "Read more") {
  const row = message({ id, pre: "[10:02, 07/12/2026] Elif: ", text: parts[0] });
  const text = row.querySelector(".selectable-text").childNodes[0];
  const button = new El("div", { role: "button", "data-testid": "caption-read-more-button" }, [word]);
  let shown = 1;
  button.on = { click: () => {
    text.childNodes = [];
    text.append(parts[shown++]);
    if (shown >= parts.length) button.remove();
  } };
  row.querySelector("[data-pre-plain-text]").append(button);
  return row;
}

test("JS_READ_MORE: long messages are opened before they're read, in any language, in as many steps as they take", async () => {
  const doc = chat([longMessage("long", ["The start…", "The start and the question?"]), message({ id: "short", pre: "[10:03, 07/12/2026] Elif: ", text: "Read more" }), longMessage("steps", ["Bir…", "Bir iki…", "Bir iki üç"], "Devamını oku")]);
  const texts = () => runPage(wa.JS_READ_MESSAGES, doc).map((r) => r.text);
  assert.deepEqual(texts(), ["The start…", "Read more", "Bir…"], "the button's word is no part of the message");
  assert.deepEqual(await runPage(wa.JS_READ_MORE, doc), { pressed: 3, left: 0 });
  assert.deepEqual(texts(), ["The start and the question?", "Read more", "Bir iki üç"]);
  assert.deepEqual(await runPage(wa.JS_READ_MORE, doc), { pressed: 0, left: 0 });
});

test("JS_READ_MESSAGES: a forwarded message, by WhatsApp's own name for its mark, in any language", () => {
  const pre = "[10:02, 07/12/2026] Alex: ";
  const photo = (id, button) => { const r = message({ id, media: true }); r.childNodes[0].append(new El("div", { role: "button", "aria-label": "Forward media" }, [new El("span", { "data-icon": "forward-refreshed" }), icon(button)])); return r; };
  const rows = runPage(wa.JS_READ_MESSAGES, chat([
    passedOn(message({ id: "text", pre, text: "Can we move the call?" }), forwardedLine("Forwarded")),
    passedOn(message({ id: "turkish", pre, text: "Toplantı kaçta?" }), forwardedLine("Birçok kez iletildi")),
    passedOn(voiceNote("voice", { time: "10:03" }), forwardedLine("Forwarded")),
    passedOn(photo("photo", "ic-forward"), forwardedLine("Forwarded")),
    passedOn(message({ id: "no-icon", pre, text: "And Friday?" }), forwardedLine("Forwarded", { drawn: false })), // either one is enough: the line's name
    passedOn(message({ id: "no-name", pre, text: "Is it still on?" }), forwardedLine("Forwarded", { named: false })), // or its icon
    message({ id: "his", pre, text: "Forwarded you the invoice, ic-fast-forward it" }),
    photo("his-photo", "ic-forward"), // the button that forwards a photo isn't the mark
    message({ id: "answer", pre, quoted: "Forwarded", text: "yes" }),
  ]));
  assert.deepEqual(rows.map((r) => [r.id, r.text, r.forwarded]), [
    ["text", "Can we move the call?", true], ["turkish", "Toplantı kaçta?", true], ["voice", "[voice note]", true], ["photo", "[media]", true], ["no-icon", "And Friday?", true], ["no-name", "Is it still on?", true],
    ["his", "Forwarded you the invoice, ic-fast-forward it", undefined], ["his-photo", "[media]", undefined], ["answer", "(reply to: Forwarded) yes", undefined],
  ], "marked, and the word itself is never part of what was written");
});

test("JS_READ_MESSAGES: a page of US dates, and the browser's language when every date reads both ways", () => {
  const us = chat([
    message({ id: "false_a", pre: "[9:00 AM, 11/25/2026] A: ", text: "one" }),
    message({ id: "false_b", pre: "[2:05 PM, 12/7/2026] B: ", text: "two" }),
  ]);
  assert.deepEqual(runPage(wa.JS_READ_MESSAGES, us).map((r) => r.ts), [at(2026, 11, 25, 9, 0), at(2026, 12, 7, 14, 5)]);
  const both = chat([message({ id: "false_c", pre: "[2:05 PM, 12/7/2026] C: ", text: "three" })]);
  // 12/7 without zero-padding is en-US's way of writing it, whatever the browser's language says
  // (WhatsApp Web wrote 12/7/2026 in an en-GB Chrome on 2026-12-07 and the watcher took it for July).
  assert.equal(runPage(wa.JS_READ_MESSAGES, both, { language: "en-US" })[0].ts, at(2026, 12, 7, 14, 5));
  assert.equal(runPage(wa.JS_READ_MESSAGES, both, { language: "en-GB" })[0].ts, at(2026, 12, 7, 14, 5));
  // Padded 07/12 reads day first: 12 July would be months behind the page's clock.
  const padded = chat([message({ id: "false_d", pre: "[14:05, 07/12/2026] D: ", text: "four" })]);
  assert.equal(runPage(wa.JS_READ_MESSAGES, padded, { language: "en-GB" })[0].ts, at(2026, 12, 7, 14, 5));
});

test("JS_IS_OPEN checks the open chat's header", () => {
  const doc = chat([]);
  assert.equal(runPage(wa.JS_IS_OPEN("Automation Check"), doc), true);
  assert.equal(runPage(wa.JS_IS_OPEN(" Automation Check "), doc), true);
  assert.equal(runPage(wa.JS_IS_OPEN("Another Group"), doc), false);
});

test("every page script compiles, none of them can send, and none asks WhatsApp Web's own modules", () => {
  const scripts = { JS_STATE: wa.JS_STATE, JS_QR_RECT: wa.JS_QR_RECT, JS_QR_RELOAD: wa.JS_QR_RELOAD, JS_READ_MESSAGES: wa.JS_READ_MESSAGES, JS_READ_MORE: wa.JS_READ_MORE, JS_IS_OPEN: wa.JS_IS_OPEN('A "quoted" `name` ${x}'), JS_OPEN_CHAT: wa.JS_OPEN_CHAT('A "quoted" `name` ${x}', { index: 2, any: true }), JS_FETCH_VOICE: JS_FETCH_VOICE('3B6C "quoted" `id` ${x}'),
    JS_CHAT_FACTS: wa.JS_CHAT_FACTS, JS_CONTACT_INFO_TARGET: wa.JS_CONTACT_INFO_TARGET, JS_CONTACT_INFO: wa.JS_CONTACT_INFO, JS_SEARCH: wa.JS_SEARCH('A "quoted" `name` ${x}') };
  for (const [name, src] of Object.entries(scripts)) {
    assert.doesNotThrow(() => new Function(`return ${src};`), name);
    assert.doesNotMatch(src, /KeyboardEvent|"Enter"|'Enter'|data-icon=["']?send|footer [^"']*contenteditable/i, `${name} must not send or type into a chat`);
    assert.doesNotMatch(src, /\brequire\b|webpack|__d\b|\bStore\b|\bmR\b/, `${name} reads only what the page shows (docs/decisions/0024, 0025)`);
  }
  // The scripts that type do so only in the chat list's search box, never in the open chat.
  for (const src of [wa.JS_OPEN_CHAT("x"), wa.JS_SEARCH("x")]) {
    assert.match(src, /#side div\[contenteditable="true"\]\[data-tab="3"\]/);
    assert.match(src, /!el\.closest\("#main, footer"\)/);
  }
  // The contact info is closed with its own button: Escape would close the chat.
  assert.doesNotMatch(wa.JS_CONTACT_INFO, /Escape/);
  assert.doesNotMatch(wa.JS_CONTACT_INFO_TARGET, /Escape/);
  // WhatsApp Web ignores a page script's click on the header, so the target script only says where to click.
  assert.doesNotMatch(wa.JS_CONTACT_INFO_TARGET, /header[^\n]*\.click\(\)/);
});

// Today's WhatsApp Web (December 2026): bare message ids, a voice note's player and slider, the time and
// delivery mark in the bubble's corner (data-testid msg-meta), no data-pre-plain-text on a voice note.
const pad = (n) => String(n).padStart(2, "0");
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const header = (d, who) => `[${hhmm(d)}, ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}] ${who}: `;
// What the reader makes of a corner time: today at that time, yesterday when that's ahead of now.
const asToday = (d) => { const t = new Date(); t.setHours(d.getHours(), d.getMinutes(), 0, 0); if (t.getTime() > Date.now() + 60_000) t.setDate(t.getDate() - 1); return t.getTime(); };
const minute = (d) => { const t = new Date(d); t.setSeconds(0, 0); return t.getTime(); };

function corner(time, mark) {
  return new El("div", { "data-testid": "msg-meta" }, [new El("span", { dir: "auto" }, [new El("span", {}, [time])]), ...(mark ? [new El("div", {}, [new El("span", { "aria-hidden": "false", "aria-label": ` ${mark} ` })])] : [])]);
}

function voiceNote(id, { time, mark, length = "0:42", label } = {}) {
  const secs = length.split(":").reduce((a, b) => a * 60 + Number(b), 0);
  return new El("div", { role: "row" }, [new El("div", { tabindex: "-1", "data-id": id, "data-testid": `conv-msg-${id}` }, [
    ...(label ? [new El("span", { "aria-label": `${label}:` }, [label])] : []),
    new El("div", { "data-testid": "ptt_audio_body" }, [
      new El("button", { "aria-label": "Play voice message", type: "button" }),
      new El("span", { "aria-label": "Voice message" }),
      new El("div", { "aria-hidden": "true" }, [length]),
      new El("div", { role: "slider", "aria-label": "Voice note progress slider", "aria-valuetext": `0:00/${length}`, "aria-valuemax": String(secs) }),
      new El("button", { "aria-label": "Change playback speed, currently 1×", type: "button" }, ["1×"]),
    ]),
    ...(time ? [corner(time, mark)] : []),
  ])]);
}

test("JS_READ_MESSAGES: voice notes in today's WhatsApp Web, with their length, side and sender", () => {
  const twoAgo = new Date(Date.now() - 2 * 60_000);
  const doc = chat([
    message({ id: "2ABDE4EF6F998CFA2A8E", pre: header(twoAgo, "Elif"), text: "Bir sorun var" }),
    voiceNote("2AC030DD13B9DEFCFBAD", { time: hhmm(twoAgo) }), // Elif again: WhatsApp doesn't repeat the name
    voiceNote("3B6CFEDF157CEFE571C2", { time: hhmm(twoAgo), mark: "Delivered", length: "2:48" }), // Alex's own
    voiceNote("2A77136BAABEC0C43215", { time: hhmm(twoAgo), label: "Murat", length: "1:05" }), // a group's first bubble names its sender
    message({ id: "false_old_3EB0D", media: true }), // a photo still reads as [media]
  ]);
  const rows = runPage(wa.JS_READ_MESSAGES, doc);
  const ts = asToday(twoAgo);
  assert.deepEqual(rows, [
    { id: "2ABDE4EF6F998CFA2A8E", ts: minute(twoAgo), sender: "Elif", text: "Bir sorun var", links: [], out: false },
    { id: "2AC030DD13B9DEFCFBAD", ts, sender: "Elif", text: "[voice note]", links: [], out: false, voice: true, duration: "0:42" },
    { id: "3B6CFEDF157CEFE571C2", ts, sender: "", text: "[voice note]", links: [], out: true, voice: true, duration: "2:48" },
    { id: "2A77136BAABEC0C43215", ts, sender: "Murat", text: "[voice note]", links: [], out: false, voice: true, duration: "1:05" },
    { id: "false_old_3EB0D", ts, sender: "Murat", text: "[media]", links: [], out: false, attachment: { kind: "image" } },
  ]);
});

test("JS_READ_MESSAGES: a voice note after a quiet night is dated by its own corner, not the night before", () => {
  // The row before is three days old. Dated like that row, a fresh note would be skipped as history.
  const old = new Date(Date.now() - 3 * 86_400_000);
  const twoAgo = new Date(Date.now() - 2 * 60_000);
  const doc = chat([
    message({ id: "false_a", pre: header(old, "Elif"), text: "Teşekkürler" }),
    voiceNote("2AC0", { time: hhmm(twoAgo) }),
    voiceNote("2AC1", {}), // no corner time to read: the time of the row before
  ]);
  const rows = runPage(wa.JS_READ_MESSAGES, doc);
  assert.equal(rows[1].ts, asToday(twoAgo));
  assert.equal(rows[2].ts, rows[1].ts);
  assert.deepEqual(rows.map((r) => r.out), [false, false, false]);
});

test("JS_READ_MESSAGES: an older build's voice note (audio-play icon) and a delivery mark on a text", () => {
  const twoAgo = new Date(Date.now() - 2 * 60_000);
  const older = new El("div", { role: "row" }, [new El("div", { "data-id": "false_g@g.us_3EB0F_601@c.us" }, [new El("span", { "data-icon": "audio-play" }), new El("span", { "data-icon": "ptt-status" })])]);
  const mine = message({ id: "3B8142CA72DD69CF9867", pre: header(twoAgo, "Alex Morgan"), text: "Bakıyorum" });
  mine.childNodes[0].append(corner(hhmm(twoAgo), "Read"));
  const rows = runPage(wa.JS_READ_MESSAGES, chat([older, mine]));
  assert.deepEqual([rows[0].voice, rows[0].text, rows[0].duration], [true, "[voice note]", undefined]);
  assert.equal(rows[1].out, true, "a bare id with a read mark is Alex's");
});
