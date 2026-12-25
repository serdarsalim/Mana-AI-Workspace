// Inline markdown for one-line rows (weekly tasks, ideas).
//
// Deliberately tiny: links, bold, italic, code, strikethrough, and @name for one
// of his WhatsApp chats (lib/chat-mentions.ts). No block-level
// markdown (headings, lists) — these rows are single lines and the raw text is
// what the user edits when they click the row, so anything we render has to be
// something they'd plausibly type inline.

import { html, type TemplateResult } from "lit";
import { chatHref, findMentions } from "@/lib/chat-mentions";
import { chatNames } from "@/lib/chat-names";

// [label](url) | [label][url] | bare url | **bold** | *italic* / _italic_ | `code` | ~~strike~~
// [label][url] is a common slip for [label](url); it renders as the same link.
const INLINE_RE =
  /\[([^\]]+)\]\((https?:\/\/[^)]+)\)|\[([^\]]+)\]\[(https?:\/\/[^\]\s]+)\]|https?:\/\/[^\s]+|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*\n]+)\*|_([^_\n]+)_|`([^`]+)`/g;

/** Plain text between the marks, with each @name that names one of his chats as a link to it, shown by the chat's
 *  own name. It opens in this tab: it's a page of Mana's. */
function withMentions(text: string): (TemplateResult | string)[] {
  if (!text.includes("@")) return [text];
  const out: (TemplateResult | string)[] = [];
  let at = 0;
  for (const m of findMentions(text, chatNames())) {
    if (m.start > at) out.push(text.slice(at, m.start));
    out.push(html`<a
      href=${chatHref(m.name)}
      data-mention
      title="Open the WhatsApp chat"
      class="underline opacity-70 hover:opacity-100"
      @click=${(e: Event) => e.stopPropagation()}
      >${m.name}</a
    >`);
    at = m.end;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export function renderInlineMarkdown(text: string): (TemplateResult | string)[] {
  const parts: (TemplateResult | string)[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let linkIndex = 0;
  INLINE_RE.lastIndex = 0;
  while ((m = INLINE_RE.exec(text)) !== null) {
    if (m.index > last) parts.push(...withMentions(text.slice(last, m.index)));
    const [, label1, url1, label2, url2, bold, strike, ital1, ital2, code] = m;
    const linkLabel = label1 ?? label2;
    if (linkLabel || m[0].startsWith("http")) {
      const url = linkLabel ? (url1 ?? url2)! : m[0];
      parts.push(
        html`<a
          href=${url}
          data-link-index=${linkIndex++}
          target="_blank"
          rel="noopener noreferrer"
          class="underline opacity-70 hover:opacity-100"
          @click=${(e: Event) => e.stopPropagation()}
          >${linkLabel ?? url}</a
        >`,
      );
    } else if (bold) {
      parts.push(html`<strong class="font-semibold">${bold}</strong>`);
    } else if (strike) {
      parts.push(html`<s class="opacity-70">${strike}</s>`);
    } else if (ital1 || ital2) {
      parts.push(html`<em class="italic">${ital1 ?? ital2}</em>`);
    } else if (code) {
      parts.push(
        html`<code
          class="font-mono text-[0.85em] px-1 py-0.5 rounded"
          style="background:color-mix(in srgb, var(--color-muted) 15%, transparent);"
          >${code}</code
        >`,
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(...withMentions(text.slice(last)));
  return parts;
}

/** The links in a one-line row's text, in the order renderInlineMarkdown draws them. */
export function findLinks(text: string): { start: number; end: number; label: string; url: string }[] {
  const out: { start: number; end: number; label: string; url: string }[] = [];
  let m: RegExpExecArray | null;
  INLINE_RE.lastIndex = 0;
  while ((m = INLINE_RE.exec(text)) !== null) {
    const label = m[1] ?? m[3];
    if (label) out.push({ start: m.index, end: m.index + m[0].length, label, url: (m[2] ?? m[4])! });
    else if (m[0].startsWith("http")) out.push({ start: m.index, end: m.index + m[0].length, label: "", url: m[0] });
  }
  return out;
}

/** Rewrites link number `index` in `text` as [label](url). An empty label keeps
 *  the bare URL; an empty URL leaves just the label (the link is removed). */
/** The text as he reads it: each link by its label, without its address. A bare address stays as it is. */
export function plainText(text: string): string {
  let out = text;
  for (const l of findLinks(text).reverse()) if (l.label) out = out.slice(0, l.start) + l.label + out.slice(l.end);
  return out;
}

export function replaceLink(text: string, index: number, label: string, url: string): string {
  const link = findLinks(text)[index];
  if (!link) return text;
  const name = label.replace(/[[\]]/g, "").trim();
  const href = url.trim().replace(/\(/g, "%28").replace(/\)/g, "%29");
  const next = !href ? name : !name ? href : `[${name}](${href})`;
  return text.slice(0, link.start) + next + text.slice(link.end);
}

// Select some text in a one-line field, paste a URL, and the selection becomes
// [text](url) instead of being replaced by the URL. Same gesture as Notes,
// Slack and Notion. Anything else pastes normally. Fires `input` so fields
// that mirror their value into state stay in sync.
export function pasteAsLink(e: ClipboardEvent): void {
  const el = e.target as HTMLInputElement | HTMLTextAreaElement;
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? 0;
  if (start === end) return;
  const url = (e.clipboardData?.getData("text/plain") ?? "").trim();
  if (!/^https?:\/\/\S+$/.test(url)) return;
  const label = el.value.slice(start, end).replace(/[[\]]/g, "");
  if (!label.trim()) return;
  e.preventDefault();
  // Parens would end the [label](url) match early in renderInlineMarkdown.
  const safe = url.replace(/\(/g, "%28").replace(/\)/g, "%29");
  el.setRangeText(`[${label}](${safe})`, start, end, "end");
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
