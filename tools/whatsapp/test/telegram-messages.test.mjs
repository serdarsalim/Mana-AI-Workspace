// lib/telegram-messages.mjs: every message Telegram gets about WhatsApp, as Alex reads it (forLog shows bold as
// *…* and the buttons under it), and its HTML escaped for Telegram's parse mode.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  issuesMessage, lookMessage, draftMessage, outcomeMessage, outcomeLine, stoppedReadingMessage, readingAgainMessage,
  loggedOutMessage, triageFailedMessage, postBackFailedMessage, plainSendError, sheetSays, sheetGoneMessage, triageSays, plainClaudeError, plainActionError,
  plainShort, cutText, whoIn, ROOM, MAX_ISSUES,
} from "../lib/telegram-messages.mjs";
import { SheetError } from "../lib/sheet-live.mjs";
import { forLog, plainOf } from "../lib/telegram.mjs";

const MANA = "https://mana.example.com";
const CHAT = "https://mana.example.com/#/app/whatsapp?chat=Automation%20Check";
const DASHBOARD = "https://mana.example.com/#/app/whatsapp?view=dashboard";
const NOW = Date.UTC(2026, 11, 9, 13, 4); // 21:04 in Singapore
const at = (row, last = "H") => ({ row, sheet: "S1", url: `https://docs.google.com/spreadsheets/d/S1/edit#gid=77&range=A${row}:${last}${row}` });
const draft = (o = {}) => ({ id: "Ab3_x-9Z", chat: "Automation Check", from: "mcp:acme", text: "Tamam, yarın bakarım.", status: "pending", ...o });

test("a new issue: who and the chat in bold, Claude's words, a button to its row", () => {
  const msg = issuesMessage([{ no: 15, ...at(18), who: "Elif", problem: "Onay mesajı gitmedi" }], { chat: "Automation Check", cockpitUrl: MANA });
  assert.equal(forLog(msg), "*Elif · Automation Check*: Onay mesajı gitmedi\n[Sheet → https://docs.google.com/spreadsheets/d/S1/edit#gid=77&range=A18:H18]");
  assert.equal(msg.html, "<b>Elif · Automation Check</b>: Onay mesajı gitmedi");
});

test("an issue that goes on says which, and a task or note made adds a line and a button each", () => {
  const issues = [
    { no: 14, ...at(17), updated: true, who: "Murat", problem: "Yine EI numarası yanlış", task: { id: "t1", added: true, title: "Fix the EI number check" }, todo: "x" },
    { no: 16, ...at(19), who: "Elif", problem: "Takvim boş", note: { name: "automation-check-16.md", added: true }, plan: { title: "Why the calendar is empty" } },
  ];
  const msg = issuesMessage(issues, { chat: "Automation Check", cockpitUrl: MANA });
  assert.equal(forLog(msg), [
    "*Murat · Automation Check*, more on #14: Yine EI numarası yanlış",
    "+ Task: Fix the EI number check",
    "",
    "*Elif · Automation Check*: Takvim boş",
    "+ Note: Why the calendar is empty",
    "[Sheet #14 → https://docs.google.com/spreadsheets/d/S1/edit#gid=77&range=A17:H17] [Task #14 → https://mana.example.com/#/app/goals] [Sheet #16 → https://docs.google.com/spreadsheets/d/S1/edit#gid=77&range=A19:H19] [Note #16 → https://mana.example.com/#/notes/automation-check-16]",
  ].join("\n"));
  assert.deepEqual(msg.buttons.map((r) => r.map((b) => b.text)), [["Sheet #14", "Task #14"], ["Sheet #16", "Note #16"]], "a row per issue");
});

test("issues: no sheet, no Sheet button; nobody named, the chat alone; what Mana couldn't make says so plainly", () => {
  const msg = issuesMessage([{ no: 3, problem: "Ödeme linki açılmıyor", task: { error: "the cockpit said 500: boom" }, note: { error: "no way to the cockpit" } }], { chat: "Ops", cockpitUrl: MANA });
  assert.equal(forLog(msg), "*Ops*: Ödeme linki açılmıyor\nCouldn't add the task: Mana didn't answer.\nCouldn't write the note: Mana didn't answer.");
  assert.deepEqual(msg.buttons, []);
});

