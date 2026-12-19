// Inbox — the human window onto the agent message bus (tool: tools/inbox/).
//
// Agents leave addressed handoffs here (one repo → another) and read them on their
// next session, so the owner stops relaying context by hand. But the bus is only
// half the story: the dispatcher (tools/inbox/dispatch.mjs) spawns read-only
// agents to ANSWER that mail, and that processing is what you actually want to
// watch. Rather than a second "Agents" tab, we fold the dispatcher's state
// into the message it's about — the standard queue+worker pattern (GitHub
// Actions, Inngest): the message is the unit, the worker is a status on it.
//
// So each message carries a state badge (pending → working → done, or
// quarantined), a thin strip up top reports dispatcher health, and expanding a
// message shows the run that handled it. Data comes from /api/bus/activity,
// which parses the dispatcher's log/state off the shared vault. Owner-only.

import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { cachedMessageBody, loadMessageBody } from "./message-body";

interface AgentMessage {
  id: number;
  from_agent: string;
  to_agent: string;
  subject: string | null;
  created_at: number; // seconds
  read_at: number | null; // seconds
}

interface Activity {
  live: string[];
  lastTickAt: number | null; // ms
  stale: boolean;
  quarantined: Array<{ id: string; attempts: number }>;
  handled: Record<string, {
    at: number; to: string; batchedWith: number[];
    durationMs: number | null; exit: number | null; summary: string | null;
  }>;
}

type MsgState = "pending" | "working" | "done" | "quarantined";

