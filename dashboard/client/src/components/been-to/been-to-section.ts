import { html, svg, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { geoNaturalEarth1 } from "d3-geo";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import type { BeenToCountry, BeenToCity } from "@shared/types";
import countries from "@shared/data/been-to-countries.json";
import worldUrl from "@/assets/been-to/world.json?url";
import "flag-icons/css/flag-icons.min.css";
import "./been-to.css";
import "./been-to-inline";

type Country = typeof countries[number];
type Shape = { code: string; name: string; path: string };
type City = [name: string, alias: string, latitude: number, longitude: number, region?: string];
type Filter = "visited" | "lived" | "all";
const projection = geoNaturalEarth1().scale(175).translate([500, 252]);
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
const byCode = new Map(countries.map(c => [c.code, c]));
const cityCache = new Map<string, City[]>();
let mapPromise: Promise<Shape[]> | undefined;
type Session = { selected: string | null; filter: Filter; zoom: number; panX: number; panY: number; countries: Map<string, string>; cities: Map<number, string> };
const sessions = new Map<string, Session>();

async function request<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Could not save. Please try again.");
  return data as T;
}

@customElement("been-to-section")
export class BeenToSection extends TailwindElement {
  @state() private records: BeenToCountry[] = [];
  @state() private pins: BeenToCity[] = [];
  @state() private shapes: Shape[] = [];
  @state() private loading = true;
  @state() private error = "";
  @state() private notice = "";
  @state() private pending = 0;
  @state() private saved = false;
  @state() private selected: string | null = null;
  @state() private selectedPin: number | null = null;
  @state() private filter: Filter = "visited";
  @state() private query = "";
  @state() private zoom = 1;
  @state() private panX = 0;
  @state() private panY = 0;
  @state() private composing = false;
  @state() private placing = false;
  @state() private cityQuery = "";
  @state() private cityOptions: City[] = [];
  @state() private cityLoading = false;
  @state() private draftPin: { latitude: number; longitude: number; name: string } | null = null;
  @state() private deleting: BeenToCity | null = null;
  @state() private sidebarWidth = 300;
  private sidebarSettingKey = "";
  private sidebarDrag: { pointerId: number; x: number; width: number; moved: boolean } | null = null;
  private sidebarSaveTimer?: ReturnType<typeof setTimeout>;
  private session?: Session;
  private writes: Promise<unknown> = Promise.resolve();
  private failedWrites = new Map<string, () => Promise<void>>();
  private writeSequence = 0;
  private drag?: { id: number; x: number; y: number; panX: number; panY: number; moved: boolean };
  private poll?: ReturnType<typeof setInterval>;
  private refreshSeq = 0;
  private citySearchSeq = 0;
  private citySearchTimer?: ReturnType<typeof setTimeout>;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    window.addEventListener("focus", this.onFocus);
    this.poll = setInterval(() => { if (!document.hidden && !this.pending) void this.refresh(); }, 20000);
  }
  override disconnectedCallback(): void {
    if (this.sidebarSaveTimer) { clearTimeout(this.sidebarSaveTimer); this.saveSidebarWidth(); }
    this.remember();
    this.citySearchSeq++;
    if (this.citySearchTimer) clearTimeout(this.citySearchTimer);
    void this.flushDrafts();
    window.removeEventListener("focus", this.onFocus);
    if (this.poll) clearInterval(this.poll);
    super.disconnectedCallback();
  }
  private onFocus = () => { if (!this.pending) void this.refresh(); };
  private get sidebarMaxWidth(): number { return Math.max(240, Math.min(640, this.clientWidth - 288)); }
  private saveSidebarWidth(): void {
    this.sidebarSaveTimer = undefined;
    if (this.sidebarSettingKey) void this.enqueue(async () => {
      await request("/api/settings", "PATCH", { [this.sidebarSettingKey]: this.sidebarWidth });
    }, "sidebar-width");
  }
  private onSidebarDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.focus({ preventScroll: true }); handle.setPointerCapture(e.pointerId);
    this.sidebarDrag = { pointerId: e.pointerId, x: e.clientX, width: Math.min(this.sidebarWidth, this.sidebarMaxWidth), moved: false };
  };
  private onSidebarMove = (e: PointerEvent): void => {
    const drag = this.sidebarDrag;
    if (!drag || drag.pointerId !== e.pointerId || (!drag.moved && Math.abs(e.clientX - drag.x) < 4)) return;
    drag.moved = true;
    this.sidebarWidth = Math.max(240, Math.min(this.sidebarMaxWidth, drag.width + e.clientX - drag.x));
  };
  private onSidebarUp = (e: PointerEvent): void => {
    if (!this.sidebarDrag || this.sidebarDrag.pointerId !== e.pointerId) return;
    const moved = this.sidebarDrag.moved;
    this.sidebarDrag = null;
    const handle = e.currentTarget as HTMLElement;
    if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
    if (moved) this.saveSidebarWidth();
  };
  private onSidebarCancel = (): void => {
    if (this.sidebarDrag) this.sidebarWidth = this.sidebarDrag.width;
    this.sidebarDrag = null;
  };
  private onSidebarKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") { this.onSidebarCancel(); return; }
    if (!["ArrowLeft", "ArrowRight", "Home", "End", "Enter"].includes(e.key)) return;
    e.preventDefault();
    this.sidebarWidth = e.key === "Home" ? 240 : e.key === "End" ? this.sidebarMaxWidth : e.key === "Enter" ? 300
      : Math.max(240, Math.min(this.sidebarMaxWidth, Math.min(this.sidebarWidth, this.sidebarMaxWidth) + (e.key === "ArrowRight" ? 20 : -20)));
    if (this.sidebarSaveTimer) clearTimeout(this.sidebarSaveTimer);
    this.sidebarSaveTimer = setTimeout(() => this.saveSidebarWidth(), 250);
  };
  private async load(): Promise<void> {
    this.loading = true; this.error = "";
    try {
      const [identity, shapes, , settings] = await Promise.all([
        request<{ login: string }>("/api/me"),
        mapPromise ??= request<Shape[]>(worldUrl).catch(e => { mapPromise = undefined; throw e; }),
        this.refresh(),
        request<Record<string, string>>("/api/settings").catch(() => ({} as Record<string, string>)),
      ]);
      this.shapes = shapes;
      this.sidebarSettingKey = `user:${identity.login}:been-to.sidebar.width`;
      const width = Number(settings[this.sidebarSettingKey]);
      if (Number.isFinite(width) && width >= 240 && width <= 640) this.sidebarWidth = width;
      this.session = sessions.get(identity.login) ?? { selected: null, filter: "visited", zoom: 1, panX: 0, panY: 0, countries: new Map(), cities: new Map() };
      sessions.set(identity.login, this.session);
      const s = this.session;
      this.selected = s.selected; this.filter = s.filter; this.zoom = s.zoom; this.panX = s.panX; this.panY = s.panY;
      this.updateContext();
    } catch (e) { this.error = (e as Error).message; }
    finally { this.loading = false; }
  }
  private async refresh(): Promise<void> {
    const seq = ++this.refreshSeq;
    try {
      const data = await request<{ countries: BeenToCountry[]; cities: BeenToCity[] }>("/api/been-to");
      if (seq !== this.refreshSeq || this.pending) return;
      this.records = data.countries; this.pins = data.cities;
    } catch (e) { this.error = (e as Error).message; }
  }
  private remember(): void {
    if (this.session) Object.assign(this.session, { selected: this.selected, filter: this.filter, zoom: this.zoom, panX: this.panX, panY: this.panY });
  }
  private updateContext(): void {
    const name = this.selected ? byCode.get(this.selected)?.name : null;
    manaStore.getState().setViewContext({ tool: "been-to", summary: name ? `Been to: ${name}` : "Been to: personal travel map" });
  }
  private selectCountry(code: string, focus = false): void {
    void this.flushDrafts();
    this.selected = code; this.selectedPin = null; this.composing = false; this.placing = false; this.draftPin = null;
    if (focus) {
      const country = byCode.get(code);
      const point = country && projection([country.lon, country.lat]);
      if (point) { this.zoom = 3; this.panX = (500 - point[0]) * 3; this.panY = (252 - point[1]) * 3; }
    }
    this.updateContext(); this.remember();
  }
  private back(): void {
    void this.flushDrafts(); this.selected = null; this.selectedPin = null; this.composing = false; this.placing = false; this.draftPin = null;
    // Back to the country list shows the whole world again.
    this.zoom = 1; this.panX = this.panY = 0;
    this.updateContext(); this.remember();
  }
  private enqueue(action: () => Promise<void>, key = `write:${++this.writeSequence}`): Promise<void> {
    this.pending++; this.saved = false; this.error = "";
    this.refreshSeq++;
    this.failedWrites.delete(key);
    const next = this.writes.then(async () => {
      try { await action(); this.saved = true; }
      catch (e) { this.error = (e as Error).message; this.failedWrites.set(key, action); }
      finally { this.pending--; }
    });
    this.writes = next;
    return next;
  }
  private retry(): void {
    const failed = [...this.failedWrites.entries()];
    this.failedWrites.clear();
    this.error = "";
    if (failed.length) for (const [key, action] of failed) void this.enqueue(action, key);
    else if (!this.shapes.length) void this.load();
    else { void this.flushDrafts(); void this.refresh(); if (this.composing) void this.searchCities(); }
  }
  private saveCountry(code: string, patch: Record<string, unknown>): Promise<void> {
    return this.enqueue(async () => {
      const { country } = await request<{ country: BeenToCountry }>(`/api/been-to/countries/${code}`, "PATCH", patch);
      this.records = [...this.records.filter(c => c.country_code !== code), country];
      if (patch.notes !== undefined && this.session?.countries.get(code) === patch.notes) this.session.countries.delete(code);
    }, `country:${code}:${Object.keys(patch).sort().join(",")}`);
  }
  private saveCity(id: number, patch: Record<string, unknown>): Promise<void> {
    return this.enqueue(async () => {
      const { city } = await request<{ city: BeenToCity }>(`/api/been-to/cities/${id}`, "PATCH", patch);
      this.pins = this.pins.map(p => p.id === id ? city : p);
      if (patch.notes !== undefined && this.session?.cities.get(id) === patch.notes) this.session.cities.delete(id);
    }, `city:${id}:${Object.keys(patch).sort().join(",")}`);
  }
  private async flushDrafts(): Promise<void> {
    if (!this.session) return;
    for (const [code, notes] of this.session.countries) if (notes !== (this.records.find(c => c.country_code === code)?.notes ?? "")) void this.saveCountry(code, { notes });
    for (const [id, notes] of this.session.cities) if (notes !== this.pins.find(c => c.id === id)?.notes) void this.saveCity(id, { notes });
  }
  private hasDrafts(): boolean {
    return !!this.session && ([...this.session.countries].some(([code, notes]) => notes !== (this.records.find(c => c.country_code === code)?.notes ?? ""))
      || [...this.session.cities].some(([id, notes]) => notes !== this.pins.find(c => c.id === id)?.notes));
  }
  private async openCities(): Promise<void> {
    if (!this.selected) return;
    this.composing = true; this.placing = false; this.draftPin = null; this.cityQuery = ""; this.cityOptions = [];
    await this.searchCities();
  }
  private scheduleCitySearch(value: string): void {
    this.cityQuery = value;
    this.citySearchSeq++;
    this.cityOptions = []; this.cityLoading = true;
    if (this.citySearchTimer) clearTimeout(this.citySearchTimer);
    this.citySearchTimer = setTimeout(() => { void this.searchCities(); }, 200);
  }
  private async searchCities(): Promise<void> {
    const code = this.selected, query = this.cityQuery.trim();
    if (!code || !this.composing) return;
    const seq = ++this.citySearchSeq, cacheKey = `${code}:${fold(query)}`;
    this.cityLoading = true;
    try {
      const cities = cityCache.get(cacheKey) ?? (await request<{ places: City[] }>(`/api/been-to/places?country=${code}&q=${encodeURIComponent(query)}`)).places;
      cityCache.set(cacheKey, cities);
      if (cityCache.size > 200) cityCache.delete(cityCache.keys().next().value!);
      if (this.selected === code && seq === this.citySearchSeq) {
        this.cityOptions = cities;
        if (this.error.startsWith("City search")) this.error = "";
      }
    } catch (e) { if (seq === this.citySearchSeq) this.error = (e as Error).message; }
    finally { if (seq === this.citySearchSeq) this.cityLoading = false; }
  }
  private async addCity(city: { name: string; latitude: number; longitude: number }): Promise<void> {
    const code = this.selected;
    if (!code || this.pending) return;
    await this.enqueue(async () => {
      const { city: pin } = await request<{ city: BeenToCity }>("/api/been-to/cities", "POST", { ...city, country_code: code });
      this.pins = [...this.pins.filter(p => p.id !== pin.id), pin].sort((a,b) => a.name.localeCompare(b.name));
      // Pinning a visited city also marks its country visited.
      const record = this.records.find(c => c.country_code === code);
      if (record) this.records = this.records.map(c => c.country_code === code ? { ...c, visited: 1 } : c);
      else await this.refreshAfterPin();
      this.selectedPin = pin.id; this.composing = false; this.placing = false; this.draftPin = null;
      const point = projection([pin.longitude, pin.latitude]);
      if (point) { this.zoom = Math.max(5, this.zoom); this.panX = (500 - point[0]) * this.zoom; this.panY = (252 - point[1]) * this.zoom; }
    }, `add-city:${code}:${city.latitude}:${city.longitude}`);
  }
  private async refreshAfterPin(): Promise<void> {
    const data = await request<{ countries: BeenToCountry[] }>("/api/been-to");
    this.records = data.countries;
  }
  private async importFile(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement, file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { this.error = "Choose a JSON export smaller than 2 MB."; return; }
    let entries: unknown;
    try { entries = JSON.parse(await file.text()); }
    catch { this.error = "Choose a valid Culturia JSON export."; return; }
    await this.enqueue(async () => {
      const result = await request<{ imported: number; skipped: number }>("/api/been-to/import", "POST", { entries });
      const data = await request<{ countries: BeenToCountry[]; cities: BeenToCity[] }>("/api/been-to");
      this.records = data.countries; this.pins = data.cities;
      this.notice = `${result.imported} countries imported${result.skipped ? `, ${result.skipped} existing countries kept` : ""}.`;
    }, "import");
  }
  private point(e: { clientX: number; clientY: number }): DOMPoint | null {
    const element = this.querySelector<SVGSVGElement>(".bt-map-svg"), matrix = element?.getScreenCTM();
    return matrix ? new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse()) : null;
  }
  private pointerDown(e: PointerEvent): void {
    if (e.button !== 0 || this.drag) return;
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY, moved: false };
    (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId);
  }
  private pointerMove(e: PointerEvent): void {
    if (!this.drag || this.drag.id !== e.pointerId) return;
    const start = this.point({ clientX: this.drag.x, clientY: this.drag.y }), now = this.point(e);
    if (!start || !now) return;
    if (Math.hypot(e.clientX - this.drag.x, e.clientY - this.drag.y) > 5) this.drag.moved = true;
    if (this.drag.moved) { this.panX = this.drag.panX + now.x - start.x; this.panY = this.drag.panY + now.y - start.y; }
  }
  private pointerUp(e: PointerEvent): void {
    if (!this.drag || this.drag.id !== e.pointerId) return;
    const moved = this.drag.moved;
    this.drag = undefined;
    (e.currentTarget as SVGSVGElement).releasePointerCapture(e.pointerId);
    if (moved) { this.remember(); return; }
    if (this.placing && this.selected) {
      const p = this.point(e);
      const coords = p && projection.invert?.([(p.x - 500 - this.panX) / this.zoom + 500, (p.y - 252 - this.panY) / this.zoom + 252]);
      if (coords && Math.abs(coords[0]) <= 180 && Math.abs(coords[1]) <= 90) {
        this.draftPin = { latitude: coords[1], longitude: coords[0], name: this.cityQuery.trim() };
        this.placing = false;
        void this.updateComplete.then(() => this.querySelector<HTMLInputElement>("#bt-pin-name")?.focus());
      }
      return;
    }
    const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<SVGElement>("[data-country], [data-city]");
    if (target?.dataset.city) this.openPin(Number(target.dataset.city));
    else if (target?.dataset.country) this.selectCountry(target.dataset.country);
  }
  private openPin(id: number): void {
    const pin = this.pins.find(p => p.id === id);
    if (!pin) return;
    if (this.selected !== pin.country_code) this.selectCountry(pin.country_code);
    this.selectedPin = id;
  }
  private zoomBy(factor: number, point?: DOMPoint | null): void {
    const next = Math.min(24, Math.max(1, this.zoom * factor));
    const p = point ?? { x: 500, y: 252 }, ratio = next / this.zoom;
    this.panX = p.x - 500 - (p.x - 500 - this.panX) * ratio;
    this.panY = p.y - 252 - (p.y - 252 - this.panY) * ratio;
    this.zoom = next; this.remember();
  }
  private map() {
    const visited = new Set(this.records.filter(c => c.visited).map(c => c.country_code));
    const lived = new Set(this.records.filter(c => c.lived).map(c => c.country_code));
    const shapeCodes = new Set(this.shapes.map(s => s.code));
    const countryShape = (code: string, title: string, shape: unknown) => svg`<g role="button" tabindex="0" aria-label=${title} data-country=${code}
      class="bt-country ${visited.has(code) ? "is-visited" : ""} ${lived.has(code) ? "is-lived" : ""} ${this.selected === code ? "is-selected" : ""}"
      @click=${(e: MouseEvent) => { if (!e.detail) this.selectCountry(code); }}
      @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.selectCountry(code); } }}><title>${title}${lived.has(code) ? ": lived here" : visited.has(code) ? ": visited" : ""}</title>${shape}</g>`;
    return html`<div class="bt-map ${this.placing ? "is-placing" : ""}">
      <svg class="bt-map-svg" viewBox="0 0 1000 510" aria-label="World map. Select a country to record a visit. Use the country list for search."
        @pointerdown=${this.pointerDown} @pointermove=${this.pointerMove} @pointerup=${this.pointerUp} @pointercancel=${() => { this.drag = undefined; }}
        @wheel=${(e: WheelEvent) => { e.preventDefault(); this.zoomBy(e.deltaY < 0 ? 1.15 : 1/1.15, this.point(e)); }}>
        <g transform=${`translate(${500 + this.panX},${252 + this.panY}) scale(${this.zoom}) translate(-500,-252)`}>
          ${this.shapes.map(s => s.code && byCode.has(s.code) ? countryShape(s.code, byCode.get(s.code)?.name ?? s.name, svg`<path d=${s.path}></path>`) : svg`<path class="bt-unmapped" d=${s.path}></path>`)}
          ${countries.filter(c => !shapeCodes.has(c.code)).map(c => { const p = projection([c.lon, c.lat]); return p ? countryShape(c.code, c.name, svg`<circle cx=${p[0]} cy=${p[1]} r=${1.5 / this.zoom}></circle>`) : nothing; })}
          ${this.pins.map(pin => {
            const p = projection([pin.longitude, pin.latitude]);
            return p ? svg`<g class="bt-pin ${this.selectedPin === pin.id ? "is-selected" : ""}" data-city=${pin.id} role="button" tabindex="0" aria-label=${`${pin.name}, ${byCode.get(pin.country_code)?.name}`}
              @click=${(e: MouseEvent) => { if (!e.detail) this.openPin(pin.id); }}
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.openPin(pin.id); } }}>
              <title>${pin.name}</title><circle cx=${p[0]} cy=${p[1]} r=${2.5 / this.zoom}></circle>
              ${this.zoom >= 3 && this.selected === pin.country_code ? svg`<text x=${p[0] + 8 / this.zoom} y=${p[1] - 7 / this.zoom} font-size=${13 / this.zoom}>${pin.name}</text>` : nothing}</g>` : nothing;
          })}
          ${this.draftPin ? (() => { const p = projection([this.draftPin.longitude, this.draftPin.latitude]); return p ? svg`<circle class="bt-draft-pin" cx=${p[0]} cy=${p[1]} r=${3 / this.zoom}></circle>` : nothing; })() : nothing}
        </g>
      </svg>
      <div class="bt-map-controls"><button type="button" aria-label="Zoom in" @click=${() => this.zoomBy(1.6)}><sc-icon name="lucide-plus"></sc-icon></button>
        <button type="button" aria-label="Zoom out" @click=${() => this.zoomBy(1/1.6)}><sc-icon name="lucide-minus"></sc-icon></button>
        <button type="button" aria-label="Show the whole world" @click=${() => { this.zoom = 1; this.panX = this.panY = 0; this.remember(); }}><sc-icon name="lucide-maximize"></sc-icon></button></div>
      ${this.placing ? html`<div class="bt-place-hint" role="status">Tap the map to place a pin in ${byCode.get(this.selected!)?.name}<button @click=${() => { this.placing = false; }}>Cancel</button></div>` : nothing}
      <div class="bt-legend"><span><i class="visited"></i>Visited</span><span><i class="lived"></i>Lived</span><span><i class="pin"></i>City</span></div>
    </div>`;
  }
  private countryList() {
    const q = fold(this.query.trim()), records = new Map(this.records.map(c => [c.country_code, c]));
    const hasPlaces = this.records.some(c => c.visited || c.notes) || this.pins.length > 0;
    const filtered = countries.filter(c => q ? fold(`${c.name} ${c.aliases}`).includes(q)
      : this.filter === "all" || !hasPlaces || (this.filter === "lived" ? records.get(c.code)?.lived : records.get(c.code)?.visited));
    // The counts sit on the tabs as pills, in place of "52 countries · 6 cities"
    // in the header (2026-11-29).
    const counts: Record<Filter, number> = {
      visited: countries.filter(c => records.get(c.code)?.visited).length,
      lived: countries.filter(c => records.get(c.code)?.lived).length,
      all: 0,
    };
    return html`<div class="bt-list-head"><div class="bt-tabs" aria-label="Country filter">${(["visited", "lived", "all"] as Filter[]).map(f => html`<button aria-pressed=${this.filter === f} @click=${() => { this.filter = f; this.remember(); }}>${{visited:"Visited", lived:"Lived", all:"All countries"}[f]}${counts[f] ? html`<span class="bt-tab-count">${counts[f]}</span>` : nothing}</button>`)}</div>
      <label class="bt-search"><sc-icon name="lucide-search"></sc-icon><input type="search" aria-label="Search countries" placeholder="Search countries" .value=${this.query} @input=${(e: Event) => { this.query = (e.target as HTMLInputElement).value; }}></label></div>
      <div class="bt-list bt-scroll">${!hasPlaces && !q ? html`<p class="bt-empty">Choose a country to mark a visit or add a note.</p>` : nothing}
        ${filtered.map(c => { const r = records.get(c.code), count = this.pins.filter(p => p.country_code === c.code).length; return html`<button class="bt-country-row" @click=${() => this.selectCountry(c.code, true)}>
          <span class="fi fi-${c.code.toLowerCase()}" aria-hidden="true"></span><span class="bt-country-name">${c.name}</span>
          ${count ? html`<span class="bt-row-count">${count} ${count === 1 ? "city" : "cities"}</span>` : nothing}
          ${r?.lived ? html`<span class="bt-status lived">Lived</span>` : r?.visited ? html`<sc-icon class="bt-visited-check" name="lucide-check" aria-label="Visited"></sc-icon>` : nothing}</button>`; })}
        ${!filtered.length ? html`<p class="bt-empty">${q ? "No matching countries." : "No countries here yet. Choose All countries to add one."}</p>` : nothing}</div>`;
  }
  private cityComposer() {
    const options = this.cityOptions;
    return html`<div class="bt-city-composer"><div class="bt-heading"><label for="bt-city-search">Add a city</label><button class="bt-icon-button" aria-label="Cancel adding a city" @click=${() => { this.composing = false; this.placing = false; this.draftPin = null; }}><sc-icon name="lucide-x"></sc-icon></button></div>
      ${import.meta.env.VITE_DEMO ? html`<p class="bt-empty">Search sample cities, or place a pin anywhere on the map.</p>` : nothing}
      ${this.draftPin ? html`<form @submit=${(e: Event) => { e.preventDefault(); if (this.draftPin?.name.trim()) void this.addCity(this.draftPin); }}>
        <label class="bt-field-label" for="bt-pin-name">City name</label><input id="bt-pin-name" class="bt-input" required maxlength="160" .value=${this.draftPin.name} @input=${(e: Event) => { this.draftPin = { ...this.draftPin!, name: (e.target as HTMLInputElement).value }; }}>
        <div class="bt-composer-actions"><button type="button" @click=${() => { this.placing = true; this.draftPin = null; }}>Move pin</button><button class="btn-primary" ?disabled=${this.pending > 0 || !this.draftPin.name.trim()}>Add pin</button></div></form>`
      : html`<input id="bt-city-search" class="bt-input" type="search" placeholder="Search cities" .value=${this.cityQuery} @input=${(e: Event) => { this.scheduleCitySearch((e.target as HTMLInputElement).value); }}>
        <div class="bt-city-results">${this.cityLoading ? html`<p role="status">Loading cities…</p>` : options.map(c => html`<button ?disabled=${this.pending > 0} @click=${() => void this.addCity({ name: c[0], latitude: c[2], longitude: c[3] })}><sc-icon name="lucide-map-pin"></sc-icon><span>${c[0]}${c[4] ? html`<small>${c[4]}</small>` : nothing}</span></button>`)}</div>
        <button class="bt-place-button" aria-pressed=${this.placing} @click=${() => { this.placing = !this.placing; }}><sc-icon name="lucide-map-pin"></sc-icon>Place a pin on the map</button>`}</div>`;
  }
  private countryDetail(country: Country) {
    const code = country.code, record = this.records.find(c => c.country_code === code);
    const notes = this.session?.countries.get(code) ?? record?.notes ?? "";
    const pins = this.pins.filter(p => p.country_code === code);
    return html`<div class="bt-detail-head"><button class="bt-icon-button" aria-label="Back to countries" @click=${this.back}><sc-icon name="lucide-arrow-left"></sc-icon></button><span class="fi fi-${code.toLowerCase()}" aria-hidden="true"></span><h2>${country.name}</h2></div>
      <div class="bt-detail bt-scroll">${keyed(code, html`
        <div class="bt-presence"><button role="switch" ?disabled=${this.pending > 0} aria-checked=${!!record?.visited} class="bt-presence-toggle ${record?.visited ? "is-on" : ""}" @click=${() => void this.saveCountry(code, { visited: !record?.visited })}><sc-icon name="lucide-check"></sc-icon>Visited</button>
          <button role="switch" ?disabled=${this.pending > 0} aria-checked=${!!record?.lived} class="bt-presence-toggle ${record?.lived ? "is-on" : ""}" @click=${() => void this.saveCountry(code, { lived: !record?.lived })}><sc-icon name="lucide-home"></sc-icon>Lived here</button></div>
        <div class="bt-inline-field"><span class="bt-field-label">Country notes</span>
          <been-to-inline label="Country notes" .value=${notes} placeholder="Add country notes"
            @inline-input=${(e: CustomEvent<{ value: string }>) => { this.session?.countries.set(code, e.detail.value); this.saved = false; this.requestUpdate(); }}
            @inline-cancel=${() => { this.session?.countries.delete(code); this.requestUpdate(); }}
            @inline-commit=${(e: CustomEvent<{ value: string }>) => { void this.saveCountry(code, { notes: e.detail.value }); }}></been-to-inline></div>
        <div class="bt-impressions">${(["pros", "cons"] as const).map(field => html`<div class="bt-inline-field"><span class="bt-field-label">${field === "pros" ? "Pros" : "Cons"}</span>
          <been-to-inline .label=${field === "pros" ? "Pros" : "Cons"} .value=${(record?.[field] ?? []).join(", ")} .placeholder=${field === "pros" ? "Add pros" : "Add cons"}
            @inline-commit=${(e: CustomEvent<{ value: string }>) => { void this.saveCountry(code, { [field]: e.detail.value.split(/[,\n]/).map(v => v.trim()).filter(Boolean) }); }}></been-to-inline></div>`)}</div>
        <div class="bt-heading bt-cities-heading"><h3>Cities${pins.length ? html`<span>${pins.length}</span>` : nothing}</h3><button class="bt-add-button" @click=${() => void this.openCities()}><sc-icon name="lucide-plus"></sc-icon>Add city</button></div>
        ${this.composing ? this.cityComposer() : nothing}
        ${pins.map(pin => keyed(pin.id, html`<div class="bt-city-row ${this.selectedPin === pin.id ? "is-selected" : ""}"><div class="bt-city-header"><sc-icon name="lucide-map-pin"></sc-icon>
          <been-to-inline label="City name" .value=${pin.name} .multiline=${false} .limit=${160} placeholder="City name"
            @inline-commit=${(e: CustomEvent<{ value: string }>) => { void this.saveCity(pin.id, { name: e.detail.value }); }}></been-to-inline></div>
          <div class="bt-city-detail"><span class="bt-field-label">City notes</span>
            <been-to-inline label="City notes" .value=${this.session?.cities.get(pin.id) ?? pin.notes} placeholder="Add city notes"
              @inline-input=${(e: CustomEvent<{ value: string }>) => { this.session?.cities.set(pin.id, e.detail.value); this.saved = false; this.requestUpdate(); }}
              @inline-cancel=${() => { this.session?.cities.delete(pin.id); this.requestUpdate(); }}
              @inline-commit=${(e: CustomEvent<{ value: string }>) => { void this.saveCity(pin.id, { notes: e.detail.value }); }}></been-to-inline>
            <button class="bt-remove" @click=${() => { this.deleting = pin; }}>Remove pin</button></div></div>`))}
      `)}</div>`;
  }
  override render() {
    const selected = this.selected ? byCode.get(this.selected) : undefined;
    return html`<div class="bt-root" style=${`--bt-sidebar-width: ${this.sidebarWidth}px`} @inline-input=${() => { this.saved = false; }}><div class="bt-toolbar"><h2 class="page-name bt-title">Countries been</h2>
      <span class="bt-save-state" role="status">${this.pending ? "Saving…" : this.error ? "Not saved" : this.hasDrafts() ? "Unsaved" : this.saved ? "Saved" : ""}</span>
      <label class="bt-icon-button bt-import" aria-label="Import Culturia entries" title="Import Culturia entries"><sc-icon name="lucide-upload"></sc-icon><input type="file" accept=".json,application/json" aria-label="Import Culturia JSON export" @change=${this.importFile} ?disabled=${this.pending > 0}></label></div>
      ${this.error ? html`<div class="bt-message bt-error" role="alert"><span>${this.error}</span><button @click=${this.retry}>Retry</button></div>` : nothing}
      ${this.notice ? html`<div class="bt-message" role="status"><span>${this.notice}</span><button aria-label="Dismiss import result" @click=${() => { this.notice = ""; }}><sc-icon name="lucide-x"></sc-icon></button></div>` : nothing}
      ${this.loading ? html`<div class="bt-loading" role="status">Loading your map…</div>` : html`<div class="bt-body">${this.map()}<div class="bt-sidebar-divider group relative flex shrink-0 items-center justify-center cursor-col-resize select-none touch-none focus-visible:outline-2 focus-visible:outline-accent"
        role="separator" tabindex="0" aria-label="Resize country sidebar" aria-orientation="vertical" aria-controls="bt-country-panel"
        aria-valuemin="240" aria-valuemax=${this.sidebarMaxWidth} aria-valuenow=${Math.round(Math.min(this.sidebarWidth, this.sidebarMaxWidth))}
        aria-valuetext=${`${Math.round(Math.min(this.sidebarWidth, this.sidebarMaxWidth))} pixels`}
        @pointerdown=${this.onSidebarDown} @pointermove=${this.onSidebarMove} @pointerup=${this.onSidebarUp}
        @pointercancel=${this.onSidebarCancel} @lostpointercapture=${this.onSidebarCancel} @keydown=${this.onSidebarKey}
        @dblclick=${() => { this.sidebarWidth = 300; this.saveSidebarWidth(); }}>
        <div class="absolute inset-y-0 left-1/2 w-px bg-line"></div><div class="relative w-[3px] h-12 rounded-full bg-line group-hover:bg-muted group-focus-visible:bg-muted"></div>
      </div><div id="bt-country-panel" class="bt-panel">${selected ? this.countryDetail(selected) : this.countryList()}</div></div>`}
      <div class="bt-attribution"><a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener">Natural Earth</a><span>·</span><a href="https://github.com/mledoze/countries" target="_blank" rel="noopener">Countries (ODbL)</a><span>·</span><a href="https://www.geonames.org/" target="_blank" rel="noopener">GeoNames</a><span>·</span><a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a></div>
      <sc-dialog label="Remove city pin" .open=${!!this.deleting} @sc-hide=${() => { this.deleting = null; }}><p>Remove ${this.deleting?.name} and its notes?</p><div slot="footer" class="flex gap-2"><button class="bt-dialog-cancel" @click=${() => { this.deleting = null; }}>Cancel</button><button class="bt-dialog-remove" ?disabled=${this.pending > 0} @click=${() => {
        const pin = this.deleting; if (!pin) return;
        void this.enqueue(async () => { await request(`/api/been-to/cities/${pin.id}`, "DELETE"); this.pins = this.pins.filter(p => p.id !== pin.id); this.session?.cities.delete(pin.id); this.selectedPin = null; this.deleting = null; });
      }}>Remove pin</button></div></sc-dialog></div>`;
  }
}
