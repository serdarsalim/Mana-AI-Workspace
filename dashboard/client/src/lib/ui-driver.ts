// Mana's chat works the screen the person has in front of them (2026-12-06: "open
// 1984" stopped at Books because the chat could switch screens but not press
// anything on them). Four moves, the same for every tool, so a new tool needs
// no wiring: look (what's on screen: its words and its controls), click, type, scroll.
//
// The chat's MCP tools ask the cockpit, the cockpit sends the request down the
// live feed, the tab he's looking at runs it here and posts the answer back.
// The chat panel itself is never looked at or pressed. Pressing anything that
// deletes, sends or publishes needs `confirmed`, given only after his yes.

import { screenText, shadowOf, SKIP } from "./screen-reader";

const INTERACTIVE = [
  "button:not(select > button)", "a[href]", "input:not([type=hidden])", "textarea", "select", "summary", "[contenteditable=true]",
  "[role=button]", "[role=link]", "[role=tab]", "[role=menuitem]", "[role=option]", "[role=switch]",
  "[role=checkbox]", "[role=radio]", "[role=treeitem]", "[tabindex]:not([tabindex='-1'])",
].join(",");
const RISKY = /\b(delete|remove|trash|clear|send|publish|unpublish|reply|approve|discard|archive|empty|wipe|reset|sign out|log out|block|revoke|pay|transfer)\b/i;
const MAX_ITEMS = 150;

export type UiRequest =
  | { action: "look"; filter?: string }
  | { action: "click"; target: string; confirmed?: boolean }
  | { action: "type"; field: string; text: string; submit?: boolean }
  | { action: "scroll"; to: "up" | "down" | "top" | "bottom" | string };

type Item = { ref: string; kind: string; label: string; value?: string; state?: string; offscreen?: boolean };

// Refs from the last look, so "click e12" presses exactly what it saw.
let refs = new Map<string, Element>();

/** Every element under root, through shadow roots too. */
function* walk(root: ParentNode): Generator<Element> {
  for (const el of Array.from(root.querySelectorAll("*"))) {
    yield el;
    const shadow = shadowOf(el);
    if (shadow) yield* walk(shadow);
  }
}

function visible(el: Element): boolean {
  if (el.closest(SKIP)) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  const s = getComputedStyle(el);
  return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
}

const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

function labelOf(el: Element): string {
  const h = el as HTMLElement;
  const aria = el.getAttribute("aria-label") || (el.getAttribute("aria-labelledby") ? squash(document.getElementById(el.getAttribute("aria-labelledby")!)?.textContent) : "");
  if (aria) return squash(aria);
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const lab = el.labels?.[0]?.textContent || el.placeholder || el.name;
    if (lab) return squash(lab);
  }
  if (h.isContentEditable && el.getAttribute("contenteditable") === "true") {
    // A rich-text editor (a note): named by its placeholder, else "Editor".
    const ph = el.getAttribute("data-placeholder") || el.querySelector("[data-placeholder]")?.getAttribute("data-placeholder");
    return squash(ph) ? `Editor: ${squash(ph)}` : "Editor";
  }
  const text = squash(h.innerText || el.textContent);
  if (text) return text.slice(0, 120);
  return squash(el.getAttribute("title") || el.querySelector("img")?.getAttribute("alt") || el.querySelector("sc-icon")?.getAttribute("name")?.replace(/^lucide-/, "") || "");
}

function kindOf(el: Element): string {
  const role = el.getAttribute("role");
  if (role) return role;
  if (el instanceof HTMLAnchorElement) return "link";
  if (el instanceof HTMLInputElement) return el.type === "checkbox" || el.type === "radio" ? el.type : "field";
  if (el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable) return "field";
  if (el instanceof HTMLSelectElement) return "select";
  return "button";
}

function stateOf(el: Element): string | undefined {
  const parts: string[] = [];
  for (const a of ["aria-pressed", "aria-selected", "aria-checked", "aria-current", "aria-expanded"]) {
    const v = el.getAttribute(a);
    if (v && v !== "false") parts.push(`${a.slice(5)}${v === "true" ? "" : `=${v}`}`);
  }
  if ((el as HTMLInputElement).checked) parts.push("checked");
  if ((el as HTMLButtonElement).disabled) parts.push("disabled");
  return parts.length ? parts.join(" ") : undefined;
}

