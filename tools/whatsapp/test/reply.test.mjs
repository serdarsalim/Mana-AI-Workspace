// A voice note's reply: the quote scripts in lib/wa.mjs against a fake WhatsApp Web (a row's menu, Reply, the
// banner above the composer, its close button), and lib/reply.mjs's choice between the quote and the plain
// "Re voice note HH:MM:" message, with a page that answers as scripted. None of this proves WhatsApp Web's real
// markup: that is checked on the Pro, and the watcher falls back to the plain message whenever it can't quote.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as wa from "../lib/wa.mjs";
import { quoteNote, quoteHeld, SendFailure, ChatLost } from "../lib/reply.mjs";
import { El, runPage, PAGE_GLOBALS } from "./fake-dom.mjs";

const CHAT = "Automation Check";
const NOTE = "false_120363000000000000@g.us_3EB0AAAA_447700000000@c.us";
const FAST = { quick: 30, trigger: 30, item: 30, banner: 30, close: 30 };
const run = (script, p) => runPage(script, p.doc, undefined, PAGE_GLOBALS);

// One chat with the note's row. trigger: how the row's menu opens ("hover": a chevron the hover shows, which opens
// and closes the menu, "right": a right-click, "none": not at all); menu: whether a menu comes; reply: the Reply
// item's label ("" for none); banner: whether choosing Reply shows the quote; quick: a Reply button on the row
// itself; closes: whether the banner's close button closes it. As in WhatsApp Web, an open menu takes an Escape and
// closes, and an Escape that reaches the page itself closes the open chat (#main goes).
function page({ chat = CHAT, trigger = "hover", menu = true, reply = "Reply", banner = true, quick = false, closeIcon = "x", closes = true } = {}) {
  const log = [];
  const footer = new El("footer", {}, [new El("div", { contenteditable: "true", "data-tab": "10" })]);
  const header = new El("header", {}, [new El("span", { title: chat, dir: "auto" }, [chat])]);
  const bubble = new El("div", { class: "message-in focusable-list-item" }, [new El("span", { class: "selectable-text" }, ["0:42"])]);
  const row = new El("div", { "data-id": NOTE }, [bubble]);
  const other = new El("div", { "data-id": "false_other" }, [new El("div", { class: "message-in" }, [new El("div", { role: "button", "aria-label": "Reply" })])]);
  const main = new El("div", { id: "main" }, [header, new El("div", {}, [other, row]), footer]);
  const side = new El("div", { id: "side" }, [new El("div", { role: "button", "aria-label": "Reply" }, ["Reply"])]);
  const body = new El("body", {}, [side, main]);
  body.on = { keydown: (ev) => { if (ev.key === "Escape") { log.push("chat closed"); main.remove(); } } };
  const root = new El("html", {}, [body]);
  const doc = { querySelector: (s) => root.querySelector(s), querySelectorAll: (s) => root.querySelectorAll(s), body, activeElement: null };
  const showBanner = () => {
    const closeBtn = new El("div", { role: "button" }, [new El("span", { "data-icon": closeIcon })]);
    const panel = new El("div", {}, [new El("div", { "aria-label": "Quoted message" }, ["Murat", "Voice message 0:42"]), closeBtn]);
    closeBtn.on = { click: () => { log.push("close"); if (closes) panel.remove(); } };
    panel.parentNode = footer;
    footer.childNodes.unshift(panel);
  };
  let open = null;
  const openMenu = () => {
    const items = ["Reply privately", reply, "Delete"].filter(Boolean).map((label) => {
      const li = new El("li", { role: "button" }, [new El("div", { "aria-label": label }, [label])]);
      li.on = { click: () => { log.push(`menu: ${label}`); if (label === reply && banner) showBanner(); } };
      return li;
    });
    open = new El("div", { role: "application" }, [new El("ul", {}, items)]);
    open.on = { keydown: (ev) => { if (ev.key === "Escape") { log.push("menu closed by Escape"); open.remove(); open = null; } } };
    body.append(open);
  };
  if (trigger === "hover") {
    bubble.on = {
      mouseover: () => {
        if (bubble.querySelector('[data-icon="down-context"]')) return;
        const b = new El("div", { role: "button", "aria-label": "Context menu" }, [new El("span", { "data-icon": "down-context" })]);
        b.on = { click: () => { log.push("chevron"); if (open) { open.remove(); open = null; } else if (menu) openMenu(); } };
        bubble.append(b);
      },
    };
  }
  if (trigger === "right") bubble.on = { contextmenu: () => { log.push("right-click"); if (menu) openMenu(); } };
  if (quick) {
    row.on = {
      mouseover: () => {
        const b = new El("div", { role: "button", "aria-label": "Reply" });
        b.on = { click: () => { log.push("quick reply"); showBanner(); } };
        row.append(b);
      },
    };
  }
  return { doc, log, row, bubble, footer, side, body, showBanner, menuOpen: () => !!open };
}

