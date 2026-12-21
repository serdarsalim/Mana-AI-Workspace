// Plays the recitation verse after verse on one audio clock, each file starting
// on the exact sample the last one ends. Reciters often join two verses in one
// breath, and EveryAyah cuts its files right at the verse boundary, so any gap
// between files is heard as a break in the recitation. Swapping an <audio>
// element's source between files always leaves one.
//
// The sound goes through an <audio> element (a media stream from the audio
// graph), so the browser still treats it as media: lock screen and media keys.

import { usePlaybackAudioSession } from "@/lib/audio-session";

const FADE_OUT = 0.18, FADE_IN = 0.12;

export interface Clip<T> { url: string; tag: T }

class MissingClip extends Error {}

interface Scheduled<T> { tag: T; source: AudioBufferSourceNode; start: number; offset: number; end: number }

export class RecitationPlayer<T> {
  private ctx?: AudioContext;
  private out?: MediaStreamAudioDestinationNode;
  // Every verse plays through one volume control, so pausing, stopping and
  // switching fade out and back in instead of cutting the wave mid-swing,
  // which is heard as a click.
  private gain?: GainNode;
  private fading?: ReturnType<typeof setTimeout>;
  private el?: HTMLAudioElement;
  private direct = false;
  private queue: Scheduled<T>[] = [];
  private pending = 0;
  private run = 0;
  private buffers = new Map<string, Promise<AudioBuffer>>();
  paused = false;

  constructor(private hooks: {
    /** The clip after this one, or null at the end. */
    next: (tag: T) => Clip<T> | null;
    /** A clip starts sounding. */
    started: (tag: T) => void;
    /** Nothing is left to play. */
    ended: () => void;
    /** A file failed to load or decode. */
    failed: () => void;
    /** An alternative file for the same verse when the requested file is missing. */
    missing?: (tag: T) => Clip<T> | null;
    /** Paused or resumed, from the page or the lock screen. */
    changed: () => void;
  }) {}

  get active(): boolean { return this.queue.length > 0 || this.pending > 0; }
  /** The clip sounding now. */
  get now(): T | null { return this.queue[0]?.tag ?? null; }

  get progress(): { tag: T; elapsed: number; duration: number } | null {
    const item = this.queue[0], ctx = this.ctx;
    if (!item?.source.buffer || !ctx) return null;
    const duration = item.source.buffer.duration;
    const elapsed = Math.min(duration, item.offset + Math.max(0, ctx.currentTime - item.start));
    return { tag: item.tag, elapsed, duration };
  }

  seek(tag: T, seconds: number): void {
    const item = this.queue[0], ctx = this.ctx, buffer = item?.source.buffer;
    if (!item || item.tag !== tag || !ctx || !buffer || !Number.isFinite(seconds)) return;
    // Leave one sample at the right edge so the normal end handler advances.
    const offset = Math.max(0, Math.min(buffer.duration - 1 / buffer.sampleRate, seconds));
    const running = ctx.state === "running";
    const at = running && !this.paused ? this.fadeTo(0, FADE_OUT) : ctx.currentTime;
    this.halt(at);
    // A paused clock may still be finishing its fade before suspension.
    const start = at + (this.paused && running ? FADE_OUT + 0.04 : 0.02);
    if (running && !this.paused) {
      this.gain!.gain.setValueAtTime(0, start);
      this.gain!.gain.linearRampToValueAtTime(1, start + FADE_IN);
    }
    const next = this.enqueue(tag, buffer, start, offset, this.run);
    this.ahead(next, this.run);
  }

  start(clip: Clip<T>): void {
    const ctx = this.ensure();
    clearTimeout(this.fading);
    // Switching verses: the old one fades out, the new one fades in after it.
    const sounding = this.active && !this.paused && ctx.state === "running";
    const at = sounding ? this.fadeTo(0, FADE_OUT) : ctx.currentTime;
    this.halt(at);
    this.paused = false;
    void ctx.resume().then(() => {
      const from = Math.max(at, ctx.currentTime) + 0.05;
      this.gain!.gain.setValueAtTime(0, from);
      this.gain!.gain.linearRampToValueAtTime(1, from + FADE_IN);
    });
    if (!this.direct) void this.el!.play().catch(() => this.goDirect());
    this.schedule(clip, at + 0.05, this.run);
  }

  pause(): void {
    if (!this.active || this.paused) return;
    this.paused = true;
    this.fadeTo(0, FADE_OUT);
    clearTimeout(this.fading);
    this.fading = setTimeout(() => { if (this.paused) { void this.ctx?.suspend(); this.el?.pause(); } }, FADE_OUT * 1000 + 30);
    this.hooks.changed();
  }

