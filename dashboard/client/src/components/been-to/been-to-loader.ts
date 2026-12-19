import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";

// Keep the map, projection, flag CSS and place catalogue out of Mana's first load.
@customElement("been-to-loader")
export class BeenToLoader extends TailwindElement {
  @state() private ready = false;
  @state() private failed = false;
  override connectedCallback(): void { super.connectedCallback(); void this.load(); }
  private async load(): Promise<void> {
    this.failed = false;
    try { await import("./been-to-section"); this.ready = true; }
    catch { this.failed = true; }
  }
  override render() {
    return this.ready ? html`<been-to-section class="flex flex-col flex-1 min-h-0"></been-to-section>`
      : html`<div class="flex-1 grid place-items-center text-sm" role="status">${this.failed
        ? html`<button class="rounded-lg p-3 hover:bg-hover" @click=${() => void this.load()}>Could not load Been to. Retry</button>`
        : html`<span>Loading your map…</span>`}</div>${nothing}`;
  }
}