test("JS_QUOTE_REPLY: the hover's menu button, then Reply, and the banner shows", async () => {
  const p = page();
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), p), "quoted");
  assert.deepEqual(p.log, ["chevron", "menu: Reply"], "Reply, not Reply privately, not Delete");
  assert.ok(p.bubble.events.includes("mouseover"));
  assert.equal(await run(wa.JS_QUOTE_PRESENT(CHAT), p), "quoted");
});

test("JS_QUOTE_REPLY: a right-click when the row has no menu button; a Reply on the row itself first", async () => {
  const right = page({ trigger: "right" });
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), right), "quoted");
  assert.deepEqual(right.log, ["right-click", "menu: Reply"]);
  const quick = page({ quick: true, trigger: "none" });
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), quick), "quoted");
  assert.deepEqual(quick.log, ["quick reply"]);
  const tr = page({ reply: "Yanıtla" });
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), tr), "quoted", "WhatsApp Web in Turkish");
});

test("JS_QUOTE_REPLY: why not, touching nothing else; a Reply in #side or in another row is never pressed", async () => {
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, "false_gone", FAST), page()), "no-row");
  const other = page({ chat: "Another Group" });
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), other), "wrong-chat");
  assert.deepEqual(other.log, []);
  const noItem = page({ reply: "" });
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), noItem), "no-reply-item");
  assert.deepEqual(noItem.log, ["chevron", "chevron"], "the menu closed with its own button");
  assert.equal(noItem.menuOpen(), false);
  const noMenu = page({ trigger: "none" });
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), noMenu), "no-menu");
  assert.deepEqual(noMenu.log, []);
  const noBanner = page({ banner: false });
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), noBanner), "no-banner");
  for (const p of [noItem, noMenu, noBanner]) {
    assert.equal(p.side.querySelector("[aria-label]").events, undefined, "#side's Reply untouched");
    assert.equal(runPage(wa.JS_IS_OPEN(CHAT), p.doc), true, "the chat is still open");
  }
  const already = page();
  already.showBanner();
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), already), "already");
  assert.deepEqual(already.log, []);
});

// Seen on the Pro, 2026-12-09: three voice notes' replies to one chat found no menu, and each failed with "another chat
// is open". The script pressed Escape to close a menu that never opened, and WhatsApp Web closed the chat on it.
test("JS_QUOTE_REPLY: with no menu to close it presses no Escape, so the chat stays open to type into", async () => {
  for (const p of [page({ trigger: "none" }), page({ trigger: "hover", menu: false }), page({ trigger: "right", menu: false })]) {
    assert.match(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), p), /^no-(menu|reply-item)$/);
    assert.ok(!(p.body.events || []).includes("keydown"), "no Escape reached the page");
    assert.ok(!p.log.includes("chat closed"));
    assert.equal(runPage(wa.JS_IS_OPEN(CHAT), p.doc), true);
    assert.equal(runPage(wa.JS_COMPOSER_READ, p.doc), "", "the composer is there for the plain reply");
  }
});

test("JS_QUOTE_REPLY: a menu it opened without Reply closes, and only that menu takes the Escape", async () => {
  const right = page({ trigger: "right", reply: "" });
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), right), "no-menu");
  assert.deepEqual(right.log, ["right-click", "menu closed by Escape"]);
  assert.equal(right.menuOpen(), false);
  assert.equal(runPage(wa.JS_IS_OPEN(CHAT), right.doc), true);
  // A menu that was on the page before isn't the row's: it's left alone, and nothing presses Escape for it.
  const before = page({ trigger: "none" });
  before.body.append(new El("div", { role: "application" }, [new El("ul", {}, [new El("li", {}, ["Archive"])])]));
  assert.equal(await run(wa.JS_QUOTE_REPLY(CHAT, NOTE, FAST), before), "no-menu");
  assert.ok(!(before.body.events || []).includes("keydown"));
  assert.equal(runPage(wa.JS_IS_OPEN(CHAT), before.doc), true);
});

