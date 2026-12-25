// A project as one row: its logo, its name, how much is blocked and how old its State is. The Projects list and a
// client's page (client-detail.ts) show the same row.

import { html, nothing } from "lit";
import type { ProjectSummary } from "@shared/lib/projects-types";
import { blockedCount } from "./client-model";
import { blockAge, staleBlock } from "./project-age";

export const STATUS_TAG: Record<string, string> = { idea: "Idea", paused: "Paused", shipped: "Shipped", archived: "Archived" };

export function projectLogo(p: ProjectSummary, size: string) {
  if (p.icon) return html`<img src=${p.icon} alt="" loading="lazy" class="${size} rounded-md object-contain bg-surface border border-line shrink-0" />`;
  return html`<span class="${size} rounded-md grid place-items-center bg-ink/10 text-ink text-sm font-semibold shrink-0">${p.name.charAt(0).toUpperCase()}</span>`;
}

export function statusTag(p: ProjectSummary) {
  const tag = p.status ? STATUS_TAG[p.status] : null;
  return tag ? html`<span class="shrink-0 px-1.5 rounded border border-line text-[10px] text-muted">${tag}</span>` : nothing;
}

/** `under` is the line below the name, `beside` what stands before the blocked count, `pad` the room at both ends. */
export function projectRow(p: ProjectSummary, staleDays: number, open: () => void, o: { under?: string | null; beside?: unknown; pad?: string } = {}) {
  const s = p.state;
  const stale = !!s && p.status !== "archived" && staleBlock(s.updated, staleDays);
  const blocked = blockedCount(p);
  return html`
    <li data-row-key=${p.id != null ? `office:${p.id}` : p.key}>
      <button type="button" class="w-full flex items-center gap-3 ${o.pad ?? "px-3"} py-2.5 text-left hover:bg-hover transition-colors" @click=${open}>
        ${projectLogo(p, "w-7 h-7")}
        <span class="flex-1 min-w-0">
          <span class="flex items-center gap-1.5">
            <span class="text-sm font-medium text-ink truncate">${p.name}</span>
            ${statusTag(p)}
          </span>
          ${o.under ? html`<span class="block text-xs text-muted truncate">${o.under}</span>` : nothing}
        </span>
        ${o.beside ?? nothing}
        ${blocked
          ? html`<span class="shrink-0 text-xs font-medium text-red-500 tabular-nums" title=${s!.blockers.map((b) => b.text).join("\n")}>${blocked} blocked</span>`
          : nothing}
        ${s ? html`<span class="shrink-0 w-24 text-right text-[11px] ${stale ? "text-warn" : "text-muted"}"
          title=${stale ? "Out of date: check before relying on it" : s.by ? `Updated by ${s.by}` : ""}>${blockAge(s.updated)}</span>` : nothing}
      </button>
    </li>`;
}
