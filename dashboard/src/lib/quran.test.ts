import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { QuranStore, QuranText, parseSurahMeta, parseTajweed, surahNumber } from "./quran";
import { QURAN_TAJWEED_RULES } from "../types";

// The real Tanzil files: all 114 surahs and 6,236 ayahs, both notices kept.
const text = new QuranText(fileURLToPath(new URL("../../data/quran", import.meta.url)));
const surahs = text.surahs();
assert.equal(surahs.length, 114);
assert.equal(surahs.reduce((sum, s) => sum + s.ayahs, 0), 6236);
assert.deepEqual(surahs[1], { n: 2, ayahs: 286, arabic: "البقرة", name: "Al-Baqara", english: "The Cow", type: "Medinan" });
assert.equal(surahs[5]?.name, "Al-An'aam");
assert.equal(surahs[113]?.english, "Mankind");
const baqara = text.surah(2);
assert.equal(baqara.ayahs.length, 286);
assert.equal(baqara.ayahs[254]?.n, 255);
assert.match(baqara.ayahs[254]!.en, /^Allah - there is no deity except Him/);
assert.match(baqara.notice, /CHANGING IT IS NOT ALLOWED/);
assert.match(baqara.notice, /Saheeh International/);
assert.equal(text.surah(1).ayahs[0]?.ar.split(" ").length, 4);
// Turkish and German: one surah at a time, every ayah, each with its own notice.
const diyanet = text.translation("tr", 2);
assert.equal(diyanet.texts.length, 286);
assert.match(diyanet.texts[0]!, /Elif/);
assert.match(diyanet.notice, /Diyanet/);
const bubenheim = text.translation("de", 1);
assert.equal(bubenheim.texts.length, 7);
assert.match(bubenheim.texts[0]!, /^Im Namen Allahs/);
assert.match(bubenheim.notice, /Bubenheim/);
assert.equal(text.translation("en", 1).texts[0], text.surah(1).ayahs[0]!.en);
assert.equal(diyanet.version, text.version);
assert.throws(() => text.translation("fr", 1), /listed translation/);
// Mushaf layout: page 2 opens Al-Baqara, 3 starts at 2:6, 604 at Al-Ikhlas.
const layout = text.layout();
assert.equal(layout.pages.length, 605);
assert.deepEqual(layout.pages.slice(0, 4), [[1, 1], [2, 1], [2, 6], [2, 17]]);
assert.deepEqual(layout.pages[107], [5, 6]);
assert.deepEqual(layout.pages[603], [112, 1]);
assert.deepEqual(layout.pages[604], [115, 1]);
assert.equal(layout.juz.length, 31);
assert.deepEqual(layout.juz.slice(0, 3), [[1, 1], [2, 142], [2, 253]]);
assert.equal(layout.version, text.version);
assert.equal(text.version, text.surah(114).version);
assert.match(text.version, /^[0-9a-f]{12}$/);
assert.throws(() => text.surah(0), /1 to 114/);
assert.throws(() => text.surah(115), /1 to 114/);
assert.equal(surahNumber("36"), 36);
assert.throws(() => surahNumber("2.5"), /1 to 114/);
assert.equal(parseSurahMeta(`QuranData.Sura = [\n[],\n[0, 7, 5, 1, 'x', "It's", 'Y\\'s', 'Meccan'],\n];`)[0]?.english, "Y's");

