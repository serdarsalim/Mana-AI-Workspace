// What the sound of a talk gives away without a transcript and without AI: how fast he speaks, how often and how long he
// pauses, how much his voice moves. It runs on the device. The microphone turns itself up and down and cuts noise, so
// loudness as such means nothing: every threshold is set against this recording's own voice and its own silence.

export interface VoiceMeasures {
  /** From the first to the last speech. */
  seconds: number;
  /** Words a minute over that time: exact when the words were counted, otherwise judged from the syllables. */
  wpm: number;
  /** Silences inside the talk that last at least PAUSE, per minute. */
  pauses: number;
  /** How much the voice moves: the spread of its pitch in semitones, as a standard deviation. */
  melody: number;
  /** The longest of the pauses in seconds, 0 without one. */
  longest: number;
  /** The pauses, in seconds from the start of the recording. */
  marks: { from: number; to: number }[];
  /** For drawing, one value per `step` seconds: loudness 0 to 1 (0 where he isn't speaking), and pitch in semitones around
   * his own middle, null where there is no voice. */
  level: number[];
  pitch: (number | null)[];
  step: number;
}

/** What an audience would feel right now. wpm and melody are 0 while there is too little speech to tell. */
export interface RoomSense {
  /** False once a silence has lasted as long as a pause. */
  speaking: boolean;
  silentFor: number;
  /** Here a long silence counts as one second at most. It's felt as silence, not as slow speech. */
  wpm: number;
  melody: number;
}

const FRAME = .01, FINE = .005, STEP = .05;   // seconds: loudness and pitch, the beat of syllables, the drawing
const PAUSE = .35;                            // seconds: shorter silences are closed lips and the gaps between words
const SHORTEST = 3, SENSED = 1.5;             // seconds of talk below which a number a minute says nothing, afterwards and live

/** Sound in dB over the recording's quiet and under his voice. Faint sound counts only next to clear sound, as the start or end of a word. */
const CLEAR = { over: 8, under: 28 }, FAINT = { over: 4, under: 30 };
/** Sound without voice is part of a word when it's short and next to one: an s up to HISS seconds, a puff like t or f up to PUFF before the voice and
 * FADE after it, at most APART away from it. Longer or farther off it's a breath, a knock or noise, and a pause can run right through it. */
const HISS = .3, PUFF = .13, FADE = .2, APART = .1;
/** Pitch can drop below LOW at the end of a sentence. What is still this many dB under his voice, without treble, is his voice all the same. */
const STRONG = 18, TREBLE = 12;

/** A syllable is a peak in the band where vowels are loud and s, f, m and n are not: DIP dB over what lies on both sides, and at most WEAK dB under his strongest ones.
 * The loudness is smoothed over SMOOTH seconds at PACE syllables a second, and over more or less as he speaks slower or faster. */
const VOWELS: readonly Cut[] = [["above", 500], ["above", 500], ["below", 2000], ["below", 2000]], DIP = 1.5, WEAK = 25, SMOOTH = .016, PACE = 4;
/** Words for each syllable heard. Everyday spoken English has about 1.35 syllables a word, and one in twenty isn't heard apart from its neighbour.
 * A talk full of long words reads up to a third too fast: nothing in the sound tells one long word from three short ones. */
const WORDS = .79;

const LOW = 70, HIGH = 400;                   // Hz: wider than this, a vowel's overtones start to pass for the voice
const MOVES = 18;                             // dB under his voice: pitch in weaker sound is mostly room and noise

const dB = (power: number): number => 10 * Math.log10(power + 1e-20);
const round = (v: number, to: number): number => Math.round(v * to) / to;

function quantile(values: ArrayLike<number>, share: number): number {
  const s = Float64Array.from(values).sort(), at = (s.length - 1) * share, i = Math.floor(at);
  return s.length ? s[i]! + ((s[i + 1] ?? s[i]!) - s[i]!) * (at - i) : 0;
}

