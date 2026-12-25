// The Projects list (cockpit pane "office"): every project with where it stands, read from the State block agents keep at
// the top of its note (/api/projects, server lib/projects.ts). What's blocked comes first, then what moved this week,
// then the rest, then the clients; projects with no block yet fold away at the bottom, and archived ones only a search
// finds (list-model.ts). It has two looks, and office-section.ts picks: beside the open page it's a column of one-line
// rows, and on its own (a phone, a narrow window) each row also has the project's goal and age.
//
// Keys: ↓ and ↑ go through the rows, from the search field too, and beside the page they open as they go. Enter in the
// search opens the first row, Escape empties it.

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { TailwindElement } from "@/base/tailwind-element";
import { hearsKeys } from "@/lib/desktop";
import { StoreController } from "@/store/lit-binding";
import type { Client, ProjectSummary, ProjectsResponse } from "@shared/lib/projects-types";
import { clientLink } from "./client-parts";
import { clientsStore } from "./clients-store";
import { findClients, findProjects, groupProjects } from "./list-model";
import { itemClass, projectItem, projectRow } from "./project-row";

/** Held down, an arrow key passes rows faster than they can open: only the one it stops on does. */
const OPEN_AFTER_MS = 120;

/** What's open beside the list, as `selected` names it. */
export const clientKey = (id: number): string => `client:${id}`;

@customElement("projects-list")
export class ProjectsList extends TailwindElement {
  /** The open page stands beside it. */
  @property({ type: Boolean }) beside = false;
  /** What's open: a project's key, or clientKey(). */
  @property() selected: string | null = null;
  @state() private data: ProjectsResponse | null = null;
  @state() private failed = false;
  @state() private quietOpen = false;
  @state() private search = "";
  private loadVersion = 0;
  private opening?: ReturnType<typeof setTimeout>;
  private greeted = false; // the cursor was put in the search once
  private shown: string | null = null; // the open row that was last brought into view
  private unfoldedFor: string | null = null; // the open project the folded group was last looked through for

  constructor() {
    super();
    new StoreController(this, clientsStore);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    void this.reload();
  }

  override disconnectedCallback(): void {
    clearTimeout(this.opening);
    super.disconnectedCallback();
  }

  /** Older than this many days, a block is out of date (the MCP's rule, sent by the server). */
  get staleDays(): number {
    return this.data?.staleDays ?? 14;
  }

  /** A live refresh must bypass the pane's opening snapshot. */
  async reload(fresh = false): Promise<void> {
    const version = ++this.loadVersion;
    try {
      const r = await fetch("/api/projects", fresh ? { cache: "no-cache" } : undefined);
      if (!r.ok) throw new Error(String(r.status));
      const data = (await r.json()) as ProjectsResponse;
      if (version !== this.loadVersion) return;
      this.data = data;
      this.failed = false;
    } catch {
      if (version !== this.loadVersion) return;
      this.failed = !this.data;
    }
    // The open page and a client's page show projects from here (office-section.ts). Null: they couldn't be read.
    this.dispatchEvent(new CustomEvent<ProjectSummary[] | null>("projects-read", { detail: this.data?.projects ?? null }));
  }

  private open(p: ProjectSummary): void {
    this.dispatchEvent(new CustomEvent<ProjectSummary>("open-project", { detail: p, bubbles: true, composed: true }));
  }

  /** The clients are in the list too, so the first look waits for both. */
  private get ready(): boolean {
    const { loaded, failed } = clientsStore.getState();
    return !!this.data && (loaded || failed);
  }

  // ── Keys ─────────────────────────────────────────────────────────────────

  private get input(): HTMLInputElement | null { return this.querySelector("#projects-search"); }
  private rows(): HTMLElement[] { return [...this.querySelectorAll<HTMLElement>("li[data-row-key] > :is(a, button)")]; }