// Tajweed: cpfair/quran-tajweed's spans, re-aligned to this text. Every span of
// all 114 surahs sits inside its ayah's `ar`, and the single-letter rules land
// on their letter everywhere, so the alignment holds past every pause mark.
const fatihaTajweed = text.tajweed(1);
assert.deepEqual(Object.keys(fatihaTajweed).sort(), ["notice", "rules", "spans", "surah", "version"]);
assert.equal(fatihaTajweed.version, text.version);
assert.deepEqual(fatihaTajweed.rules, [...QURAN_TAJWEED_RULES]);
assert.match(fatihaTajweed.notice, /quran-tajweed by Collin Fair.*Creative Commons Attribution 4\.0.*re-aligned/s);
const rule = (name: string) => fatihaTajweed.rules.indexOf(name as never);
const letters = new Map<string, Set<string>>();
let spanCount = 0;
for (let n = 1; n <= 114; n++) {
  const { spans, surah } = text.tajweed(n);
  const ayahs = text.surah(n).ayahs;
  assert.equal(surah, n);
  spans.forEach(([ayah, start, end, r], i) => {
    const ar = ayahs[ayah - 1]?.ar;
    assert.ok(ar !== undefined && start >= 0 && start < end && end <= ar.length && r >= 0 && r < fatihaTajweed.rules.length, `${n}:${ayah} ${start}-${end}`);
    const prev = spans[i - 1];
    if (prev) assert.ok(prev[0] < ayah || (prev[0] === ayah && prev[1] <= start), `${n}:${ayah} spans in order`);
    const name = fatihaTajweed.rules[r]!;
    if (!letters.has(name)) letters.set(name, new Set());
    letters.get(name)!.add(ar.slice(start, start + 1));
  });
  spanCount += spans.length;
}
assert.ok(spanCount > 59000, `${spanCount} spans`);
assert.deepEqual([...letters.get("hamzat_wasl")!], ["ٱ"]);
assert.deepEqual([...letters.get("lam_shamsiyyah")!], ["ل"]);
assert.deepEqual([...letters.get("qalqalah")!].sort(), ["ب", "ج", "د", "ط", "ق"]);
// Al-Fatiha 1:1: hamzat al-wasl on the three alif waslas, lam shamsiyyah before
// each ra, the dagger alif of ar-Rahman (madd of 2) and the ya of ar-Raheem
// before the stop (madd of 2, 4 or 6).
const fatiha1 = text.surah(1).ayahs[0]!.ar;
assert.deepEqual(fatihaTajweed.spans.filter(s => s[0] === 1), [
  [1, 7, 8, rule("hamzat_wasl")], [1, 15, 16, rule("hamzat_wasl")], [1, 16, 17, rule("lam_shamsiyyah")], [1, 24, 25, rule("madd_2")],
  [1, 28, 29, rule("hamzat_wasl")], [1, 29, 30, rule("lam_shamsiyyah")], [1, 35, 36, rule("madd_246")],
]);
assert.equal(fatiha1.slice(15, 18), "ٱلر");
assert.equal(fatiha1.slice(24, 25), "ٰ");
assert.equal(fatiha1.slice(35, 36), "ي");
// 2:2 after its two pause marks (which the source text lacked): the tanween of
// hudan merges into the lam of lil-muttaqeen without ghunnah.
const baqara2 = baqara.ayahs[1]!.ar;
const baqaraTajweed = text.tajweed(2).spans;
assert.ok(baqara2.includes("ۛ"));
assert.ok(baqaraTajweed.some(s => s[0] === 2 && s[1] === 43 && s[2] === 49 && s[3] === rule("idghaam_no_ghunnah")));
assert.equal(baqara2.slice(43, 49), "ًى لِّ");
// 2:27 iqlab: the noon of min before ba, written with a small meem.
assert.ok(baqaraTajweed.some(s => s[0] === 27 && s[1] === 39 && s[2] === 42 && s[3] === rule("iqlab")));
assert.equal(baqara.ayahs[26]!.ar.slice(36, 43), "مِنۢ بَ");
// 112:1 holds the bismillah before the verse; offsets count it. Qalqalah on
// the closing dal of ahad.
const ikhlas1 = text.surah(112).ayahs[0]!.ar;
assert.ok(ikhlas1.startsWith(fatiha1));
assert.ok(text.tajweed(112).spans.some(s => s[0] === 1 && s[1] === ikhlas1.length - 2 && s[3] === rule("qalqalah")));
assert.equal(ikhlas1.slice(-2, -1), "د");
assert.throws(() => text.tajweed(115), /1 to 114/);
// A file aligned to another text, or with a span past its ayah, is refused.
const sample = (over: object) => JSON.stringify({ notice: "n", source: { text_sha256: createHash("sha256").update("t").digest("hex") }, rules: ["ghunnah"], surahs: Array.from({ length: 114 }, () => []), ...over });
const oneAyah = new Map([["1:1", "abc"]]);
assert.equal(parseTajweed(sample({ surahs: [[[1, 0, 3, 0]], ...Array.from({ length: 113 }, () => [])] }), "t", oneAyah).spans[0]?.length, 1);
assert.throws(() => parseTajweed(sample({}), "other text", oneAyah), /different quran-uthmani/);
assert.throws(() => parseTajweed(sample({ surahs: [[[1, 0, 4, 0]], ...Array.from({ length: 113 }, () => [])] }), "t", oneAyah), /outside its ayah/);
assert.throws(() => parseTajweed(sample({ rules: ["tafkheem"] }), "t", oneAyah), /unknown or repeated rules/);

