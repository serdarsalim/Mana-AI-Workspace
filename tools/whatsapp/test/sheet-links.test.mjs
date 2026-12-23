import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backlog, fakeSheets, priceList } from "./fake-sheet.mjs";
import { appOf, appOfChat, decide, loadSheets, logOfProject, logOfRoom, maybeOfRoom, projectNamed, refresh, renameRoom, saveSheets, sheetLinks, sheetsOfRoom, usualLog } from "../lib/sheet-links.mjs";
import { idsHere, isGroupChat, roomList, roomOf } from "../lib/rooms.mjs";
import { sheetDoor, changeLog } from "../lib/sheet-door.mjs";
import { foldEntry } from "../lib/chat-entry.mjs";
import { sheetKey } from "../lib/notices.mjs";
import { plainOf } from "../lib/telegram.mjs";
import { finishedStates, listOf, open as openSheet, rowsFor } from "../lib/sheet-live.mjs";

const NOW = Date.UTC(2026, 11, 3, 6);
const APPS = [{ id: 7, name: "Quote portal", about: "Quotes for customers" }, { id: 8, name: "Acme Booking", about: "Appointments" }];
const room = (name, o = {}) => ({ account: "owner", name, group: true, trusted: true, project: "", context: "", links: [], sheet: null, ...o });
const plain = (name) => ({ name, tabs: [{ gid: "0", title: "Sheet1", rows: [["Item", "Price"], ["Desk", "4"]] }] });

function world(books, rooms, { apps = APPS, answer = { maybe: [] }, listed = null } = {}) {
  const w = { pings: [], client: fakeSheets(books), doc: { version: 1, sheets: {} }, saves: 0, asked: [], cards: [], logs: [], rooms, apps, answer, now: NOW };
  if (listed) w.client.listShared = async () => listed;
  const ctx = {
    ping: (m) => { w.pings.push(m); },
    doc: () => w.doc, save: () => { w.saves++; }, client: w.client, rooms: () => w.rooms, apps: async () => w.apps, now: () => w.now, log: (l) => w.logs.push(l),
    ask: async (prompt, { what }) => { w.asked.push({ what, prompt }); return w.answer instanceof Error ? { error: w.answer.message } : { answer: JSON.stringify(what === "columns" ? { columns: { Problem: "what goes wrong" } } : w.answer) }; },
    notices: { post: async (n) => w.cards.push(n), clear: async (k) => w.cards.push(`clear ${k}`) },
  };
  w.door = sheetDoor({ ...ctx, client: () => w.client, changes: changeLog("/nowhere/at/all"), timeZone: "Asia/Singapore" });
  w.refresh = () => refresh({ ...ctx, read: (id) => w.door.read(id, { learn: "wait" }) });
  w.has = (r) => sheetsOfRoom(w.doc, r).map((x) => [x.id, x.link.how, x.link.job]);
  return w;
}

test("the evidence: a link sent, the instructions, the project's name; the rest is nobody's", async () => {
  const portal = room("Quote portal");
  const ops = room("Ops", { links: [{ id: "sent", gid: "0" }] });
  const notes = room("Notes", { group: false, context: "Prices are in Price list 2027." });
  const w = world({ backlog: backlog(), sent: plain("Something else"), prices: priceList(), other: plain("Holiday plan") }, [portal, ops, notes]);
  assert.deepEqual(await w.refresh(), {});
  assert.deepEqual(w.has(portal), [["backlog", "project", "log"]]);
  assert.deepEqual(w.has(ops), [["sent", "linked", "reference"]]);
  assert.deepEqual(w.has(notes), [["prices", "named", "reference"]], "read only, so nothing is filed in it");
  assert.equal(logOfRoom(w.doc, portal).link.gid, "1328");
  assert.equal(logOfProject(w.doc, 7).id, "backlog");
  assert.equal(logOfProject(w.doc, 8), null);
  assert.deepEqual(w.doc.sheets.backlog.tabs, ["Quote portal", "Approved"], "the hidden tab isn't named");
  assert.equal(w.doc.sheets.backlog.layout.tabs[0].columns.find((c) => c.name === "Problem").use, "what goes wrong");
  assert.equal(w.asked.filter((a) => a.what === "columns").length, 3, "once per sheet that's used");
  assert.ok(!w.asked.some((a) => a.prompt.includes("900123")));
  // Nothing is new: nothing is asked, read or written again.
  const [asked, saves, read] = [w.asked.length, w.saves, w.client.asked.length];
  await w.refresh();
  assert.deepEqual([w.asked.length, w.saves, w.client.asked.length], [asked, saves, read]);
});

