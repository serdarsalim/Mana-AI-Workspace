// A project as one row. projectRow is the wide one, for the Projects list on its own and a client's page
// (client-detail.ts); projectItem is the one-line row of the list that stands beside the open page.

import { html, nothing } from "lit";
import type { ProjectSummary } from "@shared/lib/projects-types";
import { blockedCount } from "./client-model";
import { blockAge, staleBlock } from "./project-age";

export const STATUS_TAG: Record<string, string> = { idea: "Idea", paused: "Paused", shipped: "Shipped", archived: "Archived" };

export function projectLogo(p: ProjectSummary, size: string) {
  if (p.icon) return html`<img src=${p.icon} alt="" loading="lazy" class="${size} rounded-md object-contain bg-surface border border-line shrink-0" />`;
  return html`<span class="${size} rounded-md grid place-items-center bg-ink/10 text-ink text-xs font-semibold shrink-0" aria-hidden="true">${p.name.charAt(0).toUpperCase()}</span>`;
}

function statusTag(p: ProjectSummary) {
  const tag = p.status ? STATUS_TAG[p.status] : null;
  return tag ? html`<span class="shrink-0 text-[11px] text-muted">${tag}</span>` : nothing;
}

/** What waits on a project: a dot for handoffs its next agent session picks up, and how much is blocked. */
function marks(p: ProjectSummary) {
  const blocked = blockedCount(p);
  const unread = p.unread ? `${p.unread} unread handoff${p.unread === 1 ? "" : "s"}` : "";
  return html`
    ${unread ? html`<span role="img" class="size-1.5 shrink-0 rounded-full bg-accent" aria-label=${unread} title=${unread}></span>` : nothing}
    ${blocked ? html`<span class="shrink-0 text-xs font-medium text-nsc-red tabular-nums" title=${p.state!.blockers.map((b) => b.text).join("\n")}>${blocked}<span class="sr-only @md:not-sr-only"> blocked</span></span>` : nothing}`;
}

const rowKey = (p: ProjectSummary): string => (p.id != null ? `office:${p.id}` : p.key);

/** `under` is the line below the name, `pad` the room at both ends. */
export function projectRow(p: ProjectSummary, staleDays: number, open: () => void, o: { under?: string | null; pad?: string } = {}) {
  const s = p.state;
  const stale = !!s && p.status !== "archived" && staleBlock(s.updated, staleDays);
  return html`
    <li data-row-key=${rowKey(p)}>
      <button type="button" class="w-full flex items-center gap-3 ${o.pad ?? "px-3"} py-2.5 text-left hover:bg-hover transition-colors duration-[120ms]" @click=${open}>
        ${projectLogo(p, "w-7 h-7")}
        <span class="flex-1 min-w-0">
          <span class="flex items-baseline gap-1.5">
            <span class="text-sm font-medium text-ink truncate">${p.name}</span>
            ${statusTag(p)}
          </span>
          ${o.under ? html`<span class="block text-xs text-muted truncate">${o.under}</span>` : nothing}
        </span>
        ${marks(p)}
        ${s ? html`<span class="shrink-0 @md:w-24 text-right text-[11px] ${stale ? "text-warn" : "text-muted"}"
          title=${stale ? "Out of date: check before relying on it" : s.by ? `Updated by ${s.by}` : ""}>${blockAge(s.updated)}</span>` : nothing}
      </button>
    </li>`;
}

/** The look of a row in the list beside the open page: `on` is the page that's open. */
export const itemClass = (on: boolean): string =>
  `w-full h-8 flex items-center gap-2 px-2 rounded-lg text-left text-sm text-ink -outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent transition-colors duration-[120ms] ${on ? "bg-accent-soft" : "hover:bg-hover"}`;

export function projectItem(p: ProjectSummary, on: boolean, open: () => void) {
  return html`
    <li data-row-key=${rowKey(p)}>
      <button type="button" class=${itemClass(on)} aria-current=${on ? "true" : nothing} @click=${open}>
        ${projectLogo(p, "w-5 h-5")}
        <span class="flex-1 min-w-0 flex items-baseline gap-1.5"><span class="truncate">${p.name}</span>${statusTag(p)}</span>
        ${marks(p)}
      </button>
    </li>`;
}