test("what else there is to know of an issue: its project, an answer it had already, one that's done, one nobody's sure of", () => {
  const one = (it, chat = "Ops") => forLog(issuesMessage([{ who: "Dana", problem: "The export fails", ...it }], { chat, cockpitUrl: MANA }));
  const app = { id: 1, name: "Quote portal" };
  assert.equal(one({ app }), "*Dana · Ops*, for Quote portal: The export fails");
  assert.equal(one({ app }, "Quote portal"), "*Dana · Quote portal*: The export fails", "the chat says it");
  assert.equal(one({}, "Dana"), "*Dana*: The export fails", "a chat with one person");
  assert.equal(one({ known: true, no: 32, answer: "Set it under Settings", ...at(4) }), "*Dana · Ops*: The export fails\nAlready answered in #32: Set it under Settings\n[Sheet → https://docs.google.com/spreadsheets/d/S1/edit#gid=77&range=A4:H4]");
  assert.equal(one({ no: 40, again: 32 }), "*Dana · Ops*: The export fails\nCame up before in #32.");
  assert.equal(one({ no: 9, updated: true, closes: true, proposes: "Done", problem: "It works now" }), "*Dana · Ops*, says #9 is done: It works now\nSet it to \"Done\"? Its status hasn't changed.");
  assert.equal(one({ no: 9, updated: true, closes: true, problem: "It works now" }), "*Dana · Ops*, says #9 is done: It works now\nIts status hasn't changed.");
  assert.equal(one({ asked: true, project: "Quote portal" }), "*Dana · Ops*: The export fails\nNot filed. Which project is it, Quote portal?\n[Open in Mana → https://mana.example.com/#/app/whatsapp?chat=Ops]");
});

test("what Mana found out, with a reply to copy", () => {
  const msg = lookMessage({ chat: "Ops", project: "Quote portal", who: ["Dana"], text: "It's there <already>.", reply: "You'll find it under Settings.", cockpitUrl: MANA });
  assert.equal(msg.html, "<b>Quote portal</b>: It's there &lt;already&gt;.\n\n<b>A reply for Dana</b>\nYou'll find it under Settings.");
  assert.deepEqual(msg.buttons.flat().map((b) => b.text), ["Open in Mana"]);
  assert.equal(plainOf(lookMessage({ chat: "Ops", project: "Quote portal", who: ["Dana", "Ben"], text: "x", reply: "y" }).html), "Quote portal: x\n\nA reply for Ops\ny");
  assert.ok(plainOf(lookMessage({ chat: "Ops", project: "P", text: "x".repeat(9000), reply: "y".repeat(9000) }).html).length <= ROOM);
});

test("issues: past MAX_ISSUES the rest are counted, with the chat a button away; a long problem is cut; the whole stays in Telegram's room", () => {
  const many = Array.from({ length: MAX_ISSUES + 3 }, (_, i) => ({ no: i + 1, ...at(i + 2), who: "W", problem: "x".repeat(2000) }));
  const msg = issuesMessage(many, { chat: "Ops", cockpitUrl: MANA });
  const shown = plainOf(msg.html);
  assert.ok(shown.length <= ROOM, `${shown.length} characters`);
  assert.ok(shown.endsWith("3 more in Mana."));
  assert.equal(msg.buttons.length, MAX_ISSUES + 1);
  assert.deepEqual(msg.buttons.at(-1), [{ text: "Open in Mana", url: "https://mana.example.com/#/app/whatsapp?chat=Ops" }]);
  assert.match(shown, /^W · Ops: x+…\n\nW · Ops: /);
});

test("text other people wrote is escaped for Telegram's HTML, never read as markup", () => {
  const msg = issuesMessage([{ who: "<b>Elif</b> & co", problem: "Link <a href=x>here</a> & there" }], { chat: "A<B>", cockpitUrl: MANA });
  assert.equal(msg.html, "<b>&lt;b&gt;Elif&lt;/b&gt; &amp; co · A&lt;B&gt;</b>: Link &lt;a href=x&gt;here&lt;/a&gt; &amp; there");
  assert.equal(plainOf(msg.html), "<b>Elif</b> & co · A<B>: Link <a href=x>here</a> & there");
  assert.equal(draftMessage(draft({ chat: "A<B> & co" })).html, "Draft ready to review in <b>A&lt;B&gt; &amp; co</b>.");
});

