// Canvas editor — one controller for editing a canvas page by hand: arranging
// the SVG drawing's objects AND editing the page's text, writing native markup
// back to the same .html file the agent reads (the two editors share one
// artifact). The companion canvas seeds a host with the page, runs this over it,
// then serializes the host on save.
//
// Interaction model (Figma-style):
//   • click            → select the top-level <g> object under the pointer
//   • double-click SVG → drill in: select the individual shape/subgroup hit
//   • double-click text→ edit that HTML text element inline (commit on blur)
//   • shift-click      → add / remove an object from a multi-selection
//   • drag             → move every selected element together
//   • corner handles   → uniform-scale the whole selection about its centre
//   • Group / Ungroup  → bundle a selection into one <g>, or break one apart
//   • right-click      → z-order / delete menu (host renders it)
//   • ⌘Z / ⌘⇧Z         → undo / redo (text edits included)
//
// Geometry, per element:  transform = matrix(applied) <base>
// where <base> is whatever the element already had (so agent-authored
// translate(...)s survive) and `applied` is a DOMMatrix we accumulate in the
// element's PARENT coordinate space — moves prepend a translate, resizes prepend
// a uniform scale about a pivot. Working in parent space (not svg-root space) is
// what makes drilling into a transformed group behave correctly.

const HANDLE = 10; // px, corner handle hit size

function matrixToAttr(m: DOMMatrix): string {
  const r = (n: number) => Math.abs(n) < 1e-4 ? 0 : Math.round(n * 1000) / 1000;
  return `matrix(${r(m.a)},${r(m.b)},${r(m.c)},${r(m.d)},${r(m.e)},${r(m.f)})`;
}
function isIdentity(m: DOMMatrix): boolean {
  return m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.e === 0 && m.f === 0;
}
/** Net matrix of an element's transform list, WITHOUT mutating it (unlike
 *  SVGTransformList.consolidate, which rewrites the attribute as a side effect). */
function readMatrix(el: SVGGraphicsElement): DOMMatrix {
  const list = el.transform.baseVal;
  let m = new DOMMatrix();
  for (let i = 0; i < list.numberOfItems; i++) {
    const t = list.getItem(i).matrix;
    m = m.multiply(new DOMMatrix([t.a, t.b, t.c, t.d, t.e, t.f]));
  }
  return m;
}

/** Most readable single-transform string for a matrix (keeps moves as
 *  translate(), resizes as translate()+scale(); falls back to matrix()). */
function matrixToTransform(m: DOMMatrix): string | null {
  if (isIdentity(m)) return null;
  const r = (n: number) => { const x = Math.round(n * 1000) / 1000; return Object.is(x, -0) ? 0 : x; };
  const noSkew = Math.abs(m.b) < 1e-4 && Math.abs(m.c) < 1e-4;
  if (noSkew && Math.abs(m.a - 1) < 1e-4 && Math.abs(m.d - 1) < 1e-4) return `translate(${r(m.e)},${r(m.f)})`;
  if (noSkew) {
    const scale = Math.abs(m.a - m.d) < 1e-4 ? `scale(${r(m.a)})` : `scale(${r(m.a)},${r(m.d)})`;
    return (r(m.e) || r(m.f)) ? `translate(${r(m.e)},${r(m.f)}) ${scale}` : scale;
  }
  return matrixToAttr(m);
}

const SHAPE_SELECTOR = "rect,circle,ellipse,line,path,polygon,polyline,image,text";
const SHAPE_TAGS = new Set(["rect", "circle", "ellipse", "line", "path", "polygon", "polyline", "image", "text"]);

/** Normalize an SVG paint value to #rrggbb, or null if it isn't a flat colour
 *  (gradients via url(), none, transparent, or unparseable named colours). */
