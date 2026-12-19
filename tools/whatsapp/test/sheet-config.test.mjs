import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sheetBlock, kbText, legacySheet, sheetProblems, sheetOf, a1Tab } from "../lib/sheet-config.mjs";

const EXAMPLE = JSON.parse(readFileSync(new URL("../groups.example.json", import.meta.url), "utf8")).groups[0];
const fence = (o) => `\`\`\`json\n${typeof o === "string" ? o : JSON.stringify(o, null, 2)}\n\`\`\``;
const chat = (sheet, text = "Kim kimdir: Elif Dublin'de.") => ({ name: "C", context: `${text}\n\n${fence({ sheet })}` });
const GOOD = { url: "https://docs.google.com/spreadsheets/d/abc_123-X/edit#gid=42", tab: "Issues" };

// An entry from before the sheet moved into the knowledge base, as production's groups.json had them.
const LEGACY = {
  name: "Automation Check", project: "Acme Booking", language: "Turkish", timeZone: "Asia/Singapore",
  spreadsheetId: "1lLF", sheetUrl: "https://docs.google.com/spreadsheets/d/1lLF/edit?gid=13#gid=13", range: "Issues!B:K",
  columns: { date: "b", problem: "E", no: "I" }, dateFormat: "dd.mm.yyyy", status: "Bekliyor",
  businesses: { EI: "Globex Ireland", ES: "Globex" },
  context: "Kim kimdir: Elif Dublin'de.",
};

