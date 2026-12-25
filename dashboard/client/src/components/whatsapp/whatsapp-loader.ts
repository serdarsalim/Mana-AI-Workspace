import { html } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";

// The WhatsApp panel, loaded only when it opens: it's the owner's alone, so nobody else's first load carries it.
@customElement("whatsapp-loader")
export class WhatsappLoader extends TailwindElement {
  @property({ type: Boolean }) assistant = false;
  /** On the desktop his chat with Mana has a window of its own: the Mana row brings that forward. */
  @property({ type: Boolean }) aside = false;
  @state() private ready = false;
  @state() private failed = false;
  override connectedCallback(): void { super.connectedCallback(); void this.load(); }
  private async load(): Promise<void> {
    this.failed = false;
    try {
      await import("./whatsapp-section");
      this.ready = true;
    } catch { this.failed = true; }
  }
  async openAssistant(): Promise<void> {
    if (!this.ready) await this.load();
    await this.updateComplete;
    await this.querySelector("whatsapp-section")?.openAssistant();
  }
  override render() {
    if (!this.ready) {
      return html`<div class="flex-1 grid place-items-center text-sm" role="status">${this.failed
        ? html`<button class="rounded-lg p-3 hover:bg-hover" @click=${() => void this.load()}>Couldn't load ManaMeet. Retry</button>`
        : html`<span>Loading…</span>`}</div>`;
    }
    return html`<whatsapp-section class="flex flex-col flex-1 min-h-0" .assistant=${this.assistant} .aside=${this.aside}></whatsapp-section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "whatsapp-loader": WhatsappLoader;
  }
}