test("a chat with one person never gets a sheet by its project's name, and a group nobody let in gets none by itself", async () => {
  const maya = room("Maya", { group: false, project: "Quote portal" });
  const stranger = room("Quote portal", { account: "mana", trusted: false, links: [{ id: "backlog", gid: null }] });
  const w = world({ backlog: backlog() }, [maya, stranger]);
  await w.refresh();
  assert.deepEqual([w.has(maya), w.has(stranger)], [[], []]);
  assert.equal(logOfProject(w.doc, 7).id, "backlog", "what Maya reports is still filed there");
});

test("a chat whose own sheet is a project's is about that project, whatever it's called", async () => {
  const talk = room("Maya and Ben", { group: false, project: "We talk about quotes here", sheet: { url: "https://docs.google.com/spreadsheets/d/backlog/edit", gid: "1328" } });
  const w = world({ backlog: backlog(), notes: { ...backlog(), name: "Notes" } }, [talk, room("Ops", { sheet: { url: "https://docs.google.com/spreadsheets/d/notes/edit", gid: null } })]);
  await w.refresh();
  assert.equal(appOf(talk, APPS), null);
  assert.equal(appOfChat(w.doc, talk, APPS)?.id, 7);
  assert.equal(usualLog(w.doc, talk, APPS)?.id, "backlog");
  assert.equal(appOfChat(w.doc, room("Nobody"), APPS), null);
});

test("a name has to fit one project and only one", () => {
  const ps = ["Quote portal", "Quote", "Acme Booking"].map((n) => ({ key: n, names: [n] }));
  const named = (n) => projectNamed(n, ps)?.key ?? null;
  assert.deepEqual(["Quote portal backlog", "QUOTE PORTAL", "Quote backlog", "Quote portal 2027", "Acme Booking listesi", "Acme", "Bookings", "List", "Portal"].map(named),
    ["Quote portal", "Quote portal", "Quote", null, "Acme Booking", null, null, null, null], "the longer one fits two");
  assert.equal(appOf(room("Quote Portal!"), APPS).id, 7);
  assert.equal(appOf(room("Dana", { group: false }), APPS), null);
  assert.equal(appOf(room("Dana", { group: false, project: "acme booking" }), APPS).id, 8);
  assert.equal(appOf(room("Quote portal", { project: "We use this one for the quote portal" }), APPS).id, 7, "a sentence names no app, the group does");
});

test("a file with a tab per project belongs to those projects, and opens to none of their chats", async () => {
  const book = { name: "Client work", tabs: [{ ...backlog().tabs[0] }, { ...backlog().tabs[1], title: "Acme Booking" }] };
  const w = world({ both: book }, [room("Quote portal"), room("Acme Booking")]);
  await w.refresh();
  assert.deepEqual(w.has(w.rooms[0]), []);
  assert.deepEqual(w.doc.sheets.both.projects.map((p) => p.app), [7, 8]);
});

test("an older entry's own sheet counts whether or not the list can be read; a sheet not shared any more isn't used", async () => {
  const chat = room("Dana and Ben", { sheet: { url: "https://docs.google.com/spreadsheets/d/backlog/edit#gid=77", gid: "77" } });
  const w = world({ backlog: backlog(), prices: priceList() }, [chat]);
  const list = w.client.listShared;
  w.client.listShared = async () => { throw new Error("drive list: HTTP 403 Google Drive API has not been used"); };
  assert.match((await w.refresh()).error, /Drive API/);
  assert.deepEqual(w.has(chat), [["backlog", "settings", "log"]]);
  assert.deepEqual([w.doc.sheets.backlog.name, logOfRoom(w.doc, chat).link.gid], ["Quote portal backlog", "1328"], "its link named the tab of finished rows");
  w.client.listShared = list;
  chat.links = [{ id: "prices", gid: null }];
  await w.refresh();
  assert.deepEqual(w.has(chat).map((x) => x[0]), ["backlog", "prices"]);
  delete w.client.books.prices;
  await w.refresh();
  assert.deepEqual(w.has(chat).map((x) => x[0]), ["backlog"]);
});

