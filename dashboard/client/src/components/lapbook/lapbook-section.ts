// Lap Book: a picture book for a baby on a parent's lap. One big picture and
// one big word a page, in the family's language. A tap anywhere says the word
// from its recording (with the word switched off, a little sound instead) and
// wiggles the picture; the next tap turns the page, and a pause after each tap
// stops frantic flipping. Swipe, the arrow keys, a letter key (the first card
// starting with it, again for the next) or All cards go anywhere else. One book per
// country; the book and the word switch are kept per device, nothing on the
// server. Ported from the lap-book repo's mock/index.html.
//
// Files: the books come from /api/lapbook/books with each card's picture and
// word URL. Only the open page and its neighbours load (pictures shown, words
// fetched and decoded), so the far-away cockpit never pulls a whole book.
import { blub, move, moveFor, rain, rainFor, speak, speaks, twemoji } from "./lapbook-fx";
import { html, nothing, type PropertyValues } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import { TailwindElement } from "@/base/tailwind-element";
import type { LapBook } from "@shared/types";
import { cardForKey, findCards, mixCards } from "./lapbook-find";
import "./lapbook.css";
import { hearsKeys, watchFront } from "@/lib/desktop";

const BOOK_KEY = "lapbook.book";
const SAY_KEY = "lapbook.say";
const MIX_KEY = "lapbook.shuffle";
const deal = (): number => Math.floor(Math.random() * 1e9) + 1;
const TAP_PAUSE_MS = 1300; // after a tap the next one waits this long
const KEY_PAUSE_MS = 600; // after a key press
const TILE_PAUSE_MS = 400; // a tile in All cards doesn't play again this soon
const TILE_MIN = 90; // All cards on a wide screen: the tiles grow between these sizes to fit the whole set
const TILE_MAX = 240;
const TURN_SAY_MS = 550; // a turned page says its word once it has slid in
const AUTO_MS = 4500; // autoplay turns the page this long after the last turn
const NEAR = 2; // pages on each side of the open one whose pictures load
const KEEP = 3; // pages on each side whose words stay decoded
// Each book's flag in the country menu, by book id; a book without one shows its name alone.
const FLAGS: Record<string, string> = { turkey: "🇹🇷", malaysia: "🇲🇾", austria: "🇦🇹", english: "🇮🇪" };

// Little sounds for when the spoken word is off; card.snd names one.
type Note = (freq: number, at: number, len: number, type?: OscillatorType, vol?: number, slideTo?: number) => void;
const SOUNDS: Record<string, (note: Note) => void> = {
  chime: (n) => [523, 659, 784].forEach((f, i) => n(f, i * 0.12, 0.8)),
  pop: (n) => n(300, 0, 0.25, "sine", 0.3, 700),
  clink: (n) => { n(1760, 0, 0.4, "triangle", 0.12); n(2637, 0.03, 0.5, "sine", 0.08); },
  meow: (n) => n(700, 0, 0.6, "triangle", 0.14, 420),
  horn: (n) => { n(110, 0, 1.1, "sawtooth", 0.06); n(165, 0, 1.1, "triangle", 0.1); },
  whoosh: (n) => n(200, 0, 0.9, "sine", 0.15, 520),
  bell: (n) => [784, 659, 523].forEach((f, i) => n(f, i * 0.25, 1, "triangle", 0.12)),
  drum: (n) => { n(90, 0, 0.35, "sine", 0.4, 50); n(90, 0.28, 0.35, "sine", 0.35, 50); },
  lull: (n) => [392, 330, 294, 262].forEach((f, i) => n(f, i * 0.35, 1.1, "sine", 0.15)),
};

function synth(a: AudioContext): Note {
  return (freq, at, len, type = "sine", vol = 0.22, slideTo) => {
    const t = a.currentTime + at, o = a.createOscillator(), g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + len * 0.8);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + len);
    o.connect(g);
    g.connect(a.destination);
    o.start(t);
    o.stop(t + len + 0.05);
  };
}

