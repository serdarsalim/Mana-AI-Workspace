// Tools launcher — the "app grid" pane. Lists every placeable tool from the
// registry (/api/tools, via the store's tools slice) and lets you flip each
// between living in the sidebar and being available through Tools only.
//
// This pane is itself a pinned mode ("tools"), not a registry tool — so it
// never appears in its own grid and can't be moved.

import { EXTENSION_SCREENS } from "@/lib/screens";
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import type { ToolInfo, ToolPlacement } from "@/api/client";
import { repeat } from "lit/directives/repeat.js";
import { flipFrom, startLiveDrag, type LiveDragState } from "@/lib/live-reorder";
import { GRID_COLUMNS, PAGE_SIZE, layoutSpots, moveToPage, pageCount, parseSpots, swapSpots, trimSpots, type Spots } from "@/lib/tool-grid";
import { openToolContextMenu } from "./tool-context-menu";
import { internalToolHref } from "@/lib/tool-routes";
import { appIconSrc } from "@/lib/app-icons";
import { overSidebar, sendPin, PIN_DROP, PIN_HOVER } from "@/lib/sidebar-pin";
import { backgroundStore, CAN_CHOOSE_BACKGROUND, changeBackground, pageTheme, refreshBackground, toolsBackground } from "@/lib/tools-background";
import "./tools-wallpaper";
import "./tools-launcher.css";

/** The Settings tile: opens Settings in the app card (mana-app listens for OPEN_SETTINGS). */
export const OPEN_SETTINGS = "mana-open-settings";
const SETTINGS_TILE: ToolInfo = { name: "settings", label: "Settings", icon: "settings", type: "link", placement: "standalone", target: "#/tools/settings", scope: "all", order: 10_000 };

/** Where each app sits on the Tools page (see lib/tool-grid). */
const SPOTS_KEY = "cockpit.tools_grid";


/** Lower case without accents, so "ozet" finds "Özet". */
const fold = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

@customElement("tools-launcher")
export class ToolsLauncher extends TailwindElement {
  private unsub?: () => void;
  private unsubBackground?: () => void;
  /** Light and dark each have their own background. */
  private themeWatch = new MutationObserver(() => this.requestUpdate());
  private dismissMenu?: () => void;
  private cancelPress?: () => void;
  private heldUntil = 0;
  @state() private saving = false;
  @state() private editing = false;
  @state() private error = "";
  @state() private announcement = "";
  /** The drag in progress: the spots in their new order, and where the lifted icon is. */
  @state() private live: LiveDragState | null = null;
  /** What's typed in the search field; the grid shows only matching apps while it has text. */
  @state() private query = "";
  @state() private searchFocused = false;
  /** The home screen in view, and whether they are swiping between screens
   *  (on a phone the search pill turns into the screen dots meanwhile). */
  @state() private page = 0;
  @state() private swiping = false;
  private swipeTimer?: ReturnType<typeof setTimeout>;
  /** A layout just saved, shown until the save comes back, so a drop doesn't flash the old one. */
  private pending: Spots | null = null;
  /** Arranging was switched on by a mouse drag, so it ends with the drag. */
  private arrangeForDrag = false;
  private lastSave: Promise<void> = Promise.resolve();
  private stopDrag?: () => void;
  private clickBlockedUntil = 0;

  private visibleTools(): ToolInfo[] {
    const tools = manaStore.getState().tools.filter(t => this.placeable(t));
    // Settings isn't a registry tool (it's a page over the whole shell), but it
    // sits in the grid like an app. Only once the registry has loaded, so the
    // grid doesn't open with Settings alone.
    return tools.length ? [...tools, SETTINGS_TILE] : tools;
  }

  private spots(): Spots {
    const saved = this.pending ?? parseSpots(manaStore.getState().settings[SPOTS_KEY]);
    // While arranging there is one empty screen past the last, to move an app to.
    return layoutSpots(this.visibleTools().map(t => t.name), saved, this.editing);
  }

  // Each spot has a key: the tool's name, or "empty:<n>" for a free spot.
  private keys(spots: Spots): string[] {
    return spots.map((n, i) => n ?? `empty:${i}`);
  }

