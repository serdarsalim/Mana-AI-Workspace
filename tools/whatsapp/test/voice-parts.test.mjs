// Where a note is cut and which stretches it falls into (lib/voice-parts.mjs), on made-up sound.
import test from "node:test";
import assert from "node:assert/strict";
import { samplesOf, wavOf, partsOf, stretchesOf, MAX_PARTS } from "../lib/voice-parts.mjs";
import { encodeWav } from "../lib/voice.mjs";

const RATE = 16_000;
// Talk with a hum under it; pauses: [[at, seconds], …].
function talk(seconds, pauses = []) {
  const out = new Int16Array(seconds * RATE);
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE;
    out[i] = Math.round((pauses.some(([at, long]) => t >= at && t < at + long) ? 60 : 6000) * Math.sin(i / 7));
  }
  return out;
}
const cuts = (samples, over) => partsOf(samples, over).slice(1).map((p) => p.from / RATE);
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.06, `${a} isn't ${b}`);

test("samplesOf and wavOf: a note's WAV and back; any other WAV isn't cut", () => {
  const wav = Buffer.from(encodeWav(new Float32Array([0, 0.5, -0.5, 1]), RATE));
  const samples = samplesOf(wav);
  assert.equal(samples.length, 4);
  assert.deepEqual(samplesOf(wavOf(samples)), samples);
  assert.equal(samplesOf(Buffer.from(encodeWav(new Float32Array(4), 48_000))), null, "another rate");
  assert.equal(samplesOf(Buffer.from("not a wav")), null);
  assert.equal(samplesOf(null), null);
});

test("partsOf: a short note is one part, a longer one is cut in its longest pauses, and nothing is lost", () => {
  assert.deepEqual(partsOf(talk(12)), [{ from: 0, to: 12 * RATE }]);
  assert.equal(partsOf(talk(13, [[7.7, 0.4]])).length, 2, "a short note may switch, too");
  assert.deepEqual(partsOf(new Int16Array(0)), [{ from: 0, to: 0 }]);
  // A breath at 7, the switch at 9: the longer pause wins.
  const [cut] = cuts(talk(20, [[7, 0.12], [9, 0.5], [11, 0.2]]));
  near(cut, 9.25);
  const parts = partsOf(talk(64, [[9, 0.4], [20, 0.4], [31, 0.4], [42, 0.4], [53, 0.4]]));
  assert.equal(parts.length, 6);
  assert.deepEqual([parts[0].from, parts.at(-1).to], [0, 64 * RATE]);
  for (let i = 1; i < parts.length; i++) assert.equal(parts[i].from, parts[i - 1].to);
});

test("partsOf: someone who never pauses is cut all the same, and a long note gets longer parts, not more", () => {
  const parts = partsOf(talk(40));
  assert.ok(parts.length > 2 && parts.every((p) => p.to - p.from >= 4 * RATE), "no crumbs");
  assert.ok(partsOf(talk(300)).length <= MAX_PARTS * 1.6);
  assert.ok(partsOf(talk(900)).length <= MAX_PARTS * 1.6);
});

test("stretchesOf: neighbours in one language are one stretch, a part nobody is sure of goes with its neighbour", () => {
  const parts = [0, 1, 2, 3].map((i) => ({ from: i * 10, to: i * 10 + 10 }));
  assert.deepEqual(stretchesOf(parts, ["en", "tr", "tr", "en"]), [{ language: "en", from: 0, to: 10 }, { language: "tr", from: 10, to: 30 }, { language: "en", from: 30, to: 40 }]);
  assert.deepEqual(stretchesOf(parts, [null, "en", null, "tr"]), [{ language: "en", from: 0, to: 30 }, { language: "tr", from: 30, to: 40 }]);
  assert.deepEqual(stretchesOf(parts, ["tr", "tr", null, "tr"]), [{ language: "tr", from: 0, to: 40 }]);
  assert.deepEqual(stretchesOf(parts, [null, null, null, null]), []);
});
