// A watched group renamed in WhatsApp (docs/decisions/0054): lib/renames.mjs, with the page passed in.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { lastWords, renamedRows, rowKey, sameGroup } from "../lib/renames.mjs";

const OLD = { name: "Alex's team" };
const OPS = { name: "Ops" };
const KEREM = { name: "Kerem", phone: "+905321234567" };
const watched = [OLD, OPS, KEREM];
const said = { "Alex's team": "O zaman aramaya baslayalim bugun", Ops: "tamam" };
const words = (name) => lastWords(said[name] ? [{ ts: 1, text: "older" }, { ts: 2, text: said[name] }] : []);
const look = (rows, tried = new Set()) => renamedRows({ groups: watched, known: [...watched, { name: "Send only" }], rows, words, tried })
  .map((r) => [r.title, r.groups.map((g) => g.name)]);
const row = (title, text = "") => ({ title, text: `${title}${text}` });

test("a row under a new title is worth a look when it still shows the group's last message, or the notice of the rename", () => {
  const ops = row("Ops", "10:42tamam");
  assert.deepEqual(look([ops, row("Alex ve Mana", "08:41You: O zaman  aramaya baslayalim bugun")]), [["Alex ve Mana", ["Alex's team"]]]);
  assert.deepEqual(look([ops, row("Alex ve Mana", '08:42You changed the group name to "Alex ve Mana"')]), [["Alex ve Mana", ["Alex's team"]]]);
  assert.deepEqual(look([ops, row("Alex ve Mana", "08:42Alex, grubun adını “Alex ve Mana” olarak değiştirdi")]), [["Alex ve Mana", ["Alex's team"]]]);
});

test("nothing else is: a chat Mana knows, one that says something else, a group still in the list, a row looked into before", () => {
  const same = row("Someone", "O zaman aramaya baslayalim bugun");
  assert.deepEqual(look([row("Family", "09:00hello all")]), [], "another chat");
  assert.deepEqual(look([row("Send only", "O zaman aramaya baslayalim bugun")]), [], "one in Mana already");
  assert.deepEqual(look([row("Alex's team", "x"), row("Ops"), same]), [], "no group is missing; a person missing is found by number");
  assert.deepEqual(look([same], new Set([rowKey(same)])), [], "looked into before");
  assert.deepEqual(look([row("Someone", "tamam")]), [], "a last message too short to go by");
  assert.equal(lastWords([{ ts: 1, text: "[voice note] 0:38" }]), "");
  assert.equal(lastWords([]), "");
});

const page = (chats) => {
  const asked = [];
  let shown = "";
  return {
    asked,
    open: async (title) => { asked.push(title); if (!chats[title]) return { result: "not-found", count: 0 }; shown = title; return { result: "opened", count: chats[title].count ?? 1 }; },
    ids: async (title) => (shown === title ? chats[title].ids : null),
    idsOf: (name) => ({ "Alex's team": ["a1", "a2"], Ops: ["o1"] })[name] || [],
  };
};

test("the row is the group when the chat holds the group's messages", async () => {
  const p = page({ "Alex ve Mana": { ids: ["a2", "n1"] } });
  assert.equal(await sameGroup({ title: "Alex ve Mana", groups: [OLD] }, p), OLD);
  assert.deepEqual(p.asked, ["Alex's team", "Alex ve Mana"]);
  const both = page({ "Alex ve Mana": { ids: ["a2", "n1"] } });
  assert.equal(await sameGroup({ title: "Alex ve Mana", groups: [OLD, OPS] }, both), OLD, "the right one of two that are gone");
});

test("a chat that isn't in Mana stays closed while the group is still there, and a name alone proves nothing", async () => {
  const there = page({ "Alex's team": { ids: ["a1"] }, Someone: { ids: ["a1"] } });
  assert.equal(await sameGroup({ title: "Someone", groups: [OLD] }, there), null);
  assert.deepEqual(there.asked, ["Alex's team"], "never opened");
  assert.equal(await sameGroup({ title: "Someone", groups: [OLD] }, page({ Someone: { ids: ["x9"] } })), null, "other messages");
  assert.equal(await sameGroup({ title: "Someone", groups: [OLD] }, page({ Someone: { ids: ["a1"], count: 2 } })), null, "two chats with the title");
});
