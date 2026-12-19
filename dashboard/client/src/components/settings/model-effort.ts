// Settings › General's model and reasoning effort pickers, and the row they sit in: the Chat row's (the chat panel)
// and the WhatsApp row's (settings-whatsapp-claude.ts, everything Mana does in WhatsApp chats). One markup, so the
// two rows look and read the same.
import { html, nothing, type TemplateResult } from "lit";
import { COMPANION_EFFORTS, type ChatModel, type CompanionEffort } from "@/lib/model-ids";
import { availableChatModels } from "@/lib/ai-providers";

export const EFFORT_LABELS: Record<CompanionEffort, string> = { normal: "Normal (default)", low: "Low", medium: "Medium", high: "High" };

const SELECT = "bg-surface border border-line rounded px-3 py-1.5 text-sm text-ink focus:outline-none focus:border-accent";

// Dropdown rows: the list (by default the chat models this Mana's AI accounts can run), with its hint folded into the
// label. If the stored id isn't in the list (set by hand, or newer than this build) it gets its own row so the picker
// shows the truth instead of checking a neighbour.
export function modelOptions(current: string, models: readonly ChatModel[] = availableChatModels()): Array<{ id: string; label: string }> {
  const rows = models.map((m) => ({ id: m.id, label: m.note ? `${m.label} (${m.note})` : m.label }));
  if (!rows.some((r) => r.id === current)) rows.push({ id: current, label: current });
  return rows;
}

/** The two dropdowns, model then effort. labels: what each is for, read out by screen readers. An empty model or effort
 *  shows an empty dropdown: one still loading. */
export function modelEffortPickers(o: {
  modelLabel: string;
  effortLabel: string;
  model: string;
  effort: CompanionEffort | "";
  models?: readonly ChatModel[];
  disabled?: boolean;
  onModel: (id: string) => void;
  onEffort: (effort: string) => void;
}) {
  return html`
    <div class="flex flex-wrap items-center justify-end gap-2">
      <select
        aria-label=${o.modelLabel}
        class="${SELECT} min-w-[180px]"
        .value=${o.model}
        ?disabled=${!!o.disabled}
        @change=${(e: Event) => o.onModel((e.target as HTMLSelectElement).value)}
      >
        ${modelOptions(o.model, o.models).map(
          (m) => html`<option value=${m.id} ?selected=${m.id === o.model}>${m.label}</option>`,
        )}
      </select>
      <select
        aria-label=${o.effortLabel}
        class="${SELECT} min-w-[140px]"
        .value=${o.effort}
        ?disabled=${!!o.disabled}
        @change=${(e: Event) => o.onEffort((e.target as HTMLSelectElement).value)}
      >
        ${o.effort ? nothing : html`<option value="" selected></option>`}
        ${COMPANION_EFFORTS.map(
          (level) => html`<option value=${level} ?selected=${level === o.effort}>${EFFORT_LABELS[level]}</option>`,
        )}
      </select>
    </div>
  `;
}

/** One row of Settings › General: its title and what it does on the left, its control on the right. */
export function settingsRow(title: string, desc: string, control: TemplateResult | typeof nothing) {
  return html`
    <div class="set-row flex items-start justify-between gap-6 py-5 border-b border-line">
      <div class="flex-1">
        <div class="font-semibold text-ink">${title}</div>
        <div class="text-sm text-muted mt-0.5">${desc}</div>
      </div>
      <div class="shrink-0 flex items-center">${control}</div>
    </div>
  `;
}
