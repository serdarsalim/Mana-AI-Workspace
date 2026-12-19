// The one "fold away the rest" toggle for the Goals card: "› 5 done" on
// Weekly, "› 8 hidden" on Parked, "› 3 archived" on OKRs. Same look, same
// behaviour everywhere, so change it here rather than at a call site.
//
// align "row" lines the chevron up with task/idea checkboxes (rows reserve a
// drag-handle column first); "goal" lines it up with the goal chevrons.

import { html } from "lit";

export interface FoldToggleOptions {
  open: boolean;
  label: string;
  onToggle: (e: Event) => void;
  controls?: string;
  align?: "row" | "goal";
}

export function foldToggle({ open, label, onToggle, controls, align = "row" }: FoldToggleOptions) {
  return html`<button
    type="button"
    class="fold-toggle mt-3 flex items-center gap-2 py-1 ${align === "row" ? "pl-4" : "pl-2"} pr-2 -mx-2 rounded text-xs text-muted hover:text-ink"
    aria-expanded=${open}
    aria-controls=${controls ?? ""}
    @click=${onToggle}
  >${align === "row"
      ? html`<span class="shrink-0 select-none opacity-0" style="font-size:14px;letter-spacing:-1px;" aria-hidden="true">⠿</span>`
      : ""}<sc-icon name=${open ? "lucide-chevron-down" : "lucide-chevron-right"} class="w-4 h-4"></sc-icon
    ><span>${label}</span></button>`;
}
