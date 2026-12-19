// Read-only list of goal_events rendered inside the goal modal's history
// field. Fetched on-open by the modal and passed in as a prop; we don't fetch
// here to keep this component dumb and SSR-friendly.

import { html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import type { GoalEventRow } from "@shared/types";

@customElement("goal-history-popover")
export class GoalHistoryPopoverEl extends TailwindElement {
  @property({ attribute: false }) events: GoalEventRow[] = [];

  private fmt(ts: number): string {
    return new Date(ts * 1000).toLocaleDateString("en-CA");
  }

  override render() {
    if (!this.events.length) {
      return html`<div class="text-xs text-muted italic">
        (no events yet)
      </div>`;
    }
    return html`
      <ul class="gm-history flex flex-col gap-1 text-xs">
        ${this.events.map(
          (ev) => html`
            <li class="grid grid-cols-[auto_auto_1fr] gap-2 items-baseline">
              <time class="text-muted">${this.fmt(ev.changed_at)}</time>
              <span class="ev font-medium">${ev.event}</span>
              <span class="text-muted">
                ${ev.from_value || ev.to_value
                  ? html`${ev.from_value || ""} → ${ev.to_value || ""}`
                  : nothing}
              </span>
            </li>
          `,
        )}
      </ul>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "goal-history-popover": GoalHistoryPopoverEl;
  }
}
