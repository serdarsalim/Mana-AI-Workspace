// Circle right-pane panel — relationship memory (a private CRM), ported from
// Networkia. Master-detail entirely IN THE PANE, no modals: the list and the
// full profile are two views of the same right card; clicking a person drills
// in, a back button returns. The profile centers on notes — each a titled,
// dated entry with a real writing area — plus an About note, last-talked with
// "set to now", next-meet, flexible facts, contact details, and action items.
//
// Per-user, private. Every action here is also available to the circle-keeper
// agent (chat / MCP), the tool↔agent symmetry.

import { html, nothing } from "lit";
import { customElement, state, query } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/date-picker";
import type { ManaDatePicker } from "@/components/ui/date-picker";
import { compressImage } from "@/lib/compress-image";

interface Circle { id: number; name: string; sort_order: number; }
interface Person {
  id: number; name: string; circle_id: number | null; photo: string | null;
  title: string | null; company: string | null; location: string | null;
  email: string | null; phone: string | null; tags: string | null; bio: string | null;
  next_meet_date: string | null; next_meet_notify: number;
  last_talked_at: number | null; last_met_at: number | null;
  open_actions?: number;
  circle_ids?: number[]; // full membership set; circle_id is just the primary
}
interface Fact { id: number; label: string | null; value: string; }
interface Note { id: number; kind: "talk" | "diary"; title: string | null; body: string; occurred_on: string | null; created_at: number; }
interface Action { id: number; body: string; done: number; created_at: number; }
interface PersonDetail extends Person { circle_name: string | null; circles?: Array<{ id: number; name: string }>; facts: Fact[]; notes: Note[]; actions: Action[]; }
interface Pending {
  id: number; person_id: number | null; person_hint: string | null;
  target_kind: string; suggestion: string; payload: string; source: string | null;
}


@customElement("circle-section")
export class CircleSection extends TailwindElement {
  @state() private view: "list" | "detail" | "review" = "list";
  @state() private circles: Circle[] = [];
  @state() private people: Person[] = [];
  @state() private pendingCount = 0;
  @state() private loading = true;
  @state() private filter = "all"; // "all" | "needs" | circle name
  @state() private selectedId: number | null = null;
  @state() private detail: PersonDetail | null = null;
  @state() private adding = false;
  @state() private pending: Pending[] = [];
  // add-person draft
  @state() private draftName = "";
  @state() private draftCircle = "";
  // note editor: null = closed, "new" = adding a note (existing notes edit
  // in place via editingField "ntitle:<id>" / "nbody:<id>").
  @state() private editingNote: "new" | null = null;
  @state() private creatingCircle = false;
  // Which field is currently being edited in place (Notion-style). e.g. "name",
  // "location", "title", "company", "bio", "circle", `fact:<id>`, "newfact".
  @state() private editingField: string | null = null;
  @state() private settingsOpen = false;
  @state() private showCompletedActions = false;
  // Details (About + facts) collapse — you know these people; reference data
  // stays folded until you ask for it.
  @state() private detailsOpen = false;
  @state() private expandedNotes: number[] = [];
  @state() private photoMenuOpen = false;

  @query("#photo-file") private photoInput!: HTMLInputElement;

  // Click-outside autosave: a plain blur (focusout) doesn't fire when you click
  // non-focusable space (bio text, empty area), so we also watch document
  // pointerdowns. If a note editor is open and the click lands outside it, save.
  private onDocPointerDown = (e: Event) => {
    const path = e.composedPath();
    // New-note card: clicking outside saves it (or discards if empty).
    if (this.editingNote === "new") {
      const card = this.renderRoot.querySelector(".newnote-card");
      if (card && !path.includes(card)) void this.saveNewNote();
    }
    if (this.editingField === "newfact" && this.selectedId != null) {
      // Add-detail inline form: clicking outside commits it (or closes if empty).
      const form = this.renderRoot.querySelector(".newfact-form");
      if (form && !path.includes(form)) this.submitNewFact(this.selectedId);
    } else if (this.editingField === "newaction" && this.selectedId != null) {
      const form = this.renderRoot.querySelector(".newaction-form");
      if (form && !path.includes(form)) this.submitAction(this.selectedId);
    } else if (this.editingField != null) {
      // Any other inline field (name, about, circle, dates, fact value/label):
      // clicking outside fires the input's blur handler (save + close). We
      // dispatch the event explicitly because a programmatic blur() is a no-op
      // when the element isn't natively focused.
      const el = this.renderRoot.querySelector(".inline-edit") as HTMLElement | null;
      if (el && !path.includes(el)) { el.blur(); el.dispatchEvent(new Event("blur")); }
    }
  };

  // The circle-keeper's chat ops return {action:"refresh"}; chat-composer
  // re-broadcasts these as an "ops-event" on document. Re-fetch the panel so a
  // chat-driven change shows immediately — but not while you're mid-edit in the
  // panel, so a background op can't clobber what you're typing.
  private onOpsEvent = (e: Event): void => {
    const detail = (e as CustomEvent<{ action?: string; person?: number }>).detail;
    const action = detail?.action;
    // "open-person" navigates the pane — the keeper can take the owner straight to
    // a profile instead of telling them to tap the list. Honour it even mid-edit:
    // it's an explicit ask, and open() resets edit state anyway.
    if (action === "open-person" && typeof detail?.person === "number") { this.open(detail.person); return; }
    if (action === "refresh" && this.editingField == null && this.editingNote == null) void this.refresh();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("pointerdown", this.onDocPointerDown, true);
    document.addEventListener("ops-event", this.onOpsEvent as EventListener);
    document.addEventListener("circle-open-review", this.onOpenReviewIntent);
    document.addEventListener("paste", this.onPaste);
    // A profile that was open before a reload is fetched alongside the list,
    // not after it: on a ~200ms-RTT Tailscale link the serial waterfall cost a
    // full extra round trip before the profile could paint.
    const raw = (() => { try { return localStorage.getItem("circle.open"); } catch { return null; } })();
    const prefetch = raw ? this.fetchDetail(Number(raw)) : null;
    void this.refresh().then(() => { this.restoreOpen(prefetch); this.consumeReviewIntent(); });
  }
  override disconnectedCallback(): void {
    document.removeEventListener("pointerdown", this.onDocPointerDown, true);
    document.removeEventListener("ops-event", this.onOpsEvent as EventListener);
    document.removeEventListener("circle-open-review", this.onOpenReviewIntent);
    document.removeEventListener("paste", this.onPaste as EventListener);
    this.reportFocus(null);
    super.disconnectedCallback();
  }
  // A notification click drops a "circle.intent=review" flag and fires this
  // event. The flag covers a pane that's mounting fresh; the event covers a
  // pane already on screen. Either way, open the confirm review once.
  private onOpenReviewIntent = (): void => {
    try { localStorage.removeItem("circle.intent"); } catch { /* ignore */ }
    void this.openReview();
  };
  private consumeReviewIntent(): void {
    try {
      if (localStorage.getItem("circle.intent") === "review") {
        localStorage.removeItem("circle.intent");
        void this.openReview();
      }
    } catch { /* ignore */ }
  }

