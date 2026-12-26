// One project on the Projects page, in two parts. The work, from its State
// block: goal, blockers, what's in progress, next steps. The facts: who it's
// for (<client-card>, when that's one client), its backups, what was decided
// and ruled out, the handoffs to and from it and its catalog entry. The facts
// stand to the right of the work where there's room, else under it; a document
// opened from the header takes the right side while it's read. The block comes
// from /api/projects/detail (server lib/projects.ts); the catalog from
// /api/office, which the office-keeper agent edits too.

import { html, nothing } from "lit";
import { customElement, property, state, query } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { TailwindElement } from "@/base/tailwind-element";
import { renderMarkdown } from "@/lib/markdown";
import type { OfficeStatus } from "@shared/types";
import type { BackupHealth, ProjectDetail, ProjectMessage, ProjectSummary, StateItem } from "@shared/lib/projects-types";
import { wayBack } from "@/components/ui/way-back";
import { StoreController } from "@/store/lit-binding";
import { cachedMessageBody, loadMessageBody } from "../inbox/message-body";
import "./client-card";
import { clientsOf } from "./client-model";
import { clientLine } from "./client-parts";
import { clientsStore } from "./clients-store";
import { EditInPlace, META, metaRow, type EditOptions } from "./page-parts";
import { blockAge, staleBlock } from "./project-age";

// The lean catalog carries names and dates. Bodies load when the list of documents opens.
interface OfficeDoc {
  file: string;
  content?: string;
  updatedAt?: string;
  capturedAt?: string;
}

interface OfficeApp {
  id: number;
  name: string;
  path: string | null;
  purpose: string | null;
  goal: string | null;
  stack: string | null;
  repo: string | null;
  icon: string | null;
  status: OfficeStatus;
  docs: OfficeDoc[] | null;
}

const STATUS_ORDER: OfficeStatus[] = ["active", "idea", "paused", "shipped", "archived"];
const STATUS_LABEL: Record<OfficeStatus, string> = { active: "Active", idea: "Idea", paused: "Paused", shipped: "Shipped", archived: "Archived" };
const STATUS_DOT: Record<OfficeStatus, string> = {
  active: "bg-emerald-500", idea: "bg-sky-400", paused: "bg-amber-500", shipped: "bg-violet-400", archived: "bg-zinc-500",
};
// Manual logo uploads are inlined as data URLs, like synced ones. The server body limit is 2MB.
const LOGO_MAX_BYTES = 512 * 1024;
const HANDOFFS_SHOWN = 8;
const DECISION_DATE = new Intl.DateTimeFormat(undefined, {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
const DOC_DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
/** The page's own width that fits the facts beside the work, and a document beside it. */
const SPLIT_MIN = 880;
const READER_MIN = 1000;

const BACKUP_TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const BACKUP_DAY = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });

/** "Today 22:38", "Yesterday 10:45", then "Sun 30 Nov". */
function backupWhen(iso: string): string {
  const t = new Date(iso);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).valueOf();
  const days = Math.round((day(new Date()) - day(t)) / 86400e3);
  if (days === 0) return `Today ${BACKUP_TIME.format(t)}`;
  if (days === 1) return `Yesterday ${BACKUP_TIME.format(t)}`;
  return BACKUP_DAY.format(t);
}

/** The short status a backup shows on the right of its row. */
function backupStatus(b: BackupHealth): string {
  const last = b.lastSuccessAt ? backupWhen(b.lastSuccessAt) : null;
  if (b.status === "ok") return `Last copy ${last}`;
  if (b.status === "failing") return last ? `Failing, last good copy ${last}` : "Failing";
  if (b.status === "late") return `Late, last copy ${last}`;
  if (b.status === "skipped") return "Not backed up";
  return "No copy found";
}

/** A backup that isn't ok, as a Needs attention item. */
function backupAttention(b: BackupHealth): StateItem {
  const text = b.status === "failing" ? `Backup failing: ${b.what}`
    : b.status === "late" ? `Backup late: ${b.what}`
    : `Backup missing: ${b.what}`;
  return {
    text,
    details: [
      b.lastSuccessAt ? `Last good copy: ${backupWhen(b.lastSuccessAt)}. It should run: ${b.schedule}.` : `No copy found. It should run: ${b.schedule}.`,
      b.problem,
      b.runsOn ? `Made by ${b.runsOn}.` : null,
    ].filter(Boolean).join(" "),
    status: null,
  };
}