/** Every q-th sample, after taking out what the lower rate can't hold. */
function thin(x: Float32Array, q: number): Float32Array {
  if (q < 2) return x;
  const half = 6 * q, taps = new Float64Array(half + 1), last = x.length - 1, out = new Float32Array(Math.floor(x.length / q));
  let sum = 0;
  for (let i = 0; i <= half; i++) {
    const t = Math.PI * .9 * i / q;
    taps[i] = (i ? Math.sin(t) / t : 1) * (.54 + .46 * Math.cos(Math.PI * i / half));
    sum += taps[i]! * (i ? 2 : 1);
  }
  for (let i = 0; i <= half; i++) taps[i]! /= sum;
  for (let k = 0; k < out.length; k++) {
    const c = k * q;
    let s = x[c]! * taps[0]!;
    if (c >= half && c + half <= last) for (let i = 1; i <= half; i++) s += taps[i]! * (x[c - i]! + x[c + i]!);
    else for (let i = 1; i <= half; i++) s += taps[i]! * (x[Math.max(0, c - i)]! + x[Math.min(last, c + i)]!);
    out[k] = s;
  }
  return out;
}

type Cut = readonly ["above" | "below", number];
/** A second-order filter that keeps its state, so a long talk can go through in pieces and needs no copy of itself. */
function filter([side, hz]: Cut, rate: number): (piece: Float64Array, n: number) => void {
  const w = 2 * Math.PI * hz / rate, c = Math.cos(w), alpha = Math.sin(w) / Math.SQRT2, a0 = 1 + alpha;
  const b1 = (side === "below" ? 1 - c : -1 - c) / a0, b0 = Math.abs(b1) / 2, a1 = -2 * c / a0, a2 = (1 - alpha) / a0;
  let x1 = NaN, x2 = 0, y1 = 0, y2 = 0;
  return (piece, n) => {
    // A microphone can sit off zero; starting there keeps the first sample from sounding like a knock.
    if (Number.isNaN(x1)) { x1 = x2 = piece[0]!; y1 = y2 = side === "below" ? x1 : 0; }
    let p1 = x1, p2 = x2, q1 = y1, q2 = y2;
    for (let i = 0; i < n; i++) {
      const v = piece[i]!, y = b0 * (v + p2) + b1 * p1 - a1 * q1 - a2 * q2;
      p2 = p1; p1 = v; q2 = q1; q1 = y; piece[i] = y;
    }
    x1 = p1; x2 = p2; y1 = q1; y2 = q2;
  };
}

/** The power of one band every `every` seconds. */
function power(x: Float32Array, rate: number, band: readonly Cut[], every: number): Float64Array {
  const out = new Float64Array(Math.floor(x.length / rate / every)), filters = band.map((c) => filter(c, rate)), piece = new Float64Array(Math.ceil(every * rate) + 1);
  for (let k = 0; k < out.length; k++) {
    const from = Math.round(k * every * rate), size = Math.round((k + 1) * every * rate) - from;
    for (let i = 0; i < size; i++) piece[i] = x[from + i]!;
    for (const f of filters) f(piece, size);
    let s = 0;
    for (let i = 0; i < size; i++) s += piece[i]! * piece[i]!;
    out[k] = s / size;
  }
  return out;
}

/** Loudness in dB, smoothed by a bell `blur` values wide to each side. */
function loudness(p: Float64Array, blur: number): Float64Array {
  const reach = Math.ceil(blur * 3), bell = Float64Array.from({ length: reach + 1 }, (_, i) => Math.exp(-.5 * (i / blur) ** 2)), out = new Float64Array(p.length);
  for (let k = 0; k < p.length; k++) {
    let s = p[k]!, w = 1;
    for (let i = 1; i <= reach; i++) { if (k >= i) { s += p[k - i]! * bell[i]!; w += bell[i]!; } if (k + i < p.length) { s += p[k + i]! * bell[i]!; w += bell[i]!; } }
    out[k] = dB(s / w);
  }
  return out;
}

/** His pitch in Hz every FRAME, 0 where there is no voice. Each frame offers the few lags at which the sound repeats itself, and
 * the path that jumps least through all of them wins. That keeps single frames from landing an octave off. */