  private async refresh(): Promise<void> {
    try {
      const r = await fetch("/api/circle");
      if (r.ok) {
        const j = (await r.json()) as { circles: Circle[]; people: Person[]; pending_count: number };
        this.circles = j.circles; this.people = j.people; this.pendingCount = j.pending_count;
      }
    } catch {}
    this.loading = false;
    if (this.selectedId != null) await this.loadDetail(this.selectedId);
  }
  private async fetchDetail(id: number): Promise<PersonDetail | null> {
    try {
      const r = await fetch(`/api/circle/person/${id}`);
      if (r.ok) return ((await r.json()) as { person: PersonDetail }).person;
    } catch {}
    return null;
  }
  private async loadDetail(id: number, pending?: Promise<PersonDetail | null>): Promise<void> {
    const d = await (pending ?? this.fetchDetail(id));
    if (d && this.selectedId === id) this.detail = d;
  }
  private open(id: number, pending?: Promise<PersonDetail | null>) {
    this.selectedId = id; this.view = "detail"; this.editingNote = null; this.editingField = null; this.settingsOpen = false; this.creatingCircle = false; this.showCompletedActions = false; this.expandedNotes = []; this.photoMenuOpen = false; this.detailsOpen = false;
    try { localStorage.setItem("circle.open", String(id)); } catch {}
    this.reportFocus(id);
    void this.loadDetail(id, pending);
  }
  private back() {
    this.view = "list"; this.selectedId = null; this.detail = null;
    try { localStorage.removeItem("circle.open"); } catch {}
    this.reportFocus(null);
    void this.refresh();
  }
  // Tell the server which contact is on screen, so the keeper sees what I see.
  private reportFocus(id: number | null) {
    void fetch("/api/circle/focus", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => undefined);
  }
  // Re-open the profile that was open before a browser refresh.
  private restoreOpen(prefetch: Promise<PersonDetail | null> | null = null): void {
    try {
      const raw = localStorage.getItem("circle.open");
      if (raw && this.people.some((p) => p.id === Number(raw))) this.open(Number(raw), prefetch ?? undefined);
    } catch {}
  }

  private circleName(id: number | null): string {
    if (id == null) return "New";
    return this.circles.find((c) => c.id === id)?.name ?? "New";
  }
  // All circle names a person belongs to; no memberships → "New". Falls back
  // to the single circle_id for older payloads (demo mode).
  private circleNames(p: Person): string[] {
    const ids = p.circle_ids?.length ? p.circle_ids : (p.circle_id != null ? [p.circle_id] : []);
    const names = ids.map((id) => this.circles.find((c) => c.id === id)?.name).filter((n): n is string => !!n);
    return names.length ? names : ["New"];
  }
  // The person's primary (first) circle — the one whose pill leads. In the
  // "all" view we group only here, so a multi-circle person shows up once.
  private primaryCircleName(p: Person): string {
    return this.circleNames(p)[0] ?? "New";
  }