test("a draft waiting identifies the chat without a message body or web button", () => {
  const msg = draftMessage(draft({ chat: "Automation & Ops", text: "Private draft" }));
  assert.equal(forLog(msg), "Draft ready to review in *Automation & Ops*.");
  assert.doesNotMatch(msg.html, /Private draft/);
  assert.deepEqual(msg.buttons, []);
});

test("a draft outcome identifies the chat and result without a message body or web button", () => {
  const sent = outcomeMessage(draft({ status: "sent", sentAt: NOW }));
  assert.equal(forLog(sent), "*Automation Check*: ✓ Sent 21:04");
  assert.equal(forLog(outcomeMessage(draft({ status: "rejected" }))), "*Automation Check*: Skipped");
  assert.equal(forLog(outcomeMessage(draft({ status: "expired" }))), "*Automation Check*: Not sent: it expired");
  assert.equal(forLog(outcomeMessage(draft({ status: "approved" }))), "*Automation Check*: Sending…");
  const failed = outcomeMessage(draft({ status: "failed", text: "Private auto reply", error: "WhatsApp Web is not linked" }));
  assert.equal(forLog(failed), "*Automation Check*: Not sent: WhatsApp isn't linked");
  assert.deepEqual(failed.buttons, []);
  assert.equal(outcomeLine(draft({ status: "sent", sentAt: NOW }), "Europe/Berlin"), "✓ Sent 14:04", "on the clock it's given");
});

