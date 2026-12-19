// Mana cockpit — Voice, local pipeline.
//
// OpenAI's Realtime API now requires a platform API key for the WebRTC media
// setup; the free ChatGPT-OAuth token can mint a session but the call 500s
// (a server-side change on OpenAI's end — see openclaw#90456). So voice no
// longer rides the Realtime API. Instead it's a fully local cascade:
//
//   mic → in-browser energy VAD → utterance WAV (16kHz mono)
//     → POST /api/voice/stt (local whisper.cpp, ggml-small multilingual) → transcript
//     → POST /api/chat SSE stream (voice:true — same endpoint as text chat)
//     → each completed sentence → POST /api/voice/tts (local Kokoro-82M) → WAV
//        queue, spoken while the mentor is still generating the rest
//        (speechSynthesis remains only as the error-path fallback)
//
// Turn-based, ~1s STT + the mentor's own latency. $0, fully private. The
// consult endpoint persists both turns into the same threads/messages tables,
// so we only dispatch transcripts to the UI here (no double-persist).
//
// Hidden element: listens for `voice-toggle` to start/stop, dispatches
// `voice-transcript` {role,text} and `voice-end`.

import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "../../base/tailwind-element";
import { api } from "../../api/client";
import { streamChat } from "../../api/sse";
import { activePersona, manaStore } from "../../store/mana-store";
import { openMic } from "../companion/recorder";
import type { MicCapture } from "@/lib/audio-session";
import type { VoiceOpResult } from "@shared/types";

type VoiceStatus = "idle" | "connecting" | "active" | "error";

interface VoiceTranscriptDetail {
  role: "user" | "mentor";
  text: string;
  attachments?: unknown[];
}

// VAD tuning (RMS on Float32 samples in [-1,1]). Conservative defaults; if it
// clips word onsets or misses quiet speech, lower START; if it triggers on
// room noise, raise it.
const VAD_START_RMS = 0.018; // begin an utterance above this
const VAD_STOP_RMS = 0.010; // consider silent below this (hysteresis vs START)
const VAD_SILENCE_MS = 600; // trailing silence that ends an utterance
const VAD_MIN_SPEECH_MS = 250; // discard blips shorter than this
const VAD_PREROLL_MS = 300; // audio kept before speech onset (avoid clipped starts)
const TARGET_RATE = 16000; // whisper.cpp wants 16kHz mono

@customElement("voice-controller")
export class VoiceController extends TailwindElement {
  @state() private status: VoiceStatus = "idle";
  @state() private errorMessage: string | null = null;
  @state() private speaking: "user" | "mentor" | "thinking" | null = null;

  // Audio graph + VAD state (not reactive).
  private audioCtx: AudioContext | null = null;
  private mic: MicCapture | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private threadId: number | null = null;
  private starting = false;
  private ttsSource: AudioBufferSourceNode | null = null;

  // VAD running state.
  private inSpeech = false;
  private speechMs = 0;
  private silenceMs = 0;
  private utterance: Float32Array[] = []; // collected speech chunks
  private preroll: Float32Array[] = []; // rolling pre-speech buffer
  private prerollMs = 0;
  private srcRate = 48000;
  private muted = false; // true while we speak / process — ignore the mic
  private processing = false;

  private onToggle = (): void => {
    if (this.audioCtx) void this.stopTalk();
    else void this.startTalk();
  };

  private onBeforeUnload = (): void => {
    if (this.audioCtx) void this.stopTalk();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("voice-toggle", this.onToggle);
    window.addEventListener("beforeunload", this.onBeforeUnload);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("voice-toggle", this.onToggle);
    window.removeEventListener("beforeunload", this.onBeforeUnload);
    if (this.audioCtx) void this.stopTalk();
  }