  // ── mutations ─────────────────────────────────────────────────────────────
  private async patchPerson(id: number, body: Record<string, unknown>): Promise<void> {
    await fetch(`/api/circle/person/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await this.refresh();
  }
  private async post(path: string, body: Record<string, unknown>): Promise<unknown> {
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await this.refresh();
    try { return await r.json(); } catch { return null; }
  }
  private async patch(path: string, body: Record<string, unknown>): Promise<void> {
    await fetch(path, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await this.refresh();
  }
  private async del(path: string): Promise<void> { await fetch(path, { method: "DELETE" }); await this.refresh(); }

  private async createAndAssign(personId: number, name: string): Promise<void> {
    const clean = name.trim();
    this.creatingCircle = false;
    if (!clean) return;
    const r = (await this.post("/api/circle/circle", { name: clean })) as { id?: number } | null;
    if (r?.id) await this.post(`/api/circle/person/${personId}/circle`, { circle_id: r.id });
  }

  private async addPerson(): Promise<void> {
    const name = this.draftName.trim();
    if (!name) return;
    const r = (await this.post("/api/circle/person", { name, circle: this.draftCircle || null })) as { id?: number } | null;
    this.draftName = ""; this.draftCircle = ""; this.adding = false;
    if (r?.id) this.open(r.id);
  }
  private async removePerson(p: Person): Promise<void> {
    if (!confirm(`Remove ${p.name} and everything you've remembered about them?`)) return;
    await this.del(`/api/circle/person/${p.id}`);
    this.back();
  }
  private async onPhotoFile(p: Person, e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0]; input.value = "";
    if (file) await this.uploadPhotoFile(p.id, file);
  }
  private async uploadPhotoFile(personId: number, file: File): Promise<void> {
    if (!file.type.startsWith("image/")) { alert("That's not an image."); return; }
    // No hard size gate — we downscale to a small WebP. Just guard absurd files.
    if (file.size > 25 * 1024 * 1024) { alert("That image is enormous (max 25MB)."); return; }
    this.photoMenuOpen = false;
    try {
      const dataUrl = await compressImage(file, 400, 0.85);
      await this.patchPerson(personId, { photo: dataUrl });
    } catch { alert("Couldn't process that image."); }
  }
  // Paste a photo: an image on the clipboard (Copy Image) lands directly; a
  // copied image URL (Copy Image Address) goes to the server to fetch. No
  // download, no file dialog. Image paste works even from a text field; URL
  // paste is ignored while you're typing in one.
  private onPaste = async (ev: Event): Promise<void> => {
    const e = ev as ClipboardEvent;
    if (this.selectedId == null || !e.clipboardData) return;
    // Don't hijack a paste happening inside a text field — that's the chat
    // composer (attach to chat), a note, or the URL box doing its own thing.
    const active = document.activeElement as HTMLElement | null;
    if (active && /^(INPUT|TEXTAREA)$/.test(active.tagName)) return;
    for (const item of Array.from(e.clipboardData.items)) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) { e.preventDefault(); await this.uploadPhotoFile(this.selectedId, file); return; }
      }
    }
    const text = e.clipboardData.getData("text").trim();
    if (/^https?:\/\/.+/i.test(text)) {
      e.preventDefault();
      try {
        const r = await fetch(`/api/circle/person/${this.selectedId}/photo-url`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: text }) });
        if (!r.ok) { const j = await r.json().catch(() => ({})); alert(`Couldn't use that image URL: ${(j as { error?: string }).error ?? r.status}`); return; }
        await this.refresh();
      } catch { alert("Couldn't fetch that image URL."); }
    }
  };

  // ── avatar (gradient monogram, deterministic from the name) ───────────────────
  private initials(name: string): string {
    const parts = name.trim().split(/\s+/);
    if (parts.length === 1) return (parts[0]?.slice(0, 2) ?? "").toUpperCase();
    return ((parts[0]?.[0] ?? "") + (parts[parts.length - 1]?.[0] ?? "")).toUpperCase();
  }
  private avatarStyle(name: string): string {
    let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
    return `background:linear-gradient(135deg, hsl(${h} 68% 55%), hsl(${(h + 48) % 360} 70% 45%));`;
  }
  private renderAvatar(p: Person, size = "w-9 h-9", text = "text-xs") {
    if (p.photo) return html`<img src=${p.photo} alt="" class="${size} rounded-full object-cover shrink-0" loading="lazy" />`;
    return html`<span class="${size} ${text} rounded-full grid place-items-center text-white font-semibold shrink-0 shadow-sm" style=${this.avatarStyle(p.name)}>${this.initials(p.name)}</span>`;
  }

  private relTime(ts: number | null): string {
    if (!ts) return "never";
    const days = Math.floor((Date.now() / 1000 - ts) / 86400);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    if (days < 30) return `${days}d ago`;
    if (days < 365) return `${Math.floor(days / 30)}mo ago`;
    return `${Math.floor(days / 365)}y ago`;
  }
  // Note dates: "June 10" — the year only appears when it isn't this year.
  private fmtDate(occurred: string | null, created: number): string {
    const d = occurred ? new Date(occurred + "T12:00:00") : new Date(created * 1000);
    const opts: Intl.DateTimeFormatOptions = { month: "long", day: "numeric" };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString(undefined, opts);
  }
  // Meet dates: "Monday, Jul 8" — weekday makes upcoming dates plannable; same
  // current-year rule as fmtDate.
  private fmtMeetDate(iso: string): string {
    const d = new Date(iso + "T12:00:00");
    const opts: Intl.DateTimeFormatOptions = { weekday: "long", month: "short", day: "numeric" };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString(undefined, opts);
  }

  // ── LIST VIEW ─────────────────────────────────────────────────────────────────
  private filteredPeople(): Person[] {
    if (this.filter === "needs") return this.people.filter((p) => (p.open_actions ?? 0) > 0);
    if (this.filter === "all") return this.people;
    return this.people.filter((p) => this.circleNames(p).includes(this.filter));
  }
  private renderRow(p: Person) {
    const sub = p.title && p.company ? `${p.title}, ${p.company}` : (p.company ?? p.title ?? this.circleNames(p).join(", "));
    const open = p.open_actions ?? 0;
    // The divider lives on the content span (everything right of the avatar),
    // so it starts at the text rather than running full-width under the photo.
    // last-child of a group drops it.
    return html`
      <li class="last:[&_.row-divider]:border-b-0">
        <button type="button" class="group w-full flex items-center gap-3 pl-3 text-left hover:bg-hover" @click=${() => this.open(p.id)}>
          ${this.renderAvatar(p, "w-10 h-10", "text-sm")}
          <span class="row-divider flex-1 min-w-0 flex items-center gap-3 py-2.5 pr-3 border-b border-line">
            <span class="flex-1 min-w-0">
              <span class="block text-sm font-medium text-ink truncate">${p.name}</span>
              <span class="block text-xs text-muted truncate">${sub}</span>
            </span>
            ${open > 0 ? html`<span class="shrink-0 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-600 text-white">${open} to do</span>` : nothing}
            <span class="shrink-0 text-muted opacity-0 group-hover:opacity-100">›</span>
          </span>
        </button>
      </li>`;
  }
  private renderListBody() {
    const people = this.filteredPeople();
    if (people.length === 0) {
      return html`<p class="px-4 py-3 text-xs text-muted">${this.filter === "needs" ? "Nothing open. You're caught up." : "No one here yet. Add someone, or tell the Circle keeper about a person you met."}</p>`;
    }
    if (this.filter !== "all") return html`<ul>${people.map((p) => this.renderRow(p))}</ul>`;
    const order = [...this.circles.map((c) => c.name), "New"];
    const seen = new Set<string>();
    const groups = order.filter((n) => !seen.has(n) && (seen.add(n), true))
      .map((name) => ({ name, people: people.filter((p) => this.primaryCircleName(p) === name) }))
      .filter((g) => g.people.length > 0);
    return html`${groups.map((g) => html`
      <section>
        <h3 class="px-4 py-2 text-xs font-semibold tracking-wide text-muted bg-surface sticky top-0 z-10">${g.name} (${g.people.length})</h3>
        <ul>${g.people.map((p) => this.renderRow(p))}</ul>
      </section>`)}`;
  }
  private renderList() {
    const hasNeeds = this.people.some((p) => (p.open_actions ?? 0) > 0);
    const baseChips: Array<{ key: string; label: string }> = [{ key: "all", label: "All" }];
    if (hasNeeds) baseChips.push({ key: "needs", label: "Needs you" });
    const personalCircles = this.circles.filter((c) => c.id <= 9);
    const interestCircles = this.circles.filter((c) => c.id > 9);
    const chip = (ch: { key: string; label: string }) => html`<button type="button" class="shrink-0 px-2.5 py-1 text-xs rounded-full border transition-colors ${this.filter === ch.key ? "border-accent bg-accent text-white" : "border-line text-muted hover:bg-hover"}" @click=${() => (this.filter = ch.key)}>${ch.label}</button>`;
    return html`
      <header class="px-4 py-3 border-b border-line shrink-0">
        <div class="flex items-center justify-between gap-2">
          <h2 class="text-lg font-semibold text-ink">Circles</h2>
          <div class="flex items-center gap-2">
            ${this.pendingCount > 0 ? html`<button type="button" class="text-xs px-2 py-1 rounded-full bg-violet-500/15 text-violet-600 dark:text-violet-400 hover:bg-violet-500/25" @click=${() => void this.openReview()}>${this.pendingCount} to confirm</button>` : nothing}
            <button type="button" class="text-xs px-2.5 py-1 rounded bg-ink text-bg hover:opacity-90" @click=${() => { this.adding = !this.adding; }}>+ Add</button>
          </div>
        </div>
        ${this.adding ? html`
          <div class="flex flex-wrap gap-1.5 mt-2.5">
            <input type="text" placeholder="Name" class="flex-1 min-w-[8rem] px-2 py-1.5 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink"
              .value=${this.draftName} @input=${(e: Event) => (this.draftName = (e.target as HTMLInputElement).value)}
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") void this.addPerson(); if (e.key === "Escape") this.adding = false; }} autofocus />
            <input type="text" list="circle-options" placeholder="Circle" class="w-32 px-2 py-1.5 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink"
              .value=${this.draftCircle} @input=${(e: Event) => (this.draftCircle = (e.target as HTMLInputElement).value)}
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") void this.addPerson(); }} />
            <datalist id="circle-options">${this.circles.map((c) => html`<option value=${c.name}></option>`)}</datalist>
            <button type="button" class="text-sm px-3 py-1.5 rounded bg-ink text-bg hover:opacity-90 disabled:opacity-40" ?disabled=${!this.draftName.trim()} @click=${() => void this.addPerson()}>Add</button>
          </div>` : nothing}
        <div class="flex items-center gap-1.5 mt-2.5 overflow-x-auto -mx-1 px-1 pb-0.5 no-scrollbar">
          ${baseChips.map(chip)}
          ${personalCircles.map((c) => chip({ key: c.name, label: c.name }))}
          ${interestCircles.length > 0 ? html`<span class="shrink-0 w-px h-4 bg-line mx-0.5 self-center"></span>` : nothing}
          ${interestCircles.map((c) => chip({ key: c.name, label: c.name }))}
        </div>
      </header>
      <div class="flex-1 min-h-0 overflow-y-auto">
        ${this.loading ? html`<p class="px-4 py-3 text-xs text-muted">Loading…</p>` : this.renderListBody()}
      </div>`;
  }

  // ── DETAIL VIEW (in-pane) ───────────────────────────────────────────────────────
  private section(title: string, body: unknown, action?: unknown) {
    return html`
      <section class="px-4 pt-4 pb-1">
        <div class="flex items-center justify-between mb-2">
          <h3 class="text-[11px] font-medium tracking-wide text-muted">${title}</h3>
          ${action ?? nothing}
        </div>
        ${body}
      </section>`;
  }
  // Same section chrome, but the title toggles the body open/closed.
  private collapsibleSection(title: string, open: boolean, toggle: () => void, body: unknown) {
    return html`
      <section class="px-4 pt-4 pb-1">
        <button type="button" class="flex items-center gap-1 mb-2 group/sec" @click=${toggle}>
          <span class="text-[11px] font-medium tracking-wide text-muted group-hover/sec:text-ink">${title}</span>
          <span class="text-[10px] text-muted group-hover/sec:text-ink transition-transform ${open ? "rotate-90" : ""}">›</span>
        </button>
        ${open ? body : nothing}
      </section>`;
  }
  private headerInput(value: string | null, placeholder: string, cls: string, onSave: (v: string) => void) {
    return html`<input type="text" placeholder=${placeholder} class="${cls} bg-transparent w-full focus:outline-none focus:bg-surface rounded px-1 -mx-1"
      .value=${value ?? ""} @change=${(e: Event) => onSave((e.target as HTMLInputElement).value.trim())} />`;
  }

  // Notes edit in place — title and body become editable right where they sit,
  // same look as the read card. No separate editor box.
  private toggleNoteExpand(id: number) {
    this.expandedNotes = this.expandedNotes.includes(id)
      ? this.expandedNotes.filter((x) => x !== id)
      : [...this.expandedNotes, id];
  }
  // Start the note editor tall enough to show the whole note (≈65 chars/line).
  private noteRows(body: string): number {
    const lines = body.split("\n").reduce((sum, l) => sum + Math.max(1, Math.ceil(l.length / 65)), 0);
    return Math.min(40, Math.max(3, lines + 1));
  }
  private autoGrow(el: HTMLTextAreaElement) {
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }
  // Collapsed "Read more" preview: cap at ~6 lines, else ~260 chars on a word boundary.
  private truncateBody(body: string): string {
    const lines = body.split("\n");
    if (lines.length >= 6) return lines.slice(0, 5).join("\n").trimEnd();
    if (body.length <= 280) return body;
    const cut = body.slice(0, 260);
    const sp = cut.lastIndexOf(" ");
    return (sp > 200 ? cut.slice(0, sp) : cut).trimEnd();
  }
  private renderNoteCard(d: PersonDetail, n: Note) {
    const longBody = n.body.length > 280 || (n.body.match(/\n/g)?.length ?? 0) >= 6;
    const expanded = this.expandedNotes.includes(n.id);
    return html`
      <article class="group/note rounded-lg border border-line p-3 mb-2">
        <div class="flex items-start justify-between gap-2">
          <div class="flex-1 min-w-0">
            ${this.editingField === `ntitle:${n.id}`
              ? html`<input class="inline-edit w-full text-sm font-semibold text-ink bg-transparent focus:outline-none" .value=${n.title ?? ""} autofocus
                  @blur=${(e: Event) => { void this.patch(`/api/circle/note/${n.id}`, { title: (e.target as HTMLInputElement).value.trim() || null }); this.editingField = null; }}
                  @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); else if (e.key === "Escape") this.editingField = null; }} />`
              : html`<h4 class="text-sm font-semibold text-ink cursor-text hover:bg-hover rounded px-1 -mx-1 truncate" @click=${() => { this.editingField = `ntitle:${n.id}`; }}>${n.title || html`<span class="text-muted/50 font-normal italic">Add a title</span>`}</h4>`}
          </div>
          <button type="button" class="opacity-0 group-hover/note:opacity-100 text-muted hover:text-red-500 text-xs shrink-0" @click=${() => void this.del(`/api/circle/note/${n.id}`)}>✕</button>
        </div>
        <div class="text-[10px] text-muted mt-0.5">${this.fmtDate(n.occurred_on, n.created_at)}</div>
        ${this.editingField === `nbody:${n.id}`
          ? html`<textarea class="inline-edit w-full text-sm text-ink/90 bg-transparent focus:outline-none leading-relaxed resize-none overflow-hidden mt-2" rows=${this.noteRows(n.body)} autofocus
              @input=${(e: Event) => this.autoGrow(e.target as HTMLTextAreaElement)}
              @blur=${(e: Event) => { void this.patch(`/api/circle/note/${n.id}`, { body: (e.target as HTMLTextAreaElement).value.trim() }); this.editingField = null; }}>${n.body}</textarea>`
          : html`
              <p class="text-sm text-ink/90 mt-2 whitespace-pre-wrap leading-relaxed cursor-text hover:bg-hover rounded px-1 -mx-1" @click=${() => { this.editingField = `nbody:${n.id}`; }}>${expanded || !longBody ? n.body : this.truncateBody(n.body)}${longBody ? html`<button type="button" class="text-xs font-medium text-ink/70 hover:text-ink ml-1 align-baseline" @click=${(e: Event) => { e.stopPropagation(); this.toggleNoteExpand(n.id); }}>${expanded ? " Show less" : "… Read more"}</button>` : nothing}</p>`}
      </article>`;
  }

  // A new note is the same card with empty, focused fields; saves on click-out.
  private renderNewNoteCard() {
    return html`
      <article class="newnote-card rounded-lg border border-ink/40 p-3 mb-2">
        <input id="nn-title" type="text" placeholder="Title" class="w-full text-sm font-semibold text-ink bg-transparent focus:outline-none" />
        <div class="text-[10px] text-muted mt-0.5">${this.fmtDate(new Date().toISOString().slice(0, 10), 0)}</div>
        <textarea id="nn-body" rows="4" placeholder="What happened, what you talked about, your read on them…"
          class="w-full text-sm text-ink/90 bg-transparent focus:outline-none leading-relaxed resize-none mt-2" autofocus></textarea>
      </article>`;
  }
  private async saveNewNote() {
    if (this.editingNote !== "new" || this.selectedId == null) return;
    const title = this.renderRoot.querySelector<HTMLInputElement>("#nn-title")?.value.trim() || null;
    const body = this.renderRoot.querySelector<HTMLTextAreaElement>("#nn-body")?.value.trim();
    this.editingNote = null; // close first so a second pointerdown is a no-op
    if (!body) return;
    await this.post(`/api/circle/person/${this.selectedId}/note`, { title, body, kind: "talk", date: new Date().toISOString().slice(0, 10) });
  }

  // Every fact is edit-in-place: the label and value are live inputs that save
  // on change. Empty value on blur deletes the fact.
  private renderFacts(d: PersonDetail) {
    return html`
      ${d.facts.length === 0 ? html`<p class="text-xs text-muted italic mb-1">Nothing yet. Add a detail, or it fills in as you talk about them.</p>` : nothing}
      <div class="space-y-1">
        ${d.facts.map((f) => html`
          <div class="flex items-center gap-2 group/f">
            <input type="text" placeholder="label" class="w-28 shrink-0 text-[11px] text-muted bg-transparent px-1 py-0.5 rounded focus:outline-none focus:bg-surface focus:text-ink"
              .value=${f.label ?? ""} @change=${(e: Event) => void this.patch(`/api/circle/fact/${f.id}`, { label: (e.target as HTMLInputElement).value.trim() || null })} />
            <input type="text" class="flex-1 min-w-0 text-sm text-ink bg-transparent px-1 py-0.5 rounded focus:outline-none focus:bg-surface"
              .value=${f.value} @change=${(e: Event) => { const v = (e.target as HTMLInputElement).value.trim(); v ? void this.patch(`/api/circle/fact/${f.id}`, { value: v }) : void this.del(`/api/circle/fact/${f.id}`); }} />
            <button type="button" class="opacity-0 group-hover/f:opacity-100 text-muted hover:text-red-500 text-xs" @click=${() => void this.del(`/api/circle/fact/${f.id}`)}>✕</button>
          </div>`)}
      </div>
      <div class="flex gap-1.5 mt-2">
        <input id="fact-label" type="text" placeholder="label" class="w-28 px-2 py-1 text-xs bg-surface border border-line rounded focus:outline-none focus:border-ink" />
        <input id="fact-value" type="text" placeholder="add a detail…" class="flex-1 px-2 py-1 text-xs bg-surface border border-line rounded focus:outline-none focus:border-ink"
          @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") this.submitFact(d.id); }} />
        <button type="button" class="text-xs px-2 py-1 border border-line rounded hover:bg-hover" @click=${() => this.submitFact(d.id)}>Add</button>
      </div>`;
  }
  private parseTags(raw: string | null): string[] {
    if (!raw) return [];
    try { const a = JSON.parse(raw); return Array.isArray(a) ? a.map(String) : []; } catch { return []; }
  }
  private async setTags(personId: number, tags: string[]): Promise<void> {
    await this.patch(`/api/circle/person/${personId}`, { tags });
  }
  private renderTags(d: PersonDetail) {
    const tags = this.parseTags(d.tags);
    return html`
      <div class="flex flex-wrap items-center gap-1.5">
        ${tags.map((t) => html`<span class="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-surface border border-line text-ink">${t}
          <button type="button" class="text-muted hover:text-red-500" @click=${() => void this.setTags(d.id, tags.filter((x) => x !== t))}>✕</button></span>`)}
        <input type="text" placeholder="+ tag" class="w-20 text-xs bg-transparent px-1 py-0.5 focus:outline-none focus:bg-surface rounded text-ink"
          @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { const el = e.target as HTMLInputElement; const v = el.value.trim(); if (v && !tags.includes(v)) { void this.setTags(d.id, [...tags, v]); el.value = ""; } } }} />
      </div>`;
  }
  private submitFact(personId: number) {
    const labelEl = this.renderRoot.querySelector<HTMLInputElement>("#fact-label");
    const valueEl = this.renderRoot.querySelector<HTMLInputElement>("#fact-value");
    const value = valueEl?.value.trim();
    if (!value) return;
    void this.post(`/api/circle/person/${personId}/fact`, { value, label: labelEl?.value.trim() || null });
    if (labelEl) labelEl.value = ""; if (valueEl) valueEl.value = "";
  }

  // Things-3 circular check — same look as the goals key-result rows, so every
  // checkable in the cockpit speaks the same design language.
  private renderCheck(done: boolean, toggle: () => void) {
    return html`<button type="button"
      class="shrink-0 inline-flex items-center justify-center rounded-full transition-colors ${done ? "bg-accent border-accent" : "bg-transparent border-line hover:border-ink"}"
      style="width:16px;height:16px;border-width:1.5px;border-style:solid;"
      aria-label=${done ? "Mark not done" : "Mark done"}
      @click=${toggle}>
      ${done ? html`<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5 L6.5 12 L13 4.5" /></svg>` : nothing}
    </button>`;
  }

  private renderActions(d: PersonDetail) {
    const open = d.actions.filter((a) => a.done !== 1);
    const done = d.actions.filter((a) => a.done === 1);
    const shown = this.showCompletedActions ? [...open, ...done] : open;
    return html`
      <ul class="space-y-0.5">${shown.map((a) => html`
        <li class="flex items-center gap-2 group/a text-sm">
          ${this.renderCheck(a.done === 1, () => void this.patch(`/api/circle/action/${a.id}`, { done: a.done !== 1 }))}
          ${this.editingField === `action:${a.id}`
            ? html`<input type="text" class="flex-1 px-1 py-0 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink"
                .value=${a.body}
                @blur=${(e: Event) => { const v = (e.target as HTMLInputElement).value.trim(); if (v && v !== a.body) void this.patch(`/api/circle/action/${a.id}`, { body: v }); this.editingField = null; }}
                @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); else if (e.key === "Escape") this.editingField = null; }}
                @click=${(e: Event) => e.stopPropagation()} />`
            : html`<span class="flex-1 cursor-text ${a.done ? "line-through text-muted" : "text-ink"}" @click=${() => { this.editingField = `action:${a.id}`; }}>${a.body}</span>`}
          <button type="button" class="opacity-0 group-hover/a:opacity-100 text-muted hover:text-red-500 text-xs" @click=${() => void this.del(`/api/circle/action/${a.id}`)}>✕</button>
        </li>`)}</ul>
      ${this.editingField === "newaction"
        ? html`<div class="newaction-form flex gap-1.5 mt-1.5">
            <input id="action-body" type="text" placeholder="something you owe them…" class="flex-1 px-2 py-1 text-xs bg-surface border border-line rounded focus:outline-none focus:border-ink" autofocus
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") this.submitAction(d.id); else if (e.key === "Escape") this.editingField = null; }} />
            <button type="button" class="text-xs px-2 py-1 border border-line rounded hover:bg-hover" @click=${() => this.submitAction(d.id)}>Add</button>
          </div>`
        : html`<div class="flex items-center gap-4 ${open.length ? "mt-1.5" : ""}">
            <button type="button" class="text-xs text-muted hover:text-ink" @click=${() => { this.editingField = "newaction"; }}>+ add</button>
            ${done.length ? html`<button type="button" class="text-xs hover:text-ink ${this.showCompletedActions ? "text-ink" : "text-muted"}" @click=${() => { this.showCompletedActions = !this.showCompletedActions; }}>done (${done.length})</button>` : nothing}
          </div>`}`;
  }
  private submitAction(personId: number) {
    const el = this.renderRoot.querySelector<HTMLInputElement>("#action-body");
    const body = el?.value.trim();
    this.editingField = null;
    if (!body) return;
    void this.post(`/api/circle/person/${personId}/action`, { body });
  }
  private inlineField(label: string, value: string | null, onSave: (v: string) => void) {
    return html`
      <label class="block">
        <span class="text-[10px] text-muted">${label}</span>
        <input type="text" class="w-full px-2 py-1 text-sm bg-surface border border-line rounded focus:outline-none focus:border-ink"
          .value=${value ?? ""} @change=${(e: Event) => onSave((e.target as HTMLInputElement).value.trim())} />
      </label>`;
  }

  // ── READ-MODE displays (only what's filled renders; no inputs, no buttons) ──
  private readKeepingInTouch(d: PersonDetail) {
    if (!d.next_meet_date) return nothing;
    return html`<div class="px-4 pt-1 pb-2 text-xs text-muted">Next meet · ${this.fmtDate(d.next_meet_date, 0)}</div>`;
  }
  private readFacts(d: PersonDetail) {
    if (!d.facts.length) return nothing;
    const hard = d.facts.filter((f) => f.label);
    const bullets = d.facts.filter((f) => !f.label);
    return this.section("Details", html`
      ${hard.map((f) => html`<div class="flex gap-3 py-0.5 text-sm">
        <span class="text-[11px] text-muted w-28 shrink-0 pt-0.5">${f.label}</span>
        <span class="text-ink flex-1">${f.value}</span></div>`)}
      ${bullets.length ? html`<ul class="mt-1 space-y-0.5">${bullets.map((f) => html`<li class="text-sm text-ink flex gap-2"><span class="text-muted">•</span>${f.value}</li>`)}</ul>` : nothing}`);
  }
  private readTags(d: PersonDetail) {
    const tags = this.parseTags(d.tags);
    if (!tags.length) return nothing;
    return this.section("Tags", html`<div class="flex flex-wrap gap-1.5">${tags.map((t) => html`<span class="text-xs px-2 py-0.5 rounded-full bg-surface border border-line text-ink">${t}</span>`)}</div>`);
  }
  private readActions(d: PersonDetail) {
    if (!d.actions.length) return nothing;
    return this.section("Action items", html`<ul class="space-y-0.5">${d.actions.map((a) => html`
      <li class="flex items-center gap-2 text-sm">
        ${this.renderCheck(a.done === 1, () => void this.patch(`/api/circle/action/${a.id}`, { done: a.done !== 1 }))}
        <span class="${a.done ? "line-through text-muted" : "text-ink"}">${a.body}</span>
      </li>`)}</ul>`);
  }
  private readContact(d: PersonDetail) {
    const rows: Array<[string, string]> = [];
    if (d.email) rows.push(["Email", d.email]);
    if (d.phone) rows.push(["Phone", d.phone]);
    if (!rows.length) return nothing;
    return this.section("Details", html`${rows.map(([k, v]) => html`<div class="flex gap-3 py-0.5 text-sm"><span class="text-[11px] text-muted w-28 shrink-0 pt-0.5">${k}</span><span class="text-ink flex-1">${v}</span></div>`)}`);
  }

  // Click the avatar to open the photo menu (upload / paste URL / paste image).
  private renderDetailAvatar(d: PersonDetail) {
    return html`
      <div class="relative shrink-0">
        <button type="button" class="relative group/av w-16 h-16 rounded-full overflow-hidden block" title="Set photo" @click=${() => { this.photoMenuOpen = !this.photoMenuOpen; }}>
          ${d.photo
            ? html`<img src=${d.photo} alt="" class="w-16 h-16 rounded-full object-cover" />`
            : html`<span class="w-16 h-16 text-xl rounded-full grid place-items-center text-white font-semibold shadow-sm" style=${this.avatarStyle(d.name)}>${this.initials(d.name)}</span>`}
          <span class="absolute inset-0 rounded-full bg-black/45 text-white text-[10px] grid place-items-center opacity-0 group-hover/av:opacity-100 transition-opacity">${d.photo ? "Change" : "Photo"}</span>
        </button>
        <input id="photo-file" type="file" accept="image/*" class="hidden" @change=${(e: Event) => void this.onPhotoFile(d, e)} />
        ${this.photoMenuOpen ? this.renderPhotoMenu(d) : nothing}
      </div>`;
  }
  private renderPhotoMenu(d: PersonDetail) {
    return html`
      <div class="fixed inset-0 z-20" @click=${() => { this.photoMenuOpen = false; }}></div>
      <div class="absolute top-full left-0 mt-1.5 z-30 w-64 rounded-lg border border-line bg-bg shadow-lg p-3 text-sm" @click=${(e: Event) => e.stopPropagation()}>
        <button type="button" class="w-full text-left px-2 py-1.5 rounded hover:bg-hover text-ink" @click=${() => this.photoInput?.click()}>Upload from computer</button>
        <div class="my-2 text-[11px] text-muted text-center">or paste an image URL</div>
        <div class="flex gap-1.5">
          <input id="photo-url-input" type="text" placeholder="https://…" class="flex-1 min-w-0 px-2 py-1 text-xs bg-surface border border-line rounded focus:outline-none focus:border-ink"
            @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") void this.setPhotoFromUrl(d.id); }} />
          <button type="button" class="text-xs px-2 py-1 rounded bg-ink text-bg hover:opacity-90" @click=${() => void this.setPhotoFromUrl(d.id)}>Set</button>
        </div>
        <p class="text-[11px] text-muted mt-2">Tip: copy any image (⌘C) and press ⌘V right here.</p>
        ${d.photo ? html`<button type="button" class="text-xs text-muted hover:text-red-500 mt-2" @click=${() => { void this.patchPerson(d.id, { photo: null }); this.photoMenuOpen = false; }}>Remove photo</button>` : nothing}
      </div>`;
  }
  private async setPhotoFromUrl(personId: number): Promise<void> {
    const el = this.renderRoot.querySelector<HTMLInputElement>("#photo-url-input");
    const url = el?.value.trim();
    if (!url) return;
    try {
      const r = await fetch(`/api/circle/person/${personId}/photo-url`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url }) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); alert(`Couldn't use that image URL: ${(j as { error?: string }).error ?? r.status}`); return; }
      this.photoMenuOpen = false;
      await this.refresh();
    } catch { alert("Couldn't fetch that image URL."); }
  }

  // Inline click-to-edit text. Renders as plain text; click turns it into an
  // input that saves on blur (Enter commits, Esc cancels). Empty + a placeholder
  // shows a faint "+ add" hint; empty + no placeholder renders nothing.
  private editable(field: string, value: string | null, cls: string, save: (v: string) => void, placeholder = "") {
    if (this.editingField === field) {
      return html`<input type="text" class="inline-edit ${cls} bg-surface rounded px-1 -mx-1 ring-1 ring-ink focus:outline-none w-full"
        .value=${value ?? ""} autofocus
        @blur=${(e: Event) => { save((e.target as HTMLInputElement).value.trim()); this.editingField = null; }}
        @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); else if (e.key === "Escape") this.editingField = null; }} />`;
    }
    if (!value) {
      if (!placeholder) return nothing;
      return html`<span class="${cls} opacity-40 italic cursor-text hover:opacity-70 rounded px-1 -mx-1" @click=${() => { this.editingField = field; }}>${placeholder}</span>`;
    }
    return html`<span class="${cls} cursor-text hover:bg-hover rounded px-1 -mx-1 inline-block" @click=${() => { this.editingField = field; }}>${value}</span>`;
  }
  private onCircleSelect(d: PersonDetail, e: Event) {
    const v = (e.target as HTMLSelectElement).value;
    this.editingField = null;
    if (!v) return;
    if (v === "__new__") { this.creatingCircle = true; return; }
    void this.post(`/api/circle/person/${d.id}/circle`, { circle_id: Number(v) });
  }

  // Circle pills, top-right of the name row. One pill per membership (hover ✕
  // removes), plus a "+" that opens the add select / new-circle input.
  private detailCircles(d: PersonDetail): Array<{ id: number; name: string }> {
    if (d.circles?.length) return d.circles;
    return d.circle_id != null && d.circle_name ? [{ id: d.circle_id, name: d.circle_name }] : [];
  }
  private renderCirclePills(d: PersonDetail) {
    const member = this.detailCircles(d);
    const available = this.circles.filter((c) => !member.some((m) => m.id === c.id));
    return html`
      ${member.map((c) => html`<span class="group/pill inline-flex items-center text-xs px-2.5 py-0.5 rounded-full bg-surface border border-line text-ink">${c.name}
        <button type="button" class="w-0 overflow-hidden group-hover/pill:w-3.5 group-hover/pill:ml-0.5 transition-all text-muted hover:text-red-500" title="Remove from ${c.name}" @click=${() => void this.del(`/api/circle/person/${d.id}/circle/${c.id}`)}>✕</button></span>`)}
      ${this.editingField === "circle"
        ? html`<select class="inline-edit px-2 py-0.5 text-xs bg-surface border border-ink rounded-full focus:outline-none" autofocus @change=${(e: Event) => this.onCircleSelect(d, e)} @blur=${() => { this.editingField = null; }}>
            <option value="" selected disabled>add to…</option>
            ${available.map((c) => html`<option value=${c.id}>${c.name}</option>`)}
            <option value="__new__">+ New circle…</option>
          </select>`
        : this.creatingCircle
          ? html`<input type="text" placeholder="new circle" class="w-24 px-2 py-0.5 text-xs bg-surface border border-ink rounded-full focus:outline-none" autofocus
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") void this.createAndAssign(d.id, (e.target as HTMLInputElement).value); if (e.key === "Escape") this.creatingCircle = false; }}
              @blur=${() => { this.creatingCircle = false; }} />`
          : html`<button type="button" class="text-xs px-2 py-0.5 rounded-full border border-line text-muted hover:text-ink hover:bg-hover" title="Add to a circle" @click=${() => { this.editingField = "circle"; }}>${member.length ? "+" : "+ circle"}</button>`}`;
  }

  // The bio (About) — click to edit a multi-line textarea, saves on blur.
  private renderBio(d: PersonDetail) {
    if (this.editingField === "bio") {
      return html`<textarea rows="5" class="inline-edit w-full text-sm text-ink bg-surface rounded p-2 ring-1 ring-ink focus:outline-none leading-relaxed resize-y"
        .value=${d.bio ?? ""} autofocus
        @blur=${(e: Event) => { void this.patchPerson(d.id, { bio: (e.target as HTMLTextAreaElement).value.trim() || null }); this.editingField = null; }}>${d.bio ?? ""}</textarea>`;
    }
    if (!d.bio) {
      return html`<p class="text-sm opacity-40 italic cursor-text hover:opacity-70" @click=${() => { this.editingField = "bio"; }}>Add a note on who they are to you…</p>`;
    }
    return html`<p class="text-sm text-ink leading-relaxed whitespace-pre-wrap cursor-text hover:bg-hover rounded p-1 -m-1" @click=${() => { this.editingField = "bio"; }}>${d.bio}</p>`;
  }

  // Someone you only follow (every circle is an interest circle, id > 9) isn't
  // someone you meet — last met / next meet don't apply, so the row is hidden.
  private isFollowingOnly(d: PersonDetail): boolean {
    const cs = this.detailCircles(d);
    return cs.length > 0 && cs.every((c) => c.id > 9);
  }
  // Keeping-in-touch: just next meet — the one forward-looking, reminder-driving
  // date. Last talked/last met were dropped; a dated note captures "when we
  // last met" when it matters. Click-to-edit.
  private renderKit(d: PersonDetail) {
    if (this.isFollowingOnly(d)) return nothing;
    const iso = d.next_meet_date;
    const field = "nextmeet";
    const value = html`<button type="button" class="rounded px-1 -mx-1 hover:bg-hover ${iso ? "text-ink" : "text-muted/50"}"
        @click=${(e: Event) => void this.querySelector<ManaDatePicker>(`mana-date-picker[data-field="${field}"]`)?.show(e.currentTarget as Element)}>${iso ? this.fmtMeetDate(iso) : "—"}</button>
      <mana-date-picker headless clearable data-field=${field} label="Next meet" .value=${iso ?? ""}
        @change=${(e: Event) => void this.patchPerson(d.id, { next_meet_date: (e.target as ManaDatePicker).value || null })}></mana-date-picker>`;
    return html`<div>
      <span class="block text-[11px] text-muted">Next meet</span>
      <span class="block mt-0.5 text-sm leading-tight">${value}</span>
    </div>`;
  }

  // Soften a shouty all-caps label (e.g. "INTEREST") so the capitalize class
  // renders it as "Interest". Mixed-case labels (GitHub, LinkedIn) are left alone.
  private tidyLabel(s: string): string {
    return s === s.toUpperCase() && s !== s.toLowerCase() ? s.toLowerCase() : s;
  }

  // Details — flexible label/value list. Values click-to-edit; "+ add detail"
  // opens an inline label+value row. Empty list shows just the add affordance.
  private renderDetailsList(d: PersonDetail) {
    return html`
      ${d.facts.map((f) => html`
        <div class="flex gap-3 py-0.5 text-sm group/d items-start">
          ${f.label
            ? html`<span class="text-[11px] capitalize tracking-wide text-muted w-28 shrink-0 pt-1 cursor-text hover:text-ink" @click=${() => { this.editingField = `factlabel:${f.id}`; }}>${this.editingField === `factlabel:${f.id}`
                ? html`<input type="text" class="inline-edit w-full bg-surface ring-1 ring-ink rounded px-1 focus:outline-none text-ink normal-case" .value=${f.label} autofocus @blur=${(e: Event) => { void this.patch(`/api/circle/fact/${f.id}`, { label: (e.target as HTMLInputElement).value.trim() || null }); this.editingField = null; }} @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />`
                : this.tidyLabel(f.label)}</span>`
            : html`<span class="text-muted pt-0.5">•</span>`}
          <span class="flex-1 min-w-0">${this.editable(`fact:${f.id}`, f.value, "text-ink", (v) => v ? void this.patch(`/api/circle/fact/${f.id}`, { value: v }) : void this.del(`/api/circle/fact/${f.id}`))}</span>
          <button type="button" class="opacity-0 group-hover/d:opacity-100 text-muted hover:text-red-500 text-xs pt-1" @click=${() => void this.del(`/api/circle/fact/${f.id}`)}>✕</button>
        </div>`)}
      ${this.editingField === "newfact"
        ? html`<div class="newfact-form flex gap-1.5 mt-1.5">
            <input id="nf-label" type="text" placeholder="label" class="w-28 px-2 py-1 text-xs bg-surface border border-line rounded focus:outline-none focus:border-ink" />
            <input id="nf-value" type="text" placeholder="detail" class="flex-1 px-2 py-1 text-xs bg-surface border border-line rounded focus:outline-none focus:border-ink" autofocus
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") this.submitNewFact(d.id); else if (e.key === "Escape") this.editingField = null; }} />
            <button type="button" class="text-xs px-2 py-1 border border-line rounded hover:bg-hover" @click=${() => this.submitNewFact(d.id)}>Add</button>
          </div>`
        : html`<button type="button" class="text-xs text-muted hover:text-ink mt-1.5" @click=${() => { this.editingField = "newfact"; }}>+ add detail</button>`}`;
  }
  private submitNewFact(personId: number) {
    const labelEl = this.renderRoot.querySelector<HTMLInputElement>("#nf-label");
    const valueEl = this.renderRoot.querySelector<HTMLInputElement>("#nf-value");
    const value = valueEl?.value.trim();
    if (!value) { this.editingField = null; return; }
    void this.post(`/api/circle/person/${personId}/fact`, { value, label: labelEl?.value.trim() || null });
    this.editingField = null;
  }

  private renderDetailBody(d: PersonDetail) {
    return html`
      <div class="px-4 py-4 flex items-start gap-3">
        ${this.renderDetailAvatar(d)}
        <div class="min-w-0 flex-1">
          <div class="flex items-start justify-between gap-2">
            <div class="text-lg font-semibold text-ink min-w-0">${this.editable("name", d.name, "text-lg font-semibold text-ink", (v) => v && void this.patchPerson(d.id, { name: v }))}</div>
            <div class="flex flex-wrap items-center justify-end gap-1 shrink-0 pt-1">${this.renderCirclePills(d)}</div>
          </div>
          <div class="text-sm text-muted">${this.editable("location", d.location, "text-sm text-muted", (v) => void this.patchPerson(d.id, { location: v || null }), "+ add address")}</div>
          <div class="text-sm text-muted">${this.editable("title", d.title, "text-sm text-muted", (v) => void this.patchPerson(d.id, { title: v || null }), "+ what they do")}</div>
          ${d.company || this.editingField === "company" ? html`<div class="text-sm text-muted">${this.editable("company", d.company, "text-sm text-muted", (v) => void this.patchPerson(d.id, { company: v || null }))}</div>` : nothing}
        </div>
      </div>

      ${this.isFollowingOnly(d) ? nothing : html`<div class="px-4 pb-1">${this.renderKit(d)}</div>`}

      ${this.section("Action items", this.renderActions(d))}

      ${this.section("Notes", html`
        ${this.editingNote === "new" ? this.renderNewNoteCard() : nothing}
        ${d.notes.length === 0 && this.editingNote !== "new" ? html`<p class="text-xs text-muted italic">No notes yet.</p>` : nothing}
        ${d.notes.map((n) => this.renderNoteCard(d, n))}
      `, html`<button type="button" class="text-xs text-ink hover:underline" @click=${() => { this.editingNote = "new"; }}>+ New note</button>`)}

      ${this.collapsibleSection("Details", this.detailsOpen, () => { this.detailsOpen = !this.detailsOpen; }, html`
        <div class="mb-3">
          <span class="block text-[11px] text-muted mb-1">About</span>
          ${this.renderBio(d)}
        </div>
        ${this.renderDetailsList(d)}
        <div class="mt-4">
          <button type="button" class="text-xs text-muted/60 hover:text-red-500" @click=${() => void this.removePerson(d)}>Remove contact</button>
        </div>
      `)}`;
  }

  private renderSettingsPanel() {
    if (!this.settingsOpen) return nothing;
    return html`
      <div class="fixed inset-0 z-30" @click=${() => { this.settingsOpen = false; }}></div>
      <div class="absolute right-3 top-12 z-40 w-56 rounded-lg border border-line bg-bg shadow-lg p-2 text-sm" @click=${(e: Event) => e.stopPropagation()}>
        <div class="px-2 py-1 text-[11px] font-medium tracking-wide text-muted">Circles settings</div>
        <button type="button" class="w-full text-left px-2 py-1.5 rounded hover:bg-hover text-muted cursor-default">Import contacts · soon</button>
        <button type="button" class="w-full text-left px-2 py-1.5 rounded hover:bg-hover text-muted cursor-default">Manage circles · soon</button>
      </div>`;
  }

  private renderDetail() {
    const d = this.detail;
    if (!d) return html`<div class="flex-1 grid place-items-center text-muted text-sm">Loading…</div>`;
    return html`
      <header class="relative px-3 py-2.5 shrink-0 flex items-center justify-between gap-2">
        <button type="button" class="text-base text-ink hover:bg-hover flex items-center gap-1 px-2 py-1 -ml-1 rounded" @click=${() => this.back()}>‹ All</button>
        <button type="button" class="text-muted hover:text-ink p-1.5 rounded hover:bg-hover" title="Settings" @click=${() => { this.settingsOpen = !this.settingsOpen; }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
        </button>
        ${this.renderSettingsPanel()}
      </header>
      <div class="flex-1 min-h-0 overflow-y-auto">
        ${this.renderDetailBody(d)}
      </div>`;
  }

  // ── REVIEW VIEW (confirm queue, in-pane) ─────────────────────────────────────────
  private async openReview(): Promise<void> {
    try { const r = await fetch("/api/circle/pending"); if (r.ok) this.pending = ((await r.json()) as { pending: Pending[] }).pending; } catch {}
    this.view = "review";
  }
  private async confirmPending(id: number, personId: number | null): Promise<void> {
    await fetch(`/api/circle/pending/${id}/confirm`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ person_id: personId }) });
    this.pending = this.pending.filter((x) => x.id !== id);
    await this.refresh();
    if (this.pending.length === 0) this.view = "list";
  }
  private async rejectPending(id: number): Promise<void> {
    await this.del(`/api/circle/pending/${id}`);
    this.pending = this.pending.filter((x) => x.id !== id);
    if (this.pending.length === 0) this.view = "list";
  }
  private renderReview() {
    return html`
      <header class="px-3 py-2.5 border-b border-line shrink-0 flex items-center gap-2">
        <button type="button" class="text-sm text-muted hover:text-ink flex items-center gap-1 px-1.5 py-1 rounded hover:bg-hover" @click=${() => { this.view = "list"; }}>‹ All</button>
        <span class="text-sm text-ink font-medium">Confirm what I picked up</span>
      </header>
      <div class="flex-1 min-h-0 overflow-y-auto px-4 py-3">
        ${this.pending.length === 0 ? html`<p class="text-sm text-muted">Nothing to confirm.</p>` : nothing}
        <ul class="space-y-3">${this.pending.map((q) => {
          // A 'person' proposal creates a brand-new contact (no attribution
          // picker); other kinds attach to an existing person, so they show one.
          const isNewPerson = q.target_kind === "person";
          const needsWho = q.person_id == null && !isNewPerson;
          return html`
          <li class="border border-line rounded-lg p-3">
            ${isNewPerson ? html`<p class="text-sm font-medium text-ink mb-0.5">Add ${q.person_hint ?? "this person"} to your circle?</p>` : nothing}
            <p class="text-sm ${isNewPerson ? "text-muted" : "text-ink"} mb-2">${q.suggestion}</p>
            ${needsWho ? html`
              <div class="flex items-center gap-1.5 mb-2">
                <span class="text-[10px] tracking-wide text-muted">Who?</span>
                <select id=${`pend-${q.id}`} class="flex-1 px-2 py-1 text-xs bg-surface border border-line rounded focus:outline-none focus:border-ink">
                  <option value="">pick a person…</option>
                  ${this.people.map((p) => html`<option value=${p.id}>${p.name}</option>`)}
                </select>
              </div>` : nothing}
            <div class="flex justify-end gap-2">
              <button type="button" class="text-xs px-2.5 py-1 text-muted hover:text-red-500" @click=${() => void this.rejectPending(q.id)}>${isNewPerson ? "Not now" : "No"}</button>
              <button type="button" class="text-xs px-3 py-1 rounded bg-ink text-bg hover:opacity-90" @click=${() => {
                const sel = this.renderRoot.querySelector<HTMLSelectElement>(`#pend-${q.id}`);
                const pid = q.person_id ?? (sel?.value ? Number(sel.value) : null);
                if (needsWho && pid == null) { alert("Pick a person first."); return; }
                void this.confirmPending(q.id, pid);
              }}>${isNewPerson ? "Add" : "Yes"}</button>
            </div>
          </li>`;
        })}</ul>
      </div>`;
  }

  override render() {
    return html`<div class="flex flex-col h-full">
      ${this.view === "detail" ? this.renderDetail() : this.view === "review" ? this.renderReview() : this.renderList()}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap { "circle-section": CircleSection; }
}