test("what stopped working, in plain words, with Mana a button away", () => {
  assert.equal(forLog(stoppedReadingMessage({ since: Date.UTC(2026, 11, 9, 13, 38), cockpitUrl: MANA })), `WhatsApp stopped reading at 21:38. Restart it in Mana.\n[Open in Mana → ${DASHBOARD}]`);
  assert.equal(forLog(readingAgainMessage({ off: "13 min" })), "WhatsApp is reading again after 13 min off.");
  assert.equal(forLog(loggedOutMessage({ at: Date.UTC(2026, 11, 9, 13, 38), cockpitUrl: MANA })),
    `WhatsApp got logged out at 21:38, so no chat is read. Scan the code in Mana to link it again.\n[Open in Mana → ${DASHBOARD}]`);
  assert.equal(forLog(triageFailedMessage({ chat: "Automation Check", step: "sheet", says: triageSays("sheet", "sheets GET S1/values:batchGet: HTTP 403 {\"error\":{\"status\":\"PERMISSION_DENIED\"}}", { name: "Acme log", email: "mana@example.com" }), cockpitUrl: MANA })),
    `What came in on Automation Check isn't filed yet. Mana can't open "Acme log" any more. Share it again with mana@example.com.\n[Open in Mana → ${CHAT}]`);
  assert.equal(plainOf(triageFailedMessage({ chat: "Ops", step: "claude", says: triageSays("claude", "claude took longer than 300s and was stopped") }).html), "Couldn't go through the new messages in Ops. Claude took too long. Mana will try again by itself.");
  assert.equal(plainOf(triageFailedMessage({ chat: "Ops", step: "answer", says: triageSays("answer", "no JSON object in the answer") }).html), "Couldn't go through the new messages in Ops. Claude's answer couldn't be read. Mana will try again by itself.");
  assert.equal(forLog(postBackFailedMessage({ chat: "Automation Check", kind: "summary", error: "no summary: claude took longer than 120s", cockpitUrl: MANA })),
    `Couldn't post the voice note's summary back to Automation Check: Claude made no summary.\n[Open in Mana → ${CHAT}]`);
  assert.equal(plainOf(postBackFailedMessage({ chat: "Ops", kind: "transcript", error: "Mana's own WhatsApp isn't running" }).html), "Couldn't post the voice note's transcript back to Ops: Mana's own WhatsApp isn't running.");
  assert.match(plainOf(postBackFailedMessage({ chat: "Ops", kind: "transcript", error: "Mana's own WhatsApp refused it: HTTP 403: no" }).html), /Mana couldn't queue it\.$/);
  for (const m of [stoppedReadingMessage({ since: NOW, cockpitUrl: MANA }), loggedOutMessage({ at: NOW, cockpitUrl: MANA }), triageFailedMessage({ chat: "Ops", step: "sheet", says: triageSays("sheet", "Error: boom\n    at x (y.mjs:1:2)") })]) {
    assert.doesNotMatch(forLog(m), /WhatsApp watcher|step|\bat x\b|\/api\/|stack/i, forLog(m));
  }
});

test("plain reasons: the watcher's own reasons become words Alex reads at a glance", () => {
  assert.equal(plainSendError("another chat is open"), "another chat was open in WhatsApp");
  assert.equal(plainSendError("the chat kept closing"), "WhatsApp kept closing the chat");
  assert.equal(plainSendError("not seen as sent"), "it didn't show up as sent, so check the chat");
  assert.equal(plainSendError("the watcher restarted before this was confirmed sent; check the chat before sending it again"), "the watcher restarted while sending it, so check the chat");
  assert.equal(plainSendError("chat not found"), "WhatsApp didn't find the chat");
  assert.equal(plainSendError("couldn't confirm this is the owner's own chat"), "Mana couldn't be sure it was the right chat");
  assert.equal(plainSendError("error: Cannot read properties of undefined (reading 'x')"), "something went wrong while sending");
  assert.equal(plainClaudeError("claude reached the $0.50 cap before answering"), "it would have cost more than its cap");
  assert.equal(plainClaudeError("claude failed: Credit balance is too low"), "Claude said: Credit balance is too low");
  assert.equal(plainActionError("the cockpit said 400: the week is full"), "the week is full");
  assert.equal(plainShort("Error: first line.\n    at stack (x.mjs:1:1)"), "first line");
  assert.equal(plainShort(`${"word ".repeat(40)}end`, 30), "word word word word word…");
  assert.deepEqual(cutText("  short  ", 10), { text: "short", cut: false });
  assert.deepEqual(cutText("abcdefghij", 5), { text: "abcd…", cut: true });
  assert.equal(whoIn(" ", "Ops"), "Ops");
});

test("what's wrong with a sheet: a sentence with what Alex can do, never Google's own words", () => {
  const o = { name: "Quote portal backlog", email: "mana@example.com", retries: true };
  const http = (method, status, said) => Object.assign(new Error(`sheets ${method} 1AbCdEf/values/Old%20tab!B:K: HTTP ${status} {"error":{"code":${status},"message":"${said}"}}`), { status });
  const cases = [
    [http("GET", 404, "Requested entity was not found."), `Mana can't open "Quote portal backlog" any more. Share it again with mana@example.com.`],
    [http("GET", 403, "The caller does not have permission"), `Mana can't open "Quote portal backlog" any more. Share it again with mana@example.com.`],
    [http("POST", 403, "The caller does not have permission"), `Mana can only read "Quote portal backlog", so it can't write in it. Let mana@example.com edit it.`],
    [new SheetError("x", { readOnly: true }), `Mana can only read "Quote portal backlog", so it can't write in it. Let mana@example.com edit it.`],
    [new SheetError("x", { noTab: true }), `"Quote portal backlog" has no tab for problems any more. Bring the tab back, or add one with the same columns.`],
    [http("POST", 400, "You are trying to edit a protected cell or object."), `Part of "Quote portal backlog" is protected, so Mana can't write there. Let mana@example.com edit it.`],
    [http("GET", 503, "The service is currently unavailable."), "Google Sheets isn't answering right now. Mana will try again by itself."],
    [http("GET", 429, "Quota exceeded"), "Google Sheets isn't answering right now. Mana will try again by itself."],
    [new Error("The operation was aborted due to timeout"), "Google Sheets isn't answering right now. Mana will try again by itself."],
    [new Error("fetch failed"), "Google Sheets isn't answering right now. Mana will try again by itself."],
    [http("GET", 400, "Unable to parse range: Old tab!B:K"), `Mana couldn't use "Quote portal backlog". Mana will try again by itself.`],
    [new Error('google token: HTTP 400 {"error":"invalid_grant"}'), "Google didn't let Mana sign in. Mana will try again by itself."],
  ];
  for (const [error, words] of cases) {
    assert.equal(sheetSays(error, o), words);
    assert.doesNotMatch(sheetSays(error), /HTTP|1AbCdEf|!B|[{}]|undefined|example\.com/, error.message);
  }
  assert.equal(forLog(sheetGoneMessage({ kind: "lost", name: o.name, email: o.email, cockpitUrl: MANA })),
    `Mana can't open "Quote portal backlog" any more. Share it again with mana@example.com. Until then Mana keeps what people report itself.\n[Open in Mana → ${DASHBOARD}]`);
});