function valueOf(el: Element): string | undefined {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.type === "password" ? "••••" : (el.value || undefined)?.slice(0, 120);
  if (el instanceof HTMLSelectElement) return el.selectedOptions[0]?.textContent?.trim();
  if ((el as HTMLElement).isContentEditable) return squash((el as HTMLElement).innerText).slice(0, 200) || undefined;
  return undefined;
}

function interactive(): Element[] {
  const out: Element[] = [];
  const seen = new Set<Element>();
  for (const el of walk(document)) {
    if (!el.matches(INTERACTIVE) || seen.has(el) || !visible(el)) continue;
    // A button inside a button-like wrapper counts once: keep the outermost.
    if (out.some((o) => o.contains(el) && labelOf(o) === labelOf(el))) continue;
    seen.add(el);
    out.push(el);
  }
  return out;
}

function look(filter?: string) {
  refs = new Map();
  const words = squash(filter).toLowerCase().split(" ").filter(Boolean);
  const items: Item[] = [];
  let n = 0;
  let more = 0;
  for (const el of interactive()) {
    const label = labelOf(el);
    if (!label && !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) continue;
    if (words.length && !words.every((w) => label.toLowerCase().includes(w))) continue;
    if (items.length >= MAX_ITEMS) { more++; continue; }
    const ref = `e${++n}`;
    refs.set(ref, el);
    const r = el.getBoundingClientRect();
    const offscreen = r.bottom < 0 || r.top > innerHeight || undefined;
    items.push({ ref, kind: kindOf(el), label, value: valueOf(el), state: stateOf(el), offscreen });
  }
  const headings = Array.from(walk(document)).filter((h) => /^H[1-3]$/.test(h.tagName) && visible(h)).map((h) => squash(h.textContent)).filter(Boolean).slice(0, 12);
  const dialog = Array.from(walk(document)).find((d) => (d.getAttribute("role") === "dialog" || (d instanceof HTMLDialogElement && d.open)) && visible(d));
  // A filter looks for something to press: the words would only be in the way.
  const read = words.length ? null : screenText();
  return {
    screen: location.hash || "#/",
    title: document.title,
    headings,
    ...(read ? { text: read.text } : {}),
    ...(read?.cut ? { text_cut: "The screen shows more words than these." } : {}),
    ...(dialog ? { dialog: labelOf(dialog).slice(0, 80) } : {}),
    items,
    ...(more ? { more: `${more} more; look again with a filter` } : {}),
  };
}

function find(target: string, fieldsOnly = false): Element | { error: string; candidates?: string[] } {
  const t = squash(target);
  const byRef = refs.get(t);
  if (byRef && byRef.isConnected) return byRef;
  const all = interactive().filter((el) => !fieldsOnly || kindOf(el) === "field" || el instanceof HTMLSelectElement);
  const want = t.toLowerCase();
  const exact = all.filter((el) => labelOf(el).toLowerCase() === want);
  if (exact.length === 1) return exact[0]!;
  const loose = (exact.length ? exact : all.filter((el) => labelOf(el).toLowerCase().includes(want)));
  if (loose.length === 1) return loose[0]!;
  if (!loose.length) return { error: `Nothing on screen matches "${t}". Look first, or scroll.` };
  // Several match: the first visible one in reading order, unless they differ.
  const labels = [...new Set(loose.map(labelOf))];
  if (labels.length === 1) return loose[0]!;
  return { error: `"${t}" matches more than one thing; use a ref from look.`, candidates: labels.slice(0, 10) };
}

/** Wait until the screen stops changing (a tool loading, a list filling in):
 *  no DOM change for 300ms, at most 3s. */
function settle(maxMs = 3000): Promise<void> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout>;
    const stop = () => { obs.disconnect(); clearTimeout(quiet); clearTimeout(cap); resolve(); };
    const obs = new MutationObserver(() => { clearTimeout(quiet); quiet = setTimeout(stop, 300); });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    quiet = setTimeout(stop, 300);
    const cap = setTimeout(stop, maxMs);
  });
}

async function click(target: string, confirmed?: boolean) {
  const el = find(target);
  if (!(el instanceof Element)) return el;
  const label = labelOf(el);
  if (RISKY.test(label) && !confirmed) {
    return { needs_confirmation: true, message: `"${label}" may delete, send or publish something. Ask the person you're helping, then click again with confirmed: true.` };
  }
  if ((el as HTMLButtonElement).disabled) return { error: `"${label}" is disabled right now.` };
  el.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior });
  if (el instanceof HTMLElement) { el.focus({ preventScroll: true }); el.click(); }
  else el.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
  await settle();
  return { clicked: label, screen: location.hash || "#/" };
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

