// lib/open.mjs: which chat is which, against a made-up WhatsApp whose search, open chat and contact info
// behave like the page scripts (lib/wa.mjs JS_OPEN_CHAT, JS_CHAT_FACTS, JS_CONTACT_INFO).
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { openVerified, openProblem, learnable, identityKey, factsKey } from "../lib/open.mjs";

const SG = { title: "Ahmet", jid: "6591234567@c.us", phone: "+6591234567" };
const TR = { title: "Ahmet", jid: "905321234567@c.us", phone: "+905321234567" };
const OPS = { title: "Automation Check", jid: "120363041234567890@g.us", group: true };

// ids: the open chat's id shows in its message rows, as older builds wrote them (JS_CHAT_FACTS finds it); else,
// as in today's build, only the contact info tells, and only for a contact. A chat's shown is its title as the
// header draws it, when that isn't as the search lists it (its emoji drawn as images, lib/title.mjs).
function whatsapp(chats, { ids = true, lid = {} } = {}) {
  let open = null;
  const calls = [];
  const io = {
    open: async (text, { index = 0, force = false, any = false } = {}) => {
      calls.push(`open ${text}#${index}`);
      if (!force && !any && open?.title === text) return { result: "already", count: null, title: text };
      const hits = chats.filter((c) => (any ? String(c.phone || "").replace(/\D/g, "").includes(text) : c.title === text));
      if (!hits.length) return { result: "not-found", count: 0, title: "" };
      if (!hits[index]) return { result: "no-candidate", count: hits.length, title: "" };
      open = hits[index];
      return { result: "opened", count: hits.length, title: open.title };
    },
    facts: async () => ({ title: open?.shown ?? open?.title ?? "", jid: ids && open ? lid[open.jid] || open.jid : null, via: ids ? "data-id" : "" }),
    info: async () => {
      calls.push("info");
      return open ? { phone: open.group ? null : open.phone ?? null, group: open.group ? true : null } : {};
    },
  };
  return { io, calls, get open() { return open; } };
}

test("two contacts called Ahmet: the one in groups.json is opened, whichever comes first", async () => {
  const wa = whatsapp([TR, SG]);
  const r = await openVerified({ name: "Ahmet SG", title: "Ahmet", jid: SG.jid }, wa.io);
  assert.deepEqual([r.ok, r.result, r.facts.jid, r.learn], [true, "opened", SG.jid, null]);
  assert.equal(wa.open, SG, "found by its number, never by the name it shares with the other Ahmet");
  assert.deepEqual(wa.calls, ["open 6591234567#0"]);
  const again = await openVerified({ name: "Ahmet SG", title: "Ahmet", jid: SG.jid }, wa.io);
  assert.deepEqual([again.ok, again.result], [true, "already"], "already open: nothing typed");
});

