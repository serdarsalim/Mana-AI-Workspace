import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PORTS, accountChats, chatsOf, closest, manaHome, manaPort, nameList, ownerAccountKey, resolveChat } from "./whatsapp-chats.js";

const cfg = {
  groups: [
    { name: "Automation Check", project: "Pulse" },
    { name: " Alex ve Mana " },
    { name: "Jordan Lee", phone: "+44 7700 900123" },
    { name: "Family", title: "Family ❤️", jid: "120363000000000001@g.us" },
    { name: "" }, { name: 7 }, null,
  ],
  sendTo: ["Sam", { name: "Robin", title: "Robin Work", jid: "447700900456@c.us" }, "Automation Check", " ", null],
};
const state = {
  messages: [
    { id: "a", group: "Automation Check", sender: "Maya Öztürk", ts: 1 },
    { id: "b", group: "Automation Check", sender: "Maya Öztürk", ts: 2 },
    { id: "c", group: "Automation Check", sender: "~ Lisa", ts: 3 },
    { id: "d", group: "Automation Check", sender: "Alex Example", ts: 4, out: true },
    { id: "e", group: "Automation Check", sender: "", ts: 5 },
    { id: "f", group: "Alex ve Mana", sender: "Jordan Lee", ts: 6 },
    { id: "g", group: "Not a chat here", sender: "Nobody", ts: 7 },
  ],
};

test("chatsOf: the watched chats and the send-only ones, by Mana's name, each with who wrote there", () => {
  assert.deepEqual(chatsOf(cfg, state), [
    { name: "Automation Check", title: "", watched: true, people: ["Maya Öztürk", "Lisa"] },
    { name: "Alex ve Mana", title: "", watched: true, people: ["Jordan Lee"] },
    { name: "Jordan Lee", title: "", watched: true, people: ["Jordan Lee"] },
    { name: "Family", title: "Family ❤️", watched: true, people: [] },
    { name: "Sam", title: "", watched: false, people: [] },
    { name: "Robin", title: "Robin Work", watched: false, people: ["Robin", "Robin Work"] },
  ], "a one-to-one chat's person is the contact; the account's own messages name nobody; a chat is listed once");
  assert.deepEqual(chatsOf({}, null), []);
  assert.deepEqual(chatsOf({ groups: "x", sendTo: {} }, { messages: "y" }), []);
});

test("accountChats: an account that isn't on this machine, one whose list can't be read, and one with its chats", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "wa-chats-"));
  const home = path.join(dir, "whatsapp");
  assert.deepEqual(await accountChats(home), { there: false, chats: null });
  mkdirSync(home);
  assert.deepEqual(await accountChats(home), { there: true, chats: null }, "set up, nothing read yet: the watcher decides");
  writeFileSync(path.join(home, "groups.json"), "{ not json");
  assert.deepEqual(await accountChats(home), { there: true, chats: null });
  writeFileSync(path.join(home, "groups.json"), JSON.stringify({ groups: [{ name: "Automation Check" }] }));
  assert.deepEqual(await accountChats(home), { there: true, chats: [{ name: "Automation Check", title: "", watched: true, people: [] }] }, "no state.json: nobody is known yet");
  writeFileSync(path.join(home, "state.json"), JSON.stringify({ messages: [{ group: "Automation Check", sender: "Maya" }] }));
  assert.deepEqual((await accountChats(home)).chats[0].people, ["Maya"]);
});

test("manaPort: the port in Mana's own env file, else 8847", async () => {
  const home = path.join(mkdtempSync(path.join(tmpdir(), "wa-port-")), "whatsapp");
  assert.equal(manaHome(home), `${home}-mana`);
  assert.equal(await manaPort(home), PORTS.mana, "no folder");
  mkdirSync(manaHome(home));
  const env = (text) => writeFileSync(path.join(manaHome(home), "env"), text);
  env("WA_PHONE=+65 9123 4567\n");
  assert.equal(await manaPort(home), 8847);
  env("# its own port\nexport WA_PORT=\"9123\"\nWA_PHONE=+65 9123 4567\n");
  assert.equal(await manaPort(home), 9123);
  env("WA_PORT=0\n");
  assert.equal(await manaPort(home), 8847);
  env("WA_PORT=99999\n");
  assert.equal(await manaPort(home), 8847);
  env("NOT_WA_PORT=9123\n");
  assert.equal(await manaPort(home), 8847);
});

test("ownerAccountKey: the owner's first name in lower case, and \"owner\" when that can't tell the two apart", () => {
  assert.equal(ownerAccountKey("Alex"), "alex");
  assert.equal(ownerAccountKey("Işıl"), "isil");
  assert.equal(ownerAccountKey("Mary Ann"), "maryann");
  assert.equal(ownerAccountKey("Mana"), "owner");
  assert.equal(ownerAccountKey("the owner"), "owner");
  assert.equal(ownerAccountKey(""), "owner");
});

test("nameList: names for a sentence", () => {
  const chats = chatsOf(cfg, state);
  assert.equal(nameList([]), "none");
  assert.equal(nameList(chats.slice(0, 2)), '"Automation Check", "Alex ve Mana"');
  assert.equal(nameList(chats, 2), '"Automation Check", "Alex ve Mana" and 4 more');
});

// ── finding a chat without its exact spelling ──

