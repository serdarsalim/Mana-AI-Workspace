// Settings → Memory. Shows what Mana remembers about you and the nightly
// reflection that keeps it current. As of the one-pass distill change there's
// no review/approval step: each night Mana reads the day's chats and folds
// what it learned straight into these files. This tab is where you read them.

import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { marked } from "marked";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/sc-dialog";
import "./settings-memory-recent";

// Shown in the "about memory" dialog behind the ⓘ next to the heading.
const remembersLine = `This is everything Mana remembers about you. Each night it reads back through the day's conversations and adds what it learned, on its own, and your agents save what they learn while working with you. You don't have to approve anything: correct or forget a fact under Saved lately. Only you can see your own memory.`;

// Shown in the "about these notes" dialog behind the ⓘ next to the heading.
const notesLine = `Tap any note to read it. The nightly reflection and your agents add to these notes. Nothing is ever deleted.`;

interface MemoryStatus {
  enabled: boolean;
  lastRun: string | null;
  lastStatus: string | null;
}

interface MemoryFile {
  name: string;
  relPath: string;
  sizeBytes: number;
  modifiedAt: number;
  group: string;
}

// Display order + a one-line plain-English description per group.
const GROUPS: Array<{ key: string; label: string; blurb: string }> = [
  { key: "Profile", label: "Who you are", blurb: "The picture Mana keeps of how you think, what you care about, and what wears on you." },
  { key: "Patterns", label: "Patterns", blurb: "Behaviors Mana has seen often enough to name, so it can work with you better." },
  { key: "Decisions", label: "Decisions", blurb: "Things you actually committed to, with the date and what you said." },
  { key: "Observations", label: "Notable moments", blurb: "Small things worth remembering, kept one file per month." },
];