  private async startTalk(): Promise<void> {
    if (import.meta.env.VITE_DEMO) {
      this.errorMessage =
        "Voice is off on the website, since there's no model behind this copy. Type to Mana in the chat instead.";
      this.status = "error";
      this.dispatchTranscript({ role: "mentor", text: this.errorMessage });
      return;
    }
    if (this.starting || this.audioCtx) return;
    this.starting = true;
    this.status = "connecting";
    this.errorMessage = null;
    try {
      this.threadId = manaStore.getState().currentThreadId;
      // The owl's mic helper: these same settings, and a software-only mic
      // (Chrome once handed over Zoom's, silent outside a call) passed over for his real one.
      const mic = await openMic();
      if (!this.isConnected) {
        mic.close();
        return;
      }
      this.mic = mic;

      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new Ctx();
      await this.audioCtx.resume();
      this.srcRate = this.audioCtx.sampleRate;
      this.source = this.audioCtx.createMediaStreamSource(this.mic.stream);
      // ScriptProcessor is deprecated but dependency-free and fine here; output
      // is left silent so connecting to destination just keeps it pumping.
      this.processor = this.audioCtx.createScriptProcessor(4096, 1, 1);
      this.processor.onaudioprocess = (e) => this.onAudio(e);
      this.source.connect(this.processor);
      this.processor.connect(this.audioCtx.destination);

      // Warm the TTS voice list (Chrome populates async).
      try { window.speechSynthesis.getVoices(); } catch { /* no TTS */ }

      this.status = "active";
      this.speaking = "user";
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.errorMessage = `voice: ${message}`;
      this.status = "error";
      this.dispatchTranscript({ role: "mentor", text: this.errorMessage });
      await this.stopTalk();
    } finally {
      this.starting = false;
    }
  }

  private async stopTalk(): Promise<void> {
    const wasActive = this.audioCtx !== null;
    try { window.speechSynthesis.cancel(); } catch { /* no TTS */ }
    this.speakQueue = [];
    try { this.ttsSource?.stop(); this.ttsSource = null; } catch { /* swallow */ }
    try { this.processor?.disconnect(); } catch { /* swallow */ }
    try { this.source?.disconnect(); } catch { /* swallow */ }
    try { await this.audioCtx?.close(); } catch { /* swallow */ }
    this.mic?.close();
    this.processor = null;
    this.source = null;
    this.audioCtx = null;
    this.mic = null;
    this.inSpeech = false;
    this.speechMs = 0;
    this.silenceMs = 0;
    this.utterance = [];
    this.preroll = [];
    this.prerollMs = 0;
    this.muted = false;
    this.processing = false;
    this.speaking = null;
    if (this.status !== "error") this.status = "idle";
    if (wasActive) {
      this.dispatchEvent(new CustomEvent("voice-end", { bubbles: true, composed: true }));
    }
  }

  // ── energy VAD ─────────────────────────────────────────────────────────────
  private onAudio(e: AudioProcessingEvent): void {
    if (this.muted || this.processing) return;
    const input = e.inputBuffer.getChannelData(0);
    const frame = new Float32Array(input); // copy — the buffer is reused
    const chunkMs = (frame.length / this.srcRate) * 1000;

    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
    const rms = Math.sqrt(sum / frame.length);

    if (!this.inSpeech) {
      // Keep a short rolling pre-roll so we don't clip the first word.
      this.preroll.push(frame);
      this.prerollMs += chunkMs;
      while (this.prerollMs > VAD_PREROLL_MS && this.preroll.length > 1) {
        const dropped = this.preroll.shift()!;
        this.prerollMs -= (dropped.length / this.srcRate) * 1000;
      }
      if (rms >= VAD_START_RMS) {
        this.inSpeech = true;
        this.speechMs = 0;
        this.silenceMs = 0;
        this.utterance = [...this.preroll];
        this.preroll = [];
        this.prerollMs = 0;
        this.speaking = "user";
      }
      return;
    }

    // In speech: accumulate and watch for trailing silence.
    this.utterance.push(frame);
    this.speechMs += chunkMs;
    if (rms < VAD_STOP_RMS) this.silenceMs += chunkMs;
    else this.silenceMs = 0;

    if (this.silenceMs >= VAD_SILENCE_MS) {
      const collected = this.utterance;
      const spoken = this.speechMs - this.silenceMs;
      this.inSpeech = false;
      this.utterance = [];
      this.speechMs = 0;
      this.silenceMs = 0;
      if (spoken >= VAD_MIN_SPEECH_MS) void this.finishUtterance(collected);
    }
  }

