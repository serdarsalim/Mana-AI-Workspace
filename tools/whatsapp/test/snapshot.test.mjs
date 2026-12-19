// lib/snapshot.mjs: dev Mana's copy of the watcher. Its fetch for this Mac only, its Telegram that writes to the
// log, when the copy was pulled, and a send pretended in the copy. watcher.test.mjs runs the copy end to end.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { truthy, loopbackOnly, devTelegram, readSnapshot, sendInCopy } from "../lib/snapshot.mjs";
import { telegramSend, telegramEdit } from "../lib/telegram.mjs";

test("loopbackOnly: this Mac's addresses go through; any other host is refused before it leaves", async () => {
  const went = [];
  const guarded = loopbackOnly(async (input) => { went.push(String(input)); return new Response("ok"); });
  for (const url of ["http://127.0.0.1:7417/api/x", "http://localhost:8846/status", "http://[::1]:8846/status", new URL("http://127.0.0.1:1/")]) {
    assert.equal(await (await guarded(url)).text(), "ok");
  }
  for (const url of ["https://api.telegram.org/bot123:abc/sendMessage", "https://sheets.googleapis.com/v4/x", "http://127.0.0.1.example.com/", "http://10.0.0.5/", "not a url"]) {
    await assert.rejects(guarded(url), /reaches no host but this Mac/, url);
  }
  await assert.rejects(guarded(new Request("https://api.anthropic.com/v1/messages")), /api\.anthropic\.com refused/);
  assert.equal(went.length, 4, "nothing refused was called");
});

test("devTelegram: what the watcher would send or rewrite goes to the log as Alex would read it, with its buttons, answered as Telegram would", async () => {
  const lines = [];
  const tg = devTelegram((l) => lines.push(l));
  const draft = { html: "<b>To Begüm</b>: Akşam 8'de &lt;tamam&gt;?", buttons: [[{ text: "Open in Mana", url: "http://127.0.0.1:7417/#/app/whatsapp?chat=Beg%C3%BCm" }]] };
  const a = await telegramSend({ token: "123:secret-token", chatId: "42", msg: draft }, tg);
  const b = await telegramSend({ token: "123:secret-token", chatId: "42", msg: "Ping" }, tg);
  assert.deepEqual([a.ok, a.id, b.id], [true, 1, 2]);
  assert.deepEqual(await telegramEdit({ token: "123:secret-token", chatId: "42", messageId: 1, msg: { html: "<b>To Begüm</b>: Akşam 8'de?\nSkipped", buttons: [] } }, tg), { ok: true, status: 200 });
  assert.deepEqual(lines, [
    "telegram (dev, not sent): *To Begüm*: Akşam 8'de <tamam>?\n[Open in Mana → http://127.0.0.1:7417/#/app/whatsapp?chat=Beg%C3%BCm]",
    "telegram (dev, not sent): Ping",
    "telegram (dev, not sent): message 1 rewritten: *To Begüm*: Akşam 8'de?\nSkipped",
  ]);
  assert.doesNotMatch(lines.join("\n"), /secret-token/, "the token stays out of the log");
});

test("readSnapshot: when the copy was pulled, or null", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-snap-"));
  try {
    assert.deepEqual(readSnapshot(dir), { pulledAt: null });
    writeFileSync(join(dir, "SNAPSHOT.json"), JSON.stringify({ pulledAt: "2026-12-07T09:30:00+08:00" }));
    assert.deepEqual(readSnapshot(dir), { pulledAt: "2026-12-07T01:30:00.000Z" });
    writeFileSync(join(dir, "SNAPSHOT.json"), "{ not json");
    assert.deepEqual(readSnapshot(dir), { pulledAt: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(["1", "true", "on", " yes ", "0", "", undefined, "no"].map(truthy), [true, true, true, true, false, false, false, false]);
});

test("sendInCopy: the message joins its chat in the copy as Alex's, marked dev, once", () => {
  const state = { messages: [{ id: "m1", group: "Ops", text: "Merhaba" }] };
  const d = { id: "abcd1234", chat: "Ops", text: "Bakıyorum", dev: false };
  assert.equal(sendInCopy(state, d, 1000), "dev_abcd1234");
  assert.equal(sendInCopy(state, d, 2000), "dev_abcd1234");
  assert.equal(d.dev, true);
  assert.deepEqual(state.messages.slice(1), [{ id: "dev_abcd1234", group: "Ops", sender: "", ts: 1000, text: "Bakıyorum", links: [], out: true, seenAt: 1000, triagedAt: 1000, dev: true }]);
});