function track(low: Float32Array, rate: number, frames: number): Float64Array {
  const x = Float64Array.from(low);
  for (const c of [["below", 900], ["above", 60]] as const) filter(c, rate)(x, x.length);
  const CHOICES = 4, VOICED = .45, SWITCH = .14, JUMP = .35, SHORT = .02;   // SHORT: twice the lag repeats just as well, so the shorter one gets a start
  const win = Math.round(.03 * rate), min = Math.floor(rate / HIGH), max = Math.ceil(rate / LOW);
  const sum = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) sum[i + 1] = sum[i]! + x[i]! * x[i]!;
  const start = (t: number): number => Math.round((t + .5) * FRAME * rate) - (win >> 1);
  let loudest = 0;
  for (let t = 0; t < frames; t++) { const a = Math.max(0, start(t)); loudest = Math.max(loudest, sum[Math.min(x.length, a + win)]! - sum[a]!); }
  const least = loudest * 1e-6, hz = new Float64Array(frames * CHOICES), fit = new Float64Array(frames * CHOICES), many = new Uint8Array(frames), best = new Float64Array(frames), r = new Float64Array(max + 2);
  for (let t = 0; t < frames; t++) {
    const mid = start(t);
    if (mid < 0 || mid + win > x.length || sum[mid + win]! - sum[mid]! <= least) continue;
    for (let k = min - 1; k <= max + 1; k++) {
      const a = mid - (k >> 1), b = a + k;
      if (a < 0 || b + win > x.length) { r[k] = 0; continue; }
      let s = 0;
      for (let i = 0; i < win; i++) s += x[a + i]! * x[b + i]!;
      r[k] = s / Math.sqrt((sum[a + win]! - sum[a]! + least) * (sum[b + win]! - sum[b]! + least));
    }
    let n = 0;
    for (let k = min; k <= max; k++) {
      const y = r[k]!, before = r[k - 1]!, after = r[k + 1]!;
      if (y < .25 || y < before || y <= after) continue;
      const off = .5 * (before - after) / (before - 2 * y + after), top = y - .25 * (before - after) * off, f = rate / (k + off);
      if (f < LOW || f > HIGH) continue;
      if (top > best[t]!) best[t] = top;
      const score = top - SHORT * Math.log2(HIGH / f);
      let at = n;
      if (n < CHOICES) n++;
      else { at = 0; for (let j = 1; j < CHOICES; j++) if (fit[t * CHOICES + j]! < fit[t * CHOICES + at]!) at = j; if (fit[t * CHOICES + at]! >= score) continue; }
      hz[t * CHOICES + at] = f; fit[t * CHOICES + at] = score;
    }
    many[t] = n;
  }
  // State 0 is no voice, state j the j-th choice.
  const S = CHOICES + 1, came = new Uint8Array(frames * S);
  let cost = new Float64Array(S), next = new Float64Array(S);
  for (let t = 0; t < frames; t++) {
    const before = t ? many[t - 1]! : 0;
    for (let s = 0; s <= many[t]!; s++) {
      let least = Infinity, from = 0;
      for (let p = 0; p <= before; p++) {
        const change = !s && !p ? 0 : !s || !p ? SWITCH : JUMP * Math.abs(Math.log2(hz[t * CHOICES + s - 1]! / hz[(t - 1) * CHOICES + p - 1]!));
        if (cost[p]! + change < least) { least = cost[p]! + change; from = p; }
      }
      next[s] = least + (s ? VOICED - fit[t * CHOICES + s - 1]! : Math.max(0, best[t]! - VOICED));
      came[t * S + s] = from;
    }
    [cost, next] = [next, cost];
  }
  const out = new Float64Array(frames);
  let s = 0;
  for (let p = 1; p <= (many[frames - 1] ?? 0); p++) if (cost[p]! < cost[s]!) s = p;
  for (let t = frames - 1; t >= 0; t--) { out[t] = s ? hz[t * CHOICES + s - 1]! : 0; s = came[t * S + s]!; }
  return out;
}

/** Speech without a pause in it. In frames, `b` past the end; va and vb are where the voice in it starts and ends. */
interface Phrase { a: number; b: number; va: number; vb: number }
interface Heard { pitch: Float64Array; loud: Float64Array; voice: number; faint: number; said: Phrase[]; syllables: number }

