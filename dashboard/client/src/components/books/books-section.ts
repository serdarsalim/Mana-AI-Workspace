// Books: the owner's shelf of public-domain classics and a one-page reader,
// laid out like the Quran reader: contents and search on the left, the page
// in the middle, his notes on the right.
//
// The book engine is foliate-js (MIT): it opens the EPUB, lays each chapter
// out one page at a time, turns pages by arrow key, button or swipe, and
// gives back exact spots (EPUB CFIs) that survive a font or window change.
// Everything around the page is Mana's. His spot, bookmark, notes and
// highlights are saved per member on the server. Right-click on the page
// opens the menu: Ask Mana (with how far he has read, so the answer stays
// clear of what comes later), note, highlight, copy and bookmark. The public
// website has no Ask Mana.
import { html, nothing } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { styleMap } from "lit/directives/style-map.js";
import { TailwindElement } from "@/base/tailwind-element";
import type { Book, BookBookmark, BookNote, BookSpot, BooksOverview } from "@shared/types";
import { ScIcon } from "../ui/sc-icon";
import { openBookmarkHistory } from "../quran/bookmark-history";
import serifFont from "../../assets/quran/RobotoSerif-Regular.woff2?url";
import "./books.css";
import "foliate-js/view.js";
import { Overlayer } from "foliate-js/overlayer.js";
import { closeMatches, words as wordsOf, type Word } from "./fuzzy-find";
import { desktopOn, focusApp, hearsKeys } from "@/lib/desktop";

ScIcon.register("bk-bookmark", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-4-7 4z"/></svg>`);

const DEMO = Boolean(import.meta.env.VITE_DEMO);
const SAVE_AFTER_MS = 1200;
const SHEET_MAX = 720; // the paper sheet's widest, as in books.css
const PAGE_CHARS = 1500; // foliate-js counts a page as 1,500 characters of text
const COARSE = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

// ── Reading look, kept per device ──────────────────────────────────────────
type Theme = "auto" | "paper" | "sepia" | "night";
type Face = "serif" | "sans";
const THEMES: Array<[Theme, string]> = [["auto", "Auto"], ["paper", "Paper"], ["sepia", "Sepia"], ["night", "Night"]];
// Night is near-black with warm grey text, as reading apps do: pure black
// under white text glares.
const PALETTE: Record<Exclude<Theme, "auto">, { paper: string; ink: string; mark: string }> = {
  paper: { paper: "#fbf8f2", ink: "#1f1b16", mark: "rgba(214, 170, 60, .35)" },
  sepia: { paper: "#f2e6cf", ink: "#3b2e20", mark: "rgba(170, 120, 40, .3)" },
  night: { paper: "#141414", ink: "#cfc9bd", mark: "rgba(214, 170, 60, .3)" },
};
const HIGHLIGHT = "rgb(230, 185, 60)";
const SIZES = [16, 17, 18, 19, 20, 22, 24, 26];
const FONT_STACK: Record<Face, string> = {
  serif: `"Roboto Serif", Georgia, serif`,
  sans: `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`,
};
function load<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try { const v = localStorage.getItem(key) as T | null; return v && allowed.includes(v) ? v : fallback; } catch { return fallback; }
}
function save(key: string, value: string): void { try { localStorage.setItem(key, value); } catch { /* private mode */ } }
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase();

/** A note's text with its web addresses as links that open in a new tab. */
function linked(text: string): unknown[] {
  const parts: unknown[] = [];
  let last = 0;
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s<>"]+|\bwww\.[^\s<>"]+/gi)) {
    const url = m[0].replace(/[.,;:!?)\]'"’”]+$/, "");
    parts.push(text.slice(last, m.index));
    parts.push(html`<a href=${url.startsWith("www.") ? `https://${url}` : url} target="_blank" rel="noopener noreferrer">${url}</a>`);
    last = m.index! + url.length;
  }
  parts.push(text.slice(last));
  return parts;
}

