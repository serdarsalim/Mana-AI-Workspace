// The mic side of dictation: one take from the microphone, kept as PCM
// until it stops, then handed back as the WAV dictation.ts builds. Browser
// only, so it lives apart from the parts the server-side tests import.
//
// It opens the mic the way the cockpit's voice mode does, the capture that
// has heard him: the browser's own channel layout, the context resumed once
// the mic is live, the source node held for the whole take. A software-only
// mic is passed over for his real one. A take that's pure silence never goes
// to whisper, which writes "you" for silence; it comes back naming the mic
// instead, so the bubble can say which one it was.
import { encodeWav, isSilent, isVirtualMic, pickRealMic, resample, SpeechPause, STT_RATE } from "./dictation";
import { captureMic, type MicCapture } from "@/lib/audio-session";

const CAPTURE = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
export const MIC_STORAGE_KEY = "mana.mic_device_id";

export function getPreferredMicId(): string {
  try { return localStorage.getItem(MIC_STORAGE_KEY) ?? ""; } catch { return ""; }
}

export function setPreferredMicId(id: string): void {
  try {
    if (id) localStorage.setItem(MIC_STORAGE_KEY, id);
    else localStorage.removeItem(MIC_STORAGE_KEY);
  } catch { /* private mode */ }
}

/** His mic, for dictation, voice mode and Quran recite-to-find: uses the saved
 * device if chosen and available, else the browser's pick (passing over
 * software-only mics like Zoom's for a real one). */
export function openMic(): Promise<MicCapture> {
  return captureMic(selectMicStream);
}

async function selectMicStream(): Promise<MediaStream> {
  const preferred = getPreferredMicId();
  if (preferred) {
    const picked = await navigator.mediaDevices.getUserMedia({ audio: { ...CAPTURE, deviceId: { exact: preferred } } }).catch(() => null);
    if (picked) return picked;
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: CAPTURE });
  if (!isVirtualMic(stream.getAudioTracks()[0]?.label ?? "")) return stream;
  const real = pickRealMic(await navigator.mediaDevices.enumerateDevices().catch(() => []));
  if (!real) return stream;
  // Exact: an ideal device is only a preference, and the browser can keep handing over its own pick.
  // If the real one won't open, the virtual one stays and the silence note names it.
  const better = await navigator.mediaDevices.getUserMedia({ audio: { ...CAPTURE, deviceId: { exact: real } } }).catch(() => null);
  if (!better) return stream;
  stream.getTracks().forEach(t => t.stop());
  return better;
}

/** A finished take: the WAV for whisper, or silence from the named mic. */
export type Take = { wav: Uint8Array<ArrayBuffer> } | { silent: true; mic: string };

/** One take from the mic, kept as PCM until it stops. */
export class Recorder {
  private ctx: AudioContext | null = null;
  private mic: MicCapture | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  /** Samples held in `chunks`, for a take that keeps only its last stretch. */
  private held = 0;
  private rate = 48_000;
  private opening: Promise<void> | null = null;
  /** Counts releases, so a mic that finishes opening after a cancel is closed again. */
  private released = 0;

  get active(): boolean { return !!this.ctx; }

  /** Opens the mic. A second call while it opens waits for the same one. */
  /** `keepSeconds` holds only the last that many seconds, for a take that runs on (Quran follow along). */
  start(options: { level?: (level: number) => void; pause?: () => void; keepSeconds?: number } = {}): Promise<void> {
    if (this.ctx) return Promise.resolve();
    return this.opening ??= this.open(options).finally(() => { this.opening = null; });
  }

  private async open(options: { level?: (level: number) => void; pause?: () => void; keepSeconds?: number }): Promise<void> {
    const released = this.released;
    const mic = await openMic();
    let ctx: AudioContext;
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctx = new Ctx();
    } catch (e) {
      mic.close();
      throw e;
    }
    // A browser that holds the resume back keeps its promise pending, so it gets a second, not the take.
    await Promise.race([ctx.resume().catch(() => {}), new Promise(r => setTimeout(r, 1000))]);
    if (released !== this.released) {
      mic.close();
      await ctx.close().catch(() => {});
      return;
    }
    this.chunks = []; this.held = 0;
    this.rate = ctx.sampleRate;
    const keep = options.keepSeconds ? options.keepSeconds * ctx.sampleRate : Infinity;
    this.ctx = ctx; this.mic = mic;
    try {
      const source = this.source = ctx.createMediaStreamSource(mic.stream);
      const node = this.node = ctx.createScriptProcessor(4096, 1, 1);
      const vad = new SpeechPause();
      node.onaudioprocess = e => {
        const chunk = new Float32Array(e.inputBuffer.getChannelData(0));
        this.chunks.push(chunk);
        this.held += chunk.length;
        while (this.held - this.chunks[0]!.length >= keep) this.held -= this.chunks.shift()!.length;
        let energy = 0;
        for (const sample of chunk) energy += sample * sample;
        const rms = Math.sqrt(energy / chunk.length);
        options.level?.(Math.min(1, rms * 12));
        if (vad.feed(rms, chunk.length / ctx.sampleRate * 1000)) options.pause?.();
      };
      source.connect(node);
      // A script processor only runs while it's connected; its output is silence.
      node.connect(ctx.destination);
    } catch (error) {
      await this.release();
      throw error;
    }
  }

  /** Stops, and returns the take, or null when it's too short to hold a word.
   * `encode` picks the WAV: 16-bit by default, mu-law where upload size matters. */
  async stop(encode: (samples: Float32Array, rate: number) => Uint8Array<ArrayBuffer> = encodeWav): Promise<Take | null> {
    const chunks = this.chunks, rate = this.rate, mic = this.mic?.stream.getAudioTracks()[0]?.label ?? "";
    await this.release();
    return toTake(chunks, rate, mic, encode);
  }

  /** The last `seconds` heard so far, as a take, while the mic stays open. */
  snapshot(seconds: number, encode: (samples: Float32Array, rate: number) => Uint8Array<ArrayBuffer> = encodeWav): Take | null {
    if (!this.ctx) return null;
    const want = seconds * this.rate, parts: Float32Array[] = [];
    let n = 0;
    for (let i = this.chunks.length - 1; i >= 0 && n < want; i--) { parts.unshift(this.chunks[i]!); n += this.chunks[i]!.length; }
    return toTake(parts, this.rate, this.mic?.stream.getAudioTracks()[0]?.label ?? "", encode);
  }

  async cancel(): Promise<void> { await this.release(); }

  private async release(): Promise<void> {
    this.released++;
    if (this.node) this.node.onaudioprocess = null;
    this.node?.disconnect();
    this.source?.disconnect();
    this.mic?.close();
    const ctx = this.ctx;
    this.ctx = null; this.node = null; this.source = null; this.mic = null; this.chunks = []; this.held = 0;
    await ctx?.close().catch(() => {});
  }
}

function toTake(chunks: Float32Array[], rate: number, mic: string, encode: (samples: Float32Array, rate: number) => Uint8Array<ArrayBuffer>): Take | null {
  const n = chunks.reduce((sum, c) => sum + c.length, 0);
  if (n < rate * 0.3) return null;
  const all = new Float32Array(n);
  let offset = 0;
  for (const c of chunks) { all.set(c, offset); offset += c.length; }
  if (isSilent(all)) return { silent: true, mic };
  return { wav: encode(resample(all, rate, STT_RATE), STT_RATE) };
}
