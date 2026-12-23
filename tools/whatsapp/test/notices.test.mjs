// Cards in Mana's Notifications (lib/notices.mjs): the sentence, the key and the chat for each failure, and the board
// that posts them through the cockpit (lib/cockpit.mjs) one at a time, asking again while the cockpit restarts.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NOTICE_WAIT_MS, LOGGED_OUT, STOPPED, loggedOutNotice, noticeBoard, postBackNotice, replyNotice, replyWhy, sendFailedNotice, stoppedNotice, triageKey, triageNotice,
} from "../lib/notices.mjs";
import { cockpitClient } from "../lib/cockpit.mjs";
import { loggedOutMessage, postBackFailedMessage, stoppedReadingMessage, triageFailedMessage } from "../lib/telegram-messages.mjs";
import { plainOf } from "../lib/telegram.mjs";

const AT = Date.UTC(2026, 11, 9, 6, 29, 12);
const said = (msg) => plainOf(msg.html);

test("a failed send: why in plain words, the start of its text, its chat; one card per draft", () => {
  // What happened on the Pro, 2026-12-09, as the card says it.
  const d = { id: "lusV10TK", chat: "Alex Singapore", text: "Bugün gelmiyorum,\nyarın konuşalım.", error: "another chat is open" };
  assert.deepEqual(sendFailedNotice(d), {
    key: "send:lusV10TK", title: "Couldn't send to Alex Singapore: another chat was open in WhatsApp.", body: "“Bugün gelmiyorum, yarın konuşalım.”", chat: "Alex Singapore",
  });
  assert.equal(sendFailedNotice({ ...d, error: "the chat kept closing" }).title, "Couldn't send to Alex Singapore: WhatsApp kept closing the chat.");
  assert.equal(sendFailedNotice({ ...d, error: "not seen as sent" }).title, "Couldn't send to Alex Singapore: it didn't show up as sent, so check the chat.");
  const cut = sendFailedNotice({ ...d, text: `${"kelime ".repeat(40)}son` }).body;
  assert.ok(cut.length <= 122 && cut.endsWith("…”"), "at most 120 characters of it, quoted");
  assert.equal("body" in sendFailedNotice({ ...d, text: "" }), false);
});

test("the other failures say what Telegram says, with the chat their button opens", () => {
  const post = postBackNotice({ chat: "Automation Check", kind: "summary", error: "no summary: claude took longer than 120s", note: "false_1203@g.us_3EB0" });
  assert.equal(post.title, said(postBackFailedMessage({ chat: "Automation Check", kind: "summary", error: "no summary: claude took longer than 120s" })));
  assert.equal(post.chat, "Automation Check");
  assert.match(post.key, /^voice:[0-9a-f]{12}$/);
  assert.equal(postBackNotice({ chat: "Automation Check", kind: "summary", error: "x", note: "false_1203@g.us_3EB0" }).key, post.key, "one card per note");
  assert.notEqual(postBackNotice({ chat: "Automation Check", kind: "summary", error: "x", note: "another" }).key, post.key);

  const sheet = triageNotice({ chat: "Automation Check", step: "sheet", says: "Google Sheets isn't answering right now.", at: AT });
  assert.deepEqual(sheet, {
    key: `${triageKey("Automation Check")}${AT}`, title: "What came in on Automation Check isn't filed yet. Google Sheets isn't answering right now.", chat: "Automation Check",
  });
  assert.equal(sheet.title, said(triageFailedMessage({ chat: "Automation Check", step: "sheet", says: "Google Sheets isn't answering right now." })));
  // A long name, or one that starts another's, keeps its key short and its cards its own.
  const long = "🇸🇬 ".repeat(60);
  assert.ok(triageNotice({ chat: long, step: "claude", says: "x", at: AT }).key.length < 40);
  assert.ok(!`${triageKey("Ops:1")}${AT}`.startsWith(triageKey("Ops")));

  assert.deepEqual(replyNotice({ chat: "Ops", kind: "mana", id: "m9", why: replyWhy("claude took longer than 120s and was stopped") }).title, "Mana couldn't answer @mana in Ops: Claude took too long.");
  assert.equal(replyNotice({ chat: "Ops", kind: "ask", id: "m9", why: replyWhy("Claude's answer wasn't the JSON asked for") }).title, "Mana couldn't draft an answer to a question in Ops: Claude's answer couldn't be read.");

  const stopped = stoppedNotice({ since: AT });
  assert.deepEqual(stopped, { key: `${STOPPED}${AT}`, title: said(stoppedReadingMessage({ since: AT })) });
  assert.equal(stopped.title, "WhatsApp stopped reading at 14:29. Restart it in Mana.");
  const out = loggedOutNotice({ at: AT });
  assert.deepEqual(out, { key: `${LOGGED_OUT}${AT}`, title: said(loggedOutMessage({ at: AT })) });
  assert.equal("chat" in stopped || "chat" in out, false, "no chat: the button opens the WhatsApp page's Dashboard");
});