test("a sheet renamed: what stood on its old name goes, what was settled stays", async () => {
  const [portal, ops] = [room("Quote portal"), room("Ops", { links: [{ id: "backlog", gid: null }] })];
  const book = backlog();
  const w = world({ backlog: book }, [portal, ops]);
  await w.refresh();
  assert.deepEqual([w.has(portal).length, w.has(ops).length], [1, 1]);
  Object.assign(book, { name: "Old things", modifiedAt: 5 });
  book.tabs[0].title = "Sheet1";
  await w.refresh();
  assert.deepEqual([w.has(portal), w.has(ops).map((x) => x[1])], [[], ["linked"]]);
  assert.ok(w.logs.some((l) => /is now called "Old things"/.test(l)));
  assert.equal(renameRoom(w.doc, { account: "owner", name: "Ops" }, { account: "owner", name: "Operations" }), 1);
  assert.deepEqual(w.has(room("Operations")).length, 1);
});

test("an older entry whose tab was renamed since: its link's tab is found whatever its text calls it, and again when it's renamed", async () => {
  const old = { name: "Acme support", project: "Quote portal", context: `They write English.\n\n\`\`\`json\n${JSON.stringify({ sheet: { url: "https://docs.google.com/spreadsheets/d/backlog/edit?gid=1328#gid=1328", tab: "Old list", dateFormat: "dd.mm.yyyy", newStatus: "Pending", columns: { date: "B", who: "C", problem: "D" } } })}\n\`\`\`` };
  const { entry, sheet } = foldEntry(old);
  assert.deepEqual([entry.context, sheet.gid], ["They write English.", "1328"]);
  const acme = room("Acme support", { project: "Quote portal", context: entry.context, sheet });
  const book = backlog();
  book.tabs.unshift({ ...structuredClone(book.tabs[0]), gid: "5", title: "Another team" });
  const w = world({ backlog: book }, [acme]);
  await w.refresh();
  assert.deepEqual([w.has(acme), logOfRoom(w.doc, acme).link.gid, logOfProject(w.doc, 7).link.gid], [[["backlog", "settings", "log"]], "1328", "1328"]);
  book.tabs.find((t) => t.gid === "1328").title = "Requests 2027";
  const { tab, no } = await w.door.run(acme, { op: "add", cells: { Problem: "The logo is blurry" }, by: "Dana", from: ["m1"] });
  assert.deepEqual([tab, no, w.client.rows("backlog", "Requests 2027").at(-1)[3], w.client.rows("backlog", "Another team").length], ["Requests 2027", 13, "The logo is blurry", 5]);
  assert.ok(!w.client.asked.some((r) => r.includes("Old list")));
});

test("a sheet that took problems and can't any more: Alex hears of it once, with what to do, and it's over when it can again", async () => {
  const email = "claude@example.iam.gserviceaccount.com";
  const portal = room("Quote portal");
  const book = backlog();
  const books = { backlog: book };
  const w = world(books, [portal]);
  await w.refresh();
  assert.deepEqual([w.cards, logOfRoom(w.doc, portal).id], [[], "backlog"]);
  const gone = async (change, back, words) => {
    w.cards.length = 0;
    w.pings.length = 0;
    w.now += 1000;
    change();
    await w.refresh();
    await w.refresh();
    assert.deepEqual([w.cards.map((c) => c.title), logOfRoom(w.doc, portal), logOfProject(w.doc, 7)], [[words], null, null]);
    assert.equal(plainOf(w.pings[0].html), words);
    back();
    await w.refresh();
    assert.deepEqual([w.cards.slice(1), logOfRoom(w.doc, portal).link.gid, w.pings.length], [[`clear ${sheetKey("backlog")}`], "1328", 1]);
  };
  const until = "Until then Mana keeps what people report itself.";
  await gone(() => { delete books.backlog; }, () => { books.backlog = book; }, `Mana can't open "Quote portal backlog" any more. Share it again with ${email}. ${until}`);
  await gone(() => { book.canEdit = false; }, () => { book.canEdit = true; }, `Mana can only read "Quote portal backlog", so it can't write in it. Let ${email} edit it. ${until}`);
  const { tabs } = book;
  await gone(() => { Object.assign(book, { tabs: tabs.slice(2).concat({ gid: "3", title: "Quote portal notes", rows: [["Item", "Price"], ["Desk", "4"]] }), modifiedAt: 9 }); }, () => { Object.assign(book, { tabs, modifiedAt: 10 }); },
    `"Quote portal backlog" has no tab for problems any more. Bring the tab back, or add one with the same columns. ${until}`);
  // An older entry's sheet nobody shared, opened by its link: it's gone when it doesn't open any more.
  const acme = room("Acme support", { sheet: { url: "https://docs.google.com/spreadsheets/d/byLink/edit#gid=1328", gid: "1328" } });
  const l = world({ byLink: backlog() }, [acme], { listed: [] });
  await l.refresh();
  assert.equal(logOfRoom(l.doc, acme).id, "byLink");
  delete l.client.books.byLink;
  await assert.rejects(l.door.read("byLink"));
  await l.refresh();
  assert.deepEqual([logOfRoom(l.doc, acme), l.cards.length], [null, 1]);
});

