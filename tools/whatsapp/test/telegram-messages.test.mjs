// lib/telegram-messages.mjs: every message Telegram gets about WhatsApp, as Alex reads it (forLog shows bold as
// *…* and the buttons under it), and its HTML escaped for Telegram's parse mode.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  issuesMessage, draftMessage, outcomeMessage, outcomeLine, stoppedReadingMessage, readingAgainMessage,
  loggedOutMessage, triageFailedMessage, postBackFailedMessage, plainSendError, plainSheetError, plainClaudeError, plainActionError,
  plainShort, cutText, whoIn, ROOM, MAX_ISSUES,
} from "../lib/telegram-messages.mjs";
import { forLog, plainOf } from "../lib/telegram.mjs";

const MANA = "https://mana.example.com";
const CHAT = "https://mana.example.com/#/app/whatsapp?chat=Automation%20Check";
const DASHBOARD = "https://mana.example.com/#/app/whatsapp?view=dashboard";
const NOW = Date.UTC(2026, 11, 9, 13, 4); // 21:04 in Singapore
const SHEET = { url: "https://docs.google.com/spreadsheets/d/S1/edit", id: "S1", gid: "77" };
const draft = (o = {}) => ({ id: "Ab3_x-9Z", chat: "Automation Check", from: "mcp:acme", text: "Tamam, yarın bakarım.", status: "pending", ...o });

test("a new issue: who and the chat in bold, Claude's words, a button to its row", () => {
  const msg = issuesMessage([{ no: 15, row: 18, who: "Elif", problem: "Onay mesajı gitmedi" }], { chat: "Automation Check", sheet: SHEET, first: "A", last: "H", cockpitUrl: MANA });
  assert.equal(forLog(msg), "*Elif · Automation Check*: Onay mesajı gitmedi\n[Sheet → https://docs.google.com/spreadsheets/d/S1/edit#gid=77&range=A18:H18]");
  assert.equal(msg.html, "<b>Elif · Automation Check</b>: Onay mesajı gitmedi");
});

test("an issue that goes on says which, and a task or note made adds a line and a button each", () => {
  const issues = [
    { no: 14, row: 17, updated: true, who: "Murat", problem: "Yine EI numarası yanlış", task: { id: "t1", added: true, title: "Fix the EI number check" }, todo: "x" },
    { no: 16, row: 19, who: "Elif", problem: "Takvim boş", note: { name: "automation-check-16.md", added: true }, plan: { title: "Why the calendar is empty" } },
  ];
  const msg = issuesMessage(issues, { chat: "Automation Check", sheet: SHEET, first: "A", last: "H", cockpitUrl: MANA });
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
  const msg = issuesMessage([{ no: 3, problem: "Ödeme linki açılmıyor", task: { error: "the cockpit said 500: boom" }, note: { error: "no way to the cockpit" } }], { chat: "Ops", sheet: null, cockpitUrl: MANA });
  assert.equal(forLog(msg), "*Ops*: Ödeme linki açılmıyor\nCouldn't add the task: Mana didn't answer.\nCouldn't write the note: Mana didn't answer.");
  assert.deepEqual(msg.buttons, []);
});

test("issues: past MAX_ISSUES the rest are counted, with the chat a button away; a long problem is cut; the whole stays in Telegram's room", () => {
  const many = Array.from({ length: MAX_ISSUES + 3 }, (_, i) => ({ no: i + 1, row: i + 2, who: "W", problem: "x".repeat(2000) }));
  const msg = issuesMessage(many, { chat: "Ops", sheet: SHEET, first: "A", last: "C", cockpitUrl: MANA });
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
  assert.equal(forLog(triageFailedMessage({ chat: "Automation Check", step: "sheet", error: "sheets GET /v4/spreadsheets/S1/values/Issues!A:H: HTTP 403 {\"error\":{\"status\":\"PERMISSION_DENIED\"}}", cockpitUrl: MANA })),
    `Couldn't write to the sheet for Automation Check: Mana has no access to it.\n[Open in Mana → ${CHAT}]`);
  assert.equal(plainOf(triageFailedMessage({ chat: "Ops", step: "claude", error: "claude took longer than 300s and was stopped" }).html), "Couldn't go through the new messages in Ops: Claude took too long.");
  assert.equal(plainOf(triageFailedMessage({ chat: "Ops", step: "answer", error: "no JSON object in the answer" }).html), "Couldn't go through the new messages in Ops: Claude's answer couldn't be read.");
  assert.equal(forLog(postBackFailedMessage({ chat: "Automation Check", kind: "summary", error: "no summary: claude took longer than 120s", cockpitUrl: MANA })),
    `Couldn't post the voice note's summary back to Automation Check: Claude made no summary.\n[Open in Mana → ${CHAT}]`);
  for (const m of [stoppedReadingMessage({ since: NOW, cockpitUrl: MANA }), loggedOutMessage({ at: NOW, cockpitUrl: MANA }), triageFailedMessage({ chat: "Ops", step: "sheet", error: "Error: boom\n    at x (y.mjs:1:2)" })]) {
    assert.doesNotMatch(forLog(m), /WhatsApp watcher|step|\bat x\b|\/api\/|stack/i, forLog(m));
  }
});

test("plain reasons: the watcher's own reasons become words Alex reads at a glance", () => {
  assert.equal(plainSendError("another chat is open"), "another chat was open in WhatsApp");
  assert.equal(plainSendError("the chat kept closing"), "WhatsApp kept closing the chat");
  assert.equal(plainSendError("not seen as sent"), "it didn't show up as sent, so check the chat");
  assert.equal(plainSendError("the watcher restarted before this was confirmed sent; check the chat before sending it again"), "the watcher restarted while sending it, so check the chat");
  assert.equal(plainSendError("chat not found"), "WhatsApp didn't find the chat");
  assert.equal(plainSendError("error: Cannot read properties of undefined (reading 'x')"), "something went wrong while sending");
  assert.equal(plainSheetError("sheets POST /v4/spreadsheets/S1/values/Issues!A:H:append: HTTP 400 Unable to parse range: Issues!A:H"), "its tab wasn't found");
  assert.equal(plainSheetError("sheets GET x: HTTP 503 backend error"), "Google had a problem on its side");
  assert.equal(plainSheetError("The operation was aborted due to timeout"), "Google took too long to answer");
  assert.equal(plainSheetError("no Google key"), "Mana has no Google key");
  assert.equal(plainClaudeError("claude reached the $0.50 cap before answering"), "it would have cost more than its cap");
  assert.equal(plainClaudeError("claude failed: Credit balance is too low"), "Claude said: Credit balance is too low");
  assert.equal(plainActionError("the cockpit said 400: the week is full"), "the week is full");
  assert.equal(plainShort("Error: first line.\n    at stack (x.mjs:1:1)"), "first line");
  assert.equal(plainShort(`${"word ".repeat(40)}end`, 30), "word word word word word…");
  assert.deepEqual(cutText("  short  ", 10), { text: "short", cut: false });
  assert.deepEqual(cutText("abcdefghij", 5), { text: "abcd…", cut: true });
  assert.equal(whoIn(" ", "Ops"), "Ops");
});
