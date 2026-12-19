// Chip strip above the composer showing pending uploads. Pure presentation:
// receives `items` as a prop and emits `remove` (detail: localId) when the
// user clicks an X. The composer owns the actual TrayAttachment list.

import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import type { TrayAttachment } from "./types";

@customElement("attachment-tray")
export class AttachmentTray extends TailwindElement {
  @property({ type: Array }) items: TrayAttachment[] = [];

  private onRemove(localId: string): void {
    this.dispatchEvent(
      new CustomEvent("remove", { detail: { localId }, bubbles: true, composed: true }),
    );
  }

  private isPdf(a: TrayAttachment): boolean {
    return a.file?.type === "application/pdf" || (a.dataUrl?.startsWith("data:application/pdf") ?? false) || (a.url?.endsWith(".pdf") ?? false);
  }

  private isSheet(a: TrayAttachment): boolean {
    return /\.(xlsx|xls|csv)$/i.test(a.file?.name ?? "") || /\.(xlsx|xls|csv)$/i.test(a.url ?? "");
  }

  override render() {
    if (!this.items.length) return html``;
    return html`
      <div class="flex flex-wrap gap-2 px-3 py-2 border-t border-line bg-bg">
        ${this.items.map(
          (a) => html`
            <div
              class="relative w-16 h-16 rounded border border-line overflow-hidden bg-surface ${a.uploaded
                ? ""
                : "opacity-60"}"
              title="${a.file?.name ?? (a.ephemeral ? "ephemeral (pasted)" : "persistent")}"
            >
              ${this.isPdf(a)
                ? html`<div class="w-full h-full flex flex-col items-center justify-center gap-0.5 text-red-500/80">
                    <span class="text-lg leading-none">📄</span><span class="text-[9px] font-semibold">PDF</span>
                  </div>`
                : this.isSheet(a)
                ? html`<div class="w-full h-full flex flex-col items-center justify-center gap-0.5 text-green-600/80">
                    <span class="text-lg leading-none">📊</span><span class="text-[9px] font-semibold">SHEET</span>
                  </div>`
                : html`<img src="${a.dataUrl || a.url || ""}" alt="" class="w-full h-full object-cover" />`}
              ${a.uploaded
                ? null
                : html`<div
                    class="absolute inset-0 flex items-center justify-center text-[10px] text-muted bg-bg/40"
                  >
                    …
                  </div>`}
              <button
                type="button"
                class="absolute top-0 right-0 w-5 h-5 flex items-center justify-center text-xs text-ink bg-bg/80 hover:bg-red-500/80 hover:text-white rounded-bl"
                aria-label="Remove"
                @click=${() => this.onRemove(a.localId)}
              >
                ×
              </button>
            </div>
          `,
        )}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "attachment-tray": AttachmentTray;
  }
}
