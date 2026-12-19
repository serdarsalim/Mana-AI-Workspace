// The Projects page's list (cockpit pane "office"): each project with where it
// stands, read from the State block agents keep at the top of its note
// (/api/projects, server lib/projects.ts). Sort by last update or by blocker
// count. One row per project
// (name, goal on one line, blocked count, age) in a column capped for wide
// screens; projects with no block yet and ideas, paused, shipped and archived
// apps fold away below. Tap a project for its whole block.
// Replaced the office floor of app avatars (2026-11-22): that read the inbox
// dispatcher's activity, and the dispatcher has been paused since June.

import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import type { ProjectSummary, ProjectsResponse } from "@shared/lib/projects-types";
import { blockAge, staleBlock } from "./project-age";

const OTHER_ORDER = ["idea", "paused", "shipped", "archived"];
const STATUS_TAG: Record<string, string> = { idea: "Idea", paused: "Paused", shipped: "Shipped", archived: "Archived" };
type ProjectSort = "updated" | "blockers";

const iconSearch = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/></svg>`;

@customElement("projects-list")
export class ProjectsList extends TailwindElement {
  @state() private data: ProjectsResponse | null = null;
  @state() private failed = false;
  @state() private otherOpen = false;
  @state() private noBlockOpen = false;
  @state() private search = "";
  @state() private searchOpen = false;
  @state() private sort: ProjectSort = "updated";
  private loadVersion = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.reload();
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
      if (version === this.loadVersion) this.failed = !this.data;
    }
  }

  private open(p: ProjectSummary): void {
    this.dispatchEvent(new CustomEvent<ProjectSummary>("open-project", { detail: p, bubbles: true, composed: true }));
  }

  private fits(p: ProjectSummary): boolean {
    const q = this.search.trim().toLowerCase();
    if (!q) return true;
    return [p.name, p.purpose, p.state?.goal].some((s) => (s ?? "").toLowerCase().includes(q));
  }

  private groups() {
    const staleDays = this.data?.staleDays ?? 14;
    const all = (this.data?.projects ?? []).filter((p) => this.fits(p));
    const blockers = (p: ProjectSummary) => p.state?.blockers.length ?? 0;
    const withBlock = all
      .filter((p) => p.state && p.status !== "archived")
      .sort((a, b) => {
        const byBlockers = this.sort === "blockers" ? blockers(b) - blockers(a) : 0;
        const byDate = (b.state?.updated ?? "").localeCompare(a.state?.updated ?? "");
        return byBlockers || byDate || b.unread - a.unread || a.name.localeCompare(b.name);
      });
    const noBlock = all
      .filter((p) => !p.state && p.status === "active")
      .sort((a, b) => b.unread - a.unread || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    const other = all
      .filter((p) => !withBlock.includes(p) && !noBlock.includes(p))
      .sort((a, b) => OTHER_ORDER.indexOf(a.status ?? "") - OTHER_ORDER.indexOf(b.status ?? "") || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    const blocked = withBlock.filter((p) => blockers(p) > 0).length;
    const stale = withBlock.filter((p) => !blockers(p) && staleBlock(p.state?.updated ?? null, staleDays)).length;
    return { withBlock, noBlock, other, staleDays, blocked, stale };
  }

  private logo(p: ProjectSummary, size: string) {
    if (p.icon) return html`<img src=${p.icon} alt="" loading="lazy" class="${size} rounded-md object-contain bg-surface border border-line shrink-0" />`;
    return html`<span class="${size} rounded-md grid place-items-center bg-ink/10 text-ink text-sm font-semibold shrink-0">${p.name.charAt(0).toUpperCase()}</span>`;
  }

  private unreadPill(p: ProjectSummary) {
    if (!p.unread) return nothing;
    return html`<span class="shrink-0 px-1.5 py-0.5 rounded-full bg-accent/10 text-accent text-[11px] font-medium tabular-nums"
      title="${p.unread} unread handoff${p.unread === 1 ? "" : "s"}: its next agent session picks ${p.unread === 1 ? "it" : "them"} up">${p.unread} unread</span>`;
  }

  private statusTag(p: ProjectSummary) {
    const tag = p.status ? STATUS_TAG[p.status] : null;
    return tag ? html`<span class="shrink-0 px-1.5 rounded border border-line text-[10px] text-muted">${tag}</span>` : nothing;
  }

  private renderCard(p: ProjectSummary, staleDays: number) {
    const s = p.state!;
    const stale = staleBlock(s.updated, staleDays);
    const blocked = s.blockers.length;
    return html`
      <li data-row-key=${p.id != null ? `office:${p.id}` : p.key}>
        <button type="button" class="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-hover transition-colors" @click=${() => this.open(p)}>
          ${this.logo(p, "w-7 h-7")}
          <span class="flex-1 min-w-0">
            <span class="flex items-center gap-1.5">
              <span class="text-sm font-medium text-ink truncate">${p.name}</span>
              ${this.statusTag(p)}
            </span>
            ${s.goal ? html`<span class="block text-xs text-muted truncate">${s.goal}</span>` : nothing}
          </span>
          ${this.unreadPill(p)}
          ${blocked
            ? html`<span class="shrink-0 text-xs font-medium text-red-500 tabular-nums" title=${s.blockers.map((b) => b.text).join("\n")}>${blocked} blocked</span>`
            : nothing}
          <span class="shrink-0 w-24 text-right text-[11px] ${stale ? "text-warn" : "text-muted"}"
            title=${stale ? "Out of date: check before relying on it" : s.by ? `Updated by ${s.by}` : ""}>${blockAge(s.updated)}</span>
        </button>
      </li>`;
  }

  private renderRow(p: ProjectSummary, showStatus = false) {
    return html`
      <li data-row-key=${p.id != null ? `office:${p.id}` : p.key}>
        <button type="button" class="w-full flex items-center gap-2.5 px-2 py-2 rounded-lg text-left hover:bg-hover" @click=${() => this.open(p)}>
          ${this.logo(p, "w-7 h-7")}
          <span class="flex-1 min-w-0">
            <span class="flex items-center gap-1.5">
              <span class="text-sm text-ink truncate">${p.name}</span>
              ${showStatus ? this.statusTag(p) : nothing}
            </span>
            ${p.purpose ? html`<span class="block text-[11px] text-muted truncate">${p.purpose}</span>` : nothing}
          </span>
          ${this.unreadPill(p)}
        </button>
      </li>`;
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
      <p class="px-4 pt-2 pb-5 text-[11px] text-muted">
        ${text}
        ${d.paused
          ? html`<button type="button" class="ml-1 underline underline-offset-2 hover:text-ink" @click=${() => void this.setPaused(false)}>Resume</button>`
          : recent ? html`<button type="button" class="ml-1 underline underline-offset-2 hover:text-ink" @click=${() => void this.setPaused(true)}>Pause</button>` : nothing}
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

  private openSearch(): void {
    this.searchOpen = true;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>("#projects-search")?.focus());
  }

  private renderHeader(g: ReturnType<ProjectsList["groups"]>) {
    const parts: string[] = [];
    if (g.blocked) parts.push(`${g.blocked} ${g.blocked === 1 ? "project" : "projects"} with blockers`);
    if (g.stale) parts.push(`${g.stale} status ${g.stale === 1 ? "update needs" : "updates need"} review`);
    return html`
      <header class="px-4 pt-3 pb-2 border-b border-line shrink-0">
        <div class="max-w-3xl">
        <div class="flex flex-wrap items-center gap-2 min-h-7">
          <h2 class="text-base font-semibold text-ink">Projects</h2>
          <span class="flex-1"></span>
          <select aria-label="Sort projects" class="rounded-full border border-line bg-surface px-2.5 py-1 text-xs text-ink hover:bg-hover"
            .value=${this.sort} @change=${(e: Event) => (this.sort = (e.currentTarget as HTMLSelectElement).value as ProjectSort)}>
            <option value="updated">Last updated</option>
            <option value="blockers">Most blockers</option>
          </select>
          ${this.searchOpen
            ? html`<span class="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-0.5 text-muted">
                ${iconSearch}
                <input id="projects-search" type="text" placeholder="Search projects" .value=${this.search}
                  class="w-36 bg-transparent text-xs text-ink outline-none placeholder:text-muted"
                  @input=${(e: Event) => { this.search = (e.target as HTMLInputElement).value; }}
                  @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") { this.search = ""; this.searchOpen = false; } }} />
                <button type="button" title="Clear" class="hover:text-ink" @click=${() => { this.search = ""; this.searchOpen = false; }}>✕</button>
              </span>`
            : html`<button type="button" title="Search" class="p-1.5 rounded-md text-muted hover:text-ink hover:bg-hover" @click=${() => this.openSearch()}>${iconSearch}</button>`}
        </div>
        ${!this.search && parts.length ? html`<p class="text-xs text-muted">${parts.join(" · ")}</p>` : nothing}
        </div>
      </header>`;
  }

  override render() {
    if (!this.data) {
      return html`<div class="flex-1 grid place-items-center text-xs text-muted">
        ${this.failed
          ? html`<span>Couldn't load projects. <button type="button" class="underline hover:text-ink" @click=${() => void this.reload()}>Try again</button></span>`
          : "Loading…"}
      </div>`;
    }
    const g = this.groups();
    const otherOpen = this.otherOpen || !!this.search.trim();
    const noBlockOpen = this.noBlockOpen || !!this.search.trim();
    const nothingFound = this.search.trim() && !g.withBlock.length && !g.noBlock.length && !g.other.length;
    return html`
      ${this.renderHeader(g)}
      <div class="flex-1 min-h-0 overflow-y-auto">
        <div class="max-w-3xl @container">
        ${nothingFound ? html`<p class="px-4 py-8 text-xs text-muted">No project matches "${this.search.trim()}".</p>` : nothing}
        ${g.withBlock.length
          ? html`<ul class="mt-3 mx-3 rounded-xl border border-line bg-surface divide-y divide-line overflow-hidden">${g.withBlock.map((p) => this.renderCard(p, g.staleDays))}</ul>`
          : nothing}
        ${g.noBlock.length
          ? html`<section class="px-2 pt-4">
              <button type="button" class="w-full flex items-center gap-1.5 px-2 py-1 text-xs text-muted hover:text-ink"
                aria-expanded=${noBlockOpen} @click=${() => (this.noBlockOpen = !this.noBlockOpen)}>
                <span class="transition-transform ${noBlockOpen ? "rotate-90" : ""}">›</span>
                More active projects
              </button>
              ${noBlockOpen
                ? html`<ul class="grid grid-cols-1 @xl:grid-cols-2 gap-x-2">${g.noBlock.map((p) => this.renderRow(p))}</ul>`
                : nothing}
            </section>`
          : nothing}
        ${g.other.length
          ? html`<section class="px-2 pt-4">
              <button type="button" class="w-full flex items-center gap-1.5 px-2 py-1 text-xs text-muted hover:text-ink"
                @click=${() => (this.otherOpen = !this.otherOpen)}>
                <span class="transition-transform ${otherOpen ? "rotate-90" : ""}">›</span>
                Ideas, paused, shipped and archived · ${g.other.length}
              </button>
              ${otherOpen ? html`<ul class="grid grid-cols-1 @xl:grid-cols-2 gap-x-2">${g.other.map((p) => this.renderRow(p, true))}</ul>` : nothing}
            </section>`
          : nothing}
        ${this.renderDispatcher()}
        </div>
      </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "projects-list": ProjectsList;
  }
}