function docDate(date?: string): string | null {
  if (!date) return null;
  const value = new Date(date);
  return Number.isFinite(value.valueOf()) ? DOC_DATE.format(value) : null;
}

// What was read last, so going back and forth between projects shows them at once. Each open reads them again.
const seen = new Map<string, ProjectDetail>();
let catalog: OfficeApp[] | null = null; // null until it was read once

/** Reads the catalog. The pane does it too, before it draws the first project (office-section.ts). */
export async function readCatalog(): Promise<void> {
  try {
    const r = await fetch("/api/office?lean=1");
    if (r.ok) catalog = ((await r.json()) as { apps: OfficeApp[] }).apps;
  } catch { /* the last one read stays */ }
}
export const hasCatalog = (): boolean => catalog != null;
const inCatalog = (id: number | null): OfficeApp | null => catalog?.find((a) => a.id === id) ?? null;

@customElement("project-detail")
export class ProjectDetailView extends TailwindElement {
  @property({ attribute: false }) project!: ProjectSummary;
  @property({ type: Number }) staleDays = 14;
  /** The list isn't beside it, so the page has a way back to it. */
  @property({ type: Boolean, reflect: true }) alone = false;

  @state() private detail: ProjectDetail | null = null;
  @state() private failed = false;
  @state() private app: OfficeApp | null = null;
  @state() private docsOpen = false;
  @state() private docsLoaded = false;
  @state() private docsFailed = false;
  @state() private openDoc: string | null = null;
  @state() private split = false;
  @state() private roomy = false;
  @state() private openHandoff: number | null = null;
  @state() private allHandoffs = false;
  private edit = new EditInPlace(this);
  private unreadAtFirst = false; // handoffs waited when it was opened: they stay unfolded once they're read
  private fullReader = false; // the document opened before its text was in: its frame opened at full height and stays there
  private loadVersion = 0;
  private loadingDocs = false;
  private resizeObserver?: ResizeObserver;

  @query("#logo-file") private logoInput!: HTMLInputElement;
  @query("#project-docs-button") private docsButton!: HTMLButtonElement | null;

  constructor() {
    super();
    new StoreController(this, clientsStore);
  }

  /** Who it's for (client-card.ts). */
  private get clients() {
    return clientsOf(clientsStore.getState().clients, this.project.id);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.detail = seen.get(this.project.key) ?? null;
    this.app = inCatalog(this.project.id);
    this.unreadAtFirst = this.project.unread > 0;
    void this.load();
    this.fit();
    this.resizeObserver = new ResizeObserver(() => this.fit());
    this.resizeObserver.observe(this);
  }

  /** Measured before the first paint too, so the page doesn't open in one layout and jump to the other. */
  private fit(): void {
    const { clientWidth, clientHeight } = this;
    if (!clientWidth) return; // a minimized window
    this.split = clientWidth >= SPLIT_MIN;
    this.roomy = clientWidth >= READER_MIN;
    this.style.setProperty("--page-h", `${clientHeight}px`);
  }

  /** A document is open to the right of the work. */
  private get reading(): boolean { return this.roomy && !!this.openDoc; }

  override disconnectedCallback(): void {
    this.resizeObserver?.disconnect();
    super.disconnectedCallback();
  }

  private async load(fresh = false): Promise<void> {
    await Promise.all([this.reloadState(fresh), this.loadApp()]);
  }

  async reloadState(fresh = false): Promise<void> {
    const key = this.project.key;
    const version = ++this.loadVersion;
    try {
      const r = await fetch(`/api/projects/detail?key=${encodeURIComponent(key)}`, fresh ? { cache: "no-cache" } : undefined);
      if (!r.ok) throw new Error(String(r.status));
      const detail = (await r.json()) as ProjectDetail;
      if (version !== this.loadVersion || this.project.key !== key) return;
      this.detail = detail;
      seen.set(key, detail);
      this.failed = false;
    } catch {
      if (version === this.loadVersion && this.project.key === key && !this.detail) this.failed = true;
    }
  }

