// The week card above the planner lists: the owner's Google Calendar
// agenda on the left, a compact month on the right (Google Calendar's mini
// month) with the open week on a faint band; click a day to open its week. The
// month keeps the card from looking empty on a quiet week and says which week
// this is. Narrow screens (a phone) drop the month for the week switcher at the
// top of the card, and keep the meetings closed; a chevron beside the week
// opens them (2026-11-29).

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import { plannerTextFilter } from "@/lib/planner-search";
import type { CalendarEvent, CalendarWeek, IsoWeek } from "@shared/types";
import { currentIsoWeek, formatWeekLabel } from "./week-nav";
import "./week-month";
import "./week-nav";

/** The planner width where the month gives way to the week switcher (the CSS container query matches it). */
const NARROW = 600;

const shortDay = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const hourFmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const timeOf = (date: number) => hourFmt.format(date);
const dayStart = (date: number) => new Date(date).setHours(0, 0, 0, 0);

const CACHE_KEY = "mana.meetings.";
const OPEN_KEY = "mana.weekCard.open";
function cachedWeek(week: IsoWeek): CalendarWeek | null {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY + week) || "null") as CalendarWeek | null; } catch { return null; }
}
function saveWeek(data: CalendarWeek): void {
  try {
    localStorage.setItem(CACHE_KEY + data.week, JSON.stringify(data));
    // Keep the last few weeks only.
    const keys = Object.keys(localStorage).filter((k) => k.startsWith(CACHE_KEY)).sort();
    for (const k of keys.slice(0, -4)) localStorage.removeItem(k);
  } catch { /* storage full or off: just fetch next time */ }
}

