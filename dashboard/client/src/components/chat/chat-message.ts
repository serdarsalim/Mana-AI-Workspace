// One chat row. User messages render as plain text in a right-aligned bubble;
// mentor messages render as sanitized markdown, unboxed, full column width.
// Error rows get a distinct accent.
//
// The bubble is dumb — it owns no streaming state. The live mentor bubble
// during an in-flight SSE reply is held by <chat-pane> as a direct DOM
// reference so we can append text deltas without re-rendering the whole list.

import { html, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { renderMarkdown } from "@/lib/markdown";
import { TailwindElement } from "@/base/tailwind-element";
import { openPicture } from "@/lib/picture-viewer";
import { findPublisherReference } from "@/lib/publisher-references";
import type { GroupSide } from "@shared/types";
import type { MessageAttachment } from "./types";

export type ChatRole = "user" | "mentor" | "error";

@customElement("chat-message")
export class ChatMessage extends TailwindElement {
  @property() chatRole: ChatRole = "user";
  @property() content = "";
  @property({ type: Array }) attachments: MessageAttachment[] = [];
  /** What somebody else wrote that came with a message from WhatsApp: what he replied to, or passed on. */
  @property({ attribute: false }) quoted: string[] = [];
  @property({ attribute: false }) forwarded: string[] = [];
  /** In a group chat: who gives this answer. */
  @property({ attribute: false }) speaker: { side: GroupSide; name: string } | null = null;
  /** Why the answer didn't come, or broke off. */
  @property() problem = "";
  /** The long ones shown whole. */
  @state() private whole = false;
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
          aria-label=${`${this.speaker?.name ?? "Mana"} is thinking`}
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

  /** A passage longer than LONG shows its first START characters or so, with a button for the rest. */
  private static readonly LONG = 480;
  private static readonly START = 300;

  private renderPassages(): TemplateResult | null {
    const all = [...this.quoted.map((text) => ["Replying to", text] as const), ...this.forwarded.map((text) => ["Forwarded", text] as const)];
    if (!all.length) return null;
    const long = all.some(([, text]) => text.length > ChatMessage.LONG);
    return html`${all.map(([label, text]) => html`<div class="chat-passage">
        <span class="chat-passage-label">${label}</span>
        <span class="whitespace-pre-wrap break-words">${this.whole || text.length <= ChatMessage.LONG ? text : `${text.slice(0, ChatMessage.START).replace(/\s+\S*$/, "")}…`}</span>
      </div>`)}
      ${long ? html`<button type="button" class="chat-passage-more" @click=${() => { this.whole = !this.whole; }}>${this.whole ? "Show less" : "Show all"}</button>` : null}`;
  }

  private renderAttachments(): TemplateResult | null {
    if (!this.attachments?.length) return null;
    return html`
      <div class="mt-2 flex flex-wrap gap-2">
        ${this.attachments.map(
          (a) => html`
            <button type="button" class="cursor-zoom-in rounded-lg" aria-label="Open picture" @click=${() => openPicture(a.url)}>
              <img src="${a.url}" loading="lazy" class="max-h-48 rounded-lg border border-line" alt="" />
            </button>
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
          @click=${(e: MouseEvent) => { if (this.openPublisherReference(e.target)) e.preventDefault(); }}
          @keydown=${(e: KeyboardEvent) => {
            if ((e.key === "Enter" || e.key === " ") && this.openPublisherReference(e.target)) e.preventDefault();
          }}>
          ${this.speaker ? html`<div class="chat-speaker is-${this.speaker.side}">${this.speaker.name}</div>` : null}
          ${this.problem && !this.content ? null : this.renderBody()}
          ${this.problem ? html`<p class="chat-problem">${this.problem === "stopped" ? "Stopped." : `${this.content ? "Broke off" : "No answer"}: ${this.problem}`}</p>` : null}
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
    const passages = this.quoted.length + this.forwarded.length > 0;
    return html`
      <div class="flex flex-col items-end">
        <div class="chat-user-bubble px-4 py-2.5 rounded-2xl max-w-[85%] text-base leading-[1.6]">
          ${this.renderPassages()}
          ${passages && /^\[a (quoted|forwarded) message\]$/.test(this.content) ? null : this.renderBody()}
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