  private saveSpots(spots: Spots, moved?: string): Promise<void> {
    this.error = "";
    const trimmed = trimSpots(spots);
    this.pending = trimmed;
    this.requestUpdate();
    this.lastSave = (async () => {
      try {
        await manaStore.getState().setSetting(SPOTS_KEY, JSON.stringify(trimmed));
        if (moved) this.announcement = `${this.labelOf(moved)} moved`;
      } catch {
        this.error = "Could not save where your apps are. Please try again.";
      } finally {
        if (this.pending === trimmed) { this.pending = null; this.requestUpdate(); }
      }
    })();
    return this.lastSave;
  }

  private pagesEl(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(".mana-launcher-pages");
  }

  private goToPage(p: number, smooth = true): void {
    const el = this.pagesEl();
    if (!el) return;
    el.scrollTo({ left: p * el.clientWidth, behavior: smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto" });
  }

  private onPagesScroll(): void {
    const el = this.pagesEl();
    if (!el || !el.clientWidth) return;
    this.page = Math.round(el.scrollLeft / el.clientWidth);
    this.swiping = true;
    clearTimeout(this.swipeTimer);
    this.swipeTimer = setTimeout(() => { this.swiping = false; }, 700);
  }

  /** Arranging ends (Done, or the end of a mouse drag): the spare screen goes,
   *  so step back if it was the one in view. */
  private stopArranging(): void {
    this.editing = false;
    this.arrangeForDrag = false;
    void this.updateComplete.then(() => {
      const last = pageCount(this.spots()) - 1;
      if (this.page > last) this.goToPage(last, false);
    });
  }

  private labelOf(name: string): string {
    const t = this.visibleTools().find(x => x.name === name);
    return t?.label || name;
  }

  private slotEls(): HTMLElement[] {
    return [...this.renderRoot.querySelectorAll<HTMLElement>("[data-spot]")];
  }

  private async beginDrag(e: PointerEvent, name: string): Promise<void> {
    // Dragging arranges, as on a phone: the spare screen appears to the right.
    if (!this.editing) {
      this.editing = true;
      this.arrangeForDrag = true;
      await this.updateComplete;
    }
    const el = this.slotEls().find(x => x.dataset.spot === name);
    if (!el) return;
    this.dismissMenu?.();
    this.stopDrag?.();
    // An app with a pane can be dropped in the sidebar to pin it there (links
    // and other apps without a pane have no sidebar row).
    const tool = this.visibleTools().find(t => t.name === name);
    const pinnable = tool?.type === "view" && !!tool.panel;
    let onSidebar = false;
    const pages = this.pagesEl();
    const startScroll = pages?.scrollLeft ?? 0;
    // Hold an app at the left or right edge of the screen to flip to the screen beside it.
    let pointer = { x: e.clientX, y: e.clientY, id: e.pointerId };
    let edgeTimer: ReturnType<typeof setTimeout> | undefined;
    let edgeSide = 0;
    const watchEdge = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer.id || !pages) return;
      pointer = { x: ev.clientX, y: ev.clientY, id: ev.pointerId };
      const r = pages.getBoundingClientRect();
      const inside = ev.clientY >= r.top && ev.clientY <= r.bottom && ev.clientX >= r.left - 24 && ev.clientX <= r.right + 24;
      const side = !inside ? 0 : ev.clientX < r.left + 44 ? -1 : ev.clientX > r.right - 44 ? 1 : 0;
      if (side === edgeSide) return;
      edgeSide = side;
      clearTimeout(edgeTimer);
      if (!side) return;
      const flip = () => {
        const to = this.page + edgeSide;
        if (to < 0 || to >= pageCount(this.spots())) return;
        this.goToPage(to);
        // Once the screen has moved, place the held app under the pointer again.
        setTimeout(() => window.dispatchEvent(new PointerEvent("pointermove", { pointerId: pointer.id, clientX: pointer.x, clientY: pointer.y, bubbles: true })), 420);
        edgeTimer = setTimeout(flip, 900);
      };
      edgeTimer = setTimeout(flip, 550);
    };
    window.addEventListener("pointermove", watchEdge);
    const endEdge = () => { clearTimeout(edgeTimer); window.removeEventListener("pointermove", watchEdge); };
    this.stopDrag = startLiveDrag({
      start: e, key: name, order: this.keys(this.spots()), itemEl: el, mode: "swap",
      isEmpty: k => k.startsWith("empty:"),
      items: () => this.slotEls(), keyOf: x => x.dataset.spot,
      scrolled: () => ({ x: (pages?.scrollLeft ?? 0) - startScroll, y: 0 }),
      elsewhere: pinnable ? (x, y) => {
        const now = overSidebar(x, y);
        if (now || onSidebar) sendPin(PIN_HOVER, now ? { name, x, y } : null);
        onSidebar = now;
        return now;
      } : undefined,
      onDropElsewhere: (x, y) => {
        sendPin(PIN_DROP, { name, x, y });
        this.announcement = `${this.labelOf(name)} added to the sidebar`;
      },
      onChange: (state) => {
        const play = state?.order.join() !== this.live?.order.join() ? flipFrom(this.slotEls(), x => x.dataset.spot) : null;
        this.live = state;
        if (!state) {
          endEdge();
          this.stopDrag = undefined; this.clickBlockedUntil = Date.now() + 400;
          if (onSidebar) { onSidebar = false; sendPin(PIN_HOVER, null); }
          // A drop saves right after this; a mouse drag's arranging ends once it has.
          if (this.arrangeForDrag) void Promise.resolve().then(() => this.lastSave).then(() => { if (this.arrangeForDrag) this.stopArranging(); });
        }
        if (play) void this.updateComplete.then(() => play(this.slotEls()));
      },
      onDrop: (order) => void this.saveSpots(order.map(k => (k.startsWith("empty:") ? null : k)), name),
    });
  }

