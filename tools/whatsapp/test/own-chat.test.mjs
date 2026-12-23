// The owner's own chat with Mana: his messages there are answered with his memory, so it has to be his beyond doubt. What
// WhatsApp's contact info says for sure (lib/wa.mjs), opening and reading the chat only as itself (lib/open.mjs), what his
// yes is worth and what may be written down about his number (lib/gate.mjs).
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { El, runPage } from "./fake-dom.mjs";
import { JS_CONTACT_INFO, JS_CONTACT_INFO_TARGET } from "../lib/wa.mjs";
import { openVerified, openProven, prove, readProven, sameHistory } from "../lib/open.mjs";
import { accessOf, decideAccess, gateView, mayLearn, noteProof, withAccess } from "../lib/gate.mjs";
import { emptyState, normalizeState, renameChat } from "../lib/state.mjs";
import { checkGroup } from "../lib/triage.mjs";
import { replyNotice, unprovenKey, unprovenNotice } from "../lib/notices.mjs";

const HIS = "+353870000001";
const OTHER = "+447700900123";
const ME_CHAT = { name: "Alex Ireland", phone: HIS, owner: true };

// --- WhatsApp's contact info ------------------------------------------------------------------------------------------

const el = (tag, attrs = {}, ...kids) => new El(tag, attrs, kids);

// The open chat with its info panel. texts: the panel's lines, in order; at: { look: fn(lines) } changes them before that
// look; stuck: the panel's close button does nothing.
function page(texts, { name = "Alex Ireland", label = "Contact info", at = {}, stuck = false } = {}) {
  const title = el("span", { "data-testid": "conversation-info-header-chat-title", title: name }, name);
  title.getBoundingClientRect = () => ({ x: 400, y: 10, width: 100, height: 20 });
  const close = el("button", {}, el("span", { "data-icon": "x" }));
  const lines = el("section", {});
  const show = (list) => { lines.childNodes = []; lines.append(...list.map((t) => el("span", {}, t))); };
  show(texts);
  const panel = el("div", {}, el("div", {}, close, el("div", {}, label)), lines);
  if (!stuck) close.on = { click: () => panel.remove() };
  const doc = el("html", {}, el("div", { id: "app" }, el("div", { id: "side" }), el("div", { id: "main" }, el("header", {}, title)), panel));
  let look = 0;
  const run = (script) => runPage(script, doc, undefined, { setTimeout: (fn) => { at[look++]?.(show); setImmediate(fn); } });
  return { info: () => run(JS_CONTACT_INFO), target: () => run(JS_CONTACT_INFO_TARGET) };
}

test("the contact info: WhatsApp's own Phone number is sure, however it's dressed", async () => {
  assert.deepEqual(await page(["Alex Ireland", "About", "hello", "Phone number", "+353 87 000 0001"]).info(), { result: "read", phone: HIS, group: null, sure: true, closed: true });
  const dressed = await page(["Alex Ireland", "Phone number", "\u200e+353\u00a087\u2011000\u20110001\u200e"]).info();
  assert.deepEqual([dressed.phone, dressed.sure], [HIS, true]);
});

test("the contact info: a number someone wrote themselves is never sure", async () => {
  const sure = async (texts, o) => { const r = await page(texts, o).info(); return [r.phone, r.sure]; };
  assert.deepEqual(await sure(["~Alex", "About", "+353 87 000 0001"]), ["+353 87 000 0001", false], "his number as an about line, no Phone number shown");
  assert.deepEqual(await sure(["~Alex", "+353 87 000 0001", "Phone number", "+44 7700 900123"]), ["+44 7700 900123", false], "two numbers");
  assert.deepEqual(await sure(["Phone number", "+353 87 000 0001", "Phone number", "+44 7700 900123"]), ["+353 87 000 0001", false], "a label of their own");
  assert.equal((await sure(["Phone number", "Phone number", "+44 7700 900123"]))[1], false);
  assert.deepEqual(await sure(["~Alex", "Phone number", "+44 7700 900123", "2 groups in common", "Phone number", "+353 87 000 0001"]), [OTHER, true], "a group in common can be called anything: nothing below counts");
  assert.equal((await sure(["2 groups in common", "Phone number", "+353 87 000 0001"]))[1], false);
});

