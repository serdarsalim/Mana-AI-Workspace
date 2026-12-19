// Settings › General › WhatsApp: the model and reasoning effort for everything Mana does in WhatsApp chats (sorting
// their messages, drafted answers, @mana answers, voice note summaries), the default for every chat that doesn't pick
// its own (WhatsApp › Settings › a chat › Model). Same dropdowns as the Chat row, Claude models only: the watcher runs
// the claude CLI. The cockpit keeps the pick in claude.json in the watcher's folder (GET and PATCH
// /api/whatsapp/claude), and the watcher reads it before each Claude call, so a change counts from the next one.
// Nothing picked yet reads as what runs today: WA_MODEL from the watcher's env file, at normal effort.
// Owner only, and never in public Mana: settings-general.ts shows the row while it doesn't know who's signed in (so
// the rows under it don't jump), and owner says when it may ask.
import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { get, patch } from "@/api/client";
import { CLAUDE_MODELS } from "@/lib/model-ids";
import type { WaClaude } from "@shared/lib/whatsapp-model";
import { modelEffortPickers, settingsRow } from "./model-effort";

interface Answer extends WaClaude { problem: string | null }

const DESC = "Model and reasoning effort for everything Mana does in WhatsApp chats.";
const UNREAD = "The saved choice didn't read, so this shows what runs now. Pick again to save a new one.";

@customElement("settings-whatsapp-claude")
export class SettingsWhatsappClaude extends TailwindElement {
  /** The owner is signed in: the row may ask the cockpit. */
  @property({ type: Boolean, attribute: false }) owner = false;
  @state() private c: WaClaude | null = null;
  @state() private message = "";
  @state() private busy = false;
  private asked = false;

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has("owner") && this.owner && !this.asked) {
      this.asked = true;
      void get<Answer>("/api/whatsapp/claude")
        .then((a) => { this.c = { model: a.model, effort: a.effort }; this.message = a.problem ? UNREAD : ""; })
        .catch((e) => { this.message = e instanceof Error ? e.message : "Couldn't read the WhatsApp model."; });
    }
  }

  private async save(change: Partial<WaClaude>): Promise<void> {
    const before = this.c;
    if (!before) return;
    this.c = { ...before, ...change };
    this.busy = true;
    this.message = "";
    try {
      const a = await patch<Answer>("/api/whatsapp/claude", change);
      this.c = { model: a.model, effort: a.effort };
    } catch (e) {
      this.c = before;
      this.message = e instanceof Error ? e.message : "Couldn't save.";
    } finally {
      this.busy = false;
    }
  }

  override render() {
    const c = this.c;
    // Until the answer comes, both dropdowns wait, empty: no model shown that might not be the one running.
    return settingsRow("WhatsApp", DESC, html`
      <div class="flex flex-col items-end gap-1.5">
        ${modelEffortPickers({
          modelLabel: "WhatsApp model",
          effortLabel: "WhatsApp reasoning effort",
          model: c?.model ?? "",
          effort: c?.effort ?? "",
          models: CLAUDE_MODELS,
          disabled: !c || this.busy,
          onModel: (v) => void this.save({ model: v }),
          onEffort: (v) => void this.save({ effort: v as WaClaude["effort"] }),
        })}
        ${this.message ? html`<div class="text-xs text-warn max-w-[340px] text-right" role="alert">${this.message}</div>` : nothing}
      </div>
    `);
  }
}

declare global {
  interface HTMLElementTagNameMap { "settings-whatsapp-claude": SettingsWhatsappClaude }
}
