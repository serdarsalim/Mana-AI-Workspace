import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";

// Keep the island and the ten kinds of stop out of Mana's first load.
@customElement("learn-loader")
export class LearnLoader extends TailwindElement {
  @state() private ready = false;
  @state() private failed = false;
  override connectedCallback(): void { super.connectedCallback(); void this.load(); }
  private async load(): Promise<void> {
    this.failed = false;
    try { await import("./learn-section"); this.ready = true; }
    catch { this.failed = true; }
  }
  override render() {
    return this.ready ? html`<learn-section class="flex flex-col flex-1 min-h-0"></learn-section>`
      : html`<div class="flex-1 grid place-items-center bg-[#4a76b8] text-sm text-white" role="status">${this.failed
        ? html`<button class="rounded-lg p-3 hover:bg-white/15" @click=${() => void this.load()}>Couldn't open Learn. Retry</button>`
        : html`<span>Opening Learn…</span>`}</div>`;
  }
}
