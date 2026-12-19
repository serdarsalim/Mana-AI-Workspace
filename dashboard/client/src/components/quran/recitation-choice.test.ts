import assert from "node:assert/strict";
import { test } from "node:test";
import type { QuranRecording } from "../../../../src/types";
import { pickRecitation } from "./recitation-choice";

const favourite: QuranRecording = { id: "short", reciter: "Short recording", surah: 8, from: 17, to: 19, version: "1" };
const backup: QuranRecording = { id: "long", reciter: "Long recording", surah: 8, from: 18, to: 26, version: "1" };
const history = [favourite.id, backup.id, "ghamdi"];

test("chooses the most recent selection that covers the ayah", () => {
  const pick = (a: number) => pickRecitation({ s: 8, a }, history, [favourite, backup], "matrood", new Set());
  assert.equal(pick(19), favourite);
  assert.equal(pick(20), backup);
  assert.equal(pick(27), "ghamdi");
});

test("skips removed recordings and missing files before falling back to settings", () => {
  assert.equal(pickRecitation({ s: 8, a: 19 }, history, [backup], "matrood", new Set([backup.id])), "ghamdi");
  assert.equal(pickRecitation({ s: 9, a: 19 }, ["unknown", favourite.id], [favourite], "matrood", new Set()), "matrood");
});