function toHex(v: string | null): string | null {
  if (!v) return null;
  const s = v.trim().toLowerCase();
  if (!s || s === "none" || s === "transparent" || s.startsWith("url(")) return null;
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  const m = s.match(/rgba?\(([^)]+)\)/);
  if (m?.[1]) {
    const [r, g, b] = m[1].split(",").map((n) => parseInt(n.trim(), 10));
    if (r !== undefined && g !== undefined && b !== undefined && [r, g, b].every((n) => Number.isFinite(n))) {
      return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  return null;
}

type Corner = "nw" | "ne" | "se" | "sw";
export type SelInfo = {
  count: number; canGroup: boolean; canUngroup: boolean; canUndo: boolean; canRedo: boolean;
  labels: string[];                 // human/agent-readable names of the selection
  fill: string | null; stroke: string | null; opacity: number; // primary selection's style
};

// HTML text elements that double-click can edit inline (anything else — divs,
// the svg, containers — is left alone so the layout/drawing can't be mangled).
const TEXT_TAGS = new Set([
  "H1", "H2", "H3", "H4", "H5", "H6", "P", "SPAN", "A", "LI", "TD", "TH",
  "BLOCKQUOTE", "FIGCAPTION", "LABEL", "STRONG", "EM", "B", "I", "SMALL", "CODE",
]);

export class CanvasEditor {
  private svg: SVGSVGElement | null = null;
  private selected: SVGGraphicsElement[] = [];
  private editingText: HTMLElement | null = null; // text element currently contenteditable
  private textPre: string | null = null;          // snapshot before a text edit (for undo)

  private base = new WeakMap<SVGGraphicsElement, string>();        // original transform attr
  private applied = new WeakMap<SVGGraphicsElement, DOMMatrix>();  // our accumulated matrix

  // overlay chrome (HTML over the SVG; never serialized)
  private overlay: HTMLDivElement;
  private box: HTMLDivElement;                 // union handle box
  private handles: Record<Corner, HTMLDivElement>;
  private delBtn: HTMLButtonElement;
  private itemOutlines: HTMLDivElement[] = []; // thin outline per selected item

  // active gesture
  private mode: "idle" | "move" | "resize" = "idle";
  private startClient = { x: 0, y: 0 };
  private snapshot = new Map<SVGGraphicsElement, DOMMatrix>(); // applied per element at gesture start
  private pivotClient = { x: 0, y: 0 };
  private gesturePre: string | null = null; // serialized state before the gesture
  private moved = false;                     // gesture actually changed something
  private stylePre: string | null = null;    // serialized state before a style edit

  // snapping (screen-space): candidate edges/centres + the moving box at start
  private snapX: number[] = [];
  private snapY: number[] = [];
  private startUnion: { left: number; top: number; width: number; height: number } | null = null;
  private guideV: HTMLDivElement;
  private guideH: HTMLDivElement;

  // undo / redo — snapshots of the serialized drawing
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private readonly maxHistory = 60;

  constructor(
    private host: HTMLElement,        // scroll container (position context)
    private contentWrap: HTMLElement, // holds the seeded SVG; this is what we serialize
    private onChange: () => void,     // something moved (dirty flag)
    private onSel: (info: SelInfo) => void, // selection changed (toolbar enable)
    private onMenu: (pos: { x: number; y: number } | null) => void, // right-click → show menu
  ) {
    this.overlay = document.createElement("div");
    this.overlay.style.cssText = "position:absolute;inset:0;pointer-events:none;z-index:5;";

    this.box = document.createElement("div");
    this.box.style.cssText =
      "position:absolute;border:1.5px solid #4a90d9;border-radius:2px;pointer-events:none;display:none;box-shadow:0 0 0 1px rgba(255,255,255,0.4);";
    this.overlay.appendChild(this.box);

    const mkHandle = (cursor: string) => {
      const h = document.createElement("div");
      h.style.cssText =
        `position:absolute;width:${HANDLE}px;height:${HANDLE}px;background:#fff;border:1.5px solid #4a90d9;border-radius:2px;` +
        `pointer-events:auto;display:none;cursor:${cursor};transform:translate(-50%,-50%);z-index:6;`;
      this.overlay.appendChild(h);
      return h;
    };
    this.handles = {
      nw: mkHandle("nwse-resize"), ne: mkHandle("nesw-resize"),
      se: mkHandle("nwse-resize"), sw: mkHandle("nesw-resize"),
    };

    this.delBtn = document.createElement("button");
    this.delBtn.type = "button";
    this.delBtn.textContent = "✕";
    this.delBtn.title = "Delete selection (Delete)";
    this.delBtn.style.cssText =
      "position:absolute;width:22px;height:22px;line-height:18px;text-align:center;background:#c0392b;color:#fff;" +
      "border:none;border-radius:50%;pointer-events:auto;display:none;cursor:pointer;font-size:12px;z-index:7;transform:translate(50%,-50%);";
    this.delBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.delBtn.addEventListener("click", (e) => { e.stopPropagation(); this.deleteSelected(); });
    this.overlay.appendChild(this.delBtn);

    this.guideV = document.createElement("div");
    this.guideV.style.cssText = "position:absolute;top:0;width:1px;background:#e0245e;pointer-events:none;display:none;z-index:8;";
    this.guideH = document.createElement("div");
    this.guideH.style.cssText = "position:absolute;left:0;height:1px;background:#e0245e;pointer-events:none;display:none;z-index:8;";
    this.overlay.appendChild(this.guideV);
    this.overlay.appendChild(this.guideH);
  }

  attach(): void {
    this.svg = this.contentWrap.querySelector("svg"); // may be null on a text-only page
    if (getComputedStyle(this.contentWrap).position === "static") this.contentWrap.style.position = "relative";
    this.contentWrap.appendChild(this.overlay);

    this.contentWrap.addEventListener("pointerdown", this.onPointerDown);
    this.contentWrap.addEventListener("dblclick", this.onDblClick);
    this.contentWrap.addEventListener("contextmenu", this.onContextMenu);
    for (const c of ["nw", "ne", "se", "sw"] as Corner[]) {
      this.handles[c].addEventListener("pointerdown", (e) => this.onHandleDown(e));
    }
    window.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("resize", this.reposition);
    this.host.addEventListener("scroll", this.reposition);
  }

  detach(): void {
    this.finishTextEdit();
    this.contentWrap.removeEventListener("pointerdown", this.onPointerDown);
    this.contentWrap.removeEventListener("dblclick", this.onDblClick);
    this.contentWrap.removeEventListener("contextmenu", this.onContextMenu);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("resize", this.reposition);
    this.host.removeEventListener("scroll", this.reposition);
    this.overlay.remove();
    this.svg = null;
    this.selected = [];
  }

  /** Commit any in-progress inline text edit (call before saving). */
  flushText(): void { this.finishTextEdit(); }

  /** Collapse every element's (possibly stacked) transform list into one clean,
   *  readable transform — so editing doesn't pile up matrix(…) matrix(…) and the
   *  saved .html stays legible for the agent. Call right before serializing. */
  consolidate(): void {
    for (const el of this.contentWrap.querySelectorAll<SVGGraphicsElement>("[transform]")) {
      if (!(el instanceof SVGGraphicsElement) || el.transform.baseVal.numberOfItems <= 1) continue;
      const t = matrixToTransform(readMatrix(el));
      if (t == null) el.removeAttribute("transform");
      else el.setAttribute("transform", t);
    }
  }
  /** True while an inline text edit is active (so a paste should go to the text). */
  isEditingText(): boolean { return this.editingText != null; }

  /** The page markup to persist — with the overlay chrome detached so it
   *  never leaks into the saved file or a history snapshot. */
  serialize(): string {
    this.overlay.remove();
    const html = this.contentWrap.innerHTML;
    this.contentWrap.appendChild(this.overlay);
    return html;
  }

  // ── undo / redo ────────────────────────────────────────────────────────────
  /** Record a pre-mutation snapshot. Call right BEFORE changing the drawing. */
  private commit(preState: string): void {
    this.undoStack.push(preState);
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack.length = 0;
    this.emitState();
  }
  undo(): void {
    if (!this.undoStack.length) return;
    this.redoStack.push(this.serialize());
    this.restore(this.undoStack.pop()!);
  }
  redo(): void {
    if (!this.redoStack.length) return;
    this.undoStack.push(this.serialize());
    this.restore(this.redoStack.pop()!);
  }
  /** Replace the live drawing with a snapshot and rebuild controller state. */
  private restore(snapshot: string): void {
    this.selected = [];
    this.overlay.remove();
    this.contentWrap.innerHTML = snapshot;       // swaps in fresh SVG nodes
    this.svg = this.contentWrap.querySelector("svg");
    this.contentWrap.appendChild(this.overlay);  // re-attach chrome layer
    this.refreshChrome();                        // no selection → hides handles, emits state
    this.onChange();
  }

  // ── target picking ─────────────────────────────────────────────────────────
  /** Top-level <g> that is a direct child of the root <svg>. */
  private pickTop(node: EventTarget | null): SVGGraphicsElement | null {
    let el = node as Element | null;
    while (el && el !== this.svg) {
      if (el.tagName === "g" && el.parentNode === this.svg) return el as SVGGraphicsElement;
      el = el.parentElement;
    }
    return null;
  }
  /** Deepest meaningful unit under the pointer: the hit shape, or a nested <g> wrapping it. */
  private pickDeep(node: EventTarget | null): SVGGraphicsElement | null {
    const el = node as Element | null;
    if (!el || el === this.svg || !(el instanceof SVGGraphicsElement)) return null;
    if (el.tagName === "defs" || el.closest("defs")) return null;
    // If the shape's immediate parent is a small nested <g> (not the root), prefer that g.
    const p = el.parentNode as Element | null;
    if (p && p.tagName === "g" && p !== this.svg && p.parentNode !== this.svg) {
      return p as SVGGraphicsElement; // deep nested wrapper
    }
    if (p && p.tagName === "g" && p.parentNode === this.svg && el.tagName !== "g") {
      return el as SVGGraphicsElement; // a direct shape inside a top-level group
    }
    return el as SVGGraphicsElement;
  }

  // ── selection ──────────────────────────────────────────────────────────────
  private rememberBase(el: SVGGraphicsElement) {
    if (!this.base.has(el)) this.base.set(el, el.getAttribute("transform") ?? "");
  }
  private selectOnly(el: SVGGraphicsElement) { this.selected = [el]; this.rememberBase(el); this.refreshChrome(); }
  private toggle(el: SVGGraphicsElement) {
    const i = this.selected.indexOf(el);
    if (i >= 0) this.selected.splice(i, 1);
    else { this.selected.push(el); this.rememberBase(el); }
    this.refreshChrome();
  }
  private clearSelection() { this.selected = []; this.refreshChrome(); }
  private appliedOf(el: SVGGraphicsElement): DOMMatrix { return this.applied.get(el) ?? new DOMMatrix(); }

  private onPointerDown = (e: PointerEvent) => {
    const target = e.target as Node | null;
    // pressing outside an active text edit commits it first
    if (this.editingText && !this.editingText.contains(target)) this.editingText.blur();
    if (e.shiftKey) {
      const top = this.pickTop(e.target);
      if (top) this.toggle(top);
      e.preventDefault();
      return;
    }
    // Pressing on something that's already selected keeps that selection (so a
    // drilled-in child can be dragged) and moves it — instead of re-selecting
    // the whole parent group.
    const onSelected = this.selected.some((sel) => sel === target || sel.contains(target));
    if (onSelected) { this.beginGesture("move", e); e.preventDefault(); return; }
    const top = this.pickTop(e.target);
    if (!top) { this.clearSelection(); return; }
    this.selectOnly(top);
    this.beginGesture("move", e);
    e.preventDefault();
  };

  private onDblClick = (e: MouseEvent) => {
    const deep = this.pickDeep(e.target);
    if (deep) { this.selectOnly(deep); e.preventDefault(); e.stopPropagation(); return; }
    const textEl = this.editableTextEl(e.target);
    if (textEl) { this.startTextEdit(textEl); e.preventDefault(); e.stopPropagation(); }
  };

  // ── inline text editing ──────────────────────────────────────────────────────
  /** Nearest editable HTML text element above the pointer (null inside the SVG). */
  private editableTextEl(node: EventTarget | null): HTMLElement | null {
    let el = node instanceof Element ? node : (node as Node | null)?.parentElement ?? null;
    while (el && el !== this.contentWrap) {
      if (el instanceof SVGElement || el === this.overlay) return null; // in the drawing/chrome
      if (el instanceof HTMLElement && TEXT_TAGS.has(el.tagName)) return el;
      el = el.parentElement;
    }
    return null;
  }

  private startTextEdit(el: HTMLElement): void {
    if (this.editingText === el) return;
    this.finishTextEdit();        // commit any previous one
    this.clearSelection();        // hide object handles while typing
    this.textPre = this.serialize();
    this.editingText = el;
    el.setAttribute("contenteditable", "true");
    el.spellcheck = true;
    el.style.userSelect = "text";
    el.style.setProperty("-webkit-user-select", "text");
    el.style.outline = "2px solid #4a90d9";
    el.style.outlineOffset = "2px";
    el.style.borderRadius = "3px";
    el.addEventListener("blur", this.onTextBlur, { once: true });
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  }

  private onTextBlur = () => this.finishTextEdit();

  private finishTextEdit(): void {
    const el = this.editingText;
    if (!el) return;
    el.removeEventListener("blur", this.onTextBlur);
    el.removeAttribute("contenteditable");
    el.style.outline = "";
    el.style.outlineOffset = "";
    el.style.borderRadius = "";
    el.style.userSelect = "";
    el.style.removeProperty("-webkit-user-select");
    const pre = this.textPre;
    this.editingText = null;
    this.textPre = null;
    if (pre != null && this.serialize() !== pre) { this.commit(pre); this.onChange(); }
  }

  private onContextMenu = (e: MouseEvent) => {
    const target = e.target as Node | null;
    const onSelected = this.selected.some((sel) => sel === target || sel.contains(target));
    if (!onSelected) {
      const top = this.pickTop(e.target);
      if (!top) { this.onMenu(null); return; }   // right-clicked empty space → no menu
      this.selectOnly(top);
    }
    e.preventDefault();
    this.onMenu({ x: e.clientX, y: e.clientY });  // host renders the styled menu
  };

  private onHandleDown(e: PointerEvent) {
    if (!this.selected.length) return;
    e.stopPropagation();
    e.preventDefault();
    this.beginGesture("resize", e);
    const u = this.unionRect();
    if (u) this.pivotClient = { x: u.left + u.width / 2, y: u.top + u.height / 2 };
  }

  private beginGesture(mode: "move" | "resize", e: PointerEvent) {
    this.mode = mode;
    this.startClient = { x: e.clientX, y: e.clientY };
    this.snapshot.clear();
    for (const el of this.selected) this.snapshot.set(el, this.appliedOf(el));
    this.gesturePre = this.serialize(); // for undo, if the gesture actually moves
    this.moved = false;
    if (mode === "move") this.collectSnaps();
  }

  /** Edges + centres of every other top-level object and the canvas frame,
   *  in screen coords, to snap the dragged selection against. */
  private collectSnaps() {
    this.snapX = []; this.snapY = [];
    if (!this.svg) { this.startUnion = null; return; }
    const add = (r: DOMRect) => {
      this.snapX.push(r.left, r.left + r.width / 2, r.right);
      this.snapY.push(r.top, r.top + r.height / 2, r.bottom);
    };
    for (const g of this.svg.querySelectorAll(":scope > g")) {
      if (!this.selected.includes(g as SVGGraphicsElement)) add(g.getBoundingClientRect());
    }
    add(this.svg.getBoundingClientRect()); // align to the canvas edges/centre too
    this.startUnion = this.unionRect();
  }

  /** Shift a raw screen delta so the selection's nearest edge/centre lands on a
   *  snap line within threshold; returns the corrected delta + guide positions. */
  private computeSnap(dx: number, dy: number) {
    const TH = 6;
    const u = this.startUnion;
    if (!u) return { dx, dy, guideX: null as number | null, guideY: null as number | null };
    const xs = [u.left + dx, u.left + u.width / 2 + dx, u.left + u.width + dx];
    const ys = [u.top + dy, u.top + u.height / 2 + dy, u.top + u.height + dy];
    let cx = 0, gx: number | null = null, bx = TH + 1;
    for (const a of xs) for (const s of this.snapX) { const d = Math.abs(s - a); if (d < bx) { bx = d; cx = s - a; gx = s; } }
    if (bx > TH) { cx = 0; gx = null; }
    let cy = 0, gy: number | null = null, by = TH + 1;
    for (const a of ys) for (const s of this.snapY) { const d = Math.abs(s - a); if (d < by) { by = d; cy = s - a; gy = s; } }
    if (by > TH) { cy = 0; gy = null; }
    return { dx: dx + cx, dy: dy + cy, guideX: gx, guideY: gy };
  }

  private drawGuides(gx: number | null, gy: number | null) {
    const w = this.contentWrap.getBoundingClientRect();
    if (gx != null) { this.guideV.style.display = "block"; this.guideV.style.left = `${gx - w.left}px`; this.guideV.style.height = `${w.height}px`; }
    else this.guideV.style.display = "none";
    if (gy != null) { this.guideH.style.display = "block"; this.guideH.style.top = `${gy - w.top}px`; this.guideH.style.width = `${w.width}px`; }
    else this.guideH.style.display = "none";
  }

  // ── gestures ───────────────────────────────────────────────────────────────
  private onPointerMove = (e: PointerEvent) => {
    if (this.mode === "idle" || !this.selected.length) return;
    this.moved = true;
    const dx = e.clientX - this.startClient.x, dy = e.clientY - this.startClient.y;
    if (this.mode === "move") {
      const snap = this.computeSnap(dx, dy);
      for (const el of this.selected) {
        const v = this.clientVecToLocal(el, snap.dx, snap.dy);
        this.apply(el, new DOMMatrix().translate(v.x, v.y).multiply(this.snapshot.get(el)!));
      }
      this.drawGuides(snap.guideX, snap.guideY);
    } else {
      const d0 = Math.hypot(this.startClient.x - this.pivotClient.x, this.startClient.y - this.pivotClient.y);
      const d1 = Math.hypot(e.clientX - this.pivotClient.x, e.clientY - this.pivotClient.y);
      let f = d0 > 2 ? d1 / d0 : 1;
      f = Math.max(0.1, Math.min(20, f));
      for (const el of this.selected) {
        const p = this.clientPointToLocal(el, this.pivotClient.x, this.pivotClient.y);
        this.apply(el, new DOMMatrix().translate(p.x, p.y).scale(f).translate(-p.x, -p.y).multiply(this.snapshot.get(el)!));
      }
    }
    this.reposition();
  };

  private onPointerUp = () => {
    if (this.mode === "idle") return;
    if (this.moved && this.gesturePre != null) this.commit(this.gesturePre);
    this.mode = "idle";
    this.snapshot.clear();
    this.gesturePre = null;
    this.moved = false;
    this.guideV.style.display = "none";
    this.guideH.style.display = "none";
    this.startUnion = null;
    this.snapX = []; this.snapY = [];
  };

  private onKeyDown = (e: KeyboardEvent) => {
    // while editing text, let the browser own typing + native undo; Esc commits
    if (this.editingText) { if (e.key === "Escape") this.editingText.blur(); return; }
    const mod = e.metaKey || e.ctrlKey;
    // undo / redo work with no selection too, so handle them first
    if (mod && (e.key === "z" || e.key === "Z")) { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); return; }
    if (mod && (e.key === "y" || e.key === "Y")) { e.preventDefault(); this.redo(); return; }
    if (!this.selected.length) return;
    if (mod && (e.key === "g" || e.key === "G")) { e.preventDefault(); e.shiftKey ? this.ungroupSelection() : this.groupSelection(); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); this.deleteSelected(); }
    else if (e.key === "Escape") this.clearSelection();
  };

  private apply(el: SVGGraphicsElement, m: DOMMatrix): void {
    this.applied.set(el, m);
    const base = this.base.get(el) ?? "";
    if (isIdentity(m) && !base) el.removeAttribute("transform");
    else el.setAttribute("transform", base ? `${matrixToAttr(m)} ${base}` : matrixToAttr(m));
    this.onChange();
  }

  deleteSelected(): void {
    if (!this.selected.length) return;
    const pre = this.serialize();
    for (const el of this.selected) el.remove();
    this.clearSelection();
    this.commit(pre);
    this.onChange();
  }

  // ── grouping ─────────────────────────────────────────────────────────────────
  /** Wrap the current selection (must share a parent) in a new <g data-obj="group">. */
  groupSelection(): void {
    const first = this.selected[0];
    if (this.selected.length < 2 || !first) return;
    const parent = first.parentNode as Element;
    if (!this.selected.every((el) => el.parentNode === parent)) return; // mixed parents: skip
    const pre = this.serialize();
    // order members by document position; the group lands where the topmost sat
    const ordered = [...parent.children].filter((c) => this.selected.includes(c as SVGGraphicsElement)) as SVGGraphicsElement[];
    const anchor = ordered[ordered.length - 1]?.nextSibling ?? null;
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.setAttribute("data-obj", "group");
    parent.insertBefore(g, anchor);
    for (const el of ordered) g.appendChild(el); // moving preserves coords (g has no transform)
    this.selectOnly(g);
    this.commit(pre);
    this.onChange();
  }

  /** Break a single selected <g> apart, baking its transform into each child. */
  ungroupSelection(): void {
    if (this.selected.length !== 1) return;
    const g = this.selected[0];
    if (!g || g.tagName !== "g") return;
    const pre = this.serialize();
    const parent = g.parentNode as Element;
    const gM = readMatrix(g);
    const freed: SVGGraphicsElement[] = [];
    for (const child of [...g.children]) {
      if (child instanceof SVGGraphicsElement) {
        const childNew = gM.multiply(readMatrix(child));
        if (isIdentity(childNew)) child.removeAttribute("transform");
        else child.setAttribute("transform", matrixToAttr(childNew));
        this.base.delete(child);     // re-read fresh on next select
        this.applied.delete(child);
        freed.push(child);
      }
      parent.insertBefore(child, g);
    }
    g.remove();
    this.selected = freed;
    for (const el of freed) this.rememberBase(el);
    this.refreshChrome();
    this.commit(pre);
    this.onChange();
  }

  // ── z-order (paint order = document order) ───────────────────────────────────
  private inDocOrder(els: SVGGraphicsElement[]): SVGGraphicsElement[] {
    return els.slice().sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }
  /** Move the selection to the top of its parent's paint order. */
  bringToFront(): void {
    if (!this.selected.length) return;
    const pre = this.serialize();
    for (const el of this.inDocOrder(this.selected)) el.parentNode?.appendChild(el);
    this.commit(pre); this.refreshChrome(); this.onChange();
  }
  /** Move the selection behind everything else (but after <defs>). */
  sendToBack(): void {
    if (!this.selected.length) return;
    const pre = this.serialize();
    for (const el of this.inDocOrder(this.selected)) {
      const parent = el.parentNode as Element;
      const ref = [...parent.children].find((c) => c.tagName !== "defs" && !this.selected.includes(c as SVGGraphicsElement));
      parent.insertBefore(el, ref ?? null);
    }
    this.commit(pre); this.refreshChrome(); this.onChange();
  }

  // ── style (fill / stroke / opacity) ──────────────────────────────────────────
  private shapesOf(el: SVGGraphicsElement): Element[] {
    return SHAPE_TAGS.has(el.tagName) ? [el] : [...el.querySelectorAll(SHAPE_SELECTOR)];
  }
  /** Current colour of a selection's first painted shape, as #hex (or null). */
  private readStyle(el: SVGGraphicsElement, prop: "fill" | "stroke"): string | null {
    for (const s of this.shapesOf(el)) {
      // computed reflects inline style (what setStyle writes); attribute is the fallback
      const v = getComputedStyle(s).getPropertyValue(prop) || s.getAttribute(prop);
      const hex = toHex(v);
      if (hex) return hex;
    }
    return null;
  }
  private readOpacity(el: SVGGraphicsElement): number {
    const v = el.getAttribute("opacity") ?? getComputedStyle(el).opacity;
    const n = parseFloat(v || "1");
    return Number.isFinite(n) ? n : 1;
  }

  /** Snapshot once at the start of a style-edit interaction (idempotent). */
  styleSnapshot(): void { if (this.stylePre == null) this.stylePre = this.serialize(); }
  /** Apply a style live to the whole selection (no history entry yet). Uses the
   *  inline style property so it wins over any existing fill="" attribute, CSS
   *  class, or gradient the shape already carries. */
  setStyle(prop: "fill" | "stroke" | "opacity", value: string): void {
    for (const el of this.selected) {
      if (prop === "opacity") (el as unknown as ElementCSSInlineStyle).style.opacity = value;
      else for (const s of this.shapesOf(el)) (s as unknown as ElementCSSInlineStyle).style.setProperty(prop, value);
    }
    this.onChange();
    this.emitState();
  }
  /** Commit the pending style snapshot to history (call when the control closes). */
  endStyle(): void {
    const pre = this.stylePre;
    this.stylePre = null;
    if (pre != null && this.serialize() !== pre) this.commit(pre);
  }

  // ── images ───────────────────────────────────────────────────────────────────
  /** Drop an <image> (referenced by url) into the drawing as a fresh object,
   *  sized to fit and centred, then select it so it can be moved/resized. */
  insertImage(url: string, naturalW: number, naturalH: number): void {
    if (!this.svg) return;
    const vb = this.svg.viewBox.baseVal;
    const W = vb && vb.width > 0 ? vb.width : (this.svg.clientWidth || 800);
    const H = vb && vb.height > 0 ? vb.height : (this.svg.clientHeight || 520);
    const X0 = vb && vb.width > 0 ? vb.x : 0;
    const Y0 = vb && vb.height > 0 ? vb.y : 0;
    const target = Math.min(W, H) * 0.5;
    const aspect = naturalW > 0 && naturalH > 0 ? naturalW / naturalH : 1;
    let w = target, h = target;
    if (aspect >= 1) h = target / aspect; else w = target * aspect;
    const x = X0 + W / 2 - w / 2, y = Y0 + H / 2 - h / 2;
    const r = (n: number) => Math.round(n * 100) / 100;

    const existing = [...this.svg.querySelectorAll('[data-obj^="image-"]')]
      .map((e) => parseInt((e.getAttribute("data-obj") || "").split("-")[1] || "0", 10))
      .filter((n) => !Number.isNaN(n));
    const seq = (existing.length ? Math.max(...existing) : 0) + 1;

    const pre = this.serialize();
    const NS = "http://www.w3.org/2000/svg";
    const g = document.createElementNS(NS, "g");
    g.setAttribute("data-obj", `image-${seq}`);
    const img = document.createElementNS(NS, "image");
    img.setAttribute("href", url);
    img.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", url); // legacy fallback
    img.setAttribute("x", String(r(x)));
    img.setAttribute("y", String(r(y)));
    img.setAttribute("width", String(r(w)));
    img.setAttribute("height", String(r(h)));
    img.setAttribute("preserveAspectRatio", "xMidYMid meet");
    g.appendChild(img);
    this.svg.appendChild(g); // top of z-order
    this.selectOnly(g);
    this.commit(pre);
    this.onChange();
  }

  // ── coordinate helpers (work in each element's PARENT space) ─────────────────
  private parentCTM(el: SVGGraphicsElement): DOMMatrix {
    const p = el.parentNode as SVGGraphicsElement;
    return (p.getScreenCTM?.() ?? this.svg!.getScreenCTM()!);
  }
  private clientVecToLocal(el: SVGGraphicsElement, dx: number, dy: number) {
    const inv = this.parentCTM(el).inverse();
    return { x: inv.a * dx + inv.c * dy, y: inv.b * dx + inv.d * dy };
  }
  private clientPointToLocal(el: SVGGraphicsElement, x: number, y: number) {
    return new DOMPoint(x, y).matrixTransform(this.parentCTM(el).inverse());
  }

  // ── chrome ───────────────────────────────────────────────────────────────────
  private unionRect(): { left: number; top: number; width: number; height: number } | null {
    if (!this.selected.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const el of this.selected) {
      const r = el.getBoundingClientRect();
      x0 = Math.min(x0, r.left); y0 = Math.min(y0, r.top);
      x1 = Math.max(x1, r.right); y1 = Math.max(y1, r.bottom);
    }
    return { left: x0, top: y0, width: x1 - x0, height: y1 - y0 };
  }

  private refreshChrome() {
    const has = this.selected.length > 0;
    this.box.style.display = has ? "block" : "none";
    for (const c of ["nw", "ne", "se", "sw"] as Corner[]) this.handles[c].style.display = has ? "block" : "none";
    this.delBtn.style.display = has ? "block" : "none";
    // per-item outlines: grow the pool as needed, hide the rest
    while (this.itemOutlines.length < this.selected.length) {
      const o = document.createElement("div");
      o.style.cssText = "position:absolute;border:1px dashed rgba(74,144,217,0.7);pointer-events:none;";
      this.overlay.appendChild(o);
      this.itemOutlines.push(o);
    }
    this.itemOutlines.forEach((o, i) => { o.style.display = i < this.selected.length ? "block" : "none"; });
    this.reposition();
    this.emitState();
  }

  /** Readable, locatable name for a selected element: its data-obj/id if it has
   *  one, else a position-based handle ("object 3", "path 2 in dome") the agent
   *  can resolve by counting in the file. */
  private labelOf(el: SVGGraphicsElement): string {
    const own = el.getAttribute("data-obj") || el.id;
    if (own) return own;
    const tag = el.tagName.toLowerCase();
    const parent = el.parentNode as Element | null;
    const idx = parent ? [...parent.children].filter((c) => c.tagName === el.tagName).indexOf(el) + 1 : 0;
    const grp = el.closest("g[data-obj]");
    if (grp && grp !== el) return `${tag} ${idx} in ${grp.getAttribute("data-obj")}`;
    if (el.tagName === "g" && parent?.tagName === "svg") return `object ${idx}`;
    return idx ? `${tag} ${idx}` : tag;
  }

  private emitState() {
    const primary = this.selected[0];
    this.onSel({
      count: this.selected.length,
      canGroup: this.selected.length >= 2 && this.selected.every((el) => el.parentNode === primary?.parentNode),
      canUngroup: this.selected.length === 1 && primary?.tagName === "g",
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      labels: this.selected.map((el) => this.labelOf(el)),
      fill: primary ? this.readStyle(primary, "fill") : null,
      stroke: primary ? this.readStyle(primary, "stroke") : null,
      opacity: primary ? this.readOpacity(primary) : 1,
    });
  }

  private reposition = () => {
    if (!this.selected.length) return;
    const w = this.contentWrap.getBoundingClientRect();
    // individual outlines
    this.selected.forEach((el, i) => {
      const r = el.getBoundingClientRect();
      const o = this.itemOutlines[i];
      if (!o) return; // outlines are rebuilt per selection; skip if not yet in sync
      o.style.left = `${r.left - w.left}px`; o.style.top = `${r.top - w.top}px`;
      o.style.width = `${r.width}px`; o.style.height = `${r.height}px`;
    });
    // union box + handles
    const u = this.unionRect()!;
    const left = u.left - w.left, top = u.top - w.top;
    this.box.style.left = `${left}px`; this.box.style.top = `${top}px`;
    this.box.style.width = `${u.width}px`; this.box.style.height = `${u.height}px`;
    const place = (h: HTMLElement, x: number, y: number) => { h.style.left = `${x}px`; h.style.top = `${y}px`; };
    place(this.handles.nw, left, top);
    place(this.handles.ne, left + u.width, top);
    place(this.handles.se, left + u.width, top + u.height);
    place(this.handles.sw, left, top + u.height);
    place(this.delBtn, left + u.width, top);
  };
}
