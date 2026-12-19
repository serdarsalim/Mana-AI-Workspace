import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";

// Keep the reader and its Arabic font out of Mana's first load.
@customElement("quran-loader")
export class QuranLoader extends TailwindElement {
  @state() private ready = false;
  @state() private failed = false;
  override connectedCallback(): void { super.connectedCallback(); void this.load(); }
  private async load(): Promise<void> {
    this.failed = false;
    try { await import("./quran-section"); this.ready = true; }
    catch { this.failed = true; }
  }
  override render() {
    return this.ready ? html`<quran-section class="flex flex-col flex-1 min-h-0"></quran-section>`
      : html`<div class="flex-1 grid place-items-center text-sm" role="status">${this.failed
        ? html`<button class="rounded-lg p-3 hover:bg-hover" @click=${() => void this.load()}>Could not load the Quran. Retry</button>`
        : html`<span>Opening the Quran…</span>`}</div>`;
  }
}
