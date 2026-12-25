// A voice note that goes from one language to another. Whisper writes a whole recording out in one language, and turns
// what was said in the other into nonsense, or leaves it out. So a note is looked at in parts (partsOf), the small model
// tells each part's language, and each stretch in one language is written out on its own (stretchesOf, lib/voice.mjs).
//
// Pure: samples in, samples out. test/voice-parts.test.mjs.

const RATE = 16_000; // what the page hands out (lib/voice.mjs encodeWav): 16 kHz, one channel, 16 bits
const FRAME = RATE / 50; // 20 ms
// A part is 6 to 12 seconds: one look costs about 3 seconds on the Pro however short its part is, and under 5 seconds the
// small model starts to guess. In a longer note the parts are longer, so no note takes many more than MAX_PARTS looks.
export const PART_SECONDS = { min: 6, max: 12 };
export const MAX_PARTS = 10;

/** The samples of a WAV as encodeWav writes it, or null for any other (it's then transcribed whole). */
export function samplesOf(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") return null;
  let plain = false;
  for (let p = 12; p + 8 <= buf.length;) {
    const id = buf.toString("latin1", p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    if (id === "fmt ") plain = p + 24 <= buf.length && buf.readUInt16LE(p + 8) === 1 && buf.readUInt16LE(p + 10) === 1 && buf.readUInt32LE(p + 12) === RATE && buf.readUInt16LE(p + 22) === 16;
    if (id === "data") {
      const n = Math.floor(Math.min(size, buf.length - p - 8) / 2);
      if (!plain) return null;
      const out = new Int16Array(n);
      for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(p + 8 + i * 2);
      return out;
    }
    p += 8 + size + (size & 1);
  }
  return null;
}

/** Samples as such a WAV. */
export function wavOf(samples) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0, "latin1");
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write("WAVEfmt ", 8, "latin1");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "latin1");
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2);
  return buf;
}

// How loud each 20 ms is.
function loudness(samples) {
  const out = [];
  for (let i = 0; i + FRAME <= samples.length; i += FRAME) {
    let sum = 0;
    for (let j = i; j < i + FRAME; j++) sum += samples[j] * samples[j];
    out.push(Math.sqrt(sum / FRAME));
  }
  return out;
}

/** Where the note is cut: [{ from, to }] in samples, end to end, each cut in the middle of the longest pause within reach
 *  (people pause longest where they start on something else), or at the quietest moment when nobody pauses. */
export function partsOf(samples, { min = PART_SECONDS.min, max = PART_SECONDS.max, most = MAX_PARTS } = {}) {
  const loud = loudness(samples);
  const perSecond = RATE / FRAME;
  const longer = Math.max(1, samples.length / RATE / (((min + max) / 2) * most));
  const lo = Math.round(min * longer * perSecond);
  const hi = Math.round(max * longer * perSecond);
  const sorted = [...loud].sort((a, b) => a - b);
  const at = (q) => sorted[Math.floor(q * (sorted.length - 1))] ?? 0;
  const quiet = at(0.1) + (at(0.9) - at(0.1)) * 0.15; // the room's own noise, and a little over it
  const cuts = [0];
  while (loud.length - cuts.at(-1) > hi) {
    const first = cuts.at(-1) + lo;
    const last = Math.min(cuts.at(-1) + hi, loud.length - Math.round(lo * 0.7)); // no crumb at the end
    let best = { frames: 0, cut: first };
    let lowest = first;
    let run = 0;
    for (let i = first; i <= last; i++) {
      if (loud[i] < loud[lowest]) lowest = i;
      run = loud[i] <= quiet ? run + 1 : 0;
      if (run > best.frames) best = { frames: run, cut: i - Math.floor(run / 2) };
    }
    cuts.push(best.frames ? best.cut : lowest);
  }
  return cuts.map((c, i) => ({ from: c * FRAME, to: i + 1 < cuts.length ? cuts[i + 1] * FRAME : samples.length }));
}

/** The note's stretches, each in one language: [{ language, from, to }]. languages: each part's, null where the small model
 *  wasn't sure; such a part goes with the one before it, or after it at the start. None sure → []. */
export function stretchesOf(parts, languages) {
  const first = languages.find(Boolean);
  if (!first) return [];
  const out = [];
  for (const [i, part] of parts.entries()) {
    const language = languages[i] || out.at(-1)?.language || first;
    if (out.at(-1)?.language === language) out.at(-1).to = part.to;
    else out.push({ language, from: part.from, to: part.to });
  }
  return out;
}