  private moveWithKey(e: KeyboardEvent, name: string): void {
    const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" ? -GRID_COLUMNS : e.key === "ArrowDown" ? GRID_COLUMNS : 0;
    if (!step) return;
    e.preventDefault();
    const spots = this.spots();
    const from = spots.indexOf(name), to = from + step;
    if (from < 0 || to < 0 || to >= spots.length) return;
    void this.saveSpots(swapSpots(spots, from, to), name).then(async () => {
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLAnchorElement>(`a[data-tool-name="${name}"]`)?.focus();
      this.goToPage(Math.floor(to / PAGE_SIZE));
    });
  }

  /** Apps whose name matches the search, names that start with it first. */
  private searchHits(): ToolInfo[] {
    const q = fold(this.query.trim());
    if (!q) return [];
    const scored = this.visibleTools().map(t => {
      const label = fold(t.label || t.name);
      const at = label.startsWith(q) ? 0 : label.split(/[\s-]+/).some(w => w.startsWith(q)) ? 1 : label.includes(q) || fold(t.name).includes(q) ? 2 : -1;
      return { t, at };
    }).filter(x => x.at >= 0);
    return scored.sort((a, b) => a.at - b.at).map(x => x.t);
  }

  private searchEl(): HTMLInputElement | null {
    return this.renderRoot.querySelector<HTMLInputElement>(".mana-launcher-search input");
  }

  private onSearchKey(e: KeyboardEvent): void {
    if (e.key === "Escape") { e.preventDefault(); this.query = ""; this.searchEl()?.blur(); return; }
    if (e.key === "Enter") {
      const first = this.searchHits()[0];
      if (!first) return;
      e.preventDefault();
      this.renderRoot.querySelector<HTMLAnchorElement>(`a[data-tool-name="${first.name}"]`)?.click();
    }
  }