test("JS_QUOTE_CLEAR: the banner's own close button, near it only", async () => {
  const p = page();
  assert.equal(await run(wa.JS_QUOTE_CLEAR(CHAT, 30), p), "none");
  p.showBanner();
  assert.equal(await run(wa.JS_QUOTE_CLEAR("Another Group", 30), p), "wrong-chat");
  assert.equal(await run(wa.JS_QUOTE_CLEAR(CHAT, 30), p), "cleared");
  assert.equal(await run(wa.JS_QUOTE_PRESENT(CHAT), p), "none");
  const stuck = page({ closes: false });
  stuck.showBanner();
  assert.equal(await run(wa.JS_QUOTE_CLEAR(CHAT, 30), stuck), "still-there");
  const unknown = page({ closeIcon: "ic-something" });
  unknown.showBanner();
  assert.equal(await run(wa.JS_QUOTE_CLEAR(CHAT, 30), unknown), "no-button");
  assert.deepEqual(unknown.log, []);
});

test("the quote scripts compile with any chat name and message id", () => {
  const name = 'A "quoted" `name` ${x} \\  ';
  for (const src of [wa.JS_QUOTE_REPLY(name, 'id"`${x}'), wa.JS_QUOTE_PRESENT(name), wa.JS_QUOTE_CLEAR(name)]) assert.doesNotThrow(() => new Function(`return ${src};`));
  assert.doesNotMatch(wa.JS_QUOTE_REPLY(CHAT, NOTE), /insertText|data-icon="send"|execCommand/, "quoting types nothing and sends nothing");
});

// A page that answers each script as scripted, in order.
function scripted(answers) {
  const calls = [];
  const evaluate = async (src) => {
    calls.push(src);
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return a;
  };
  return { calls, evaluate };
}
const D = { id: "rply0001", chat: CHAT, replyTo: NOTE, text: "Yarın bakarız", replyAt: Date.UTC(2026, 11, 7, 11, 5) };

test("quoteNote: set when the banner shows, else the plain reply, and the log says why", async () => {
  const ok = scripted(["quoted"]);
  assert.equal(await quoteNote({ d: D, evaluate: ok.evaluate }), "set");
  assert.deepEqual(ok.calls, [wa.JS_QUOTE_REPLY(CHAT, NOTE)]);
  for (const answer of ["no-row", "no-menu", "no-reply-item", "no-banner", new Error("Runtime.evaluate timed out")]) {
    const logs = [];
    assert.equal(await quoteNote({ d: D, evaluate: scripted([answer]).evaluate, log: (l) => logs.push(l) }), "fallback", String(answer));
    assert.match(logs[0], /^send rply0001: couldn't quote the voice note \(.+\); it goes as a plain message starting "Re voice note"$/);
  }
});

test("quoteNote: an old banner is closed first; one that won't close, or another chat, fails the send", async () => {
  const again = scripted(["already", "cleared", "quoted"]);
  assert.equal(await quoteNote({ d: D, evaluate: again.evaluate }), "set");
  assert.deepEqual(again.calls, [wa.JS_QUOTE_REPLY(CHAT, NOTE), wa.JS_QUOTE_CLEAR(CHAT), wa.JS_QUOTE_REPLY(CHAT, NOTE)]);
  await assert.rejects(quoteNote({ d: D, evaluate: scripted(["already", "no-button"]).evaluate }), (e) => e instanceof SendFailure && e.message === "a quoted reply was already open in the chat and didn't close (no-button); check the chat");
  await assert.rejects(quoteNote({ d: D, evaluate: scripted(["wrong-chat"]).evaluate }), (e) => e instanceof ChatLost && e.message === "another chat is open");
  await assert.rejects(quoteNote({ d: D, evaluate: scripted(["already", "wrong-chat"]).evaluate }), ChatLost, "the chat went while closing the old quote");
});

test("quoteHeld: the banner right before the press", async () => {
  assert.equal(await quoteHeld({ d: D, evaluate: scripted(["quoted"]).evaluate }), true);
  assert.equal(await quoteHeld({ d: D, evaluate: scripted(["none"]).evaluate }), false);
  assert.equal(await quoteHeld({ d: D, evaluate: scripted([new Error("busy")]).evaluate }), false, "unsure counts as gone: the plain reply goes");
  await assert.rejects(quoteHeld({ d: D, evaluate: scripted(["wrong-chat"]).evaluate }), ChatLost);
});
