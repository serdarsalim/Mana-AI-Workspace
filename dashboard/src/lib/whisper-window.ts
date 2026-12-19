// How much audio whisper.cpp looks at for one dictation take. It works
// through a 30 s window however short the take, so a 3 s sentence pays for
// 30. A take up to 15 s gets a window its own length plus 2.5 s: on the Pro
// that took a take from 3-4 s to about 1 s, and kept it there while the Pro
// was busy (the full window went to 12 s). Longer takes keep the full window,
// where a short one cost accuracy in the same tests.

/** whisper's encoder runs 50 positions a second; 1500 is the full 30 s. */
const PER_SECOND = 50;
const FULL = 1500;
const MARGIN = 128;
const SHORT_TAKE_S = 15;

/** The audio_ctx to send whisper for this WAV, or null for the full window. */
export function whisperAudioCtx(wav: Uint8Array): number | null {
  const seconds = wavSeconds(wav);
  if (seconds === null || seconds > SHORT_TAKE_S) return null;
  return Math.min(FULL, Math.ceil(seconds * PER_SECOND) + MARGIN);
}

/** A PCM WAV's length in seconds, read from its header; null when it isn't one. */
export function wavSeconds(wav: Uint8Array): number | null {
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (o: number) => String.fromCharCode(wav[o]!, wav[o + 1]!, wav[o + 2]!, wav[o + 3]!);
  if (wav.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let byteRate = 0;
  for (let o = 12; o + 8 <= wav.length; ) {
    const id = tag(o), size = v.getUint32(o + 4, true);
    if (id === "fmt " && o + 20 <= wav.length) byteRate = v.getUint32(o + 16, true);
    // A streamed WAV can claim more data than it carries; count what's there.
    if (id === "data") return byteRate ? Math.min(size, wav.length - o - 8) / byteRate : null;
    o += 8 + size + (size & 1);
  }
  return null;
}