async function type(field: string, text: string, submit?: boolean) {
  const el = find(field, true);
  if (!(el instanceof Element)) return el;
  const label = labelOf(el);
  if (el instanceof HTMLInputElement && el.type === "password") return { error: "Mana doesn't type into password fields." };
  el.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior });
  if (el instanceof HTMLSelectElement) {
    const opt = Array.from(el.options).find((o) => squash(o.textContent).toLowerCase() === text.toLowerCase())
      ?? Array.from(el.options).find((o) => squash(o.textContent).toLowerCase().includes(text.toLowerCase()));
    if (!opt) return { error: `"${label}" has no option "${text}".`, options: Array.from(el.options).map((o) => squash(o.textContent)).slice(0, 30) };
    el.value = opt.value;
    el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    el.focus();
    setNativeValue(el, text);
  } else if ((el as HTMLElement).isContentEditable) {
    (el as HTMLElement).focus();
    // Through the editor's own input path (TipTap, ProseMirror), so undo and autosave see it.
    document.execCommand("insertText", false, text);
  }
  if (submit) {
    const form = (el as HTMLInputElement).form;
    // Did focus really land? A window that isn't the active one moves focus
    // without firing focus or blur events.
    const root = el.getRootNode() as Document | ShadowRoot;
    const focused = document.hasFocus() && root.activeElement === el;
    if (form) form.requestSubmit();
    else {
      for (const t of ["keydown", "keypress", "keyup"]) el.dispatchEvent(new KeyboardEvent(t, { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, composed: true, cancelable: true }));
      // Fields that commit when they lose focus (Enter → blur) never get the
      // blur without focus; send it, as leaving the field would.
      if (!focused) for (const t of ["blur", "focusout"]) el.dispatchEvent(new FocusEvent(t, { bubbles: t === "focusout", composed: true }));
    }
  }
  await settle();
  return { typed: text.length > 60 ? `${text.slice(0, 60)}…` : text, into: label, screen: location.hash || "#/" };
}

/** The biggest scrolling area on screen outside the chat: the open tool's list or page. */
function mainScroller(): Element {
  let best: Element = document.scrollingElement ?? document.documentElement;
  let area = 0;
  for (const el of walk(document)) {
    if (el.closest(SKIP)) continue;
    const s = getComputedStyle(el);
    if (!/(auto|scroll)/.test(s.overflowY) || el.scrollHeight <= el.clientHeight + 4) continue;
    const r = el.getBoundingClientRect();
    if (r.width * r.height > area) { area = r.width * r.height; best = el; }
  }
  return best;
}

async function scroll(to: string) {
  const where = squash(to).toLowerCase();
  if (!["up", "down", "top", "bottom"].includes(where)) {
    // A button or field by label, else any text on screen (a heading, a row).
    let el: Element | { error: string } = find(to);
    if (!(el instanceof Element)) {
      const text = Array.from(walk(document)).filter((e) => !e.closest(SKIP) && e.children.length === 0 && squash(e.textContent).toLowerCase().includes(where) && e.getBoundingClientRect().height > 0)[0];
      if (!text) return el;
      el = text;
    }
    el.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior });
    await settle();
    return { scrolled_to: labelOf(el) || squash(el.textContent).slice(0, 80) };
  }
  const box = mainScroller();
  const page = box.clientHeight * 0.85;
  const top = where === "top" ? 0 : where === "bottom" ? box.scrollHeight : box.scrollTop + (where === "down" ? page : -page);
  box.scrollTo({ top, behavior: "instant" as ScrollBehavior });
  await settle();
  return { scrolled: where, at_top: box.scrollTop <= 1, at_bottom: box.scrollTop + box.clientHeight >= box.scrollHeight - 2 };
}

export async function runUiRequest(req: UiRequest): Promise<unknown> {
  // On a phone the chat may cover the app: show the app first.
  document.dispatchEvent(new CustomEvent("mana-show-app"));
  await settle();
  switch (req.action) {
    case "look": return look(req.filter);
    case "click": return click(req.target, req.confirmed);
    case "type": return type(req.field, req.text, req.submit);
    case "scroll": return scroll(req.to);
    default: return { error: "unknown action" };
  }
}
