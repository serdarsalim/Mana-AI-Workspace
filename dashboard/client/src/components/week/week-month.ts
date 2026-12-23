// The Goals page's one date: the open week, with the arrows that change it and
// a dot under a day for each meeting. The chevron opens the whole month, where
// a click on a row opens that week.
import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import type { IsoWeek } from "@shared/types";
import { DAY_HEADERS, MONTHS_FULL, buildMonthRows, currentIsoWeek, formatWeekLabel, mondayOfIsoWeek, shiftIsoWeek, weekRow } from "./iso-week";

const OPEN_KEY = "mana.weekCard.month";
const MAX_DOTS = 3;

@customElement("week-month")
export class WeekMonth extends TailwindElement {
  @property() selected: IsoWeek = currentIsoWeek();
  /** How many meetings each day of the open week has, Monday first. */
  @property({ attribute: false }) meetings: readonly number[] = [];
  // Remembered per device.
  @state() private open = localStorage.getItem(OPEN_KEY) === "1";

  private toggle(): void {
    this.open = !this.open;
    try { localStorage.setItem(OPEN_KEY, this.open ? "1" : "0"); } catch { /* storage off */ }
  }

  private pick(week: IsoWeek): void {
    this.dispatchEvent(new CustomEvent("select", { detail: { week }, bubbles: true, composed: true }));
  }

  override render() {
    const now = new Date();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const thisWeek = currentIsoWeek();
    const monday = mondayOfIsoWeek(this.selected);
    // This week shows today's month; any other week belongs to its Thursday's.
    const owner = monday && this.selected !== thisWeek ? new Date(monday.getTime() + 3 * 86_400_000) : new Date(today);
    const year = owner.getUTCFullYear(), month = owner.getUTCMonth();
    const rows = this.open || !monday ? buildMonthRows(year, month) : [weekRow(monday)];
    const arrow = (icon: string, label: string, go: () => void) => html`<button type="button" class="week-month-arrow"
      aria-label=${label} title=${label} @click=${go}><sc-icon name=${icon} aria-hidden="true"></sc-icon></button>`;
    return html`<div class="week-month">
      <div class="week-month-head">
        <span class="week-month-name">${MONTHS_FULL[month]} ${year}</span>
        ${this.selected === thisWeek ? nothing : html`<button type="button" class="week-month-now" @click=${() => this.pick(thisWeek)}>This week</button>`}
        ${arrow("lucide-chevron-left", "Previous week", () => this.pick(shiftIsoWeek(this.selected, -1)))}
        ${arrow("lucide-chevron-right", "Next week", () => this.pick(shiftIsoWeek(this.selected, 1)))}
        <button type="button" class="week-month-arrow week-month-toggle" aria-expanded=${this.open ? "true" : "false"}
          aria-label=${this.open ? "Show only this week" : "Show the month"} title=${this.open ? "Show only this week" : "Show the month"}
          @click=${this.toggle}><sc-icon name="lucide-chevron-down" aria-hidden="true"></sc-icon></button>
      </div>
      <div class="week-month-days" aria-hidden="true">${DAY_HEADERS.map((d) => html`<span>${d}</span>`)}</div>
      ${rows.map((row) => {
        const on = row.week === this.selected;
        return html`<button type="button" class="week-month-row ${on ? "is-open" : ""}"
          aria-label=${`Open the week of ${formatWeekLabel(row.week)}`} aria-current=${on ? "true" : "false"}
          @click=${() => this.pick(row.week)}>
          ${row.days.map((d, i) => {
            const at = d.getTime();
            const kind = at === today ? "is-today" : this.open && d.getUTCMonth() !== month ? "is-out" : at < today ? "is-past" : "";
            const dots = on ? Math.min(MAX_DOTS, this.meetings[i] ?? 0) : 0;
            return html`<span class="week-month-day ${kind}">${d.getUTCDate()}${dots
              ? html`<span class="week-month-dots">${Array.from({ length: dots }, () => html`<i></i>`)}</span>` : nothing}</span>`;
          })}
        </button>`;
      })}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "week-month": WeekMonth;
  }
}