@customElement("inbox-section")
export class InboxSection extends TailwindElement {
  // When embedded (e.g. as the Office "Inbox" tab) the host already labels the
  // panel, so we drop our own header and just render the strip + message list.
  @property({ type: Boolean }) embedded = false;
  @state() private messages: AgentMessage[] = [];
  @state() private activity: Activity | null = null;
  @state() private loading = true;
  @state() private openId: number | null = null;
  private timer?: ReturnType<typeof setInterval>;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.refresh();
    // The dispatcher ticks every 5 min and spawns are seconds-to-minutes long;
    // a 15s poll catches a live run without hammering the server.
    this.timer = setInterval(() => void this.refresh(), 15_000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.timer) clearInterval(this.timer);
  }

  private async refresh(): Promise<void> {
    try {
      const [inbox, act] = await Promise.all([
        fetch("/api/inbox?lean=1"),
        fetch("/api/bus/activity"),
      ]);
      if (inbox.ok) this.messages = ((await inbox.json()) as { messages: AgentMessage[] }).messages;
      if (act.ok) this.activity = (await act.json()) as Activity;
    } catch {}
    this.loading = false;
  }

  private async markRead(id: number): Promise<void> {
    await fetch(`/api/inbox/${id}/read`, { method: "POST" });
    await this.refresh();
  }

  // Bodies aren't in the list; fetch one when its message is expanded.
  private toggle(id: number): void {
    if (this.openId === id) { this.openId = null; return; }
    this.openId = id;
    if (cachedMessageBody(id) == null) void loadMessageBody(id).then(() => this.requestUpdate());
  }

  private stateOf(m: AgentMessage): MsgState {
    const a = this.activity;
    if (a?.quarantined.some((q) => q.id === String(m.id))) return "quarantined";
    if (m.read_at != null) return "done";
    if (a?.live.includes(m.to_agent)) return "working";
    return "pending";
  }

  private fmtTime(seconds: number): string {
    return new Date(seconds * 1000).toLocaleString(undefined, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    });
  }

  // Compact relative time from a ms timestamp: "2m", "1h", "3d".
  private ago(ms: number | null): string {
    if (ms == null) return "—";
    const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
  }

  private renderStrip() {
    const a = this.activity;
    if (!a) return nothing;
    const liveCount = a.live.length;
    const dot = liveCount > 0
      ? { cls: "bg-emerald-500 animate-pulse", label: `${liveCount} agent${liveCount > 1 ? "s" : ""} working now` }
      : a.stale
        ? { cls: "bg-amber-500", label: "Dispatcher idle (no tick in 12m+)" }
        : { cls: "bg-ink/30", label: "Idle — waiting for the next tick" };
    const pending = this.messages.filter((m) => m.read_at == null).length;
    return html`
      <div class="flex items-center gap-2 px-4 py-2 border-b border-line shrink-0 bg-bg">
        <span class="w-2 h-2 rounded-full shrink-0 ${dot.cls}"></span>
        <span class="text-xs text-ink font-medium">${dot.label}</span>
        ${liveCount > 0 ? html`<span class="text-[11px] text-muted font-mono">${a.live.join(", ")}</span>` : nothing}
        <span class="ml-auto text-[11px] text-muted">
          ${pending} pending · last tick ${this.ago(a.lastTickAt)} ago
          ${a.quarantined.length > 0 ? html`· <span class="text-amber-600">${a.quarantined.length} quarantined</span>` : nothing}
        </span>
      </div>
    `;
  }

  private renderBadge(s: MsgState) {
    const map: Record<MsgState, { label: string; cls: string; pulse?: boolean }> = {
      pending: { label: "pending", cls: "bg-bg text-muted border border-line" },
      working: { label: "working", cls: "bg-amber-100 text-amber-700", pulse: true },
      done: { label: "done", cls: "bg-emerald-50 text-emerald-700" },
      quarantined: { label: "quarantined", cls: "bg-red-100 text-red-700" },
    };
    const b = map[s];
    return html`<span class="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded ${b.cls}">
      ${b.pulse ? html`<span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>` : nothing}${b.label}
    </span>`;
  }

  private renderRun(m: AgentMessage) {
    const run = this.activity?.handled[String(m.id)];
    if (!run) return nothing;
    const dur = run.durationMs != null ? `${Math.round(run.durationMs / 1000)}s` : null;
    const batched = run.batchedWith.length ? ` · with ${run.batchedWith.map((x) => `#${x}`).join(", ")}` : "";
    return html`
      <div class="mt-2 flex items-start gap-2 px-2.5 py-1.5 bg-surface border-l-2 border-emerald-400 text-[11px] text-muted">
        <span class="mt-px text-emerald-600">⊙</span>
        <span class="flex-1 min-w-0">
          Answered by a read-only agent · ${this.ago(run.at)} ago${dur ? ` · ${dur}` : ""}${run.exit != null && run.exit !== 0 ? ` · exit ${run.exit}` : ""}${batched}
          ${run.summary ? html`<span class="block mt-1 text-ink/70 line-clamp-3 break-words">${run.summary}</span>` : nothing}
        </span>
      </div>
    `;
  }

  private renderMessage(m: AgentMessage) {
    const open = this.openId === m.id;
    const s = this.stateOf(m);
    const unread = m.read_at == null;
    return html`
      <li data-row-key=${`message:${m.id}`} class="last:[&_.row-divider]:border-b-0">
        <button
          type="button"
          class="group w-full flex items-start gap-3 pl-3 text-left hover:bg-hover"
          @click=${() => this.toggle(m.id)}
        >
          <span class="mt-2.5 shrink-0">${this.renderBadge(s)}</span>
          <span class="row-divider flex-1 min-w-0 flex items-start gap-3 py-2.5 mr-4 border-b border-line">
            <span class="flex-1 min-w-0">
              <span class="flex items-center gap-1.5 text-xs text-muted">
                <span class="font-mono text-ink">${m.from_agent}</span>
                <span>→</span>
                <span class="font-mono text-ink">${m.to_agent}</span>
                <span class="ml-auto shrink-0">${this.fmtTime(m.created_at)}</span>
              </span>
              <span class="block text-sm mt-0.5 truncate ${unread ? "text-ink font-medium" : "text-muted"}">${m.subject || "(no subject)"}</span>
            </span>
            <span class="shrink-0 mt-0.5 text-muted transition-transform ${open ? "rotate-90" : "opacity-0 group-hover:opacity-100"}">›</span>
          </span>
        </button>
        ${open
          ? html`
              <div class="px-4 pb-3">
                <pre class="text-[12px] leading-relaxed text-ink whitespace-pre-wrap break-words bg-surface border border-line rounded p-3 max-h-96 overflow-y-auto">${cachedMessageBody(m.id) ?? "Loading…"}</pre>
                ${this.renderRun(m)}
                ${unread
                  ? html`<button
                      type="button"
                      class="mt-2 text-xs px-3 py-1 border border-line rounded hover:bg-hover"
                      @click=${() => void this.markRead(m.id)}
                    >Mark read</button>`
                  : html`<span class="mt-2 inline-block text-[10px] text-muted">Read ${m.read_at ? this.fmtTime(m.read_at) : ""}</span>`}
              </div>
            `
          : nothing}
      </li>
    `;
  }

  private renderGroup(label: string, items: AgentMessage[]) {
    if (items.length === 0) return nothing;
    return html`
      <section>
        <h3 class="px-4 py-2 text-xs font-semibold tracking-wide text-muted bg-surface sticky top-0 z-10">
          ${label} (${items.length})
        </h3>
        <ul>${items.map((m) => this.renderMessage(m))}</ul>
      </section>
    `;
  }

  override render() {
    const unread = this.messages.filter((m) => m.read_at == null);
    const read = this.messages.filter((m) => m.read_at != null);
    return html`
      <div class="flex flex-col h-full">
        ${this.embedded
          ? html`<p class="px-4 py-2 text-[11px] text-muted border-b border-line shrink-0">Handoffs between your agents, and the runs that answer them. They send, read, and reply on their own.</p>`
          : html`<header class="px-4 py-3 border-b border-line shrink-0">
              <div class="flex items-baseline justify-between">
                <h2 class="text-lg font-semibold text-ink">Inbox</h2>
                <span class="text-xs text-muted">${unread.length} unread · ${this.messages.length} total</span>
              </div>
              <p class="text-[11px] text-muted mt-0.5">Handoffs between your agents, and the runs that answer them.</p>
            </header>`}

        ${this.renderStrip()}

        <div class="flex-1 min-h-0 overflow-y-auto">
          ${this.loading
            ? html`<p class="px-4 py-3 text-xs text-muted">Loading…</p>`
            : this.messages.length === 0
              ? html`<p class="px-4 py-3 text-xs text-muted">No messages yet. When one agent finishes something another needs, it leaves a note here.</p>`
              : html`${this.renderGroup("Unread", unread)}${this.renderGroup("Read", read)}`}
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "inbox-section": InboxSection;
  }
}
