// The Dashboard, the first row of Settings' list: what Mana's WhatsApp setup did and what waits for the owner.
// - The watcher: one quiet line while it works ("Running since 09:12"); while it doesn't (stopped, Chrome or WhatsApp
//   Web down, not linked, not listening, chats with mistakes) a red block at the top with the reason and Restart
//   watcher, and the pairing code in it when a scan is needed. Under it, the chats the owner paused in one quiet line
//   ("Paused: Teklif Portali"), each name opening its settings, where Resume is.
// - Waiting for you: the drafts waiting for his Send or Skip, a chat Mana can't read or file, a send that failed in
//   the last day. Each opens its chat, or the chat's settings where the fix is. A failed send has a quiet Dismiss,
//   which the cockpit remembers (it still shows in its chat).
// - Today: small tiles, today's number big and the past week's under it.
// - Technical details, folded until opened: listening, the last read, pairing, the page's screenshot, Restart
//   watcher and the log (read when the fold opens, about 20 KB).
// The watcher's status comes from the page, which reads it every 5 s. The rest is GET /api/whatsapp/dashboard
// (dashboard/src/lib/whatsapp-dashboard.ts, about a kilobyte), read on open, when the status says drafts or chats
// moved, and every minute while the tab shows. In dev the watcher may be a copy of production (state snapshot): it
// says so, and that its sends are only simulated.

import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import "@/components/ui/sc-dialog";
import "@/components/ui/sc-icon";
import type { DashboardCounts, FailedSend, WaitingDraft, WhatsappDashboard } from "@shared/lib/whatsapp-dashboard-types";
import {
  DEMO_TOAST, ago, ask, atTime, readProblem, recoveryNote, since, snapshotNote, standingError, stateOf, clock, currentAccount, waUrl, type WatcherStatus,
} from "./whatsapp-api";
import { BTN_PRIMARY, BTN_QUIET, BTN_SECONDARY, infoTip, paneHead, type PaneNav } from "./whatsapp-ui";

const PAIR_MS = 10_000;
const DASH_MS = 60_000;
const LOG_LINES = 200;
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

const ROW = "w-full flex items-start gap-2.5 px-4 py-2.5 text-left hover:bg-hover";
const MARK = "mt-0.5 grid size-5 shrink-0 place-items-center rounded-full";
const SPLIT_WORD = {
  sentApproved: "approved", sentOnChat: "on chat approval", sentVoice: "from voice notes", sentTyped: "typed by you", sentMana: "Mana's answers",
} as const;

const HELP_READ = "Messages from other people in the chats Mana watches. Your own aren't counted, nor what a chat showed before Mana started watching it.";
const HELP_VOICE = "Voice notes Mana turned into text, yours included.";
const HELP_UPDATED = "Rows already in a sheet that Mana updated, because the issue came up again.";
const HELP_TASKS = "Tasks Mana added to your week, because something in a chat needed you.";
const HELP_NOTES = "Plans Mana wrote in Notes for a piece of work someone asked for, or added an update to.";
const HELP_DRAFTED = "Replies Mana wrote for you when someone asked you something, in chats set to Suggest or Live. None goes out until you send it.";
const HELP_MANA = "Mana's answers when you called it, or when anyone did in a chat set to Live. They go out without your tap. From your account they start with \"Mana:\".";
const HELP_COST = "What Mana's Claude calls would cost at API prices: sorting the chats into issues, and the replies it drafts or sends. It runs on your Claude subscription, so this isn't billed. Voice-note summaries aren't in it: their cost is only in the log.";
const HELP_SENT = "Approved: drafts you sent from here, or from an older Telegram message. On chat approval: an agent's message you approved in your chat with it. From voice notes: a note's text posted back into its chat, on its own (Voice notes as text: Everyone in the chat) or from the note's menu. Typed by you: what you wrote in the box under a chat. Answering @mana: Mana's own answer to an @mana, sent without your tap.";
const HELP_LISTEN = "A new message in a watched chat is read within seconds.";

interface Trouble { label: string; detail: string }
interface ChatTrouble { chat: string; text: string; detail: string; to: "chat" | "settings" }

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What's wrong with the watcher now, for the red block: each with a short label and the reason. Nothing while it
 *  works, starts, or can't be asked for a moment (a blip on the road). */
