// Run with pnpm exec unrun src/lib/running-chat.test.ts. What the cockpit's chat needs of the one conversation: found
// first in the chat list, read from its end in parts, and a turn without a session (a GPT model) leaves nothing stale
// behind. A temporary database, never Mana's dev or production data.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "running-chat-"));
process.env.MANA_DASHBOARD_ROOT = process.cwd();
process.env.MANA_DB_PATH = path.join(dir, "test.db");
process.env.MANA_OWNER_LOGIN = "alex@example.com";
process.env.MANA_OWNER_NAME = "Alex Doe";
process.env.MANA_OWNER_TZ = "Europe/Dublin";

const { addMessage, createThread, db, listThreads, messagePage, searchThreads } = await import("./db");
const { beginTurn, endTurn, forgetSession, mainThread, withPassages } = await import("./mana-conversation");

try {
  // First in the list and marked, however long ago he last wrote in it.
  const main = mainThread();
  addMessage({ threadId: main, role: "user", content: "the harbour ferry" });
  const other = Number(createThread({ title: "An old chat", persona: "house", lean: true }).id);
  addMessage({ threadId: other, role: "user", content: "the harbour ferry too" });
  db.prepare("UPDATE threads SET last_msg_at = 1 WHERE id = ?").run(main);
  assert.deepEqual(listThreads(300).map((t) => [t.id, t.main]), [[main, 1], [other, null]]);
  assert.equal(listThreads(1)[0]?.id, main, "in the list whatever its length");
  assert.deepEqual(searchThreads("harbour").map((t) => [t.id, t.main]).sort(), [[main, 1], [other, null]].sort());

  // Its end first, then what came before, with nothing missed or shown twice.
  for (let i = 1; i <= 7; i++) addMessage({ threadId: main, role: i % 2 ? "mentor" : "user", content: `m${i}`, toolCalls: i === 7 ? { channel: "whatsapp" } : null });
  const last = messagePage(main, 3);
  assert.deepEqual([last.messages.map((m) => m.content), last.more], [["m5", "m6", "m7"], true]);
  assert.equal(last.messages[2]?.tool_calls?.channel, "whatsapp", "with the window it was said in");
  const before = messagePage(main, 5, last.messages[0]!.id);
  assert.deepEqual([before.messages.map((m) => m.content), before.more], [["the harbour ferry", "m1", "m2", "m3", "m4"], false]);
  assert.deepEqual(messagePage(main, 80, before.messages[0]!.id), { messages: [], more: false });

  // After a turn on GPT, Claude starts afresh here and hears what was said meanwhile. WhatsApp's session goes on.
  const wa = beginTurn("whatsapp", "p");
  endTurn(wa);
  const here = beginTurn("cockpit", "p");
  endTurn(here);
  forgetSession("cockpit");
  addMessage({ threadId: main, role: "user", content: "asked of GPT" });
  const next = beginTurn("cockpit", "p");
  assert.equal(next.resume, false);
  assert.match(next.carried, /asked of GPT/);
  const waNext = beginTurn("whatsapp", "p");
  assert.deepEqual([waNext.resume, waNext.sessionId], [true, wa.sessionId]);

  // GPT reads what he quoted and forwarded with his words, as somebody else's.
  assert.equal(withPassages("what do they want?", { forwarded: ['Send "it" now'], quotes: ["Done."] }), '[quoting: "Done."]\n[forwarded: "Send ”it” now"]\nwhat do they want?');
  assert.equal(withPassages("just this", null), "just this");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log("Running chat: first in the list, read from its end, and never a stale session.");