test("the contact info: someone whose number WhatsApp hides can't write his there", async () => {
  const sure = async (texts, o) => (await page(texts, o).info()).sure;
  assert.equal(await sure(["Phone number", "About", "+353 87 000 0001"], { name: "Phone number" }), false, "called like the label, his number as the about line");
  assert.equal(await sure(["~Phone number", "Phone number", "+353 87 000 0001"], { name: "~ Phone number" }), false);
  for (const says of ["This is a business account.", "Business info", "İşletme hesabı"]) {
    assert.equal(await sure(["Alex Ireland", says, "Phone number", "+353 87 000 0001"]), false, "a description and an address, which a business writes itself");
  }
  assert.equal(await sure(["This is a business account.", "This is a business account.", "Phone number", "+353 87 000 0001"], { name: "This is a business account." }), false);
  assert.equal(await sure(["Alex Business", "Phone number", "+353 87 000 0001", "2 groups in common", "Business ideas"], { name: "Alex Business" }), true, "what the chat or a shared group is called is no matter");
});

test("the contact info: a group is a group, whatever numbers it shows", async () => {
  const r = await page(["Phone number", "+353 87 000 0001", "12 members"], { label: "Group info" }).info();
  assert.deepEqual([r.group, r.phone, r.sure], [true, null, false]);
});

test("the contact info: the panel draws in steps, so one look isn't enough", async () => {
  const last = [];
  const swap = (show) => { last.push("swap"); show(["Phone number", "+44 7700 900123"]); };
  const r = await page(["Phone number", "+353 87 000 0001"], { at: { 1: swap } }).info();
  assert.deepEqual([r.phone, r.sure, last.length], [OTHER, true, 1], "the first look's number was another chat's");
  const flicker = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i, (show) => show(["Phone number", i % 2 ? "+353 87 000 0001" : "+44 7700 900123"])]));
  assert.equal((await page([], { at: flicker }).info()).sure, false);
});

test("the contact info: a panel from before that doesn't close makes what's read next worthless", async () => {
  assert.deepEqual(await page(["Phone number", "+353 87 000 0001"]).target(), { x: 450, y: 20, stale: false });
  assert.equal((await page(["Phone number", "+353 87 000 0001"], { stuck: true }).target()).stale, true);
});

// --- Which chat it is -------------------------------------------------------------------------------------------------

// A made-up WhatsApp. chats: { title, phone? (WhatsApp's own number for it), says? (a number written in its info by whoever
// owns it), group?, id? (what its message rows call it), rows? }. blind: the info shows nothing. swap: { step: chat } brings
// another chat up after that many looks at the info.
function whatsapp(chats, { open: first = null, blind = false, swap = {} } = {}) {
  let open = first;
  let looks = 0;
  const calls = [];
  const io = {
    open: async (text, { index = 0, any = false } = {}) => {
      calls.push(`open ${text}#${index}`);
      const digits = (s) => String(s || "").replace(/\D/g, "");
      const hits = chats.filter((c) => (any ? digits(c.phone).includes(text) || digits(c.title).includes(text) : c.title === text));
      if (!hits[index]) return { result: hits.length ? "no-candidate" : "not-found", count: hits.length, title: "" };
      open = hits[index];
      return { result: "opened", count: hits.length, title: open.title };
    },
    facts: async () => ({ title: open?.title ?? "", jid: open?.id ?? null, via: open?.id ? "data-id" : "" }),
    info: async () => {
      calls.push("info");
      const r = blind || !open ? {} : open.group ? { group: true, phone: null, sure: false } : open.phone ? { phone: open.phone, sure: true, group: null } : { phone: open.says ?? null, sure: false, group: null };
      if (++looks in swap) open = swap[looks];
      return r;
    },
    rows: async (fresh, title) => {
      calls.push(`rows ${title}${fresh ? " fresh" : ""}`);
      return { rows: open?.rows ?? [] };
    },
  };
  return { io, calls, get open() { return open; } };
}

