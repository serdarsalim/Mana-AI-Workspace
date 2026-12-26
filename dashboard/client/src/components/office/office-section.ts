// The Projects pane (right-pane mode "office", owner only): every project with where it stands, from the State block
// agents keep at the top of its note. <projects-list> is the list; a project opens <project-detail> with its whole block,
// its handoffs and its catalog entry, and a client opens <client-detail>, their own page.
//
// With room for both, the list is a column on the left and something is always open beside it: what the address names,
// else what was open last. In a narrow window and on a phone it's one at a time, the list first, and a page has a way
// back to it. The list stays mounted either way, so it keeps its scroll and its search.
//
// The address says what's open, #/app/office?project=<id> or ?client=<id>: a reload lands on it, Circles links to a
// client, and a profile opened from here leads back to the page it was opened from.

import { html, nothing } from "lit";
import { customElement, state, query } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { TailwindElement } from "@/base/tailwind-element";
import { parseToolRoute, requestedId } from "@/lib/tool-routes";
import { StoreController } from "@/store/lit-binding";
import type { Client, ProjectSummary } from "@shared/lib/projects-types";
import { clientsStore, loadClients } from "./clients-store";
import { firstProject } from "./list-model";
import { clientKey, type ProjectsList } from "./projects-list";
import "./projects-list";
import "./project-detail";
import "./client-detail";
import { hasCatalog, readCatalog, type ProjectDetailView } from "./project-detail";
import { pageHash } from "@/lib/desktop";
import { onScreenName, sayOnScreen } from "@/store/on-screen";

/** The least room for the list's column (16rem) and a page beside it. */
const BESIDE_MIN = 720;
/** What was open last, on this device: a project's key or clientKey(). */
const LAST_KEY = "mana.projects.last";

/** The address is this pane's own (Projects answers to the inbox route too). */
const here = (): boolean => ["office", "inbox"].includes(parseToolRoute(location.hash)?.mode ?? "");