  private async finishUtterance(chunks: Float32Array[]): Promise<void> {
    this.processing = true;
    this.muted = true;
    this.speaking = "thinking";
    this.ackBlip(); // instant "heard you" cue — the turn takes seconds, this doesn't
    try {
      const wav = encodeWav(downsample(concat(chunks), this.srcRate, TARGET_RATE), TARGET_RATE);
      const { text } = await api.voice.stt(wav);
      const heard = (text || "").trim();
      if (!heard || /^[\s.,!?-]*$/.test(heard)) return; // empty / punctuation-only
      this.dispatchTranscript({ role: "user", text: heard });

      // Stream the mentor turn (same SSE endpoint as text chat, voice-tagged)
      // and start synthesizing each sentence the moment it finishes generating,
      // instead of waiting for the full reply.
      let answer = "";
      let speakBuf = "";
      // Same chat as typing: a new thread gets the house agent (Mana), and every
      // turn says which tool is open, like a typed message does.
      const store = manaStore.getState();
      const persona = this.threadId == null ? activePersona(store) : undefined;
      for await (const ev of streamChat({ threadId: this.threadId, message: heard, kind: "voice", voice: true, persona, view: store.viewContext ?? undefined })) {
        if (ev.type === "thread") {
          if (ev.threadId !== this.threadId) this.threadId = ev.threadId;
        } else if (ev.type === "text") {
          answer += ev.text;
          speakBuf = this.enqueueCompleteSentences(speakBuf + ev.text);
        } else if (ev.type === "ops") {
          this.refreshOps([ev.action as unknown as VoiceOpResult]);
        } else if (ev.type === "error") {
          throw new Error(ev.error);
        }
      }
      for (const rest of splitSpeakable(speakBuf)) this.enqueueSpeech(rest);
      const finalAnswer = answer.trim();
      if (finalAnswer) this.dispatchTranscript({ role: "mentor", text: finalAnswer });
      await this.drainSpeech();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.errorMessage = `voice: ${message}`;
      this.dispatchTranscript({ role: "mentor", text: this.errorMessage });
    } finally {
      this.processing = false;
      this.muted = false;
      if (this.status === "active") this.speaking = "user";
    }
  }

  // Move complete sentences (grouped to ≥20 chars) from the stream buffer into
  // the speech queue; returns the unfinished remainder to keep buffering.
  private enqueueCompleteSentences(buf: string): string {
    const sentences = buf.match(/[^.!?…]+[.!?…]+["')\]]*\s*/g);
    if (!sentences) return buf;
    const consumed = sentences.join("");
    let pending = "";
    for (const s of sentences) {
      pending += s;
      if (pending.trim().length >= 20) {
        this.enqueueSpeech(pending.trim());
        pending = "";
      }
    }
    return pending + buf.slice(consumed.length);
  }

  // ── speech queue ────────────────────────────────────────────────────────────
  // Sentence chunks land here as the mentor stream produces them; the pump
  // speaks them in order via the local Kokoro voice (server /api/voice/tts →
  // WAV), prefetching chunk N+1 while N plays. Falls back to the browser's
  // robotic speechSynthesis per-chunk only if the local engine is unreachable.
  private speakQueue: string[] = [];
  private pumpPromise: Promise<void> | null = null;

  private enqueueSpeech(chunk: string): void {
    if (!chunk) return;
    this.speakQueue.push(chunk);
    if (!this.pumpPromise) {
      this.pumpPromise = this.pumpSpeech().finally(() => {
        this.pumpPromise = null;
        // A chunk may have landed between the pump's last check and this reset.
        const missed = this.speakQueue.shift();
        if (missed && this.audioCtx) this.enqueueSpeech(missed);
      });
    }
  }

  private async pumpSpeech(): Promise<void> {
    let pending: { text: string; blob: Promise<Blob | null> } | null = null;
    while (this.audioCtx) {
      if (!pending) {
        const text = this.speakQueue.shift();
        if (text === undefined) break;
        pending = { text, blob: this.fetchTts(text) };
      }
      const cur = pending;
      const blob = await cur.blob;
      // Prefetch the next chunk before playing this one.
      const nextText = this.speakQueue.shift();
      pending = nextText !== undefined ? { text: nextText, blob: this.fetchTts(nextText) } : null;
      if (!this.audioCtx) return; // user hit stop mid-reply — drop the rest
      if (blob) await this.playWav(blob);
      else await this.speakFallback(cur.text);
    }
  }

  // Resolves once everything queued so far has been spoken.
  private async drainSpeech(): Promise<void> {
    while (this.pumpPromise) await this.pumpPromise;
  }

  // Two-tone pip through the session AudioContext the instant the VAD closes
  // an utterance — the reply takes seconds, this tells the user they were heard.
  private ackBlip(): void {
    const ctx = this.audioCtx;
    if (!ctx) return;
    try {
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(660, t);
      osc.frequency.setValueAtTime(880, t + 0.09);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.2);
    } catch { /* cosmetic — never let the cue break the turn */ }
  }

  private async fetchTts(text: string): Promise<Blob | null> {
    try {
      return await api.voice.tts(text);
    } catch {
      return null;
    }
  }

  // Play through the session's WebAudio context, NOT a fresh Audio element.
  // iOS Safari only allows media started inside a user-gesture call stack;
  // our playback fires after async fetches, so new Audio().play() is silently
  // rejected there (the "voice never talks back on the phone" bug). The
  // AudioContext was resumed by the mic-button tap, and a resumed context may
  // keep playing gesture-free for the whole session.
  private async playWav(blob: Blob): Promise<void> {
    const ctx = this.audioCtx;
    if (!ctx) return;
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    await new Promise<void>((resolve) => {
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.connect(ctx.destination);
      this.ttsSource = src;
      let done = false;
      let guard: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (done) return;
        done = true;
        if (guard) clearTimeout(guard);
        if (this.ttsSource === src) this.ttsSource = null;
        resolve();
      };
      src.onended = finish;
      // Never let a stalled playback wedge the turn loop: resolve a beat
      // after the clip should have finished.
      guard = setTimeout(finish, decoded.duration * 1000 + 1500);
      this.speaking = "mentor";
      src.start();
    });
  }

