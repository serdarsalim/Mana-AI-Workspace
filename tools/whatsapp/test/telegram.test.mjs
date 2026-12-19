// lib/telegram.mjs: how a message travels. HTML with its buttons, the fallbacks when Telegram refuses one, the
// edit, and how a message reads in the log.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { telegramSend, telegramEdit, esc, plainOf, asMessage, keyboardOf, buttonsLine, forLog } from "../lib/telegram.mjs";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const MSG = { html: "<b>Elif · Automation Check</b>: Onay &lt;SMS&gt; gitmedi", buttons: [[{ text: "Sheet", url: "https://docs.google.com/x" }]] };

test("esc and plainOf: only &, < and > are escaped, and the text reads back as Telegram shows it", () => {
  assert.equal(esc(`a & b <i>"x"</i> 'y'`), `a &amp; b &lt;i&gt;"x"&lt;/i&gt; 'y'`);
  assert.equal(plainOf(`<b>Elif</b>: ${esc("1 < 2 & 3 > 2")}`), "Elif: 1 < 2 & 3 > 2");
  assert.equal(plainOf("<b>Elif</b>: hi", { bold: "*" }), "*Elif*: hi");
  assert.equal(plainOf(esc("&lt; stays as typed")), "&lt; stays as typed", "an entity someone typed isn't read twice");
  assert.deepEqual(asMessage("Ping <3"), { html: "Ping &lt;3", buttons: [] }, "plain text is escaped, never sent as markup");
});

test("keyboardOf: rows of link buttons; a button without a web address, and an empty row, are left out", () => {
  assert.equal(keyboardOf([]), null);
  assert.equal(keyboardOf([[{ text: "Open in Mana", url: "/#/app/whatsapp" }]]), null, "no address: no button");
  assert.deepEqual(keyboardOf([[{ text: "Sheet #14", url: "https://s/14" }, null, { text: "Task #14", url: "https://m/#/app/goals" }], []]),
    { inline_keyboard: [[{ text: "Sheet #14", url: "https://s/14" }, { text: "Task #14", url: "https://m/#/app/goals" }]] });
  assert.equal(buttonsLine(keyboardOf(MSG.buttons)), "[Sheet → https://docs.google.com/x]");
  assert.equal(forLog(MSG), "*Elif · Automation Check*: Onay <SMS> gitmedi\n[Sheet → https://docs.google.com/x]");
});

test("without settings nothing is sent", async () => {
  let called = false;
  const r = await telegramSend({ token: "", chatId: "1", msg: MSG }, async () => { called = true; });
  assert.deepEqual(r, { ok: false, skipped: "no telegram settings" });
  assert.equal(called, false);
});

test("one sendMessage: HTML, its buttons, no link previews", async () => {
  const calls = [];
  const r = await telegramSend({ token: "123:abc", chatId: "42", msg: MSG }, async (url, init) => {
    calls.push({ url, init });
    return json({ ok: true, result: { message_id: 7 } });
  });
  assert.deepEqual(r, { ok: true, status: 200, id: 7 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.telegram.org/bot123:abc/sendMessage");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    chat_id: "42", disable_web_page_preview: true, text: MSG.html, parse_mode: "HTML", reply_markup: { inline_keyboard: MSG.buttons },
  });
});

test("Telegram can't read the markup: once more as plain text, buttons kept; a refused link: once more without buttons", async () => {
  const bodies = [];
  const answers = [json({ ok: false, description: "Bad Request: can't parse entities: Unsupported start tag \"x\"" }, 400), json({ ok: true, result: { message_id: 8 } })];
  const r = await telegramSend({ token: "t", chatId: "1", msg: MSG }, async (url, init) => { bodies.push(JSON.parse(init.body)); return answers.shift(); });
  assert.deepEqual(r, { ok: true, status: 200, id: 8, fallback: "plain", refused: "Bad Request: can't parse entities: Unsupported start tag \"x\"" });
  assert.deepEqual(bodies[1], { chat_id: "1", disable_web_page_preview: true, text: "Elif · Automation Check: Onay <SMS> gitmedi", reply_markup: { inline_keyboard: MSG.buttons } });

  const sent = [];
  const refusals = [json({ ok: false, description: "Bad Request: BUTTON_URL_INVALID" }, 400), json({ ok: true, result: { message_id: 9 } })];
  const b = await telegramSend({ token: "t", chatId: "1", msg: MSG }, async (url, init) => { sent.push(JSON.parse(init.body)); return refusals.shift(); });
  assert.deepEqual(b, { ok: true, status: 200, id: 9, fallback: "no buttons", refused: "Bad Request: BUTTON_URL_INVALID" });
  assert.equal(sent[1].reply_markup, undefined);
  assert.equal(sent[1].parse_mode, "HTML");
});

test("other refusals come back as the error, tried once; text over 4096 goes as cut plain text", async () => {
  let calls = 0;
  const r = await telegramSend({ token: "t", chatId: "1", msg: MSG }, async () => { calls++; return json({ ok: false, description: "Bad Request: chat not found" }, 400); });
  assert.deepEqual(r, { ok: false, status: 400, id: undefined, error: "Bad Request: chat not found" });
  assert.equal(calls, 1);
  let sent = null;
  await telegramSend({ token: "t", chatId: "1", msg: { html: esc("y".repeat(5000)), buttons: [] } }, async (url, init) => { sent = JSON.parse(init.body); return json({ ok: true, result: { message_id: 3 } }); });
  assert.equal(sent.text.length, 4096);
  assert.ok(sent.text.endsWith("…"));
  assert.equal(sent.parse_mode, undefined);
});

test("telegramEdit: one editMessageText of the bot's own message; without buttons the old ones go", async () => {
  const calls = [];
  const msg = { html: "<b>To Begüm</b>: Akşam 8'de?\n✓ Sent 14:05", buttons: [] };
  const r = await telegramEdit({ token: "123:abc", chatId: "42", messageId: 7, msg }, async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return json({ ok: true, result: { message_id: 7 } });
  });
  assert.deepEqual(r, { ok: true, status: 200 });
  assert.equal(calls[0].url, "https://api.telegram.org/bot123:abc/editMessageText");
  assert.deepEqual(calls[0].body, { chat_id: "42", message_id: 7, disable_web_page_preview: true, text: msg.html, parse_mode: "HTML" });
});

test("telegramEdit: no settings or no message is a skip; the same message again counts as done; refusals come back", async () => {
  let called = 0;
  const count = async () => { called++; return json({ ok: true }); };
  assert.deepEqual(await telegramEdit({ token: "", chatId: "42", messageId: 7, msg: "x" }, count), { ok: false, skipped: "no telegram settings" });
  assert.deepEqual(await telegramEdit({ token: "t", chatId: "42", messageId: null, msg: "x" }, count), { ok: false, skipped: "no message to edit" });
  assert.equal(called, 0);
  const same = await telegramEdit({ token: "t", chatId: "42", messageId: 7, msg: "x" }, async () => json({ ok: false, description: "Bad Request: message is not modified: specified new message content and reply markup are exactly the same" }, 400));
  assert.deepEqual(same, { ok: true, status: 400, unchanged: true });
  const gone = await telegramEdit({ token: "t", chatId: "42", messageId: 7, msg: "x" }, async () => json({ ok: false, description: "Bad Request: message to edit not found" }, 400));
  assert.deepEqual(gone, { ok: false, status: 400, error: "Bad Request: message to edit not found" });
});