@customElement("settings-memory")
export class SettingsMemory extends TailwindElement {
  @state() private status: MemoryStatus | null = null;
  @state() private files: MemoryFile[] = [];
  @state() private running = false;
  @state() private viewing: { title: string; relPath: string; content: string } | null = null;
  @state() private editing = false;
  @state() private draft = "";
  @state() private saving = false;
  @state() private aboutOpen = false;
  @state() private aboutNotesOpen = false;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.refresh();
  }

  private async refresh(): Promise<void> {
    try {
      const [s, f] = await Promise.all([
        fetch("/api/memory/status").then((r) => (r.ok ? r.json() : null)),
        fetch("/api/memory/files").then((r) => (r.ok ? r.json() : null)),
      ]);
      if (s) this.status = s as MemoryStatus;
      if (f) this.files = (f as { files: MemoryFile[] }).files;
    } catch {}
  }

  private async toggle(e: Event): Promise<void> {
    const next = (e.target as HTMLInputElement).checked;
    try {
      await fetch("/api/memory/toggle", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
    } finally {
      void this.refresh();
    }
  }

  private async runNow(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await fetch("/api/memory/run-now", { method: "POST" });
      // Reflection runs ~10-60s; poll a few times so the updated files and
      // timestamp appear without a manual refresh.
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        await this.refresh();
      }
    } finally {
      this.running = false;
    }
  }

  private async openFile(f: MemoryFile): Promise<void> {
    try {
      const r = await fetch(`/api/memory/files/${encodeURIComponent(f.relPath)}`);
      if (r.ok) {
        const j = (await r.json()) as { content: string };
        this.editing = false;
        this.viewing = { title: this.prettyName(f), relPath: f.relPath, content: j.content };
      }
    } catch {}
  }

  private startEdit(): void {
    if (!this.viewing) return;
    this.draft = this.viewing.content;
    this.editing = true;
  }

  private closeViewer(): void {
    this.viewing = null;
    this.editing = false;
  }

  private async saveEdit(): Promise<void> {
    if (!this.viewing || this.saving) return;
    this.saving = true;
    try {
      const r = await fetch(`/api/memory/files/${encodeURIComponent(this.viewing.relPath)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: this.draft }),
      });
      if (r.ok) {
        this.viewing = { ...this.viewing, content: this.draft };
        this.editing = false;
        await this.refresh();
      }
    } finally {
      this.saving = false;
    }
  }

  private formatTs(ts: string | null): string {
    if (!ts) return "never";
    const n = Number(ts);
    if (!Number.isFinite(n)) return "never";
    return new Date(n * 1000).toLocaleString();
  }

  // The stored status string is plumbing ("ok: 3598B merged → file.md", or an
  // error). Translate it to one human line — never show a file path.
  private statusLine(status: string | null): string | null {
    if (!status) return null;
    if (status.startsWith("error")) {
      return `Last run hit a problem: ${status.replace(/^error:\s*/, "")}`;
    }
    if (/no work|no messages/.test(status)) return "Last run found nothing new to add.";
    const kb = /(\d+)B/.exec(status);
    if (kb && kb[1]) return `Last run added ${(Number(kb[1]) / 1024).toFixed(1)} KB to your memory.`;
    return "Last run saved successfully.";
  }

  override render() {
    const s = this.status;
    if (!s) return html`<p class="text-muted text-xs">Loading…</p>`;
    const previewOpen = this.viewing != null;
    return html`
      <div class="space-y-5 text-sm pb-24">
        <section class="max-w-2xl space-y-4">
          <div class="flex items-center gap-2">
            <h2 class="text-base font-semibold">Memory</h2>
            <button
              type="button"
              class="text-muted hover:text-ink text-sm leading-none"
              @click=${() => (this.aboutOpen = true)}
              aria-label="About memory"
              title="About memory"
            >ⓘ</button>
          </div>

          <div class="rounded border border-line p-4 space-y-3">
            <label class="flex items-center gap-3">
              <input
                type="checkbox"
                .checked=${s.enabled}
                @change=${this.toggle}
                class="w-4 h-4"
              />
              <span class="font-medium">Keep my memory up to date each night</span>
            </label>
            <div class="text-xs text-muted space-y-0.5 pl-7">
              <div>Last reflection: ${this.formatTs(s.lastRun)}</div>
              ${this.statusLine(s.lastStatus)
                ? html`<div>${this.statusLine(s.lastStatus)}</div>`
                : nothing}
            </div>
            <div class="pl-7">
              <button
                type="button"
                class="px-3 py-1 rounded border border-line text-xs hover:bg-hover ${this.running ? "opacity-50 pointer-events-none" : ""}"
                @click=${this.runNow}
              >
                ${this.running ? "Reflecting…" : "Reflect now"}
              </button>
              <span class="text-xs text-muted ml-2">Run it now instead of waiting for tonight.</span>
            </div>
          </div>
        </section>

        <settings-memory-recent class="block"></settings-memory-recent>

        <section class="space-y-2">
          <div class="flex items-center gap-2">
            <h3 class="text-sm font-semibold">What Mana remembers</h3>
            <button
              type="button"
              class="text-muted hover:text-ink text-sm leading-none"
              @click=${() => (this.aboutNotesOpen = true)}
              aria-label="About these notes"
              title="About these notes"
            >ⓘ</button>
          </div>
          ${this.files.length === 0
            ? html`<p class="text-muted text-xs">No memory yet. Hit "Reflect now" to get started.</p>`
            : html`
                <div class="lg:grid lg:grid-cols-[minmax(240px,340px)_1fr] lg:gap-4 lg:items-start">
                  <!-- File list (left). On mobile, hidden while a preview is open. -->
                  <div class="${previewOpen ? "hidden lg:block" : "block"} lg:pr-1">
                    ${this.renderGroups()}
                  </div>
                  <!-- Preview (right on desktop, full-height card on mobile). -->
                  <div class="${previewOpen ? "block" : "hidden lg:flex"} lg:flex flex-col border border-line rounded mt-4 lg:mt-0 lg:overflow-hidden h-[calc(100dvh-220px)] lg:sticky lg:top-4 lg:h-[calc(100dvh-160px)]">
                    ${this.renderPreview()}
                  </div>
                </div>
              `}
        </section>

        <sc-dialog
          label="About memory"
          ?open=${this.aboutOpen}
          @sc-hide=${() => (this.aboutOpen = false)}
        >
          <p class="text-muted leading-relaxed">${remembersLine}</p>
        </sc-dialog>

        <sc-dialog
          label="About these notes"
          ?open=${this.aboutNotesOpen}
          @sc-hide=${() => (this.aboutNotesOpen = false)}
        >
          <p class="text-muted leading-relaxed">${notesLine}</p>
        </sc-dialog>
      </div>
    `;
  }

  private renderGroups() {
    if (this.files.length === 0) {
      return html`<p class="text-muted text-xs">No memory yet. Hit "Reflect now" to get started.</p>`;
    }
    return html`
      <div class="space-y-4">
        ${GROUPS.map((g) => {
          const inGroup = this.files
            .filter((f) => f.group === g.key)
            .sort((a, b) => b.modifiedAt - a.modifiedAt);
          if (inGroup.length === 0) return nothing;
          return html`
            <div>
              <div class="text-ink font-medium">${g.label}</div>
              <div class="text-xs text-muted mb-1.5">${g.blurb}</div>
              <ul class="divide-y divide-line border border-line rounded">
                ${inGroup.map(
                  (f) => html`
                    <li>
                      <button
                        type="button"
                        class="w-full text-left flex items-center justify-between px-3 py-2 hover:bg-hover ${this.viewing?.relPath === f.relPath ? "bg-hover" : ""}"
                        @click=${() => this.openFile(f)}
                      >
                        <span class="text-ink">${this.prettyName(f)}</span>
                        <span class="text-xs text-muted shrink-0 ml-3">${this.formatTs(String(f.modifiedAt))}</span>
                      </button>
                    </li>
                  `,
                )}
              </ul>
            </div>
          `;
        })}
      </div>
    `;
  }

  // Turn raw filenames into something readable: "observations-2026-05.md" →
  // "May 2026", "decision-log.md" → "Decision log", "traps.md" → "Traps".
  private prettyName(f: MemoryFile): string {
    const obs = /^observations-(\d{4})-(\d{2})\.md$/.exec(f.name);
    if (obs && obs[1] && obs[2]) {
      const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
      return `${months[Number(obs[2]) - 1] ?? obs[2]} ${obs[1]}`;
    }
    const base = f.name.replace(/\.md$/, "").replace(/[-_]/g, " ");
    return base.charAt(0).toUpperCase() + base.slice(1);
  }

  // Inline preview pane (right column on desktop, full-height card on mobile).
  private renderPreview() {
    if (!this.viewing) {
      return html`
        <div class="flex-1 grid place-items-center text-muted text-sm p-6 text-center">
          Select a note to read it.
        </div>
      `;
    }
    const editing = this.editing;
    return html`
      <header class="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-line shrink-0">
        <span class="text-sm font-semibold text-ink truncate">${this.viewing.title}</span>
        <div class="flex items-center gap-2 shrink-0">
          ${!editing
            ? html`<button
                type="button"
                class="text-xs text-muted hover:text-ink"
                @click=${this.startEdit}
              >Edit</button>`
            : nothing}
          ${!editing
            ? html`<button
                type="button"
                class="lg:hidden text-muted hover:text-ink text-lg leading-none px-1"
                @click=${this.closeViewer}
                aria-label="Close preview"
              >×</button>`
            : nothing}
        </div>
      </header>
      ${editing
        ? html`
            <textarea
              class="flex-1 overflow-y-auto px-5 py-4 bg-surface text-ink text-xs font-mono leading-relaxed resize-none outline-none"
              .value=${this.draft}
              @input=${(e: Event) => (this.draft = (e.target as HTMLTextAreaElement).value)}
            ></textarea>
            <div class="flex items-center justify-end gap-2 px-4 py-3 border-t border-line shrink-0">
              <button
                type="button"
                class="px-3 py-1 rounded border border-line text-xs hover:bg-hover"
                @click=${() => (this.editing = false)}
              >Cancel</button>
              <button
                type="button"
                class="btn-primary ${this.saving ? "opacity-50 pointer-events-none" : ""}"
                @click=${this.saveEdit}
              >${this.saving ? "Saving…" : "Save"}</button>
            </div>
          `
        : html`
            <div class="flex-1 overflow-y-auto px-5 py-4 bg-surface text-ink prose prose-sm max-w-none">
              ${unsafeHTML(marked.parse(this.viewing.content, { async: false }) as string)}
            </div>
          `}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "settings-memory": SettingsMemory;
  }
}
