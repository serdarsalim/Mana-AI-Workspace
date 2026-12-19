// Companion workspace — currently the Notes surface. Canvas remains dormant in
// the codebase and can be restored without changing the persisted pane route.

import { html } from "lit";
import { customElement } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import "./companion-notes";

@customElement("companion-workspace")
export class CompanionWorkspace extends TailwindElement {
  override render() {
    return html`<companion-notes class="flex flex-col flex-1 min-h-0"></companion-notes>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "companion-workspace": CompanionWorkspace;
  }
}
