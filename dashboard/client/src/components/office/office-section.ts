// The Projects pane (right-pane mode "office", owner only): every project with
// where it stands, from the State block agents keep at the top of its note.
// <projects-list> is the page; tapping a project opens <project-detail> with
// its whole block, its handoffs and its catalog entry. The list stays mounted
// behind the detail so going back keeps its scroll. Live changes refresh the
// visible view, and the list catches up when the detail closes.
//
// Redone 2026-11-22 ("build it from the projects' State blocks"). It
// was a floor of app avatars lit by the inbox dispatcher, paused since June.

import { html, nothing } from "lit";
import { customElement, state, query } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import type { ProjectSummary } from "@shared/lib/projects-types";
import "./projects-list";
import "./project-detail";
import type { ProjectsList } from "./projects-list";
import type { ProjectDetailView } from "./project-detail";

@customElement("office-section")
export class OfficeSection extends TailwindElement {
  @state() private open: ProjectSummary | null = null;
  @query("projects-list") private list!: ProjectsList;
  @query("project-detail") private detail!: ProjectDetailView | null;

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("projects-live", this.onProjectsLive);
  }

  override disconnectedCallback(): void {
    document.removeEventListener("projects-live", this.onProjectsLive);
    super.disconnectedCallback();
  }

  private onProjectsLive = (): void => {
    if (this.detail) void this.detail.reloadState(true);
    else void this.list?.reload(true);
  };

  private onClose(): void {
    this.open = null;
    void this.list?.reload(true);
  }

  override render() {
    return html`
      <projects-list class="${this.open ? "hidden" : "flex"} flex-col h-full"
        @open-project=${(e: CustomEvent<ProjectSummary>) => (this.open = e.detail)}></projects-list>
      ${this.open
        ? html`<project-detail class="flex flex-col h-full" .project=${this.open} .staleDays=${this.list?.staleDays ?? 14}
            @close-project=${() => this.onClose()}></project-detail>`
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "office-section": OfficeSection;
  }
}
