/** Speech made in code, with a pace, a tune and pauses that are known exactly. How close the numbers come to real voices was measured apart from this.
 * Run: npx unrun client/src/components/learn/voice-measure.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";
import { VOICE } from "../../../../src/learn-path";
import { measureVoice, senseRoom } from "./voice-measure";

const RATE = 16_000;

/** The same noise every run. */
function dice(seed: number): () => number {
  let s = seed;
  return () => { s = (s * 48_271) % 2_147_483_647; return s / 2_147_483_647 * 2 - 1; };
}

interface Talk { beats?: number; pace?: number; move?: number; gaps?: Record<number, number>; lead?: number; tail?: number; rate?: number }
/** `beats` syllables, `pace` a second. The pitch swings `move` semitones to each side of 120 Hz. `gaps` are the seconds of silence after a syllable. */
function talk({ beats = 60, pace = 4, move = 4, gaps = {}, lead = .5, tail = .5, rate = RATE }: Talk = {}): { x: Float32Array; from: number; to: number; pauses: { from: number; to: number }[] } {
  const one = 1 / pace, starts: number[] = [], pauses: { from: number; to: number }[] = [];
  let at = lead;
  for (let i = 0; i < beats; i++) {
    starts.push(at); at += one;
    if (gaps[i]) { pauses.push({ from: at, to: at + gaps[i]! }); at += gaps[i]!; }
  }
  const x = new Float32Array(Math.round((at + tail) * rate)), hiss = dice(7);
  let phase = 0;
  for (let i = 0, k = 0; i < x.length; i++) {
    const t = i / rate, hz = 120 * 2 ** (move * Math.sin(2 * Math.PI * t / 2.3) / 12);
    phase += 2 * Math.PI * hz / rate;
    while (k + 1 < beats && t >= starts[k + 1]!) k++;
    const into = (t - starts[k]!) / one;
    x[i] = hiss() * 2e-4;
    if (into < 0 || into >= 1) continue;
    let v = 0;
    for (let h = 1; h * hz < 3500; h++) v += Math.sin(h * phase) / (1 + (h * hz / 900) ** 2);
    x[i]! += v * .08 * (.06 + .94 * Math.sin(Math.PI * into) ** 2);
  }
  return { x, from: lead, to: at, pauses };
}

function noisy(x: Float32Array, down: number): Float32Array {
  const r = dice(3), rms = (y: Float32Array): number => Math.sqrt(y.reduce((s, v) => s + v * v, 0) / y.length), n = x.map(() => r()), g = rms(x) * 10 ** (-down / 20) / rms(n);
  return x.map((v, i) => v + n[i]! * g);
}
const near = (a: number, b: number, by: number, what: string): void => assert.ok(Math.abs(a - b) <= by, `${what}: ${a.toFixed(3)} should be within ${by} of ${b.toFixed(3)}`);

const GAPS = { 7: .5, 15: 1.2, 27: .8, 39: 2.1, 50: .6 };

test("words a minute follow the syllables, slow or fast", () => {
  const each = [2.5, 3, 4, 5, 6].map((pace) => measureVoice(talk({ pace, beats: 80 }).x, RATE)!.wpm / (pace * 60));
  for (const words of each) near(words, .79, .04, "words for each syllable");
});

test("words a minute are exact when the words were counted", () => {
  const { x, from, to } = talk({ gaps: GAPS }), m = measureVoice(x, RATE, 48)!;
  near(m.seconds, to - from, .1, "seconds from the first to the last speech");
  assert.equal(m.wpm, 48 / m.seconds * 60);
  assert.equal(measureVoice(x, RATE, 0)!.wpm, measureVoice(x, RATE)!.wpm, "no transcript is no reason for 0 words a minute");
});

test("every pause is found where it is, and nothing else", () => {
  const { x, pauses } = talk({ gaps: { ...GAPS, 21: .2, 33: .22 }, lead: 2, tail: 3 }), m = measureVoice(x, RATE)!;
  assert.equal(m.marks.length, 5, "gaps of a fifth of a second and the silence around the talk are no pauses");
  const long = pauses.filter((p) => p.to - p.from > .35);
  m.marks.forEach((p, i) => { near(p.from, long[i]!.from, .06, "start"); near(p.to, long[i]!.to, .06, "end"); });
  near(m.longest, 2.1, .08, "the longest");
  near(m.pauses, 5 / m.seconds * 60, 1e-9, "pauses a minute");
  assert.equal(measureVoice(talk().x, RATE)!.longest, 0);
});

test("a breath doesn't end a pause", () => {
  const { x, pauses } = talk({ gaps: GAPS }), r = dice(5), p = pauses[3]!, from = p.from + .9, long = .4;
  for (let i = Math.round(from * RATE); i < (from + long) * RATE; i++) x[i]! += r() * .02 * Math.sin(Math.PI * (i / RATE - from) / long);
  const m = measureVoice(x, RATE)!;
  assert.equal(m.marks.length, 5);
  near(m.longest, 2.1, .08, "the longest");
  assert.ok(m.level.slice(Math.ceil(from / m.step), Math.floor((from + long) / m.step)).every((v) => v === 0), "and isn't drawn as speech");
});

