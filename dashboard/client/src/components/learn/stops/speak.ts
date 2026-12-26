// On stage. The room follows how he sounds while he talks: they lean in, or their phones come out. Afterwards four things
// are measured. Nothing judges what he says. The recording stays, so that he can hear his first take next to his latest.
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { closeness, passMark, score, VOICE, type Parts } from "@shared/learn-path";
import { onFrontPage, watchFront } from "@/lib/desktop";
import { encodeMuLawWav, resample, silenceNote } from "../../companion/dictation";
import { Recorder } from "../../companion/recorder";
import type { Crowd } from "../look";
import { advice, gauges } from "../gauges";
import { calm, clock, StopScreen, stepTo } from "../kit";
import { loadPictures } from "../pictures";
import { hush } from "../play";
import { measureVoice, senseRoom } from "../voice-measure";

const SHORTEST = 8;            // seconds: less can't be measured
const LONG = 180, LONGEST = 1200;   // seconds: from LONG on a take is kept at telephone quality, at LONGEST it stops by itself

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Half the bytes of a plain WAV: he is far away from the server. */
const pack = (samples: Float32Array, rate: number): Uint8Array<ArrayBuffer> => samples.length / rate > LONG ? encodeMuLawWav(resample(samples, rate, 8000), 8000) : encodeMuLawWav(samples, rate);

@customElement("learn-speak")
export class LearnSpeak extends StopScreen<"speak"> {
  @state() private phase: "ready" | "count" | "on" | "back" = "ready";
  @state() private count = 0;
  @state() private t = 0;
  @state() private card = 0;
  @state() private note = "";
  @state() private got: Parts | null = null;
  @state() private pick: { newFirst: boolean; heard: Set<string>; chose?: "a" | "b" } | null = null;
  private recorder = new Recorder();
  private crowd: Crowd | null = null;
  private wav: Uint8Array<ArrayBuffer> | null = null;
  private url = "";
  private lead = 0;            // seconds recorded before he starts
  private began = 0;
  private clockwork = 0;
  private mood = .6;
  private stopFront: (() => void) | null = null;
  private run = 0;             // counts takes, so that a countdown he left doesn't start one

  override connectedCallback(): void { super.connectedCallback(); document.addEventListener("visibilitychange", this.seen); this.stopFront = watchFront(this, this.seen); }
  override disconnectedCallback(): void { super.disconnectedCallback(); document.removeEventListener("visibilitychange", this.seen); this.stopFront?.(); this.leave(); this.crowd?.stop(); this.crowd = null; if (this.url) URL.revokeObjectURL(this.url); }
  protected override firstUpdated(): void {
    stepTo(this, 0, 1);
    void loadPictures().then((look) => { const canvas = this.querySelector<HTMLCanvasElement>(".ln-room canvas"); if (canvas && this.isConnected) this.crowd = look.crowd({ canvas, people: this.stop.to, still: calm() }); });
  }

  /** The microphone never stays open behind another window. */
  private seen = (): void => {
    const here = document.visibilityState === "visible" && onFrontPage(this); this.crowd?.rest(!here);
    if (!here && (this.phase === "on" || this.phase === "count")) { this.leave(); this.phase = "ready"; this.note = "You left the page, so the talk stopped. Start again when you're ready."; }
  };
  private leave(): void { this.run++; clearInterval(this.clockwork); void this.recorder.cancel(); }