function troubles(s: WatcherStatus | null, error: string): Trouble[] {
  const st = stateOf(s, error);
  if (error) return st.tone === "bad" ? [{ label: st.label, detail: error }] : [];
  if (!s) return [];
  const out: Trouble[] = [];
  const down = standingError(s);
  if (down) out.push({ label: st.label, detail: `${cap(down.message)} (${clock(down.at)})` });
  else if (s.state === "qr") {
    out.push({ label: st.label, detail: "WhatsApp Web on the Pro isn't linked, so no chat is read. Scan this code from WhatsApp: Settings, Linked devices, Link a device." });
  } else if (s.state === "linked" && s.listening === false && s.listenProblem) {
    out.push({ label: "Not listening", detail: `${cap(s.listenProblem)}${s.listenProblemSince ? `, ${since(s.listenProblemSince)}` : ""}.` });
  }
  if (s.groupsProblem) out.push({ label: "Chats with mistakes", detail: `Mana skips them until they're fixed: ${s.groupsProblem}` });
  return out;
}

/** The watcher in one quiet line, while nothing's wrong. */
function quietLine(s: WatcherStatus | null, error: string): string {
  if (error) return error;
  if (!s) return "";
  if (s.state === "snapshot") return snapshotNote(s);
  if (s.state === "linked") return s.since ? `Running ${since(s.since)}` : "Running";
  return "Starting. WhatsApp Web is loading.";
}

/** A chat Mana can't open or can't file, from the live status: its settings hold the fix for the first (Find it
 *  again, pick it again), its messages show the second. */
function chatTroubles(s: WatcherStatus | null): ChatTrouble[] {
  const out: ChatTrouble[] = [];
  for (const [chat, g] of Object.entries(s?.groups ?? {})) {
    const r = g.result ?? "";
    const text = r === "ambiguous" ? "Two chats in WhatsApp have this name" : r === "mismatch" ? "Isn't the chat you picked in WhatsApp" : readProblem(r);
    if (text) out.push({ chat, text, detail: readProblem(r, chat, true), to: "settings" });
    if (g.failing) {
      out.push({ chat, text: `Filing into the sheet fails${g.failing.nextAt ? `. Next try ${atTime(g.failing.nextAt)}` : ""}`, detail: g.failing.error, to: "chat" });
    }
  }
  return out;
}

/** Who asked for a draft: a voice note's reply, Mana's draft answer to a question for the owner (from mana; an @mana's
 *  answer never waits), else the asker's label (an agent's name, cli). */
function asker(d: WaitingDraft): string {
  if (d.kind === "summary") return "Voice note summary";
  if (d.kind === "transcript") return "Voice note transcript";
  if (d.from === "mana") return "Draft answer";
  const from = d.from.replace(/^mcp:/, "");
  return from && from !== "unknown" ? from : "";
}

const count = (n: number | undefined): string => (n ? n.toLocaleString("en-GB") : "");
const usd = (n: number | undefined): string => (!n ? "" : n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`);
const sentTotal = (c: DashboardCounts): number => c.sentApproved + c.sentOnChat + c.sentVoice + c.sentTyped + c.sentMana;

/** How the sends split: "2 approved · 1 automatic", and a failure in red. Only what happened. */
function split(c: DashboardCounts): { parts: Array<string | TemplateResult>; text: string } {
  const words = (Object.keys(SPLIT_WORD) as Array<keyof typeof SPLIT_WORD>).filter((k) => c[k]).map((k) => `${count(c[k])} ${SPLIT_WORD[k]}`);
  const failed = c.sendFailed ? `${count(c.sendFailed)} failed` : "";
  const parts: Array<string | TemplateResult> = [...words, ...(failed ? [html`<span class="text-nsc-red">${failed}</span>`] : [])];
  return { parts: parts.flatMap((p, i) => (i ? [" · ", p] : [p])), text: [...words, failed].filter(Boolean).join(", ") };
}

/** What in the status means the Dashboard may have moved: a draft queued, decided or sent, a read with news, a
 *  triage, a transcript. */
function dashSig(s: WatcherStatus | null): string {
  if (!s) return "";
  const chats = Object.values(s.groups ?? {}).map((g) => `${g.lastNew}~${g.lastTriage}~${g.messages}`).join("|");
  return `${JSON.stringify(s.drafts ?? null)}#${chats}#${s.transcribing ? 1 : 0}`;
}