test("sheetBlock: the json block that holds sheet, where it sits; none, other code and other JSON aren't it", () => {
  const c = chat(GOOD);
  const b = sheetBlock(c.context);
  assert.deepEqual(b.sheet, GOOD);
  assert.equal(b.error, null);
  assert.ok(c.context.slice(b.start).startsWith("```json") && c.context.slice(0, b.end).endsWith("```"));
  assert.equal(sheetBlock("Just words."), null);
  assert.equal(sheetBlock(undefined), null);
  assert.equal(sheetBlock("```js\nconst sheet = 1;\n```"), null, "only json-fenced blocks");
  assert.equal(sheetBlock(fence({ codes: { EI: "x" } })), null, "JSON without sheet is the knowledge base's own");
  assert.match(sheetBlock(fence('{ "sheet": { "url": "x", } }')).error, /^the sheet block isn't valid JSON: /);
  assert.equal(sheetBlock(fence('{ "codes": [1,, 2] }')), null, "broken JSON that doesn't name sheet isn't the sheet's");
  assert.equal(sheetBlock(`${fence({ sheet: GOOD })}\n\n${fence({ sheet: GOOD })}`).error, "the knowledge base has more than one sheet block");
  assert.deepEqual(sheetBlock("Text\n```JSON  \r\n{\"sheet\":{}}\r\n```").sheet, {}, "JSON in capitals and Windows line ends");
});

test("kbText: what Claude reads, the knowledge base without its block", () => {
  assert.equal(kbText(chat(GOOD).context), "Kim kimdir: Elif Dublin'de.");
  assert.equal(kbText(`Before.\n\n${fence({ sheet: GOOD })}\n\nAfter.`), "Before.\n\nAfter.");
  assert.equal(kbText(`  Only words.  `), "Only words.");
  assert.equal(kbText(fence({ sheet: GOOD })), "");
  assert.equal(kbText(undefined), "");
});

test("sheetProblems: the example and a minimal block read; each broken setting is named", () => {
  assert.deepEqual(sheetProblems(EXAMPLE, { strict: true }), []);
  assert.deepEqual(sheetProblems(chat(GOOD), { strict: true }), []);
  assert.deepEqual(sheetProblems({ name: "C", context: "No block." }), ["the knowledge base has no sheet block"]);
  assert.deepEqual(sheetProblems(chat({})), ["sheet.url is missing", "sheet.tab is missing"]);
  assert.deepEqual(sheetProblems({ context: fence({ sheet: "x" }) }), ['sheet must be an object, like { "url": "…", "tab": "…" }']);
  assert.deepEqual(sheetProblems(chat({ ...GOOD, url: "https://example.com/sheet" })), ["sheet.url is not a Google Sheet link: https://example.com/sheet"]);
  assert.deepEqual(sheetProblems(chat({ ...GOOD, url: "https://docs.google.com/spreadsheets/u/1/d/abc/edit" })), [], "a link from a second Google account");
  assert.deepEqual(sheetProblems(chat({ ...GOOD, tab: "  " })), ["sheet.tab must be the tab's name"]);
  assert.deepEqual(sheetProblems(chat({ ...GOOD, dateFormat: "DD/MM/YYYY" })), [], "tokens in any case");
  assert.deepEqual(sheetProblems(chat({ ...GOOD, dateFormat: "d.m.y" })), ["sheet.dateFormat has none of yyyy, mm, dd: d.m.y"]);
  assert.deepEqual(sheetProblems(chat({ ...GOOD, newStatus: 3 })), ["sheet.newStatus must be text"]);
  assert.deepEqual(sheetProblems(chat({ ...GOOD, columns: { problem: "E", no: "E", who: "4" } })), [
    "sheet.columns.problem and sheet.columns.no both use E", "sheet.columns.who is not a column letter: 4",
  ]);
  assert.deepEqual(sheetProblems(chat({ ...GOOD, columns: { who: "D" } })), ["sheet.columns.problem is missing"]);
  assert.deepEqual(sheetProblems(chat({ ...GOOD, columns: {} })), [], "no columns: the header row says");
  assert.deepEqual(sheetProblems(chat({ ...GOOD, columns: "B:K" })), ['sheet.columns must give each column\'s letter, like { "problem": "E" }']);
  assert.deepEqual(sheetProblems(chat({ ...GOOD, rules: ["Merge duplicates", 2] })), ["sheet.rules must be text"]);
  assert.deepEqual(sheetProblems({ context: `${fence({ sheet: GOOD })}\n${fence('{"sheet": 1}')}` }), ["the knowledge base has more than one sheet block"]);
});

test("sheetProblems: strict (the cockpit's save) names a key that isn't a setting; the watcher reads past it", () => {
  const typo = chat({ ...GOOD, newstatus: "Open" });
  assert.deepEqual(sheetProblems(typo), []);
  assert.deepEqual(sheetProblems(typo, { strict: true }), ["sheet.newstatus isn't a sheet setting (url, tab, dateFormat, newStatus, columns, rules)"]);
  assert.deepEqual(sheetProblems(LEGACY, { strict: true }), [], "an older entry's keys aren't checked for strays");
});

test("sheetOf: the settings ready to use, with the defaults", () => {
  assert.deepEqual(sheetOf(chat(GOOD)), {
    url: GOOD.url, id: "abc_123-X", gid: "42", tab: "Issues", dateFormat: "yyyy-mm-dd", newStatus: "", columns: null, rules: [],
  });
  const full = sheetOf(chat({ ...GOOD, tab: " Issues ", dateFormat: "dd.mm.yyyy", newStatus: "Open", columns: { problem: "e ", no: "a" }, rules: "Merge duplicates" }));
  assert.deepEqual([full.tab, full.dateFormat, full.newStatus, full.columns, full.rules], ["Issues", "dd.mm.yyyy", "Open", { problem: "E", no: "A" }, ["Merge duplicates"]]);
  assert.equal(sheetOf({ context: fence('{ "sheet": oops }') }), null);
  assert.equal(sheetOf({ name: "No sheet" }), null);
  const ex = sheetOf(EXAMPLE);
  assert.deepEqual([ex.id, ex.tab, ex.dateFormat, ex.newStatus, ex.columns.problem, ex.columns.no], ["1ExampleSheetId_0000000000000000000000000000", "Issues", "dd.mm.yyyy", "Bekliyor", "E", "I"]);
});

test("an older entry: its own keys read as the block would, and a block in its knowledge base wins", () => {
  assert.deepEqual(legacySheet(LEGACY), {
    url: LEGACY.sheetUrl, tab: "Issues", dateFormat: "dd.mm.yyyy", newStatus: "Bekliyor", columns: { date: "B", problem: "E", no: "I" },
  });
  // A link to another spreadsheet (or none) gives way to the id, keeping the tab's gid.
  assert.equal(legacySheet({ ...LEGACY, sheetUrl: "https://docs.google.com/spreadsheets/d/OTHER/edit#gid=7" }).url, "https://docs.google.com/spreadsheets/d/1lLF/edit#gid=7");
  assert.equal(legacySheet({ ...LEGACY, sheetUrl: undefined }).url, "https://docs.google.com/spreadsheets/d/1lLF/edit");
  assert.equal(legacySheet({ ...LEGACY, range: "'Bob''s tab'!A:K" }).tab, "Bob's tab");
  assert.equal(legacySheet({ name: "x", context: "y" }), null);
  const s = sheetOf(LEGACY);
  assert.deepEqual([s.id, s.gid, s.tab, s.newStatus, s.columns], ["1lLF", "13", "Issues", "Bekliyor", { date: "B", problem: "E", no: "I" }]);
  assert.equal(sheetOf({ ...LEGACY, context: `Words.\n\n${fence({ sheet: GOOD })}` }).tab, "Issues", "the block wins");
});

test("a1Tab: plain when it can be, quoted when it must be", () => {
  assert.equal(a1Tab("Issues"), "Issues");
  assert.equal(a1Tab("Sheet_2"), "Sheet_2");
  assert.equal(a1Tab("My Tab"), "'My Tab'");
  assert.equal(a1Tab("Bob's"), "'Bob''s'");
  assert.equal(a1Tab("Q1"), "'Q1'", "a name that reads as a cell");
  assert.equal(a1Tab("Çağrılar"), "'Çağrılar'");
});

// The cockpit folds an older entry into today's shape when it reads and saves it (dashboard/src/lib/whatsapp-model.ts
// foldChat); the watcher reads the same entry, folded or not. Both must read every entry alike. Node strips the
// model's TypeScript types itself (Node 23.6 and later); an older Node skips this.
const model = await import("../../../dashboard/src/lib/whatsapp-model.ts").catch(() => null);
const skip = model ? false : "this Node can't import the cockpit's TypeScript";

const ENTRIES = [
  EXAMPLE, LEGACY, chat(GOOD), chat({ ...GOOD, newstatus: "x", columns: { problem: "E", no: "E" } }),
  chat({}), { name: "none" }, { context: fence('{ "sheet": [ }') }, { ...LEGACY, context: `${fence({ sheet: GOOD })}` },
  { name: "id only", spreadsheetId: "XYZ", range: "Q1!A:B" }, { name: "biz", businesses: { A: "a" }, context: "c" },
];

test("the cockpit and the watcher read every entry alike", { skip }, () => {
  for (const g of ENTRIES) {
    assert.deepEqual(model.sheetBlock(g.context), sheetBlock(g.context), g.name);
    assert.deepEqual(model.legacySheet(g), legacySheet(g), g.name);
    assert.deepEqual(model.sheetOf(g), sheetOf(g), g.name);
    assert.deepEqual(model.sheetProblems(g), sheetProblems(g), g.name);
    assert.deepEqual(model.sheetProblems(g, { strict: true }), sheetProblems(g, { strict: true }), g.name);
  }
});

test("folding an older entry changes nothing the watcher reads, and folding twice changes nothing", { skip }, () => {
  for (const g of ENTRIES) {
    const f = model.foldChat(g);
    assert.deepEqual(sheetOf(f), sheetOf(g), g.name);
    assert.equal(model.foldChat(f), f, `${g.name}: a folded entry comes back as it was`);
    for (const k of ["spreadsheetId", "sheetUrl", "range", "columns", "dateFormat", "status", "businesses", "language"]) {
      if (sheetBlock(g.context)?.error) continue; // a broken block keeps the keys, for chatProblems to name
      assert.ok(!(k in f), `${g.name}: ${k} folded`);
    }
  }
  const f = model.foldChat(LEGACY);
  assert.deepEqual(sheetProblems(f, { strict: true }), []);
  assert.equal(f.timeZone, LEGACY.timeZone, "an older entry's time zone stays: its dates keep their clock");
});

test("a folded knowledge base reads as plain words first and the block last; one with no words gets the starter", { skip }, () => {
  const f = model.foldChat(LEGACY);
  const block = sheetBlock(f.context);
  assert.equal(f.context.slice(block.end), "", "the block is last");
  assert.equal(kbText(f.context), "Kim kimdir: Elif Dublin'de.\n\nLanguage: Turkish\n\nBusiness codes: EI = Globex Ireland; ES = Globex");
  const bare = model.foldChat({ ...LEGACY, context: undefined });
  assert.equal(kbText(bare.context), [
    "What this chat is: …",
    "Who's who and where they're based: …",
    "What Claude should do with messages here: file each reported problem as a row in the sheet below; skip chit-chat.",
    "Language: Turkish",
    "Business codes: EI = Globex Ireland; ES = Globex",
  ].join("\n"));
  assert.ok(bare.context.endsWith("```"));
  const off = model.foldChat({ name: "DM", sheetEnabled: false, language: "English" });
  assert.equal(off.context, "What this chat is: …\nWho's who and where they're based: …\nLanguage: English", "no sheet line with the sheet off");
});