  // Typing on the Tools page with nothing else focused starts a search, as on a Mac's Launchpad.
  private onTypeAnywhere = (e: KeyboardEvent): void => {
    if (this.editing || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1 || e.key === " ") return;
    const active = document.activeElement;
    if (active && active !== document.body && !this.contains(active)) return;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
    if (!this.offsetParent) return;
    this.searchEl()?.focus();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onTypeAnywhere);
    void manaStore.getState().loadTools();
    this.unsub = bindStore(this, manaStore, (s) => [s.tools, s.settings]);
    this.unsubBackground = bindStore(this, backgroundStore);
    this.themeWatch.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    void refreshBackground();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onTypeAnywhere);
    clearTimeout(this.swipeTimer);
    this.unsub?.();
    this.unsubBackground?.();
    this.themeWatch.disconnect();
    backgroundStore.setState({ choosing: null, error: "" });
    this.cancelPress?.();
    this.stopDrag?.();
    this.dismissMenu?.();
  }

  // Show a tile for any non-view tool (link/embed/agent — pure data, no pane)
  // or a view tool that actually has a cockpit pane. Excludes panel-less view
  // tools like the inbox agent-bus that have nothing to place.
  private placeable(t: ToolInfo): boolean {
    return t.type !== "view" || !!t.panel;
  }

  private async toggle(t: ToolInfo): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.error = "";
    const next: ToolPlacement = t.placement === "cockpit" ? "standalone" : "cockpit";
    try { await manaStore.getState().setToolPlacement(t.name, next); }
    finally { this.saving = false; await this.updateComplete; }
  }

  private showMenu(tool: ToolInfo, event: Event): void {
    this.dismissMenu?.();
    this.dismissMenu = openToolContextMenu({
      label: tool.label || tool.name, pinned: tool.placement === "cockpit",
      anchor: event.currentTarget as HTMLElement,
      position: event instanceof MouseEvent && event.type === "contextmenu" && (event.clientX || event.clientY) ? { x: event.clientX, y: event.clientY } : undefined,
      onToggle: () => this.toggle(tool),
      onArrange: () => { this.editing = true; },
      actions: this.screenMoves(tool.name),
      onClose: () => { this.dismissMenu = undefined; },
    });
  }

  /** Right-click beside the apps (a long press on Android). */
  private showBackgroundMenu(e: MouseEvent): void {
    if (!CAN_CHOOSE_BACKGROUND || (e.target as Element).closest("a, button, .mana-launcher-search")) return;
    e.preventDefault();
    this.dismissMenu?.();
    this.dismissMenu = openToolContextMenu({
      label: "this screen", anchor: e.currentTarget as HTMLElement, position: { x: e.clientX, y: e.clientY },
      actions: [{ label: "Change background", run: () => this.pickBackground() }],
      onClose: () => { this.dismissMenu = undefined; },
    });
  }

  /** The screen shows each choice as it will be, so arranging ends first. */
  private pickBackground(): void {
    if (this.editing) this.stopArranging();
    changeBackground();
  }

  protected override updated(): void {
    if (!CAN_CHOOSE_BACKGROUND || !backgroundStore.getState().choosing) return;
    import("./tools-background-picker").then((m) => m.showBackgroundPicker())
      .catch(() => backgroundStore.setState({ choosing: null, error: "The background picker couldn't open. Try again." }));
  }

  /** "Move to screen 2", …, and "Move to a new screen", for the app's menu. */
  private screenMoves(name: string): { label: string; run: () => void }[] {
    const spots = this.spots();
    const from = Math.floor(spots.indexOf(name) / PAGE_SIZE);
    const pages = pageCount(layoutSpots(this.visibleTools().map(t => t.name), this.pending ?? parseSpots(manaStore.getState().settings[SPOTS_KEY])));
    const go = (p: number) => () => {
      const next = moveToPage(spots, name, p);
      if (next === spots) { this.error = `Screen ${p + 1} is full.`; return; }
      void this.saveSpots(next, name).then(() => this.updateComplete).then(() => this.goToPage(Math.floor(trimSpots(next).indexOf(name) / PAGE_SIZE)));
    };
    const moves = Array.from({ length: pages }, (_, p) => p).filter(p => p !== from).map(p => ({ label: `Move to screen ${p + 1}`, run: go(p) }));
    return [...moves, { label: "Move to a new screen", run: go(pages) }];
  }

  private onIconPress(e: PointerEvent, name: string): void {
    if (this.saving || e.button !== 0 || this.query.trim()) return;
    this.cancelPress?.();
    if (this.editing) { e.preventDefault(); void this.beginDrag(e, name); return; }
    const cancel = () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", cancel);
      window.removeEventListener("pointercancel", cancel);
      this.cancelPress = undefined;
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== e.pointerId || Math.hypot(event.clientX - e.clientX, event.clientY - e.clientY) <= 8) return;
      cancel();
      // With a mouse, dragging an icon moves it straight away, as on a desktop.
      // Touch needs the hold, so a swipe still scrolls the page.
      if (e.pointerType === "mouse") void this.beginDrag(e, name);
    };
    const timer = setTimeout(() => {
      cancel();
      this.editing = true;
      this.heldUntil = Date.now() + 1000;
      this.announcement = "Arrange apps. Drag an icon anywhere, or to the edge of the screen for the next screen. Choose Done when finished.";
      void this.beginDrag(e, name);
    }, 450);
    this.cancelPress = cancel;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", cancel);
    window.addEventListener("pointercancel", cancel);
  }

  override render() {
    const byName = new Map(this.visibleTools().map(t => [t.name, t]));
    const keys = this.live?.order ?? this.keys(this.spots());
    const lifted = this.live ? byName.get(this.live.key) : undefined;
    const searching = !this.editing && !!this.query.trim();
    const found = searching ? this.searchHits() : [];
    const pages = Math.max(1, Math.ceil(keys.length / PAGE_SIZE));
    const current = Math.min(this.page, pages - 1);
    const { choosing, error: backgroundError } = backgroundStore.getState();
    const theme = pageTheme(), shown = choosing ?? theme;
    const background = toolsBackground(shown);
    const error = this.error || (choosing ? "" : backgroundError);
    return html`
      <div class="mana-launcher-scroll ${this.swiping || this.live || this.editing ? "is-swiping" : ""}"
        data-background=${background?.kind ?? "unknown"} data-ink=${background?.kind === "stars" && background.theme === "light" ? "dark" : nothing} data-showing=${shown === theme ? nothing : shown}
        @contextmenu=${(e: MouseEvent) => this.showBackgroundMenu(e)}>
        ${background?.kind === "default" ? nothing : html`<tools-wallpaper .background=${background}></tools-wallpaper>`}
        <div class="mana-launcher-content">
          <h2 class="sr-only">Tools</h2>
          ${this.editing ? html`
          <div class="mana-launcher-heading">
            ${CAN_CHOOSE_BACKGROUND ? html`<button type="button" class="mana-launcher-edit" @click=${() => this.pickBackground()}>Background</button>` : nothing}
            <button type="button" class="mana-launcher-edit" aria-pressed=${this.editing}
              ?disabled=${this.saving} @click=${() => { this.cancelPress?.(); this.dismissMenu?.(); this.stopArranging(); }}>
              Done
            </button>
          </div>
          ` : nothing}
          ${error ? html`<p role="alert" class="mana-launcher-error">${error}</p>` : nothing}
          <span role="status" aria-live="polite" class="sr-only">${this.announcement}</span>
          ${this.searchField()}
          ${searching ? html`
          <div class="mana-launcher-results">
            <div class="mana-launcher-grid is-results" style=${`--launcher-columns: ${GRID_COLUMNS}`}>
              ${repeat(found, t => t.name, t => html`<div class="mana-launcher-tile">${this.tile(t)}</div>`)}
            </div>
            ${found.length ? nothing : html`<p class="mana-launcher-none">No apps</p>`}
          </div>
          ` : html`
          <div class="mana-launcher-pages ${this.editing ? "is-editing" : ""}" data-tools-grid @scroll=${() => this.onPagesScroll()}
            aria-busy=${this.saving}>
            ${Array.from({ length: pages }, (_, p) => html`
            <section class="mana-launcher-page" aria-label=${`Screen ${p + 1} of ${pages}`}>
              <div class="mana-launcher-grid ${this.editing ? "is-editing" : ""} ${this.live ? "is-dragging" : ""}" style=${`--launcher-columns: ${GRID_COLUMNS}`}>
                ${repeat(keys.slice(p * PAGE_SIZE, (p + 1) * PAGE_SIZE), k => k, k => {
                  const t = byName.get(k);
                  return html`<div class="mana-launcher-tile ${t ? "" : "is-empty"} ${this.live?.key === k ? "is-gap" : ""}" data-spot=${k}>${t ? this.tile(t) : nothing}</div>`;
                })}
              </div>
            </section>`)}
          </div>
          ${pages > 1 ? html`
          <div class="mana-launcher-dots" aria-label="Screens">
            ${Array.from({ length: pages }, (_, p) => html`<button type="button" class="mana-launcher-dot" aria-label=${`Screen ${p + 1}`}
              aria-current=${p === current ? "true" : "false"} @click=${() => this.goToPage(p)}></button>`)}
          </div>` : nothing}
          `}
          ${lifted ? html`<div class="mana-launcher-lifted" aria-hidden="true"
            style=${`left:${this.live!.x}px;top:${this.live!.y}px;width:${this.live!.w}px;height:${this.live!.h}px`}>${this.tile(lifted, true)}</div>` : nothing}
        </div>
      </div>
    `;
  }

  private searchField() {
    return html`
      <div class="mana-launcher-search ${this.editing ? "is-hidden" : ""} ${this.searchFocused || this.query ? "is-open" : ""}" role="search" ?inert=${this.editing}
        @click=${() => this.searchEl()?.focus()}>
        <sc-icon name="lucide-search" aria-hidden="true"></sc-icon>
        <input type="search" placeholder="Search" aria-label="Search apps" autocomplete="off" spellcheck="false" enterkeyhint="go"
          .value=${this.query} @input=${(e: Event) => { this.query = (e.target as HTMLInputElement).value; }}
          @focus=${() => { this.searchFocused = true; }} @blur=${() => { this.searchFocused = false; }}
          @keydown=${(e: KeyboardEvent) => this.onSearchKey(e)} />
        ${this.query ? html`<button type="button" class="mana-launcher-search-clear" aria-label="Clear search"
          @click=${() => { this.query = ""; this.searchEl()?.focus(); }}><sc-icon name="lucide-x" aria-hidden="true"></sc-icon></button>` : nothing}
      </div>`;
  }

  private tile(t: ToolInfo, lifted = false) {
    const href = internalToolHref(t);
    const label = t.label || t.name;
    const art = appIconSrc(t.name);
    const colour: Record<string, string> = {
      settings: "slate", notify: "red", goals: "orange", circle: "indigo", finance: "green",
      "been-to": "teal", quran: "green", grocery: "blue", members: "pink", learn: "violet", office: "slate", publisher: "teal",
      ...Object.fromEntries(EXTENSION_SCREENS.filter((s) => s.tile).map((s) => [s.key, s.tile!])),
    };
    const icon = art
      ? html`<span class="mana-launcher-icon is-art" @pointerdown=${(e: PointerEvent) => this.onIconPress(e, t.name)}><img src=${art} alt="" draggable="false" /></span>`
      : html`<span class="mana-launcher-icon" data-colour=${colour[t.name] || "blue"} @pointerdown=${(e: PointerEvent) => this.onIconPress(e, t.name)}><sc-icon name="lucide-${t.icon || "layout-grid"}"></sc-icon></span>`;
    const name = html`<span class="mana-launcher-label">${label}
      ${href ? nothing : html`<sc-icon name="lucide-external-link" class="w-3 h-3 align-middle"></sc-icon>`}</span>`;
    if (lifted) return html`<span class="mana-launcher-app">${icon}${name}</span>`;
    if (t === SETTINGS_TILE) return html`
        <a href="#/tools/settings" class="mana-launcher-app" aria-label=${this.editing ? `Move ${label}` : label} draggable="false" data-tool-name=${t.name}
          @keydown=${(e: KeyboardEvent) => { if (this.editing) this.moveWithKey(e, t.name); }}
          @contextmenu=${(e: MouseEvent) => { e.preventDefault(); this.cancelPress?.(); }}
          @click=${(e: MouseEvent) => { e.preventDefault(); if (!this.editing && Date.now() >= this.clickBlockedUntil) window.dispatchEvent(new CustomEvent(OPEN_SETTINGS, { detail: { fromTools: true } })); }}>
          ${icon}<span class="mana-launcher-label">${label}</span>
        </a>`;
    return html`
        <a href=${href || t.target} target=${href ? nothing : "_blank"} rel=${href ? nothing : "noopener"}
          class="mana-launcher-app" aria-label=${this.editing ? `Move ${label}` : label} draggable="false" data-tool-name=${t.name}
          aria-description=${this.editing ? "Drag the icon anywhere, or use the arrow keys." : "Drag or press and hold to arrange apps. Right-click for sidebar options."}
          @keydown=${(e: KeyboardEvent) => { if (this.editing) this.moveWithKey(e, t.name); }}
          @contextmenu=${(e: MouseEvent) => { e.preventDefault(); this.cancelPress?.(); if (Date.now() > this.heldUntil) this.showMenu(t, e); }}
          @click=${(e: MouseEvent) => { if (this.editing || Date.now() < this.clickBlockedUntil) e.preventDefault(); }}>
          ${icon}${name}
        </a>`;
  }
}
