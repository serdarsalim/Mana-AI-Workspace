import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chatsFor, messagesSince, newsFor, ago, line, START_LOOKBACK_MS } from "./whatsapp-news.js";

const NOW = Date.UTC(2026, 11, 8, 12, 0);
const MIN = 60_000;
const keys = new Set(["pulse", "pulsedev"]);
const groups = { groups: [{ name: "Automation Check", project: "Pulse" }, { name: "Alex Singapore", project: "Test" }, { name: "No project" }] };
const state = {
  messages: [
    { id: "a", group: "Automation Check", sender: "Maya", ts: NOW - 10 * MIN, text: "Mesaj  gitmedi\nhala" },
    { id: "b", group: "Automation Check", sender: "", ts: NOW - 2 * MIN, text: "x", out: true },
    { id: "c", group: "Alex Singapore", sender: "Alex", ts: NOW - 1 * MIN, text: "test" },
    { id: "d", group: "Automation Check", sender: "Maya", ts: NOW - 5 * 86_400_000, text: "old" },
  ],
};

function home() {
  const dir = mkdtempSync(path.join(tmpdir(), "wa-news-"));
  writeFileSync(path.join(dir, "groups.json"), JSON.stringify(groups));
  writeFileSync(path.join(dir, "state.json"), JSON.stringify(state));
  return dir;
}

test("chatsFor: a watched chat belongs to the app its project names", () => {
  assert.deepEqual(chatsFor(groups, keys), ["Automation Check"]);
  assert.deepEqual(chatsFor(groups, new Set(["mana"])), []);
  assert.deepEqual(chatsFor(null, keys), []);
});

test("messagesSince: only the app's chats, after since, oldest first, Alex's own named, text on one line", () => {
  const got = messagesSince(state, ["Automation Check"], NOW - 60 * MIN, undefined, "Alex");
  assert.deepEqual(got.map((m) => [m.sender, m.text]), [["Maya", "Mesaj gitmedi hala"], ["Alex", "x"]]);
  assert.equal(messagesSince(state, ["Automation Check"], NOW - 60 * MIN, 1).length, 1);
  assert.equal(line(got[0], NOW), "Maya in Automation Check, 10 min ago: Mesaj gitmedi hala");
  assert.equal(ago(NOW - 30_000, NOW), "just now");
  assert.equal(ago(NOW - 3 * 3_600_000, NOW), "3 h ago");
});

test("newsFor: start_session looks back 3 days at first, then from its last look", async () => {
  const dir = home();
  const first = await newsFor({ keys, key: "start:pulse", now: NOW, home: dir });
  assert.deepEqual(first.chats, ["Automation Check"]);
  assert.equal(first.since, NOW - START_LOOKBACK_MS);
  assert.deepEqual(first.messages.map((m) => m.text), ["Mesaj gitmedi hala", "x"], "the 5-day-old one is past the window");
  const again = await newsFor({ keys, key: "start:pulse", now: NOW + MIN, home: dir });
  assert.deepEqual(again.messages, [], "nothing new since the last look");
  assert.equal(JSON.parse(readFileSync(path.join(dir, "news-cursors.json"), "utf8"))["start:pulse"], NOW + MIN);
});

test("newsFor: the hook's first call only starts counting; then it sees what came after", async () => {
  const dir = home();
  const first = await newsFor({ keys, key: "hook:s1", first: "none", now: NOW - 5 * MIN, home: dir });
  assert.deepEqual(first.messages, []);
  const next = await newsFor({ keys, key: "hook:s1", first: "none", now: NOW, home: dir });
  assert.deepEqual(next.messages.map((m) => m.text), ["x"]);
  const fromStart = await newsFor({ keys, key: "hook:s3", first: "none", from: NOW - 5 * MIN, now: NOW, home: dir });
  assert.deepEqual(fromStart.messages.map((m) => m.text), ["x"], "a first call counts from the session's start when given");
  assert.equal(await newsFor({ keys: new Set(["mana"]), key: "hook:s1", home: dir }), null, "no watched chat, nothing");
  assert.equal(await newsFor({ keys, key: "hook:s2", home: path.join(dir, "missing") }), null, "no watcher here, nothing");
});