test("Claude may only ask about a sheet, once; the owner's word settles it, his no for good", async () => {
  const portal = room("Quote portal");
  const w = world({ prices: priceList() }, [portal, room("Ops")], { answer: { maybe: [{ sheet: 1, chat: 1, why: "It lists what the portal sells" }, { sheet: 9, chat: 1, why: "" }] } });
  await w.refresh();
  assert.deepEqual(w.has(portal), []);
  assert.deepEqual(maybeOfRoom(w.doc, portal), [{ id: "prices", name: "Price list 2027", why: "It lists what the portal sells" }]);
  assert.deepEqual(w.cards, [{ key: "sheet-maybe:prices:Quote portal", title: 'Is "Price list 2027" for the Quote portal chat?', body: "It lists what the portal sells", chat: "Quote portal" }]);
  await w.refresh();
  assert.deepEqual([w.asked.length, w.cards.length], [1, 1]);
  const yes = await w.door.settle(portal, { id: "prices", use: true }, "Quote portal");
  assert.deepEqual([yes.sheets.map((s) => [s.name, s.how, s.job, s.why]), yes.maybe], [[["Price list 2027", "asked", "reference", "Alex said so"]], []]);
  const no = await w.door.settle(portal, { id: "prices", use: false }, "Quote portal");
  assert.deepEqual([no.sheets, w.doc.sheets.prices.no], [[], ["Quote portal"]]);
  portal.links = [{ id: "prices", gid: null }];
  await w.refresh();
  assert.deepEqual(w.has(portal), [], "a link sent later changes nothing");
  await assert.rejects(w.door.settle(room("Ops"), { id: "prices", use: true }, "Ops"), /isn't one of this chat's/);
  // Claude failing: asked again hours later, not at every look.
  const f = world({ prices: priceList() }, [room("Quote portal")], { answer: new Error("claude failed") });
  await f.refresh();
  await f.refresh();
  assert.equal(f.asked.length, 1);
  f.now += 7 * 3600_000;
  await f.refresh();
  assert.equal(f.asked.length, 2);
});

test("two sheets for a project: the settled one, else the one changed last; one taken away from the chat isn't used for it", () => {
  const s = (o) => ({ name: "x", tabs: [], chats: [], maybe: [], no: [], projects: [{ app: 7, how: "project", job: "log", gid: "1" }], ...o });
  const doc = { version: 1, sheets: { a: s({ modifiedAt: 5 }), b: s({ modifiedAt: 9 }), c: s({ modifiedAt: 1, projects: [{ app: 7, how: "settings", job: "log", gid: "1" }] }), d: s({ modifiedAt: 99, projects: [{ app: 7, how: "project", job: "reference" }] }) } };
  assert.equal(logOfProject(doc, 7).id, "c");
  decide(doc, "c", room("Ops"), false, NOW);
  assert.equal(logOfProject(doc, 7, room("Ops")).id, "b");
  assert.equal(logOfProject(doc, 7, room("Quote portal")).id, "c");
});