function stored(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
function save(key: string, value: string): void { try { localStorage.setItem(key, value); } catch { /* private mode */ } }
const calm = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

@customElement("lapbook-section")
export class LapbookSection extends TailwindElement {
  @state() private books: LapBook[] | null = null;
  @state() private failed = false;
  @state() private bookId = stored(BOOK_KEY) ?? "";
  @state() private cur = 0;
  @state() private near: ReadonlySet<number> = new Set();
  @state() private sayOn = stored(SAY_KEY) !== "off";
  @state() private finding = false;
  @state() private search = "";
  @state() private picking = false; // the country menu is open
  // The book on the whole screen, as in The office: the browser's full screen
  // where it has one for a page element, and where it doesn't (an iPhone) the
  // book laid over the page.
  @state() private full = false;
  @state() private mix = stored(MIX_KEY) === "off" ? 0 : deal(); // shuffle, on by default: 0 is the book's own order, any other number one dealt order
  private mixed?: { from: LapBook; mix: number; book: LapBook };
  @state() private auto = false; // autoplay: the pages turn and speak by themselves
  private autoTimer: ReturnType<typeof setTimeout> | undefined;
  @state() private fullOver = false;

  @query(".lb-root") private root?: HTMLElement;
  @query(".lb-book") private scroller?: HTMLElement;
  @query(".lb-find-input") private findInput?: HTMLInputElement;
  @query(".lb-find-open") private findButton?: HTMLButtonElement;
  @query(".lb-pick-open") private pickButton?: HTMLButtonElement;

  private greeted = -1; // the page whose first tap was answered: the next tap turns it
  // Celebrations (lapbook-fx.ts): the last page that got its arrival effect, pages opened this
  // visit (every 10th throws confetti), and a press-and-hold that twirls the picture.
  private arrived = -1;
  private opened = 0;
  private holdTimer?: ReturnType<typeof setTimeout>;
  private held = false;
  private tapPause = 0;
  private keyPause = 0;
  private tileTaps = new Map<number, number>(); // when each tile in All cards last played
  private turnTimer: ReturnType<typeof setTimeout> | undefined;
  private watched: HTMLElement | null = null;
  private pageWatch: IntersectionObserver | null = null;
  private sizeWatch = new ResizeObserver(() => this.onResize());
  private ctx: AudioContext | null = null;
  private voice: AudioBufferSourceNode | null = null;
  private playing = 0;
  private bytes = new Map<string, Promise<ArrayBuffer | null>>();
  private words = new Map<string, Promise<AudioBuffer | null>>();

  private get book(): LapBook | undefined {
    const base = this.books?.find((b) => b.id === this.bookId) ?? this.books?.[0];
    if (!base || !this.mix) return base;
    if (this.mixed?.from !== base || this.mixed.mix !== this.mix) this.mixed = { from: base, mix: this.mix, book: { ...base, cards: mixCards(base.cards) } };
    return this.mixed.book;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    // Back on the page (it was moved): watch the pages again.
    if (this.books) this.requestUpdate();
    else void this.load();
    document.addEventListener("keydown", this.onKey);
    document.addEventListener("fullscreenchange", this.onFullscreen);
    document.addEventListener("pointerdown", this.onPress, true);
    window.addEventListener("blur", this.onBlur);
    // Behind another window the book stops turning by itself and talking.
    this.stopFront = watchFront(this, (front) => { if (!front && this.auto) { this.stopAuto(); this.hush(); } });
  }
  private stopFront?: () => void;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("keydown", this.onKey);
    document.removeEventListener("fullscreenchange", this.onFullscreen);
    document.removeEventListener("pointerdown", this.onPress, true);
    window.removeEventListener("blur", this.onBlur);
    this.stopFront?.();
    this.picking = false;
    clearTimeout(this.turnTimer);
    this.stopAuto();
    this.pageWatch?.disconnect();
    this.pageWatch = null;
    this.watched = null;
    this.sizeWatch.disconnect();
    if (document.fullscreenElement && this.contains(document.fullscreenElement)) void document.exitFullscreen().catch(() => {});
    this.hush();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  private async load(): Promise<void> {
    this.failed = false;
    try {
      const res = await fetch("/api/lapbook/books");
      const data = (await res.json()) as { books?: LapBook[] };
      if (!res.ok || !Array.isArray(data.books)) throw new Error("no books");
      this.books = data.books;
    } catch {
      this.failed = true;
    }
  }

  protected override willUpdate(changed: PropertyValues): void {
    // A book opens on its first page.
    if (changed.has("books") || changed.has("bookId") || changed.has("mix")) {
      this.cur = 0;
      this.greeted = -1;
      this.arrived = -1;
      this.near = this.around(0);
    }
  }

  protected override updated(changed: PropertyValues): void {
    this.watch();
    if (this.finding && (changed.has("finding") || changed.has("search") || changed.has("books") || changed.has("bookId"))) this.fit();
  }

  /** Follows the open book's pages: the page mostly in view is the open one. */
  private watch(): void {
    const el = this.scroller ?? null;
    if (el === this.watched) return;
    this.pageWatch?.disconnect();
    this.pageWatch = null;
    this.watched = el;
    if (!el || !this.root) return;
    this.sizeWatch.observe(this.root);
    el.scrollLeft = this.cur * el.clientWidth;
    this.paint(this.cur);
    this.prefetch(this.cur);
    this.arrive(this.cur);
    this.pageWatch = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting || e.intersectionRatio <= 0.6) continue;
        const i = Number((e.target as HTMLElement).dataset.i);
        if (i !== this.cur || !e.target.classList.contains("on")) this.mark(i);
      }
    }, { root: el, threshold: [0.6] });
    for (const page of this.pages()) this.pageWatch.observe(page);
  }

  private pages(): HTMLElement[] {
    return [...(this.scroller?.children ?? [])] as HTMLElement[];
  }

  private around(i: number): ReadonlySet<number> {
    const n = this.book?.cards.length ?? 0, near = new Set<number>();
    for (let j = Math.max(0, i - NEAR); j <= Math.min(n - 1, i + NEAR); j++) near.add(j);
    return near;
  }

  /** The open page's picture says hello; the others stop wiggling. */
  private paint(i: number): void {
    this.pages().forEach((page, j) => {
      if (j !== i) page.classList.remove("tap");
      page.classList.toggle("on", j === i);
    });
  }

  /** Page i is open: the pictures and words around it load. */
  private mark(i: number): void {
    this.cur = i;
    this.paint(i);
    this.near = this.around(i);
    this.prefetch(i);
    this.arrive(i);
  }

  /** A page just opened: its picture moves its own way and its effect rains. Easter eggs: the
   *  book's last page and every 10th page opened throw big confetti; 1 page in 25 turns golden. */
  private arrive(i: number): void {
    if (i === this.arrived) return;
    this.arrived = i;
    const card = this.book?.cards[i], page = this.pages()[i], n = this.book?.cards.length ?? 0;
    if (!card || !page) return;
    this.opened++;
    page.classList.remove("is-gold");
    const m = moveFor(card.k);
    if (m) move(page, m);
    if (i === n - 1 && n > 1) { rain(page, "confetti", true); return; }
    if (this.opened % 10 === 0) { rain(page, "confetti", true); return; }
    if (Math.random() < 1 / 25) { page.classList.add("is-gold"); rain(page, "sparkles", true); return; }
    const r = rainFor(card.k);
    if (r) rain(page, r);
  }

  /** The word was said: a card with a speech bubble now says its line ("blub blub"). */
  private afterSay(i: number): void {
    const card = this.book?.cards[i], art = this.pages()[i]?.querySelector<HTMLElement>(".lb-art"), a = this.ctx;
    if (!card || !art || !speaks(card.k) || i !== this.cur) return;
    speak(art, card.k);
    if (a && !matchMedia("(prefers-reduced-motion: reduce)").matches) blub(a);
  }

  // A press held on the page twirls the picture and throws sparkles (a secret); the tap it ends in is swallowed.
  private onHoldStart = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    clearTimeout(this.holdTimer);
    this.held = false;
    const i = this.cur;
    this.holdTimer = setTimeout(() => {
      const page = this.pages()[i];
      if (!page || i !== this.cur) return;
      this.held = true;
      move(page, "twirl");
      rain(page, "sparkles", true);
    }, 700);
  };
  private onHoldEnd = (): void => { clearTimeout(this.holdTimer); };

  private wiggle(i: number): void {
    const page = this.pages()[i];
    if (!page) return;
    page.classList.remove("tap");
    void page.offsetWidth; // restarts the animation
    page.classList.add("tap");
    const r = rainFor(this.book?.cards[i]?.k ?? "");
    if (r) rain(page, r); // a tap brings the card's effect back
  }

  /** Slides to page i; a page further than the next one is there at once. */
  private show(i: number): void {
    const el = this.scroller, n = this.book?.cards.length ?? 0;
    if (!el || !n) return;
    const to = Math.max(0, Math.min(n - 1, i));
    const far = Math.abs(to - this.cur) > 1;
    this.cur = to;
    el.scrollTo({ left: to * el.clientWidth, behavior: far || calm() ? "auto" : "smooth" });
  }

  /** Goes straight to page i and says it, as a letter key or All cards does. */
  private jump(i: number, say = true): void {
    const el = this.scroller;
    if (!el) return;
    this.greeted = i;
    el.scrollTo({ left: i * el.clientWidth, behavior: Math.abs(i - this.cur) > 1 || calm() ? "auto" : "smooth" });
    this.mark(i);
    this.wiggle(i);
    if (say) this.play(i);
  }

  /** One tap anywhere: the picture says hello; the next tap turns the page. */
  private onTap(): void {
    if (this.held) { this.held = false; return; }
    const n = this.book?.cards.length ?? 0, now = performance.now();
    if (!n || now < this.tapPause) return;
    this.tapPause = now + TAP_PAUSE_MS;
    if (this.auto) this.queueAuto();
    const i = this.cur;
    if (this.greeted !== i) {
      this.greeted = i;
      this.wiggle(i);
      this.play(i);
      return;
    }
    if (i < n - 1) {
      this.show(i + 1);
      clearTimeout(this.turnTimer);
      this.turnTimer = setTimeout(() => { this.greeted = this.cur; this.play(this.cur); }, TURN_SAY_MS);
    } else {
      this.greeted = -1;
      this.show(0);
    }
  }

  // ── Sound ────────────────────────────────────────────────────────────────
  /** The audio context, made (or woken) inside a tap or key press, as browsers require. */
  private audio(): AudioContext | null {
    if (this.ctx?.state === "closed") this.ctx = null;
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      try { this.ctx = Ctx ? new Ctx() : null; } catch { this.ctx = null; }
    }
    if (this.ctx && this.ctx.state !== "running") void this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  private fetchBytes(url: string): Promise<ArrayBuffer | null> {
    let got = this.bytes.get(url);
    if (!got) {
      got = fetch(url).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
      this.bytes.set(url, got);
      void got.then((b) => { if (!b && this.bytes.get(url) === got) this.bytes.delete(url); });
    }
    return got;
  }

  private decode(url: string, a: AudioContext): Promise<AudioBuffer | null> {
    let word = this.words.get(url);
    if (!word) {
      // A copy: decoding hands the bytes over, and they may be needed again.
      word = this.fetchBytes(url).then((b) => (b ? a.decodeAudioData(b.slice(0)) : null)).catch(() => null);
      this.words.set(url, word);
      void word.then((w) => { if (!w && this.words.get(url) === word) this.words.delete(url); });
    }
    return word;
  }

  /** The open page's word and its neighbours' start loading; words far away are let go
      (but `also`, a tile just tapped in All cards). */
  private prefetch(i: number, also?: string): void {
    const cards = this.book?.cards ?? [];
    const keep = new Set(cards.slice(Math.max(0, i - KEEP), i + KEEP + 1).map((c) => c.audio));
    if (also) keep.add(also);
    for (const map of [this.words, this.bytes]) for (const url of [...map.keys()]) if (!keep.has(url)) map.delete(url);
    if (!this.sayOn) return;
    for (const c of [cards[i], cards[i + 1], cards[i - 1]]) {
      if (!c) continue;
      if (this.ctx) void this.decode(c.audio, this.ctx);
      else void this.fetchBytes(c.audio);
    }
  }

  private sound(a: AudioContext, name: string): void {
    (SOUNDS[name] ?? SOUNDS.pop)!(synth(a));
  }

  /** Says page i's word, or plays its little sound with the word switched off. */
  private play(i: number): void {
    const card = this.book?.cards[i], a = this.audio();
    if (!card || !a) return;
    const turn = ++this.playing;
    if (!this.sayOn) {
      this.sound(a, card.snd);
      if (speaks(card.k)) setTimeout(() => { if (turn === this.playing) this.afterSay(i); }, 700);
      return;
    }
    void this.decode(card.audio, a).then((word) => {
      if (turn !== this.playing || this.ctx !== a) return;
      if (!word) { this.sound(a, card.snd); return; } // the recording didn't come: a sound still answers the tap
      this.hush();
      const source = a.createBufferSource();
      source.buffer = word;
      source.connect(a.destination);
      source.onended = () => { if (turn === this.playing) this.afterSay(i); };
      source.start();
      this.voice = source;
    });
  }

  private hush(): void {
    try { this.voice?.stop(); } catch { /* already ended */ }
    this.voice = null;
  }

  // ── Keys ─────────────────────────────────────────────────────────────────
  // An arrow turns one page and says it. A letter brings up a card starting
  // with it, pressing it again the next one; any other key picks a card at
  // random, for a baby on the keyboard. Every key waits out a short pause and
  // a held key counts once. Keys typed into a field are left alone.
  private onKey = (e: KeyboardEvent): void => {
    const book = this.book;
    if (!book || !this.scroller || !hearsKeys(this)) return;
    if (this.picking) { this.menuKey(e); return; }
    if (this.finding) {
      if (e.key === "Escape") { e.preventDefault(); void this.closeFind(); }
      return;
    }
    if (e.key === "Escape") { if (this.fullOver) this.fullOver = false; return; }
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.composedPath()[0];
    // Up or down on the country button opens its menu.
    if (target === this.pickButton && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); void this.openPick(); return; }
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, select, textarea"))) return;
    // Enter and Space still press a focused button or link, once however long they're held.
    if ((e.key === "Enter" || e.key === " ") && target instanceof Element
      && target.closest("button, a[href], summary, [role=button], [role=link], [role=menuitem], [role=tab], [role=option]")) {
      if (e.repeat) e.preventDefault();
      return;
    }
    const arrow = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!arrow && e.key.length !== 1 && e.key !== "Enter") return;
    e.preventDefault();
    if (e.repeat) return;
    const now = performance.now();
    if (now < this.keyPause) return;
    this.keyPause = this.tapPause = now + KEY_PAUSE_MS;
    if (this.auto) this.queueAuto();
    // An arrow turns one page and says it, as a letter does; the first and last pages stay put.
    if (arrow) {
      const next = this.cur + arrow;
      if (next >= 0 && next < book.cards.length) this.jump(next);
      return;
    }
    this.jump(cardForKey(book.cards.map((c) => c.w), this.cur, e.key));
  };

  // ── All cards ────────────────────────────────────────────────────────────
  // Every card as a tile. A tap says the tile's card where it is (or plays its
  // sound) and wiggles it; the grid stays, so a baby can tap around. The tile's
  // corner button or Enter opens the card's page.
  private async openFind(): Promise<void> {
    this.search = "";
    this.stopAuto();
    this.finding = true;
    await this.updateComplete;
    this.findInput?.focus();
  }

  private async closeFind(): Promise<void> {
    this.finding = false;
    this.tileTaps.clear();
    await this.updateComplete;
    this.findButton?.focus();
  }

  /** Opens card i's page; `say` false when its tile has only just said it. */
  private pick(i: number, say = true): void {
    this.finding = false;
    this.tileTaps.clear();
    this.jump(i, say);
    void this.updateComplete.then(() => this.findButton?.focus({ preventScroll: true }));
  }

  /** On a wide screen the tiles grow until every tile in the list fits without
      scrolling, from 90 up to 240 px; only a list too long for that scrolls.
      It tries each column count and keeps the biggest tile, as the mock does.
      A phone's grid (the CSS under 520 px) leaves these sizes unused and scrolls. */
  private fit(): void {
    const grid = this.querySelector<HTMLElement>(".lb-find-grid"), n = grid?.children.length ?? 0;
    if (!grid || !n) return;
    const cs = getComputedStyle(grid), gap = parseFloat(cs.rowGap) || 0;
    const w = grid.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const h = grid.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    let best = 0;
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      best = Math.max(best, Math.min((w - gap * (cols - 1)) / cols, (h - gap * (rows - 1)) / rows));
    }
    const tile = Math.floor(Math.max(TILE_MIN, Math.min(best, TILE_MAX)));
    grid.style.setProperty("--cols", String(Math.max(1, Math.min(n, Math.floor((w + gap) / (tile + gap))))));
    grid.style.setProperty("--tile", `${tile}px`);
  }

  private onTile(e: MouseEvent, i: number): void {
    const now = performance.now();
    // Tapped again this soon: just wait. A baby taps fast, and a fast second
    // tap must not throw her out of the grid; only the corner button or Enter opens.
    if (now - (this.tileTaps.get(i) ?? -Infinity) < TILE_PAUSE_MS) return;
    this.tileTaps.set(i, now);
    const tile = (e.currentTarget as HTMLElement).closest<HTMLElement>(".lb-tile");
    if (tile) {
      tile.classList.remove("tap");
      void tile.offsetWidth; // restarts the wiggle
      tile.classList.add("tap");
    }
    const card = this.book?.cards[i];
    this.play(i);
    this.prefetch(this.cur, card?.audio);
  }

  // ── Country menu ─────────────────────────────────────────────────────────
  // Mana's own menu, anchored under its button inside the book, so it shows
  // in full screen too. It opens on the current country; while it's open the
  // keys move through it and never reach the book.
  private menuItems(): HTMLButtonElement[] {
    return [...this.querySelectorAll<HTMLButtonElement>(".lb-menu button")];
  }

  private async openPick(): Promise<void> {
    this.picking = true;
    await this.updateComplete;
    const items = this.menuItems();
    (items.find((b) => b.getAttribute("aria-checked") === "true") ?? items[0])?.focus();
  }

  private closePick(refocus = false): void {
    if (!this.picking) return;
    this.picking = false;
    if (refocus) this.pickButton?.focus();
  }

  private togglePick(): void {
    if (this.picking) this.closePick(true);
    else void this.openPick();
  }

  /** Keys while the menu is open: up and down move, Enter picks, Esc closes, Tab leaves. */
  private menuKey(e: KeyboardEvent): void {
    if (e.key === "Escape") { e.preventDefault(); this.closePick(true); return; }
    if (e.key === "Tab") { this.closePick(); return; }
    const items = this.menuItems(), n = items.length, at = items.indexOf(document.activeElement as HTMLButtonElement);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    let to = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (step) to = at < 0 ? (step > 0 ? 0 : n - 1) : (at + step + n) % n;
    if (to < 0 || !n) return;
    e.preventDefault();
    items[to]!.focus();
  }

  /** A press outside the open menu closes it; on the book that press does nothing else. */
  private onPress = (e: PointerEvent): void => {
    if (!this.picking) return;
    const path = e.composedPath();
    if (path.some((n) => n instanceof HTMLElement && n.classList.contains("lb-pick"))) return;
    this.closePick();
    if (this.scroller && path.includes(this.scroller)) this.tapPause = Math.max(this.tapPause, performance.now() + 600);
  };

  private onBlur = (): void => this.closePick();

  private pickBook(id: string): void {
    this.closePick(true);
    if (id === this.book?.id) return;
    this.stopAuto();
    this.hush();
    this.bookId = id;
    save(BOOK_KEY, id);
  }

  // ── Bar ──────────────────────────────────────────────────────────────────

  // ── Autoplay ─────────────────────────────────────────────────────────────
  // Turns a page every few seconds and says its word, and stops on the last page.
  // A tap or key still works and restarts the wait; All cards, another book or
  // leaving the page stops it.
  private toggleAuto(): void {
    if (this.auto) { this.stopAuto(); return; }
    this.auto = true;
    this.greeted = this.cur;
    this.play(this.cur); // inside the click, so the browser lets the sound play
    this.queueAuto();
  }

  private queueAuto(): void {
    clearTimeout(this.autoTimer);
    this.autoTimer = setTimeout(this.autoTurn, AUTO_MS);
  }

  private autoTurn = (): void => {
    const n = this.book?.cards.length ?? 0;
    if (!this.auto || this.cur >= n - 1) { this.stopAuto(); return; }
    this.show(this.cur + 1);
    clearTimeout(this.turnTimer);
    this.turnTimer = setTimeout(() => { this.greeted = this.cur; this.play(this.cur); }, TURN_SAY_MS);
    this.queueAuto();
  };

  private stopAuto(): void {
    clearTimeout(this.autoTimer);
    this.auto = false;
  }

  /** Shuffle on deals a fresh order from the first page; off goes back to the book's own order. */
  private toggleMix(): void {
    this.stopAuto();
    this.hush();
    this.mix = this.mix ? 0 : deal();
    save(MIX_KEY, this.mix ? "on" : "off");
  }

  private toggleSay(): void {
    this.sayOn = !this.sayOn;
    save(SAY_KEY, this.sayOn ? "on" : "off");
    if (this.sayOn) this.prefetch(this.cur);
  }

  private onFullscreen = (): void => {
    this.full = Boolean(this.root) && document.fullscreenElement === this.root;
  };

  private toggleFull(): void {
    if (document.fullscreenElement) { void document.exitFullscreen().catch(() => {}); return; }
    if (this.fullOver) { this.fullOver = false; return; }
    const el = this.root;
    if (el && document.fullscreenEnabled) el.requestFullscreen().catch(() => { this.fullOver = true; });
    else this.fullOver = true;
  }

  private onResize(): void {
    const el = this.scroller;
    if (el) el.scrollLeft = this.cur * el.clientWidth; // stays on its page through a resize or full screen
    if (this.finding) this.fit();
  }

  override render() {
    if (this.failed) {
      return html`<div class="flex-1 grid place-items-center text-sm" role="alert">
        <button type="button" class="rounded-lg p-3 hover:bg-hover" @click=${() => void this.load()}>Couldn't open the picture books. Retry</button>
      </div>`;
    }
    if (!this.books) return html`<div class="flex-1 grid place-items-center text-sm" role="status"><span>Opening Lap Book…</span></div>`;
    const book = this.book;
    if (!book?.cards.length) return html`<div class="flex-1 grid place-items-center text-sm text-muted">No picture books yet.</div>`;
    const n = book.cards.length, cur = Math.min(this.cur, n - 1), whole = this.full || this.fullOver;
    return html`
      <div class="lb-root ${this.fullOver ? "is-over" : ""}" ?data-covers-screen=${this.fullOver}>
        ${keyed(`${book.id}:${this.mix}`, html`<div class="lb-book" role="region" aria-label=${book.name} @click=${this.onTap}
          @pointerdown=${this.onHoldStart} @pointerup=${this.onHoldEnd} @pointercancel=${this.onHoldEnd} @pointerleave=${this.onHoldEnd} @scroll=${this.onHoldEnd}>
          ${book.cards.map((c, i) => html`<section class="lb-pg" data-i=${i} style=${`--lb-bg: ${c.bg};${c.fg ? ` --lb-fg: ${c.fg};` : ""}`}>
            <div class="lb-art">${this.near.has(i) ? html`<img class="lb-pic" src=${c.img} alt="" draggable="false">` : nothing}</div>
            <div class="lb-word" lang=${book.lang}><b>${c.w}</b></div>
          </section>`)}
        </div>`)}
        <div class="lb-top ${this.fullOver ? "" : "by-lights [--lead:12px]"}">
          <span class="lb-group">
            ${this.finding ? nothing : this.renderPick(book)}
          </span>
          <span class="lb-group">
            <button type="button" class="lb-btn lb-find-open" @click=${() => void this.openFind()}>List</button>
            <button type="button" class="lb-btn" aria-pressed=${this.sayOn ? "true" : "false"} @click=${this.toggleSay}>Words: ${this.sayOn ? "On" : "Off"}</button>
            <button type="button" class="lb-btn lb-icon" aria-pressed=${this.mix ? "true" : "false"} aria-label=${this.mix ? "Book order" : "Shuffle"} title=${this.mix ? "Back to book order" : "Shuffle"} @click=${this.toggleMix}>
              <sc-icon name="lucide-shuffle"></sc-icon>
            </button>
            <button type="button" class="lb-btn lb-icon" aria-pressed=${this.auto ? "true" : "false"} aria-label=${this.auto ? "Stop autoplay" : "Autoplay"} title=${this.auto ? "Stop autoplay" : "Autoplay"} @click=${this.toggleAuto}>
              <sc-icon name=${this.auto ? "lucide-pause" : "lucide-play"}></sc-icon>
            </button>
            <span class="lb-tag">${cur + 1} of ${n}</span>
            <button type="button" class="lb-btn lb-icon" aria-label=${whole ? "Leave full screen" : "Full screen"} title=${whole ? "Leave full screen" : "Full screen"} @click=${this.toggleFull}>
              <sc-icon name=${whole ? "lucide-minimize" : "lucide-maximize"}></sc-icon>
            </button>
          </span>
        </div>
        <div class="lb-progress" aria-hidden="true"><span><i style=${`width: ${((cur + 1) / n) * 100}%`}></i></span></div>
        ${this.finding ? this.renderFind(book) : nothing}
      </div>`;
  }

  // The country button and its menu. One at a time: in the bar, or beside the search in All cards.
  private renderPick(book: LapBook) {
    if (!this.books || this.books.length < 2) return nothing;
    return html`<span class="lb-pick">
              <button type="button" class="lb-btn lb-pick-open ${FLAGS[book.id] ? "has-flag" : ""}" aria-haspopup="menu"
                aria-expanded=${this.picking ? "true" : "false"} aria-label=${`Country: ${book.name}`}
                @click=${this.togglePick}>
                ${FLAGS[book.id] ? html`<img class="lb-flag" src=${twemoji(FLAGS[book.id]!)} alt="" />` : nothing}
                <span class="lb-pick-name">${book.name}</span>
                <sc-icon name="lucide-chevron-down" aria-hidden="true"></sc-icon>
              </button>
              ${this.picking ? html`<div class="mana-chat-menu is-anchored lb-menu" role="menu" aria-label="Country">
                ${this.books.map((b) => html`<button type="button" role="menuitemradio" aria-checked=${b.id === book.id ? "true" : "false"} @click=${() => this.pickBook(b.id)}>
                  ${FLAGS[b.id] ? html`<img class="lb-flag" src=${twemoji(FLAGS[b.id]!)} alt="" />` : html`<span class="lb-flag"></span>`}
                  <span lang=${b.lang}>${b.name}</span>
                  ${b.id === book.id ? html`<sc-icon name="lucide-check" aria-hidden="true"></sc-icon>` : nothing}
                </button>`)}
              </div>` : nothing}
            </span>`;
  }

  private renderFind(book: LapBook) {
    const { hits, soon } = findCards(book.cards, book.todo, this.search), first = hits[0];
    return html`<div class="lb-find" role="dialog" aria-modal="true" aria-label="List">
      <div class="lb-find-bar">
        ${this.renderPick(book)}
        <input class="lb-find-input" type="search" placeholder="Search cards" autocomplete="off" aria-label="Search cards" .value=${this.search}
          @input=${(e: Event) => { this.search = (e.target as HTMLInputElement).value; }}
          @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter" && first) { e.preventDefault(); this.pick(first[1]); } }}>
        <button type="button" class="lb-btn" @click=${() => void this.closeFind()}>Close</button>
      </div>
      <div class="lb-find-grid">
        ${repeat(hits, ([c]) => c.k, ([c, i]) => html`<div class="lb-tile" style=${`--lb-bg: ${c.bg};${c.fg ? ` --lb-fg: ${c.fg};` : ""}`}>
          <button type="button" class="lb-say" lang=${book.lang} @click=${(e: MouseEvent) => this.onTile(e, i)}
            @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); if (!e.repeat) this.pick(i); } }}>
            <img src=${c.img} alt="" loading="lazy" draggable="false">${c.w}
          </button>
          <button type="button" class="lb-open" aria-label=${`Open ${c.w}`} title=${`Open ${c.w}`} @click=${() => this.pick(i)}>
            <span class="lb-open-dot"><sc-icon name="lucide-arrow-up-right" aria-hidden="true"></sc-icon></span>
          </button>
        </div>`)}
        ${soon.map((w) => html`<div class="lb-soon"><span>picture coming</span><b lang=${book.lang}>${w}</b></div>`)}
        ${hits.length || soon.length ? nothing : html`<p>No card with that name yet</p>`}
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "lapbook-section": LapbookSection;
  }
}
