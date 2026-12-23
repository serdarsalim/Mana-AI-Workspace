// The send scripts in lib/wa.mjs against a fake WhatsApp Web: they type and click only in the open chat's
// footer, only when its header names the chat, and never in #side (the chat list and its search box).
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as wa from "../lib/wa.mjs";
import { El, Text, runPage } from "./fake-dom.mjs";

// A chat as the send scripts see it. The composer is a Lexical editor: paragraphs, <br> for line breaks,
// <p><br></p> when empty. execCommand works on the focused element, like Chrome's, and is recorded.
function page({ chat = "Automation Check", composer = true, dataTab = "10", icon = "send", label = false, focusable = true, lineBreak = true } = {}) {
  const calls = [];
  const doc = { activeElement: null };
  const search = new El("div", { contenteditable: "true", "data-tab": "3" });
  const sideBox = new El("div", { contenteditable: "true" });
  const sideButton = new El("button", { "aria-label": "Send" }, [new El("span", { "data-icon": "send" })]);
  const side = new El("div", { id: "side" }, [search, new El("footer", {}, [sideBox]), sideButton]);
  const box = composer ? new El("div", { contenteditable: "true", role: "textbox", ...(dataTab ? { "data-tab": dataTab } : {}) }, [new El("p", {}, [new El("br")])]) : null;
  const button = new El("button", label ? { "aria-label": "Send" } : {}, icon ? [new El("span", { "data-icon": icon })] : []);
  const footer = new El("footer", {}, [new El("div", { "data-tab": "11" }, [new El("span", { "data-icon": "plus" })]), ...(box ? [new El("div", {}, [box])] : []), ...(icon || label ? [button] : [])]);
  const main = new El("div", { id: "main" }, [new El("header", {}, [new El("span", { title: chat, dir: "auto" }, [chat])]), footer]);
  const root = new El("html", {}, [new El("body", {}, [side, main])]);
  for (const el of [search, sideBox, box].filter(Boolean)) el.focus = () => { if (focusable) doc.activeElement = el; };
  for (const el of [button, sideButton]) el.click = () => calls.push(["click", el]);
  const last = (el) => {
    let p = [...el.childNodes].reverse().find((c) => c.tagName === "P");
    if (!p) { p = new El("p"); el.append(p); }
    return p;
  };
  Object.assign(doc, {
    querySelector: (s) => root.querySelector(s),
    querySelectorAll: (s) => root.querySelectorAll(s),
    execCommand(cmd, _ui, value) {
      const el = doc.activeElement;
      calls.push([cmd, value ?? null, el]);
      if (!el) return false;
      if (cmd === "selectAll") { el.selected = true; return true; }
      if (cmd === "delete") { if (el.selected) el.childNodes = [new El("p", {}, [new El("br")])]; el.selected = false; return true; }
      if (cmd === "insertText") {
        const p = last(el);
        if (p.childNodes.length === 1 && p.childNodes[0].tagName === "BR") p.childNodes = [];
        p.append(new Text(value));
        return true;
      }
      if (cmd === "insertLineBreak") { if (!lineBreak) return false; last(el).append(new El("br")); return true; }
      if (cmd === "insertParagraph") { el.append(new El("p", {}, [new El("br")])); return true; }
      return false;
    },
  });
  return { doc, box, search, sideBox, button, sideButton, calls };
}

const typedInto = (calls) => [...new Set(calls.filter(([c]) => c === "insertText").map(([, , el]) => el))];

test("JS_COMPOSER_TYPE types a multi-line draft into the open chat's composer as one message", () => {
  const p = page();
  const text = "Merhaba Elif,\nyarın 14:00'te bakalım.\n\nAlex";
  assert.equal(runPage(wa.JS_COMPOSER_TYPE("Automation Check", text), p.doc), `typed:${text.length}`);
  assert.equal(runPage(wa.JS_COMPOSER_READ, p.doc), text);
  assert.deepEqual(typedInto(p.calls), [p.box], "only the composer got text");
  assert.deepEqual(p.calls.filter(([c]) => c !== "insertText").map(([c]) => c), ["selectAll", "delete", "insertLineBreak", "insertLineBreak", "insertLineBreak"], "cleared first, then line breaks, never Enter");
  assert.ok(!p.calls.some(([c]) => c === "click"), "typing doesn't send");
});