test("one chat, whichever account asks; a group only Mana is in is its own", () => {
  const groups = [{ name: "Quote portal", project: "Quote portal", context: "Reply in Turkish" }, { name: "Dana", phone: "+447700900123" }];
  const mana = { phone: "+447700900999", chats: [{ name: "Quote portal", access: "open" }, { name: "Suppliers", access: "open" }, { name: "Somebody's group" }, { name: "Ben", phone: "+447700900124", access: "open" }] };
  const at = (account, name) => roomOf(account, name, { groups, mana });
  assert.deepEqual(at("mana", "Quote portal"), { account: "owner", name: "Quote portal" });
  assert.deepEqual([at("owner", "Suppliers"), at("mana", "Suppliers"), at("mana", "Dana")], [null, { account: "mana", name: "Suppliers" }, null]);
  const msg = (group, id, sender, text) => ({ group, id, sender, text, links: [] });
  const url = "https://docs.google.com/spreadsheets/d/S1/edit?gid=5#gid=5";
  const manaState = { gate: { Suppliers: { group: true }, "Somebody's group": { group: true } }, messages: [msg("Suppliers", "a", "Ben", `here: ${url}`), msg("Quote portal", "b", "Ben", url), msg("Quote portal", "c", "Ben", url)] };
  const here = (id) => roomList({ groups, mana, state: { messages: [msg("Quote portal", "x", "Dana", "hi"), msg("Quote portal", id, "Ben", "hi")], gate: {} }, manaState });
  // Two groups with one name are the same once both accounts read a message of it: a stranger can name a group as they like.
  assert.deepEqual(here("y")[0].links, []);
  const rooms = here("true_120363041234567890@g.us_b");
  assert.deepEqual(rooms.map((r) => [r.account, r.name, r.group, r.trusted, r.links]), [
    ["owner", "Quote portal", true, true, [{ id: "S1", gid: "5" }]], ["owner", "Dana", false, true, []],
    ["mana", "Suppliers", true, true, [{ id: "S1", gid: "5" }]], ["mana", "Somebody's group", true, false, []],
  ]);
  assert.deepEqual(roomOf("mana", "Quote portal", { groups, mana, proven: () => false }), { account: "mana", name: "Quote portal" }, "not the owner's group: a room of its own, with nothing in it");
  assert.deepEqual(idsHere([{ id: "false_1@g.us_AA" }, { id: "BB" }], ["AA", "CC"]), ["false_1@g.us_AA"]);
  assert.equal(isGroupChat({ name: "Dana" }, null, [msg("Dana", "1", "Dana", ""), msg("Dana", "2", "Dana K", "")]), false, "a person under two names");
  assert.deepEqual(sheetLinks({ links: ["https://docs.google.com/document/d/x"], text: `see ${url}, and http://docs.google.com/spreadsheets/d/no` }), [{ id: "S1", gid: "5" }]);
});