  private async begin(): Promise<void> {
    hush(); this.note = ""; this.t = this.card = 0; this.got = null; this.pick = null; this.mood = .6; this.crowd?.clap(false); this.crowd?.mood(.6);
    const run = ++this.run; this.phase = "count"; this.count = 0;
    try { await this.recorder.start(); }
    catch (e) { if (run === this.run) { this.phase = "ready"; this.note = (e as Error)?.name === "NotAllowedError" ? "Mana may not use the microphone. Allow it in the browser's address bar, then start again." : "The microphone didn't open. Is another app using it?"; } return; }
    const open = performance.now();
    for (let n = 3; n > 0; n--) { if (run !== this.run) return; this.count = n; await wait(700); }
    if (run !== this.run) return;
    this.phase = "on"; this.began = performance.now(); this.lead = (this.began - open) / 1000;
    let last = 0;
    this.clockwork = window.setInterval(() => {
      this.t = (performance.now() - this.began) / 1000; stepTo(this, Math.min(this.t, this.stop.seconds[0]), this.stop.seconds[0]);
      if (this.t - last >= 1) { last = this.t; this.listen(); }
      if (this.t >= LONGEST) void this.end();
    }, 200);
  }

  /** Once a second: how the last few seconds sounded, and what the room makes of it. One second alone says little: the pace of a calm talk swings
   * between slow and rushed, so the room follows slowly. While there is too little speech to tell, it keeps its mood. */
  private listen(): void {
    if (this.t < 3) return;
    this.recorder.snapshot(10, (samples, rate) => {
      const s = senseRoom(samples, rate), lost = !s.speaking && s.silentFor > 4;
      if (lost || s.wpm) {
        const want = lost ? .15 : .25 + .4 * closeness(s.melody, VOICE.melody.good, VOICE.melody.edge) + .35 * closeness(s.wpm, VOICE.wpm.good, VOICE.wpm.edge);
        this.mood += (want - this.mood) * (lost ? .4 : .25); this.crowd?.mood(this.mood);
      }
      return new Uint8Array(0);
    });
  }

  private async end(): Promise<void> {
    if (this.phase !== "on") return;
    clearInterval(this.clockwork); this.phase = "count"; this.count = 0;
    let got: ReturnType<typeof measureVoice> = null;
    const take = await this.recorder.stop((all, rate) => { const s = all.subarray(Math.round(this.lead * rate)); got = measureVoice(s, rate); return pack(s, rate); });
    const m = got as ReturnType<typeof measureVoice>;
    if (!take || "silent" in take || !m || m.seconds < SHORTEST) {
      this.phase = "ready"; this.crowd?.mood(.6);
      this.note = take && "silent" in take ? silenceNote(take.mic) : m && m.seconds < SHORTEST ? `That was ${Math.round(m.seconds)} seconds. It takes at least ${SHORTEST} to measure anything.` : "There was too little to hear. Come closer to the microphone and start again.";
      return;
    }
    this.wav = take.wav; if (this.url) URL.revokeObjectURL(this.url); this.url = URL.createObjectURL(new Blob([take.wav], { type: "audio/wav" }));
    this.got = { seconds: Math.round(m.seconds), wpm: Math.round(m.wpm), pauses: Math.round(m.pauses * 10) / 10, melody: Math.round(m.melody * 10) / 10 };
    this.phase = "back"; stepTo(this, 1, 1); this.closest(".ln-body")?.scrollTo({ top: 0 });
    this.crowd?.mood(1); this.crowd?.clap(true); setTimeout(() => this.crowd?.clap(false), this.passed ? 4200 : 1800);
  }
  private get passed(): boolean { return !!this.got && score(this.stop, this.got) >= passMark(this.stop); }
  /** The earlier take he can compare with: the latest one that was kept. */
  private get earlier() { return this.tries.filter((t) => t.take).at(-1); }
  private keep(): void {
    const p = this.pick, parts: Parts = { ...this.got! };
    if (p?.chose) parts["better"] = (p.chose === "a") === p.newFirst ? 1 : 0;
    this.finish({ parts, take: this.wav! });
  }

