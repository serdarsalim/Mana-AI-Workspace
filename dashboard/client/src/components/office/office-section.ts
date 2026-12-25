// The Projects pane (right-pane mode "office", owner only): every project with
// where it stands, from the State block agents keep at the top of its note.
// <projects-list> is the page; tapping a project opens <project-detail> with
// its whole block, its handoffs and its catalog entry, and a client's name
// opens <client-detail>, their own page. The list stays mounted behind both so
// going back keeps its scroll. Live changes refresh the visible view, and the
// list catches up when the page closes.
//
// The address says what's open, #/app/office?project=<id> or ?client=<id>: a
// reload lands on it, Circles links to a client, and a profile opened from here
// leads back to the page it was opened from.
//
// Redone 2026-11-22 ("build it from the projects' State blocks"). It
// was a floor of app avatars lit by the inbox dispatcher, paused since June.

import { html, nothing } from "lit";
import { customElement, state, query } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { parseToolRoute, requestedId } from "@/lib/tool-routes";
import { StoreController } from "@/store/lit-binding";
import type { Client, ProjectSummary } from "@shared/lib/projects-types";
import { clientsStore, loadClients } from "./clients-store";
import "./projects-list";
import "./project-detail";
import "./client-detail";
import type { ProjectsList } from "./projects-list";
import type { ProjectDetailView } from "./project-detail";

/** The address is this pane's own (Projects answers to the inbox route too). */
const here = (): boolean => ["office", "inbox"].includes(parseToolRoute(location.hash)?.mode ?? "");

@customElement("office-section")
export class OfficeSection extends TailwindElement {
  @state() private open: ProjectSummary | null = null;
  @state() private clientId: number | null = null;
  @state() private projects?: ProjectSummary[] | null; // the list's; null when it couldn't read them
  private asked: number | null = null; // the project the address names, until the list has it
  private rereading = false; // the list is being read again from the server, for a project the saved copy doesn't have
  private finding = false; // the client the address names is still being looked for
  @query("projects-list") private list!: ProjectsList;
  @query("project-detail") private detail!: ProjectDetailView | null;

  constructor() {
    super();
    new StoreController(this, clientsStore);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("projects-live", this.onProjectsLive);
    window.addEventListener("hashchange", this.onHash);
    this.onHash();
    if (!this.finding) void loadClients();
  }

  override disconnectedCallback(): void {
    document.removeEventListener("projects-live", this.onProjectsLive);
    window.removeEventListener("hashchange", this.onHash);
    super.disconnectedCallback();
  }

  private get client(): Client | undefined {
    return clientsStore.getState().clients.find((c) => c.id === this.clientId);
  }

  // The project the address asked for, once the list is in. The list a pane opens on can be the copy saved before the
  // project was added (lib/api-cache.ts), so the server is asked once before giving up on it. A client who was just
  // removed, or an address that names nothing any more, gives the list.
  protected override willUpdate(): void {
    if (this.asked != null && this.projects) {
      const found = this.projects.find((p) => p.id === this.asked) ?? null;
      if (found || this.rereading || !this.list) this.show(found, null);
      else { this.rereading = true; this.projects = undefined; void this.list.reload(true); }
    }
    if (this.clientId != null && !this.client && !this.finding && clientsStore.getState().loaded) this.show(null, null);
  }

  /** Opens a project or a client, or with neither the list, and has the address say so. */
  private show(project: ProjectSummary | null, client: number | null): void {
    this.open = project;
    this.clientId = client;
    this.asked = null;
    this.rereading = false;
    if (!here()) return;
    const page = location.hash.replace(/\?.*$/, "");
    const hash = project?.id != null ? `${page}?project=${project.id}` : client != null ? `${page}?client=${client}` : page;
    if (hash !== location.hash) history.replaceState(history.state, "", hash);
  }

  // Opens what the address says. The clients at hand can be from before this one was added, so the server is asked
  // before giving up on it.
  private onHash = (): void => {
    if (!here()) return;
    const leaving = this.open != null || this.clientId != null;
    this.open = null;
    this.asked = requestedId(location.hash, "project");
    this.rereading = false;
    this.clientId = requestedId(location.hash, "client");
    this.requestUpdate();
    if (this.clientId == null) { if (leaving && this.asked == null) this.reload(); return; }
    this.finding = true;
    void loadClients().then(() => (this.client ? undefined : loadClients(true))).then(() => { this.finding = false; this.requestUpdate(); });
  };

  private onProjectsLive = (): void => {
    if (this.detail) void this.detail.reloadState(true);
    else void this.list?.reload(true);
  };

  private reload(): void {
    void this.list?.reload(true);
    void loadClients(true);
  }

  private onClose(): void {
    this.show(null, null);
    this.reload();
  }

  override render() {
    const onProject = (e: CustomEvent<ProjectSummary>) => this.show(e.detail, null);
    const onClient = (e: CustomEvent<number>) => this.show(null, e.detail);
    const staleDays = this.list?.staleDays ?? 14;
    return html`
      <projects-list class="${this.open || this.clientId != null ? "hidden" : "flex"} flex-col h-full"
        @projects-read=${(e: CustomEvent<ProjectSummary[] | null>) => (this.projects = e.detail)}
        @open-project=${onProject} @open-client=${onClient}></projects-list>
      ${this.open
        ? html`<project-detail class="flex flex-col h-full" .project=${this.open} .staleDays=${staleDays}
            @open-client=${onClient} @close-project=${() => this.onClose()}></project-detail>`
        : nothing}
      ${this.clientId != null
        ? html`<client-detail class="flex flex-col h-full" .client=${this.client} .projects=${this.projects} .staleDays=${staleDays}
            @open-project=${onProject} @close-client=${() => this.onClose()} @reload=${() => this.reload()}></client-detail>`
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "office-section": OfficeSection;
  }
}
