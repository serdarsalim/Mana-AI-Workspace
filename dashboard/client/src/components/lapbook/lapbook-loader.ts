import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";

// Keep the picture book's player out of Mana's first load.
@customElement("lapbook-loader")
export class LapbookLoader extends TailwindElement {
  @state() private ready = false;
  @state() private failed = false;
  override connectedCallback(): void { super.connectedCallback(); void this.load(); }
  private async load(): Promise<void> {
    this.failed = false;
    try { await import("./lapbook-section"); this.ready = true; }
    catch { this.failed = true; }
  }
  override render() {
    return this.ready ? html`<lapbook-section class="flex flex-col flex-1 min-h-0"></lapbook-section>`
      : html`<div class="flex-1 grid place-items-center text-sm" role="status">${this.failed
        ? html`<button class="rounded-lg p-3 hover:bg-hover" @click=${() => void this.load()}>Couldn't open Lap Book. Retry</button>`
        : html`<span>Opening Lap Book…</span>`}</div>`;
  }
}