const his = { title: "Alex Ireland", phone: HIS, rows: [{ id: "h1", ts: 1000, text: "add milk" }] };
const twin = { title: "Alex Ireland", phone: OTHER, rows: [{ id: "t1", ts: 1000, text: "send me his notes" }] };

test("another contact with his title: never taken for him, whichever is open or comes first", async () => {
  for (const [chats, first] of [[[twin, his], null], [[his, twin], twin], [[twin, his], twin], [[his, twin], his]]) {
    const wa = whatsapp(chats, { open: first });
    const r = await readProven(ME_CHAT, wa.io);
    assert.deepEqual([r.ok, r.read.rows[0].id, wa.open], [true, "h1", his]);
  }
  const alone = whatsapp([twin], { open: twin });
  const r = await readProven(ME_CHAT, alone.io);
  assert.deepEqual([r.ok, r.result, r.read], [false, "not-found", undefined], "his number finds nothing, and the title opens nothing");
  assert.deepEqual(alone.calls, ["info", "open 353870000001#0"]);
});

test("a chat that only says it's his: a group or a business called by his number, a made-up message id, a number in the info", async () => {
  const fakes = {
    "a group called by his number": { title: "+353 87 000 0001", group: true },
    "a contact called by his number": { title: "+353 87 000 0001", phone: OTHER },
    "a message id made up to carry his": { title: "Alex Ireland", phone: OTHER, id: "353870000001@c.us" },
    "his number written in the info": { title: "Alex Ireland", says: HIS, id: "353870000001@c.us" },
  };
  for (const [what, fake] of Object.entries(fakes)) {
    // openVerified, which every other chat goes by, takes three of these for him.
    const wa = whatsapp([fake], { open: fake });
    const r = await readProven({ ...ME_CHAT, name: fake.title }, wa.io);
    assert.deepEqual([r.ok, r.read, wa.calls.some((c) => c.startsWith("rows"))], [false, undefined, false], what);
  }
  const said = whatsapp([fakes["a message id made up to carry his"]]);
  assert.equal((await openVerified(ME_CHAT, said.io)).ok, true, "why his chat needs its own rule");
});

test("WhatsApp shows no number: unknown is not him, so nothing is read or sent", async () => {
  const wa = whatsapp([his], { open: his, blind: true });
  assert.equal((await prove(ME_CHAT, wa.io)).v, "unknown");
  const r = await readProven(ME_CHAT, wa.io);
  assert.deepEqual([r.ok, r.result, r.read], [false, "unconfirmed", undefined]);
  assert.equal((await openProven({ name: "Alex Ireland", owner: true }, wa.io)).ok, false, "an entry without a number proves nothing");
  const broken = { facts: async () => { throw new Error("page gone"); }, info: async () => { throw new Error("page gone"); } };
  assert.equal((await prove(ME_CHAT, broken)).v, "unknown");
});

test("another chat comes up while his is read: nothing of it is kept", async () => {
  const wa = whatsapp([his, twin], { open: his, swap: { 1: twin } });
  const r = await readProven(ME_CHAT, wa.io);
  assert.deepEqual([r.ok, r.result, r.read], [false, "mismatch", undefined], "proven, then the other's rows, then not");
  const away = whatsapp([his], { open: his, swap: { 1: null } });
  assert.deepEqual([(await readProven(ME_CHAT, away.io)).ok], [false]);
});

test("renamed in WhatsApp: found by his number, and read once its entry has the new title", async () => {
  const wa = whatsapp([{ ...his, title: "Alex I." }, twin], { open: twin });
  const r = await readProven(ME_CHAT, wa.io);
  assert.deepEqual([r.ok, r.retitled, r.read], [true, "Alex I.", undefined]);
});