test("sheets.json: private, whole or not at all, and never written over when it doesn't read", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-links-"));
  const file = join(dir, "sheets.json");
  try {
    assert.deepEqual(loadSheets(file), { version: 1, sheets: {} });
    saveSheets(file, { version: 1, sheets: { S: { name: "A" } } });
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(loadSheets(file).sheets.S, { name: "A", tabs: [], chats: [], projects: [], maybe: [], no: [] });
    writeFileSync(file, "{ nope");
    assert.throws(() => loadSheets(file));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── a project's own log ──────────────────────────────────────────────────

const GIDS = ["1328124966", "520000001"]; // every copy of a spreadsheet has the same ones
const HEAD = ["No", "Date", "Problem", "Status", "Reported by", "Link"];
const log = (gid, title, rows = [], head = HEAD) => ({ gid, title, rows: [head, ...rows] });
const PROJECTS = [{ id: 1, name: "Bookings" }, { id: 2, name: "Quotes" }, { id: 3, name: "Partner Portal" }];
const where = (w, app) => { const x = logOfProject(w.doc, app); return x && [x.id, x.link.gid]; };

test("an emptied sheet with the project's name loses to the live one that only has a tab of that name", async () => {
  const books = {
    old: { name: "Bookings Improvements 2026/27", modifiedAt: 99, tabs: [{ gid: GIDS[0], title: "Moved", rows: [["This list has moved."]] }] },
    live: { name: "Automation Improvements", modifiedAt: 5, tabs: [log(GIDS[0], "Bookings", [["1", "02.12.2026", "The day can't be changed", "New", "Maya", ""]]), log(GIDS[1], "Done")] },
  };
  const group = room("Bookings");
  const w = world(books, [group, room("Maya", { group: false })], { apps: PROJECTS });
  await w.refresh();
  assert.deepEqual(where(w, 1), ["live", GIDS[0]]);
  assert.deepEqual(w.has(group), [["live", "project", "log"]], "the empty one isn't offered in the chat either");
  // The same when it was still in use at first: emptied later, it's read again.
  const w2 = world({ ...books, old: { name: books.old.name, modifiedAt: 1, tabs: [log(GIDS[0], "Moved")] } }, [group], { apps: PROJECTS });
  await w2.refresh();
  assert.deepEqual(where(w2, 1), ["old", GIDS[0]]);
  Object.assign(w2.client.books.old, books.old);
  await w2.refresh();
  assert.deepEqual(where(w2, 1), ["live", GIDS[0]]);
  // A sheet with its name that keeps no problems isn't one either.
  Object.assign(w2.client.books.old, { modifiedAt: 100, tabs: [log(GIDS[0], "Rooms", [["Blue", "12"]], ["Room", "Seats"])] });
  await w2.refresh();
  assert.deepEqual(where(w2, 1), ["live", GIDS[0]]);
});

test("two empty logs for one project: the sheet with its name before a tab in another project's, a settled one before both", async () => {
  const books = {
    named: { name: "Partner Portal backlog", modifiedAt: 1, tabs: [log(GIDS[0], "Partner Portal")] },
    other: { name: "Quotes backlog", modifiedAt: 9, tabs: [log(GIDS[0], "Quotes"), log(GIDS[1], "Partner Portal")] },
  };
  const w = world(books, [], { apps: PROJECTS });
  await w.refresh();
  assert.deepEqual([where(w, 3), where(w, 2)], [["named", GIDS[0]], ["other", GIDS[0]]]);
  delete w.client.books.named;
  await w.refresh();
  assert.deepEqual(where(w, 3), ["other", GIDS[1]]);
  w.client.books.named = books.named = { ...backlog(), name: "Partner Portal backlog", tabs: [log(GIDS[0], "Partner Portal")] };
  const group = room("Partner Portal", { sheet: { url: `https://docs.google.com/spreadsheets/d/other/edit#gid=${GIDS[1]}`, gid: GIDS[1] } });
  w.rooms = [group];
  await w.refresh();
  assert.deepEqual(where(w, 3), ["other", GIDS[1]], "the owner set it up for that chat");
});

test("a project's own empty spreadsheet beats the empty tab of its name in another's; a tab that is no log is nobody's", async () => {
  const quotes = Array.from({ length: 12 }, (_, i) => [`${i + 1}`, `${String(i + 1).padStart(2, "0")}.12.2026`, `Something about quote ${i + 1}`, i % 3 ? "New" : "Done", i % 2 ? "Dana" : "Ben", ""]);
  const calls = Array.from({ length: 54 }, (_, i) => [`call-${i}`, `0${1 + (i % 9)}.12.2026`, "+44 7700 900123", `${20 + i}`, i % 2 ? "reached" : "no answer", `They talked about offer ${i}`]);
  const books = {
    quotes: { name: "Quotes backlog", modifiedAt: 99, tabs: [log("44", "Calls", calls, ["Call", "Date", "Number", "Seconds", "Status", "Summary"]), log(GIDS[0], "Quotes", quotes), log(GIDS[1], "Partner Portal")] },
    portal: { name: "Partner Portal backlog", modifiedAt: 1, tabs: [log(GIDS[0], "Partner Portal")] }, // the id of the other file's Quotes tab
  };
  const rooms = [room("Quotes"), room("Partner Portal"), room("Maya", { group: false })];
  for (const order of [["quotes", "portal"], ["portal", "quotes"]]) {
    const w = world(structuredClone(Object.fromEntries(order.map((id) => [id, books[id]]))), rooms, { apps: PROJECTS });
    await w.refresh();
    assert.deepEqual([where(w, 3), where(w, 2)], [["portal", GIDS[0]], ["quotes", GIDS[0]]]);
    assert.deepEqual([logOfRoom(w.doc, rooms[1]).id, w.has(rooms[2])], ["portal", []]);
    for (const [app, tab, no] of [[3, "Partner Portal", 1], [2, "Quotes", 13]]) {
      const [id, gid] = where(w, app);
      const { results: [r] } = await w.door.change(id, () => [{ op: "add", cells: { Problem: `About project ${app}`, "Reported by": "Maya" } }], { gid });
      assert.deepEqual([r.tab, r.no], [tab, no]);
    }
    assert.deepEqual(w.client.rows("portal", "Partner Portal").slice(1).map((r) => r[2]), ["About project 3"]);
    assert.deepEqual(w.client.rows("quotes", "Quotes").at(-1)[2], "About project 2");
    assert.deepEqual([w.client.rows("quotes", "Partner Portal").length, w.client.rows("quotes", "Calls").length], [1, 55], "untouched");
  }
});

test("one spreadsheet with two projects' logs: each gets its own tab, whichever comes first, and its own numbers and rows", async () => {
  const quotes = [["1", "01.12.2026", "The total is wrong", "New", "Dana", ""], ["2", "02.12.2026", "No PDF", "Done", "Ben", ""], ["3", "03.12.2026", "Slow search", "New", "Dana", ""]];
  const partner = [["1", "01.12.2026", "The login fails", "New", "Ben", ""], ["2", "02.12.2026", "Wrong logo", "Done", "Ben", ""], ["3", "03.12.2026", "No export", "Done", "Ben", ""], ["4", "03.12.2026", "No filter", "New", "Ben", ""]];
  const books = {
    both: { name: "Improvements 2027", tabs: [log(GIDS[0], "Partner Portal", partner), log(GIDS[1], "Quotes", quotes)] },
    // A copy of it with the same tab ids, for somebody else.
    copy: { name: "Holiday plan", tabs: [log(GIDS[0], "Hotels"), log(GIDS[1], "Flights")] },
  };
  const w = world(books, [room("Quotes"), room("Ops", { links: [{ id: "both", gid: null }] })], { apps: PROJECTS });
  await w.refresh();
  assert.deepEqual([where(w, 2), where(w, 3), where(w, 1)], [["both", GIDS[1]], ["both", GIDS[0]], null]);
  assert.deepEqual(w.has(w.rooms[0]), [], "a file of two projects isn't opened to one's chat by name");
  const { live, results: [r] } = await w.door.change("both", () => [{ op: "add", cells: { Problem: "New one" } }], { gid: GIDS[1] });
  assert.deepEqual([r.tab, r.no], ["Quotes", 4]);
  const { open, finished } = rowsFor(live, live.tabs.find((t) => t.title === "Quotes"), { now: NOW, timeZone: "Asia/Singapore" });
  assert.deepEqual([open.map((x) => x.r.cells.Problem), finished.map((x) => x.r.cells.Problem)], [["Slow search", "The total is wrong"], ["No PDF"]], "none of the other project's");
  // Nobody's names on the tabs, and both count from 1: two lists all the same.
  const plain = await openSheet(fakeSheets({ x: { name: "x", tabs: [log("1", "North", partner), log("2", "South", quotes)] } }), "x");
  assert.deepEqual(listOf(plain, plain.tabs[0]).map((t) => t.title), ["North"]);
});

test("the finished tab's headers may differ a little: its rows are still the same log's", async () => {
  const states = { type: "ONE_OF_LIST", values: ["Yeni", "Bekliyor", "Onaylandı"] };
  const books = { b: { name: "Bookings", tabs: [
    { ...log(GIDS[0], "Bookings", [["31", "01.12.2026", "The day can't be changed", "Bekliyor", "Maya", ""], ["33", "02.12.2026", "No reminder", "Yeni", "Ben", ""]], ["No", "Date", "Problem / Feature", "Status", "Reported by", "Link"]), rules: { D: states } },
    log(GIDS[1], "Finished", [["32", "02.12.2026", "Office hours per meeting type", "Onaylandı", "Maya", ""], ["30", "20.11.2026", "Time zones", "Onaylandı", "Ben", ""]], ["No", "Tarih", "Problem", "Durum", "Reported by", "Image"]),
  ] } };
  const w = world(books, [], { apps: PROJECTS });
  await w.refresh();
  const live = await w.door.read("b");
  const tab = live.tabs[0];
  assert.deepEqual(where(w, 1), ["b", GIDS[0]]);
  const { open, finished } = rowsFor(live, tab, { now: NOW, timeZone: "Asia/Singapore" });
  assert.deepEqual([open.map((x) => x.r.no), finished.map((x) => x.r.no)], [[33, 31], [32, 30]]);
  assert.deepEqual([...finishedStates(live, live.tabs[1])], ["onaylandi"], "asked from the finished tab, which has no dropdown");
  assert.equal((await w.door.change("b", () => [{ op: "add", cells: { "Problem / Feature": "x" } }], { gid: GIDS[0] })).results[0].no, 34);
});
