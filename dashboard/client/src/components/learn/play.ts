// A round button that plays a recording, with how far it is around its edge. Only one plays at a time.
import { html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { clock } from "./kit";
import "@/components/ui/sc-icon";

let playing: LearnPlay | null = null;
/** Stops whatever is being played: he left the page, or the microphone opens. */
export const hush = (): void => playing?.stop();

@customElement("learn-play")
export class LearnPlay extends TailwindElement {
  @property() src = "";
  @property() label = "";
  @state() private on = false;
  @state() private at = 0;
  @state() private long = 0;
  @state() private broken = false;
  private audio: HTMLAudioElement | null = null;

  override disconnectedCallback(): void { super.disconnectedCallback(); this.stop(); }
  protected override willUpdate(changed: Map<string, unknown>): void { if (changed.has("src")) { this.stop(); this.audio = null; this.at = this.long = 0; this.broken = false; } }
  stop(): void { this.audio?.pause(); this.on = false; if (playing === this) playing = null; }

  private press(): void {
    if (this.on) return this.stop();
    if (playing !== this) playing?.stop();
    const a = this.audio ??= this.open(); playing = this; this.on = true;
    a.play().then(() => this.dispatchEvent(new CustomEvent("heard")), () => { this.stop(); this.broken = !!a.error; });
  }
  private open(): HTMLAudioElement {
    const a = new Audio(this.src);
    a.addEventListener("timeupdate", () => { this.at = a.currentTime; if (Number.isFinite(a.duration)) this.long = a.duration; });
    a.addEventListener("ended", () => { this.stop(); this.at = 0; a.currentTime = 0; });
    return a;
  }

  protected override render() {
    return html`<button class="ln-play ${this.on ? "on" : ""}" style="--p:${this.long ? this.at / this.long * 360 : 0}deg" ?disabled=${this.broken} @click=${() => this.press()} aria-label=${`${this.on ? "Pause" : "Play"} ${this.label}`}>
      <i><sc-icon name=${this.on ? "lucide-pause" : "lucide-play"} aria-hidden="true"></sc-icon></i><span>${this.broken ? "This recording can't be played here" : this.label}${this.at && !this.broken ? html` <small>${clock(this.at)}</small>` : ""}</span></button>`;
  }
}
declare global { interface HTMLElementTagNameMap { "learn-play": LearnPlay } }
