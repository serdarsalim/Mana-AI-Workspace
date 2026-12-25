// What the Projects pane's pages are made of: the card, its rows of label and value, and text he edits where it stands.
// A project, a client's card on it and a client's own page are built from the same ones.

import { html, nothing, type ReactiveController, type ReactiveControllerHost } from "lit";

export const CARD = "min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-inset ring-line";
export const CARD_TITLE = "bg-hover/60 px-4 py-3 text-sm font-semibold text-ink";
/** The <dl> around metaRow()s. */
export const META = "grid grid-cols-[5rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2";
/** A card's add button and a row's icon button, as in Circles. */
export const ADD = "inline-flex items-center gap-1.5 h-8 px-2 rounded-md text-xs font-medium text-accent hover:bg-accent/10 whitespace-nowrap shrink-0";
export const ICON = "grid place-items-center w-8 h-8 rounded-md text-muted hover:text-ink hover:bg-hover shrink-0";

export const metaRow = (label: string, value: unknown) => html`<dt class="text-xs text-muted">${label}</dt><dd class="min-w-0">${value}</dd>`;

export const errorLine = (error: string) => (error ? html`<p role="alert" class="px-4 py-2 text-sm text-nsc-red">${error}</p>` : nothing);

export interface EditOptions {
  /** The text's own classes. */
  display: string;
  /** What an empty one says. */
  placeholder?: string;
  /** The address the text holds, opened by a ↗ after it. */
  link?: string | null;
  truncate?: boolean;
  /** What it is, where no label stands beside it. */
  label?: string;
  /** The most characters it takes. */
  max?: number;
}

/** Text he edits where it stands: it reads as plain text, a click makes it a field with the cursor in it, Enter or
 *  leaving the field saves, and Escape puts it back. One field at a time on a view. */
export class EditInPlace implements ReactiveController {
  /** The field that's open, by its key. */
  field: string | null = null;

  constructor(private host: ReactiveControllerHost & HTMLElement) { host.addController(this); }

  open(field: string | null): void {
    this.field = field;
    this.host.requestUpdate();
  }

  hostUpdated(): void {
    if (!this.field) return;
    const el = this.host.querySelector<HTMLInputElement>("[data-editing]");
    if (el && document.activeElement !== el) { el.focus(); el.select(); }
  }

  text(key: string, value: string | null, o: EditOptions, save: (v: string) => void) {
    if (this.field === key) {
      return html`<input data-editing type="text" aria-label=${o.label ?? nothing} maxlength=${o.max ?? nothing}
        class="w-full px-1.5 py-0.5 text-sm bg-surface border border-ink/50 rounded focus:outline-none"
        .value=${value ?? ""}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          else if (e.key === "Escape") { e.stopPropagation(); this.open(null); }
        }}
        @blur=${(e: Event) => {
          if (this.field !== key) return; // Escape closed it: a field that goes away loses the cursor too
          this.open(null);
          const v = (e.target as HTMLInputElement).value.trim();
          if (v !== (value ?? "")) save(v);
        }} />`;
    }
    const title = o.truncate !== false && value ? value : o.label;
    return html`
      <span class="flex min-w-0 items-start gap-1">
        <button type="button" class="group/e flex min-w-0 flex-1 items-start gap-1.5 rounded px-1 py-0.5 text-left hover:bg-hover ${o.display}"
          title=${title ?? nothing} @click=${() => this.open(key)}>
          <span class="min-w-0 ${o.truncate === false ? "wrap-break-word" : "truncate"} ${value ? "" : "text-muted font-normal"}">${value || o.placeholder || "Add"}</span>
          <span class="shrink-0 text-[11px] text-muted opacity-0 group-hover/e:opacity-100 group-focus-visible/e:opacity-100" aria-hidden="true">✎</span>
        </button>
        ${o.link
          ? html`<a href=${o.link} target="_blank" rel="noopener" class="shrink-0 px-1 text-sm text-link" aria-label="Open repository">↗</a>`
          : nothing}
      </span>`;
  }
}