  private blind() {
    const old = this.earlier; if (!old || !this.got) return nothing;
    const p = this.pick; if (!p) return html`<button class="ln-btn wide" @click=${() => { this.pick = { newFirst: Math.random() < .5, heard: new Set() }; }}><sc-icon name="lucide-circle-help" aria-hidden="true"></sc-icon>Which take is better? Listen blind</button>`;
    const src = { a: p.newFirst ? this.url : `/api/learn/tries/${old.id}/take`, b: p.newFirst ? `/api/learn/tries/${old.id}/take` : this.url }, chose = p.chose && (p.chose === "a") === p.newFirst;
    return html`<section class="ln-blind"><h4 class="ln-sub">${p.chose ? chose ? "You picked the new one, without knowing." : "You picked your older take. Listen for what it has." : "One of these is your take from before. Which would you rather listen to?"}</h4>
      <div>${(["a", "b"] as const).map((k) => html`<div class=${p.chose === k ? "chose" : ""}><learn-play .src=${src[k]} .label=${p.chose ? (k === "a") === p.newFirst ? "New take" : "Older take" : `Take ${k.toUpperCase()}`} @heard=${() => { p.heard.add(k); this.requestUpdate(); }}></learn-play>${p.chose ? nothing : html`<button class="ln-btn small" ?disabled=${p.heard.size < 2} @click=${() => { hush(); this.pick = { ...p, chose: k }; }}>This one</button>`}</div>`)}</div></section>`;
  }

  protected override render() {
    const s = this.stop, [low, high] = s.seconds, live = this.phase === "on", last = this.earlier, most = high * 1.25;
    return html`
      <div class="ln-room ${this.phase}"><canvas aria-hidden="true"></canvas>
        ${this.phase === "count" ? html`<b class="ln-count-in" aria-live="assertive">${this.count || html`<i></i>`}</b>` : nothing}
        ${live ? html`<div class="ln-time"><span><b>${clock(this.t)}</b></span><div><i class="good" style="left:${low / most * 100}%;width:${(high - low) / most * 100}%"></i><i class="now" style="left:${Math.min(100, this.t / most * 100)}%"></i></div></div>` : nothing}
      </div>
      ${this.phase === "back" ? html`
        <h3 class="ln-q">${this.passed ? advice(s, this.got!) ? "They were with you." : "Everything in range. They were with you." : "Not there yet."}</h3>
        ${advice(s, this.got!) ? html`<p class="ln-text">${advice(s, this.got!)}</p>` : nothing}
        ${gauges(s, this.got!, this.tries.at(-1)?.parts)}
        <div class="ln-plays"><learn-play .src=${this.url} label="Hear this take"></learn-play></div>
        ${this.blind()}
        <div class="ln-foot"><button class="ln-btn" @click=${() => this.begin()}><sc-icon name="lucide-rotate-ccw" aria-hidden="true"></sc-icon>Once more</button><button class="ln-btn main" @click=${() => this.keep()}>Keep this take</button></div>`
      : html`
        ${live ? nothing : html`<p class="ln-text big">${s.ask}</p>`}
        <ol class="ln-cues ${live ? "live" : ""}">${s.points.map((p, i) => html`<li class=${live ? i === this.card ? "now" : i < this.card ? "said" : "" : ""}>${p}</li>`)}</ol>
        ${live ? nothing : html`<p class="ln-tip"><sc-icon name="lucide-lightbulb" aria-hidden="true"></sc-icon><span>${s.tip}</span></p>`}
        ${this.note ? html`<p class="ln-why bad" role="alert">${this.note}</p>` : nothing}
        <div class="ln-foot">${live
          ? html`${this.card + 1 < s.points.length ? html`<button class="ln-btn" @click=${() => { this.card++; }}>Next point</button>` : nothing}<button class="ln-btn main" @click=${() => this.end()}><sc-icon name="lucide-square" aria-hidden="true"></sc-icon>I'm done</button>`
          : html`<span class="ln-count">${clock(low)} to ${clock(high)}</span>${last && this.phase === "ready" ? html`<learn-play .src=${`/api/learn/tries/${last.id}/take`} label="Last take"></learn-play>` : nothing}<button class="ln-btn main" ?disabled=${this.phase === "count"} @click=${() => this.begin()}><sc-icon name="lucide-mic" aria-hidden="true"></sc-icon>Go on stage</button>`}</div>`}`;
  }
}
