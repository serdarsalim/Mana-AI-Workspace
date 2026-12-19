// Settings → Notifications. One toggle per group the server lists in
// NOTIFICATION_GROUPS (dashboard/src/lib/notifications.ts); a group can cover
// several kinds. Alerts that something broke have no toggle and always show.

import { html } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { api } from "@/api/client";
import "@/components/ui/sc-toggle";

@customElement("settings-notifications")
export class SettingsNotifications extends TailwindElement {
  @state() private groups: Array<{ kind: string; label: string; description: string; enabled: boolean }> = [];

  override connectedCallback(): void {
    super.connectedCallback();
    void api.notifications.kinds().then((r) => { this.groups = r.kinds; }).catch(() => undefined);
  }

  private async toggle(kind: string, enabled: boolean): Promise<void> {
    this.groups = this.groups.map((g) => (g.kind === kind ? { ...g, enabled } : g));
    await api.notifications.mute(kind, enabled).catch(() => undefined);
  }

  override render() {
    return html`
      <div class="max-w-3xl">
        ${this.groups.map(
          (g) => html`
            <div class="set-row flex items-start justify-between gap-6 py-5 border-b border-line">
              <div class="flex-1">
                <div class="font-semibold text-ink">${g.label}</div>
                <div class="text-sm text-muted mt-0.5">${g.description}</div>
              </div>
              <div class="shrink-0 flex items-center">
                <sc-toggle
                  .checked=${g.enabled}
                  @sc-change=${(e: CustomEvent<{ checked: boolean }>) => void this.toggle(g.kind, e.detail.checked)}
                ></sc-toggle>
              </div>
            </div>
          `,
        )}
        <p class="text-sm text-muted pt-5">Alerts that something in Mana broke always show.</p>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "settings-notifications": SettingsNotifications;
  }
}