async function request<T>(url: string, method = "GET", body?: unknown, keepalive = false): Promise<T> {
  const response = await fetch(url, { method, keepalive, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Couldn't reach Mana. Try again.");
  return data as T;
}

// ── The slice of foliate-js this screen uses (it ships no types) ───────────
/** Contents entries that are chapters: "Chapter One", "Erstes Kapitel", "Kapitel 3", "XVIII". */
const CHAPTER = /^(chapter\b|kapitel\b|\p{L}+es kapitel\b|[ivxlc]+\b(?![’'-]))/iu;
const LANGUAGES: Record<string, string> = { en: "English", de: "German" };
interface TocItem { label: string; href: string; subitems?: TocItem[] }
interface Relocate {
  fraction: number; cfi: string; tocItem?: TocItem | null; range?: Range;
  location?: { current: number; next: number; total: number };
  section?: { current: number; total: number };
}
interface Excerpt { pre: string; match: string; post: string }
type SearchStep = "done" | { progress: number } | { label: string; subitems: Array<{ cfi: string; excerpt: Excerpt }> };
interface FoliateView extends HTMLElement {
  book: { toc?: TocItem[]; resolveHref?(href: string): { index: number } | null };
  renderer: HTMLElement & { setStyles?(css: string): void; getContents(): Array<{ doc: Document; index: number }> };
  open(file: string | File): Promise<void>;
  init(opts: { lastLocation?: string | { fraction: number } | null; showTextStart?: boolean }): Promise<void>;
  getSectionFractions(): number[];
  goTo(target: string): Promise<unknown>;
  goToFraction(fraction: number): Promise<void>;
  goLeft(): Promise<void>; goRight(): Promise<void>;
  getCFI(index: number, range: Range): string;
  resolveCFI(cfi: string): { index: number; anchor(doc: Document): Range | Element };
  addAnnotation(a: { value: string }): Promise<unknown>;
  deleteAnnotation(a: { value: string }): Promise<unknown>;
  search(opts: { query: string }): AsyncGenerator<SearchStep>;
  clearSearch(): void;
  deselect(): void;
  close(): void;
}

/** The passage under a right-click or a touch selection. */
interface Picked { text: string; cfi: string }
interface Menu { left: number; top: number; picked: Picked | null }
interface Found { label: string; items: Array<{ cfi: string; excerpt: Excerpt }> }
/** One chapter's text for close matches: its words, and the text nodes they sit in. */
interface Chapter { index: number; doc: Document; text: string; nodes: Array<{ node: Text; start: number }>; words: Word[] }
type PhoneView = "reader" | "list" | "notes";

@customElement("books-section")
export class BooksSection extends TailwindElement {
  @state() private overview: BooksOverview | null = null;
  @state() private error = "";
  @state() private open: Book | null = null;
  @state() private info: Book | null = null;
  @state() private where: Relocate | null = null;
  @state() private opening = false;
  @state() private look = false;
  @state() private menu: Menu | null = null;
  @state() private touchPick: (Picked & { left: number; top: number }) | null = null;
  @state() private theme: Theme = load("books.theme", THEMES.map(t => t[0]), "sepia");
  @state() private face: Face = load("books.face", ["serif", "sans"] as const, "serif");
  // Small text until the reader picks a size (small reads better, on phones most); kept per device.
  @state() private size = Number(load("books.size", SIZES.map(String), "17"));
  // Contents and notes are drawers over the page, so both start closed.
  @state() private listHidden = load("books.list", ["shown", "hidden"] as const, "hidden") === "hidden";
  // The notes column opens on demand (the notes button, a new note, a click
  // on a highlight), so the page normally has the room to itself.
  @state() private notesHidden = load("books.notes", ["shown", "hidden"] as const, "hidden") === "hidden";
  @state() private phoneView: PhoneView = "reader";
  @state() private pageInput = "";
  @state() private notes: BookNote[] = [];
  @state() private noteQuery = "";
  @state() private activeNote: number | null = null;
  @state() private draft = "";
  @state() private query = "";
  @state() private found: Found[] = [];
  @state() private searching = false;
  /** True when the exact text wasn't found and the results are close matches. */
  @state() private close = false;
  @state() private bookmarkHere = false;
  @state() private toast: { text: string; undo?: () => void } | null = null;
  @query(".bk-stage") private stage?: HTMLElement;

  private view: FoliateView | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private searchRun = 0;
  private pending: { book: string; body: { cfi: string; fraction: number; chapter: string } } | null = null;
  private themeWatch = new MutationObserver(() => { if (this.theme === "auto") this.applyLook(); });
  private resizeWatch = new ResizeObserver(() => this.alignHead());
  private alignFrame = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.loadShelf();
    this.themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    document.addEventListener("keydown", this.onKey);
    document.addEventListener("pointerdown", this.onOutside, true);
    window.addEventListener("pagehide", this.flush);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.themeWatch.disconnect();
    this.resizeWatch.disconnect();
    document.removeEventListener("keydown", this.onKey);
    document.removeEventListener("pointerdown", this.onOutside, true);
    window.removeEventListener("pagehide", this.flush);
    this.commitNote();
    this.flush();
    this.closeView();
    this.closeHistory?.();
  }

  private async loadShelf(): Promise<void> {
    try {
      const overview = await request<BooksOverview>("/api/books");
      this.overview = { ...overview, bookmarks: overview.bookmarks ?? [], bookmarkHistory: overview.bookmarkHistory ?? [] };
      // Books opens on the book he read last, at his page; the shelf is a tap away.
      const last = overview.spots[0] && overview.books.find(b => b.slug === overview.spots[0]!.book);
      if (last) void this.openBook(last);
    } catch (e) { this.error = (e as Error).message; }
  }
  private spot(slug: string): BookSpot | undefined { return this.overview?.spots.find(s => s.book === slug); }
  private bookmark(): BookBookmark | undefined { return this.open ? this.overview?.bookmarks.find(b => b.book === this.open!.slug) : undefined; }
  private narrow(): boolean { return this.clientWidth > 0 && this.clientWidth < 760; }

  // ── Editions: one book in more than one language ─────────────────────────
  /** The book's other editions, his choice of language first (books sharing a group). */
  private editions(book: Book): Book[] {
    return book.group ? (this.overview?.books ?? []).filter(b => b.group === book.group) : [book];
  }
  /** The spine sections that are chapters, in reading order: what lines two editions up. */
  private chapterSections(view: FoliateView): number[] {
    const out = new Set<number>();
    const walk = (items?: TocItem[]) => {
      for (const t of items ?? []) {
        if (CHAPTER.test(t.label.trim()) || /chapter-\d/.test(t.href)) {
          const i = view.book.resolveHref?.(t.href)?.index;
          if (typeof i === "number") out.add(i);
        }
        walk(t.subitems);
      }
    };
    walk(view.book?.toc);
    return [...out].sort((a, b) => a - b);
  }
  /**
   * Switch to another edition at the same place: the same chapter, as far
   * into it. Translations don't line up sentence by sentence, so this lands
   * within a page or two of the passage.
   */
  private switchEdition(to: Book): void {
    const view = this.view, where = this.where;
    const index = where?.section?.current;
    if (!view?.book || index === undefined) { void this.openBook(to); return; }
    const fr = view.getSectionFractions(), chapters = this.chapterSections(view);
    const k = chapters.filter(i => i <= index).length - 1;
    const from = fr[index] ?? 0, span = (fr[index + 1] ?? 1) - from;
    const within = span > 0 ? Math.min(0.999, Math.max(0, (this.pageStart() - from) / span)) : 0;
    void this.openBook(to, target => {
      const theirs = this.chapterSections(target);
      if (k < 0 || !theirs.length) return null;
      const i = theirs[Math.min(k, theirs.length - 1)]!, tf = target.getSectionFractions();
      const start = tf[i] ?? 0, end = tf[i + 1] ?? 1;
      return { fraction: start + within * (end - start) };
    });
  }

  // ── Opening and closing a book ──────────────────────────────────────────
  /** `at` picks where to open instead of his saved spot (an edition switch). */
  private async openBook(book: Book, at?: (view: FoliateView) => { fraction: number } | null): Promise<void> {
    this.commitNote();
    this.flush();
    this.closeView();
    this.open = book; this.where = null; this.look = false; this.menu = null; this.touchPick = null; this.error = ""; this.opening = true;
    this.notes = []; this.activeNote = null; this.noteQuery = ""; this.query = ""; this.found = []; this.close = false; this.chapters = null; this.phoneView = "reader";
    void request<{ notes: BookNote[] }>(`/api/books/${book.slug}/notes`).then(r => {
      if (this.open !== book) return;
      this.notes = r.notes;
      // Before the book has opened, the page's first draw adds them instead.
      if (this.view?.book) for (const n of r.notes) void this.view.addAnnotation({ value: n.cfi });
    }).catch(() => { /* the page still reads; notes show on the next open */ });
    await this.updateComplete;
    const stage = this.stage;
    if (!stage) return;
    const view = document.createElement("foliate-view") as FoliateView;
    view.className = "bk-view";
    stage.replaceChildren(view);
    this.view = view;
    try {
      await view.open(`/api/books/${book.slug}.epub?v=${book.version}`);
      if (this.view !== view) return;
      const r = view.renderer;
      r.setAttribute("flow", "paginated");
      r.setAttribute("max-column-count", "1");
      r.setAttribute("max-inline-size", "620px");
      r.setAttribute("margin", "28px");
      r.setAttribute("gap", "8%");
      r.setAttribute("animated", "");
      this.applyLook();
      view.addEventListener("relocate", this.onRelocate as EventListener);
      view.addEventListener("load", this.onDocLoad as EventListener);
      view.addEventListener("create-overlay", this.onOverlay as EventListener);
      view.addEventListener("draw-annotation", this.onDraw as EventListener);
      view.addEventListener("show-annotation", this.onShowNote as EventListener);
      const place = at ? at(view) : null;
      await view.init({ lastLocation: place ?? this.spot(book.slug)?.cfi ?? null, showTextStart: true });
    } catch (e) {
      if (this.view === view) this.error = `Couldn't open ${book.title}. ${(e as Error).message}`;
    } finally {
      if (this.view === view) this.opening = false;
    }
  }
  private closeView(): void {
    if (!this.view) return;
    try { this.view.close(); } catch { /* already closed */ }
    this.view.remove();
    this.view = null;
    this.resizeWatch.disconnect();
    this.watched = false;
  }
  private backToShelf(): void {
    this.commitNote();
    this.flush();
    this.closeView();
    this.open = null; this.where = null; this.look = false; this.menu = null; this.touchPick = null;
  }

  // ── Where he is, saved as he reads ──────────────────────────────────────
  private onRelocate = (e: CustomEvent<Relocate>): void => {
    const book = this.open;
    if (!book) return;
    this.where = e.detail;
    this.alignHead();
    this.menu = null; this.touchPick = null;
    this.bookmarkHere = this.onThisPage(this.bookmark()?.cfi);
    const body = { cfi: e.detail.cfi, fraction: Math.min(1, Math.max(0, e.detail.fraction ?? 0)), chapter: this.chapterLabel(e.detail.tocItem) };
    this.pending = { book: book.slug, body };
    // The shelf shows the new spot at once; the server hears it after a pause.
    if (this.overview) {
      const spots = this.overview.spots.filter(s => s.book !== book.slug);
      this.overview = { ...this.overview, spots: [{ book: book.slug, ...body, updated_at: Math.floor(Date.now() / 1000) }, ...spots] };
    }
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), SAVE_AFTER_MS);
  };
  private flush = (): void => {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    void request(`/api/books/${p.book}/spot`, "PUT", p.body, true).catch(() => { /* the next page turn saves again */ });
  };

  /** "Part One, Chapter 3": the chapter with the part it sits in. */
  private chapterLabel(item?: TocItem | null): string {
    if (!item) return "";
    for (const part of this.view?.book?.toc ?? []) {
      if (part.subitems?.some(s => s.href === item.href && s.label === item.label) && part.label !== item.label) return `${part.label}, ${item.label}`;
    }
    return item.label;
  }

  // Pages are the engine's fixed slices of the text (1,500 characters), so
  // page 47 is the same passage at any font size or window width.
  private page(): number | null { return this.where?.location ? this.where.location.current + 1 : null; }
  private pages(): number | null { return this.where?.location?.total ?? null; }
  /** The book's length as the engine counts it, for turning pages into fractions and back. */
  private bookSize(): number {
    const sections = (this.view?.book as { sections?: Array<{ linear?: string; size?: number }> } | undefined)?.sections ?? [];
    return sections.reduce((sum, x) => sum + (x.linear !== "no" && (x.size ?? 0) > 0 ? x.size! : 0), 0);
  }
  private pageOf(fraction: number): number | null {
    const total = this.pages(), size = this.bookSize();
    return total && size ? Math.min(total, Math.floor((fraction * size) / PAGE_CHARS) + 1) : null;
  }
  /** Where the page showing now starts, as a fraction of the book. */
  private pageStart(): number {
    const page = this.page(), size = this.bookSize();
    return page && size ? Math.min(1, ((page - 1) * PAGE_CHARS + 1) / size) : Math.min(1, Math.max(0, this.where?.fraction ?? 0));
  }
  private goToPage(n: number): void {
    const total = this.pages(), size = this.bookSize();
    if (!total || !size || !this.view) return;
    const p = Math.min(total, Math.max(1, Math.round(n)));
    void this.view.goToFraction(Math.min(0.9999, ((p - 1) * PAGE_CHARS + 1) / size));
  }
  /** Whether a spot in the book falls on the page showing now. */
  private onThisPage(cfi?: string): boolean {
    const view = this.view, range = this.where?.range;
    if (!cfi || !view || !range) return false;
    try {
      const shown = view.renderer.getContents()[0];
      const { index, anchor } = view.resolveCFI(cfi);
      if (!shown || index !== shown.index) return false;
      const at = anchor(shown.doc);
      // The range comes from the book's own frame, so instanceof Range fails here.
      const isRange = "startContainer" in at;
      const node = isRange ? at.startContainer : at, offset = isRange ? at.startOffset : 0;
      if (node.ownerDocument !== range.startContainer.ownerDocument && node !== range.startContainer.ownerDocument) return false;
      return range.comparePoint(node, offset) === 0 && !(node === range.endContainer && offset === range.endOffset);
    } catch { return false; }
  }

  // ── The page's look, inside the book's own frame ────────────────────────
  private colours(): { paper: string; ink: string; mark: string } {
    if (this.theme !== "auto") return PALETTE[this.theme];
    // Auto is Mana's own page: no colour of its own, the text in Mana's ink.
    const dark = document.documentElement.dataset.theme === "dark";
    return { paper: "transparent", ink: getComputedStyle(this).color || (dark ? PALETTE.night.ink : PALETTE.paper.ink), mark: dark ? PALETTE.night.mark : PALETTE.paper.mark };
  }
  // The header lines up with the paper sheet: the shelf arrow at its left
  // edge, the buttons at its right edge, so the contents button keeps the
  // corner to itself. Measured from the page showing, since the sheet and
  // the text column move with the window, the side columns and the font.
  private alignHead(): void {
    cancelAnimationFrame(this.alignFrame);
    this.alignFrame = requestAnimationFrame(() => {
      const reader = this.querySelector<HTMLElement>(".bk-reader"), range = this.where?.range;
      const doc = range?.startContainer.ownerDocument;
      const frame = doc?.defaultView?.frameElement?.getBoundingClientRect();
      if (!reader || !range || !frame) return;
      const page = this.querySelector<HTMLElement>(".bk-page");
      if (page && !this.watched) { this.resizeWatch.observe(page); this.watched = true; }
      const text = range.getBoundingClientRect(), box = reader.getBoundingClientRect(), pageBox = page?.getBoundingClientRect();
      if (!text.width || !pageBox) return;
      const left = frame.left + text.left - box.left;
      const right = pageBox.right - (frame.left + text.right);
      reader.style.setProperty("--bk-text-left", `${Math.max(0, Math.round(left))}px`);
      reader.style.setProperty("--bk-text-right", `${Math.max(0, Math.round(right))}px`);
      // The paper sheet: up to SHEET_MAX wide, centred in the page.
      const sheet = Math.min(pageBox.width, SHEET_MAX), side = (pageBox.width - sheet) / 2;
      reader.style.setProperty("--bk-sheet-left", `${Math.round(pageBox.left - box.left + side)}px`);
      reader.style.setProperty("--bk-sheet-right", `${Math.round(box.right - pageBox.right + side)}px`);
    });
  }
  private watched = false;

  private applyLook(): void {
    const { paper, ink, mark } = this.colours();
    // A frame whose colour scheme differs from the page around it gets an
    // opaque white canvas, so the book's frame always takes the app's scheme.
    // Both sides get the same scheme: the frame inherits it from here.
    const night = this.theme === "night" || (this.theme === "auto" && document.documentElement.dataset.theme === "dark");
    const scheme = night ? "dark" : "light";
    this.style.colorScheme = scheme;
    this.style.setProperty("--bk-paper", paper);
    this.style.setProperty("--bk-ink", ink);
    this.view?.renderer.setStyles?.(`
      @font-face { font-family: "Roboto Serif"; font-style: normal; font-weight: 400; font-display: swap; src: url("${new URL(serifFont, location.href).href}") format("woff2"); }
      html { color: ${ink}; background: transparent; color-scheme: ${scheme}; }
      body { font-family: ${FONT_STACK[this.face]}; font-size: ${this.size}px; line-height: 1.62; hyphens: auto; -webkit-hyphens: auto; text-align: ${this.clientWidth < 560 ? "left" : "justify"}; }
      p { orphans: 2; widows: 2; }
      h1, h2, h3 { break-after: avoid; }
      a { color: inherit; }
      ::selection { background: ${mark}; }
    `);
  }
  private setTheme(theme: Theme): void { this.theme = theme; save("books.theme", theme); this.applyLook(); }
  private setFace(face: Face): void { this.face = face; save("books.face", face); this.applyLook(); }
  private stepSize(by: number): void {
    const i = Math.min(SIZES.length - 1, Math.max(0, SIZES.indexOf(this.size) + by));
    this.size = SIZES[i]!; save("books.size", String(this.size)); this.applyLook();
  }
  private toggleList(): void {
    if (this.narrow()) { this.phoneView = this.phoneView === "list" ? "reader" : "list"; return; }
    this.listHidden = !this.listHidden; save("books.list", this.listHidden ? "hidden" : "shown");
  }
  private toggleNotes(): void {
    if (this.narrow()) { this.phoneView = this.phoneView === "notes" ? "reader" : "notes"; return; }
    this.notesHidden = !this.notesHidden; save("books.notes", this.notesHidden ? "hidden" : "shown");
  }
  /** A tap on the page puts the drawers away, as a reading app's contents do. */
  private closeDrawers(): void {
    if (this.narrow()) return;
    if (!this.notesHidden) { this.commitNote(); this.notesHidden = true; save("books.notes", "hidden"); }
    if (!this.listHidden) { this.listHidden = true; save("books.list", "hidden"); }
  }
  private showNotes(): void {
    if (this.narrow()) this.phoneView = "notes";
    else if (this.notesHidden) { this.notesHidden = false; save("books.notes", "shown"); }
  }

  // ── Keys, clicks and the page's own frame ───────────────────────────────
  private onKey = (e: KeyboardEvent): void => {
    if (!this.view || !this.open || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !hearsKeys(this)) return;
    if (e.key === "Escape" && this.info) { this.info = null; return; }
    if (e.key === "Escape" && (this.menu || this.look || this.touchPick)) { this.menu = null; this.look = false; this.touchPick = null; return; }
    // Escape folds the drawers away, notes first, unless he is typing in one.
    if (e.key === "Escape" && !this.narrow() && !(e.target as HTMLElement | null)?.closest?.("textarea")) {
      if (!this.notesHidden) { this.commitNote(); this.toggleNotes(); return; }
      if (!this.listHidden) { this.toggleList(); return; }
    }
    const target = e.target as HTMLElement | null;
    if (target && (target.closest("input, textarea, [contenteditable=true]") || (target !== document.body && !this.contains(target)))) return;
    if (e.key === "ArrowLeft") { e.preventDefault(); void this.view.goLeft(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); void this.view.goRight(); }
  };
  private onOutside = (e: PointerEvent): void => {
    const el = e.target as Element | null;
    if (this.menu && !el?.closest?.(".bk-menu")) this.menu = null;
    if (this.look && !el?.closest?.(".bk-look, .bk-look-button")) this.look = false;
  };

  // Each chapter is its own document inside the engine's frame: it gets the
  // same keys and the right-click menu.
  private onDocLoad = (e: CustomEvent<{ doc: Document }>): void => {
    const doc = e.detail.doc;
    doc.addEventListener("keydown", this.onKey);
    // A selected passage shows in the chat as a quote, as it does in a note: the frame tells the page nothing by itself.
    doc.addEventListener("selectionchange", () => document.dispatchEvent(new CustomEvent("mana-frame-selection", { detail: { from: this.quoteFrom() } })));
    // A click in the book lands in its frame, so the window around it isn't told it was clicked.
    doc.addEventListener("pointerdown", () => { if (desktopOn()) focusApp("books"); this.menu = null; this.look = false; this.closeDrawers(); });
    doc.addEventListener("contextmenu", (ev: MouseEvent) => this.onPageMenu(ev, doc));
    // Touch has no right-click: a selection there shows a small bar instead.
    if (COARSE) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      doc.addEventListener("selectionchange", () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => this.onTouchSelection(doc), 300);
      });
    }
  };
  /** The selected passage in a chapter's document, with its CFI. */
  private picked(doc: Document): (Picked & { rect: DOMRect }) | null {
    const sel = doc.getSelection();
    const text = sel?.toString().replace(/\s+/g, " ").trim() ?? "";
    if (!sel || sel.rangeCount === 0 || text.length < 2 || !this.view) return null;
    const range = sel.getRangeAt(0);
    const index = this.view.renderer.getContents().find(c => c.doc === doc)?.index;
    if (index === undefined) return null;
    return { text: text.slice(0, 3000), cfi: this.view.getCFI(index, range), rect: range.getBoundingClientRect() };
  }
  /** A point inside the book's frame, in the root's coordinates. */
  private fromFrame(doc: Document, x: number, y: number): { left: number; top: number; width: number; height: number } | null {
    const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
    const root = this.querySelector<HTMLElement>(".bk-root")?.getBoundingClientRect();
    if (!frame || !root) return null;
    return { left: frame.left + x - root.left, top: frame.top + y - root.top, width: root.width, height: root.height };
  }
  private onPageMenu(e: MouseEvent, doc: Document): void {
    const at = this.fromFrame(doc, e.clientX, e.clientY);
    if (!at) return;
    e.preventDefault();
    const pick = this.picked(doc);
    const w = 236, h = pick ? 5 * 36 + 22 : 2 * 36 + 12;
    let { left, top } = at;
    if (left + w > at.width - 8) left = Math.max(8, left - w);
    if (top + h > at.height - 8) top = Math.max(8, top - h);
    this.touchPick = null;
    this.menu = { left, top, picked: pick ? { text: pick.text, cfi: pick.cfi } : null };
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(".bk-menu button")?.focus({ preventScroll: true }));
  }
  private onTouchSelection(doc: Document): void {
    const pick = this.picked(doc);
    if (!pick || !pick.rect.width) { this.touchPick = null; return; }
    const at = this.fromFrame(doc, pick.rect.left + pick.rect.width / 2, pick.rect.top);
    const below = this.fromFrame(doc, 0, pick.rect.bottom);
    if (!at || !below) return;
    const left = Math.min(at.width - 130, Math.max(130, at.left));
    const top = at.top > 60 ? at.top - 50 : below.top + 10;
    this.touchPick = { text: pick.text, cfi: pick.cfi, left, top };
  }
  private clearSelection(): void { this.view?.deselect(); this.touchPick = null; }

  // ── Ask Mana ────────────────────────────────────────────────────────────
  /** Where a passage of the open book is from, as the chat shows it. It tells Mana how far he has read, so the
   *  answer keeps to what he already knows. */
  private quoteFrom(): string {
    const book = this.open;
    if (!book) return "";
    const chapter = this.chapterLabel(this.where?.tocItem) || "the start";
    const page = this.page(), total = this.pages();
    const at = page && total ? `page ${page} of ${total}` : "the start";
    return `${book.title} by ${book.author}, ${chapter} (${at}; he has read up to here, no spoilers past it)`;
  }
  private askMana(text: string): void {
    const book = this.open;
    if (!book) return;
    document.dispatchEvent(new CustomEvent("mana-reveal-chat"));
    const detail = { from: this.quoteFrom(), text, topic: `books:${book.slug}` };
    requestAnimationFrame(() => document.dispatchEvent(new CustomEvent("mana-chat-quote", { detail })));
  }
  private pageText(): string {
    return (this.where?.range?.toString() ?? "").replace(/\s+/g, " ").trim().slice(0, 3000);
  }

  // ── Notes and highlights ────────────────────────────────────────────────
  private async addNote(p: Picked, withNote: boolean): Promise<void> {
    const book = this.open;
    if (!book) return;
    this.clearSelection();
    try {
      const { note } = await request<{ note: BookNote }>(`/api/books/${book.slug}/notes`, "POST", {
        cfi: p.cfi, quote: p.text, note: "", chapter: this.chapterLabel(this.where?.tocItem), fraction: this.pageStart(),
      });
      if (this.open !== book) return;
      this.notes = [...this.notes, note].sort((a, b) => a.fraction - b.fraction || a.id - b.id);
      void this.view?.addAnnotation({ value: note.cfi });
      if (withNote) { this.showNotes(); this.startNote(note); }
      else this.flash("Highlighted");
    } catch (e) { this.error = (e as Error).message; }
  }
  private startNote(n: BookNote): void {
    if (this.activeNote !== n.id) this.commitNote();
    this.activeNote = n.id;
    this.draft = n.note;
    void this.updateComplete.then(() => {
      const box = this.querySelector<HTMLTextAreaElement>(`.bk-note[data-id="${n.id}"] textarea`);
      box?.focus();
      box?.scrollIntoView({ block: "nearest" });
    });
  }
  private commitNote(): void {
    const id = this.activeNote, book = this.open;
    if (id === null || !book) return;
    this.activeNote = null;
    const n = this.notes.find(x => x.id === id);
    const text = this.draft.trim();
    if (!n || text === n.note) return;
    this.notes = this.notes.map(x => x.id === id ? { ...x, note: text } : x);
    void request(`/api/books/${book.slug}/notes/${id}`, "PUT", { note: text }, true).catch(e => { this.error = (e as Error).message; });
  }
  private async deleteNote(n: BookNote): Promise<void> {
    const book = this.open;
    if (!book) return;
    if (this.activeNote === n.id) this.activeNote = null;
    this.notes = this.notes.filter(x => x.id !== n.id);
    if (!this.notes.some(x => x.cfi === n.cfi)) void this.view?.deleteAnnotation({ value: n.cfi });
    try {
      await request(`/api/books/${book.slug}/notes/${n.id}`, "DELETE");
      this.flash(n.note ? "Note deleted" : "Highlight removed", () => void this.restoreNote(n));
    } catch (e) { this.error = (e as Error).message; this.notes = [...this.notes, n].sort((a, b) => a.fraction - b.fraction || a.id - b.id); }
  }
  private async restoreNote(n: BookNote): Promise<void> {
    const book = this.open;
    if (!book) return;
    this.toast = null;
    const { note } = await request<{ note: BookNote }>(`/api/books/${book.slug}/notes`, "POST", { cfi: n.cfi, quote: n.quote, note: n.note, chapter: n.chapter, fraction: n.fraction });
    if (note.note !== n.note) await request(`/api/books/${book.slug}/notes/${note.id}`, "PUT", { note: n.note });
    this.notes = [...this.notes, { ...note, note: n.note }].sort((a, b) => a.fraction - b.fraction || a.id - b.id);
    void this.view?.addAnnotation({ value: note.cfi });
  }
  private openNote(n: BookNote): void {
    if (this.narrow()) this.phoneView = "reader";
    void this.view?.goTo(n.cfi);
  }
  private onOverlay = (): void => { for (const n of this.notes) void this.view?.addAnnotation({ value: n.cfi }); };
  private onDraw = (e: CustomEvent<{ draw(f: unknown, o: unknown): void }>): void => {
    e.detail.draw(Overlayer.highlight, { color: HIGHLIGHT });
  };
  // Clicking a highlight opens its note in the notes column.
  private onShowNote = (e: CustomEvent<{ value: string }>): void => {
    const n = this.notes.find(x => x.cfi === e.detail.value);
    if (!n) return;
    this.showNotes();
    this.startNote(n);
  };

  // ── Bookmark: one per book, like the Quran's ────────────────────────────
  private async setBookmark(on: boolean, undoable = true): Promise<void> {
    const book = this.open, overview = this.overview, w = this.where;
    if (!book || !overview) return;
    const before = this.bookmark();
    const body = on && w ? { cfi: w.cfi, fraction: this.pageStart() } : { cfi: null };
    try {
      const { bookmark } = await request<{ bookmark: BookBookmark | null }>(`/api/books/${book.slug}/bookmark`, "PUT", body);
      this.putBookmark(book.slug, bookmark);
      const page = bookmark ? this.pageOf(bookmark.fraction) : null, was = before ? this.pageOf(before.fraction) : null;
      if (undoable && before) this.flash(bookmark ? `Bookmark moved to page ${page}` : `Bookmark removed from page ${was}`, () => void this.restoreBookmark(before));
    } catch (e) { this.error = (e as Error).message; }
  }
  private async restoreBookmark(b: BookBookmark): Promise<void> {
    this.toast = null;
    const { bookmark } = await request<{ bookmark: BookBookmark | null }>(`/api/books/${b.book}/bookmark`, "PUT", { cfi: b.cfi, fraction: b.fraction });
    this.putBookmark(b.book, bookmark);
  }
  private putBookmark(book: string, bookmark: BookBookmark | null): void {
    if (!this.overview) return;
    // History keeps his last four in each book, newest first, as the server does.
    let history = this.overview.bookmarkHistory;
    if (bookmark) {
      const others = history.filter(h => h.book !== book), mine = [bookmark, ...history.filter(h => h.book === book && h.cfi !== bookmark.cfi)].slice(0, 4);
      history = [...mine, ...others];
    }
    this.overview = { ...this.overview, bookmarks: [...this.overview.bookmarks.filter(b => b.book !== book), ...(bookmark ? [bookmark] : [])], bookmarkHistory: history };
    this.bookmarkHere = this.onThisPage(bookmark?.cfi);
  }
  // Right-click, Shift+F10 or a long press on the bookmark button: his last
  // four bookmarks in this book, as in the Quran. Picking one puts the
  // bookmark back there and opens that page.
  private closeHistory?: () => void;
  private pressTimer?: ReturnType<typeof setTimeout>;
  private pressStart: { x: number; y: number } | null = null;
  private skipClick = false;
  private showHistory(anchor: HTMLButtonElement): void {
    const book = this.open;
    if (!book || !this.overview || this.closeHistory || !anchor.isConnected) return;
    const mine = this.overview.bookmarkHistory.filter(h => h.book === book.slug);
    const byPage = new Map<number, BookBookmark>();
    for (const h of mine) { const p = this.pageOf(h.fraction); if (p && !byPage.has(p)) byPage.set(p, h); }
    const current = this.bookmark();
    this.closeHistory = openBookmarkHistory(anchor,
      { pinnedPage: current ? this.pageOf(current.fraction) : null, bookmarkHistory: [...byPage].map(([page, h]) => ({ page, savedAt: h.saved_at })) },
      page => {
        const h = byPage.get(page);
        if (!h) return;
        void this.view?.goTo(h.cfi);
        void request<{ bookmark: BookBookmark | null }>(`/api/books/${book.slug}/bookmark`, "PUT", { cfi: h.cfi, fraction: h.fraction })
          .then(r => this.putBookmark(book.slug, r.bookmark)).catch(e => { this.error = (e as Error).message; });
      },
      () => { this.closeHistory = undefined; });
  }
  private onBookmarkPress = (e: PointerEvent): void => {
    if (!e.isPrimary) return;
    this.skipClick = false;
    if (e.pointerType !== "touch") return;
    const anchor = e.currentTarget as HTMLButtonElement;
    this.pressStart = { x: e.clientX, y: e.clientY };
    this.pressTimer = setTimeout(() => { this.pressStart = null; this.skipClick = true; this.showHistory(anchor); }, 500);
  };
  private endBookmarkPress = (): void => { clearTimeout(this.pressTimer); this.pressStart = null; };

  private flash(text: string, undo?: () => void): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toast = { text, undo };
    this.toastTimer = setTimeout(() => { this.toast = null; }, 5000);
  }

  // ── Search the whole book ───────────────────────────────────────────────
  private onSearch(q: string): void {
    this.query = q;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    const run = ++this.searchRun;
    if (q.trim().length < 2 || /^(?:p(?:age|\.)?\s*)?\d{1,5}$/i.test(q.trim())) { this.found = []; this.close = false; this.searching = false; this.view?.clearSearch(); return; }
    this.searchTimer = setTimeout(() => void this.search(q.trim(), run), 300);
  }
  private async search(q: string, run: number): Promise<void> {
    const view = this.view;
    if (!view) return;
    this.searching = true;
    this.close = false;
    this.found = [];
    const found: Found[] = [];
    try {
      for await (const step of view.search({ query: q })) {
        if (run !== this.searchRun) return;
        if (step === "done") break;
        if ("subitems" in step) { found.push({ label: step.label, items: step.subitems }); this.found = [...found]; }
      }
      // Nothing word for word: he may remember the line, not its wording.
      if (!found.length && q.includes(" ")) {
        const close = await this.closeFinds(q);
        if (run !== this.searchRun) return;
        this.found = close; this.close = close.length > 0;
      }
    } catch { /* a half-finished search keeps what it found */ }
    if (run === this.searchRun) this.searching = false;
  }

  // The book's words for close matches, read once per open book.
  private chapters: Promise<Chapter[]> | null = null;
  private chaptersOf: FoliateView | null = null;
  private readChapters(view: FoliateView): Promise<Chapter[]> {
    if (this.chapters && this.chaptersOf === view) return this.chapters;
    this.chaptersOf = view;
    const sections = (view.book as unknown as { sections: Array<{ linear?: string; createDocument?: () => Promise<Document> }> }).sections;
    this.chapters = Promise.all(sections.map(async (section, index): Promise<Chapter | null> => {
      if (section.linear === "no" || !section.createDocument) return null;
      const doc = await section.createDocument();
      const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT);
      const nodes: Chapter["nodes"] = [];
      let text = "";
      for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) { nodes.push({ node: n, start: text.length }); text += n.data; }
      return { index, doc, text, nodes, words: wordsOf(text) };
    })).then(list => list.filter((c): c is Chapter => c !== null));
    return this.chapters;
  }
  private async closeFinds(q: string): Promise<Found[]> {
    const view = this.view;
    if (!view) return [];
    const chapters = await this.readChapters(view);
    // Rarer words count for more: "trusted" decides more than "we".
    const freq = new Map<string, number>();
    let total = 0;
    for (const c of chapters) for (const w of c.words) { freq.set(w.text, (freq.get(w.text) ?? 0) + 1); total++; }
    const weight = (w: string) => Math.log(1 + total / (1 + (freq.get(w) ?? 0)));
    const query = wordsOf(q).map(w => w.text);
    const hits = chapters.flatMap(c => closeMatches(c.words, query, weight, 4).map(h => ({ c, h })));
    hits.sort((a, b) => b.h.score - a.h.score);
    const at = (c: Chapter, offset: number) => {
      let i = c.nodes.length - 1;
      while (i > 0 && c.nodes[i]!.start > offset) i--;
      const n = c.nodes[i]!;
      return { node: n.node, offset: Math.min(n.node.length, offset - n.start) };
    };
    return hits.slice(0, 8).map(({ c, h }) => {
      const start = c.words[h.from]!.start, end = c.words[h.to]!.end;
      const range = c.doc.createRange();
      const a = at(c, start), b = at(c, end);
      range.setStart(a.node, a.offset); range.setEnd(b.node, b.offset);
      const label = this.chapterLabel((view as unknown as { getProgressOf(i: number, r: Range): { tocItem?: TocItem } }).getProgressOf(c.index, range)?.tocItem);
      const pre = c.text.slice(Math.max(0, start - 50), start), post = c.text.slice(end, end + 50);
      return { label, items: [{ cfi: view.getCFI(c.index, range), excerpt: { pre: pre.replace(/^\S*\s/, "…"), match: c.text.slice(start, end), post: post.replace(/\s\S*$/, "…") } }] };
    });
  }
  private openFound(cfi: string): void {
    if (this.narrow()) this.phoneView = "reader";
    void this.view?.goTo(cfi);
  }

  // ── Rendering: the shelf ────────────────────────────────────────────────
  private shelf() {
    const all = this.overview?.books ?? [];
    if (!all.length) return html`<div class="bk-empty">No books on the shelf yet.</div>`;
    // One cover per book: of its editions, the one he read last, else the first.
    const read = (b: Book) => this.spot(b.slug)?.updated_at ?? -1;
    const books = all.filter((b, i) => !b.group || all.findIndex(x => x.group === b.group) === i)
      .map(b => this.editions(b).reduce((best, e) => read(e) > read(best) ? e : best))
      // Books you can read first, cards (no text) after, so visitors aren't confused.
      .sort((a, b) => Number(!!a.noText) - Number(!!b.noText));
    return html`<div class="bk-shelf">${books.map(book => {
      const spot = this.spot(book.slug);
      const langs = this.editions(book).length > 1 ? ` · ${this.editions(book).map(e => (e.lang ?? "en").toUpperCase()).join(" / ")}` : "";
      return html`<button class="bk-book" @click=${() => { if (book.noText) this.info = book; else void this.openBook(book); }}
          aria-label=${book.noText ? `About ${book.title}` : `Open ${book.title}`}>
        ${this.cover(book)}
        <span class="bk-book-title" title=${book.title}>${book.title}</span>
        <span class="bk-book-meta">${spot?.chapter ? spot.chapter : `${book.author}, ${book.year}${langs}`}</span>
      </button>`;
    })}</div>`;
  }

  private cover(book: Book, extra = "") {
    return html`<div class="bk-cover ${extra}" style=${styleMap({ background: book.cover.bg, color: book.cover.ink })}>
      <span class="bk-cover-title">${book.title}</span>
      <span class="bk-cover-rule" aria-hidden="true"></span>
      <span class="bk-cover-author">${book.author}</span>
      ${book.private ? html`<span class="bk-private" title="Only you see this book. It never goes on the public site."><sc-icon name="lucide-lock"></sc-icon></span>` : nothing}
    </div>`;
  }
  /** A book shown without its text: the cover, a few lines about it and a link. */
  private infoCard(book: Book) {
    return html`<div class="bk-info-scrim" @click=${(e: Event) => { if (e.target === e.currentTarget) this.info = null; }}>
      <div class="bk-info" role="dialog" aria-modal="true" aria-label=${book.title}>
        ${this.cover(book, "bk-info-cover")}
        <div class="bk-info-text">
          <h2>${book.title}</h2>
          <p class="bk-info-meta">${book.author}, ${book.year}</p>
          ${book.about ? html`<p>${book.about}</p>` : nothing}
          <p class="bk-info-note">Not readable here: it's still under copyright.</p>
          ${book.link ? html`<a class="bk-info-link" href=${book.link} target="_blank" rel="noopener noreferrer">More about the book<sc-icon name="lucide-arrow-up-right"></sc-icon></a>` : nothing}
        </div>
        <button class="bk-icon bk-info-close" aria-label="Close" title="Close" @click=${() => { this.info = null; }}><sc-icon name="lucide-x"></sc-icon></button>
      </div>
    </div>`;
  }

  // ── Rendering: the left column, contents and search ─────────────────────
  private listPane() {
    const q = this.query.trim();
    return html`<div class="bk-list-head">
        <button class="bk-icon bk-phone-only" aria-label="Back to the page" title="Back to the page" @click=${() => { this.phoneView = "reader"; }}><sc-icon name="lucide-arrow-left"></sc-icon></button>
        <label class="bk-search"><sc-icon name="lucide-search"></sc-icon>
          <input type="search" aria-label="Search the book, a chapter or a page" placeholder="Search" .value=${this.query}
            @input=${(e: Event) => this.onSearch((e.target as HTMLInputElement).value)}></label>
        <button class="bk-icon bk-wide-only" aria-label="Hide contents" title="Hide contents" @click=${() => this.toggleList()}><sc-icon name="lucide-panel-left"></sc-icon></button>
      </div>
      <div class="bk-list bk-scroll">${q ? this.results(q) : this.contents()}</div>`;
  }
  private contents() {
    const toc = this.view?.book?.toc ?? [];
    const current = this.where?.tocItem?.href;
    const item = (t: TocItem, depth: number): unknown => html`
      <button class="bk-row depth-${depth} ${t.href === current && !t.subitems?.some(x => x.href === current) ? "is-current" : ""}" @click=${() => { if (this.narrow()) this.phoneView = "reader"; void this.view?.goTo(t.href); }}>${t.label}</button>
      ${t.subitems?.length ? t.subitems.map(s => item(s, depth + 1)) : nothing}`;
    return toc.length ? toc.map(t => item(t, 0)) : html`<p class="bk-quiet">${this.opening ? "Opening…" : "No contents in this book."}</p>`;
  }
  /** Chapters and a page a query names: "6", "p 120", "part two 6", "newspeak". */
  private lookups(q: string): { page: number | null; chapters: Array<{ label: string; href: string }> } {
    const total = this.pages();
    const num = q.match(/^(?:p(?:age|\.)?\s*)?(\d{1,5})$/i);
    const page = num && total && Number(num[1]) >= 1 && Number(num[1]) <= total ? Number(num[1]) : null;
    const words: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", first: "1", second: "2", third: "3" };
    const norm = (t: string) => fold(t).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).map(w => words[w] ?? w).filter(w => w !== "chapter" && w !== "ch" && w !== "part" && w !== "pt");
    const want = norm(q);
    const chapters: Array<{ label: string; href: string }> = [];
    if (!want.length) return { page, chapters };
    const walk = (items: TocItem[], parent: string) => {
      for (const t of items) {
        const label = parent && parent !== t.label ? `${parent}, ${t.label}` : t.label;
        const have = norm(label);
        // Every word he typed matches a word of the title in order: "2 6" is Part Two, Chapter 6.
        let at = 0;
        const ok = want.every(w => { const i = have.findIndex((h, j) => j >= at && (/^\d+$/.test(w) ? h === w : h.startsWith(w))); if (i < 0) return false; at = i + 1; return true; });
        if (ok) chapters.push({ label, href: t.href });
        if (t.subitems?.length) walk(t.subitems, t.label);
      }
    };
    walk(this.view?.book?.toc ?? [], "");
    return { page, chapters: chapters.slice(0, 8) };
  }
  private results(q: string) {
    const { page, chapters } = this.lookups(q);
    const go = (target: () => void) => () => { if (this.narrow()) this.phoneView = "reader"; target(); };
    const count = this.found.reduce((n, f) => n + f.items.length, 0);
    return html`${page ? html`<button class="bk-row bk-jump" @click=${go(() => this.goToPage(page))}><sc-icon name="lucide-arrow-right"></sc-icon>Go to page ${page}</button>` : nothing}
      ${chapters.map(c => html`<button class="bk-row bk-jump" @click=${go(() => void this.view?.goTo(c.href))}><sc-icon name="lucide-arrow-right"></sc-icon>${c.label}</button>`)}
      ${page || q.length < 2 || (chapters.length && !this.searching && !count) ? nothing : html`<p class="bk-quiet">${this.searching ? `Searching… ${count ? `${count} found so far` : ""}` : this.close ? `No exact match. Closest passages:` : count ? `${count} ${count === 1 ? "match" : "matches"} in the text` : `No “${q}” in the text.`}</p>`}
      ${this.found.map(f => html`<div class="bk-found-chapter">${f.label}</div>
        ${f.items.map(it => html`<button class="bk-row bk-found" @click=${() => this.openFound(it.cfi)}>
          <span>${it.excerpt.pre}<mark>${it.excerpt.match}</mark>${it.excerpt.post}</span></button>`)}`)}`;
  }

  // ── Rendering: the right column, his notes ──────────────────────────────
  private notesPane() {
    const q = fold(this.noteQuery.trim());
    const shown = q ? this.notes.filter(n => fold(`${n.quote} ${n.note} ${n.chapter}`).includes(q)) : this.notes;
    return html`<div class="bk-notes-head">
        <button class="bk-icon bk-phone-only" aria-label="Back to the page" title="Back to the page" @click=${() => { this.commitNote(); this.phoneView = "reader"; }}><sc-icon name="lucide-arrow-left"></sc-icon></button>
        <label class="bk-search"><sc-icon name="lucide-search"></sc-icon>
          <input type="search" aria-label="Search your notes" placeholder="Search your notes" .value=${this.noteQuery}
            @input=${(e: Event) => { this.noteQuery = (e.target as HTMLInputElement).value; }}></label>
        <button class="bk-icon bk-wide-only" aria-label="Hide your notes" title="Hide your notes" @click=${() => { this.commitNote(); this.toggleNotes(); }}><sc-icon name="lucide-x"></sc-icon></button>
      </div>
      <div class="bk-notes bk-scroll">
        ${!this.notes.length ? html`<p class="bk-quiet">No notes yet. Select a passage and right-click to add a note or highlight it.</p>`
          : !shown.length ? html`<p class="bk-quiet">No notes match.</p>`
          : shown.map(n => this.noteRow(n))}
      </div>`;
  }
  private noteRow(n: BookNote) {
    const editing = this.activeNote === n.id, page = this.pageOf(n.fraction);
    return html`<article class="bk-note ${editing ? "is-active" : ""}" data-id=${n.id}>
      <button class="bk-note-quote" title="Go to this passage" @click=${() => this.openNote(n)}>
        <span class="bk-note-where">${[n.chapter, page ? `p. ${page}` : ""].filter(Boolean).join(" · ")}</span>
        <q>${n.quote}</q>
      </button>
      ${editing ? html`<textarea rows="3" aria-label="Your note" placeholder="Write a note…" .value=${this.draft}
          @input=${(e: Event) => { this.draft = (e.target as HTMLTextAreaElement).value; }}
          @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) { e.preventDefault(); this.commitNote(); } }}
          @blur=${() => this.commitNote()}></textarea>`
        : n.note ? html`<p class="bk-note-text" @click=${(e: MouseEvent) => { if (!(e.target as Element).closest("a")) this.startNote(n); }}>${linked(n.note)}</p>` : nothing}
      <div class="bk-note-actions">
        ${editing ? nothing : html`<button class="bk-mini" @click=${() => this.startNote(n)}><sc-icon name=${n.note ? "lucide-pencil" : "lucide-square-pen"}></sc-icon>${n.note ? "Edit" : "Add a note"}</button>`}
        ${DEMO ? nothing : html`<button class="bk-mini" @click=${() => this.askMana(n.quote)}><sc-icon name="lucide-message-circle"></sc-icon>Ask Mana</button>`}
        <button class="bk-mini bk-mini-end" aria-label="Delete" title="Delete" @pointerdown=${(e: Event) => e.preventDefault()} @click=${() => void this.deleteNote(n)}><sc-icon name="lucide-trash-2"></sc-icon></button>
      </div>
    </article>`;
  }

  // ── Rendering: the page ─────────────────────────────────────────────────
  private lookPanel() {
    return html`<div class="bk-panel bk-look" role="dialog" aria-label="Reading look">
      <div class="bk-look-row" role="radiogroup" aria-label="Page">${THEMES.map(([id, label]) => html`
        <button role="radio" aria-checked=${this.theme === id} class="bk-swatch is-${id} ${this.theme === id ? "is-on" : ""}" @click=${() => this.setTheme(id)}>${label}</button>`)}</div>
      <div class="bk-look-row">
        <div class="bk-seg" role="radiogroup" aria-label="Typeface">
          <button role="radio" aria-checked=${this.face === "serif"} class=${this.face === "serif" ? "is-on" : ""} style="font-family: 'Roboto Serif', Georgia, serif" @click=${() => this.setFace("serif")}>Serif</button>
          <button role="radio" aria-checked=${this.face === "sans"} class=${this.face === "sans" ? "is-on" : ""} @click=${() => this.setFace("sans")}>Sans</button>
        </div>
        <div class="bk-seg" aria-label="Text size">
          <button aria-label="Smaller text" ?disabled=${this.size === SIZES[0]} @click=${() => this.stepSize(-1)}><span style="font-size: 12px">A</span></button>
          <button aria-label="Larger text" ?disabled=${this.size === SIZES[SIZES.length - 1]} @click=${() => this.stepSize(1)}><span style="font-size: 18px">A</span></button>
        </div>
      </div>
    </div>`;
  }
  private menuView() {
    const m = this.menu;
    if (!m) return nothing;
    const item = (icon: string, label: string, run: () => void) => html`<button role="menuitem" @click=${() => { this.menu = null; run(); }}><sc-icon name=${icon}></sc-icon><span>${label}</span></button>`;
    const p = m.picked;
    return html`<div class="bk-menu" role="menu" aria-label=${p ? "Passage" : "Page"} style=${styleMap({ left: `${m.left}px`, top: `${m.top}px` })}
      @keydown=${(e: KeyboardEvent) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const items = [...this.querySelectorAll<HTMLElement>(".bk-menu button")];
        const at = items.indexOf(document.activeElement as HTMLElement);
        items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      }}>
      ${p ? html`
        ${DEMO ? nothing : item("lucide-message-circle", "Ask Mana", () => this.askMana(p.text))}
        ${item("lucide-square-pen", "Add note", () => void this.addNote(p, true))}
        ${item("lucide-highlighter", "Highlight", () => void this.addNote(p, false))}
        ${item("lucide-copy", "Copy", () => { void navigator.clipboard?.writeText(p.text); this.clearSelection(); })}
        <div class="bk-menu-line" role="presentation"></div>` : DEMO ? nothing : item("lucide-message-circle", "Ask Mana about this page", () => this.askMana(this.pageText()))}
      ${item("bk-bookmark", this.bookmarkHere ? "Remove bookmark" : "Bookmark this page", () => void this.setBookmark(!this.bookmarkHere))}
    </div>`;
  }
  private bookmarkControl() {
    const b = this.bookmark(), here = this.bookmarkHere, page = b ? this.pageOf(b.fraction) : null;
    const label = here ? "Remove bookmark" : "Bookmark this page";
    return html`<div class="bk-bookmark-group ${b && !here ? "has-bookmark" : ""}">
      <button class="bk-icon bk-bookmark ${here ? "is-on" : ""}" aria-pressed=${here ? "true" : "false"} aria-label=${label} title=${`${label} (right-click for history)`}
        aria-description="Press Shift+F10 for bookmark history" aria-haspopup="menu" aria-expanded="false"
        @pointerdown=${this.onBookmarkPress} @pointerup=${this.endBookmarkPress} @pointercancel=${this.endBookmarkPress}
        @pointermove=${(e: PointerEvent) => { const p = this.pressStart; if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) this.endBookmarkPress(); }}
        @contextmenu=${(e: MouseEvent) => {
          e.preventDefault(); e.stopPropagation();
          if (this.pressStart || (e as PointerEvent).pointerType === "touch") this.skipClick = true;
          this.endBookmarkPress();
          this.showHistory(e.currentTarget as HTMLButtonElement);
        }}
        @keydown=${(e: KeyboardEvent) => { if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); this.showHistory(e.currentTarget as HTMLButtonElement); } }}
        @click=${(e: MouseEvent) => {
          if (this.skipClick && e.detail !== 0) { this.skipClick = false; return; }
          this.closeHistory?.();
          void this.setBookmark(!here);
        }}><sc-icon name="bk-bookmark"></sc-icon></button>
      ${b && !here ? html`<button class="bk-bookmark-go" aria-label=${`Go to bookmarked page${page ? `, ${page}` : ""}`} title="Go to bookmarked page"
        @click=${() => void this.view?.goTo(b.cfi)}>${page ?? "Go"}</button>` : nothing}
    </div>`;
  }
  private pager() {
    const page = this.page(), total = this.pages();
    return html`<div class="bk-turn">
      <button class="bk-icon" aria-label="Previous page" title="Previous page" @click=${() => void this.view?.goLeft()}><sc-icon name="lucide-chevron-left"></sc-icon></button>
      ${page && total ? html`<input class="bk-page-input" inputmode="numeric" aria-label=${`Page, of ${total}`} .value=${this.pageInput || String(page)}
          @focus=${(e: Event) => (e.target as HTMLInputElement).select()}
          @input=${(e: Event) => { this.pageInput = (e.target as HTMLInputElement).value.replace(/\D/g, "").slice(0, 5); }}
          @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); else if (e.key === "Escape") { this.pageInput = ""; (e.target as HTMLInputElement).blur(); } }}
          @blur=${() => { const n = Number(this.pageInput); this.pageInput = ""; if (n >= 1) this.goToPage(n); }} />
        <span class="bk-of">of ${total}</span>` : nothing}
      <button class="bk-icon" aria-label="Next page" title="Next page" @click=${() => void this.view?.goRight()}><sc-icon name="lucide-chevron-right"></sc-icon></button>
    </div>`;
  }
  /** Like the Quran's ع/EN: the edition's language; a click opens the next one at the same place. */
  private languageControl(book: Book) {
    const eds = this.editions(book);
    if (eds.length < 2) return nothing;
    const next = eds[(eds.indexOf(book) + 1) % eds.length]!;
    const name = (b: Book) => LANGUAGES[b.lang ?? "en"] ?? (b.lang ?? "en").toUpperCase();
    return html`<button class="bk-icon bk-lang" aria-label=${`${name(book)} edition. Switch to ${name(next)}`} title=${`Switch to ${name(next)}`}
      @click=${() => this.switchEdition(next)}><span lang=${book.lang ?? "en"}>${(book.lang ?? "en").toUpperCase()}</span></button>`;
  }
  private reader(book: Book) {
    const chapter = this.chapterLabel(this.where?.tocItem);
    const notesShown = !this.notesHidden;
    return html`<div class="bk-reader-head">
        ${this.listHidden ? html`<button class="bk-icon bk-wide-only bk-list-open" aria-label="Show contents" title="Show contents" @click=${() => this.toggleList()}><sc-icon name="lucide-panel-left"></sc-icon></button>` : nothing}
        <button class="bk-icon" aria-label="Back to the shelf" title="Shelf" @click=${() => this.backToShelf()}><sc-icon name="lucide-arrow-left"></sc-icon></button>
        <button class="bk-where" title="Contents and search" @click=${() => { if (this.narrow()) this.phoneView = "list"; else if (this.listHidden) this.toggleList(); else this.querySelector<HTMLInputElement>(".bk-list-head input")?.focus(); }}>
          <span class="bk-where-title">${book.title}</span>
          <span class="bk-where-chapter">${chapter}</span>
        </button>
        <span class="bk-spacer"></span>
        ${this.languageControl(book)}
        ${this.bookmarkControl()}
        <button class="bk-icon ${notesShown ? "is-open" : ""} bk-notes-toggle" aria-pressed=${notesShown} aria-label="Your notes" title="Your notes" @click=${() => { this.commitNote(); this.toggleNotes(); }}>
          <sc-icon name="lucide-file-text"></sc-icon>${this.notes.length ? html`<span class="bk-count">${this.notes.length}</span>` : nothing}</button>
        <button class="bk-icon bk-look-button ${this.look ? "is-open" : ""}" aria-label="Reading look" title="Reading look" aria-expanded=${this.look}
          @click=${() => { this.look = !this.look; }}><sc-icon name="lucide-type"></sc-icon></button>
      </div>
      <div class="bk-reader-main">
        <div class="bk-page">
          <div class="bk-stage-wrap">
            <div class="bk-stage" aria-label=${book.title}></div>
            ${this.opening ? html`<div class="bk-opening" role="status">Opening ${book.title}…</div>` : nothing}
            ${this.bookmarkHere ? html`<span class="bk-ribbon" role="img" aria-label="Bookmarked page" title="Bookmarked page"></span>` : nothing}
            ${this.touchPick ? html`<div class="bk-pickbar" style=${styleMap({ left: `${this.touchPick.left}px`, top: `${this.touchPick.top}px` })}
                @pointerdown=${(e: Event) => e.preventDefault()}>
              ${DEMO ? nothing : html`<button @click=${() => { const t = this.touchPick!.text; this.clearSelection(); this.askMana(t); }}><sc-icon name="lucide-message-circle"></sc-icon>Ask</button>`}
              <button @click=${() => void this.addNote(this.touchPick!, true)}><sc-icon name="lucide-square-pen"></sc-icon>Note</button>
              <button @click=${() => void this.addNote(this.touchPick!, false)}><sc-icon name="lucide-highlighter"></sc-icon>Highlight</button>
            </div>` : nothing}
          </div>
          <div class="bk-foot">${this.pager()}</div>
        </div>
        ${notesShown ? html`<section class="bk-notes-pane bk-wide-only" aria-label="Your notes">${this.notesPane()}</section>` : nothing}
      </div>
      ${this.look ? this.lookPanel() : nothing}`;
  }

  override render() {
    const book = this.open;
    return html`<div class="bk-root">
      ${book ? nothing : html`<div class="page-name bk-toolbar"><h2 class="bk-title">Books</h2></div>`}
      ${this.error ? html`<div class="bk-message" role="alert"><span>${this.error}</span>
        <button aria-label="Dismiss" @click=${() => { this.error = ""; }}><sc-icon name="lucide-x"></sc-icon></button></div>` : nothing}
      ${!this.overview && !this.error ? html`<div class="bk-empty" role="status">Opening Books…</div>`
        : book ? html`<div class="bk-body" data-view=${this.phoneView} data-list=${this.listHidden ? "hidden" : "shown"}>
            <div class="bk-list-pane">${this.listPane()}</div>
            <div class="bk-divider" aria-hidden="true"></div>
            <div class="bk-reader">${this.reader(book)}</div>
            <section class="bk-phone-notes" aria-label="Your notes">${this.phoneView === "notes" ? this.notesPane() : nothing}</section>
          </div>` : this.shelf()}
      ${this.info && !book ? this.infoCard(this.info) : nothing}
      ${this.menuView()}
      <div class="bk-toasts" role="status">${this.toast ? html`<div class="bk-toast"><span>${this.toast.text}</span>
        ${this.toast.undo ? html`<button @click=${() => this.toast?.undo?.()}>Undo</button>` : nothing}</div>` : nothing}</div>
    </div>`;
  }
}