// Notes and the reading spot are private per member.
const db = new Database(":memory:");
const schema = readFileSync(new URL("../../../tools/quran/schema.sql", import.meta.url), "utf8");
db.exec(schema);
const store = new QuranStore(db, n => text.ayahCount(n));
assert.deepEqual(store.overview("a"), { position: null, reciter: "matrood", pinnedPage: null, bookmarkHistory: [], noteCounts: {} });
store.saveNote("a", 2, 255, { notes: "  Ayat al-Kursi  " });
store.saveNote("a", "2", "286", { notes: "End of Baqara" });
assert.deepEqual(store.notes("a", 2).map(n => [n.ayah, n.notes]), [[255, "Ayat al-Kursi"], [286, "End of Baqara"]]);
assert.deepEqual(store.overview("a").noteCounts, { 2: 2 });
assert.deepEqual(store.notes("b", 2), []);
store.saveNote("a", 1, 5, { notes: "Fatiha" });
assert.deepEqual(store.allNotes("a").map(n => `${n.surah}:${n.ayah}`), ["1:5", "2:255", "2:286"]);
assert.deepEqual(store.allNotes("b"), []);
store.saveNote("a", 1, 5, { notes: "" });
assert.deepEqual(store.overview("b").noteCounts, {});
store.saveNote("a", 2, 255, { notes: "Edited" });
assert.equal(store.notes("a", 2)[0]?.notes, "Edited");
assert.equal(store.saveNote("a", 2, 286, { notes: "   " }), null);
assert.equal(store.notes("a", 2).length, 1);
assert.throws(() => store.saveNote("a", 2, 287, { notes: "No such ayah" }), /ayahs 1 to 286/);
assert.throws(() => store.saveNote("a", 1, 0, { notes: "x" }), /ayahs 1 to 7/);
assert.throws(() => store.saveNote("a", 2, 1, { notes: 5 }), /must be text/);
assert.throws(() => store.saveNote("a", 2, 1, { notes: "x".repeat(30001) }), /30,000/);

assert.deepEqual(store.saveReader("a", { surah: 2, ayah: 255 }), { position: { surah: 2, ayah: 255 }, reciter: "matrood" });
assert.deepEqual(store.saveReader("a", { reciter: "ghamdi" }), { position: { surah: 2, ayah: 255 }, reciter: "ghamdi" });
assert.deepEqual(store.overview("a").position, { surah: 2, ayah: 255 });
assert.equal(store.overview("b").position, null);
assert.deepEqual(store.saveReader("b", { surah: 36 }), { position: { surah: 36, ayah: 1 }, reciter: "matrood" });
assert.throws(() => store.saveReader("a", { reciter: "someone-else" }), /listed reciter/);
assert.throws(() => store.saveReader("a", { surah: 114, ayah: 7 }), /ayahs 1 to 6/);
assert.deepEqual(store.overview("a").position, { surah: 2, ayah: 255 });

// An existing pin keeps its date and is recoverable even if removed first.
db.prepare("INSERT INTO quran_pins (user_login,page,updated_at) VALUES (?,?,?)").run("a", 108, 1796400000);
db.exec(schema);
const old = { page: 108, savedAt: 1796400000 };
assert.deepEqual(store.overview("a").bookmarkHistory, [old]);
assert.deepEqual(store.savePin("a", { page: null }), { pinnedPage: null, bookmarkHistory: [old] });
assert.equal(store.savePin("a", { page: 396 }).pinnedPage, 396);
assert.equal(store.overview("a").pinnedPage, 396);
assert.equal(store.overview("b").pinnedPage, null);
assert.deepEqual(store.overview("b").bookmarkHistory, []);
assert.deepEqual(store.overview("a").position, { surah: 2, ayah: 255 });
assert.throws(() => store.savePin("a", { page: 605 }), /1 to 604/);
assert.throws(() => store.savePin("a", { page: "12" }), /1 to 604/);
assert.throws(() => store.savePin("a", {}), /1 to 604/);
for (const page of [397, 398, 399]) store.savePin("a", { page });
const saved = store.savePin("a", { page: 396 });
assert.equal(saved.pinnedPage, 396);
assert.deepEqual(saved.bookmarkHistory.map(pin => pin.page), [396, 399, 398, 397]);
assert.ok(saved.bookmarkHistory.every(pin => Number.isInteger(pin.savedAt)));
assert.deepEqual(store.savePin("a", { page: 396 }), saved);
assert.deepEqual(store.savePin("a", { page: null }), { pinnedPage: null, bookmarkHistory: saved.bookmarkHistory });
assert.deepEqual(db.prepare("SELECT page FROM quran_pin_history WHERE user_login=? ORDER BY rowid DESC").pluck().all("a"), [396, 399, 398, 397]);

console.log("quran: ok");
