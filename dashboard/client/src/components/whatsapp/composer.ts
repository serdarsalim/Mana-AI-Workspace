// The chat composer WhatsApp's screen and the website's visitor chat share: one pill on the chat paper, the
// text inside it and the round send button inside it on the right (styles in chat-ui.css).
import { html, nothing, type TemplateResult } from "lit";

/** The composer, from the shared chat design (an Inbox and agent test): one pill on the chat paper,
 *  the text inside it and the round send button inside it on the right. tool: a button before Send. */
export function composer(o: { placeholder: string; label: string; busy: boolean; canSend: boolean; max: number; chars: number; tool?: TemplateResult | typeof nothing; onInput: () => void; onKey: (e: KeyboardEvent) => void; onSend: () => void }) {
  return html`<div class="vc-compose">
    <textarea class="vc-input" rows="1" maxlength=${o.max} placeholder=${o.placeholder} aria-label=${o.label}
      @input=${o.onInput} @keydown=${o.onKey}></textarea>
    ${o.chars >= o.max * 0.8 ? html`<span class="vc-count ${o.chars >= o.max ? "is-full" : ""}" aria-live="polite">${o.chars} / ${o.max}</span>` : nothing}
    ${o.tool ?? nothing}
    <button type="button" class="vc-send" aria-label="Send" ?disabled=${o.busy || !o.canSend} @click=${o.onSend}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3.4 20.4l17.45-7.48a1 1 0 0 0 0-1.84L3.4 3.6a.993.993 0 0 0-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z"/></svg>
    </button>
  </div>`;
}
