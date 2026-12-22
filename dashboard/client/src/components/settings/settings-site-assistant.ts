// Settings › General: the AI assistant in the public website's visitor chat
// (public-site/convex/chatAgent.ts). On/off, model and a daily reply cap. It
// answers from public information only and goes quiet in a chat once the owner
// replies there. Owner only, and never in public Mana.
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { get, post } from "@/api/client";
import "@/components/ui/sc-toggle";

interface Assistant { autoReply: boolean; model: string; dailyCap: number; models: string[]; keySet: boolean }

const MODEL_LABELS: Record<string, string> = {
  "claude-haiku-5-5": "Haiku 5.5 (fast, cheapest)",
  "claude-sonnet-5-6": "Sonnet 5.6",
  "claude-opus-5-6": "Opus 5.6 (most capable)",
  // Offered until the website's backend is deployed with the list above.
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-opus-5-5": "Opus 5.5 (most capable)",
};
const FIELD = "bg-surface border border-line rounded px-3 py-1.5 text-sm text-ink focus:outline-none focus:border-accent";

@customElement("settings-site-assistant")
export class SettingsSiteAssistant extends TailwindElement {
  @state() private s: Assistant | null = null;
  @state() private message = "";
  @state() private busy = false;

  override connectedCallback(): void {
    super.connectedCallback();
    void get<Assistant>("/api/visitor-chat/assistant")
      .then((s) => { this.s = s; })
      .catch((e) => { this.message = e instanceof Error ? e.message : "Couldn't reach the website's chat."; });
  }

  private async save(change: Partial<Pick<Assistant, "autoReply" | "model" | "dailyCap">>): Promise<void> {
    if (!this.s) return;
    const next = { autoReply: this.s.autoReply, model: this.s.model, dailyCap: this.s.dailyCap, ...change };
    this.busy = true; this.message = "";
    try { this.s = await post<Assistant>("/api/visitor-chat/configure", next); }
    catch (e) { this.message = e instanceof Error ? e.message : "Couldn't save."; this.requestUpdate(); }
    finally { this.busy = false; }
  }

  private describe(): string {
    const s = this.s;
    if (!s) return this.message || "Checking…";
    if (!s.keySet) return "Needs an Anthropic API key on the website's backend before it can answer.";
    return s.autoReply
      ? "Answers visitors on your website right away, from public information only, labelled as your AI assistant. It goes quiet in a chat once you reply there."
      : "Off: visitors wait for your reply. Turn it on to have your AI assistant answer them right away from public information.";
  }

  override render() {
    const s = this.s;
    return html`
      <div class="set-row py-5 border-b border-line">
        <div class="flex items-start justify-between gap-6">
          <div class="flex-1">
            <div class="font-semibold text-ink">Website chat assistant</div>
            <div class="text-sm text-muted mt-0.5">${this.describe()}</div>
            ${s && this.message ? html`<div class="text-sm text-warn mt-1" role="alert">${this.message}</div>` : nothing}
          </div>
          <div class="shrink-0 flex items-center">
            <sc-toggle aria-label="Website chat assistant" .checked=${!!s?.autoReply} ?disabled=${!s || this.busy}
              @sc-change=${(e: CustomEvent<{ checked: boolean }>) => void this.save({ autoReply: e.detail.checked })}></sc-toggle>
          </div>
        </div>
        ${s?.autoReply ? html`
          <div class="mt-3 flex flex-wrap items-center justify-end gap-2 text-sm text-muted">
            <select aria-label="Assistant model" class="${FIELD} min-w-[200px]" ?disabled=${this.busy}
              @change=${(e: Event) => void this.save({ model: (e.target as HTMLSelectElement).value })}>
              ${s.models.map((m) => html`<option value=${m} ?selected=${m === s.model}>${MODEL_LABELS[m] ?? m}</option>`)}
            </select>
            <label class="inline-flex items-center gap-2">Up to
              <input type="number" min="0" max="1000" step="1" aria-label="Replies per day" class="${FIELD} w-20" .value=${String(s.dailyCap)} ?disabled=${this.busy}
                @change=${(e: Event) => { const n = Math.round(Number((e.target as HTMLInputElement).value)); if (Number.isFinite(n)) void this.save({ dailyCap: Math.min(1000, Math.max(0, n)) }); }} />
              replies a day</label>
          </div>` : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap { "settings-site-assistant": SettingsSiteAssistant }
}