@customElement("whatsapp-watcher-panel")
export class WhatsappWatcherPanel extends TailwindElement {
  @property({ attribute: false }) status: WatcherStatus | null = null;
  @property({ attribute: false }) statusError = "";
  /** The watched chats the owner paused, from the settings the page holds, so a Pause shows here at once. */
  @property({ attribute: false }) paused: string[] = [];

  @state() private dash: WhatsappDashboard | null = null;
  @state() private dashError = "";
  @state() private techOpen = false;
  @state() private qrAt = Date.now();
  @state() private qrFailed = false;
  @state() private shot: string | null = null;
  @state() private shotError = "";
  @state() private shotBusy = false;
  @state() private restarting = false;
  @state() private confirming = false;
  @state() private log: string[] | null = null;
  @state() private logError = "";
  @state() private logBusy = false;
  /** Failed sends dismissed here, hidden at once while the cockpit writes it down. */
  @state() private dismissing: ReadonlySet<string> = new Set();
  private pairTimer?: ReturnType<typeof setInterval>;
  private dashTimer?: ReturnType<typeof setInterval>;
  private dashBusy = false;
  private dashAgain = false;
  private sig: string | null = null;
  private onVisible = (): void => { if (document.visibilityState === "visible") void this.loadDash(); };

  override connectedCallback(): void {
    super.connectedCallback();
    void this.loadDash();
    this.dashTimer = setInterval(() => { if (document.visibilityState === "visible") void this.loadDash(); }, DASH_MS);
    document.addEventListener("visibilitychange", this.onVisible);
    // While the code shows, a fresh one every 10 s (WhatsApp replaces it).
    this.pairTimer = setInterval(() => {
      if (document.visibilityState === "visible" && this.status?.state === "qr") { this.qrFailed = false; this.qrAt = Date.now(); }
    }, PAIR_MS);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearInterval(this.pairTimer);
    clearInterval(this.dashTimer);
    document.removeEventListener("visibilitychange", this.onVisible);
    if (this.shot) URL.revokeObjectURL(this.shot);
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!changed.has("status")) return;
    // A code that just appeared shows at once.
    const before = changed.get("status") as WatcherStatus | null | undefined;
    if (this.status?.state === "qr" && before?.state !== "qr") { this.qrFailed = false; this.qrAt = Date.now(); }
    const sig = dashSig(this.status);
    if (this.sig !== null && sig !== this.sig) void this.loadDash();
    this.sig = sig;
  }

  private emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private nav = (to: PaneNav): void => this.emit("wa-nav", { to });

  /** A chat's settings. */
  private openSettings(name: string): void {
    this.emit("wa-open-settings", { name });
  }

  /** A chat's messages, where its drafts wait with Send and Skip: its settings, then Back to chat, which the page
   *  takes in one go (whatsapp-view.ts: openSettings, then backToChat). */
  private openChat(name: string): void {
    this.emit("wa-open-settings", { name });
    this.emit("wa-nav", { to: "chat" });
  }

  // ── reading ────────────────────────────────────────────────────────────────────────────────────────────────

  /** One at a time: a call that comes while one is out runs once more after it. A failed read keeps the last one. */
  private async loadDash(): Promise<void> {
    if (this.dashBusy) { this.dashAgain = true; return; }
    this.dashBusy = true;
    try {
      do {
        this.dashAgain = false;
        const a = await ask<WhatsappDashboard>("GET", `/api/whatsapp/dashboard?tz=${encodeURIComponent(TZ)}`);
        if (a.ok && a.data?.counts) { this.dash = a.data; this.dashError = ""; }
        else this.dashError = a.error || "Couldn't count what Mana did.";
      } while (this.dashAgain);
    } finally {
      this.dashBusy = false;
    }
  }

  private async loadLog(): Promise<void> {
    if (this.logBusy) return;
    this.logBusy = true;
    const a = await ask<{ lines: string[] }>("GET", `/api/whatsapp/log?lines=${LOG_LINES}`);
    this.logBusy = false;
    if (!a.ok || !a.data) { this.logError = a.error; return; }
    this.log = a.data.lines ?? [];
    this.logError = "";
    await this.updateComplete;
    const pre = this.querySelector<HTMLElement>(".wa-log-lines");
    if (pre) pre.scrollTop = pre.scrollHeight; // the newest lines are at the bottom
  }

  private onToggle = (e: Event): void => {
    this.techOpen = (e.currentTarget as HTMLDetailsElement).open;
    if (this.techOpen && !this.log) void this.loadLog();
  };

  /** Takes a failed send off Waiting for you, no questions: it goes at once, and comes back with a toast if the
   *  cockpit couldn't keep it. The next read fills the list from the rest. */
  private async dismiss(f: FailedSend): Promise<void> {
    if (!f.id || this.dismissing.has(f.id)) return;
    this.dismissing = new Set([...this.dismissing, f.id]);
    const a = await ask<{ ok: boolean }>("POST", "/api/whatsapp/dashboard/dismiss", { id: f.id });
    if (a.demo) this.emit("wa-toast", { text: DEMO_TOAST });
    else if (!a.ok) this.emit("wa-toast", { text: `Couldn't dismiss it: ${a.error}`, tone: "error" });
    if (a.ok) await this.loadDash();
    const rest = new Set(this.dismissing);
    rest.delete(f.id);
    this.dismissing = rest;
  }

  private async restart(): Promise<void> {
    this.confirming = false;
    this.restarting = true;
    const a = await ask<{ ok: boolean; dev?: boolean }>("POST", "/api/whatsapp/restart");
    this.restarting = false;
    if (a.demo) return this.emit("wa-toast", { text: DEMO_TOAST });
    if (a.dev) return this.emit("wa-toast", { text: "Dev mode doesn't restart the watcher. Restart Mana:dev for a fresh copy." });
    if (!a.ok) return this.emit("wa-toast", { text: `Couldn't restart: ${a.error}`, tone: "error" });
    this.emit("wa-toast", { text: "Restarting the watcher. It's back in about a minute." });
  }

  private async loadShot(): Promise<void> {
    if (this.shotBusy) return;
    this.shotBusy = true;
    this.shotError = "";
    try {
      const r = await fetch(waUrl("/api/whatsapp/shot.png"), { cache: "no-store" });
      const type = r.headers.get("content-type") || "";
      if (r.ok && type.startsWith("image/")) {
        if (this.shot) URL.revokeObjectURL(this.shot);
        this.shot = URL.createObjectURL(await r.blob());
        return;
      }
      const j = (await r.json().catch(() => null)) as { demo?: boolean; error?: string } | null;
      if (j?.demo) { this.emit("wa-toast", { text: DEMO_TOAST }); return; }
      this.shotError = r.status === 503 ? "The watcher isn't running." : r.status === 404 ? "No page to show yet: Chrome isn't running." : (j?.error || `No screenshot (${r.status}).`);
    } catch {
      this.shotError = "Couldn't reach Mana.";
    } finally {
      this.shotBusy = false;
    }
  }

  // ── drawing ────────────────────────────────────────────────────────────────────────────────────────────────

  private restartButton() {
    return html`<button type="button" class=${BTN_SECONDARY} ?disabled=${this.restarting} @click=${() => { this.confirming = true; }}>
      ${this.restarting ? "Restarting…" : "Restart watcher"}</button>`;
  }

  private renderQr() {
    return this.qrFailed
      ? html`<p class="mt-3 text-sm text-ink">The code is changing. A new one shows in a few seconds.</p>`
      : html`<img src=${waUrl(`/api/whatsapp/qr.png?t=${this.qrAt}`)} alt="WhatsApp pairing code" width="264" height="264" class="wa-qr mt-3" @error=${() => { this.qrFailed = true; }} />`;
  }

  /** The chats the owner paused, one quiet line: each name opens its settings, where Resume is. */
  private pausedLine() {
    if (!this.paused.length) return nothing;
    return html`<p class="mt-1.5 text-sm text-muted">Paused: ${this.paused.map((name, i) => html`${i ? ", " : ""}<button type="button" class="wa-link"
      @click=${() => this.openSettings(name)}>${name}</button>`)}</p>`;
  }

  /** Red only while something is wrong; otherwise one quiet line, its space kept while the status loads. The paused
   *  chats under either. */
  private renderWatcher() {
    const s = this.status;
    const list = troubles(s, this.statusError);
    if (!list.length) {
      return html`<section class="wa-sec">${quietLine(s, this.statusError) ? html`<div class="wa-dash-connection"><sc-icon name="lucide-activity" aria-hidden="true"></sc-icon><p>${quietLine(s, this.statusError)}</p></div>` : nothing}${this.pausedLine()}</section>`;
    }
    return html`<section class="wa-sec"><div class="rounded-xl bg-nsc-red/8 px-4 py-3.5 ring-1 ring-inset ring-line" role="alert">
      ${list.map((t, i) => html`<p class="${i ? "mt-2.5" : ""} text-sm font-semibold text-nsc-red">${t.label}</p><p class="mt-0.5 text-sm text-ink">${t.detail}</p>`)}
      ${!this.statusError && s?.state === "qr" ? this.renderQr() : nothing}
      <div class="mt-3">${this.restartButton()}</div>
    </div>${this.pausedLine()}</section>`;
  }

  private draftRow(d: WaitingDraft) {
    const who = asker(d);
    return html`<li><button type="button" class=${ROW} @click=${() => this.openChat(d.chat)}>
      <span class="${MARK} bg-hover text-ink-2" aria-hidden="true"><sc-icon name="lucide-send" class="size-3"></sc-icon></span>
      <span class="min-w-0 flex-1">
        <span class="flex min-w-0 items-baseline gap-2">
          <span class="min-w-0 truncate text-sm font-medium text-ink" title=${d.chat}>${d.chat}</span>
          ${who ? html`<span class="min-w-0 shrink-[4] truncate text-xs text-muted" title=${who}>${who}</span>` : nothing}
          <span class="ml-auto shrink-0 text-xs text-muted">${ago(d.at)}</span>
        </span>
        <span class="block truncate text-sm text-ink-2" title=${d.text}>${d.text}</span>
      </span>
    </button></li>`;
  }

  private troubleButton(chat: string, text: string, detail: string, open: () => void, when = 0, showDetail = false) {
    return html`<button type="button" class=${ROW} @click=${open}>
      <span class="${MARK} bg-nsc-red/10 text-xs font-semibold text-nsc-red" aria-hidden="true">!</span>
      <span class="min-w-0 flex-1">
        <span class="flex min-w-0 items-baseline gap-2">
          <span class="min-w-0 truncate text-sm font-medium text-ink" title=${chat}>${chat}</span>
          ${when ? html`<span class="ml-auto shrink-0 text-xs text-muted">${ago(when)}</span>` : nothing}
        </span>
        <span class="block truncate text-sm text-nsc-red" title=${showDetail ? text : detail || text}>${text}</span>
        ${showDetail && detail ? html`<span class="block text-xs text-muted">${detail}</span>` : nothing}
      </span>
    </button>`;
  }

  private troubleRow(chat: string, text: string, detail: string, open: () => void, when = 0) {
    return html`<li>${this.troubleButton(chat, text, detail, open, when)}</li>`;
  }

  /** A failed send: the row opens its chat, and a small Dismiss beside it takes it off the list. */
  private failedRow(f: FailedSend) {
    const row = this.troubleButton(f.chat, `Not sent: ${f.text}`, cap(f.error), () => this.openChat(f.chat), f.at, true);
    if (!f.id) return html`<li>${row}</li>`;
    return html`<li class="flex min-w-0 items-center">
      <div class="min-w-0 flex-1">${row}</div>
      <button type="button" class="mr-2 h-7 shrink-0 rounded-full px-2.5 text-xs text-muted hover:bg-hover hover:text-ink"
        aria-label=${`Dismiss the failed send to ${f.chat}`} @click=${() => void this.dismiss(f)}>Dismiss</button>
    </li>`;
  }

  private renderWaiting() {
    const d = this.dash;
    const rows = [
      ...(d?.drafts ?? []).map((x) => this.draftRow(x)),
      ...chatTroubles(this.status).map((t) => this.troubleRow(t.chat, t.text, t.detail, () => (t.to === "chat" ? this.openChat(t.chat) : this.openSettings(t.chat)))),
      ...(d?.failed ?? []).filter((f) => !this.dismissing.has(f.id)).map((f) => this.failedRow(f)),
    ];
    return html`<section class="wa-sec">
      <h3>Waiting for you</h3>
      ${rows.length ? html`<ul class="divide-y divide-line/70 overflow-hidden rounded-xl bg-surface ring-1 ring-inset ring-line">${rows}</ul>` : nothing}
      ${d?.draftsMore ? html`<p class="wa-note">And ${d.draftsMore} more ${d.draftsMore === 1 ? "draft" : "drafts"}, each at the foot of its chat.</p>` : nothing}
      ${this.dashError ? html`<p class="wa-problem">${this.dashError}</p>` : nothing}
      ${!rows.length && !this.dashError ? html`<p class="wa-note" role="status">${d ? "No drafts or issues to review." : "Loading…"}</p>` : nothing}
    </section>`;
  }

  private activityCard(label: string, icon: string, today: number, week: number, help: TemplateResult) {
    return html`<div class="wa-dash-card">
      <sc-icon class="wa-dash-icon" name=${icon} aria-hidden="true"></sc-icon>
      <span class="wa-dash-label">${label}${help}</span>
      <strong>${count(today) || "0"}</strong>
      <span class="wa-dash-week">${count(week) || "0"} past week</span>
    </div>`;
  }

  private renderNumbers() {
    const d = this.dash;
    if (!d) return nothing;
    const t = d.counts.today;
    const w = d.counts.week;
    const details = [
      ["Rows updated", count(t.updated), count(w.updated), infoTip("wa-dash-updated", HELP_UPDATED)],
      ["Tasks added", count(t.tasks), count(w.tasks), infoTip("wa-dash-tasks", HELP_TASKS)],
      ["Notes written", count(t.notes), count(w.notes), infoTip("wa-dash-notes", HELP_NOTES)],
      ["Voice notes", count(t.voice), count(w.voice), infoTip("wa-dash-voice", HELP_VOICE)],
      ["Drafts suggested", count(t.drafted), count(w.drafted), infoTip("wa-dash-drafted", HELP_DRAFTED)],
      ["Mana's answers", count(t.sentMana), count(w.sentMana), infoTip("wa-dash-mana", HELP_MANA)],
      ["Claude cost", usd(t.costUsd) || "$0", usd(w.costUsd) || "$0", infoTip("wa-dash-cost", HELP_COST)],
    ];
    // Mana's own account only reads and answers: it files nothing and drafts nothing.
    const own = currentAccount() === "mana";
    const rows = own ? details.slice(-2) : details;
    const sentToday = split(t);
    const sentWeek = split(w);
    return html`<section class="wa-sec">
      <h3>Today</h3>
      <div class="wa-dash-summary ${own ? "is-two" : ""}">
        ${this.activityCard("Messages read", "lucide-inbox", t.read, w.read, infoTip("wa-dash-read", HELP_READ))}
        ${this.activityCard("Messages sent", "lucide-send", sentTotal(t), sentTotal(w), infoTip("wa-dash-sent", HELP_SENT))}
        ${own ? nothing : this.activityCard("Issues filed", "lucide-circle-check", t.rows, w.rows, html``)}
      </div>
      ${sentWeek.parts.length || sentToday.parts.length ? html`<details class="wa-dash-sends">
        <summary>Send breakdown${w.sendFailed ? html`<span class="text-nsc-red">${count(w.sendFailed)} failed in the past week</span>` : nothing}</summary>
        <dl>
          ${sentToday.parts.length ? html`<dt>Today</dt><dd>${sentToday.parts}</dd>` : nothing}
          ${sentWeek.parts.length ? html`<dt>Past week</dt><dd>${sentWeek.parts}</dd>` : nothing}
        </dl>
      </details>` : nothing}
      <div class="wa-dash-table">
        <table aria-label="Mana activity">
          <thead><tr><th scope="col">Mana activity</th><th scope="col">Today</th><th scope="col">Past week</th></tr></thead>
          <tbody>${rows.map(([label, today, week, help]) => html`<tr>
            <th scope="row"><span class="wa-dash-label">${label}${help}</span></th><td>${today || "0"}</td><td>${week || "0"}</td>
          </tr>`)}</tbody>
        </table>
      </div>
    </section>`;
  }

  /** The watcher's own state, past what the top says: listening, the last read, a recovery. */
  private renderState() {
    const s = this.statusError ? null : this.status;
    const linked = s?.state === "linked";
    const recovered = recoveryNote(s);
    const hearing = `${HELP_LISTEN}${s?.lastChange ? ` The last one came ${ago(s.lastChange)}.` : ""}`;
    return html`<section class="wa-sec">
      ${linked && s?.listening ? html`<p class="wa-note !mt-0 flex items-center gap-1">Listening for new messages ${infoTip("wa-help-listen", hearing)}</p>` : nothing}
      ${linked && s?.listening === false && !s.listenProblem ? html`<p class="wa-note !mt-0">Not listening for new messages</p>` : nothing}
      ${s?.lastPoll ? html`<p class="wa-note">Last read ${ago(s.lastPoll)}${s.triaging ? ". Filing a thread now" : ""}</p>` : nothing}
      ${recovered ? html`<p class="wa-note">${recovered}</p>` : nothing}
      <div class="mt-3">${this.restartButton()}</div>
    </section>`;
  }

  private renderPairing() {
    const s = this.status;
    const note = this.statusError ? "Start the watcher on the Pro, then the code shows at the top."
      : s?.state === "qr" ? "The code to scan is at the top."
        : s?.state === "linked" ? "Linked. There is nothing to scan."
          : "WhatsApp Web is still loading. The code shows at the top when it's ready.";
    return html`<section class="wa-sec">
      <h3>Pairing</h3>
      <p class="wa-note !mt-0">${note}</p>
      <div class="mt-3 space-y-2">
        <button type="button" class="${BTN_QUIET} -ml-3" ?disabled=${this.shotBusy} @click=${() => void this.loadShot()}>
          ${this.shotBusy ? "Taking a screenshot…" : this.shot ? "New screenshot" : "Show the page"}</button>
        ${this.shotError ? html`<p class="wa-problem">${this.shotError}</p>` : nothing}
        ${this.shot ? html`<img src=${this.shot} alt="What WhatsApp Web shows on the Pro" class="block w-full rounded-lg ring-1 ring-line" />` : nothing}
      </div>
    </section>`;
  }

  private renderLog() {
    return html`<section class="wa-sec">
      <h3 class="justify-between">Log
        <button type="button" class="${BTN_QUIET} -mr-3" ?disabled=${this.logBusy} @click=${() => void this.loadLog()}>Refresh</button></h3>
      ${this.logError ? html`<p class="wa-problem">${this.logError}</p>` : nothing}
      ${this.log && !this.log.length ? html`<p class="wa-note">The log is empty.</p>` : nothing}
      ${this.log?.length ? html`<pre class="wa-log-lines">${this.log.join("\n")}</pre>` : nothing}
      ${!this.log && !this.logError ? html`<p class="wa-note" role="status">Loading…</p>` : nothing}
    </section>`;
  }

  private renderTechnical() {
    // A dev copy has no WhatsApp Web of its own: nothing to pair.
    const copy = this.status?.state === "snapshot" && !this.statusError;
    return html`<details class="wa-sec group/disclosure rounded-xl bg-surface ring-1 ring-inset ring-line" ?open=${this.techOpen} @toggle=${this.onToggle}>
      <summary class="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 text-sm font-semibold text-ink hover:bg-hover [&::-webkit-details-marker]:hidden">
        Technical details
        <span class="text-base font-normal text-muted group-open/disclosure:rotate-90" aria-hidden="true">›</span>
      </summary>
      ${this.techOpen ? html`<div class="border-t border-line px-4 py-4">
        ${this.renderState()}
        ${copy ? nothing : this.renderPairing()}
        ${this.renderLog()}
      </div>` : nothing}
    </details>`;
  }

  private renderConfirm() {
    if (!this.confirming) return nothing;
    return html`<sc-dialog open label="Restart the watcher?" @sc-hide=${() => { this.confirming = false; }}
      @keydown=${(e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); this.confirming = false; } }}>
      <p class="text-sm text-ink leading-relaxed">It closes WhatsApp Web and opens it again, which takes about a minute. The phone stays linked.</p>
      <div slot="footer" class="flex justify-end gap-2">
        <button type="button" class=${BTN_SECONDARY} @click=${() => { this.confirming = false; }}>Cancel</button>
        <button type="button" class=${BTN_PRIMARY} autofocus @click=${() => void this.restart()}>Restart</button>
      </div>
    </sc-dialog>`;
  }

  override render() {
    return html`${paneHead("Dashboard", this.nav)}
      <div class="wa-pane-body"><div class="wa-pane-inner wa-dashboard">
        ${this.renderWatcher()}
        ${this.renderWaiting()}
        ${this.renderNumbers()}
        ${this.renderTechnical()}
      </div></div>
      ${this.renderConfirm()}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "whatsapp-watcher-panel": WhatsappWatcherPanel;
  }
}