  private speakFallback(text: string): Promise<void> {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      try {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = "en-US";
        u.onstart = () => { this.speaking = "mentor"; };
        u.onend = finish;
        u.onerror = finish;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
        setTimeout(finish, Math.min(60000, 1500 + text.length * 80));
      } catch {
        finish();
      }
    });
  }

  private refreshOps(opsActions: VoiceOpResult[]): void {
    document.dispatchEvent(new CustomEvent("mana:ops", { detail: opsActions }));
    const week = opsActions.find((o) => o.week)?.week;
    document.dispatchEvent(
      new CustomEvent("ops-event", { detail: { action: "refresh", week }, bubbles: true, composed: true }),
    );
  }

  private dispatchTranscript(detail: VoiceTranscriptDetail): void {
    this.dispatchEvent(
      new CustomEvent<VoiceTranscriptDetail>("voice-transcript", { detail, bubbles: true, composed: true }),
    );
  }

  override render() {
    if (this.status === "idle") return nothing;

    const label =
      this.status === "connecting" ? "starting…"
      : this.status === "error" ? (this.errorMessage ?? "voice error")
      : this.speaking === "user" ? "listening…"
      : this.speaking === "thinking" ? "thinking…"
      : this.speaking === "mentor" ? "speaking…"
      : "listening…";

    const dotClass =
      this.status === "error" ? "bg-red-500"
      : this.status === "connecting" ? "bg-amber-400 animate-pulse"
      : this.speaking === "user" ? "bg-emerald-500 animate-pulse"
      : this.speaking === "mentor" ? "bg-sky-500 animate-pulse"
      : "bg-accent animate-pulse";

    return html`
      <div
        class="fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-full bg-surface/95 px-3 py-1.5 text-xs text-ink shadow-lg ring-1 ring-black/10 backdrop-blur"
        role="status"
        aria-live="polite"
      >
        <span class="inline-block h-2 w-2 rounded-full ${dotClass}"></span>
        <span>${label}</span>
      </div>
    `;
  }
}

// ── audio helpers ─────────────────────────────────────────────────────────────

// Split reply text into speakable chunks for pipelined TTS. Sentence
// boundaries, with runts (<20 chars — "Done.", "Sure!") merged into the
// following chunk so we don't pay a TTS round-trip for two words.
function splitSpeakable(text: string): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) ?? [clean];
  const chunks: string[] = [];
  let pending = "";
  for (const s of sentences) {
    pending += s;
    if (pending.trim().length >= 20) {
      chunks.push(pending.trim());
      pending = "";
    }
  }
  if (pending.trim()) chunks.push(pending.trim());
  return chunks;
}

function concat(chunks: Float32Array[]): Float32Array {
  let len = 0;
  for (const c of chunks) len += c.length;
  const out = new Float32Array(len);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

// Linear-interpolation resample from srcRate → dstRate.
function downsample(samples: Float32Array, srcRate: number, dstRate: number): Float32Array {
  if (dstRate >= srcRate) return samples;
  const ratio = srcRate / dstRate;
  const outLen = Math.floor(samples.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(lo + 1, samples.length - 1);
    const frac = pos - lo;
    out[i] = samples[lo]! * (1 - frac) + samples[hi]! * frac;
  }
  return out;
}

// Encode mono Float32 → 16-bit PCM WAV Blob.
function encodeWav(samples: Float32Array, rate: number): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let off = 44;
  for (let i = 0; i < samples.length; i++, off += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

declare global {
  interface HTMLElementTagNameMap {
    "voice-controller": VoiceController;
  }
  interface DocumentEventMap {
    "voice-toggle": CustomEvent<void>;
    "voice-transcript": CustomEvent<VoiceTranscriptDetail>;
    "voice-end": CustomEvent<void>;
    "mana:ops": CustomEvent<VoiceOpResult[]>;
  }
}