  private onKey(e: KeyboardEvent): void {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    const rows = this.rows();
    const focused = rows.indexOf(document.activeElement as HTMLElement);
    const from = focused >= 0 ? focused : rows.findIndex((r) => r.getAttribute("aria-current") === "true");
    const to = from + (e.key === "ArrowDown" ? 1 : -1);
    if (to < 0) { this.input?.focus(); return; }
    const next = rows[to];
    if (!next) return;
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: "nearest" });
    clearTimeout(this.opening);
    if (this.beside) this.opening = setTimeout(() => { if (next.isConnected) next.click(); }, OPEN_AFTER_MS);
  }

  private onSearchKey(e: KeyboardEvent): void {
    if (e.key === "Enter" && !e.isComposing) { clearTimeout(this.opening); this.rows()[0]?.click(); }
    else if (e.key === "Escape" && this.search) { e.stopPropagation(); this.search = ""; }
  }

  // A project from the folded group that opens unfolds it, once: he can fold it again.
  protected override willUpdate(): void {
    if (!this.data || this.selected === this.unfoldedFor) return;
    this.unfoldedFor = this.selected;
    if (groupProjects(this.data.projects).quiet.some((p) => p.key === this.selected)) this.quietOpen = true;
  }

  protected override updated(): void {
    if (!this.ready) return;
    // On a computer Projects opens ready to type in, unless he's typing somewhere else.
    if (!this.greeted) {
      this.greeted = true;
      const at = document.activeElement as HTMLElement | null;
      const typing = !!at && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName));
      if (this.beside && !typing && hearsKeys(this)) this.input?.focus({ preventScroll: true });
    }
    if (this.beside && this.selected !== this.shown) {
      this.shown = this.selected;
      this.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
    }
  }

  // ── What it shows ────────────────────────────────────────────────────────

  /** One group's rows. On their own they stand in a card, beside the page they don't. */
  private renderRows(rows: unknown) {
    return this.beside ? html`<ul>${rows}</ul>`
      : html`<ul class="rounded-xl border border-line bg-surface divide-y divide-line overflow-hidden">${rows}</ul>`;
  }

  private renderProjects(projects: readonly ProjectSummary[]) {
    return this.renderRows(repeat(projects, (p) => p.key, (p) => (this.beside
      ? projectItem(p, p.key === this.selected, () => this.open(p))
      : projectRow(p, this.staleDays, () => this.open(p), { under: p.state?.goal ?? p.purpose }))));
  }

  private renderClients(clients: readonly Client[]) {
    if (!clients.length) return nothing;
    return this.renderGroup("Clients", this.renderRows(repeat(clients, (c) => c.id, (c) => {
      const on = clientKey(c.id) === this.selected;
      const count = c.app_ids.length;
      return html`<li data-row-key=${clientKey(c.id)}>${clientLink(c, this.beside ? itemClass(on)
        : "w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium text-ink hover:bg-hover transition-colors duration-[120ms]", html`
        <span class="${this.beside ? "w-5 h-5" : "w-7 h-7"} rounded-full grid place-items-center bg-ink/10 text-xs font-semibold shrink-0" aria-hidden="true">${c.name.charAt(0).toUpperCase()}</span>
        <span class="flex-1 min-w-0 truncate">${c.name}</span>
        <span class="shrink-0 text-xs font-normal text-muted tabular-nums">${count}<span class=${this.beside ? "sr-only" : ""}> ${count === 1 ? "project" : "projects"}</span></span>`, on)}</li>`;
    })));
  }

  private renderGroup(title: string, content: unknown) {
    return html`<section><h3 class="px-2 pt-4 pb-1.5 text-xs font-medium text-muted">${title}</h3>${content}</section>`;
  }

  private renderList() {
    const all = this.data?.projects ?? [];
    const { clients } = clientsStore.getState();
    if (this.search.trim()) {
      const projects = findProjects(all, clients, this.search);
      const named = findClients(clients, this.search);
      if (!projects.length && !named.length) return html`<p class="px-2 py-4 text-sm text-muted wrap-anywhere">Nothing matches “${this.search.trim()}”.</p>`;
      return html`${projects.length ? this.renderGroup("Projects", this.renderProjects(projects)) : nothing}${this.renderClients(named)}`;
    }
    const g = groupProjects(all);
    const group = (title: string, projects: readonly ProjectSummary[]) => (projects.length ? this.renderGroup(title, this.renderProjects(projects)) : nothing);
    return html`
      ${group("Needs attention", g.attention)}
      ${group("This week", g.week)}
      ${group("Earlier", g.earlier)}
      ${this.renderClients(clients)}
      ${g.quiet.length ? html`
        <section>
          <h3 class="pt-3"><button type="button" class="flex h-8 w-full items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted hover:text-ink"
            aria-expanded=${this.quietOpen} @click=${() => (this.quietOpen = !this.quietOpen)}>
            No update yet · ${g.quiet.length}
            <span class="transition-transform duration-[120ms] ${this.quietOpen ? "rotate-90" : ""}" aria-hidden="true">›</span>
          </button></h3>
          ${this.quietOpen ? this.renderProjects(g.quiet) : nothing}
        </section>` : nothing}
      ${this.renderDispatcher()}`;
  }

  private renderDispatcher() {
    const d = this.data?.dispatcher;
    if (!d) return nothing;
    const when = d.since ? new Date(d.since).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : null;
    const recent = d.since != null && Date.now() - d.since < 12 * 60_000;
    const text = d.paused
      ? `Handoff dispatcher paused${when ? ` since ${when}` : ""}.`
      : recent ? "Handoff dispatcher is on: it starts agents for unread handoffs every 5 minutes." : `Handoff dispatcher hasn't run${when ? ` since ${when}` : ""}.`;
    return html`
      <p class="px-2 pt-4 pb-3 text-[11px] text-muted">
        ${text}
        ${d.paused
          ? html`<button type="button" class="underline underline-offset-2 hover:text-ink" @click=${() => void this.setPaused(false)}>Resume</button>`
          : recent ? html`<button type="button" class="underline underline-offset-2 hover:text-ink" @click=${() => void this.setPaused(true)}>Pause</button>` : nothing}
      </p>`;
  }

  // The dispatcher on the Air checks the vault's .mana/inbox/PAUSED every tick; the server writes or deletes it.
  private async setPaused(paused: boolean): Promise<void> {
    if (!paused && !confirm("Resume the handoff dispatcher? Every 5 minutes it starts agents on the Air to answer unread handoffs.")) return;
    try {
      await fetch("/api/bus/pause", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paused }) });
    } catch {}
    await this.reload();
  }

  private renderHeader() {
    return html`
      <header class="by-lights [--lead:12px] flex shrink-0 items-center gap-3 px-3 pt-3 pb-1">
        <h2 class="page-name pl-1 text-base font-semibold text-ink">Projects</h2>
        <label class="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-full bg-hover px-3 text-muted ring-1 ring-inset ring-line transition-colors duration-[120ms] focus-within:bg-surface focus-within:ring-accent">
          <sc-icon name="lucide-search" class="shrink-0" aria-hidden="true"></sc-icon>
          <input id="projects-search" type="text" placeholder="Search" aria-label="Search projects and clients" autocomplete="off" spellcheck="false"
            class="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-muted"
            .value=${this.search}
            @input=${(e: Event) => { this.search = (e.target as HTMLInputElement).value; }}
            @keydown=${(e: KeyboardEvent) => this.onSearchKey(e)} />
          ${this.search ? html`<button type="button" aria-label="Clear search" class="grid shrink-0 place-items-center hover:text-ink"
            @click=${() => { this.search = ""; this.input?.focus(); }}><sc-icon name="lucide-x" aria-hidden="true"></sc-icon></button>` : nothing}
        </label>
      </header>`;
  }

  override render() {
    if (!this.ready) {
      return html`<div class="flex-1 grid place-items-center px-4 text-center text-xs text-muted">
        ${this.failed
          ? html`<span>Couldn't load projects. <button type="button" class="underline hover:text-ink" @click=${() => void this.reload()}>Try again</button></span>`
          : "Loading…"}
      </div>`;
    }
    return html`
      <div class="flex min-h-0 flex-1 flex-col" @keydown=${(e: KeyboardEvent) => this.onKey(e)}>
        ${this.renderHeader()}
        <nav aria-label="Projects" class="@container min-h-0 flex-1 overflow-y-auto ${this.beside ? "px-2" : "px-3"} pb-2 [scrollbar-gutter:stable]">
          ${this.renderList()}
        </nav>
      </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "projects-list": ProjectsList;
  }
}
