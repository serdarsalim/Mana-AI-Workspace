/*
 * Vendored from Shoelace (https://github.com/shoelace-style/shoelace)
 * Licensed under Apache License 2.0
 * Modified for the Mana cockpit: renamed to sc-*, stripped unused deps.
 *
 * Minimal Lit re-implementation. Uses the native <dialog> element for
 * accessibility (focus trap, ESC handling, backdrop). Preserves Shoelace's
 * public surface: `open` property, `show()`/`hide()`, `sl-show`/`sl-hide`
 * events (renamed to `sc-show`/`sc-hide`), and label/header/footer slots.
 * TODO: vendor Shoelace's animation-registry to support enter/exit animations.
 */
import { LitElement, html, css } from "lit";
import { customElement, property, query } from "lit/decorators.js";

@customElement("sc-dialog")
export class ScDialog extends LitElement {
  static override styles = css`
    :host {
      display: contents;
    }
    dialog {
      border: none;
      padding: 0;
      border-radius: var(--sc-dialog-radius, 12px);
      /* Honor app theme tokens (set on <html data-theme>). */
      background: var(--surface, #ffffff);
      color: var(--ink, #111827);
      border: 1px solid var(--line, #e5e7eb);
      max-width: min(calc(100vw - 32px), var(--sc-dialog-width, 480px));
      width: 100%;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.25);
    }
    dialog::backdrop {
      background: rgba(0, 0, 0, 0.4);
    }
    .panel {
      display: flex;
      flex-direction: column;
      max-height: calc(100vh - 64px);
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 14px 16px;
      border-bottom: 1px solid var(--line, #e5e7eb);
    }
    .title {
      font-weight: 600;
      font-size: 15px;
      color: var(--ink, #111827);
    }
    .close {
      background: none;
      border: none;
      font-size: 18px;
      cursor: pointer;
      color: var(--muted, inherit);
      padding: 4px 8px;
      border-radius: 4px;
    }
    .close:hover {
      background: var(--hover, rgba(0, 0, 0, 0.06));
      color: var(--ink, inherit);
    }
    .body {
      padding: 16px;
      overflow: auto;
      color: var(--ink, inherit);
    }
    .footer {
      padding: 12px 16px;
      border-top: 1px solid var(--line, #e5e7eb);
      display: flex;
      gap: 8px;
      justify-content: flex-end;
    }
    .footer:empty {
      display: none;
    }
  `;

  @property({ type: Boolean, reflect: true }) open = false;
  @property() label = "";
  @property({ attribute: "no-header", type: Boolean }) noHeader = false;

  @query("dialog") private dialogEl!: HTMLDialogElement;

  override updated(changed: Map<string | number | symbol, unknown>) {
    if (changed.has("open")) {
      if (this.open) this.show();
      else this.hide();
    }
  }

  show() {
    if (!this.dialogEl) return;
    if (!this.dialogEl.open) {
      this.dialogEl.showModal();
      this.dispatchEvent(
        new CustomEvent("sc-show", { bubbles: true, composed: true }),
      );
    }
  }

  hide() {
    if (!this.dialogEl) return;
    if (this.dialogEl.open) {
      this.dialogEl.close();
      this.dispatchEvent(
        new CustomEvent("sc-hide", { bubbles: true, composed: true }),
      );
    }
  }

  private onClose = () => {
    this.open = false;
  };

  private onBackdropClick = (e: MouseEvent) => {
    if (e.target === this.dialogEl) {
      this.hide();
    }
  };

  override render() {
    return html`
      <dialog
        @close=${this.onClose}
        @click=${this.onBackdropClick}
        aria-label=${this.label}
      >
        <div class="panel">
          ${this.noHeader
            ? null
            : html`
                <header class="header">
                  <slot name="label">
                    <span class="title">${this.label}</span>
                  </slot>
                  <button
                    class="close"
                    type="button"
                    aria-label="Close"
                    @click=${() => this.hide()}
                  >
                    &times;
                  </button>
                </header>
              `}
          <div class="body"><slot></slot></div>
          <footer class="footer"><slot name="footer"></slot></footer>
        </div>
      </dialog>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sc-dialog": ScDialog;
  }
}
