// A small stand-in for the parts of the DOM the page scripts read: elements with attributes, classes
// and children, text nodes, and querySelector(All), closest and contains for the selectors wa.mjs uses
// (tag, #id, .class, [attr], [attr="v"], [attr^="v"], [attr*="v"], [attr$="v"], descendant, comma lists).
export class Text {
  constructor(value) { this.nodeType = 3; this.nodeValue = value; this.parentNode = null; }
}

export class El {
  constructor(tag, attrs = {}, children = []) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.parentNode = null;
    this.childNodes = [];
    for (const c of children) this.append(c);
  }
  // Any number of children, as the DOM's own append takes: append(a, b) once dropped b without a word.
  append(...cs) {
    for (const c of cs) {
      const n = typeof c === "string" ? new Text(c) : c;
      n.parentNode = this;
      this.childNodes.push(n);
    }
    return this;
  }
  getAttribute(name) { return Object.hasOwn(this.attrs, name) ? String(this.attrs[name]) : null; }
  get id() { return this.attrs.id || ""; }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get classes() { return String(this.attrs.class || "").split(/\s+/).filter(Boolean); }
  get textContent() { return this.childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join(""); }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  *descendants() { for (const c of this.childNodes) if (c.nodeType === 1) { yield c; yield* c.descendants(); } }
  querySelectorAll(sel) {
    const alts = parseSelector(sel);
    return [...this.descendants()].filter((el) => alts.some((chain) => matchChain(el, chain)));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) {
    const alts = parseSelector(sel);
    for (let x = this; x && x.nodeType === 1; x = x.parentNode) if (alts.some((chain) => matchChain(x, chain))) return x;
    return null;
  }
  // Events: each is recorded in events, and a handler in on[type] runs, as a page's own listener would.
  dispatchEvent(ev) {
    (this.events ||= []).push(ev.type);
    this.on?.[ev.type]?.(ev);
    return true;
  }
  click() { this.dispatchEvent({ type: "click" }); }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this);
    this.parentNode = null;
  }
}

// The page's own globals a script may use besides document and navigator: events it builds, and window.
class FakeEvent {
  constructor(type, init = {}) { Object.assign(this, init); this.type = type; }
}
export const PAGE_GLOBALS = { MouseEvent: FakeEvent, KeyboardEvent: FakeEvent, window: {} };

// Split on sep outside brackets and quotes.
function splitTop(s, sep) {
  const out = [];
  let cur = "";
  let depth = 0;
  let quote = "";
  for (const ch of s) {
    if (quote) { if (ch === quote) quote = ""; cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === "[") depth++;
    if (ch === "]") depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

function parseCompound(s) {
  const c = { tag: null, id: null, classes: [], attrs: [] };
  let i = 0;
  const tag = /^(?:[a-zA-Z][\w-]*|\*)/.exec(s);
  if (tag) { c.tag = tag[0] === "*" ? null : tag[0].toUpperCase(); i = tag[0].length; }
  while (i < s.length) {
    const rest = s.slice(i);
    let m;
    if ((m = /^#([\w-]+)/.exec(rest))) c.id = m[1];
    else if ((m = /^\.([\w-]+)/.exec(rest))) c.classes.push(m[1]);
    else if ((m = /^\[\s*([\w-]+)\s*(?:([\^*$]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*\]/.exec(rest))) c.attrs.push({ name: m[1], op: m[2] || "", value: m[3] ?? m[4] ?? m[5] ?? "" });
    else throw new Error(`fake-dom can't read the selector part "${rest}"`);
    i += m[0].length;
  }
  return c;
}

function parseSelector(sel) {
  return splitTop(sel, ",").map((alt) => splitTop(alt.trim(), " ").filter(Boolean).map(parseCompound));
}

function matchCompound(el, c) {
  if (c.tag && el.tagName !== c.tag) return false;
  if (c.id && el.id !== c.id) return false;
  if (c.classes.some((k) => !el.classes.includes(k))) return false;
  for (const a of c.attrs) {
    const v = el.getAttribute(a.name);
    if (v == null) return false;
    if (a.op === "=" && v !== a.value) return false;
    if (a.op === "^=" && !v.startsWith(a.value)) return false;
    if (a.op === "*=" && !v.includes(a.value)) return false;
    if (a.op === "$=" && !v.endsWith(a.value)) return false;
  }
  return true;
}

// The last part matches the element, the earlier ones its ancestors in order (descendant combinators).
function matchChain(el, chain) {
  if (!matchCompound(el, chain[chain.length - 1])) return false;
  let i = chain.length - 2;
  for (let x = el.parentNode; i >= 0 && x; x = x.parentNode) if (x.nodeType === 1 && matchCompound(x, chain[i])) i--;
  return i < 0;
}

// Runs a page script (a string expression) against a fake document; globals adds names the script may use
// (PAGE_GLOBALS).
export function runPage(script, document, navigator = { language: "en-GB" }, globals = {}) {
  const names = Object.keys(globals);
  return new Function("document", "navigator", ...names, `return ${script};`)(document, navigator, ...names.map((n) => globals[n]));
}
