// The open week beside the lists: the calendar (<week-month>, which also changes
// the week) and under it the next three meetings from the owner's Google
// Calendar. "+5 more" opens the whole week, earlier meetings included, and the
// card grows instead of scrolling (2026-12-01, 2026-12-23).

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import { plannerTextFilter } from "@/lib/planner-search";
import type { CalendarEvent, CalendarWeek, IsoWeek } from "@shared/types";
import { currentIsoWeek, formatWeekLabel, mondayOfIsoWeek } from "./iso-week";
import "./week-month";

/** Meetings shown before "+N more". */
const FIRST = 3;

const shortDay = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
const hourFmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const timeOf = (date: number) => hourFmt.format(date);
const dayStart = (date: number) => new Date(date).setHours(0, 0, 0, 0);

const CACHE_KEY = "mana.meetings.";
const OPEN_KEY = "mana.weekCard.meetings";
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
  // Remembered per device.
  @state() private showAll = localStorage.getItem(OPEN_KEY) === "1";
  private setShowAll(open: boolean): void {
    this.showAll = open;
    try { localStorage.setItem(OPEN_KEY, open ? "1" : "0"); } catch { /* storage off */ }
  }
  private paintedFor: IsoWeek | null = null;
  private loadedFor: IsoWeek | null = null;
  private unsub?: () => void;
  private timer?: number;
  private request?: AbortController;
  // The chat just changed the calendar: look again (the server dropped its cache).
  private onOps = (e: Event) => { if ((e as CustomEvent<{ action?: string }>).detail?.action === "refresh") void this.load(true); };

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsub = bindStore(this, manaStore, (s) => s.currentWeek);
    document.addEventListener("ops-event", this.onOps);
    // The server caches five minutes; looking again every ten keeps today honest.
    this.timer = window.setInterval(() => { if (document.visibilityState === "visible") void this.load(true); }, 10 * 60_000);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    document.removeEventListener("ops-event", this.onOps);
    window.clearInterval(this.timer);
    this.request?.abort();
    this.paintedFor = this.loadedFor = null;
  }

  // The last copy of the week's meetings is in the first paint, so what's below
  // doesn't jump down when the calendar answers.
  override willUpdate(): void {
    const week = manaStore.getState().currentWeek ?? currentIsoWeek();
    if (!this.events || week === this.paintedFor) return;
    this.paintedFor = week;
    this.data = cachedWeek(week);
  }
  override updated(): void {
    const week = manaStore.getState().currentWeek ?? currentIsoWeek();
    if (this.events && week !== this.loadedFor) void this.load(false);
  }

  private async load(again: boolean): Promise<void> {
    if (!this.events) return;
    const week = manaStore.getState().currentWeek ?? currentIsoWeek();
    this.loadedFor = week;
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

  private renderRow(e: CalendarEvent, now: number, day: string) {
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
    return html`<li title=${hint} class="meeting-row ${live ? "is-live" : ""} ${over ? "is-over" : ""}">
      <span class="meeting-time">${day}</span>
      <time class="meeting-time" datetime=${e.start}>${e.allDay ? "All day" : timeOf(start)}</time>
      ${href
        ? html`<a class="meeting-title" href=${href} aria-label=${hint} target="_blank" rel="noopener">${e.title}</a>`
        : html`<span class="meeting-title">${e.title}</span>`}
      ${live ? html`<span class="meeting-now">Now</span>`
        : !over && e.myResponse === "needsAction" ? html`<span class="meeting-rsvp">RSVP</span>` : nothing}
    </li>`;
  }

  override render() {
    const week = manaStore.getState().currentWeek ?? currentIsoWeek();
    const d = this.events && this.data?.week === week ? this.data : null;
    const now = Date.now();
    const today = dayStart(now);
    const all = d && d.source !== "off" ? d.events.filter((e) => e.myResponse !== "declined") : [];
    const monday = mondayOfIsoWeek(week);
    const firstDay = monday ? new Date(monday.getUTCFullYear(), monday.getUTCMonth(), monday.getUTCDate()).getTime() : today;
    const perDay = [0, 0, 0, 0, 0, 0, 0];
    for (const e of all) {
      const day = Math.round((dayStart(Date.parse(e.start)) - firstDay) / 86_400_000);
      if (day in perDay) perDay[day]! += 1;
    }

    // Searching shows every match of the week, wherever it would otherwise be folded.
    const filter = plannerTextFilter(this.taskQuery);
    const matches = filter ? all.filter((e) => filter([e.title, ...e.attendees.filter((a) => !a.self).map((a) => a.name || a.email)].join(" "))) : [];
    // A week that's over has nothing ahead: it opens on its first meetings.
    const ahead = week < currentIsoWeek() ? all : all.filter((e) => Date.parse(e.end) > now);
    const more = Math.max(0, ahead.length - FIRST);
    const earlier = all.length - ahead.length;
    const rows = filter ? matches : this.showAll ? all : ahead.slice(0, FIRST);
    const label = this.showAll ? "Less" : more ? `+${more} more` : `${earlier} earlier`;
    const spoken = this.showAll ? "Show fewer meetings" : more ? `${more} more meetings this week` : `${earlier} earlier meetings this week`;
    // The day's name once, on its first meeting.
    let last = NaN;
    const dayOf = (e: CalendarEvent): string => {
      const at = dayStart(Date.parse(e.start));
      if (at === last) return "";
      last = at;
      return at === today ? "Today" : shortDay.format(at);
    };
    return html`<section class="week-card" aria-label=${`Week of ${formatWeekLabel(week)}`}>
      <week-month .selected=${week} .meetings=${perDay}
        @select=${(e: CustomEvent<{ week: IsoWeek }>) => { if (e.detail?.week) void manaStore.getState().setWeek(e.detail.week); }}></week-month>
      ${d?.error ? html`<p class="meeting-note" role="status">Couldn’t refresh the calendar.</p>` : nothing}
      ${filter && d && d.source !== "off" && !matches.length ? html`<p class="meeting-note" role="status">No matching meetings this week.</p>` : nothing}
      ${rows.length ? html`<ul class="meeting-list" aria-label="Meetings">${rows.map((e) => this.renderRow(e, now, dayOf(e)))}</ul>` : nothing}
      ${!filter && (more || earlier)
        ? html`<button type="button" class="meeting-more" aria-expanded=${this.showAll ? "true" : "false"} aria-label=${spoken}
            @click=${() => this.setShowAll(!this.showAll)}>${label}</button>`
        : nothing}
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "week-meetings": WeekMeetings;
  }
}
