// One day, picked from a small month. Replaces the browser's own date box
// everywhere in the cockpit: its picker was a grey system calendar that
// ignored the theme (2026-10-25: "let's make sure in mana we don't
// have old style calendar picker anywhere"). Ported from an earlier app's DateField.
//
// Two ways to use it:
//   - Field: renders its own button showing the date. `name` adds a hidden
//     input, so a <form>'s FormData still sees the value.
//   - Headless: renders nothing visible; call `show(anchor)` from your own
//     label or chip (goal and KR dates, circle next-meet).
// Either way it fires a plain `change` event with `.value` set, so handlers
// written for <input type="date"> keep working.
//
// The month heading drills up: days → months → years, and back down by
// picking. Dates are CIVIL ("YYYY-MM-DD"), never instants: everything is UTC
// arithmetic on a calendar, so no zone can move a day. Monday-first, like
// the week planner. The panel is a native popover, so it sits in the top
// layer above modals and closes on Escape or an outside click by itself.

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";

const DAY_MS = 86_400_000;
const WEEKS = 6;
const WIDTH_PX = 272;
// Every view is this tall (a weekday row plus six weeks), so drilling between
// days, months and years never resizes the panel.
const BODY_PX = 228;
const LOCALE = "en-GB";

type View = "days" | "months" | "years";

