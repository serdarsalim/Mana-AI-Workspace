// The desktop's picture and its windows. What a window shows comes from the shell (`page`), so a page is the same one a
// phone gets; which windows are open and where they are is in lib/desktop.ts.
//
// Kept smooth on purpose: a window that is being dragged is moved by the graphics card alone (one transform per frame,
// written straight to the element, nothing redrawn), and its place is saved when it's let go. At rest a window has no
// transform at all, because one would trap the menus a page pins to the screen.

import { html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import { TailwindElement } from "@/base/tailwind-element";
import { StoreController } from "@/store/lit-binding";
import { paneOpening } from "@/lib/api-cache";
import {
  CHAT, closeApp, deskArea, desktopStore, fillApp, focusApp, frontPage, frontWindow, minimizeApp, openingOf, placeApp, snapApp,
} from "@/lib/desktop";
import { MIN_SIZE, centerRect, findWin, hiddenIds, liftRect, moveRect, resizeRect, shownRect, zoneAt, zoneRect, type Edge, type Rect, type Win, type Zone } from "@/lib/window-manager";
import { CAN_CHOOSE_BACKGROUND, backgroundStore, changeBackground, pageTheme, refreshBackground, toolsBackground } from "@/lib/tools-background";
import { openMenu } from "@/components/ui/open-menu";
import "@/components/tools/tools-wallpaper";
import "./desktop.css";

const EDGES: readonly Edge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
/** Where ⌃⌥ with this key puts the window in front. */
const PLACE_KEYS: Readonly<Record<string, Zone | "center">> = { ArrowLeft: "left", ArrowRight: "right", KeyF: "fill", KeyC: "center" };
/** Between two restored windows filling in, so opening Mana with five of them doesn't stall it. */
const NEXT_WINDOW_MS = 180;
/** How much of a window without a title bar row moves it. */
const TOP_STRIP = 52;
/** What a press on a title bar is for itself, not for moving the window. */
const CONTROLS = "button, a, input, textarea, select, label, summary, [contenteditable]:not([contenteditable=false]), [role=menu], [role=button], [role=separator], [role=slider], [draggable=true]";
/** A press that moves less than this is a click. */
const DRAG_FROM = 3;

const minOf = (id: string) => openingOf(id).min ?? MIN_SIZE;
const calm = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;
const box = (r: Rect): string => `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;

/** Where a window goes when it's minimized, and comes back from: its icon in the Dock. */
export const dockIcon = (id: string): HTMLElement | null => document.querySelector(`.mana-dock [data-app="${CSS.escape(id)}"]`);

@customElement("mana-desktop")
export class ManaDesktop extends TailwindElement {
  /** What the app's window shows. Null while nobody knows yet whether this person may see it. */
  @property({ attribute: false }) page: (id: string) => TemplateResult | null = () => null;
  @property({ attribute: false }) label: (id: string) => string = (id) => id;
  /** A window with a title bar of its own (the chat's: who you're talking to). */
  @property({ attribute: false }) bar: (id: string) => TemplateResult | null = () => null;
  /** Who is signed in decides what pages show, so a change draws them again. */
  @property({ attribute: false }) viewer: unknown = null;

  /** The windows whose page is in. The rest are frames until their turn. */
  @state() private filled = new Set<string>();
  /** Bumped to mount a page again on a fresher copy (lib/api-cache). */
  @state() private again = new Map<string, number>();
  private openings = new Map<number, string>();
  /** Open before this page load: they appear at once, without the opening animation. */
  private restored = new Set(desktopStore.getState().desk.wins.map((w) => w.id));
  private fillTimer?: ReturnType<typeof setTimeout>;
  private area = deskArea();
  private leaving = new Set<string>();
  private themeWatch = new MutationObserver(() => this.requestUpdate());

  constructor() {
    super();
    new StoreController(this, desktopStore, (s) => s.desk);
    new StoreController(this, backgroundStore);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    addEventListener("resize", this.onResize);
    addEventListener("blur", this.onBlur);
    addEventListener("mana-cache-stale", this.onStale);
    addEventListener("keydown", this.onTab, true);
    addEventListener("keydown", this.onPlaceKey, true);
    this.addEventListener("pointerdown", this.onPress, true);
    this.addEventListener("focusin", this.onFocusIn);
    this.themeWatch.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    void refreshBackground();
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    removeEventListener("resize", this.onResize);
    removeEventListener("blur", this.onBlur);
    removeEventListener("mana-cache-stale", this.onStale);
    removeEventListener("keydown", this.onTab, true);
    removeEventListener("keydown", this.onPlaceKey, true);
    this.removeEventListener("pointerdown", this.onPress, true);
    this.removeEventListener("focusin", this.onFocusIn);
    this.themeWatch.disconnect();
    clearTimeout(this.fillTimer);
    this.stopDrag?.();
    backgroundStore.setState({ choosing: null, error: "" });
  }

  private onResize = (): void => { this.area = deskArea(); this.requestUpdate(); };

  // Before the page's own handlers, so they already find their window in front. The three buttons work on a window behind
  // without bringing it forward, as on a Mac.
  private onPress = (e: PointerEvent): void => {
    const at = e.target as Element;
    const id = at.closest(".mana-win-lights") ? undefined : at.closest<HTMLElement>("[data-win]")?.dataset["win"];
    if (id) focusApp(id);
  };
  private tabbedAt = 0;
  private onTab = (e: KeyboardEvent): void => { if (e.key === "Tab") this.tabbedAt = performance.now(); };
  /** Tabbing into a window brings it forward. A page that takes the cursor by itself while it fills in behind gives it
   *  back, or he'd be typing into a window he can't see. */
  private onFocusIn = (e: FocusEvent): void => {
    const at = e.target as HTMLElement, id = at.closest<HTMLElement>("[data-win]")?.dataset["win"];
    if (!id || at.closest(".mana-win-lights") || id === frontWindow() || id === frontPage()) return;
    if (performance.now() - this.tabbedAt < 100) { focusApp(id); return; }
    if (e.relatedTarget instanceof HTMLElement && e.relatedTarget.isConnected) e.relatedTarget.focus({ preventScroll: true });
    else at.blur();
  };

  /** A press inside an embedded page (a mail, a site) never reaches this one: it only takes the focus. */
  private onBlur = (): void => {
    const frame = document.activeElement;
    const id = frame instanceof HTMLIFrameElement ? frame.closest<HTMLElement>("[data-win]")?.dataset["win"] : undefined;
    if (id) focusApp(id);
  };

  /** The page opened on the browser's copy and the server has something newer: mount it again, on that. */
  private onStale = (e: Event): void => {
    const id = this.openings.get((e as CustomEvent<{ openId: number }>).detail?.openId);
    if (!id || !findWin(desktopStore.getState().desk, id)) return;
    this.opening(id);
    this.again = new Map(this.again).set(id, (this.again.get(id) ?? 0) + 1);
  };
  private opening(id: string): void {
    for (const [n, of] of this.openings) if (of === id) this.openings.delete(n);
    if (id !== CHAT) this.openings.set(paneOpening(id, true), id);
  }

  // One page at a time, the front one first, then what can be seen, then what's behind. One in the Dock waits until
  // it's asked for: most evenings that is never.
  protected override willUpdate(): void {
    const { desk } = desktopStore.getState();
    for (const id of this.filled) if (!findWin(desk, id)) this.filled.delete(id);
    for (const id of this.restored) if (!findWin(desk, id)) this.restored.delete(id);
    if (this.fillTimer) return;
    const hidden = hiddenIds(desk, this.area, minOf);
    const waiting = [...desk.stack].reverse().filter((id) => !this.filled.has(id) && (id === CHAT || !findWin(desk, id)?.min) && this.page(id));
    const next = waiting.find((id) => id === frontPage(desk) || id === CHAT) ?? waiting.find((id) => !hidden.has(id)) ?? waiting[0];
    if (!next) return;
    // The front page and the chat are what he's looking at. The others follow, spread out.
    const now = next === frontPage(desk) || next === CHAT || !this.restored.has(next);
    if (now) { this.fill(next); this.willUpdate(); return; }
    this.fillTimer = setTimeout(() => { this.fillTimer = undefined; this.fill(next); this.requestUpdate(); }, NEXT_WINDOW_MS);
  }
  private fill(id: string): void {
    this.opening(id);
    this.filled.add(id);
  }

  private wasFront: string | null = null;
  protected override updated(): void {
    const { desk } = desktopStore.getState(), front = frontWindow();
    for (const w of desk.wins) this.returning(w);
    for (const id of this.wasMin.keys()) if (!findWin(desk, id)) this.wasMin.delete(id);
    if (front !== this.wasFront) {
      this.wasFront = front;
      // Another window came forward without a click (the chat opened it): the cursor doesn't stay in the one behind.
      const at = document.activeElement, win = at?.closest<HTMLElement>("[data-win]")?.dataset["win"];
      if (win && win !== front && at instanceof HTMLElement) at.blur();
    }
    if (!CAN_CHOOSE_BACKGROUND || !backgroundStore.getState().choosing) return;
    import("@/components/tools/tools-background-picker").then((m) => m.showBackgroundPicker())
      .catch(() => backgroundStore.setState({ choosing: null, error: "The background picker couldn't open. Try again." }));
  }

  // ── Opening, closing, the Dock ─────────────────────────────────────────────

  private frame(id: string): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(`[data-win="${CSS.escape(id)}"]`);
  }

  /** The move that takes a window onto its Dock icon. */
  private toDock(el: HTMLElement, id: string): Keyframe {
    const from = el.getBoundingClientRect(), icon = dockIcon(id)?.getBoundingClientRect();
    if (!icon) return { transform: "scale(.96)", opacity: 0 };
    const x = icon.x + icon.width / 2 - (from.x + from.width / 2), y = icon.y + icon.height / 2 - (from.y + from.height / 2);
    return { transform: `translate(${x}px, ${y}px) scale(${Math.max(0.04, icon.width / from.width)})`, opacity: 0.2 };
  }

  /** Plays a window's way out, then takes it off the screen. */
  private async leave(id: string, to: Keyframe, ms: number, then: () => void): Promise<void> {
    const el = this.frame(id);
    if (this.leaving.has(id)) return;
    if (el && !calm()) {
      this.leaving.add(id);
      el.style.pointerEvents = "none";
      await el.animate([{ transform: "none", opacity: 1 }, to], { duration: ms, easing: "cubic-bezier(.4, 0, .9, .6)", fill: "forwards" }).finished.catch(() => undefined);
      this.leaving.delete(id);
      then();
      await this.updateComplete;
      for (const a of el.getAnimations()) a.cancel();
      el.style.pointerEvents = "";
    } else then();
  }
  /** The red button. The chat only goes to the Dock: what's half typed in it, and what other pages send it, stay. */
  close(id: string): void {
    if (id === CHAT) return this.minimize(id);
    void this.leave(id, { transform: "scale(.96)", opacity: 0 }, 110, () => closeApp(id));
  }
  minimize(id: string): void {
    const el = this.frame(id);
    if (el) void this.leave(id, this.toDock(el, id), 220, () => minimizeApp(id));
  }

  private wasMin = new Map<string, boolean>();
  /** Coming back out of the Dock: the same way it went in. */
  private returning(w: Win): void {
    const before = this.wasMin.get(w.id);
    this.wasMin.set(w.id, w.min);
    if (!before || w.min || calm()) return;
    const el = this.frame(w.id);
    el?.animate([this.toDock(el, w.id), { transform: "none", opacity: 1 }], { duration: 240, easing: "cubic-bezier(.2, .8, .2, 1)" });
  }

  /** Any change of size he didn't draw himself (fill, a half, back again) glides instead of jumping. */
  private glide(id: string, change: () => void): void {
    const el = this.frame(id), from = el?.getBoundingClientRect();
    change();
    if (!el || !from || calm()) return;
    void this.updateComplete.then(() => {
      const to = el.getBoundingClientRect();
      if (!to.width || !to.height) return;
      el.animate([
        { transformOrigin: "0 0", transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${from.width / to.width}, ${from.height / to.height})` },
        { transformOrigin: "0 0", transform: "none" },
      ], { duration: 200, easing: "cubic-bezier(.2, .8, .2, 1)" });
    });
  }
  /** ⌃⌥ with ← or → puts the window in front on that half, with F over the whole screen, with C in the middle at its own size. */
  private onPlaceKey = (e: KeyboardEvent): void => {
    if (!e.ctrlKey || !e.altKey || e.metaKey || e.shiftKey || e.isComposing) return;
    const zone = PLACE_KEYS[e.code], id = frontWindow();
    // AltGr on a Windows keyboard says Ctrl and Alt too, and types a letter.
    if (zone === undefined || !id || (!/Mac/.test(navigator.platform) && e.getModifierState("AltGraph"))) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat && !this.stopDrag) this.place(id, zone);
  };
  private place(id: string, zone: Zone | "center"): void {
    this.glide(id, () => {
      focusApp(id);
      const win = findWin(desktopStore.getState().desk, id);
      if (zone !== "center") snapApp(id, zone);
      else if (win) placeApp(id, centerRect(win, this.area, openingOf(id).min));
    });
  }
  private zoom(id: string): void { this.glide(id, () => fillApp(id)); }

  private tileMenu(e: MouseEvent, id: string): void {
    e.preventDefault();
    const zone = findWin(desktopStore.getState().desk, id)?.zone ?? null;
    const to = (z: Zone | "center") => () => this.place(id, z);
    openMenu({
      anchor: e.currentTarget as HTMLElement, label: "Place the window", side: "in", point: { x: e.clientX, y: e.clientY },
      entries: [
        { label: "Fill the screen", icon: "lucide-maximize", run: to("fill") },
        { label: "Left half", icon: "lucide-panel-left", run: to("left") },
        { label: "Right half", icon: "lucide-panel-right", run: to("right") },
        { label: "Center", icon: "lucide-square-dot", run: to("center") },
        ...(zone ? [{ label: "Back to its size", icon: "lucide-minimize", run: () => this.zoom(id) }] : []),
      ],
    });
  }

  // ── Moving and resizing by hand ────────────────────────────────────────────

  private stopDrag?: () => void;
  private preview: Zone | null = null;

  /** Follows the pointer once per frame until it's let go. `end` gets false when the drag was called off. */
  private follow(e: PointerEvent, frame: (dx: number, dy: number, at: PointerEvent) => void, end: (done: boolean) => void): void {
    const target = e.currentTarget as HTMLElement;
    let last = e, raf = 0, started = false;
    const draw = (): void => { raf = 0; frame(last.clientX - e.clientX, last.clientY - e.clientY, last); };
    const move = (m: PointerEvent): void => {
      if (m.pointerId !== e.pointerId) return;
      last = m;
      if (!started) {
        if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < DRAG_FROM) return;
        started = true;
        // Held by the title bar whatever is under it: a page's own canvas or embedded page can't swallow the move.
        try { target.setPointerCapture(e.pointerId); } catch { /* the listeners below still follow it */ }
        this.toggleAttribute("data-moving", true);
      }
      raf ||= requestAnimationFrame(draw);
    };
    const stop = (done: boolean): void => {
      cancelAnimationFrame(raf);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
      removeEventListener("keydown", key, true);
      removeEventListener("selectstart", noSelection, true);
      this.stopDrag = undefined;
      if (!started) return;
      if (done) draw();
      this.toggleAttribute("data-moving", false);
      end(done);
    };
    const up = (u: PointerEvent): void => { if (u.pointerId === e.pointerId) { last = u; stop(true); } };
    const cancel = (c: PointerEvent): void => { if (c.pointerId === e.pointerId) stop(false); };
    const key = (k: KeyboardEvent): void => { if (k.key === "Escape") { k.preventDefault(); k.stopPropagation(); stop(false); } };
    // The drag would mark the text it passes over.
    const noSelection = (s: Event): void => s.preventDefault();
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
    addEventListener("keydown", key, true);
    addEventListener("selectstart", noSelection, true);
    this.stopDrag = () => stop(false);
  }

  /** A window without a title bar row is moved by its page's top strip, wherever nothing there takes the press itself. */
  private onTopDown = (id: string) => ({ capture: true, handleEvent: (e: PointerEvent): void => {
    if (this.bar(id) || !this.inTopStrip(e)) return;
    const at = e.target as HTMLElement;
    // A press on the page's own scrollbar scrolls it.
    if (at.scrollHeight > at.clientHeight && e.clientX > at.getBoundingClientRect().left + at.clientLeft + at.clientWidth) return;
    // A map or a drawn room would be dragged along with the window.
    if (at.closest("canvas, svg") && !at.closest(CONTROLS)) { e.stopPropagation(); focusApp(id); }
    this.onBarDown(e, id);
  } });
  private inTopStrip(e: MouseEvent): boolean {
    return e.clientY - (e.currentTarget as HTMLElement).getBoundingClientRect().top < TOP_STRIP;
  }
  private onBarDown(e: PointerEvent, id: string): void {
    if (e.button !== 0 || e.composedPath().some((n) => n instanceof Element && n.matches(CONTROLS))) return;
    const el = this.frame(id), win = findWin(desktopStore.getState().desk, id);
    if (!el || !win) return;
    const { area } = this;
    const at = shownRect(win, area, minOf(id));
    let start = at, to = at, zone: Zone | null = null;
    this.follow(e, (dx, dy, p) => {
      if (win.zone && start === at) {
        // Pulled out of its place: its own size again, still under the pointer.
        start = liftRect(win, area, e.clientX, minOf(id));
        el.style.cssText = `${box(start)};z-index:${el.style.zIndex}`;
      }
      to = moveRect(start, dx, dy, area);
      el.style.transform = `translate3d(${to.x - start.x}px, ${to.y - start.y}px, 0)`;
      zone = zoneAt(p.clientX, p.clientY, area);
      this.showPreview(zone);
    }, (done) => {
      this.showPreview(null);
      const z = el.style.zIndex;
      if (!done) { el.style.cssText = `${box(at)};z-index:${z}`; return; }
      if (zone) {
        // Remember where it came from, so the green button takes it back there.
        this.glide(id, () => { el.style.transform = ""; if (!win.zone) placeApp(id, at); snapApp(id, zone); });
        return;
      }
      el.style.cssText = `${box(to)};z-index:${z}`;
      placeApp(id, to);
    });
  }

  private onEdgeDown(e: PointerEvent, id: string, edge: Edge): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = this.frame(id), win = findWin(desktopStore.getState().desk, id);
    if (!el || !win) return;
    const { area } = this, min = minOf(id), at = shownRect(win, area, min), z = el.style.zIndex;
    let to = at;
    this.follow(e, (dx, dy) => {
      to = resizeRect(at, edge, dx, dy, area, min);
      el.style.cssText = `${box(to)};z-index:${z}`;
    }, (done) => {
      if (done) placeApp(id, to); else el.style.cssText = `${box(at)};z-index:${z}`;
    });
  }

  /** Where the window will land if he lets go here. */
  private showPreview(zone: Zone | null): void {
    if (zone === this.preview) return;
    this.preview = zone;
    const el = this.renderRoot.querySelector<HTMLElement>(".mana-snap");
    if (!el) return;
    el.classList.toggle("is-on", !!zone);
    // Just under the window he's holding, over all the others.
    if (zone) el.style.cssText = `${box(zoneRect(zone, this.area))};z-index:${2 * desktopStore.getState().desk.stack.length - 1}`;
  }

  // ── Drawing ────────────────────────────────────────────────────────────────

  private onWallpaperMenu(e: MouseEvent): void {
    if (!CAN_CHOOSE_BACKGROUND) return;
    e.preventDefault();
    const { desk } = desktopStore.getState();
    const open = desk.wins.filter((w) => !w.min);
    openMenu({
      // Not the wallpaper itself: a press on a menu's own anchor leaves it open, and here that press means "never mind".
      anchor: this.renderRoot.querySelector<HTMLElement>(".mana-snap")!, label: "Desktop", side: "in", point: { x: e.clientX, y: e.clientY },
      entries: [
        { label: "Change background", icon: "lucide-image", run: changeBackground },
        ...(open.length ? [{ label: "Minimize all windows", icon: "lucide-minus", run: () => { for (const w of open) this.minimize(w.id); } }] : []),
        ...(desk.wins.length > 1 ? [{ label: "Close all windows", icon: "lucide-x", run: () => { for (const w of desk.wins) if (!w.min || w.id !== CHAT) this.close(w.id); } }] : []),
      ],
    });
  }

  private window(w: Win, front: string | null, page: string | null, z: number, hidden: Set<string>) {
    const { id } = w;
    const label = this.label(id), own = this.bar(id);
    const content = this.filled.has(id) ? this.page(id) : null;
    const resting = hidden.has(id) ? (w.min ? "min" : "covered") : null;
    const name = (what: string): string => `${what} ${label}`;
    const bare = !own;
    const fill = (e: MouseEvent): void => { if (!(e.target as Element).closest(CONTROLS)) this.zoom(id); };
    return html`<section class="mana-win ${id === CHAT ? "mana-chat-card" : ""} ${bare ? "is-bare" : ""} ${id === front ? "is-front" : ""} ${w.zone ? "is-placed" : ""} ${this.restored.has(id) ? "" : "is-new"}"
      data-win=${id} data-resting=${resting ?? nothing} ?data-ui-driver-skip=${id !== page} aria-label=${label} ?inert=${w.min}
      style=${`${box(shownRect(w, this.area, minOf(id)))};z-index:${2 * z + 2}`}
      @pointerdown=${this.onTopDown(id)}
      @dblclick=${(e: MouseEvent) => { if (bare && this.inTopStrip(e)) fill(e); }}>
      <header class="mana-win-bar ${own ? "is-tall" : ""}" @pointerdown=${(e: PointerEvent) => { if (!bare) this.onBarDown(e, id); }}
        @dblclick=${(e: MouseEvent) => { if (!bare) fill(e); }}>
        <div class="mana-win-lights">
          <button type="button" class="is-close" aria-label=${name("Close")} @click=${() => this.close(id)}><i></i></button>
          <button type="button" class="is-min" aria-label=${name("Minimize")} @click=${() => this.minimize(id)}><i></i></button>
          <button type="button" class="is-fill" aria-label=${name(w.zone ? "Restore" : "Fill the screen with")} @click=${() => this.zoom(id)}
            @contextmenu=${(e: MouseEvent) => this.tileMenu(e, id)}><i></i></button>
        </div>
        ${own ?? nothing}
      </header>
      <div class="mana-win-body" data-pane=${id === CHAT ? nothing : id} ?data-front=${id === page}>${keyed(this.again.get(id) ?? 0, content ?? nothing)}</div>
      ${w.zone ? nothing : EDGES.map((edge) => html`<div class="mana-win-edge is-${edge}" aria-hidden="true" @pointerdown=${(e: PointerEvent) => this.onEdgeDown(e, id, edge)}></div>`)}
    </section>`;
  }

  override render() {
    const { desk } = desktopStore.getState();
    const { choosing } = backgroundStore.getState();
    const theme = pageTheme(), shown = choosing ?? theme, background = toolsBackground(shown);
    const front = frontWindow(), page = frontPage(desk), hidden = hiddenIds(desk, this.area, minOf);
    return html`
      <div class="mana-desk" data-background=${background?.kind ?? "unknown"} data-showing=${shown === theme ? nothing : shown}
        @contextmenu=${(e: MouseEvent) => this.onWallpaperMenu(e)}>
        ${background?.kind === "default" ? nothing : html`<tools-wallpaper sharp .background=${background}></tools-wallpaper>`}
      </div>
      <div class="mana-wins ${choosing ? "is-aside" : ""}">
        ${repeat(desk.wins, (w) => w.id, (w) => this.window(w, front, page, desk.stack.indexOf(w.id), hidden))}
        <div class="mana-snap" aria-hidden="true"></div>
      </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "mana-desktop": ManaDesktop;
  }
}