/** Finds the speech in a recording. Null when there is none. */
function hear(samples: Float32Array, rate: number): Heard | null {
  // About 16, 8 and 4 kHz, whatever the microphone gave.
  const q1 = Math.max(1, Math.floor(rate / 15_900)), r1 = rate / q1, full = thin(samples, q1);
  const q2 = Math.max(1, Math.floor(r1 / 7_900)), r2 = r1 / q2, half = thin(full, q2);
  const q3 = Math.max(1, Math.floor(r2 / 3_900)), r3 = r2 / q3, low = thin(half, q3);
  const frames = Math.floor(low.length / r3 / FRAME);
  if (frames < 20) return null;
  const pitch = track(low, r3, frames), loud = loudness(power(half, r2, [["above", 150]], FRAME), 1);
  const voiced = loud.filter((_, t) => pitch[t]! > 0);
  if (voiced.length < 10) return null;
  // His voice is what repeats and is loud. A hum repeats too, so only the loud part of it counts.
  const peak = quantile(voiced, .95), voice = quantile(voiced.filter((v) => v > peak - 20), .75), quiet = quantile(loud, .05);
  if (voice - quiet < 6) return null;
  const clear = Math.min(voice - 10, Math.max(quiet + CLEAR.over, voice - CLEAR.under)), faint = Math.min(clear, Math.max(quiet + FAINT.over, voice - FAINT.under));
  // An s or an f lies above the other sounds. Without it the end of "yes" would pass for silence.
  const hiss = r1 > 14_000 ? loudness(power(full, r1, [["above", 4500], ["above", 4500]], FRAME), 1) : null, hush = hiss ? quantile(hiss, .05) + 1 : 0;
  const hissClear = Math.max(hush + CLEAR.over, voice - CLEAR.under), hissFaint = Math.max(hush + FAINT.over, voice - FAINT.under);
  const sound = (t: number): 0 | 1 | 2 => loud[t]! > clear || (hiss && hiss[t]! > hissClear) ? 2 : loud[t]! > faint || (hiss && hiss[t]! > hissFaint) ? 1 : 0;

  const sings = (t: number): boolean => pitch[t]! > 0 || (loud[t]! > voice - STRONG && !(hiss && hiss[t]! > loud[t]! - TREBLE));

  const said: Phrase[] = [], pause = PAUSE / FRAME, apart = APART / FRAME, most = (HISS + APART) / FRAME;
  const ofWord = (length: number, sharp: number, puff: number): boolean => length * FRAME <= (!hiss || sharp * 2 >= length ? HISS : puff);
  let onset: { a: number; b: number } | null = null, sung = 0;
  for (let t = 0; t < frames; t++) {
    let b = t, sure = false, va = -1, vb = -1, v = 0, sharp = 0, before = 0;
    for (; b < frames; b++) {
      const s = sound(b);
      if (!s) break;
      if (s === 2) sure = true;
      if (hiss && hiss[b]! > hissClear) sharp++;
      if (loud[b]! > clear && sings(b)) { if (va < 0) { va = b; before = sharp; } vb = b + 1; sharp = 0; if (pitch[b]) v++; }
    }
    const a = t, last = said.at(-1);
    t = b;
    if (!sure) continue;
    if (v * FRAME >= .05) {
      const from = onset && a - onset.b <= apart && va - onset.a <= most ? onset.a : ofWord(va - a, before, PUFF) ? a : va, to = ofWord(b - vb, sharp, FADE) ? b : vb;
      if (last && from - last.b < pause) { last.b = to; last.vb = vb; } else said.push({ a: from, b: to, va, vb });
      sung += v; onset = null;
    } else if (last && a - last.b <= apart && b - last.vb <= most && ofWord(b - a, sharp + before, FADE)) last.b = b;
    else onset = ofWord(b - a, sharp + before, PUFF) ? { a, b } : null;
  }
  const talking = said.reduce((n, s) => n + s.b - s.a, 0);
  // Speech is voice for about half of its time. Knocks, keys and rumble are not.
  if (!said.length || sung < talking * .2) return null;

  // The first count tells his pace, the next ones smooth to suit it: else a slow vowel counts twice and quick syllables run together.
  const vowels = power(half, r2, VOWELS, FINE), per = FRAME / FINE;
  let syllables = 0;
  for (let pass = 0, blur = SMOOTH; pass < 3; pass++) {
    const beat = loudness(vowels, blur / FINE), inside = said.flatMap((s) => [...beat.subarray(s.a * per, s.b * per)]), least = quantile(inside, .9) - WEAK;
    syllables = 0;
    for (const s of said) {
      let up = true, edge = -Infinity, at = 0;
      for (let i = s.a * per, end = Math.min(beat.length, s.b * per); i <= end; i++) {
        const v = i < end ? beat[i]! : -Infinity;
        if (up ? v > edge : v < edge) { edge = v; at = i; }
        else if (Math.abs(v - edge) >= DIP) {
          const t = Math.floor(at / per);
          if (up && edge > least && (pitch[t] || pitch[t - 1] || pitch[t + 1])) syllables++;
          up = !up; edge = v; at = i;
        }
      }
    }
    blur = Math.max(.01, Math.min(.032, SMOOTH * PACE * talking * FRAME / Math.max(1, syllables)));
  }
  return { pitch, loud, voice, faint, said, syllables };
}