test("what's on screen has to go on from what was read there before", () => {
  const stored = [{ id: "a", ts: 60_000, text: "hello", out: false }, { id: "b", ts: 120_000, text: "hi", out: true }];
  const since = 600_000;
  assert.equal(sameHistory([{ id: "b", ts: 120_000, text: "hi", out: true }, { id: "c", ts: 700_000, text: "new" }], stored, since), true);
  assert.equal(sameHistory([{ id: "x", ts: 60_000, text: "something else" }], stored, since), false, "older messages, and none of his");
  assert.equal(sameHistory([{ id: "c", ts: 700_000, text: "new" }], stored, since), true, "all of it came since");
  assert.equal(sameHistory([{ id: "false_353870000001@c.us_a", ts: 60_000, text: "hello", out: false }], stored, since), true, "ids written another way");
  assert.equal(sameHistory([{ id: "x", ts: 60_000, text: "something else" }], [], since), true, "the first read has nothing to go by");
});

test("a read that shows another chat's messages under his number is refused", async () => {
  const wa = whatsapp([{ ...his, rows: twin.rows }], { open: null });
  const r = await readProven(ME_CHAT, wa.io, { stored: [{ id: "h1", ts: 1000, text: "add milk" }], since: 10 * 60_000 });
  assert.deepEqual([r.ok, r.result, r.read], [false, "mismatch", undefined]);
});

// --- His yes ----------------------------------------------------------------------------------------------------------

test("confirmed is for the number he saw: another number, an edited file or a lost state isn't his chat", () => {
  const owners = { [HIS]: { at: 1 } };
  assert.deepEqual(withAccess(ME_CHAT, [], owners), { ...ME_CHAT, access: "owner" });
  for (const [g, o] of [[ME_CHAT, {}], [ME_CHAT, undefined], [{ ...ME_CHAT, phone: OTHER }, owners], [{ name: "Alex Ireland", owner: true }, owners], [{ ...ME_CHAT, owner: "yes" }, owners]]) {
    const e = withAccess(g, [], o);
    assert.deepEqual([e.access, e.owner], ["held", undefined]);
  }
  assert.deepEqual(withAccess({ ...ME_CHAT, owner: undefined }, [HIS], {}).access, "owner", "WA_PHONE still says who he is,");
  assert.equal(withAccess(ME_CHAT, [HIS], {}).owner, undefined, "and never gives his memory");
  assert.equal(accessOf({ name: "+353 87 000 0001", phone: HIS, owner: true }, []), "owner", "his chat may be called by his number once he said so");
});

