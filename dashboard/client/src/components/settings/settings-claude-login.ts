// Settings › General: Claude sign-in. When the Pro's Claude login expires,
// Mana's chat stops answering; this signs it in again from here (open the
// link, paste the code back) instead of an SSH session. Owner only, and
// never in public Mana. When the owner file runs Claude on an API key, or
// turns it off, there's no sign-in, and the row says so.

import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { get, post } from "@/api/client";

interface Status { loggedIn: boolean; email?: string; plan?: string; pending: boolean; dev?: boolean; mode?: "subscription" | "api-key" | "off" }

const BTN = "inline-flex items-center px-3 py-1.5 rounded border border-line text-sm text-ink cursor-pointer hover:bg-hover disabled:opacity-50 disabled:cursor-default";
const plan = (p?: string) => (p ? ` (${p[0]!.toUpperCase()}${p.slice(1)})` : "");

@customElement("settings-claude-login")
export class SettingsClaudeLogin extends TailwindElement {
  @state() private status: Status | null = null;
  @state() private url = "";
  @state() private code = "";
  @state() private busy = false;
  @state() private message = "";
  @state() private failed = false;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try { this.status = await get<Status>("/api/claude-login"); }
    catch { this.status = null; this.message = "Couldn't check Claude's sign-in."; this.failed = true; }
  }

  private async start(): Promise<void> {
    this.busy = true; this.message = ""; this.failed = false; this.code = "";
    try {
      this.url = (await post<{ url: string }>("/api/claude-login/start")).url;
      window.open(this.url, "_blank", "noopener,noreferrer");
    } catch (e) {
      this.message = e instanceof Error ? e.message : "Couldn't start the sign-in."; this.failed = true;
    } finally { this.busy = false; }
  }

  private async finish(): Promise<void> {
    if (!this.code.trim()) return;
    this.busy = true; this.message = "";
    try {
      const r = await post<{ ok: boolean; message: string }>("/api/claude-login/code", { code: this.code });
      this.message = r.message; this.failed = !r.ok;
      if (r.ok) { this.url = ""; this.code = ""; }
      await this.load();
    } catch (e) {
      this.message = e instanceof Error ? e.message : "Sign-in failed."; this.failed = true;
    } finally { this.busy = false; }
  }

  private describe(): string {
    const s = this.status;
    if (!s) return "Checking…";
    if (s.dev) return "Runs on production only: dev starts no Claude.";
    if (s.mode === "api-key") return "Runs on an API key from the owner file, so there's no sign-in.";
    if (s.mode === "off") return "Off: the owner file turns Claude off in this Mana.";
    if (s.loggedIn) return `Signed in${s.email ? ` as ${s.email}` : ""}${plan(s.plan)}. Sign in again when Mana's chat says its login expired.`;
    return "Signed out: Mana's chat can't answer until you sign in.";
  }

  override render() {
    const s = this.status;
    return html`
      <div class="set-row py-5 border-b border-line">
        <div class="flex items-start justify-between gap-6">
          <div class="flex-1">
            <div class="font-semibold text-ink">Claude sign-in</div>
            <div class="text-sm text-muted mt-0.5">${this.describe()}</div>
          </div>
          ${s?.mode === "api-key" || s?.mode === "off" ? nothing : html`
          <div class="shrink-0 flex items-center">
            <button type="button" class=${BTN} ?disabled=${this.busy || !s || !!s.dev} @click=${() => void this.start()}>
              ${s?.loggedIn ? "Sign in again" : "Sign in"}
            </button>
          </div>`}
        </div>
        ${this.url ? html`
          <div class="mt-4 grid gap-3 text-sm">
            <div class="text-muted">
              1. Sign in on the page that opened. <a class="text-ink underline" href=${this.url} target="_blank" rel="noopener noreferrer">Open it again</a>
            </div>
            <form class="flex gap-2 items-center" @submit=${(e: Event) => { e.preventDefault(); void this.finish(); }}>
              <span class="text-muted shrink-0">2. Paste the code</span>
              <input class="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-line bg-surface text-ink" autocomplete="off" spellcheck="false"
                aria-label="Code from the sign-in page" .value=${this.code} @input=${(e: Event) => { this.code = (e.target as HTMLInputElement).value; }} />
              <button type="submit" class=${BTN} ?disabled=${this.busy || !this.code.trim()}>Finish</button>
            </form>
          </div>` : nothing}
        ${this.message ? html`<div class="mt-3 text-sm ${this.failed ? "text-nsc-red" : "text-nsc-green"}" role="status">${this.message}</div>` : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "settings-claude-login": SettingsClaudeLogin;
  }
}
