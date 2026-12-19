import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSurahMeta } from "../../../../src/lib/quran-meta";
import { searchQuran } from "./quran-search";

const surahs = parseSurahMeta(readFileSync(new URL("../../../../data/quran/quran-data.js", import.meta.url), "utf8"));
const ref = (q: string) => { const r = searchQuran(q, surahs).ref; return r ? `${r.s}:${r.a}` : null; };
const first = (q: string) => searchQuran(q, surahs).surahs[0]?.n ?? null;

test("a surah name and a number go to that verse, however it's spelled", () => {
  assert.equal(ref("baqarah ayah 75"), "2:75");
  assert.equal(ref("al baqara 75"), "2:75");
  assert.equal(ref("Al-Baqara:75"), "2:75");
  assert.equal(ref("surah baqarah verse 75"), "2:75");
  assert.equal(ref("yaseen 3"), "36:3");
  assert.equal(ref("yasin 3"), "36:3");
  assert.equal(ref("imran 7"), "3:7");
  assert.equal(ref("kahf 10"), "18:10");
  assert.equal(ref("rahman 13"), "55:13");
  assert.equal(ref("ikhlas 1"), "112:1");
  assert.equal(ref("baqrah 75"), "2:75");
});

test("numbers, pages and well-known verses", () => {
  assert.equal(ref("2:255"), "2:255");
  assert.equal(ref("2 255"), "2:255");
  assert.equal(searchQuran("page 108", surahs).page, 108);
  assert.equal(searchQuran("p108", surahs).page, 108);
  assert.equal(ref("ayatul kursi"), "2:255");
  assert.equal(ref("Ayat al-Kursi"), "2:255");
  assert.equal(first("36"), 36);
});

test("names alone list the surah first, typos included", () => {
  assert.equal(first("baqarah"), 2);
  assert.equal(first("fatiha"), 1);
  assert.equal(first("the cow"), 2);
  assert.equal(first("annas"), 114);
  assert.equal(first("nas"), 114);
  assert.equal(first("anam"), 6);
  assert.equal(first("taha"), 20);
  assert.equal(first("maryam"), 19);
  assert.equal(first("yusuf"), 12);
  assert.equal(first("mulk"), 67);
  assert.equal(first("waqiah"), 56);
  assert.equal(first("البقرة"), 2);
  assert.equal(searchQuran("zzzz", surahs).surahs.length, 0);
});
