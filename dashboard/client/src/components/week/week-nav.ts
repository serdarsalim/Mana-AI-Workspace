// ‹ May 18–24 › nav with a "This week" jump when off the current ISO week.
//
// The label is a button that opens our custom <week-picker> popover. With
// `jump` set (the desktop Weekly tab, where the month calendar above picks
// weeks), the label itself goes back to this week instead: no popover and no
// "This week" link (2026-11-29).
// currentIsoWeek/shiftIsoWeek match the server's isoWeek() so the
// round-trip is stable.

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import type { IsoWeek } from "@shared/types";
import "./week-picker";

export function currentIsoWeek(): IsoWeek {
  const d = new Date();
  const utc = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")}` as IsoWeek;
}

export function shiftIsoWeek(weekStr: IsoWeek, deltaWeeks: number): IsoWeek {
  const m = /^(\d{4})-W(\d{2})$/.exec(weekStr);
  if (!m || !m[1] || !m[2]) return weekStr;
  const year = Number(m[1]);
  const week = Number(m[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const thursdayWeek1 = new Date(jan4.getTime() - (jan4Day - 4) * 86400000);
  const thursdayTarget = new Date(thursdayWeek1.getTime() + (week - 1 + deltaWeeks) * 7 * 86400000);
  return isoFromDate(thursdayTarget);
}

function isoFromDate(date: Date): IsoWeek {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")}` as IsoWeek;
}

// Monday + Sunday dates for a given ISO week, used to render "May 18–24".
function weekRange(weekStr: IsoWeek): { start: Date; end: Date } | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(weekStr);
  if (!m || !m[1] || !m[2]) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  // Monday of ISO week 1 = the Monday on/before Jan 4.
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const week1Monday = new Date(jan4.getTime() - (jan4Day - 1) * 86400000);
  const start = new Date(week1Monday.getTime() + (week - 1) * 7 * 86400000);
  const end = new Date(start.getTime() + 6 * 86400000);
  return { start, end };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function formatWeekLabel(weekStr: IsoWeek): string {
  const r = weekRange(weekStr);
  if (!r) return weekStr;
  const sM = MONTHS[r.start.getUTCMonth()];
  const eM = MONTHS[r.end.getUTCMonth()];
  const sD = r.start.getUTCDate();
  const eD = r.end.getUTCDate();
  if (sM === eM) return `${sM} ${sD}–${eD}`;
  return `${sM} ${sD} – ${eM} ${eD}`;
}

@customElement("week-nav")
export class WeekNav extends TailwindElement {
  /** The label goes back to this week instead of opening the week picker. */
  @property({ type: Boolean }) jump = false;
  @state() private pickerOpen = false;

  private unsub?: () => void;

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsub = bindStore(this, manaStore, (s) => s.currentWeek);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
  }

  private async goto(week: IsoWeek): Promise<void> {
    await manaStore.getState().setWeek(week);
  }

  private togglePicker(e: Event): void {
    e.stopPropagation();
    this.pickerOpen = !this.pickerOpen;
  }
  private onPickerSelect(e: CustomEvent<{ week: IsoWeek }>): void {
    this.pickerOpen = false;
    if (e.detail?.week) void this.goto(e.detail.week);
  }
  private onPickerClose(): void {
    this.pickerOpen = false;
  }

  override render() {
    const week = manaStore.getState().currentWeek ?? currentIsoWeek();
    const today = currentIsoWeek();
    const offCurrent = week !== today;
    // Dim the label when browsing a past or future week; full-ink on current week.
    const labelClass = `week-nav-date rounded px-2 whitespace-nowrap tabular-nums font-medium hover:bg-hover ${offCurrent ? "text-muted hover:text-ink" : "text-ink"}`;
    const arrow = "week-nav-arrow w-6 h-6 grid place-items-center rounded text-muted hover:text-ink hover:bg-hover";
    return html`
      <div class="week-nav-controls flex items-center gap-2 text-sm" role="group" aria-label="Week navigation">
        ${offCurrent && !this.jump
          ? html`<button type="button" class="week-nav-reset rounded px-2 text-xs font-medium text-accent hover:bg-hover whitespace-nowrap" @click=${() => void this.goto(today)}>This week</button>`
          : nothing}
        <div class="week-nav-range relative flex items-center gap-0.5">
          <button type="button" class=${arrow} aria-label="Previous week" title="Previous week" @click=${() => void this.goto(shiftIsoWeek(week, -1))}>
            <sc-icon name="lucide-chevron-left" class="w-4 h-4"></sc-icon>
          </button>
          ${this.jump
            ? html`<button
                type="button"
                class="week-nav-date rounded px-2 whitespace-nowrap tabular-nums font-medium ${offCurrent ? "text-muted hover:text-ink hover:bg-hover" : "text-ink cursor-default"}"
                aria-label=${offCurrent ? `${formatWeekLabel(week)}, back to this week` : `${formatWeekLabel(week)}, this week`}
                title=${offCurrent ? "Back to this week" : nothing}
                aria-disabled=${offCurrent ? "false" : "true"}
                @click=${() => { if (offCurrent) void this.goto(today); }}
              >${formatWeekLabel(week)}</button>`
            : html`<button
                type="button"
                class=${labelClass}
                aria-label=${`Pick a week, ${formatWeekLabel(week)} selected`}
                aria-haspopup="dialog"
                aria-expanded=${this.pickerOpen}
                @click=${this.togglePicker}
              >${formatWeekLabel(week)}</button>`}
          <button type="button" class=${arrow} aria-label="Next week" title="Next week" @click=${() => void this.goto(shiftIsoWeek(week, 1))}>
            <sc-icon name="lucide-chevron-right" class="w-4 h-4"></sc-icon>
          </button>
          ${this.jump
            ? nothing
            : html`<week-picker
                .selected=${week}
                .open=${this.pickerOpen}
                @select=${this.onPickerSelect}
                @close=${this.onPickerClose}
              ></week-picker>`}
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "week-nav": WeekNav;
  }
}
