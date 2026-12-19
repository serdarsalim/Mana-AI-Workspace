// Dictation for the bubble. The mic records one take, which is encoded as the
// 16 kHz mono WAV that Mana's whisper.cpp relay wants (POST /api/voice/stt,
// the endpoint the cockpit's voice mode already uses), and the transcript
// is sent directly, with the words available only on request. It stays on the
// Pro: nothing goes to an outside service.
//
// The pure parts (resampling, WAV, the shortcut) are tested without a browser.

/** whisper.cpp wants 16 kHz mono. */
export const STT_RATE = 16_000;
/** A take whose loudest sample stays under this is silence. No working mic is that quiet,
 * whisper writes "you" for it, and it still writes down speech peaking at three times this. */
export const SILENCE_PEAK = 0.001;
/** A take stops itself here: 30 s of WAV is about 1 MB, a few seconds' upload from Malaysia. */
export const MAX_TAKE_MS = 30_000;
/** Longer than a conversational breath. Never end a take before speech starts. */
export const SPEECH_PAUSE_MS = 1600;

/** Energy VAD, using the cockpit voice controller's start/stop thresholds.
 * Short sounds cannot arm it; pauses within a sentence reset on resumed speech. */
export class SpeechPause {
  private voicedMs = 0;
  private quietMs = 0;
  private done = false;
  feed(rms: number, ms: number): boolean {
    if (this.done) return false;
    if (rms >= (this.voicedMs ? 0.010 : 0.018)) {
      this.voicedMs += ms;
      this.quietMs = 0;
    } else {
      this.quietMs += ms;
      if (this.voicedMs < 300 && this.quietMs >= 300) this.voicedMs = 0;
    }
    if (this.voicedMs >= 300 && this.quietMs >= SPEECH_PAUSE_MS) return this.done = true;
    return false;
  }
}
/** The default shortcut: ⌘D on his Mac. Settings can change it. */
export const DEFAULT_SHORTCUT = "Meta+D";
/** Where Settings keeps the shortcut. */
export const SHORTCUT_SETTING = "companion.dictate_shortcut";
/** On a desktop, ⌘J opens the bubble from anywhere (⌘K, ⌘N and ⌘S are the cockpit's own). Settings can change it. */
export const DEFAULT_OPEN_SHORTCUT = "Meta+J";
export const OPEN_SHORTCUT_SETTING = "companion.open_shortcut";

/** Brings a take to the target rate: each window averaged going down (enough for speech),
 * a line between neighbours going up (a headset can run below 16 kHz). */
export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples;
  const ratio = from / to;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    if (from > to) {
      const a = Math.floor(i * ratio), b = Math.min(samples.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = a; j < b; j++) sum += samples[j]!;
      out[i] = b > a ? sum / (b - a) : 0;
    } else {
      const at = i * ratio, lo = Math.floor(at), hi = Math.min(lo + 1, samples.length - 1);
      out[i] = samples[lo]! + (samples[hi]! - samples[lo]!) * (at - lo);
    }
  }
  return out;
}

/** Whether a take is silence: nothing in it strays SILENCE_PEAK from its average (a mic can sit off zero). */
export function isSilent(samples: Float32Array): boolean {
  let mean = 0;
  for (let i = 0; i < samples.length; i++) mean += samples[i]!;
  mean /= samples.length || 1;
  for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]! - mean) >= SILENCE_PEAK) return false;
  return true;
}

/** A mic that exists only in software (Zoom's, Teams'): it carries sound inside its own app and silence everywhere else.
 * Chrome marks them "(Virtual)"; Safari doesn't, so the usual ones are named too. */
export function isVirtualMic(label: string): boolean {
  return /\(virtual\)|zoomaudiodevice|teams audio/i.test(label);
}