  resume(): void {
    if (!this.active || !this.paused) return;
    this.paused = false;
    clearTimeout(this.fading);
    if (!this.direct) void this.el?.play().catch(() => this.goDirect());
    void this.ctx?.resume().then(() => { if (!this.paused) this.fadeTo(1, FADE_IN); });
    this.hooks.changed();
  }

  stop(): void {
    clearTimeout(this.fading);
    const running = this.ctx?.state === "running" && !this.paused;
    const at = running ? this.fadeTo(0, FADE_OUT) : this.ctx?.currentTime ?? 0;
    this.halt(at);
    this.paused = false;
    if (running) this.fading = setTimeout(() => { if (!this.active) this.el?.pause(); }, FADE_OUT * 1000 + 30);
    else this.el?.pause();
  }

  /** Ramps the volume from where it is to `to` over `seconds`; returns when it gets there. */
  private fadeTo(to: number, seconds: number): number {
    const ctx = this.ctx!, g = this.gain!.gain, now = ctx.currentTime;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(to, now + seconds);
    return now + seconds;
  }

  /** Drops every scheduled verse, cut at `when` (after a fade). */
  private halt(when?: number): void {
    this.run++;
    this.pending = 0;
    for (const item of this.queue) { item.source.onended = null; try { item.source.stop(when); } catch { /* never started */ } }
    this.queue = [];
  }

  private ensure(): AudioContext {
    if (this.ctx) return this.ctx;
    const ctx = new AudioContext();
    // iOS keeps playing with the screen locked only as a "playback" session.
    usePlaybackAudioSession();
    this.out = ctx.createMediaStreamDestination();
    this.gain = ctx.createGain();
    this.gain.connect(this.out);
    const el = new Audio();
    el.srcObject = this.out.stream;
    // Lock screen and media keys pause the element; the clock follows it.
    el.addEventListener("pause", () => { if (this.active && !this.paused) this.pause(); });
    el.addEventListener("play", () => { if (this.active && this.paused) this.resume(); });
    this.el = el;
    this.ctx = ctx;
    return ctx;
  }

  // A browser that won't play the stream plays straight to the speakers.
  private goDirect(): void {
    if (this.direct || !this.ctx) return;
    this.direct = true;
    this.gain?.disconnect();
    this.gain?.connect(this.ctx.destination);
  }

  private load(url: string): Promise<AudioBuffer> {
    let buffer = this.buffers.get(url);
    if (!buffer) {
      buffer = fetch(url).then(r => {
        if (r.status === 404 || r.status === 410) throw new MissingClip(String(r.status));
        if (!r.ok) throw new Error(String(r.status));
        return r.arrayBuffer();
      }).then(data => this.ctx!.decodeAudioData(data));
      buffer.catch(() => this.buffers.delete(url));
      this.buffers.set(url, buffer);
      // Keep the last few, so pausing and replaying a verse doesn't refetch it.
      if (this.buffers.size > 8) this.buffers.delete(this.buffers.keys().next().value!);
    }
    return buffer;
  }

  // Each clip is put on the clock when it loads, at the moment the one before
  // it ends; the one after it loads while it plays.
  private schedule(clip: Clip<T>, at: number, run: number): void {
    this.pending++;
    this.load(clip.url).then(buffer => {
      if (run !== this.run) return;
      this.pending--;
      const ctx = this.ctx!;
      const late = !this.queue.length;
      const start = Math.max(at, ctx.currentTime + 0.02);
      const item = this.enqueue(clip.tag, buffer, start, 0, run);
      if (late) this.hooks.started(clip.tag);
      if (this.queue.length < 2) this.ahead(item, run);
    }, error => {
      if (run !== this.run) return;
      const fallback = error instanceof MissingClip ? this.hooks.missing?.(clip.tag) : null;
      if (fallback) {
        this.pending--;
        this.schedule(fallback, at, run);
        return;
      }
      this.stop();
      this.hooks.failed();
    });
  }

  private enqueue(tag: T, buffer: AudioBuffer, start: number, offset: number, run: number): Scheduled<T> {
    const source = this.ctx!.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain!);
    source.start(start, offset);
    const item = { tag, source, start, offset, end: start + buffer.duration - offset };
    source.onended = () => this.finished(item, run);
    this.queue.push(item);
    return item;
  }

  private ahead(item: Scheduled<T>, run: number): void {
    const next = this.hooks.next(item.tag);
    if (next) this.schedule(next, item.end, run);
  }

  private finished(item: Scheduled<T>, run: number): void {
    if (run !== this.run) return;
    this.queue = this.queue.filter(other => other !== item);
    const head = this.queue[0];
    if (head) { this.hooks.started(head.tag); this.ahead(head, run); return; }
    if (!this.pending) { this.stop(); this.hooks.ended(); }
  }
}
