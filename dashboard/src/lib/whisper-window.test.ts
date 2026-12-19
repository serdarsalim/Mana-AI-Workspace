// Run with pnpm exec unrun src/lib/whisper-window.test.ts.
import assert from "node:assert/strict";
import { wavSeconds, whisperAudioCtx } from "./whisper-window";

/** A 16 kHz mono 16-bit WAV the way the cockpit's recorders write it, with an optional extra chunk before the data. */
function wav(seconds: number, extra = false): Uint8Array {
  const data = Math.round(seconds * 16_000) * 2, list = extra ? 12 : 0;
  const buf = new ArrayBuffer(44 + list + data), v = new DataView(buf);
  const ascii = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ascii(0, "RIFF"); v.setUint32(4, 36 + list + data, true); ascii(8, "WAVE");
  ascii(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 16_000, true); v.setUint32(28, 32_000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  if (extra) { ascii(36, "LIST"); v.setUint32(40, 4, true); ascii(44, "INFO"); }
  ascii(36 + list, "data"); v.setUint32(40 + list, data, true);
  return new Uint8Array(buf);
}

assert.equal(wavSeconds(wav(3)), 3);
assert.equal(wavSeconds(wav(3, true)), 3, "a chunk before the data is skipped");
assert.equal(wavSeconds(new TextEncoder().encode("not audio at all, just text")), null);

// A 3 s take gets 3 s of window plus 2.5 s, not 30 s.
assert.equal(whisperAudioCtx(wav(3)), 3 * 50 + 128);
assert.equal(whisperAudioCtx(wav(15)), 15 * 50 + 128, "15 s is still short");
assert.equal(whisperAudioCtx(wav(15.5)), null, "longer takes keep the full window");
assert.equal(whisperAudioCtx(new Uint8Array(2048)), null, "not a WAV: full window");

// A WAV claiming more data than it carries is measured by what's there.
const cut = wav(4).slice(0, 44 + 2 * 16_000 * 2);
assert.equal(wavSeconds(cut), 2);

console.log("whisper-window: ok");
