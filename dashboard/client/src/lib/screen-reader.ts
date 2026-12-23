// What a person can read on their screen, for the chat: the words on whatever is open, and the text they selected in it.
// The same for every tool, so a new one needs no wiring: it reads the page itself, in reading order, only what shows
// between its edges, through shadow roots and frames of Mana's own (a book's page is a frame inside one).
//
// What has no words in the page (the office's 3D floor, a map, a picture) reads as nothing.

/** Never read: the chat itself, and what asks not to be. */
export const SKIP = ".mana-chat-card, .mana-chat-head, [data-ui-driver-skip]";
export const MAX_TEXT = 6000;
export const MAX_SELECTED = 4000;
export const MAX_AROUND = 280;

// A library may close its shadow root (foliate-js, the book engine, does), which hides its page from the rest of Mana.
// Noted as it is made, so this module, loaded with the app's shell, can read there too.
const closed = new WeakMap<Element, ShadowRoot>();
const attach = Element.prototype.attachShadow;
Element.prototype.attachShadow = function (this: Element, init: ShadowRootInit): ShadowRoot {
  const root = attach.call(this, init);
  if (init.mode === "closed") closed.set(this, root);
  return root;
};
export const shadowOf = (el: Element): ShadowRoot | null => el.shadowRoot ?? closed.get(el) ?? null;

/** A frame's page when it's Mana's own, else null. */
export function frameDoc(el: Element): Document | null {
  if (el.tagName !== "IFRAME") return null;
  try { return (el as HTMLIFrameElement).contentDocument; } catch { return null; }
}

interface Box { left: number; top: number; right: number; bottom: number }
const meet = (a: Box, b: Box): Box => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
const empty = (b: Box): boolean => b.right - b.left < 1 || b.bottom - b.top < 1;

const NEVER = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "svg", "CANVAS", "VIDEO", "AUDIO", "SELECT", "TEXTAREA", "INPUT"]);
const INLINE = /^(inline|contents|ruby)/;

/** The words showing on screen, a line per block. cut: more of them than max. */
export function screenText(max = MAX_TEXT, root: Element = document.body): { text: string; cut: boolean } {
  let out = "";
  let cut = false;
  const line = () => { if (out && !out.endsWith("\n")) out += "\n"; };

  // at: where this document's own corner sits on the screen, which a frame's boxes are measured from.
  const visit = (node: Node, clip: Box, at: { x: number; y: number }): void => {
    if (cut) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.nodeValue ?? "";
      if (!raw.trim()) { if (raw && out && !/\s$/.test(out)) out += " "; return; }
      const range = node.ownerDocument!.createRange();
      range.selectNodeContents(node);
      const shows = Array.from(range.getClientRects()).some((r) => !empty(meet(clip, { left: r.left + at.x, top: r.top + at.y, right: r.right + at.x, bottom: r.bottom + at.y })));
      if (!shows) return;
      out += (/\s$/.test(out) ? raw.trimStart() : raw).replace(/\s+/g, " ");
      if (out.length > max) { out = out.slice(0, max); cut = true; }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) { for (const c of Array.from(node.childNodes)) visit(c, clip, at); return; }
    const el = node as Element;
    if (NEVER.has(el.tagName) || el.matches(SKIP)) return;
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (!style || style.display === "none" || style.visibility === "hidden" || Number(style.opacity) <= 0.05) return;
    let inner = clip;
    const r = el.getBoundingClientRect();
    const box: Box = { left: r.left + at.x, top: r.top + at.y, right: r.right + at.x, bottom: r.bottom + at.y };
    const doc = frameDoc(el);
    if (doc || /(auto|scroll|hidden|clip)/.test(`${style.overflowX} ${style.overflowY}`)) {
      // The page's own root clips nothing: its overflow belongs to the window.
      if (doc || (el !== el.ownerDocument.body && el !== el.ownerDocument.documentElement)) inner = meet(clip, box);
      if (empty(inner)) return;
    }
    const block = !INLINE.test(style.display);
    if (block) line();
    if (doc?.body) visit(doc.body, inner, { x: box.left + el.clientLeft, y: box.top + el.clientTop });
    else for (const c of Array.from((shadowOf(el) ?? el).childNodes)) {
      // What a shadow root lets through from outside.
      if (c instanceof HTMLSlotElement) for (const s of c.assignedNodes({ flatten: true })) visit(s, inner, at);
      else visit(c, inner, at);
    }
    if (block) line();
  };
  visit(root, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, { x: 0, y: 0 });
  const text = out.replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").replace(/\n{2,}/g, "\n").trim();
  return { text, cut };
}

/** Every page of Mana's own showing in a frame, however deep. */
export function* frames(root: ParentNode = document): Generator<Document> {
  for (const el of Array.from(root.querySelectorAll("*"))) {
    if (el.matches(SKIP)) continue;
    const doc = frameDoc(el);
    if (doc) { yield doc; yield* frames(doc); }
    const shadow = shadowOf(el);
    if (shadow) yield* frames(shadow);
  }
}

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The paragraph a selection sits in, when it says more than the selection: "what does this mean here". */
export function around(range: Range, text: string): string {
  let el: Element | null = range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  const view = el?.ownerDocument.defaultView;
  while (el && view && INLINE.test(view.getComputedStyle(el).display)) el = el.parentElement;
  const all = squash(el?.textContent ?? "");
  const own = squash(text);
  if (!own || own.length >= MAX_AROUND || all.length <= own.length + 2) return "";
  if (all.length <= MAX_AROUND) return all;
  // A long block: the words on both sides of it.
  const i = all.indexOf(own);
  if (i < 0) return "";
  const side = Math.floor((MAX_AROUND - own.length) / 2);
  const from = Math.max(0, i - side);
  return `${from ? "…" : ""}${all.slice(from, from + MAX_AROUND).trim()}…`;
}

export interface Selected { text: string; around: string; range: Range; doc: Document }

/** What is selected in a document, or null. Text in a field isn't a selection of the page's. */
export function selectedIn(doc: Document): Selected | null {
  const sel = doc.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const text = sel.toString().trim().slice(0, MAX_SELECTED);
  if (!text) return null;
  const range = sel.getRangeAt(0).cloneRange();
  return { text, around: around(range, text), range, doc };
}

/** A selection standing in one of the frames: a frame tells the page nothing when it changes, so it's looked for. */
export function selectedInFrames(): Selected | null {
  for (const doc of frames()) {
    const s = selectedIn(doc);
    if (s) return s;
  }
  return null;
}