// A cockpit whose answers are scripted: each call takes the next one (an Error with retry, or the JSON it answers).
function scriptedCockpit(answers) {
  const calls = [];
  const fetch = async (url, o) => {
    calls.push({ path: new URL(url).pathname, secret: o.headers["x-mana-secret"], body: JSON.parse(o.body) });
    const a = answers.shift() ?? { status: 200, json: { ok: true, id: calls.length, added: true } };
    if (a instanceof Error) throw a;
    return { ok: a.status < 300, status: a.status, json: async () => a.json };
  };
  return { calls, client: cockpitClient({ api: "http://127.0.0.1:7317", secret: "s3cret-s3cret-s3cret-42", fetch }) };
}

test("the board: through the cockpit with the secret, one at a time and in order, asked again while it restarts", async () => {
  const down = Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  const { calls, client } = scriptedCockpit([down, { status: 502, json: { error: "restarting" } }, { status: 200, json: { ok: true, id: 7, added: true } }, { status: 200, json: { ok: true, cleared: 1 } }]);
  const waits = [];
  const logs = [];
  const board = noticeBoard({ cockpit: client, log: (l) => logs.push(l), sleep: async (ms) => { waits.push(ms); } });
  const card = { key: `${STOPPED}${AT}`, title: "WhatsApp stopped reading at 14:29. Restart it in Mana." };
  const posted = board.post(card);
  const cleared = board.clear(STOPPED);
  assert.deepEqual(await posted, { ok: true, id: 7, added: true });
  assert.deepEqual(await cleared, { ok: true, cleared: 1 });
  assert.deepEqual(calls.map((c) => c.path), ["/api/whatsapp/actions/notify", "/api/whatsapp/actions/notify", "/api/whatsapp/actions/notify", "/api/whatsapp/actions/clear"], "the clear waits for the card it clears");
  assert.deepEqual(calls[0].body, card);
  assert.deepEqual(calls[3].body, { key: STOPPED });
  assert.ok(calls.every((c) => c.secret === "s3cret-s3cret-s3cret-42"));
  assert.deepEqual(waits, NOTICE_WAIT_MS.slice(0, 2));
  assert.deepEqual(logs, [`notifications: posted ${card.key}`, "notifications: cleared 1 under stopped:"]);
});

test("the board: a refusal isn't asked again, a cockpit that stays down is given up on, and nothing ever throws", async () => {
  const refused = scriptedCockpit([{ status: 400, json: { error: "title is empty" } }]);
  const logs = [];
  const board = noticeBoard({ cockpit: refused.client, log: (l) => logs.push(l), sleep: async () => {} });
  assert.equal(await board.post({ key: "send:x", title: "" }), null);
  assert.equal(refused.calls.length, 1);
  assert.deepEqual(logs, ["error notifications: couldn't post send:x: the cockpit said 400: title is empty"]);

  const down = () => Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  const gone = scriptedCockpit(Array.from({ length: 10 }, down));
  const waits = [];
  const quiet = noticeBoard({ cockpit: gone.client, log: () => {}, sleep: async (ms) => { waits.push(ms); } });
  assert.equal(await quiet.post({ key: "send:y", title: "t" }), null);
  assert.equal(gone.calls.length, NOTICE_WAIT_MS.length + 1);
  assert.deepEqual(waits, NOTICE_WAIT_MS);
  // Stopping: not asked again.
  const stop = scriptedCockpit([down(), down()]);
  assert.equal(await noticeBoard({ cockpit: stop.client, log: () => {}, sleep: async () => {}, stopping: () => true }).post({ key: "k", title: "t" }), null);
  assert.equal(stop.calls.length, 1);
});

test("the board without a cockpit: the log says what the card would have said, never its text", async () => {
  const logs = [];
  const board = noticeBoard({ cockpit: null, off: "no WA_COCKPIT_SECRET", log: (l) => logs.push(l) });
  assert.equal(await board.post(sendFailedNotice({ id: "a1", chat: "Ops", text: "Gizli mesaj", error: "chat not found" })), null);
  assert.equal(await board.clear(STOPPED), null);
  assert.deepEqual(logs, ["notifications: off (no WA_COCKPIT_SECRET); the card would say: Couldn't send to Ops: WhatsApp didn't find the chat."]);
});
