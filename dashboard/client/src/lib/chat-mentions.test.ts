import { test } from "node:test";
import assert from "node:assert/strict";
import { chatHref, findMentions, mentionAt } from "./chat-mentions";

const NAMES = ["Deniz Gürsoy", "Gökay Özer", "Hotel Lindner - Elif", "Ida Lila", "Kerem Gursoy", "Kargo Takip"];
const names = (text: string): string[] => findMentions(text, NAMES).map((m) => m.name);

test("@name: a word that starts one chat's name is that chat, typed on any keyboard", () => {
  assert.deepEqual(findMentions("ask @deniz about the video", NAMES), [{ start: 4, end: 10, name: "Deniz Gürsoy" }]);
  assert.deepEqual(names("@gokay Bey'in onayına yaz"), ["Gökay Özer"]);
  assert.deepEqual(names("@GÖKAY and @ida"), ["Gökay Özer", "Ida Lila"]);
  // A later word counts when no chat's name starts with it.
  assert.deepEqual(names("check with @elif"), ["Hotel Lindner - Elif"]);
  assert.deepEqual(names("(@kargo)"), ["Kargo Takip"]);
});

test("@name: the chat's whole name is taken whole, and wins over a word", () => {
  assert.deepEqual(findMentions("@Deniz Gürsoy'e yaz", NAMES), [{ start: 0, end: 13, name: "Deniz Gürsoy" }]);
  assert.deepEqual(findMentions("@hotel lindner - elif now", NAMES), [{ start: 0, end: 21, name: "Hotel Lindner - Elif" }]);
  assert.deepEqual(mentionAt("Ida Lilac", 0, NAMES), { end: 3, name: "Ida Lila" }, "a longer word is not the whole name");
});

test("@name: what could be two chats, or none, stays text", () => {
  assert.deepEqual(names("@a"), [], "too short");
  assert.deepEqual(names("@gursoy"), [], "two chats end in it");
  assert.deepEqual(names("@nobody here"), []);
  assert.deepEqual(names("someone@example.com and x.com/@deniz"), [], "an email address and a handle in an address");
  assert.deepEqual(findMentions("@deniz", []), []);
});

test("@name: the link is the WhatsApp page's address for the chat", () => {
  assert.equal(chatHref("Gökay Özer"), "#/app/whatsapp?chat=G%C3%B6kay%20%C3%96zer");
});
