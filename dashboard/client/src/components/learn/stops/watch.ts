// A clip in an open-air cinema. What to look out for stands under it from the start; the questions follow when it ends.
// The video loads only when he presses play. How far it is comes from the player's own messages, so no script of YouTube's runs here.
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { clock, StopScreen, stepTo } from "../kit";
import "../asks";

const HOST = "https://www.youtube-nocookie.com";

@customElement("learn-watch")
export class LearnWatch extends StopScreen<"watch"> {
  @state() private playing = false;
  @state() private at = 0;
  @state() private asking = false;
  private hello = 0;

  override connectedCallback(): void { super.connectedCallback(); window.addEventListener("message", this.heard); }
  override disconnectedCallback(): void { super.disconnectedCallback(); window.removeEventListener("message", this.heard); clearInterval(this.hello); }
  protected override firstUpdated(): void { stepTo(this, 0, this.stop.asks.length + 1); }

  private play(): void {
    this.playing = true;
    // the player answers once it hears that somebody listens
    this.hello = window.setInterval(() => this.querySelector("iframe")?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), HOST), 500);
  }
  private heard = (e: MessageEvent): void => {
    if (e.origin !== HOST || e.source !== this.querySelector("iframe")?.contentWindow || typeof e.data !== "string") return;
    let info: { currentTime?: number; playerState?: number } | undefined;
    try { info = (JSON.parse(e.data) as { info?: typeof info }).info; } catch { return; }
    if (!info || typeof info !== "object") return;
    clearInterval(this.hello);
    if (typeof info.currentTime === "number") this.at = info.currentTime;
    if (info.playerState === 0 || this.stop.to && this.at >= this.stop.to) this.ask();
  };
  private ask(): void {
    if (this.asking) return;
    this.querySelector("iframe")?.contentWindow?.postMessage(JSON.stringify({ event: "command", func: "pauseVideo", args: [] }), HOST);
    this.asking = true; this.closest(".ln-body")?.scrollTo({ top: 0 });
  }

  protected override render() {
    const s = this.stop, from = s.from ?? 0, long = s.to ? s.to - from : 0, gone = Math.max(0, this.at - from);
    if (this.asking) return html`<learn-asks .asks=${s.asks} .offset=${1} @answered=${(e: CustomEvent) => this.finish({ parts: e.detail })}></learn-asks>`;
    return html`
      <div class="ln-cinema">
        ${this.playing
          ? html`<iframe title=${`${s.title}, ${s.by}`} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"
              src=${`${HOST}/embed/${s.video}?autoplay=1&rel=0&playsinline=1&enablejsapi=1&origin=${encodeURIComponent(location.origin)}${from ? `&start=${from}` : ""}${s.to ? `&end=${s.to}` : ""}`}></iframe>`
          : html`<button class="ln-poster" style="background-image:url(https://i.ytimg.com/vi/${s.video}/hqdefault.jpg)" @click=${() => this.play()} aria-label=${`Play the video by ${s.by}`}><i><sc-icon name="lucide-play" aria-hidden="true"></sc-icon></i></button>`}
      </div>
      <p class="ln-by"><span>${s.by}</span>${long ? html`<span>${this.playing && gone ? `${clock(Math.min(gone, long))} of ${clock(long)}` : clock(long)}</span>` : nothing}</p>
      ${long ? html`<div class="ln-thread" aria-hidden="true"><i style="width:${Math.min(100, gone / long * 100)}%"></i></div>` : nothing}
      <h4 class="ln-sub">Look out for</h4>
      <ol class="ln-look">${s.asks.map((a) => html`<li>${a.ask}</li>`)}</ol>
      <div class="ln-foot"><button class="ln-btn ${this.playing ? "main" : ""}" @click=${() => this.ask()}>${this.playing ? "I'm ready for the questions" : "I know this one, ask me"}</button></div>`;
  }
}
