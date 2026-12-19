// Custom ISO-week picker popover. Replaces the native <input type="week">
// dropdown so the calendar matches the cockpit design system. Each row is
// one ISO week (Mon–Sun); click anywhere in a row to select that week.

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import type { IsoWeek } from "@shared/types";
import { currentIsoWeek } from "./week-nav";

export const MONTHS_FULL = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

export const DAY_HEADERS = ["M", "T", "W", "T", "F", "S", "S"] as const;

function isoWeekFromDate(date: Date): IsoWeek {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")}` as IsoWeek;
}

// Monday on/before the given date (UTC).
function mondayOf(date: Date): Date {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() - (dayNum - 1));
  return utc;
}

export function mondayOfIsoWeek(week: IsoWeek): Date | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m || !m[1] || !m[2]) return null;
  const year = Number(m[1]);
  const wk = Number(m[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const week1Monday = new Date(jan4.getTime() - (jan4Day - 1) * 86400000);
  return new Date(week1Monday.getTime() + (wk - 1) * 7 * 86400000);
}

type Row = { week: IsoWeek; days: Date[] };

// Build 6 rows of 7 days covering the given month, starting from the Monday
// of the week containing the 1st.
export function buildMonthRows(year: number, month: number): Row[] {
  const first = new Date(Date.UTC(year, month, 1));
  const start = mondayOf(first);
  const rows: Row[] = [];
  for (let i = 0; i < 6; i++) {
    const days: Date[] = [];
    for (let d = 0; d < 7; d++) {
      days.push(new Date(start.getTime() + (i * 7 + d) * 86400000));
    }
    const firstDay = days[0]!;
    rows.push({ week: isoWeekFromDate(firstDay), days });
  }
  return rows;
}

@customElement("week-picker")
export class WeekPicker extends TailwindElement {
  @property() selected: IsoWeek = currentIsoWeek();
  @property({ type: Boolean }) open = false;

  @state() private viewYear = new Date().getUTCFullYear();
  @state() private viewMonth = new Date().getUTCMonth();

  private outsideHandler = (e: MouseEvent) => {
    if (!this.open) return;
    if (!this.contains(e.target as Node)) this.close();
  };
  private keyHandler = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.open) this.close();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("mousedown", this.outsideHandler);
    document.addEventListener("keydown", this.keyHandler);
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("mousedown", this.outsideHandler);
    document.removeEventListener("keydown", this.keyHandler);
  }

  override willUpdate(changed: Map<string, unknown>): void {
    // When opened (or selection changes while open), jump view to selected week.
    if ((changed.has("open") && this.open) || (changed.has("selected") && this.open)) {
      const monday = mondayOfIsoWeek(this.selected);
      if (monday) {
        // Use the Thursday of the week to pick the "owning" month.
        const thursday = new Date(monday.getTime() + 3 * 86400000);
        this.viewYear = thursday.getUTCFullYear();
        this.viewMonth = thursday.getUTCMonth();
      }
    }
  }

  private close(): void {
    this.open = false;
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  }

  private select(week: IsoWeek): void {
    this.selected = week;
    this.dispatchEvent(new CustomEvent("select", { detail: { week }, bubbles: true, composed: true }));
    this.close();
  }

  private shiftMonth(delta: number): void {
    const d = new Date(Date.UTC(this.viewYear, this.viewMonth + delta, 1));
    this.viewYear = d.getUTCFullYear();
    this.viewMonth = d.getUTCMonth();
  }

  private goToday(): void {
    this.select(currentIsoWeek());
  }

  override render() {
    if (!this.open) return nothing;
    const rows = buildMonthRows(this.viewYear, this.viewMonth);
    const today = new Date();
    const todayKey = `${today.getUTCFullYear()}-${today.getUTCMonth()}-${today.getUTCDate()}`;

    return html`
      <div
        class="absolute z-50 mt-1 right-0 top-full w-[280px] max-w-[calc(100vw-2rem)] rounded-md border border-line bg-surface shadow-lg p-2 font-ui text-[12px] text-ink"
        @mousedown=${(e: Event) => e.stopPropagation()}
      >
        <div class="flex items-center justify-between px-1 pb-2">
          <div class="flex items-center gap-1">
            <button
              class="w-6 h-6 grid place-items-center rounded hover:bg-[var(--hover)] text-muted hover:text-ink"
              aria-label="Previous month"
              @click=${() => this.shiftMonth(-1)}
            >‹</button>
            <div class="px-1 font-medium">${MONTHS_FULL[this.viewMonth]} ${this.viewYear}</div>
            <button
              class="w-6 h-6 grid place-items-center rounded hover:bg-[var(--hover)] text-muted hover:text-ink"
              aria-label="Next month"
              @click=${() => this.shiftMonth(1)}
            >›</button>
          </div>
          <button
            class="text-[10px] px-1.5 py-0.5 rounded text-muted hover:text-ink hover:bg-[var(--hover)]"
            @click=${this.goToday}
          >This week</button>
        </div>

        <div class="grid grid-cols-[28px_repeat(7,1fr)] gap-y-0.5 text-[10px] text-muted px-0.5">
          <div class="text-center">Wk</div>
          ${DAY_HEADERS.map((d) => html`<div class="text-center">${d}</div>`)}
        </div>

        <div class="mt-1">
          ${rows.map((row) => {
            const isSelected = row.week === this.selected;
            return html`
              <button
                class="grid grid-cols-[28px_repeat(7,1fr)] w-full items-center rounded text-[12px] py-0.5 ${isSelected ? "bg-[var(--accent-soft)] text-ink" : "hover:bg-[var(--hover)] text-muted"}"
                @click=${() => this.select(row.week)}
                aria-label=${`Select week ${row.week}`}
              >
                <div class="text-center text-[10px] ${isSelected ? "text-[var(--accent)] font-medium" : "text-muted"}">
                  ${Number(row.week.slice(-2))}
                </div>
                ${row.days.map((d) => {
                  const inMonth = d.getUTCMonth() === this.viewMonth;
                  const key = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
                  const isToday = key === todayKey;
                  return html`
                    <div
                      class="h-7 grid place-items-center rounded-sm ${
                        isToday ? "font-semibold text-[var(--accent)]" : ""
                      } ${
                        inMonth ? (isSelected ? "text-ink" : "") : "opacity-40"
                      }"
                    >${d.getUTCDate()}</div>
                  `;
                })}
              </button>
            `;
          })}
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "week-picker": WeekPicker;
  }
}