@customElement("week-meetings")
export class WeekMeetings extends TailwindElement {
  /** Whether this person has a calendar to show. Without one the card is just the month. */
  @property({ type: Boolean }) events = true;
  @property({ attribute: false }) taskQuery = "";
  @state() private data: CalendarWeek | null = null;
  @state() private narrow = false;
  @state() private unfolded = false;
  // Meetings already over stay behind an "N earlier" line until asked for
  // (2026-11-29): most of a busy day's rows were done by evening.
  @state() private showEarlier = false;
  // Wide: the next two meetings and the open week. "N more" or the month's
  // chevron opens the rest of the meetings and the whole month together; the
  // card grows instead of scrolling (2026-12-01). Remembered per device.
  @state() private showAll = localStorage.getItem(OPEN_KEY) === "1";
  private setShowAll(open: boolean): void {
    this.showAll = open;
    if (!open) this.showEarlier = false;
    try { localStorage.setItem(OPEN_KEY, open ? "1" : "0"); } catch { /* storage off */ }
  }
  private sizer = new ResizeObserver(([entry]) => { if (entry) this.narrow = entry.contentRect.width <= NARROW; });
  private loadedFor: IsoWeek | null = null;
  private unsub?: () => void;
  private timer?: number;
  private request?: AbortController;
  // The chat just changed the calendar: look again (the server dropped its cache).
  private onOps = (e: Event) => { if ((e as CustomEvent<{ action?: string }>).detail?.action === "refresh") void this.load(true); };

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsub = bindStore(this, manaStore, (s) => s.currentWeek);
    this.sizer.observe(this.closest(".planner-panel") ?? this);
    document.addEventListener("ops-event", this.onOps);
    // The server caches five minutes; looking again every ten keeps today honest.
    this.timer = window.setInterval(() => { if (document.visibilityState === "visible") void this.load(true); }, 10 * 60_000);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    this.sizer.disconnect();
    document.removeEventListener("ops-event", this.onOps);
    window.clearInterval(this.timer);
    this.request?.abort();
    this.loadedFor = null;
  }

  override updated(): void {
    const week = manaStore.getState().currentWeek ?? currentIsoWeek();
    if (this.events && week !== this.loadedFor) void this.load(false);
    this.scrollToNext();
    this.markOverflow();
  }

  // Once per answer from the calendar: open the agenda at its top, on the next
  // meeting (the meetings already over sit at the bottom).
  private scrolledFor = "";
  private scrollToNext(): void {
    const box = this.querySelector<HTMLElement>(".week-card-scroll");
    const key = this.data ? `${this.data.week}:${this.data.fetchedAt}` : "";
    if (!box || !key || key === this.scrolledFor) return;
    this.scrolledFor = key;
    // The box takes its height from the month beside it, which draws a moment
    // later: wait until the box has a height, or the scroll is lost.
    const go = (tries: number) => {
      if (box.clientHeight === 0 && tries > 0) { setTimeout(() => go(tries - 1), 30); return; }
      const labelled = box.querySelector<HTMLElement>(".meeting-row:not(.is-over)");
      box.scrollTop = labelled ? Math.max(0, labelled.offsetTop - 4) : 0;
      this.markOverflow();
    };
    setTimeout(() => go(20), 0);
  }

  // The agenda never makes the card taller than the month: extra meetings
  // scroll inside it, with a fade at the bottom while more is below.
  private markOverflow = (): void => {
    const box = this.querySelector<HTMLElement>(".week-card-scroll");
    if (!box) return;
    box.classList.toggle("has-more", box.scrollTop + box.clientHeight < box.scrollHeight - 2);
  };

  private async load(again: boolean): Promise<void> {
    if (!this.events) return;
    const week = manaStore.getState().currentWeek ?? currentIsoWeek();
    // Paint the last copy of this week's meetings at once, so the tasks below
    // don't jump down when the calendar answers.
    if (week !== this.loadedFor) { this.loadedFor = week; this.data = cachedWeek(week); this.unfolded = false; this.showEarlier = false; }
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    const isCurrent = () => !request.signal.aborted && week === (manaStore.getState().currentWeek ?? currentIsoWeek());
    try {
      const res = await fetch(`/api/calendar?week=${encodeURIComponent(week)}`, { cache: "no-store", signal: request.signal });
      if (res.status === 401 || res.status === 403) {
        if (isCurrent()) this.data = null;
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as CalendarWeek;
      if (isCurrent() && data.week === week) { this.data = data; if (!data.error) saveWeek(data); }
    } catch {
      if (isCurrent() && (!again || !this.data)) this.data = { week, source: "live", events: [], error: "Couldn't reach the calendar", fetchedAt: Date.now() };
    }
  }

  private renderRow(e: CalendarEvent, now: number) {
    const start = Date.parse(e.start);
    const end = Date.parse(e.end);
    const over = end <= now;
    const live = !e.allDay && !over && start <= now;
    const who = e.attendees.filter(a => !a.self).map(a => a.name || a.email).join(", ");
    const mins = Math.round((end - start) / 60_000);
    const length = e.allDay ? "" : `${mins} min`;
    const call = e.meetUrl && !over ? e.meetUrl : "";
    const href = call || e.htmlLink || "";
    const action = call ? `Join ${e.title}` : href ? `Open ${e.title} in Calendar` : e.title;
    const hint = [action, length, who].filter(Boolean).join(" · ");
    const day = `${shortDay.format(start)} ${new Date(start).getDate()}`;
    return html`<li title=${hint} class="meeting-row ${live ? "meeting-row-live" : ""} ${over ? "is-over" : ""}">
      <span class="meeting-time">${day}</span>
      <time class="meeting-time" datetime=${e.start}>${e.allDay ? "All day" : timeOf(start)}</time>
      <span class="meeting-details">
        ${href
          ? html`<a class="meeting-title" href=${href} aria-label=${hint} target="_blank" rel="noopener">${e.title}</a>`
          : html`<span class="meeting-title">${e.title}</span>`}
        ${live || (!over && e.myResponse === "needsAction")
          ? html`<span class="meeting-meta">
              ${live ? html`<span class="meeting-now">Now</span>` : nothing}
              ${!over && e.myResponse === "needsAction" ? html`<span class="meeting-rsvp">RSVP</span>` : nothing}
            </span>`
          : nothing}
      </span>
    </li>`;
  }

  override render() {
    const week = manaStore.getState().currentWeek ?? currentIsoWeek();
    const d = this.events && this.data?.week === week ? this.data : null;
    const now = Date.now();
    const today = dayStart(now);
    const current = week === currentIsoWeek();
    const filter = d && d.source !== "off" ? plannerTextFilter(this.taskQuery) : null;
    const all = d && d.source !== "off" ? d.events.filter((event) => {
      if (event.myResponse === "declined") return false;
      if (!filter) return !current || dayStart(Date.parse(event.start)) >= today;
      const attendees = event.attendees.filter((a) => !a.self).map((a) => a.name || a.email);
      return filter([event.title, ...attendees].join(" "));
    }) : [];
    // In search, show matches from every day of the week, including meetings
    // hidden behind the agenda's fold, "More", or "Earlier" controls.
    const isOver = (e: CalendarEvent) => Date.parse(e.end) <= now;
    const ahead = all.filter((e) => !isOver(e));
    const over = all.filter(isOver);
    const FIRST = 2;
    const cut = !filter && !this.narrow && !this.showAll && ahead.length > FIRST;
    const upcoming = cut ? ahead.slice(0, FIRST) : ahead;
    const flat = filter || (this.showEarlier && !cut) ? [...upcoming, ...over] : upcoming;
    const folded = !filter && this.narrow && !this.unfolded;
    const agendaError = d?.error && (!this.narrow || filter || all.length);
    let emptyMessage = "";
    if (filter) {
      if (!all.length && !agendaError) emptyMessage = "No matching meetings this week.";
    } else if (all.length && !ahead.length) {
      emptyMessage = "No more meetings this week.";
    } else if (!all.length && !this.narrow && d && d.source !== "off" && !agendaError) {
      emptyMessage = "No meetings this week.";
    }
    return html`<section class="week-card ${all.length ? "" : "is-empty"}" aria-label=${`Week of ${formatWeekLabel(week)}`}>
      ${this.narrow ? html`<div class="week-card-head"><week-nav></week-nav>
        ${!filter && all.length > 0
          ? html`<button type="button" class="week-card-more ${this.unfolded ? "is-open" : ""}" aria-expanded=${this.unfolded ? "true" : "false"}
              aria-label=${this.unfolded ? "Hide meetings" : `Show ${all.length} meetings`} title=${this.unfolded ? "Hide meetings" : `${all.length} meetings`}
              @click=${() => { this.unfolded = !this.unfolded; }}><sc-icon name="lucide-chevron-down" aria-hidden="true"></sc-icon></button>`
          : nothing}</div>` : nothing}
      ${folded ? nothing : html`<div class="week-card-agenda"><div class="week-card-scroll" @scroll=${this.markOverflow}>
        ${agendaError ? html`<p class="meeting-error" role="status">Couldn’t refresh the calendar.</p>` : nothing}
        ${emptyMessage ? html`<p class="meeting-empty" role="status">${emptyMessage}</p>` : nothing}
        ${flat.length ? html`<ul class="meeting-list" aria-label="Meetings">${flat.map((e) => this.renderRow(e, now))}</ul>` : nothing}
        ${!filter && !this.narrow && ahead.length > FIRST
          ? html`<button type="button" class="meeting-earlier" aria-expanded=${this.showAll ? "true" : "false"}
              @click=${() => this.setShowAll(!this.showAll)}>${this.showAll ? "Show less" : `${ahead.length - FIRST} more`}
              <sc-icon name=${this.showAll ? "lucide-chevron-up" : "lucide-chevron-down"} aria-hidden="true"></sc-icon></button>`
          : nothing}
        ${!filter && over.length && !cut
          ? html`<button type="button" class="meeting-earlier" aria-expanded=${this.showEarlier ? "true" : "false"}
              @click=${() => { this.showEarlier = !this.showEarlier; }}>${this.showEarlier ? "Hide earlier" : `${over.length} earlier`}
              <sc-icon name=${this.showEarlier ? "lucide-chevron-up" : "lucide-chevron-down"} aria-hidden="true"></sc-icon></button>`
          : nothing}
      </div></div>`}
      <week-month class="week-card-cal" .selected=${week} .open=${this.showAll}
        @toggle=${(e: CustomEvent<{ open: boolean }>) => this.setShowAll(e.detail.open)}
        @select=${(e: CustomEvent<{ week: IsoWeek }>) => { if (e.detail?.week) void manaStore.getState().setWeek(e.detail.week); }}></week-month>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "week-meetings": WeekMeetings;
  }
}
