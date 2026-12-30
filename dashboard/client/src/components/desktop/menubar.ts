// The bar along the top of the desktop, as on a Mac: whose Mana this is and the app in front on the left; on the right
// what plays, the time in his cities, light or dark, search, notifications and the date. A press on the times opens a month and the list
// of cities.

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import { CLOCKS_SETTING, cityOf, dayIn, findZones, parseClocks, timeIn } from "@/lib/clocks";
import "@/components/quran/now-playing";

export interface MenubarPerson { name: string; src: string; initials: string }

const DATE = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

@customElement("mana-menubar")
export class ManaMenubar extends TailwindElement {
  /** The name of the app in front. */
  @property() app = "";
  @property({ attribute: false }) person: MenubarPerson = { name: "", src: "", initials: "" };
  /** Which local copy this is, on a pill. Empty where it's live. */
  @property() dev = "";
  @property({ type: Number }) unread = 0;
  /** The public website has no notifications. */
  @property({ type: Boolean }) bell = true;
  /** What's on screen now, whether chosen or by the time of day. */
  @property({ type: Boolean }) dark = false;
  @property({ type: Boolean }) menuOpen = false;
  @property({ type: Boolean }) notesOpen = false;
  @property() searchKeys = "";
  @property({ attribute: false }) onMenu: (e: Event) => void = () => {};
  @property({ attribute: false }) onTheme: () => void = () => {};
  @property({ attribute: false }) onSearch: () => void = () => {};
  @property({ attribute: false }) onNotifications: () => void = () => {};

