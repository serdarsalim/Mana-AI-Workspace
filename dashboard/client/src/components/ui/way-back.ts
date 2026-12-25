// The way back at the top of a page, "← Projects". A page opened from another pane shows the way back to that very page:
// a profile in Circles opened from a project says "← <the project>". Where he came from is kept in the browser's history
// entry, as Settings does, so a reload and Back keep it, and the same profile opened inside Circles has none.

import { html } from "lit";

export interface CameFrom { href: string; label: string }

/** Follows a link to another pane's page, which then leads back to the page he's on, under `label`. */
export function openFromHere(href: string, label: string): void {
  const from: CameFrom = { href: location.hash, label };
  location.hash = href; // the shell opens the pane once this has run
  history.replaceState({ from }, "");
}

/** Where the page he's on was opened from, if that was another pane. */
export function cameFrom(): CameFrom | null {
  return (history.state as { from?: CameFrom } | null)?.from ?? null;
}

export const wayBack = (label: string, go: () => void) => html`
  <button type="button" class="inline-flex min-h-9 min-w-0 items-center gap-2 rounded-md px-2 text-sm font-medium text-ink hover:bg-hover"
    @click=${go}><span aria-hidden="true">←</span><span class="truncate" title=${label}>${label}</span></button>`;
