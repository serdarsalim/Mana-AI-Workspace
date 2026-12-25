import assert from "node:assert/strict";
import { test } from "node:test";
import { cityOf, dayIn, findZones, parseClocks, timeIn } from "./clocks";

const AT = new Date("2026-12-25T05:02:00Z");

test("only real zones are kept, once each", () => {
  assert.deepEqual(parseClocks('["Europe/Dublin","Mars/Base","Europe/Istanbul","Europe/Dublin",3]'), ["Europe/Dublin", "Europe/Istanbul"]);
  assert.deepEqual(parseClocks(undefined), []);
  assert.deepEqual(parseClocks("{"), []);
});

test("a zone reads as its city and its time", () => {
  assert.equal(cityOf("America/Argentina/Buenos_Aires"), "Buenos Aires");
  assert.equal(timeIn("Europe/Dublin", AT), "05:02");
  assert.equal(timeIn("Europe/Istanbul", AT), "08:02");
});

test("another day there is said", () => {
  assert.equal(dayIn("America/Los_Angeles", AT, "Asia/Singapore"), "yesterday");
  assert.equal(dayIn("Europe/Dublin", AT, "Asia/Singapore"), "");
  assert.equal(dayIn("Asia/Singapore", new Date("2026-12-25T17:00:00Z"), "Europe/Dublin"), "tomorrow");
});

test("cities are found by name first", () => {
  const zones = ["America/New_York", "Europe/Dublin", "Asia/Dubai", "Africa/Lagos"];
  assert.deepEqual(findZones("dub", zones), ["Europe/Dublin", "Asia/Dubai"]);
  assert.deepEqual(findZones("new york", zones), ["America/New_York"]);
  assert.deepEqual(findZones("africa", zones), ["Africa/Lagos"]);
});