test("JS_COMPOSER_TYPE clears what was there, and falls back to a paragraph where a line break isn't taken", () => {
  const p = page({ lineBreak: false });
  runPage(wa.JS_COMPOSER_TYPE("Automation Check", "old text"), p.doc);
  assert.equal(runPage(wa.JS_COMPOSER_TYPE("Automation Check", "one\ntwo"), p.doc), "typed:7");
  assert.equal(runPage(wa.JS_COMPOSER_READ, p.doc), "one\ntwo");
  assert.ok(p.calls.some(([c]) => c === "insertParagraph"));
});

test("JS_COMPOSER_TYPE refuses, typing nothing, unless the header names the chat", () => {
  const p = page({ chat: "Another Group" });
  assert.equal(runPage(wa.JS_COMPOSER_TYPE("Automation Check", "hi"), p.doc), "wrong-chat");
  assert.deepEqual(p.calls, []);
  assert.equal(runPage(wa.JS_COMPOSER_TYPE(" Automation Check ", "hi"), page().doc), "typed:2", "the name is trimmed like JS_IS_OPEN's");
});

test("JS_COMPOSER_TYPE never uses #side: no composer in the footer means nothing typed anywhere", () => {
  const p = page({ composer: false });
  assert.equal(runPage(wa.JS_COMPOSER_TYPE("Automation Check", "hi"), p.doc), "no-composer");
  assert.deepEqual(p.calls, []);
  assert.equal(runPage(wa.JS_COMPOSER_READ, p.doc), null);
  const q = page({ dataTab: "" });
  assert.equal(runPage(wa.JS_COMPOSER_TYPE("Automation Check", "hi"), q.doc), "typed:2", "any contenteditable in #main footer will do");
  assert.deepEqual(typedInto(q.calls), [q.box]);
  assert.ok(!q.calls.some(([, , el]) => el === q.search || el === q.sideBox));
});

test("JS_COMPOSER_TYPE stops when the composer doesn't take the focus, so nothing lands elsewhere", () => {
  const p = page({ focusable: false });
  p.doc.activeElement = p.search;
  assert.equal(runPage(wa.JS_COMPOSER_TYPE("Automation Check", "hi"), p.doc), "no-focus");
  assert.deepEqual(p.calls, []);
});

test("JS_COMPOSER_READ counts emoji drawn as images and reads empty as empty", () => {
  const p = page();
  assert.equal(runPage(wa.JS_COMPOSER_READ, p.doc).trim(), "", "<p><br></p> is an empty composer");
  p.box.childNodes = [new El("p", {}, ["Teşekkürler ", new El("img", { alt: "🙏" })]), new El("p", {}, ["ikinci satır"])];
  assert.equal(runPage(wa.JS_COMPOSER_READ, p.doc), "Teşekkürler 🙏\nikinci satır");
});

test("the paste fallback delivers plain text only to the verified editor without pressing Send", () => {
  const p = page();
  const text = "Hello 🙂\n\nHere is the summary.";
  const globals = {
    DataTransfer: class extends Map { setData(type, value) { this.set(type, value); } getData(type) { return this.get(type); } },
    ClipboardEvent: class { constructor(type, options) { Object.assign(this, options, { type }); } },
  };
  p.box.on = { paste: (event) => assert.equal(event.clipboardData.getData("text/plain"), text) };
  assert.equal(runPage(wa.JS_COMPOSER_PASTE("Another Group", text), p.doc, undefined, globals), "wrong-chat");
  assert.equal(p.box.events, undefined);
  assert.equal(runPage(wa.JS_COMPOSER_PASTE("Automation Check", text), p.doc, undefined, globals), "pasted");
  assert.deepEqual(p.box.events, ["paste"]);
  assert.ok(!p.calls.some(([kind]) => kind === "click"));
});

test("JS_COMPOSER_CLEAR empties the composer of the named chat only", () => {
  const p = page();
  runPage(wa.JS_COMPOSER_TYPE("Automation Check", "draft"), p.doc);
  assert.equal(runPage(wa.JS_COMPOSER_CLEAR("Another Group"), p.doc), "wrong-chat");
  assert.equal(runPage(wa.JS_COMPOSER_READ, p.doc), "draft");
  assert.equal(runPage(wa.JS_COMPOSER_CLEAR("Automation Check"), p.doc), "cleared");
  assert.equal(runPage(wa.JS_COMPOSER_READ, p.doc).trim(), "");
  assert.equal(runPage(wa.JS_COMPOSER_CLEAR("Automation Check"), page({ composer: false }).doc), "no-composer");
});

