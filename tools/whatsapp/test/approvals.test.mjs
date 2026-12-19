import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCallback, loadOffset, saveOffset, approvalPoller, WEBHOOK_LINE } from "../lib/approvals.mjs";

// What's left of approvals in Telegram: older drafts' Send and Skip, until they're decided. The messages Telegram
// gets now are test/telegram-messages.test.mjs.
const ID = "Ab3_x-9Z";
const KEY = "0123456789abcdef0123456789abcdef";
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("door B's presses carry the id and the key, inside Telegram's 64 bytes", () => {
  for (const data of [`a:${ID}:${KEY}`, `r:${ID}:${KEY}`]) assert.ok(Buffer.byteLength(data) <= 64);
  assert.deepEqual(parseCallback(`a:${ID}:${KEY}`), { decision: "approve", id: ID, key: KEY });
  assert.deepEqual(parseCallback(`r:${ID}:${KEY}`), { decision: "reject", id: ID, key: KEY });
  for (const bad of [`x:${ID}:${KEY}`, `a:${ID}:${KEY.toUpperCase()}`, `a:${ID}:${KEY}0`, `a:short:${KEY}`, "", null]) assert.equal(parseCallback(bad), null, String(bad));
});

// A fake Telegram: getUpdates answers from the script, then waits like a long poll until it's aborted.
function telegram(script) {
  const calls = [];
  let idle;
  const waiting = new Promise((r) => { idle = r; });
  const fetchFn = async (url, init) => {
    const method = url.split("/").pop();
    calls.push({ method, body: JSON.parse(init.body) });
    if (method === "answerCallbackQuery") return json({ ok: true, result: true });
    if (method !== "getUpdates") return json({ ok: false, description: `unexpected ${method}` }, 400);
    const next = script.shift();
    if (next) return json(next.body, next.status ?? 200);
    idle();
    return new Promise((_, no) => init.signal.addEventListener("abort", () => no(new DOMException("aborted", "AbortError"))));
  };
  return { fetchFn, calls, waiting, answers: () => calls.filter((c) => c.method === "answerCallbackQuery").map((c) => [c.body.callback_query_id, c.body.text]) };
}

test("a press from Alex decides; anyone else's is refused, answered and logged; the offset is kept", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-approvals-"));
  try {
    const file = join(dir, "work", "approvals.json");
    const tg = telegram([{ body: { ok: true, result: [
      { update_id: 100, callback_query: { id: "cq1", from: { id: 42 }, data: `a:${ID}:${KEY}` } },
      { update_id: 101, callback_query: { id: "cq2", from: { id: 666 }, data: `a:${ID}:${KEY}` } },
      { update_id: 102, callback_query: { id: "cq3", from: { id: 42 }, data: `r:Zz9_aa-1:${KEY}` } },
      { update_id: 103, callback_query: { id: "cq4", from: { id: 42 }, data: "something else" } },
    ] } }]);
    const decisions = [];
    const logs = [];
    const poller = approvalPoller({
      token: "9:t", chatId: "42", file, fetchFn: tg.fetchFn, log: (l) => logs.push(l),
      onDecision: async (c) => { decisions.push(c); return c.id === ID ? { ok: true } : { ok: false, error: "already sent" }; },
    });
    poller.start();
    await tg.waiting;
    await poller.stop();
    assert.deepEqual(decisions, [{ decision: "approve", id: ID, key: KEY, who: "telegram:42" }, { decision: "reject", id: "Zz9_aa-1", key: KEY, who: "telegram:42" }]);
    assert.deepEqual(logs, ["approval refused: telegram user 666"]);
    assert.deepEqual(tg.answers(), [["cq1", "Sending it now."], ["cq2", "Not for you."], ["cq3", "Not done: already sent."], ["cq4", "That button isn't a draft's."]]);
    const polls = tg.calls.filter((c) => c.method === "getUpdates").map((c) => c.body);
    assert.deepEqual(polls, [{ timeout: 50, allowed_updates: ["callback_query"] }, { offset: 104, timeout: 50, allowed_updates: ["callback_query"] }]);
    assert.equal(loadOffset(file), 104);
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a 409 (the bot has a webhook) stops the polling with one line, and the webhook is left alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-approvals-"));
  try {
    const tg = telegram([{ status: 409, body: { ok: false, error_code: 409, description: "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first" } }]);
    const logs = [];
    const poller = approvalPoller({ token: "9:t", chatId: "42", file: join(dir, "approvals.json"), fetchFn: tg.fetchFn, log: (l) => logs.push(l), onDecision: async () => ({ ok: true }) });
    await poller.start();
    assert.deepEqual(logs, ["approval bot: it has a webhook, inline buttons can't work; set WA_APPROVAL_BOT_TOKEN to a bot without one"]);
    assert.equal(logs[0], WEBHOOK_LINE);
    assert.deepEqual(tg.calls.map((c) => c.method), ["getUpdates"], "one call, no deleteWebhook");
    assert.equal(poller.running(), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the offset survives a restart; errors wait longer each time; a token Telegram doesn't know stops it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-approvals-"));
  try {
    const file = join(dir, "approvals.json");
    saveOffset(file, 555);
    assert.equal(loadOffset(file), 555);
    const tg = telegram([
      { status: 502, body: { ok: false, description: "Bad Gateway" } },
      { status: 502, body: { ok: false, description: "Bad Gateway" } },
      { body: { ok: true, result: [] } },
      { status: 401, body: { ok: false, description: "Unauthorized" } },
    ]);
    const waits = [];
    const logs = [];
    const poller = approvalPoller({ token: "9:t", chatId: "42", file, fetchFn: tg.fetchFn, log: (l) => logs.push(l), wait: async (ms) => { waits.push(ms); }, onDecision: async () => ({ ok: true }) });
    await poller.start();
    assert.deepEqual(waits, [5000, 10_000]);
    assert.deepEqual(logs, ["error approval bot: Bad Gateway; next try in 5s", "error approval bot: Bad Gateway; next try in 10s", "approval bot: Telegram doesn't know WA_APPROVAL_BOT_TOKEN (Unauthorized); stopped"]);
    assert.ok(tg.calls.every((c) => c.body.offset === 555), "every poll asks from the saved offset");
    writeFileSync(file, "garbage");
    assert.equal(loadOffset(file), 0);
    assert.equal(loadOffset(join(dir, "missing.json")), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
