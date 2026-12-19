// Members (owner only): who can sign in to Mana, and whether Mana's AI runs
// for them. Backed by /api/members; the server's Members list is what both
// doors (Google sign-in and Tailscale) check, so this page is the real switch.
//
// Layout follows Mana's design rules: add button above the card, a
// table of people with your own row first, status as pills only when it's the
// surprise, removed people folded away rather than deleted, and every change
// to a person made in their dialog, with Remove access behind a confirm.

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/sc-dialog";
import "@/components/ui/sc-toggle";
import "@/components/ui/sc-icon";

export interface Member {
  login: string;
  name: string;
  ai: "on" | "off";
  status: "active" | "removed";
  addedAt: number;
  removedAt: number | null;
  lastSeen: number | null;
  lastDoor: "google" | "tailscale" | null;
}

interface MembersResponse {
  owner: { login: string; name: string };
  members: Member[];
  signInUrl: string;
}

// One control scale: 32px, text-sm, rounded-full. Fill tells primary from secondary.
const BTN = "h-8 px-3.5 inline-flex items-center justify-center gap-1.5 rounded-full text-sm font-medium transition-colors duration-[120ms] disabled:opacity-50 disabled:pointer-events-none";
const BTN_PRIMARY = `${BTN} bg-ink text-surface hover:opacity-85`;
const BTN_SECONDARY = `${BTN} bg-surface text-ink ring-1 ring-line shadow-card hover:bg-hover`;
const BTN_DANGER_QUIET = `${BTN} text-ink-2 hover:text-[#dc2626] hover:bg-[#dc2626]/10`;
const BTN_DANGER = `${BTN} bg-[#dc2626] text-white hover:bg-[#b91c1c]`;
const FIELD = "h-9 w-full px-3 rounded-lg bg-surface text-sm text-ink ring-1 ring-line placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-ink/40";
const PILL = "inline-flex items-center gap-1.5 h-5 px-2 rounded-full text-xs font-medium shrink-0";

// No name yet: the email is the name, in full, so nobody reads as a stranger.
const displayName = (m: Pick<Member, "name" | "login">): string => m.name || m.login;

function fmtDate(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function fmtSeen(ts: number | null): string {
  if (!ts) return "";
  const mins = Math.floor((Date.now() / 1000 - ts) / 60);
  if (mins < 2) return "Now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 60 * 24) return `${Math.floor(mins / 60)}h ago`;
  if (mins < 60 * 24 * 7) return `${Math.floor(mins / (60 * 24))}d ago`;
  return fmtDate(ts);
}

async function send(method: string, url: string, body?: unknown): Promise<{ member: Member }> {
  const r = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await r.json().catch(() => ({}))) as { member?: Member; error?: string };
  if (!r.ok || !data.member) throw new Error(data.error || "Something went wrong. Try again.");
  return { member: data.member };
}

const patchMember = (login: string, patch: Partial<Pick<Member, "name" | "ai" | "status">>) =>
  send("PATCH", `/api/members/${encodeURIComponent(login)}`, patch).then((r) => r.member);

function avatar(name: string) {
  return html`<span class="shrink-0 inline-flex items-center justify-center w-7 h-7 rounded-full bg-hover text-xs font-semibold text-ink">${(name || "?").slice(0, 1).toUpperCase()}</span>`;
}