test("a chat whose id matches no result is never opened as it: a send refuses", async () => {
  const wa = whatsapp([TR]);
  const r = await openVerified({ name: "Ahmet", jid: "6599999999@c.us" }, wa.io);
  assert.deepEqual([r.ok, r.result], [false, "mismatch"]);
  assert.match(openProblem(r.result, "Ahmet"), /isn't the one in groups\.json/);
  // An already open chat that isn't it: the search is asked how many carry the title, and none is it.
  const wa2 = whatsapp([TR, SG]);
  await wa2.io.open("Ahmet", { index: 0 });
  const r2 = await openVerified({ name: "Ahmet", jid: "6599999999@c.us" }, wa2.io);
  assert.deepEqual([r2.ok, r2.result], [false, "mismatch"]);
  assert.deepEqual(wa2.calls.slice(1), ["open 6599999999#0", "open Ahmet#0", "open Ahmet#0", "open Ahmet#1"], "its number first, then both with its name");
});

test("without an id on the page, a contact's number in its info decides; a group can't be checked", async () => {
  const wa = whatsapp([TR, SG], { ids: false });
  const r = await openVerified({ name: "Ahmet SG", title: "Ahmet", jid: SG.jid }, wa.io);
  assert.deepEqual([r.ok, r.facts.phone, wa.open], [true, "+6591234567", SG], "a c.us id carries the number");
  assert.equal(wa.calls.filter((c) => c === "info").length, 1, "found by its number: one look at its info");
  const g = whatsapp([OPS], { ids: false });
  const rg = await openVerified({ name: "Automation Check", jid: OPS.jid }, g.io);
  assert.deepEqual([rg.ok, rg.result], [false, "unconfirmed"], "nothing to check a group by: not sent to");
  assert.deepEqual(g.calls, ["open Automation Check#0"], "a group's info isn't asked: it has no number");
});

test("a contact WhatsApp keeps by a lid id: its number still matches", async () => {
  const wa = whatsapp([SG], { lid: { [SG.jid]: "201234567890123@lid" } });
  const r = await openVerified({ name: "Ahmet", jid: SG.jid }, wa.io);
  assert.deepEqual([r.ok, r.facts.jid, r.facts.phone], [true, "201234567890123@lid", "+6591234567"]);
});

test("an entry from before ids learns its chat's id on its first read", async () => {
  const wa = whatsapp([OPS]);
  const r = await openVerified({ name: "Automation Check" }, wa.io);
  assert.deepEqual([r.ok, r.learn], [true, { jid: OPS.jid }]);
  // A contact with no id on the page: its number, from its info, when the read may ask.
  const c = whatsapp([{ title: "Alex Domurcuk", jid: "60123456789@c.us", phone: "+60123456789" }], { ids: false });
  assert.equal((await openVerified({ name: "Alex Domurcuk" }, c.io)).learn, null, "a read that may not ask learns nothing");
  assert.deepEqual((await openVerified({ name: "Alex Domurcuk" }, c.io, { learnInfo: true })).learn, { phone: "+60123456789" });
  // An unsaved number's title is its number.
  const n = whatsapp([{ title: "+44 7700 900412", jid: "447700900412@c.us", phone: "+447700900412" }], { ids: false });
  assert.deepEqual((await openVerified({ name: "+44 7700 900412" }, n.io)).learn, { phone: "+447700900412" });
});

test("an entry that knows nothing, with two chats under its title: ambiguous, unless they're one chat", async () => {
  const wa = whatsapp([SG, TR]);
  const r = await openVerified({ name: "Ahmet" }, wa.io);
  assert.deepEqual([r.ok, r.result, r.count], [false, "ambiguous", 2]);
  assert.match(openProblem("ambiguous", "Ahmet"), /pick it again in Settings/);
  const twice = whatsapp([SG, { ...SG }]);
  const r2 = await openVerified({ name: "Ahmet" }, twice.io);
  assert.deepEqual([r2.ok, r2.learn], [true, { jid: SG.jid }], "a chat and its contact row: the same id twice");
  const blind = whatsapp([OPS, { ...OPS, jid: "120363049999999999@g.us" }], { ids: false });
  assert.equal((await openVerified({ name: "Automation Check" }, blind.io)).result, "ambiguous", "two groups, nothing to tell them apart");
});

test("a renamed contact is found by its number, under its new name", async () => {
  const wa = whatsapp([{ ...SG, title: "Ahmet Yılmaz" }, TR]);
  const r = await openVerified({ name: "Ahmet SG", title: "Ahmet", jid: SG.jid }, wa.io);
  assert.deepEqual([r.ok, r.retitled, wa.open.title], [true, "Ahmet Yılmaz", "Ahmet Yılmaz"]);
  const gone = whatsapp([TR]);
  assert.equal((await openVerified({ name: "Ahmet", jid: SG.jid }, gone.io)).result, "mismatch");
  const nowhere = whatsapp([]);
  assert.equal((await openVerified({ name: "Ahmet", jid: SG.jid }, nowhere.io)).result, "not-found");
});

test("what's learnable, and the keys chats are known by", () => {
  assert.deepEqual(learnable({ name: "x" }, { jid: "6591234567@c.us", phone: "+6591234567" }), { jid: "6591234567@c.us" }, "a c.us id says the number already");
  assert.deepEqual(learnable({ name: "x" }, { jid: "201234567890123@lid", phone: "+6591234567" }), { jid: "201234567890123@lid", phone: "+6591234567" });
  assert.equal(learnable({ name: "x", jid: OPS.jid }, { jid: OPS.jid }), null);
  assert.equal(learnable({ name: "x" }, { jid: OPS.jid, phone: "+6591234567" }).phone, undefined, "a group has no number");
  assert.deepEqual([identityKey({ jid: SG.jid }), identityKey({ phone: "+65 9123 4567" }), identityKey({ name: "x" })], [SG.jid, "tel:+6591234567", null]);
  assert.equal(factsKey({ phone: "+6591234567" }), "tel:+6591234567");
});

test("a group's info lists members' numbers: none of them is learned as the group's", async () => {
  const io = {
    open: async () => ({ result: "opened", count: 1, title: "Automation Check" }),
    facts: async () => ({ title: "Automation Check", jid: null, via: "" }),
    info: async () => ({ result: "read", phone: "+90 542 105 04 22", group: true }),
  };
  const r = await openVerified({ name: "Automation Check" }, io, { learnInfo: true });
  assert.equal(r.ok, true);
  assert.equal(r.facts.phone, null);
  assert.equal(r.facts.group, true);
  assert.equal(r.learn, null);
});

test("a contact renamed in WhatsApp is found by its number and comes back with its new name", async () => {
  const wa = whatsapp([{ ...SG, title: "Alex Singapore" }, { ...TR, title: "Alex Domurcuk" }], { ids: false });
  const r = await openVerified({ name: "Alex Domurcuk", phone: SG.phone }, wa.io);
  assert.deepEqual([r.ok, r.retitled, wa.open.phone], [true, "Alex Singapore", SG.phone]);
});

test("a contact whose name has an emoji: its header drawing ❤ without the selector is no rename, and it's open already", async () => {
  const SAM = { title: "Sam \u2764\ufe0f", shown: "Sam \u2764", jid: "60120000001@c.us", phone: "+60120000001" };
  const entry = { name: "Sam", title: SAM.title, phone: SAM.phone };
  const wa = whatsapp([SAM, { title: "Sam", jid: "60120000002@c.us", phone: "+60120000002" }], { ids: false });
  const r = await openVerified(entry, wa.io);
  assert.deepEqual([r.ok, r.result, r.retitled, r.learn], [true, "opened", null, null], "was retitled to Sam ❤ and renamed in groups.json");
  assert.equal(wa.open, SAM);
  wa.calls.length = 0;
  const again = await openVerified(entry, wa.io);
  assert.deepEqual([again.ok, again.result], [true, "already"]);
  assert.deepEqual(wa.calls, ["info"], "nothing typed: its number checked in its info");
});