/** The real mic to use instead of a virtual one: the built-in one if there is one, else the first real one. */
export function pickRealMic(devices: ReadonlyArray<{ deviceId: string; kind: string; label: string }>): string | null {
  const real = devices.filter(d => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications" && d.label && !isVirtualMic(d.label));
  return (real.find(d => /built-in/i.test(d.label)) ?? real[0])?.deviceId ?? null;
}

/** What the bubble says for a silent take. Naming the mic shows him when it's the wrong one. */
export function silenceNote(mic: string): string {
  return `I heard only silence from ${mic ? `“${mic}”` : "the mic"}. Is it muted, or the wrong mic?`;
}

/** 16-bit PCM, mono. */
export function encodeWav(samples: Float32Array, rate: number): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const ascii = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ascii(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); ascii(8, "WAVE");
  ascii(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ascii(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

/** 8-bit mu-law, mono: half the bytes of 16-bit PCM, which whisper.cpp reads the same.
 * For takes sent from far away (recite to find), where the upload is the wait. */
export function encodeMuLawWav(samples: Float32Array, rate: number): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(46 + samples.length + (samples.length & 1));
  const v = new DataView(buf);
  const ascii = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ascii(0, "RIFF"); v.setUint32(4, buf.byteLength - 8, true); ascii(8, "WAVE");
  // A non-PCM fmt chunk is 18 bytes: the 16 of PCM and an empty extension.
  ascii(12, "fmt "); v.setUint32(16, 18, true); v.setUint16(20, 7, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); v.setUint16(36, 0, true);
  ascii(38, "data"); v.setUint32(42, samples.length, true);
  for (let i = 0; i < samples.length; i++) v.setUint8(46 + i, muLaw(samples[i]!));
  return new Uint8Array(buf);
}

/** G.711 mu-law: one byte a sample, finer near silence where speech lives. */
export function muLaw(sample: number): number {
  let x = Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
  const sign = x < 0 ? 0x80 : 0;
  if (x < 0) x = -x;
  x = Math.min(x, 32635) + 0x84;
  let exponent = 7;
  for (let mask = 0x4000; (x & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (x >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

/** whisper.cpp marks silence and noise in brackets ("[BLANK_AUDIO]"); they aren't his words. */
export function cleanTranscript(text: string): string {
  return text.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
}

export interface Shortcut { meta: boolean; ctrl: boolean; alt: boolean; shift: boolean; key: string }

/** "Meta+D" → its parts. Null without a Meta, Ctrl or Alt: a bare key would eat his typing. */
export function parseShortcut(s: string | null | undefined): Shortcut | null {
  const parts = (s ?? "").split("+").map(p => p.trim()).filter(Boolean);
  const key = parts.pop();
  if (!key) return null;
  const mods = new Set(parts.map(p => p.toLowerCase()));
  const sc: Shortcut = {
    meta: mods.has("meta") || mods.has("cmd"), ctrl: mods.has("ctrl") || mods.has("control"),
    alt: mods.has("alt") || mods.has("option"), shift: mods.has("shift"),
    key: key.length === 1 ? key.toLowerCase() : key,
  };
  return sc.meta || sc.ctrl || sc.alt ? sc : null;
}

/** Whether a keydown is the shortcut. With Alt held a Mac types a symbol (⌥D is ∂), so the physical key counts too. */
export function matchesShortcut(sc: Shortcut, e: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  if (e.metaKey !== sc.meta || e.ctrlKey !== sc.ctrl || e.altKey !== sc.alt || e.shiftKey !== sc.shift) return false;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const code = e.code?.startsWith("Key") ? e.code.slice(3).toLowerCase() : e.code?.startsWith("Digit") ? e.code.slice(5) : null;
  return key === sc.key || code === sc.key;
}

/** "Meta+D" → "⌘D", the way his Mac writes it. */
export function shortcutLabel(s: string | null | undefined): string {
  const sc = parseShortcut(s);
  if (!sc) return "";
  return `${sc.ctrl ? "⌃" : ""}${sc.alt ? "⌥" : ""}${sc.shift ? "⇧" : ""}${sc.meta ? "⌘" : ""}${sc.key.length === 1 ? sc.key.toUpperCase() : sc.key}`;
}

/** The take, as text, from Mana's whisper relay. */
export async function transcribe(wav: Uint8Array<ArrayBuffer>, signal?: AbortSignal): Promise<string> {
  const res = await fetch("/api/voice/stt", { method: "POST", headers: { "content-type": "audio/wav" }, body: wav, signal });
  if (!res.ok) throw new Error(`stt ${res.status}`);
  const data = (await res.json()) as { text?: string };
  return cleanTranscript(data.text ?? "");
}