test("melody grows with the swing of the pitch, and a monotone has none", () => {
  // A sine spends four fifths of its time within .951 of its swing.
  for (const move of [0, 1, 2, 4, 6, 8]) near(measureVoice(talk({ move }).x, RATE)!.melody, move * 2 * .951 / 2.563, .1 + move * .06, `a swing of ${move}`);
  assert.ok(measureVoice(talk({ move: 0 }).x, RATE)!.melody < VOICE.melody.edge[0]);
});

test("noise, loudness and sample rate hardly change the numbers", () => {
  const { x } = talk({ gaps: GAPS }), clean = measureVoice(x, RATE)!;
  const others = { "noise 20 dB down": measureVoice(noisy(x, 20), RATE)!, "four times as loud": measureVoice(x.map((v) => v * 4), RATE)!, "a quarter as loud": measureVoice(x.map((v) => v / 4), RATE)!, "48 kHz": measureVoice(talk({ gaps: GAPS, rate: 48_000 }).x, 48_000)!, "44.1 kHz": measureVoice(talk({ gaps: GAPS, rate: 44_100 }).x, 44_100)! };
  for (const [what, m] of Object.entries(others)) {
    assert.equal(m.marks.length, clean.marks.length, what);
    near(m.melody, clean.melody, .15, `melody, ${what}`);
    near(m.wpm / clean.wpm, 1, .05, `words a minute, ${what}`);
  }
});

test("a take without speech, or with too little of it, has no numbers", () => {
  const seconds = 12, make = (f: (t: number) => number): Float32Array => Float32Array.from({ length: seconds * RATE }, (_, i) => f(i / RATE)), r = dice(11);
  let low = 0;
  const empty = {
    nothing: new Float32Array(0), silence: make(() => 0), noise: make(() => r() * .05), rumble: make(() => low = .998 * low + r() * .005), hum: make((t) => .02 * Math.sin(2 * Math.PI * 100 * t) + r() * 1e-3), tone: make((t) => .1 * Math.sin(2 * Math.PI * 200 * t)),
    "one word": talk({ beats: 2 }).x, "two seconds": talk({ beats: 8 }).x,
  };
  for (const [what, x] of Object.entries(empty)) assert.equal(measureVoice(x, RATE), null, what);
  for (const what of ["nothing", "silence", "noise", "rumble", "hum", "tone"] as const) {
    const s = senseRoom(empty[what], RATE);
    assert.deepEqual([s.speaking, s.silentFor, s.wpm, s.melody], [false, empty[what].length / RATE, 0, 0], what);
  }
});

test("the drawing is quiet in the pauses and lies around his own middle", () => {
  const { x, pauses } = talk({ gaps: GAPS }), m = measureVoice(x, RATE)!;
  assert.equal(m.level.length, m.pitch.length);
  near(m.level.length * m.step, x.length / RATE, m.step, "as long as the recording");
  assert.ok(m.level.every((v) => v >= 0 && v <= 1) && m.level.some((v) => v > .9));
  for (const p of pauses) for (let i = Math.ceil((p.from + .1) / m.step); (i + 1) * m.step < p.to - .1; i++) assert.deepEqual([m.level[i], m.pitch[i]], [0, null], `in the pause at ${(i * m.step).toFixed(2)} s`);
  const sung = m.pitch.filter((v) => v !== null).sort((a, b) => a - b);
  near(sung[sung.length >> 1]!, 0, .5, "the middle");
});

test("a lively talk lands in the good ranges, a rushed monotone outside of them", () => {
  const inside = (v: number, [from, to]: readonly [number, number]): boolean => v >= from && v <= to;
  const good = measureVoice(talk({ move: 5, gaps: { 11: .6, 30: .9, 47: .5 } }).x, RATE)!, bad = measureVoice(talk({ pace: 6.5, move: .5, beats: 90 }).x, RATE)!;
  for (const [k, v] of [["wpm", good.wpm], ["pauses", good.pauses], ["melody", good.melody]] as const) assert.ok(inside(v, VOICE[k].good), `${k} ${v}`);
  for (const [k, v] of [["wpm", bad.wpm], ["pauses", bad.pauses], ["melody", bad.melody]] as const) assert.ok(!inside(v, VOICE[k].good), `${k} ${v}`);
});

test("the room hears him speak, stop and start", () => {
  const { x } = talk({ beats: 40, gaps: { 19: 3 }, tail: 0 }), until = (t: number) => senseRoom(x.slice(Math.max(0, Math.round((t - 8) * RATE)), Math.round(t * RATE)), RATE);
  const speaking = until(5.4), silent = until(7.5), again = until(12);
  assert.deepEqual([speaking.speaking, silent.speaking, again.speaking], [true, false, true]);
  near(silent.silentFor, 2, .1, "silent for");
  const whole = measureVoice(talk({ beats: 40 }).x, RATE)!;
  near(speaking.wpm / whole.wpm, 1, .1, "his pace now");
  near(speaking.melody, whole.melody, .5, "his melody now");
  const first = until(1);
  assert.deepEqual([first.speaking, first.wpm, first.melody], [true, 0, 0], "half a second tells nothing yet");
});
