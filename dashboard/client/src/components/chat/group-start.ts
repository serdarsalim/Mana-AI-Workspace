// On an empty new chat: who's in it. Mana, or a group of Opus and a GPT model that answer the same message
// (lib/group-chat.ts on the server). Whether the group knows him is settled here, before the first message.

import { html, nothing } from "lit";
import { customElement } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import { aiProviders, onAiProvidersChange } from "@/lib/ai-providers";
import { groupMembers, groupProblem, groupSettings, memberName, GROUP_GPTS } from "@shared/lib/group-chat";
import type { GroupSettings } from "@shared/types";
import "@/components/ui/sc-toggle";

@customElement("group-start")
export class GroupStart extends TailwindElement {
  private unsub: Array<() => void> = [];

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsub = [bindStore(this, manaStore, (s) => s.freshGroup), onAiProvidersChange(() => this.requestUpdate())];
  }
  override disconnectedCallback(): void {
    super.disconnectedCallback();
    for (const off of this.unsub) off();
  }

  private pick(group: GroupSettings | null): void {
    manaStore.getState().setFreshGroup(group);
    document.querySelector<HTMLTextAreaElement>("chat-composer textarea")?.focus();
  }

  override render() {
    const fresh = groupSettings({})!;
    if (groupProblem(fresh, aiProviders())) return nothing;
    const group = manaStore.getState().freshGroup;
    const option = (on: boolean, label: string, go: () => void) => html`<button type="button" aria-pressed=${on ? "true" : "false"}
      class="group-start-option ${on ? "is-on" : ""}" @click=${go}>${label}</button>`;
    return html`<section class="group-start" aria-label="Who's in this chat">
      <div class="group-start-row" role="group" aria-label="Who's in this chat">
        ${option(!group, "Mana", () => this.pick(null))}
        ${option(!!group, groupMembers(group ?? fresh).map((m) => m.name).join(" and "), () => { if (!group) this.pick(fresh); })}
      </div>
      ${group ? html`
        <p class="group-start-note">You write once and both answer. From then on each reads what the other said. Start with a name, like “Opus, …”, to ask one of them.</p>
        <div class="group-start-set">
          <span>OpenAI's model</span>
          <div class="group-start-row" role="group" aria-label="OpenAI's model">
            ${GROUP_GPTS.map((gpt) => option(group.gpt === gpt, memberName(gpt), () => this.pick({ ...group, gpt })))}
          </div>
        </div>
        <div class="group-start-set">
          <span>They know you<small>${group.knows ? "Your profile and what Mana remembers" : "Only what you write here, and nothing is remembered"}</small></span>
          <sc-toggle label="They know you" .checked=${group.knows}
            @sc-change=${(e: CustomEvent<{ checked: boolean }>) => this.pick({ ...group, knows: e.detail.checked })}></sc-toggle>
        </div>` : nothing}
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "group-start": GroupStart;
  }
}