function parse(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`);
}

function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// Today on his wall clock, as a civil date.
function todayIso(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function monthStart(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function addMonths(ms: number, n: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1);
}

const weekdayFmt = new Intl.DateTimeFormat(LOCALE, { weekday: "short", timeZone: "UTC" });
// 2024-01-01 was a Monday.
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => weekdayFmt.format(Date.UTC(2024, 0, 1 + i)));
const monthFmt = new Intl.DateTimeFormat(LOCALE, { month: "short", timeZone: "UTC" });
const MONTHS = Array.from({ length: 12 }, (_, i) => monthFmt.format(Date.UTC(2024, i, 1)));

const CHEVRON = {
  left: "m15 18-6-6 6-6",
  right: "m9 18 6-6-6-6",
  down: "m6 9 6 6 6-6",
};

@customElement("mana-date-picker")
export class ManaDatePicker extends TailwindElement {
  /** "YYYY-MM-DD", or "" for no date. */
  @property() value = "";
  /** Form field name: adds a hidden input carrying the value. */
  @property() name = "";
  @property() placeholder = "Pick a date";
  /** Accessible name for the field and the panel. */
  @property() label = "Date";
  /** Shows a Clear action, for dates that may be empty. */
  @property({ type: Boolean }) clearable = false;
  /** No field of its own; open it with show(anchor). */
  @property({ type: Boolean }) headless = false;
  /** Classes for the field button, so it matches the inputs around it. */
  @property({ attribute: "field-class" }) fieldClass =
    "px-2 py-1 text-sm bg-surface border border-line rounded";

  @state() private open = false;
  @state() private view: View = "days";
  @state() private month = 0;
  // The first of the twelve years on screen: the year being looked at sits
  // second, so next year is in reach and the past barely shows.
  @state() private yearsFrom = 0;

  private anchor: Element | null = null;
  // Light dismiss closes the panel on pointerdown, before the anchor's click
  // lands. Without this, clicking the anchor to close it would reopen it.
  private anchorPressedAt = 0;

  /** Open the panel under `anchor` (defaults to the field). */
  async show(anchor?: Element | null): Promise<void> {
    // Spent on the one click it belongs to, so the next click opens again.
    const pressed = Date.now() - this.anchorPressedAt < 500;
    this.anchorPressedAt = 0;
    if (this.open || pressed) return;
    this.anchor = anchor ?? this.querySelector(".dp-field") ?? this;
    const start = parse(this.value);
    this.month = monthStart(Number.isNaN(start) ? parse(todayIso()) : start);
    this.view = "days";
    this.open = true;
    await this.updateComplete;
    const panel = this.panel;
    if (!panel) return;
    panel.showPopover();
    this.place();
    window.addEventListener("resize", this.place);
    window.addEventListener("scroll", this.onScroll, true);
    window.addEventListener("pointerdown", this.onPress, true);
  }

  hide(): void {
    if (this.panel?.matches(":popover-open")) this.panel.hidePopover();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.detach();
  }

  private get panel(): HTMLElement | null {
    return this.querySelector<HTMLElement>(".dp-panel");
  }

  private detach(): void {
    window.removeEventListener("resize", this.place);
    window.removeEventListener("scroll", this.onScroll, true);
    window.removeEventListener("pointerdown", this.onPress, true);
  }

  private onToggle = (e: Event): void => {
    if ((e as ToggleEvent).newState !== "closed") return;
    this.open = false;
    this.detach();
  };

  private onPress = (e: Event): void => {
    if (e.target instanceof Node && this.anchor?.contains(e.target)) this.anchorPressedAt = Date.now();
  };

  private onScroll = (e: Event): void => {
    if (e.target instanceof Node && this.panel?.contains(e.target)) return;
    this.place();
  };

  // Under the anchor, flipped above when there's no room, kept on screen.
  private place = (): void => {
    const panel = this.panel;
    if (!panel || !this.anchor) return;
    const r = this.anchor.getBoundingClientRect();
    const h = panel.offsetHeight;
    const gap = 6;
    let top = r.bottom + gap;
    if (top + h > window.innerHeight - 8 && r.top - gap - h > 8) top = r.top - gap - h;
    const left = Math.min(Math.max(8, r.left), window.innerWidth - WIDTH_PX - 8);
    panel.style.top = `${Math.max(8, top)}px`;
    panel.style.left = `${Math.max(8, left)}px`;
  };

  private pick(day: string): void {
    this.value = day;
    this.dispatchEvent(new Event("change", { bubbles: true }));
    this.hide();
  }

  private step(direction: 1 | -1): void {
    if (this.view === "days") this.month = addMonths(this.month, direction);
    else if (this.view === "months") this.month = addMonths(this.month, direction * 12);
    else this.yearsFrom += direction * 12;
  }

  private words(value: string): string {
    const ms = parse(value);
    if (Number.isNaN(ms)) return this.placeholder;
    // Another year's date names the year INSTEAD of the weekday: both at
    // once ("Wed, 10 Mar 2027") outgrows a small field.
    const otherYear = new Date(ms).getUTCFullYear() !== new Date().getFullYear();
    return new Intl.DateTimeFormat(LOCALE, {
      ...(otherYear ? { year: "numeric" } : { weekday: "short" }),
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(ms);
  }

  override render() {
    return html`
      ${this.name
        ? html`<input type="hidden" name=${this.name} .value=${this.value} />`
        : nothing}
      ${this.headless ? nothing : this.renderField()}
      ${this.open ? this.renderPanel() : nothing}
    `;
  }

  private renderField() {
    const empty = Number.isNaN(parse(this.value));
    return html`<button
      type="button"
      class="dp-field inline-flex min-w-0 items-center gap-2 whitespace-nowrap text-left ${this.fieldClass} ${this.open
        ? "!border-accent"
        : ""}"
      aria-haspopup="dialog"
      aria-expanded=${this.open}
      aria-label=${`${this.label}: ${this.words(this.value)}`}
      @click=${(e: Event) => {
        e.stopPropagation();
        void this.show();
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="shrink-0 text-muted">
        <rect x="3" y="4" width="18" height="18" rx="2" />
        <path d="M16 2v4M8 2v4M3 10h18" />
      </svg>
      <span class="truncate ${empty ? "text-muted" : "text-ink"}">${this.words(this.value)}</span>
    </button>`;
  }

  private renderPanel() {
    const year = new Date(this.month).getUTCFullYear();
    const heading =
      this.view === "days"
        ? new Intl.DateTimeFormat(LOCALE, { month: "long", year: "numeric", timeZone: "UTC" }).format(this.month)
        : this.view === "months"
          ? String(year)
          : `${this.yearsFrom}–${this.yearsFrom + 11}`;
    const today = todayIso();
    return html`<div
      class="dp-panel m-0 rounded-xl border border-line bg-surface p-3 text-ink shadow-lg"
      style="position:fixed;inset:auto;width:${WIDTH_PX}px;max-width:calc(100vw - 16px);"
      popover="auto"
      role="dialog"
      aria-label=${this.label}
      @toggle=${this.onToggle}
      @click=${(e: Event) => e.stopPropagation()}
      @pointerdown=${(e: Event) => e.stopPropagation()}
    >
      <div class="mb-2 flex items-center justify-between">
        <button
          type="button"
          class="flex items-center gap-1 rounded-md px-1.5 py-1 text-sm font-medium transition-colors hover:bg-hover disabled:hover:bg-transparent"
          ?disabled=${this.view === "years"}
          @click=${() => {
            if (this.view === "months") this.yearsFrom = year - 1;
            this.view = this.view === "days" ? "months" : "years";
          }}
        >
          ${heading} ${this.view !== "years" ? this.chevron("down") : nothing}
        </button>
        <span class="flex items-center gap-0.5">
          ${this.navButton("Previous", "left", -1)} ${this.navButton("Next", "right", 1)}
        </span>
      </div>
      <div style="height:${BODY_PX}px">
        ${this.view === "days"
          ? this.renderDays(today)
          : this.view === "months"
            ? this.renderGrid(
                MONTHS.map((label, i) => ({
                  key: i,
                  label,
                  selected: this.value.startsWith(`${year}-${String(i + 1).padStart(2, "0")}`),
                  current: today.startsWith(`${year}-${String(i + 1).padStart(2, "0")}`),
                })),
                (i) => {
                  this.month = Date.UTC(year, i, 1);
                  this.view = "days";
                },
              )
            : this.renderGrid(
                Array.from({ length: 12 }, (_, i) => this.yearsFrom + i).map((y) => ({
                  key: y,
                  label: String(y),
                  selected: y === year,
                  current: today.startsWith(String(y)),
                })),
                (y) => {
                  this.month = Date.UTC(y, new Date(this.month).getUTCMonth(), 1);
                  this.view = "months";
                },
              )}
      </div>
      <div class="mt-2 flex items-center justify-between px-1 text-xs">
        <button type="button" class="text-accent hover:underline" @click=${() => this.pick(today)}>Today</button>
        ${this.clearable && this.value
          ? html`<button type="button" class="text-muted hover:text-ink" @click=${() => this.pick("")}>Clear</button>`
          : nothing}
      </div>
    </div>`;
  }

  private renderDays(today: string) {
    const first = new Date(this.month);
    // getUTCDay: 0 = Sunday. Back up to the Monday on or before the 1st.
    const from = this.month - ((first.getUTCDay() + 6) % 7) * DAY_MS;
    const shownMonth = first.getUTCMonth();
    return html`<div class="grid grid-cols-7 text-center">
      ${WEEKDAYS.map((w) => html`<span class="pb-1 text-[11px] font-medium text-muted">${w}</span>`)}
      ${Array.from({ length: WEEKS * 7 }, (_, i) => from + i * DAY_MS).map((ms) => {
        const day = iso(ms);
        const selected = day === this.value;
        const tone = selected
          ? "bg-accent font-medium text-white"
          : day === today
            ? "font-semibold text-accent hover:bg-hover"
            : new Date(ms).getUTCMonth() === shownMonth
              ? "text-ink hover:bg-hover"
              : "text-muted/60 hover:bg-hover";
        return html`<div class="py-px">
          <button
            type="button"
            aria-pressed=${selected}
            class="mx-auto flex h-8 w-8 items-center justify-center rounded-full text-sm tabular-nums transition-colors ${tone}"
            @click=${() => this.pick(day)}
          >
            ${new Date(ms).getUTCDate()}
          </button>
        </div>`;
      })}
    </div>`;
  }

  // Twelve choices in a 3 × 4 grid filling the body: the months of a year,
  // or twelve years.
  private renderGrid(
    items: { key: number; label: string; selected: boolean; current: boolean }[],
    onPick: (key: number) => void,
  ) {
    return html`<div class="grid h-full grid-cols-3 grid-rows-4 gap-1">
      ${items.map(
        (item) => html`<button
          type="button"
          class="rounded-lg text-sm transition-colors ${item.selected
            ? "bg-accent font-medium text-white"
            : item.current
              ? "font-semibold text-accent hover:bg-hover"
              : "text-ink hover:bg-hover"}"
          @click=${() => onPick(item.key)}
        >
          ${item.label}
        </button>`,
      )}
    </div>`;
  }

  private navButton(label: string, dir: "left" | "right", direction: 1 | -1) {
    return html`<button
      type="button"
      aria-label=${label}
      class="grid h-7 w-7 place-items-center rounded-md transition-colors hover:bg-hover"
      @click=${() => this.step(direction)}
    >
      ${this.chevron(dir)}
    </button>`;
  }

  private chevron(dir: "left" | "right" | "down") {
    const size = dir === "down" ? 14 : 16;
    return html`<svg width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="text-muted">
      <path d=${CHEVRON[dir]} />
    </svg>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "mana-date-picker": ManaDatePicker;
  }
}