  @state() private now = new Date();
  @state() private open = false;
  /** Months away from this one, in the calendar. */
  @state() private month = 0;
  @state() private query = "";
  private timer?: ReturnType<typeof setTimeout>;
  private unsub?: () => void;

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsub = bindStore(this, manaStore, (s) => s.settings[CLOCKS_SETTING]);
    document.addEventListener("pointerdown", this.onOutside, true);
    document.addEventListener("visibilitychange", this.tick);
    this.tick();
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    clearTimeout(this.timer);
    document.removeEventListener("pointerdown", this.onOutside, true);
    document.removeEventListener("visibilitychange", this.tick);
  }
  // On the minute, and at once when he comes back to the tab.
  private tick = (): void => {
    clearTimeout(this.timer);
    this.now = new Date();
    this.timer = setTimeout(this.tick, 60_000 - (Date.now() % 60_000) + 20);
  };

  private onOutside = (e: Event): void => {
    if (this.open && !e.composedPath().some((n) => n instanceof Element && n.matches(".mana-times, .mana-calendar"))) this.toggle(false);
  };
  private toggle(open: boolean): void { this.open = open; this.month = 0; this.query = ""; }

  private get cities(): string[] { return parseClocks(manaStore.getState().settings[CLOCKS_SETTING]); }
  private saveCities(cities: string[]): void {
    this.query = "";
    void manaStore.getState().setSetting(CLOCKS_SETTING, JSON.stringify(cities)).catch(() => undefined);
  }

  private calendar() {
    const first = new Date(this.now.getFullYear(), this.now.getMonth() + this.month, 1);
    const lead = (first.getDay() + 6) % 7;
    const days = Array.from({ length: 42 }, (_, i) => new Date(first.getFullYear(), first.getMonth(), 1 - lead + i));
    const today = this.now.toDateString();
    const { cities } = this;
    const found = this.query.trim() ? findZones(this.query, Intl.supportedValuesOf("timeZone").filter((z) => !cities.includes(z))) : [];
    return html`<div class="mana-calendar" role="dialog" aria-label="Date and cities"
      @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); this.toggle(false); this.querySelector<HTMLElement>(".mana-times")?.focus(); } }}>
      <div class="mana-calendar-head"><strong>${MONTH.format(first)}</strong>
        <button type="button" aria-label="Month before" @click=${() => { this.month--; }}><sc-icon name="lucide-chevron-left"></sc-icon></button>
        <button type="button" aria-label="Month after" @click=${() => { this.month++; }}><sc-icon name="lucide-chevron-right"></sc-icon></button></div>
      <div class="mana-calendar-grid">
        ${WEEKDAYS.map((d) => html`<span class="is-name">${d}</span>`)}
        ${days.map((d) => html`<span class="${d.getMonth() === first.getMonth() ? "" : "is-out"} ${d.toDateString() === today ? "is-today" : ""}">${d.getDate()}</span>`)}
      </div>
      <ul class="mana-cities" aria-label="Cities">
        ${cities.map((z) => html`<li><span>${cityOf(z)}</span><span class="is-day">${dayIn(z, this.now)}</span><span class="is-time">${timeIn(z, this.now)}</span>
          <button type="button" aria-label=${`Remove ${cityOf(z)}`} @click=${() => this.saveCities(cities.filter((c) => c !== z))}><sc-icon name="lucide-x"></sc-icon></button></li>`)}
      </ul>
      <label class="mana-cities-add"><sc-icon name="lucide-plus" aria-hidden="true"></sc-icon>
        <input type="text" placeholder="Add a city" aria-label="Add a city" autocomplete="off" spellcheck="false" .value=${this.query}
          @input=${(e: Event) => { this.query = (e.target as HTMLInputElement).value; }}
          @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter" && found[0]) this.saveCities([...cities, found[0]]); }} /></label>
      ${found.length ? html`<ul class="mana-cities is-found">${found.map((z) => html`<li><button type="button" class="is-pick" @click=${() => this.saveCities([...cities, z])}>
        <span>${cityOf(z)}</span><span class="is-time">${timeIn(z, this.now)}</span></button></li>`)}</ul>`
        : this.query.trim() ? html`<p class="mana-cities-none">No city by that name</p>` : nothing}
    </div>`;
  }

  override render() {
    const { person, unread } = this, theme = `Switch to ${this.dark ? "light" : "dark"}`;
    return html`<header class="mana-menubar">
      <button type="button" class="mana-menubar-item is-me" aria-label="Mana menu" aria-haspopup="menu" aria-expanded=${this.menuOpen} @click=${this.onMenu}>
        <span class="mana-avatar">${person.src ? html`<img src=${person.src} alt="" referrerpolicy="no-referrer" @error=${(e: Event) => { (e.target as HTMLImageElement).hidden = true; }} />` : nothing}<span>${person.initials}</span></span>
      </button>
      <strong class="mana-menubar-app">${this.app || "Mana"}</strong>
      ${this.dev ? html`<span class="mana-dev-pill">${this.dev}</span>` : nothing}
      <span class="mana-menubar-gap"></span>
      <quran-now-playing class="is-bar"></quran-now-playing>
      <button type="button" class="mana-menubar-item is-icon" aria-label=${theme} title=${theme} @click=${this.onTheme}><sc-icon name=${this.dark ? "lucide-sun" : "lucide-moon"}></sc-icon></button>
      <button type="button" class="mana-menubar-item is-icon" aria-label=${`Search (${this.searchKeys})`} title=${`Search (${this.searchKeys})`} @click=${this.onSearch}><sc-icon name="lucide-search"></sc-icon></button>
      ${this.bell ? html`<button type="button" class="mana-menubar-item is-icon ${this.notesOpen ? "is-on" : ""}" aria-label=${unread ? `Notifications, ${unread} unread` : "Notifications"} @click=${this.onNotifications}>
        <sc-icon name="lucide-bell"></sc-icon>${unread ? html`<span class="mana-menubar-count">${unread > 99 ? "99+" : unread}</span>` : nothing}</button>` : nothing}
      <button type="button" class="mana-menubar-item mana-times ${this.open ? "is-on" : ""}" aria-haspopup="dialog" aria-expanded=${this.open} @click=${() => this.toggle(!this.open)}>
        ${this.cities.map((z) => html`<span class="is-city">${cityOf(z)} <b>${timeIn(z, this.now)}</b></span>`)}
        <span>${DATE.format(this.now).replace(",", "")}</span><span>${TIME.format(this.now)}</span></button>
      </header>${this.open ? this.calendar() : nothing}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "mana-menubar": ManaMenubar;
  }
}