  private async loadApp(): Promise<void> {
    const id = this.project.id;
    if (id == null) return;
    await readCatalog();
    if (this.project.id !== id) return;
    const app = inCatalog(id);
    // Keep the bodies already fetched when editing catalog fields.
    this.app = app && this.docsLoaded && this.app ? { ...app, docs: this.app.docs } : app;
  }

  private async loadDocs(): Promise<void> {
    const id = this.project.id;
    if (id == null || this.docsLoaded || this.loadingDocs) return;
    this.loadingDocs = true;
    this.docsFailed = false;
    try {
      const r = await fetch(`/api/office/${id}`);
      if (!r.ok) throw new Error(String(r.status));
      const { app } = (await r.json()) as { app: OfficeApp };
      if (this.project.id === id && this.app) { this.app = { ...this.app, docs: app.docs }; this.docsLoaded = true; }
    } catch {
      if (this.project.id === id) this.docsFailed = true;
    } finally {
      this.loadingDocs = false;
    }
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close-project", { bubbles: true, composed: true }));
  }

  private async patch(body: Record<string, unknown>): Promise<void> {
    if (!this.app) return;
    await fetch(`/api/office/${this.app.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    this.dispatchEvent(new CustomEvent("project-saved", { bubbles: true, composed: true })); // the list shows its name, logo and status
    await this.loadApp();
  }

  private async onLogoFile(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) { alert("Please choose an image file."); return; }
    if (file.size > LOGO_MAX_BYTES) { alert(`Image is too large (max ${Math.round(LOGO_MAX_BYTES / 1024)}KB).`); return; }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as string);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(file);
    });
    await this.patch({ icon: dataUrl });
  }

  // ── State block ──────────────────────────────────────────────────────────

  private renderEvidence(item: StateItem, showStatus: boolean) {
    const proofLink = item.proof && /^https?:\/\/\S+$/.test(item.proof) ? item.proof : null;
    return html`
      <details>
        <summary aria-label="Details for ${item.text}" title="Details"
          class="absolute right-4 top-2.5 grid size-7 cursor-pointer list-none place-items-center rounded-full text-sm text-muted hover:bg-hover hover:text-ink [&::-webkit-details-marker]:hidden">ⓘ</summary>
        <div class="mt-2 space-y-1 rounded-lg bg-bg px-3 py-2 text-xs leading-relaxed text-muted">
          ${item.why ? html`<p>${item.why}</p>` : nothing}
          ${item.details ? html`<p class="wrap-break-word">${item.details}</p>` : nothing}
          ${item.status === "verified" ? html`<p class="break-words">Verified${item.proof
            ? html` · ${proofLink ? html`<a class="text-link underline underline-offset-2" href=${proofLink} target="_blank" rel="noopener">Open evidence</a>` : item.proof}`
            : nothing}</p>` : showStatus && item.status === "intended" ? html`<p>Unverified</p>` : nothing}
        </div>
      </details>`;
  }

  private renderItem(item: StateItem, kind: "blocker" | "next" | "in-progress" | "decision") {
    const showStatus = kind === "blocker" || kind === "decision";
    const hasEvidence = !!(item.proof || item.why || item.details || (item.status && showStatus));
    const marker = kind === "blocker"
      ? html`<span class="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-nsc-red/10 text-xs font-semibold text-nsc-red" aria-hidden="true">!</span>`
      : kind === "in-progress"
        ? html`<span class="mt-[9px] mx-1.5 size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true"></span>`
        : html`<span class="mt-[9px] ml-1.5 mr-1.5 size-1.5 shrink-0 rounded-full bg-ink/35" aria-hidden="true"></span>`;
    return html`
      <li class="relative px-4 py-3.5">
        <div class="flex items-start gap-2.5 ${hasEvidence ? "pr-8" : ""}">
          ${marker}
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <p class="min-w-0 text-sm leading-relaxed font-medium wrap-break-word text-ink">${item.text}</p>
              ${item.date ? html`<time datetime=${item.date} class="shrink-0 text-xs text-muted">${DECISION_DATE.format(new Date(item.date))}</time>` : nothing}
            </div>
            ${item.impact ? html`<p class="mt-0.5 text-xs leading-relaxed text-ink-2"><span class="text-muted">Affects</span> ${item.impact}</p>` : nothing}
          </div>
        </div>
        ${hasEvidence ? this.renderEvidence(item, showStatus) : nothing}
      </li>`;
  }

  private renderSection(title: string, items: StateItem[], kind: "blocker" | "next" | "in-progress", empty?: string) {
    return html`
      <section class="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-inset ring-line">
        <h2 class="px-4 py-3 text-sm font-semibold text-ink ${kind === "blocker" ? "bg-nsc-red/8" : "bg-hover/60"}">${title}</h2>
        ${items.length
          ? html`<ul class="divide-y divide-line/70">${items.map((i) => this.renderItem(i, kind))}</ul>`
          : html`<p class="px-4 py-3.5 text-sm text-muted">${empty}</p>`}
      </section>`;
  }

  private renderDisclosure(label: string, content: unknown, open = false) {
    return html`
      <details ?open=${open} class="group/disclosure rounded-xl bg-surface ring-1 ring-inset ring-line">
        <summary class="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 text-sm font-semibold text-ink hover:bg-hover [&::-webkit-details-marker]:hidden">
          ${label}
          <span class="text-base font-normal text-muted group-open/disclosure:rotate-90" aria-hidden="true">›</span>
        </summary>
        ${content}
      </details>`;
  }

  private renderDecisions() {
    const s = this.detail?.state;
    if (!s || (!s.decided.length && !s.ruled_out.length)) return nothing;
    return this.renderDisclosure(`Decisions · ${s.decided.length + s.ruled_out.length}`, html`
      <div class="space-y-3 border-t border-line pt-4 pb-1">
        ${s.decided.length ? html`<section>
          <h3 class="px-4 text-xs font-semibold text-ink">Decided</h3>
          <ul class="divide-y divide-line/70">${s.decided.map((i) => this.renderItem(i, "decision"))}</ul>
        </section>` : nothing}
        ${s.ruled_out.length ? html`<section>
          <h3 class="px-4 text-xs font-semibold text-ink">Ruled out</h3>
          <ul class="divide-y divide-line/70">${s.ruled_out.map((i) => this.renderItem(i, "decision"))}</ul>
        </section>` : nothing}
      </div>`);
  }

  private renderWork() {
    if (!this.detail) {
      return html`<p class="px-4 py-4 text-sm text-muted">${this.failed
        ? html`Couldn't load this project. <button type="button" class="underline hover:text-ink" @click=${() => void this.load(true)}>Try again</button>`
        : "Loading…"}</p>`;
    }
    const s = this.detail.state;
    const late = (this.detail.backups ?? []).filter((b) => b.status !== "ok" && b.status !== "skipped");
    const attention = [...late.map(backupAttention), ...(s?.blockers ?? [])];
    return html`
      ${attention.length ? this.renderSection("Needs attention", attention, "blocker") : nothing}
      ${s ? html`
        ${s.in_progress?.length ? this.renderSection("In progress", s.in_progress, "in-progress") : nothing}
        ${this.renderSection("Planned next", s.next, "next", "Nothing planned yet.")}`
        : html`<p class="rounded-xl bg-surface px-4 py-4 text-sm text-muted ring-1 ring-inset ring-line">No project update yet.</p>`}`;
  }

  // Together, once the page's own read is in: one after another they'd push each other down.
  private renderFacts() {
    const app = this.app;
    const s = this.detail?.state;
    const note = this.detail?.note ?? null;
    if (!this.detail && !this.failed) return nothing;
    const clients = this.clients;
    return html`
      ${clients.length === 1 ? html`<client-card class="block" .client=${clients[0]} .page=${app?.name ?? this.project.name}></client-card>` : nothing}
      ${this.detail ? this.renderBackups(this.detail.backups ?? []) : nothing}
      <div class="space-y-2">
        ${this.renderDecisions()}
        ${this.renderHandoffs()}
        ${app || note ? this.renderDisclosure("Project details", html`
          <div class="space-y-4 border-t border-line px-4 py-4">
            ${this.renderCatalog(app, note)}
            ${s?.by ? html`<p class="text-xs text-muted">Updated by ${s.by}${s.where && s.where !== this.project.name ? ` in ${s.where}` : ""}</p>` : nothing}
          </div>`) : nothing}
      </div>`;
  }

  // ── Backups (server lib/backups.ts) ──────────────────────────────────────

  private renderBackup(b: BackupHealth) {
    const bad = b.status !== "ok" && b.status !== "skipped";
    const marker = b.status === "skipped"
      ? html`<span class="mt-[9px] mx-1.5 size-1.5 shrink-0 rounded-full bg-ink/35" aria-hidden="true"></span>`
      : bad
      ? html`<span class="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-nsc-red/10 text-xs font-semibold text-nsc-red" aria-hidden="true">!</span>`
      : html`<span class="mt-[9px] mx-1.5 size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true"></span>`;
    const c = b.check;
    const proof = c.kind === "none" ? null : c.kind === "job" ? `its job reports each run to Mana (${c.job})`
      : c.kind === "folder" ? `the newest copy in ${c.path}` : `the last success in ${c.path}`;
    return html`
      <li class="relative px-4 py-3.5">
        <div class="flex items-start gap-2.5 ${proof ? "pr-8" : ""}">
          ${marker}
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <p class="min-w-0 text-sm leading-relaxed font-medium wrap-break-word text-ink">${b.what}</p>
              <span class="shrink-0 text-xs ${bad ? "font-medium text-nsc-red" : "text-muted"}" title=${b.lastSuccessAt ?? ""}>${backupStatus(b)}</span>
            </div>
            ${c.kind === "none"
              ? html`<p class="mt-0.5 text-xs leading-relaxed text-ink-2">${c.reason}</p>`
              : html`
                <p class="mt-0.5 text-xs leading-relaxed text-ink-2">${b.schedule}${b.keep ? html`<span class="text-muted"> · </span>${b.keep}` : nothing}</p>
                <p class="mt-0.5 text-xs leading-relaxed text-ink-2"><span class="text-muted">Copies on</span> ${b.where.join(", ")}</p>`}
          </div>
        </div>
        ${proof ? html`<details>
          <summary aria-label="Details for ${b.what}" title="Details"
            class="absolute right-4 top-2.5 grid size-7 cursor-pointer list-none place-items-center rounded-full text-sm text-muted hover:bg-hover hover:text-ink [&::-webkit-details-marker]:hidden">ⓘ</summary>
          <div class="mt-2 space-y-1 rounded-lg bg-bg px-3 py-2 text-xs leading-relaxed text-muted">
            ${b.problem ? html`<p class="wrap-break-word text-ink-2">${b.problem}</p>` : nothing}
            ${b.runsOn ? html`<p class="wrap-break-word">Made by ${b.runsOn}.</p>` : nothing}
            <p class="wrap-break-word">Checked by ${proof}.</p>
          </div>
        </details>` : nothing}
      </li>`;
  }

  private renderBackups(backups: BackupHealth[]) {
    return html`
      <section class="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-inset ring-line">
        <h2 class="bg-hover/60 px-4 py-3 text-sm font-semibold text-ink">Backups</h2>
        ${backups.length
          ? html`<ul class="divide-y divide-line/70">${backups.map((b) => this.renderBackup(b))}</ul>`
          : html`<p class="px-4 py-3.5 text-sm text-muted">Nothing of this project is backed up.</p>`}
      </section>`;
  }

  // ── Handoffs ─────────────────────────────────────────────────────────────

  private fmtTime(s: number): string {
    return new Date(s * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  private toggleHandoff(id: number): void {
    if (this.openHandoff === id) { this.openHandoff = null; return; }
    this.openHandoff = id;
    if (cachedMessageBody(id) == null) void loadMessageBody(id).then(() => this.requestUpdate());
  }

  private renderHandoff(m: ProjectMessage) {
    const open = this.openHandoff === m.id;
    const waiting = m.inbound && m.read_at == null;
    const other = m.inbound ? m.from_agent : m.to_agent;
    return html`
      <div data-row-key=${`message:${m.id}`}>
        <button type="button" class="w-full space-y-1 px-3 py-2.5 text-left hover:bg-hover" aria-expanded=${open} @click=${() => this.toggleHandoff(m.id)}>
          <span class="block text-sm wrap-break-word text-ink ${waiting ? "font-semibold" : ""}">${m.subject || "No subject"}</span>
          <span class="flex flex-wrap gap-x-2 text-xs text-muted">
            <span>${m.inbound ? "From" : "To"} ${other}</span>
            <span>${this.fmtTime(m.created_at)}</span>
            ${waiting ? html`<span class="font-medium text-link">Unread</span>` : nothing}
          </span>
        </button>
        ${open
          ? html`<pre class="px-3 py-2 text-[11px] leading-relaxed text-ink whitespace-pre-wrap break-words bg-bg border-t border-line max-h-72 overflow-y-auto">${cachedMessageBody(m.id) ?? "Loading…"}</pre>`
          : nothing}
      </div>`;
  }

  private renderHandoffs() {
    const d = this.detail;
    if (!d?.messages.length) return nothing;
    const shown = this.allHandoffs ? d.messages : d.messages.slice(0, HANDOFFS_SHOWN);
    const unread = this.project.unread;
    return this.renderDisclosure(unread ? `Handoffs · ${unread} unread` : "Handoffs", html`
      <div class="border-t border-line">
        <div class="divide-y divide-line/60">${shown.map((m) => this.renderHandoff(m))}</div>
        ${d.messages.length > shown.length
          ? html`<button type="button" class="px-3 py-2 text-xs text-link underline underline-offset-2" @click=${() => (this.allHandoffs = true)}>Show ${d.messages.length - shown.length} more</button>`
          : d.more ? html`<p class="px-3 py-2 text-xs text-muted">${d.more} older not shown.</p>` : nothing}
      </div>`, this.unreadAtFirst);
  }

  // ── Catalog entry (secondary) ────────────────────────────────────────────

  private renderLogo(size: string) {
    const icon = this.app?.icon ?? this.project.icon;
    if (icon) return html`<img src=${icon} alt="" class="${size} rounded-md object-contain bg-surface border border-line shrink-0" loading="lazy" />`;
    return html`<span class="${size} rounded-md grid place-items-center bg-ink/10 text-ink text-sm font-semibold shrink-0">${this.project.name.charAt(0).toUpperCase()}</span>`;
  }

  private editableText(key: string, value: string | null, opts: EditOptions) {
    return this.edit.text(key, value, opts, (v) => {
      if (key === "name" && !v) return; // a name is required
      void this.patch({ [key]: v || null });
    });
  }

  private statusControl(app: OfficeApp) {
    return html`
      <div class="relative inline-block">
        <span class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-2 h-2 rounded-full ${STATUS_DOT[app.status]}"></span>
        <select class="bg-surface border border-line rounded-full pl-6 pr-2.5 py-1 text-xs text-ink hover:bg-hover focus:outline-none focus:border-ink cursor-pointer"
          title="Status"
          @change=${(e: Event) => void this.patch({ status: (e.target as HTMLSelectElement).value })}>
          ${STATUS_ORDER.map((s) => html`<option value=${s} ?selected=${app.status === s}>${STATUS_LABEL[s]}</option>`)}
        </select>
      </div>`;
  }

  private toggleDocuments(): void {
    this.docsOpen = !this.docsOpen;
    if (this.docsOpen) void this.loadDocs();
    else this.openDoc = null;
  }

  private openDocument(file: string): void {
    if (file !== this.openDoc) this.fullReader = !this.docsLoaded;
    this.openDoc = file;
    void this.loadDocs();
    void this.updateComplete.then(() => this.querySelector<HTMLElement>("#project-doc-heading")?.focus({ preventScroll: this.reading }));
  }

  private closeDocument(): void {
    this.openDoc = null;
    void this.updateComplete.then(() => this.docsButton?.focus({ preventScroll: true }));
  }

  private renderDocuments(docs: OfficeDoc[]) {
    if (!docs.length || !this.docsOpen) return nothing;
    return html`
      <div id="project-documents" class="mt-5 border-t border-line pt-2">
        <ul aria-label="Project documents" class="max-h-64 divide-y divide-line/60 overflow-auto [scrollbar-gutter:stable]">
          ${docs.map((doc) => html`
            <li>
              <button type="button" aria-current=${this.openDoc === doc.file ? "true" : "false"}
                class="flex w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-lg px-2 py-2.5 text-left hover:bg-hover aria-[current=true]:bg-hover"
                @click=${() => this.openDocument(doc.file)}>
                <span class="min-w-0 wrap-anywhere text-sm font-medium">${doc.file}</span>
                <span class="shrink-0 text-xs text-muted">${docDate(doc.updatedAt) ?? "Date unavailable"}</span>
              </button>
            </li>`)}
        </ul>
        ${this.reading ? nothing : this.renderDocumentReader()}
      </div>`;
  }

  private renderDocumentReader() {
    const file = this.openDoc;
    if (!file) return nothing;
    const doc = this.app?.docs?.find((d) => d.file === file);
    const updated = docDate(doc?.updatedAt);
    const captured = docDate(doc?.capturedAt);
    const reader = html`
      <header class="flex shrink-0 items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div class="min-w-0">
          <h2 id="project-doc-heading" tabindex="-1" class="wrap-anywhere text-base font-semibold">${file}</h2>
          <p class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
            <span>${updated ? html`Last updated <time datetime=${doc?.updatedAt}>${updated}</time>` : "Update date unavailable"}</span>
            ${captured ? html`<span>Synced <time datetime=${doc?.capturedAt}>${captured}</time></span>` : nothing}
          </p>
        </div>
        <button type="button" aria-label="Close document" class="rounded-md px-2 text-lg leading-none text-muted hover:bg-hover hover:text-ink"
          @click=${() => this.closeDocument()}>×</button>
      </header>
      ${keyed(file, html`
        <div class="min-h-0 flex-1 overflow-auto px-5 py-4 [scrollbar-gutter:stable]">
          ${doc?.content ? html`<article class="chat-md min-w-0 wrap-anywhere text-sm leading-relaxed">${unsafeHTML(renderMarkdown(doc.content))}</article>`
            : this.docsFailed ? html`<p class="text-sm text-muted">Couldn’t load this document.
                <button type="button" class="text-link underline" @click=${() => void this.loadDocs()}>Try again</button></p>`
            : html`<p class="text-sm text-muted">${this.docsLoaded ? "No content available." : "Loading…"}</p>`}
        </div>`)}`;
    return this.reading
      ? html`<aside aria-labelledby="project-doc-heading"
          class="sticky top-5 col-start-2 row-span-2 row-start-1 flex ${this.fullReader ? "h-[calc(var(--page-h)-2.5rem)]" : "max-h-[calc(var(--page-h)-2.5rem)]"} min-w-0 flex-col overflow-hidden rounded-2xl bg-surface ring-1 ring-inset ring-line">${reader}</aside>`
      : html`<section aria-labelledby="project-doc-heading"
          class="mt-3 flex ${this.fullReader ? "h-[70dvh]" : "max-h-[70dvh]"} min-w-0 flex-col overflow-hidden rounded-xl ring-1 ring-inset ring-line">${reader}</section>`;
  }

  private renderCatalog(app: OfficeApp | null, note: string | null) {
    return html`
      ${app ? html`<dl class=${META}>
          ${metaRow("Purpose", this.editableText("purpose", app.purpose, { display: "text-sm text-ink", placeholder: "What it's for", truncate: false }))}
          ${metaRow("Serves goal", this.editableText("goal", app.goal, { display: "text-sm text-ink", placeholder: "The goal it serves", truncate: false }))}
          ${metaRow("Client", html`<client-links class="block" .app=${app.id}></client-links>`)}
        </dl>` : nothing}
      ${this.renderDisclosure("Technical details", html`
        <div class="space-y-4 border-t border-line px-4 py-3">
          ${app ? html`
            <dl class=${META}>
              ${metaRow("Stack", this.editableText("stack", app.stack, { display: "text-sm text-ink", placeholder: "Tech stack", truncate: false }))}
              ${metaRow("Repo", this.editableText("repo", app.repo, { display: "text-xs font-mono text-ink break-all", placeholder: "Repo URL", link: app.repo, truncate: false }))}
              ${metaRow("Local path", this.editableText("path", app.path, { display: "text-xs font-mono text-ink", placeholder: "Add path", truncate: false }))}
            </dl>` : nothing}
          ${note ? html`<p class="text-xs text-muted">Source <span class="font-mono wrap-break-word">${note}</span></p>` : nothing}
        </div>`)}`;
  }

  private renderHeader() {
    const app = this.app;
    const s = this.detail ? this.detail.state : this.project.state; // the list's copy, until the page's own is in
    const stale = s && staleBlock(s.updated, this.staleDays);
    const about = s?.goal ?? app?.purpose ?? this.project.purpose; // no State yet: what it's for
    return html`
      <header class="rounded-2xl bg-surface px-5 py-5 ring-1 ring-inset ring-line @lg:px-6">
        <div class="flex flex-wrap items-center gap-3">
          <div class="flex min-w-0 flex-[1_0_12rem] items-center gap-3">
            ${app
              ? html`<div class="relative group/logo shrink-0 size-10">
                  <button type="button" class="block w-full h-full" title="Replace logo" @click=${() => this.logoInput?.click()}>
                    ${this.renderLogo("size-10")}
                    <span aria-hidden="true" class="absolute inset-0 grid place-items-center rounded-md bg-black/55 text-white text-sm opacity-0 group-hover/logo:opacity-100 group-focus-within/logo:opacity-100 transition-opacity">↻</span>
                  </button>
                  ${app.icon
                    ? html`<button type="button" title="Remove logo" @click=${() => void this.patch({ icon: null })}
                        class="absolute -top-1.5 -right-1.5 size-4 grid place-items-center rounded-full bg-bg ring-1 ring-line text-[10px] leading-none text-muted hover:text-nsc-red opacity-0 group-hover/logo:opacity-100 focus-visible:opacity-100">×</button>`
                    : nothing}
                  <input id="logo-file" type="file" accept="image/*" class="hidden" @change=${(e: Event) => void this.onLogoFile(e)} />
                </div>`
              : this.renderLogo("size-10")}
            <h1 class="min-w-0 flex-1 truncate text-xl font-semibold text-ink">
              ${app ? this.editableText("name", app.name, { display: "text-xl font-semibold text-ink" }) : html`<span class="px-1">${this.project.name}</span>`}
            </h1>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            ${app ? this.statusControl(app) : nothing}
            ${s ? html`
              <span class="rounded-full border border-line px-2.5 py-1 text-xs ${stale ? "text-warn" : "text-muted"}"
                title=${s.updated ?? ""}>Updated ${blockAge(s.updated)}${stale ? " · needs review" : ""}</span>` : nothing}
            ${app?.docs?.length ? html`
              <button id="project-docs-button" type="button" aria-controls="project-documents" aria-expanded=${this.docsOpen}
                class="rounded-full border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink hover:bg-hover aria-expanded:bg-hover"
                @click=${() => this.toggleDocuments()}>Documents</button>` : nothing}
          </div>
        </div>
        ${about ? html`<p class="mt-4 max-w-[65ch] text-base leading-relaxed text-ink-2">${about}</p>` : nothing}
        ${this.clients.length ? html`<div class="mt-3 space-y-1">${this.clients.map((c) => clientLine(c, this.split && !this.reading && this.clients.length === 1))}</div>` : nothing}
        ${this.renderDocuments(app?.docs ?? [])}
      </header>`;
  }

  override render() {
    const layout = this.reading ? "max-w-[100rem] grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] grid-rows-[auto_1fr]"
      : this.split ? "max-w-[76rem] grid-cols-[minmax(0,1fr)_20rem]" : "max-w-[50rem] grid-cols-1";
    return html`
      <div class="h-full min-h-0 overflow-y-auto bg-bg @container [scrollbar-gutter:stable]">
        <div class="mx-auto grid w-full items-start gap-4 px-4 ${this.alone ? "pt-3" : "pt-5"} pb-10 @lg:px-7 ${layout}">
          <div class="@container min-w-0 space-y-4">
            ${this.alone ? html`<nav aria-label="Project navigation" class="by-lights">${wayBack("Projects", () => this.close())}</nav>` : nothing}
            ${this.renderHeader()}
            ${this.renderWork()}
          </div>
          <div class="@container min-w-0 space-y-4">${this.renderFacts()}</div>
          ${this.reading ? this.renderDocumentReader() : nothing}
        </div>
      </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "project-detail": ProjectDetailView;
  }
}