test("JS_COMPOSER_FOCUS: the composer of the named chat, for the Enter fallback", () => {
  const p = page();
  assert.equal(runPage(wa.JS_COMPOSER_FOCUS("Automation Check"), p.doc), "focused");
  assert.equal(p.doc.activeElement, p.box);
  assert.equal(runPage(wa.JS_COMPOSER_FOCUS("Another Group"), page().doc), "wrong-chat");
  assert.equal(runPage(wa.JS_COMPOSER_FOCUS("Automation Check"), page({ focusable: false }).doc), "no-focus");
});

test("JS_SEND_BUTTON clicks the footer's send button, never one in #side, and only in the named chat", () => {
  const p = page();
  assert.equal(runPage(wa.JS_SEND_BUTTON("Automation Check"), p.doc), "clicked");
  assert.deepEqual(p.calls.map(([c, el]) => [c, el === p.button]), [["click", true]]);
  const labelled = page({ icon: "", label: true });
  assert.equal(runPage(wa.JS_SEND_BUTTON("Automation Check"), labelled.doc), "clicked", 'button[aria-label="Send"] when the icon is gone');
  assert.equal(labelled.calls[0][1], labelled.button);
  const renamed = page({ icon: "wds-ic-send-filled" });
  assert.equal(runPage(wa.JS_SEND_BUTTON("Automation Check"), renamed.doc), "clicked");
  const none = page({ icon: "", label: false });
  assert.equal(runPage(wa.JS_SEND_BUTTON("Automation Check"), none.doc), "no-button");
  assert.deepEqual(none.calls, [], "the #side button with the same icon and label is left alone");
  const other = page({ chat: "Another Group" });
  assert.equal(runPage(wa.JS_SEND_BUTTON("Automation Check"), other.doc), "wrong-chat");
  assert.deepEqual(other.calls, []);
});

test("the final send guard refuses a draft that changed after it was checked", () => {
  const p = page();
  runPage(wa.JS_COMPOSER_TYPE("Automation Check", "hi 🙂"), p.doc);
  assert.equal(runPage(wa.JS_SEND_BUTTON("Automation Check", "hi"), p.doc), "wrong-text");
  assert.equal(runPage(wa.JS_COMPOSER_FOCUS("Automation Check", "hi"), p.doc), "wrong-text");
  assert.ok(!p.calls.some(([kind]) => kind === "click"));
  assert.equal(runPage(wa.JS_SEND_BUTTON("Automation Check", "hi 🙂"), p.doc), "clicked");
});

test("the send scripts compile with any chat name and text, quotes and backticks included", () => {
  const name = 'A "quoted" `name` ${x} \\  ';
  const text = 'line "one"\n`two` ${three} \\n </script>';
  for (const [n, src] of Object.entries({ JS_COMPOSER_TYPE: wa.JS_COMPOSER_TYPE(name, text), JS_COMPOSER_READ: wa.JS_COMPOSER_READ, JS_COMPOSER_CLEAR: wa.JS_COMPOSER_CLEAR(name), JS_COMPOSER_FOCUS: wa.JS_COMPOSER_FOCUS(name), JS_SEND_BUTTON: wa.JS_SEND_BUTTON(name) })) {
    assert.doesNotThrow(() => new Function(`return ${src};`), n);
  }
  const p = page({ chat: name.trim() });
  assert.equal(runPage(wa.JS_COMPOSER_TYPE(name, text), p.doc), `typed:${text.length}`);
  assert.equal(runPage(wa.JS_COMPOSER_READ, p.doc), text, "the text arrives exactly, nothing in it runs");
});

test("the read path still types only into the search box", () => {
  for (const src of [wa.JS_STATE, wa.JS_QR_RECT, wa.JS_QR_RELOAD, wa.JS_READ_MESSAGES, wa.JS_READ_MORE, wa.JS_IS_OPEN("x"), wa.JS_OPEN_CHAT("x")]) {
    assert.doesNotMatch(src, /footer [^"']*contenteditable|data-icon="send"|insertLineBreak/);
  }
});