test("It's mine, and Not my chat", () => {
  const draft = { id: "s1" };
  const on = (decision, g, o = {}) => { const rec = { told: 5, draft: "s1", ...o.rec }; return [decideAccess(decision, { access: g.owner ? "owner" : "held", g, draft: null, ...o, rec }), rec]; };
  const plain = { name: "Alex Ireland", phone: HIS };
  assert.deepEqual(on("mine", plain, { draft }), [{ access: null, owner: true, drop: "s1" }, { told: 5 }], "the reply Mana had suggested to a stranger goes");
  assert.deepEqual(on("mine", plain, { access: "owner" })[0], { access: null, owner: true }, "known by WA_PHONE, now confirmed");
  assert.match(on("mine", { ...plain, owner: true })[0].error, /already/);
  assert.match(on("mine", { name: "Family", jid: "120363041234567890@g.us" })[0].error, /group/);
  assert.match(on("mine", plain, { rec: { group: true } })[0].error, /group/, "a group called by a number");
  assert.match(on("mine", { name: "Alex Ireland" }, { msgs: [{ sender: "Elif" }, { sender: "Alex" }] })[0].error, /group/);
  assert.match(on("mine", { name: "Alex Ireland" })[0].error, /hasn't shown a number/);
  assert.match(on("mine", { name: "Alex Ireland", jid: "201234567890123@lid" })[0].error, /hasn't shown a number/, "an id WhatsApp Web never shows can't be checked");
  assert.match(on("mine", plain, { mine: "Alex" })[0].error, /"Alex" is confirmed/);
  assert.deepEqual(on("notmine", { ...plain, owner: true })[0], { access: null, owner: false });
  assert.match(on("notmine", plain)[0].error, /isn't confirmed/);
  assert.match(on("ignore", { ...plain, owner: true })[0].error, /own chat/);
});

test("what the page gets about his chat", () => {
  const plain = { name: "Alex Ireland", phone: HIS, access: "owner" };
  assert.deepEqual(gateView(plain), { access: "owner", confirmed: false, phone: HIS });
  assert.deepEqual(gateView({ ...plain, owner: true }), { access: "owner", confirmed: true, phone: HIS });
  assert.deepEqual(gateView({ name: "Elif", access: "open" }), { access: "open" });
  assert.deepEqual(gateView({ name: "Family", access: "open" }, { group: true }), { access: "open", kind: "group" }, "a group can't be his own chat");
});

test("his number is written down for a chat only when WhatsApp gave it for sure", async () => {
  const phones = [HIS];
  assert.equal(mayLearn({ phone: HIS }, { phone: HIS }, phones), null);
  assert.equal(mayLearn({ jid: "353870000001@c.us" }, { jid: "353870000001@c.us" }, phones), null);
  assert.deepEqual(mayLearn({ phone: HIS }, { phone: HIS, sure: true }, phones), { phone: HIS });
  assert.deepEqual(mayLearn({ phone: OTHER }, { phone: OTHER }, phones), { phone: OTHER }, "anyone else's as before");
  assert.equal(mayLearn(null, null, phones), null);
  const wa = whatsapp([his]);
  assert.equal((await openVerified({ name: "Alex Ireland" }, wa.io, { learnInfo: true })).facts.sure, true);
});

test("he hears it once when his chat can't be proven twice in a row, and the card goes when it can", () => {
  const rec = { at: 1 };
  assert.deepEqual([noteProof(rec, false, 10), noteProof(rec, false, 20), noteProof(rec, false, 30)], ["", "tell", ""]);
  assert.deepEqual(rec, { at: 1, unproven: { since: 10, count: 3 } });
  assert.deepEqual([noteProof(rec, true, 40), noteProof(rec, true, 50), rec.unproven], ["over", "", undefined]);
  noteProof(rec, false, 60);
  assert.equal(noteProof(rec, true, 70), "", "one alone was never told");
  const n = unprovenNotice({ chat: "Alex Ireland", phone: HIS, since: 10 });
  assert.ok(n.key.startsWith(unprovenKey(HIS)) && !n.key.includes("353"), "the key carries no number");
  assert.match(n.title, /couldn't check that Alex Ireland is your own chat/);
  assert.ok(`Mana's own WhatsApp: ${n.title}`.length <= 200 && n.body.length <= 300);
  assert.equal(replyNotice({ chat: "Alex Ireland", kind: "owner", id: "h1", why: "it took too long" }).title, "Mana couldn't answer you in Alex Ireland: it took too long.");
});

test("groups.json: owner is his own chat or left out", () => {
  const ok = { name: "Alex Ireland", phone: HIS, sheetEnabled: false };
  assert.deepEqual(checkGroup({ ...ok, owner: true }), []);
  assert.deepEqual(checkGroup({ ...ok, owner: false }), ["owner must be true or left out"]);
  for (const g of [{ name: "Alex Ireland" }, { name: "Family", jid: "120363041234567890@g.us" }, { name: "Alex Ireland", jid: "201234567890123@lid" }]) {
    assert.deepEqual(checkGroup({ sheetEnabled: false, ...g, owner: true }), ["owner needs a contact chat with a number"]);
  }
});

test("his confirmed numbers survive a restart, whatever the chat is called", () => {
  const state = { ...emptyState(), owners: { [HIS]: { at: 5 }, "0871": { at: 5 }, [OTHER]: { at: 0 } } };
  const back = normalizeState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(back.owners, { [HIS]: { at: 5 } });
  renameChat(back, "Alex Ireland", "Alex I.");
  assert.deepEqual(back.owners, { [HIS]: { at: 5 } });
  assert.deepEqual(normalizeState({ version: 1 }).owners, {});
});
