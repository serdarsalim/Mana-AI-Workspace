import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanJid, jidOfDataId, cleanPhone, chatType, phoneOf, waTitle, hasIdentity, identityMatch, sendToList, sendToEntry, identityOf } from "../lib/jid.mjs";

test("ids: tidied, c.us for s.whatsapp.net, nothing that isn't one", () => {
  assert.equal(cleanJid(" 6591234567@S.WhatsApp.net "), "6591234567@c.us");
  assert.equal(cleanJid("120363041234567890@g.us"), "120363041234567890@g.us");
  assert.equal(cleanJid("6591234567-1601234567@g.us"), "6591234567-1601234567@g.us", "a group made before 2020");
  assert.equal(cleanJid("201234567890123@lid"), "201234567890123@lid");
  for (const bad of [null, "", "ahmet@c.us", "6591234567", "status@broadcast", "120363041234567890@newsletter", "1@c.us"]) assert.equal(cleanJid(bad), null, String(bad));
});

test("a message row's data-id: the chat's id in older builds, nothing in today's bare ids", () => {
  assert.equal(jidOfDataId("false_6591234567@c.us_3EB0C0FFEE"), "6591234567@c.us");
  assert.equal(jidOfDataId("true_6591234567@c.us_3EB0C0FFEE"), "6591234567@c.us", "Alex's own message names the chat too");
  assert.equal(jidOfDataId("false_120363041234567890@g.us_3EB0C0FFEE_6591234567@c.us"), "120363041234567890@g.us", "in a group, the group, not the sender");
  assert.equal(jidOfDataId("3EB0C0FFEE1234"), null, "today's build");
  assert.equal(jidOfDataId(""), null);
});

test("numbers, types and titles", () => {
  assert.equal(cleanPhone("+65 9123 4567"), "+6591234567");
  assert.equal(cleanPhone("Ahmet"), null);
  assert.equal(cleanPhone("+12"), null);
  assert.deepEqual([chatType({ jid: "120363041234567890@g.us" }), chatType({ jid: "6591234567@c.us" }), chatType({ jid: "201234567890@lid" }), chatType({})], ["group", "contact", "contact", null]);
  assert.equal(chatType({ phone: "+65 9123 4567" }), "contact", "a number and no id: a contact, as a group has no number");
  assert.equal(phoneOf({ jid: "6591234567@c.us" }), "+6591234567");
  assert.equal(phoneOf({ jid: "201234567890@lid" }), null, "a lid id hides the number");
  assert.equal(phoneOf({ jid: "201234567890@lid", phone: "+65 9123 4567" }), "+6591234567");
  assert.equal(waTitle({ name: "Ahmet SG", title: "Ahmet" }), "Ahmet");
  assert.equal(waTitle({ name: " Ops ", title: "" }), "Ops");
  assert.deepEqual([hasIdentity({ name: "Ops" }), hasIdentity({ jid: "6591234567@c.us" }), hasIdentity({ phone: "+6591234567" })], [false, true, true]);
  assert.deepEqual(identityOf({ name: "Ahmet", jid: "6591234567@c.us" }), { title: null, jid: "6591234567@c.us", phone: "+6591234567", type: "contact" });
});

test("is the open chat the one in groups.json: by id, else by number, else unknown", () => {
  const ahmetSG = { name: "Ahmet SG", title: "Ahmet", jid: "6591234567@c.us" };
  assert.equal(identityMatch(ahmetSG, { jid: "6591234567@c.us" }), "match");
  assert.equal(identityMatch(ahmetSG, { jid: "905321234567@c.us" }), "mismatch", "the other Ahmet");
  assert.equal(identityMatch(ahmetSG, { phone: "+65 9123 4567" }), "match", "the number in the contact's info");
  assert.equal(identityMatch(ahmetSG, { phone: "+90 532 123 4567" }), "mismatch");
  assert.equal(identityMatch(ahmetSG, {}), "unknown", "the page showed nothing to check");
  assert.equal(identityMatch({ name: "Ops" }, { jid: "120363041234567890@g.us" }), "unknown", "the entry knows nothing yet");
  assert.equal(identityMatch({ name: "Ops", jid: "120363041234567890@g.us" }, { jid: "120363049999999999@g.us" }), "mismatch");
  // A contact's lid id and its c.us id are one chat written two ways: only a number can tell.
  assert.equal(identityMatch(ahmetSG, { jid: "201234567890123@lid" }), "unknown");
  assert.equal(identityMatch(ahmetSG, { jid: "201234567890123@lid", phone: "+6591234567" }), "match");
  assert.equal(identityMatch({ name: "Ops", jid: "120363041234567890@g.us" }, { jid: "201234567890123@lid" }), "mismatch", "a group is never a contact");
});

test("sendTo: bare names and entries, checked, each chat once", () => {
  const s = sendToList(["Ops", { name: " Ahmet ", title: "Ahmet", jid: "6591234567@s.whatsapp.net", phone: "+65 9123 4567" }, "Ops", { name: "Twin", jid: "6591234567@c.us" }, { name: "Bad", phone: "x" }, 7, ""]);
  assert.deepEqual(s.chats, [{ name: "Ops" }, { name: "Ahmet", jid: "6591234567@c.us", phone: "+6591234567" }]);
  assert.deepEqual(s.problems, ["Twin is the same WhatsApp chat as Ahmet", "Bad: phone is not a number: x", "7 is not a chat name", '"" is not a chat name']);
  assert.deepEqual(sendToList(undefined), { chats: [], problems: [] });
  assert.deepEqual(sendToList({}).problems, ["sendTo must be a list"]);
  assert.deepEqual(s.chats.map(sendToEntry), ["Ops", { name: "Ahmet", jid: "6591234567@c.us", phone: "+6591234567" }]);
});