@customElement("office-section")
export class OfficeSection extends TailwindElement {
  @state() private open: ProjectSummary | null = null;
  @state() private clientId: number | null = null;
  @state() private projects?: ProjectSummary[] | null; // the list's; null when it couldn't read them
  @state() private beside = false;
  @state() private catalogIn = hasCatalog(); // the catalog was read, or couldn't be
  private asked: number | null = null; // the project the address names, until the list has it
  private rereading = false; // the list is being read again from the server, for a project the saved copy doesn't have
  private finding = false; // the client the address names is still being looked for
  private resize?: ResizeObserver;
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
    this.fit(this.clientWidth);
    this.resize = new ResizeObserver(() => this.fit(this.clientWidth));
    this.resize.observe(this);
    this.read(pageHash(this));
    if (!this.finding) void loadClients();
    void readCatalog().then(() => { this.catalogIn = true; });
  }

  override disconnectedCallback(): void {
    this.resize?.disconnect();
    document.removeEventListener("projects-live", this.onProjectsLive);
    window.removeEventListener("hashchange", this.onHash);
    super.disconnectedCallback();
  }

  /** A minimized window has no width: it keeps the look it had. */
  private fit(width: number): void {
    if (width) this.beside = width >= BESIDE_MIN;
  }

  private get client(): Client | undefined {
    return clientsStore.getState().clients.find((c) => c.id === this.clientId);
  }

  protected override updated(): void {
    sayOnScreen("office", this.open ? `Projects: the ${onScreenName(this.open.name)} project`
      : this.client ? `Projects: the client ${onScreenName(this.client.name)}` : "Projects: the list");
  }

  // The project the address asked for, once the list is in. The list a pane opens on can be the copy saved before the
  // project was added (lib/api-cache.ts), so the server is asked once before giving up on it. A client who was just
  // removed, or an address that names nothing any more, gives the list, or what was open before it beside the list.
  protected override willUpdate(): void {
    if (this.asked != null && this.projects) {
      const found = this.projects.find((p) => p.id === this.asked) ?? null;
      if (found || this.rereading || !this.list) this.show(found, null);
      else { this.rereading = true; this.projects = undefined; void this.list.reload(true); }
    }
    if (this.clientId != null && !this.client && !this.finding && clientsStore.getState().loaded) this.show(null, null);
    if (this.beside && !this.open && this.clientId == null && this.asked == null) this.openLast();
  }

  private openLast(): void {
    const { clients, loaded, failed } = clientsStore.getState();
    if (!this.projects || !(loaded || failed)) return;
    let last: string | null = null;
    try { last = localStorage.getItem(LAST_KEY); } catch { /* storage blocked */ }
    const client = clients.find((c) => clientKey(c.id) === last);
    const project = client ? null : this.projects.find((p) => p.key === last) ?? firstProject(this.projects);
    if (client || project) this.show(project, client?.id ?? null);
  }

  /** What the layout of a project's page hangs on is in, or couldn't be read: its client (a card beside the work, a line
   *  in the header) and its catalog entry (the header's buttons). Drawn before that, it would move as they came in. */
  private get ready(): boolean {
    const { loaded, failed } = clientsStore.getState();
    return this.catalogIn && (loaded || failed);
  }

  private get selected(): string | null {
    return this.open?.key ?? (this.clientId != null ? clientKey(this.clientId) : null);
  }

  /** Opens a project or a client, or with neither the list, and has the address say so. */
  private show(project: ProjectSummary | null, client: number | null): void {
    this.open = project;
    this.clientId = client;
    this.asked = null;
    this.rereading = false;
    if (this.selected) try { localStorage.setItem(LAST_KEY, this.selected); } catch { /* storage blocked */ }
    if (!here()) return;
    const page = location.hash.replace(/\?.*$/, "");
    const hash = project?.id != null ? `${page}?project=${project.id}` : client != null ? `${page}?client=${client}` : page;
    if (hash !== location.hash) history.replaceState(history.state, "", hash);
  }

  // Opens what the address says. The clients at hand can be from before this one was added, so the server is asked
  // before giving up on it.
  private onHash = (): void => { if (here()) this.read(location.hash); };
  private read(hash: string): void {
    const leaving = this.open != null || this.clientId != null;
    this.open = null;
    this.asked = requestedId(hash, "project");
    this.rereading = false;
    this.clientId = requestedId(hash, "client");
    this.requestUpdate();
    if (this.clientId == null) { if (leaving && this.asked == null) this.reload(); return; }
    this.finding = true;
    void loadClients().then(() => (this.client ? undefined : loadClients(true))).then(() => { this.finding = false; this.requestUpdate(); });
  }

  /** The list was read: the open project's row can say something newer than what it was opened with. */
  private onRead(projects: ProjectSummary[] | null): void {
    this.projects = projects;
    this.open = projects?.find((p) => p.key === this.open?.key) ?? this.open;
  }

  private onProjectsLive = (): void => {
    if (this.detail) void this.detail.reloadState(true);
    if (this.beside || !this.detail) void this.list?.reload(true);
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
    const { beside, open, clientId } = this;
    const page = open != null || clientId != null;
    // One place for whatever is open: the last one is gone before the next measures how wide it is, which decides its columns.
    return html`
      <div class="flex min-h-0 flex-1">
        <projects-list class="${beside ? "flex w-64 shrink-0 border-r border-line" : page ? "hidden" : "flex min-w-0 flex-1"} h-full flex-col bg-surface"
          .beside=${beside} .selected=${this.selected}
          @projects-read=${(e: CustomEvent<ProjectSummary[] | null>) => this.onRead(e.detail)}
          @open-project=${onProject} @open-client=${onClient}></projects-list>
        ${open && this.ready
          ? keyed(open.key, html`<project-detail class="flex h-full min-w-0 flex-1 flex-col" .project=${open} .staleDays=${staleDays} .alone=${!beside}
              @open-client=${onClient} @close-project=${() => this.onClose()} @project-saved=${() => void this.list.reload(true)}></project-detail>`)
          : clientId != null
          ? keyed(clientId, html`<client-detail class="flex h-full min-w-0 flex-1 flex-col" .client=${this.client} .projects=${this.projects} .staleDays=${staleDays} .alone=${!beside}
              @open-project=${onProject} @close-client=${() => this.onClose()} @reload=${() => this.reload()}></client-detail>`)
          : beside || page ? html`<div class="flex-1 bg-bg"></div>` : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "office-section": OfficeSection;
  }
}