const list = chatsOf({
  groups: [
    { name: "Automation Check" }, { name: "Alex ve Mana" }, { name: "Gasthof Moewe - Lena" }, { name: "Sipariş Takibi" },
    { name: "Family", title: "Family ❤️" }, { name: "Jordan Lee", phone: "+44 7700 900123" }, { name: "Ahmet" }, { name: "ahmet" },
    { name: "Sales & Ops" }, { name: "Sales Ops" },
  ],
  sendTo: [{ name: "Robin", title: "Robin Work", jid: "447700900456@c.us" }],
}, {
  messages: [
    { group: "Automation Check", sender: "Maya Öztürk" }, { group: "Automation Check", sender: "Deniz Aydın" }, { group: "Automation Check", sender: "Selin Acme Travel" },
    { group: "Alex ve Mana", sender: "Deniz Aydın" }, { group: "Alex ve Mana", sender: "Alex Example", out: true },
    { group: "Gasthof Moewe - Lena", sender: "~ Ümit Çelik" },
  ],
});
const found = (asked, o) => { const r = resolveChat(asked, list, o); return r.chat ? [r.chat.name, r.how, ...(r.who ? [r.who] : [])] : r.many ? { many: r.many.map((c) => c.name), how: r.how } : r.people ? { people: r.people.map((h) => `${h.who} in ${h.chat.name}`) } : "none"; };

test("resolveChat: the very name, then the same name but for case, accents, punctuation and and/ve/&", () => {
  assert.deepEqual(found("Alex ve Mana"), ["Alex ve Mana", "name"]);
  assert.deepEqual(found("  Alex ve Mana "), ["Alex ve Mana", "name"]);
  for (const asked of ["Alex and Mana", "Alex & Mana", "alex ve mana", "ALEX + MANA", "Alex, Mana", "alex  und mana"]) assert.deepEqual(found(asked), ["Alex ve Mana", "spelling"], asked);
  assert.deepEqual(found("siparis takibi"), ["Sipariş Takibi", "spelling"]);
  assert.deepEqual(found("SİPARİŞ TAKİBİ"), ["Sipariş Takibi", "spelling"], "Turkish capitals");
  assert.deepEqual(found("Gasthof Möwe Lena"), ["Gasthof Moewe - Lena", "spelling"], "ö written as oe");
  assert.deepEqual(found("gasthof moewe – lena"), ["Gasthof Moewe - Lena", "spelling"]);
  assert.deepEqual(found("family ❤"), ["Family", "spelling"], "WhatsApp's own title");
  assert.deepEqual(found("Robin Work"), ["Robin", "spelling"], "a send-only chat by its title");
  assert.deepEqual(found("automationcheck"), "none", "not a guess at missing spaces");
  assert.deepEqual(found("Automation"), "none", "nor half a name: that is what closest is for");
});

test("resolveChat: two chats that fit are never picked between", () => {
  assert.deepEqual(found("Ahmet"), ["Ahmet", "name"]);
  assert.deepEqual(found("ahmet"), ["ahmet", "name"]);
  assert.deepEqual(found("AHMET"), { many: ["Ahmet", "ahmet"], how: "spelling" });
  assert.deepEqual(found("Sales Ops"), ["Sales Ops", "name"]);
  assert.deepEqual(found("sales ops"), { many: ["Sales & Ops", "Sales Ops"], how: "spelling" });
  assert.deepEqual(found("sales and ops"), { many: ["Sales & Ops", "Sales Ops"], how: "spelling" });
});

test("resolveChat: somebody who writes in exactly one chat names it, for a draft only", () => {
  assert.deepEqual(found("Maya"), ["Automation Check", "person", "Maya Öztürk"]);
  assert.deepEqual(found("maya ozturk"), ["Automation Check", "person", "Maya Öztürk"]);
  assert.deepEqual(found("Ümit"), ["Gasthof Moewe - Lena", "person", "Ümit Çelik"], "a name WhatsApp shows with a ~");
  assert.deepEqual(found("Jordan"), ["Jordan Lee", "person", "Jordan Lee"], "a one-to-one chat's contact");
  assert.deepEqual(found("Deniz"), { many: ["Automation Check", "Alex ve Mana"], how: "person" });
  assert.deepEqual(found("Alex"), "none", "the account's own messages name nobody");
  assert.deepEqual(found("May"), "none", "a whole word of the name, not its start");
  assert.deepEqual(found("Maya", { people: false }), { people: ["Maya Öztürk in Automation Check"] });
  assert.deepEqual(found("Deniz", { people: false }), { people: ["Deniz Aydın in Automation Check", "Deniz Aydın in Alex ve Mana"] });
  assert.deepEqual(found("Alex and Mana", { people: false }), ["Alex ve Mana", "spelling"], "spelling still counts");
});

test("resolveChat: nothing outside the list is ever found", () => {
  for (const asked of ["Someone Else", "", " ", "&", "ve", "and", "Mana Thropic", "+44 7700 900123"]) assert.deepEqual(found(asked), "none", JSON.stringify(asked));
  assert.deepEqual(resolveChat("Automation Check", []), { none: true });
  assert.deepEqual(resolveChat("Maya", [], { people: false }), { none: true });
});

test("closest: the nearest chats to a name that fits none, best first", () => {
  const near = (asked, max) => closest(asked, list, max).map((c) => c.name);
  assert.deepEqual(near("Alex and Mana group"), ["Alex ve Mana"]);
  assert.deepEqual(near("Automaton Check"), ["Automation Check"], "a typo");
  assert.deepEqual(near("Automation"), ["Automation Check"]);
  assert.deepEqual(near("Sipariş"), ["Sipariş Takibi"]);
  assert.deepEqual(near("Moewe Lena chat"), ["Gasthof Moewe - Lena"]);
  assert.deepEqual(near("Sales"), ["Sales & Ops", "Sales Ops"]);
  assert.deepEqual(near("Deniz's group"), ["Automation Check", "Alex ve Mana"], "by who writes there");
  assert.deepEqual(near("Sales", 1), ["Sales & Ops"]);
  assert.deepEqual(near("Someone Else"), []);
  assert.deepEqual(near("&"), []);
});
