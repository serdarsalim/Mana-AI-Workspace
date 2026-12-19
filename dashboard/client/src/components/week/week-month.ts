// The agenda calendar expands from the selected week to its full month.
import { html } from "lit";
import { customElement, property } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import type { IsoWeek } from "@shared/types";
import { currentIsoWeek, formatWeekLabel } from "./week-nav";
import { DAY_HEADERS, MONTHS_FULL, buildMonthRows, mondayOfIsoWeek } from "./week-picker";

@customElement("week-month")
export class WeekMonth extends TailwindElement {
  @property() selected: IsoWeek = currentIsoWeek();
  /** The whole month (true) or the open week alone. The card owns it: one
   *  control opens both the month and the rest of the meetings. */
  @property({ type: Boolean }) open = false;

  private toggle(): void {
    this.dispatchEvent(new CustomEvent("toggle", { detail: { open: !this.open }, bubbles: true, composed: true }));
  }

  private pick(week: IsoWeek): void {
    this.dispatchEvent(new CustomEvent("select", { detail: { week }, bubbles: true, composed: true }));
  }

  override render() {
    const now = new Date();
    const isToday = (d: Date) => d.getUTCFullYear() === now.getFullYear() && d.getUTCMonth() === now.getMonth() && d.getUTCDate() === now.getDate();
    const monday = mondayOfIsoWeek(this.selected);
    // Thursday determines which month owns a week spanning two months.
    const thursday = monday && new Date(monday.getTime() + 3 * 86400000);
    const year = thursday?.getUTCFullYear() ?? now.getFullYear();
    const month = thursday?.getUTCMonth() ?? now.getMonth();
    const rows = this.open || !monday
      ? buildMonthRows(year, month)
      : [{ week: this.selected, days: Array.from({ length: 7 }, (_, i) => new Date(monday.getTime() + i * 86400000)) }];
    return html`<div class="week-month ${this.open ? "is-open" : "is-folded"}">
      <div class="week-month-head">
        <span class="week-month-name">${MONTHS_FULL[month]} ${year}</span>
        <button type="button" class="week-month-arrow week-month-toggle" aria-expanded=${this.open ? "true" : "false"}
          aria-label=${this.open ? "Show this week only" : "Show the whole month"} title=${this.open ? "Show this week only" : "Show the whole month"}
          @click=${() => this.toggle()}>
          <sc-icon name=${this.open ? "lucide-chevron-up" : "lucide-chevron-down"} aria-hidden="true"></sc-icon>
        </button>
      </div>
      <div class="week-month-days" aria-hidden="true">${DAY_HEADERS.map((d) => html`<span>${d}</span>`)}</div>
      ${rows.map((row) => html`<button type="button"
          class="week-month-row ${row.week === this.selected ? "is-open" : ""}"
          aria-label=${`Open the week of ${formatWeekLabel(row.week)}`}
          aria-current=${row.week === this.selected ? "true" : "false"}
          @click=${() => this.pick(row.week)}>
          ${row.days.map((d) => html`<span class="week-month-day ${!this.open || d.getUTCMonth() === month ? "" : "is-out"} ${isToday(d) ? "is-today" : ""}">${d.getUTCDate()}</span>`)}
        </button>`)}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "week-month": WeekMonth;
  }
}
