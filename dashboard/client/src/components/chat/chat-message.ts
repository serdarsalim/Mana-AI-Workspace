// One chat row. User messages render as plain text in a right-aligned bubble;
// mentor messages render as sanitized markdown, unboxed, full column width.
// Error rows get a distinct accent.
//
// The bubble is dumb — it owns no streaming state. The live mentor bubble
// during an in-flight SSE reply is held by <chat-pane> as a direct DOM
// reference so we can append text deltas without re-rendering the whole list.

import { html, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { renderMarkdown } from "@/lib/markdown";
import { TailwindElement } from "@/base/tailwind-element";
import { findPublisherReference } from "@/lib/publisher-references";
import type { MessageAttachment } from "./types";

export type ChatRole = "user" | "mentor" | "error";

// Click-to-zoom overlay for chat images. Mounted on <body> (not the shadow
// root) so it's never clipped by chat-pane overflow/transforms and always
// covers the viewport. Click anywhere or press Esc to dismiss.
function openLightbox(url: string): void {
  if (!url) return;
  const overlay = document.createElement("div");
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;" +
    "background:rgba(0,0,0,.82);cursor:zoom-out;padding:2rem;opacity:0;transition:opacity .12s ease;";
  const img = document.createElement("img");
  img.src = url;
  img.style.cssText =
    "max-width:95vw;max-height:95vh;object-fit:contain;border-radius:8px;box-shadow:0 10px 40px rgba(0,0,0,.5);";
  overlay.appendChild(img);
  const close = (): void => {
    overlay.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") close();
  };
  overlay.addEventListener("click", close);
  document.addEventListener("keydown", onKey);
  document.body.appendChild(overlay);
  requestAnimationFrame(() => {
    overlay.style.opacity = "1";
  });
}

@customElement("chat-message")
export class ChatMessage extends TailwindElement {
  @property() chatRole: ChatRole = "user";
  @property() content = "";
  @property({ type: Array }) attachments: MessageAttachment[] = [];
  // True only for the live mentor bubble of an in-flight turn. The thinking
  // dots show solely while pending; a persisted empty mentor row renders blank
  // instead of spinning forever.
  @property({ type: Boolean }) pending = false;
  @property({ type: Boolean }) publisherReferences = false;
  private referenceFrame: number | null = null;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.referenceFrame != null) cancelAnimationFrame(this.referenceFrame);
  }

  override updated(): void {
    if (this.referenceFrame != null) cancelAnimationFrame(this.referenceFrame);
    this.referenceFrame = requestAnimationFrame(() => {
      this.referenceFrame = null;
      this.markPublisherReferences();
    });
  }

  private markPublisherReferences(): void {
    const root = this.querySelector<HTMLElement>(".chat-md");
    if (!root) return;
    for (const old of Array.from(root.querySelectorAll<HTMLElement>(".chat-draft-ref"))) {
      old.replaceWith(document.createTextNode(old.textContent ?? ""));
    }
    root.normalize();
    if (!this.publisherReferences || this.chatRole !== "mentor") return;
    const draft = document.querySelector<HTMLTextAreaElement>("publisher-editor textarea[data-draft-body]")?.value ?? "";
    if (!draft) return;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.parentElement?.closest("a, code, pre, .chat-draft-ref")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
    });
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);

    for (const node of nodes) {
      const text = node.data;
      const matches = Array.from(text.matchAll(/["“]([^"“”\n]{4,320})["”]/g))
        .filter((match) => match[1] && findPublisherReference(draft, match[1]));
      if (!matches.length) continue;
      const fragment = document.createDocumentFragment();
      let cursor = 0;
      for (const match of matches) {
        const at = match.index ?? 0;
        fragment.append(text.slice(cursor, at));
        const ref = document.createElement("span");
        ref.className = "chat-draft-ref";
        const reference = match[1];
        if (!reference) continue;
        ref.dataset.publisherReference = reference;
        ref.tabIndex = 0;
        ref.setAttribute("role", "link");
        ref.setAttribute("aria-label", `Show “${reference}” in the Publisher draft`);
        ref.title = "Show this in the draft";
        ref.textContent = match[0];
        fragment.append(ref);
        cursor = at + match[0].length;
      }
      fragment.append(text.slice(cursor));
      node.replaceWith(fragment);
    }
  }

  /** A suggested reply (a markdown link to "#ask", used by the website's
   *  scripted Mana): send its label as the next message. */
  private sendSuggestion(target: EventTarget | null): boolean {
    const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href="#ask"]') : null;
    const text = link?.textContent?.trim();
    if (!text) return false;
    document.dispatchEvent(new CustomEvent("mana-chat-ask", { detail: { text } }));
    return true;
  }

  private openPublisherReference(target: EventTarget | null): boolean {
    const ref = target instanceof Element ? target.closest<HTMLElement>(".chat-draft-ref") : null;
    const text = ref?.dataset.publisherReference;
    if (!text) return false;
    document.dispatchEvent(new CustomEvent("publisher-reference", { detail: { text } }));
    return true;
  }

  private renderBody(): TemplateResult | string {
    if (!this.content) {
      if (this.chatRole === "mentor" && this.pending) {
        return html`<span
          class="thinking inline-flex items-center gap-1 text-muted"
          aria-label="Mana is thinking"
          role="status"
        >
          <span class="thinking-dot"></span>
          <span class="thinking-dot"></span>
          <span class="thinking-dot"></span>
        </span>`;
      }
      return "";
    }
    if (this.chatRole === "mentor") {
      // Sanitized in renderMarkdown (raw HTML escaped, tags/attrs allowlisted),
      // which is what makes unsafeHTML acceptable here.
      return html`<div class="chat-md">${unsafeHTML(renderMarkdown(this.content))}</div>`;
    }
    // User + error: plain text, preserve newlines.
    return html`<span class="whitespace-pre-wrap break-words">${this.content}</span>`;
  }

  private renderAttachments(): TemplateResult | null {
    if (!this.attachments?.length) return null;
    return html`
      <div class="mt-2 flex flex-wrap gap-2">
        ${this.attachments.map(
          (a) => html`
            <img
              src="${a.url}"
              loading="lazy"
              class="max-h-48 rounded-lg border border-line cursor-zoom-in"
              alt=""
              @click=${() => openLightbox(a.url)}
            />
          `,
        )}
      </div>
    `;
  }

  override render() {
    // User = soft-blue bubble on the right (claude.ai style).
    // Mentor = plain text, no bubble, full width of the reading column.
    // Error = subtle red text, no bubble.
    // 16px / ~1.6 line height everywhere: 16px also stops iOS zooming in.
    if (this.chatRole === "mentor") {
      return html`
        <div class="text-ink text-base leading-[1.65] max-w-full min-w-0 break-words"
          @click=${(e: MouseEvent) => { if (this.sendSuggestion(e.target) || this.openPublisherReference(e.target)) e.preventDefault(); }}
          @keydown=${(e: KeyboardEvent) => {
            if ((e.key === "Enter" || e.key === " ") && this.openPublisherReference(e.target)) e.preventDefault();
          }}>
          ${this.renderBody()}
          ${this.renderAttachments()}
        </div>
      `;
    }
    if (this.chatRole === "error") {
      return html`
        <div class="text-red-500 text-base leading-[1.6] italic">
          ${this.renderBody()}
        </div>
      `;
    }
    // User. Colours are the --chat-user-* tokens (light/dark in tokens.css).
    return html`
      <div class="flex flex-col items-end">
        <div class="chat-user-bubble px-4 py-2.5 rounded-2xl max-w-[85%] text-base leading-[1.6]">
          ${this.renderBody()}
          ${this.renderAttachments()}
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "chat-message": ChatMessage;
  }
}