/** The pitch of the frames that carry the voice, in semitones around its middle. Null elsewhere. */
function tune(h: Heard): (number | null)[] {
  const out: (number | null)[] = new Array<null>(h.pitch.length).fill(null), all: number[] = [];
  for (const s of h.said) for (let t = s.va; t < s.vb; t++) if (h.pitch[t] && h.loud[t]! > h.voice - MOVES) all.push(out[t] = 12 * Math.log2(h.pitch[t]!));
  const middle = quantile(all, .5);
  return out.map((v) => v === null ? null : v - middle);
}

/** The middle four fifths of a bell curve span 2.563 standard deviations. A few frames an octave off lie outside of them. */
function spread(semitones: readonly (number | null)[]): number {
  const v = semitones.filter((s) => s !== null);
  return v.length < 30 ? 0 : (quantile(v, .9) - quantile(v, .1)) / 2.563;
}

/** Null when the recording is too short or has no speech in it. */
export function measureVoice(samples: Float32Array, rate: number, words?: number): VoiceMeasures | null {
  const h = hear(samples, rate);
  if (!h) return null;
  const { said, loud } = h, seconds = round((said.at(-1)!.b - said[0]!.a) * FRAME, 100);
  if (seconds < SHORTEST || h.syllables < 5) return null;
  const marks = said.slice(1).map((s, i) => ({ from: round(said[i]!.b * FRAME, 100), to: round(s.a * FRAME, 100) })), semitones = tune(h);
  const level: number[] = [], pitch: (number | null)[] = [], per = Math.round(STEP / FRAME), top = quantile(loud, .99), talk = new Uint8Array(h.pitch.length);
  for (const s of said) talk.fill(1, s.a, s.b);
  for (let t = 0; t + per <= talk.length; t += per) {
    let most = h.faint;
    for (let i = t; i < t + per; i++) if (talk[i]) most = Math.max(most, loud[i]!);
    level.push(round(Math.min(1, (most - h.faint) / (top - h.faint)), 100));
    const here = semitones.slice(t, t + per).filter((s) => s !== null);
    pitch.push(here.length > 1 ? round(quantile(here, .5), 100) : null);
  }
  return {
    seconds, wpm: (words || h.syllables * WORDS) / seconds * 60, pauses: marks.length / seconds * 60, melody: spread(semitones),
    longest: marks.reduce((n, m) => Math.max(n, round(m.to - m.from, 100)), 0), marks, level, pitch, step: STEP,
  };
}

/** Meant for the last 6 to 10 seconds, once a second while he speaks. */
export function senseRoom(samples: Float32Array, rate: number): RoomSense {
  const all = samples.length / rate, h = hear(samples, rate);
  if (!h) return { speaking: false, silentFor: all, wpm: 0, melody: 0 };
  const silentFor = Math.max(0, all - h.said.at(-1)!.b * FRAME);
  const felt = h.said.reduce((n, s, i) => n + (s.b - s.a) * FRAME + (i ? Math.min(1, (s.a - h.said[i - 1]!.b) * FRAME) : 0), 0);
  const enough = felt >= SENSED && h.syllables > 3;
  return { speaking: silentFor < PAUSE, silentFor, wpm: enough ? h.syllables * WORDS / felt * 60 : 0, melody: enough ? spread(tune(h)) : 0 };
}
