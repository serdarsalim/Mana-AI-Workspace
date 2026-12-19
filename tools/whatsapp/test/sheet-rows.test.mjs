import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { rolesFromHeaders, rowOfRange, numberOf, snapshotOf, readSheet, dayOf, today, contextRows, planWrites, fold } from "../lib/sheet-rows.mjs";
import { CONTEXT_ROWS } from "../lib/triage.mjs";

const NOW = Date.UTC(2026, 11, 7, 2, 0); // 7 December, 10:00 in Singapore
const KL = "Asia/Singapore";

test("rolesFromHeaders: Turkish, English and German headers, whole names before words in longer ones", () => {
  assert.deepEqual(rolesFromHeaders(["", "Tarih", "İşletme", "Kim", "Sorun", "Örnek", "Durum", "Sonuç", "No", "Çözüm adımları (Claude)", "Alex"]).columns, {
    no: "I", date: "B", status: "G", claude: "J", sonuc: "H", decision: "K", problem: "E", link: "F", business: "C", who: "D",
  });
  assert.deepEqual(rolesFromHeaders(["#", "Datum", "Melder", "Beschreibung", "Stand", "Lösung", "Notizen"]).columns, {
    no: "A", date: "B", status: "E", claude: "F", problem: "D", who: "C",
  });
  // "Problem number" is a problem header by its word, "No" takes the number; a header names one role at most.
  assert.deepEqual(rolesFromHeaders(["Problem description", "No", "Reported by", "Example link"]).columns, { no: "B", problem: "A", link: "D", who: "C" });
  assert.deepEqual(rolesFromHeaders(["Name", "Phone"]).columns, { who: "A" });
  assert.deepEqual(rolesFromHeaders(undefined).columns, {});
  assert.deepEqual(rolesFromHeaders(["No", "", "Issue"]).headers, { A: "No", C: "Issue" });
  assert.equal(fold("  Çözüm Adımları / Öneri "), "cozum adimlari oneri");
});

test("rowOfRange and numberOf", () => {
  assert.equal(rowOfRange("Issues!B14:K15"), 14);
  assert.equal(rowOfRange("'My Tab'!A3:F3"), 3);
  assert.equal(rowOfRange("Issues!B:K"), null);
  assert.equal(rowOfRange(undefined), null);
  assert.deepEqual(["14", 14, "#14", " 7 ", "No 14", "", "1.5", null].map(numberOf), [14, 14, 14, 7, null, null, null, null]);
});

test("snapshotOf: numbered rows by their sheet row, the highest number, the first row with a number twice", () => {
  const values = [["No", "Problem"], ["3", "a"], ["", "no number"], ["5", "b"], ["3", "again"]];
  const snap = snapshotOf(values, { no: "A", problem: "B" }, 0, 0);
  assert.deepEqual(snap.rows, [{ row: 2, no: 3, cells: { no: "3", problem: "a" } }, { row: 4, no: 5, cells: { no: "5", problem: "b" } }]);
  assert.deepEqual([snap.maxNo, snap.first, snap.last], [5, "A", "B"]);
  // Read from column B: the values start there.
  const off = snapshotOf([["x", "12"]], { problem: "B", no: "C" }, 1);
  assert.deepEqual(off.rows, [{ row: 1, no: 12, cells: { problem: "x", no: "12" } }]);
  assert.deepEqual(snapshotOf([["a"]], { problem: "A" }).rows, [], "no number column: nothing an update can name");
  assert.deepEqual(snapshotOf([], {}), { columns: {}, first: "", last: "", rows: [], maxNo: 0 });
});

const client = (values) => {
  const reads = [];
  return { reads, read: async (id, range) => { reads.push([id, range]); return values; } };
};