@customElement("members-section")
export class MembersSection extends TailwindElement {
  @state() private data: MembersResponse | null = null;
  @state() private failed = false;
  @state() private showRemoved = false;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.refresh();
  }

  private async refresh(): Promise<void> {
    try {
      const r = await fetch("/api/members");
      if (!r.ok) throw new Error(String(r.status));
      this.data = (await r.json()) as MembersResponse;
      this.failed = false;
    } catch {
      this.failed = !this.data;
    }
  }

  private openAdd(): void {
    const el = document.createElement("member-add-dialog");
    el.signInUrl = this.data?.signInUrl || location.origin;
    el.addEventListener("member-changed", () => void this.refresh());
    document.body.append(el);
  }

  private openMember(m: Member): void {
    const el = document.createElement("member-dialog");
    el.member = m;
    el.signInUrl = this.data?.signInUrl || location.origin;
    el.addEventListener("member-changed", () => void this.refresh());
    document.body.append(el);
  }

  private renderRow(m: Member) {
    const name = displayName(m);
    const removed = m.status === "removed";
    const pending = !removed && !m.lastSeen;
    const open = () => this.openMember(m);
    return html`
      <tr
        class="group cursor-pointer hover:bg-hover focus-visible:bg-hover outline-none"
        tabindex="0"
        @click=${open}
        @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } }}
      >
        <td class="py-2.5 pr-3">
          <div class="flex items-center gap-3 min-w-0">
            ${avatar(name)}
            <div class="min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-2">
              <span class="text-sm text-ink truncate group-hover:underline underline-offset-2">${name}</span>
              ${m.name ? html`<span class="text-sm text-ink truncate">${m.login}</span>` : nothing}
            </div>
            ${pending ? html`<span class="${PILL} bg-warn/12 text-warn"><span class="w-1.5 h-1.5 rounded-full bg-warn"></span>Not signed in yet</span>` : nothing}
            ${!removed && m.ai === "off" ? html`<span class="${PILL} bg-ink/6 text-ink-2">AI off</span>` : nothing}
          </div>
        </td>
        <td class="py-2.5 text-sm text-muted text-right whitespace-nowrap">
          ${removed ? (m.removedAt ? fmtDate(m.removedAt) : "") : fmtSeen(m.lastSeen)}
        </td>
      </tr>
    `;
  }

  private renderTable(rows: Member[], withOwner: boolean) {
    const owner = this.data?.owner;
    return html`
      <div class="mana-card px-4">
        <table class="w-full sm:table-fixed">
          <colgroup><col class="sm:w-[75%]" /><col class="sm:w-[25%]" /></colgroup>
          <thead>
            <tr>
              <th class="pt-3.5 pb-2 text-left text-sm font-semibold text-ink-2">Name</th>
              <th class="pt-3.5 pb-2 text-right text-sm font-semibold text-ink-2">${withOwner ? "Last seen" : "Removed"}</th>
            </tr>
          </thead>
          <tbody class="[&>tr>td]:border-t-[0.5px] [&>tr>td]:border-line">
            ${withOwner && owner
              ? html`<tr>
                  <td class="py-2.5 pr-3">
                    <div class="flex items-center gap-3 min-w-0">
                      ${avatar(owner.name || owner.login)}
                      <div class="min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-2">
                        <span class="text-sm text-ink truncate">${owner.name || owner.login}</span>
                        <span class="text-sm text-ink truncate">${owner.login}</span>
                      </div>
                      <span class="${PILL} bg-ink/6 text-ink-2">You</span>
                    </div>
                  </td>
                  <td></td>
                </tr>`
              : nothing}
            ${rows.map((m) => this.renderRow(m))}
          </tbody>
        </table>
      </div>
    `;
  }

  override render() {
    const all = this.data?.members ?? [];
    const active = all.filter((m) => m.status === "active");
    const removed = all.filter((m) => m.status === "removed");
    return html`
      <div class="flex-1 min-h-0 overflow-y-auto">
        <div class="mx-auto w-full max-w-[58rem] px-4 py-5 space-y-3">
          <div class="flex justify-end">
            <button type="button" class=${BTN_PRIMARY} @click=${() => this.openAdd()}>
              <sc-icon name="lucide-plus" class="w-4 h-4"></sc-icon>Add member
            </button>
          </div>

          ${this.failed
            ? html`<div class="mana-card px-4 py-3 text-sm text-ink">Couldn't load members. <button type="button" class="underline underline-offset-2" @click=${() => void this.refresh()}>Try again</button></div>`
            : !this.data
              ? html`<div class="mana-card px-4 py-3"><div class="h-5 rounded bg-hover animate-pulse"></div></div>`
              : this.renderTable(active, true)}

          ${removed.length
            ? html`
                <button type="button" class="text-sm text-muted hover:text-ink px-1" @click=${() => { this.showRemoved = !this.showRemoved; }}>
                  ${this.showRemoved ? "Hide removed" : `Show ${removed.length} removed`}
                </button>
                ${this.showRemoved ? this.renderTable(removed, false) : nothing}
              `
            : nothing}
        </div>
      </div>
    `;
  }
}

// ── Add member ────────────────────────────────────────────────────────────────

@customElement("member-add-dialog")
export class MemberAddDialog extends TailwindElement {
  @property({ attribute: false }) signInUrl = "";
  @state() private email = "";
  @state() private name = "";
  @state() private ai = true;
  @state() private busy = false;
  @state() private error = "";
  @state() private added: Member | null = null;
  @state() private copied = false;

  private close(): void {
    if (!this.busy) this.remove();
  }

  override firstUpdated(): void {
    requestAnimationFrame(() => this.querySelector<HTMLInputElement>("input[name=email]")?.focus());
  }

  private async submit(): Promise<void> {
    if (this.busy || !this.email.trim()) return;
    this.busy = true;
    this.error = "";
    try {
      const { member } = await send("POST", "/api/members", { email: this.email, name: this.name, ai: this.ai ? "on" : "off" });
      this.added = member;
      this.dispatchEvent(new CustomEvent("member-changed"));
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.busy = false;
    }
  }

  private async copyUrl(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.signInUrl);
      this.copied = true;
      setTimeout(() => { this.copied = false; }, 2000);
    } catch { /* clipboard needs a secure context; the link is on screen to copy by hand */ }
  }

  private renderAdded(m: Member) {
    const host = this.signInUrl.replace(/^https?:\/\//, "");
    return html`<sc-dialog label="${displayName(m)} can sign in now" open @sc-hide=${this.close}>
      <div class="space-y-3 text-sm text-ink">
        <p>Send them this link. They sign in with the Google account for <span class="font-medium">${m.login}</span>.</p>
        <div class="flex items-center gap-2">
          <span class="flex-1 min-w-0 h-9 px-3 inline-flex items-center rounded-lg bg-hover truncate">${host}</span>
          <button type="button" class=${BTN_SECONDARY} @click=${() => void this.copyUrl()}>
            <sc-icon name="lucide-${this.copied ? "check" : "copy"}" class="w-4 h-4"></sc-icon>${this.copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
      <div slot="footer" class="flex justify-end">
        <button type="button" class=${BTN_PRIMARY} @click=${() => this.close()}>Done</button>
      </div>
    </sc-dialog>`;
  }

  override render() {
    if (this.added) return this.renderAdded(this.added);
    const onEnter = (e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); void this.submit(); } };
    return html`<sc-dialog label="Add member" open @sc-hide=${this.close}>
      <div class="space-y-4">
        <label class="block space-y-1.5">
          <span class="text-sm font-medium text-ink-2">Email</span>
          <input name="email" type="email" autocomplete="off" placeholder="name@gmail.com" class=${FIELD}
            .value=${this.email} @input=${(e: Event) => { this.email = (e.target as HTMLInputElement).value; this.error = ""; }} @keydown=${onEnter} />
        </label>
        <label class="block space-y-1.5">
          <span class="text-sm font-medium text-ink-2">Name</span>
          <input name="name" type="text" autocomplete="off" placeholder="Optional" class=${FIELD}
            .value=${this.name} @input=${(e: Event) => { this.name = (e.target as HTMLInputElement).value; }} @keydown=${onEnter} />
        </label>
        <div class="flex items-center justify-between gap-4">
          <span class="text-sm text-ink">Uses your AI subscription</span>
          <sc-toggle .checked=${this.ai} @sc-change=${(e: CustomEvent<{ checked: boolean }>) => { this.ai = e.detail.checked; }}></sc-toggle>
        </div>
        ${this.error ? html`<p class="text-sm text-[#dc2626]">${this.error}</p>` : nothing}
      </div>
      <div slot="footer" class="flex justify-end gap-2">
        <button type="button" class=${BTN_SECONDARY} @click=${() => this.close()}>Cancel</button>
        <button type="button" class=${BTN_PRIMARY} ?disabled=${this.busy || !this.email.trim()} @click=${() => void this.submit()}>
          ${this.busy ? "Adding…" : "Add member"}
        </button>
      </div>
    </sc-dialog>`;
  }
}

// ── One member ────────────────────────────────────────────────────────────────
// Everything about a person changes here, saved as you go. Remove access sits
// in the footer, away from the list, behind its own confirm.

@customElement("member-dialog")
export class MemberDialog extends TailwindElement {
  @property({ attribute: false }) member: Member | null = null;
  @property({ attribute: false }) signInUrl = "";
  @state() private saving = false;
  @state() private saved = false;
  @state() private error = "";
  @state() private confirming = false;

  private close(): void {
    if (!this.saving) this.remove();
  }

  private async save(patch: Partial<Pick<Member, "name" | "ai" | "status">>): Promise<boolean> {
    if (!this.member) return false;
    this.saving = true;
    this.error = "";
    try {
      this.member = await patchMember(this.member.login, patch);
      this.saved = true;
      setTimeout(() => { this.saved = false; }, 1500);
      this.dispatchEvent(new CustomEvent("member-changed"));
      return true;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      return false;
    } finally {
      this.saving = false;
    }
  }

  private saveName(e: Event): void {
    const input = e.target as HTMLInputElement;
    const next = input.value.trim().replace(/\s+/g, " ");
    if (!this.member || next === this.member.name) return;
    void this.save({ name: next });
  }

  private renderConfirm(m: Member) {
    const name = displayName(m);
    return html`<sc-dialog label="Remove ${name}?" open @sc-hide=${() => { this.confirming = false; }}>
      <p class="text-sm text-ink leading-relaxed">${name} won't be able to sign in on any device. Their notes, goals and chats stay, and adding them back restores everything.</p>
      <div slot="footer" class="flex justify-end gap-2">
        <button type="button" class=${BTN_SECONDARY} autofocus @click=${() => { this.confirming = false; }}>Cancel</button>
        <button type="button" class=${BTN_DANGER} ?disabled=${this.saving}
          @click=${async () => { if (await this.save({ status: "removed" })) this.remove(); }}>
          ${this.saving ? "Removing…" : "Remove access"}
        </button>
      </div>
    </sc-dialog>`;
  }

  override render() {
    const m = this.member;
    if (!m) return nothing;
    if (this.confirming) return this.renderConfirm(m);
    const removed = m.status === "removed";
    const seen = m.lastSeen
      ? `${fmtSeen(m.lastSeen)}${m.lastDoor ? ` via ${m.lastDoor === "google" ? "Google" : "Tailscale"}` : ""}`
      : "";
    return html`<sc-dialog label=${displayName(m)} open @sc-hide=${this.close}>
      <div class="space-y-4">
        <dl class="grid grid-cols-[7rem_1fr] gap-x-4 gap-y-3 items-center text-sm">
          <dt class="text-ink-2">Name</dt>
          <dd>
            <input type="text" placeholder="Add a name"
              class="w-full h-8 -mx-2 px-2 rounded-lg bg-transparent text-ink ring-0 hover:ring-1 hover:ring-line focus:ring-2 focus:ring-ink/40 focus:bg-surface focus:outline-none placeholder:text-muted"
              .value=${m.name} ?disabled=${removed}
              @blur=${(e: Event) => this.saveName(e)}
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
          </dd>
          <dt class="text-ink-2">Email</dt>
          <dd class="text-ink truncate">${m.login}</dd>
          ${removed
            ? nothing
            : html`<dt class="text-ink-2">AI</dt>
                <dd class="flex items-center justify-between gap-3">
                  <span class="text-ink">Uses your AI subscription</span>
                  <sc-toggle .checked=${m.ai === "on"} ?disabled=${this.saving}
                    @sc-change=${(e: CustomEvent<{ checked: boolean }>) => void this.save({ ai: e.detail.checked ? "on" : "off" })}></sc-toggle>
                </dd>`}
          <dt class="text-ink-2">Last seen</dt>
          <dd class=${seen ? "text-ink" : "text-muted"}>${seen || "Not signed in yet"}</dd>
          <dt class="text-ink-2">${removed ? "Removed" : "Added"}</dt>
          <dd class="text-ink">${fmtDate(removed && m.removedAt ? m.removedAt : m.addedAt)}</dd>
        </dl>
        ${this.error ? html`<p class="text-sm text-[#dc2626]">${this.error}</p>` : nothing}
      </div>
      <div slot="footer" class="w-full flex items-center justify-between gap-2">
        ${removed
          ? html`<span></span>`
          : html`<button type="button" class=${BTN_DANGER_QUIET} @click=${() => { this.confirming = true; }}>Remove access</button>`}
        <div class="flex items-center gap-3">
          <span class="text-sm text-muted" aria-live="polite">${this.saving ? "Saving…" : this.saved ? "Saved" : ""}</span>
          ${removed
            ? html`<button type="button" class=${BTN_PRIMARY} ?disabled=${this.saving}
                @click=${async () => { if (await this.save({ status: "active" })) this.remove(); }}>Restore access</button>`
            : html`<button type="button" class=${BTN_PRIMARY} @click=${() => this.close()}>Done</button>`}
        </div>
      </div>
    </sc-dialog>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "members-section": MembersSection;
    "member-add-dialog": MemberAddDialog;
    "member-dialog": MemberDialog;
  }
}
