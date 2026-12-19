// Markdown → safe HTML for chat replies.
//
// Two layers, because the text comes from a model that can echo anything it
// read (a web page, a vault file):
//   1. Raw HTML in the markdown is escaped, not rendered, so a reply quoting
//      `<script>` or `<img onerror>` shows the characters, like claude.ai does.
//   2. The rendered HTML goes through a small allowlist: known tags only, no
//      event handlers or styles, links limited to http(s)/mailto/relative.
// Every link opens in a new tab so a click never navigates the cockpit away.

import { Marked } from "marked";

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Own instance: the Notes and Settings screens use the global `marked` with
// their own expectations, and this must not change them.
const md = new Marked({
  gfm: true,
  renderer: {
    html(token) {
      return escapeHtml(token.text);
    },
  },
});

const ALLOWED_TAGS = new Set([
  "p", "br", "hr", "strong", "b", "em", "i", "del", "s", "code", "pre", "kbd", "sup", "sub",
  "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "a", "img",
  "table", "thead", "tbody", "tr", "th", "td", "input", "span",
]);
// Dropped together with their contents.
const DROP_WITH_CONTENT = new Set(["script", "style", "iframe", "object", "embed", "template", "noscript", "svg", "math", "form", "textarea", "select", "button"]);

const SAFE_URL = /^(https?:|mailto:|\/|#|\.{0,2}\/)/i;
const SAFE_IMG = /^(https?:|\/|data:image\/(png|jpe?g|gif|webp);)/i;

function cleanAttrs(el: Element): void {
  const tag = el.tagName.toLowerCase();
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    const value = attr.value.trim();
    let keep = false;
    if (tag === "a" && name === "href") keep = SAFE_URL.test(value);
    else if (tag === "a" && name === "title") keep = true;
    else if (tag === "img" && name === "src") keep = SAFE_IMG.test(value);
    else if (tag === "img" && (name === "alt" || name === "title")) keep = true;
    else if (tag === "ol" && name === "start") keep = /^\d+$/.test(value);
    else if ((tag === "th" || tag === "td") && name === "align") keep = /^(left|right|center)$/.test(value);
    else if (tag === "code" && name === "class") keep = /^language-[\w+-]+$/.test(value);
    else if (tag === "input" && (name === "type" || name === "checked" || name === "disabled")) keep = name !== "type" || value === "checkbox";
    if (!keep) el.removeAttribute(attr.name);
  }
  // A link to a page of this app ("#/tools/blog") opens it here; anything else opens a new tab.
  if (tag === "a" && !(el.getAttribute("href") ?? "").startsWith("#/")) {
    el.setAttribute("target", "_blank");
    el.setAttribute("rel", "noopener noreferrer");
  }
  // GFM task-list boxes are display-only.
  if (tag === "input") el.setAttribute("disabled", "");
}

export function sanitizeHtml(dirty: string): string {
  const tpl = document.createElement("template");
  tpl.innerHTML = dirty;
  const walk = (node: ParentNode): void => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName.toLowerCase();
      if (DROP_WITH_CONTENT.has(tag)) {
        child.remove();
        continue;
      }
      walk(child);
      if (!ALLOWED_TAGS.has(tag) || (tag === "input" && child.getAttribute("type") !== "checkbox")) {
        // Unknown tag: keep its text, lose the element.
        child.replaceWith(...Array.from(child.childNodes));
        continue;
      }
      cleanAttrs(child);
    }
  };
  walk(tpl.content);
  return tpl.innerHTML;
}

export function renderMarkdown(src: string): string {
  return sanitizeHtml(md.parse(src, { async: false }) as string);
}