test("readSheet: the block's columns, first to last; else the row under a title that names the most roles", async () => {
  const c1 = client([["Sorun", "", "Durum", "", "No"], ["Form gönderilmiyor", "", "Bekliyor", "", "12"]]);
  const s1 = await readSheet(c1, { id: "S", tab: "My Tab", columns: { status: "G", no: "I", problem: "E" } });
  assert.deepEqual(c1.reads, [["S", "'My Tab'!E:I"]]);
  assert.deepEqual(s1.rows, [{ row: 2, no: 12, cells: { status: "Bekliyor", no: "12", problem: "Form gönderilmiyor" } }], "the header row has no number, so it's passed over");
  const c2 = client([
    ["Problem tracker"],
    ["No", "Date", "Problem", "Status"],
    ["1", "2026-12-01", "Login request fails", "Open"],
  ]);
  const s2 = await readSheet(c2, { id: "S", tab: "Issues", columns: null });
  assert.deepEqual(c2.reads, [["S", "Issues"]]);
  assert.deepEqual([s2.headerRow, s2.columns], [2, { no: "A", date: "B", status: "D", problem: "C" }], "the title row names a problem too, but fewer roles");
  assert.deepEqual(s2.rows.map((r) => [r.row, r.no, r.cells.problem]), [[3, 1, "Login request fails"]]);
  await assert.rejects(readSheet(client([]), { id: "S", tab: "Empty", columns: null }), /^Error: the Empty tab has no header row Mana can read a problem column from \(it's empty\)/);
});

test("dayOf: a date cell in the sheet's order; a year first reads as year, month, day", () => {
  const d = Date.UTC(2026, 11, 7) / 86_400_000;
  assert.equal(dayOf("07.12.2026", "dd.mm.yyyy"), d);
  assert.equal(dayOf("12/07/2026", "mm/dd/yyyy"), d);
  assert.equal(dayOf("2026-12-07", "dd.mm.yyyy"), d);
  assert.equal(dayOf("7.12.26", "dd.mm.yyyy"), d);
  assert.equal(dayOf("07.12.2026 14:05", "dd.mm.yyyy"), d);
  assert.equal(dayOf("31.02.2026", "dd.mm.yyyy") != null, true, "a day past the month's end still counts as a date");
  assert.equal(dayOf("13.13.2026", "dd.mm.yyyy"), null);
  assert.equal(dayOf("soon"), null);
  assert.equal(today(NOW, KL), d);
  assert.equal(today(Date.UTC(2026, 11, 6, 17, 0), KL), d, "past midnight in Singapore, still the 6th in UTC");
});

const S = { tab: "Issues", dateFormat: "dd.mm.yyyy", newStatus: "Bekliyor" };
const row = (no, date, status, problem = `p${no}`) => ({ row: no + 1, no, cells: { no: String(no), date, status, problem } });
const snap = (rows) => ({ columns: { date: "B", problem: "E", status: "G", no: "I", link: "F", claude: "J" }, first: "B", last: "J", rows, maxNo: Math.max(0, ...rows.map((r) => r.no)) });

test("contextRows: the open rows and those filed in the last two weeks, by number; none without a number column", () => {
  const rows = [
    row(1, "01.10.2026", "Bekliyor"), // open, however old
    row(2, "20.11.2026", "Çözüldü"), // closed, 17 days ago
    row(3, "24.11.2026", "Çözüldü"), // closed, 13 days ago
    row(4, "07.12.2026", "bekliyor "), // open, in other case
    row(5, "", "Çözüldü"), // no date
    row(6, "08.12.2026", "Çözüldü"), // tomorrow: a sheet on another clock
  ];
  assert.deepEqual(contextRows(snap(rows), S, { now: NOW, timeZone: KL }).map((r) => r.no), [1, 3, 4, 6]);
  assert.deepEqual(contextRows({ ...snap(rows), columns: { problem: "E" } }, S, { now: NOW, timeZone: KL }), []);
  // No newStatus: nothing reads as open, recent rows still count.
  assert.deepEqual(contextRows(snap(rows), { ...S, newStatus: "" }, { now: NOW, timeZone: KL }).map((r) => r.no), [3, 4, 6]);
  // At most CONTEXT_ROWS, the open ones first, then the newest.
  const many = Array.from({ length: CONTEXT_ROWS + 10 }, (_, i) => row(i + 1, "06.12.2026", i < 5 ? "Bekliyor" : "Çözüldü"));
  const seen = contextRows(snap(many), S, { now: NOW, timeZone: KL }).map((r) => r.no);
  assert.equal(seen.length, CONTEXT_ROWS);
  assert.deepEqual(seen.slice(0, 5), [1, 2, 3, 4, 5]);
  assert.equal(seen.at(-1), CONTEXT_ROWS + 10);
  assert.equal(seen.includes(6), false, "the oldest closed ones drop out");
});

test("planWrites: an update changes its row's cells; a new issue gets the next number; an unknown number is a new row", () => {
  const sn = snap([{ row: 5, no: 12, cells: { no: "12", date: "05.12.2026", status: "Bekliyor", problem: "Form gönderilmiyor", link: "https://a", claude: "1. old" } }]);
  const plan = planWrites(sn, S, [
    { kind: "issue", problem: "Yeni", who: "Elif", link: "", steps: "1. new" },
    { kind: "issue", update: 12, problem: "Hâlâ", who: "Murat", link: "https://a https://b", steps: "1. refreshed" },
    { kind: "issue", update: 99, problem: "Bilinmeyen", who: "Elif", link: "", steps: "" },
  ], "07.12.2026");
  assert.deepEqual(plan.items.map((it) => [it.problem, it.no, it.row, it.updated, "update" in it]), [
    ["Yeni", 13, undefined, undefined, false], ["Hâlâ", 12, 5, true, false], ["Bilinmeyen", 14, undefined, undefined, false],
  ]);
  assert.deepEqual(plan.data, [
    { range: "Issues!E5", values: [["Form gönderilmiyor\n07.12.2026: Hâlâ"]] },
    { range: "Issues!F5", values: [["https://a\nhttps://b"]] },
    { range: "Issues!J5", values: [["1. refreshed"]] },
  ]);
  assert.equal(plan.range, "Issues!B:J");
  assert.deepEqual(plan.rows.map((r) => [r[0], r[3], r[5], r[7]]), [["07.12.2026", "Yeni", "Bekliyor", 13], ["07.12.2026", "Bilinmeyen", "Bekliyor", 14]]);
  assert.deepEqual(plan.missing, [99]);
  assert.deepEqual([plan.first, plan.last], ["B", "J"]);
});

test("planWrites: written again (a retry), an update changes nothing; two updates to one row both join it", () => {
  const sn = snap([{ row: 5, no: 12, cells: { no: "12", problem: "Form gönderilmiyor\n07.12.2026: Hâlâ", link: "https://a", claude: "1. refreshed" } }]);
  const again = planWrites(sn, S, [{ kind: "issue", update: 12, problem: "Hâlâ", link: "https://a", steps: "1. refreshed" }], "07.12.2026");
  assert.deepEqual([again.data, again.rows], [[], []]);
  const two = planWrites(snap([{ row: 5, no: 12, cells: { no: "12", problem: "P" } }]), S, [
    { kind: "issue", update: 12, problem: "one" }, { kind: "issue", update: 12, problem: "two", steps: "S" },
  ], "07.12.2026");
  assert.deepEqual(two.data, [{ range: "Issues!E5", values: [["P\n07.12.2026: one\n07.12.2026: two"]] }, { range: "Issues!J5", values: [["S"]] }]);
  // A cell starting with = would be a formula: written as text.
  const formula = planWrites(snap([{ row: 2, no: 1, cells: { no: "1", problem: "" } }]), S, [{ kind: "issue", update: 1, problem: "x", steps: "=1+1" }], "07.12.2026");
  assert.deepEqual(formula.data.at(-1), { range: "Issues!J2", values: [["'=1+1"]] });
});

test("planWrites: no number column, every issue is a new row without a number", () => {
  const sn = { columns: { problem: "A", who: "B" }, first: "A", last: "B", rows: [], maxNo: 0 };
  const plan = planWrites(sn, { tab: "T", newStatus: "" }, [{ kind: "issue", update: 3, problem: "x", who: "Ann" }], "2026-12-07");
  assert.deepEqual([plan.items[0].no, plan.rows, plan.missing, plan.range], [undefined, [["x", "Ann"]], [3], "T!A:B"]);
});
