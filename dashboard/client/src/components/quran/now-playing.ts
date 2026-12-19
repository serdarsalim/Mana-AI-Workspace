import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { appIconSrc } from "@/lib/app-icons";
import "./now-playing.css";

// The recitation keeps playing while he is in another tool; this row (in the
// sidebar, and above the tab bar on a phone) shows what plays and pauses or
// stops it. It stays tiny: the reader and its player load only with the Quran,
// and hand their controls over through `nowPlaying`.

export interface NowPlayingState { label: string; paused: boolean }
interface Controls { toggle(): void; stop(): void }

let current: NowPlayingState | null = null;
let controls: Controls | null = null;
const listeners = new Set<() => void>();

export const nowPlaying = {
  get: (): NowPlayingState | null => current,
  set(state: NowPlayingState | null, with_?: Controls): void {
    current = state;
    if (with_) controls = with_;
    for (const fn of listeners) fn();
  },
  toggle: (): void => controls?.toggle(),
  stop: (): void => controls?.stop(),
  subscribe(fn: () => void): () => void { listeners.add(fn); return () => listeners.delete(fn); },
};

@customElement("quran-now-playing")
export class QuranNowPlaying extends TailwindElement {
  /** The collapsed sidebar: the pause button alone. */
  @property({ type: Boolean }) compact = false;
  @state() private tick = 0;
  private off?: () => void;
  private rerender = (): void => { this.tick++; };

  override connectedCallback(): void {
    super.connectedCallback();
    this.off = nowPlaying.subscribe(this.rerender);
  }
  override disconnectedCallback(): void {
    this.off?.();
    super.disconnectedCallback();
  }

  override render() {
    const now = nowPlaying.get();
    if (!now) return nothing;
    const label = now.paused ? "Resume recitation" : "Pause recitation";
    const toggle = html`<button type="button" class="qnp-button" aria-label=${label} title=${label} @click=${() => nowPlaying.toggle()}>
      <sc-icon name=${now.paused ? "lucide-play" : "lucide-pause"}></sc-icon></button>`;
    if (this.compact) return html`<div class="qnp is-compact">${toggle}</div>`;
    return html`<div class="qnp" role="group" aria-label="Quran recitation">
      <a class="qnp-label" href="#/tools/quran" title="Open the Quran">${appIconSrc("quran") ? html`<img src=${appIconSrc("quran")!} alt="" />` : nothing}<span>${now.label}</span></a>
      ${toggle}
      <button type="button" class="qnp-button" aria-label="Stop recitation" title="Stop recitation" @click=${() => nowPlaying.stop()}><sc-icon name="lucide-x"></sc-icon></button>
    </div>`;
  }
}
