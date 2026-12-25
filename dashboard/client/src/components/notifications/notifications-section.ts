// Notifications (right-pane mode "notify"). Every card is one plain sentence
// about what happened and why it matters, with exactly one button: it does the
// thing, or opens the place where it gets done. The server fills in each
// kind's action and label and clears cards after 30 days
// (dashboard/src/lib/notification-kinds.ts).
//
// Pressing the button finishes the card. Navigation goes through the
// `notif-navigate` event mana-app handles, or, for a place inside a page (a
// WhatsApp chat), through its address, as a link to it would; "Hand to an agent" happens on the
// server, which sends the card's brief to that app's inbox. Opening this page
// counts as seeing what's on it, so the sidebar dot means "something new".

import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { manaStore } from "@/store/mana-store";
import { StoreController } from "@/store/lit-binding";
import "@/components/ui/sc-dialog";
import type { NotificationRow, NotificationAction } from "@shared/types";
import { onFrontPage, watchFront } from "@/lib/desktop";

const DAY = 86400;
const HANDED_MS = 5000;

function parseAction(raw: string | null): NotificationAction {
  if (!raw) return { type: "none" };
  try {
    return JSON.parse(raw) as NotificationAction;
  } catch {
    return { type: "none" };
  }
}

// The server labels every action; these cover cards from elsewhere (the demo).
function buttonLabel(a: NotificationAction): string {
  if (a.label) return a.label;
  if (a.type === "agent") return "Hand to an agent";
  if (a.type === "note") return "Open the note";
  if (a.type === "none") return "Got it";
  return "Open";
}

function fromLabel(n: NotificationRow): string {
  if (n.from) return n.from;
  const s = n.source.replace(/[-_]+/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "Mana";
}

// Relative time up to "Yesterday", then the date (design language: no "16d ago").
function when(unix: number): string {
  const now = Math.floor(Date.now() / 1000);
  const diff = now - unix;
  if (diff < 60) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const today = Math.floor(startOfToday.getTime() / 1000);
  if (unix >= today) return `${Math.floor(diff / 3600)}h ago`;
  if (unix >= today - DAY) return "Yesterday";
  return new Date(unix * 1000).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

// The notes pane mounts on demand: switch to it, then ask until it answers.
function openNote(origin: HTMLElement, file: string): void {
  origin.dispatchEvent(new CustomEvent("notif-navigate", { detail: { mode: "canvas" }, bubbles: true, composed: true }));
  const ask = (): boolean => {
    let heard = false;
    window.dispatchEvent(new CustomEvent("mana:open-note", { detail: { file, ack: () => { heard = true; } } }));
    return heard;
  };
  if (ask()) return;
  const start = performance.now();
  const tick = (): void => {
    if (!ask() && performance.now() - start < 4000) setTimeout(tick, 100);
  };
  setTimeout(tick, 50);
}

@customElement("notifications-section")
export class NotificationsSection extends TailwindElement {
  private store = new StoreController(this, manaStore, (s) => ({
    items: s.notifications,
    unread: s.notificationsUnread,
  }));

  @state() private loaded = false;
  @state() private aboutOpen = false;
  // Cards just handed to an agent, shown as done for a few seconds in place.
  @state() private handed: Array<{ row: NotificationRow; to: string }> = [];
  // Unread when he opened the page (or arrived while it was open): dotted for this visit.
  private fresh = new Set<number>();
  private seenTimer?: ReturnType<typeof setTimeout>;
  private onVisible = () => this.markSeenSoon();

  override connectedCallback(): void {
    super.connectedCallback();
    this.loaded = manaStore.getState().notifications.length > 0;
    void manaStore.getState().loadNotifications().finally(() => { this.loaded = true; });
    document.addEventListener("visibilitychange", this.onVisible);
    this.stopFront = watchFront(this, (front) => { if (front) this.markSeenSoon(); });
  }
  private stopFront?: () => void;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("visibilitychange", this.onVisible);
    this.stopFront?.();
    if (this.seenTimer) clearTimeout(this.seenTimer);
  }

  override willUpdate(): void {
    for (const n of manaStore.getState().notifications) if (n.read_at == null) this.fresh.add(n.id);
  }

  override updated(): void {
    this.markSeenSoon();
  }

  // He's looking at the page: everything on it is seen, which clears the dot.
  private markSeenSoon(): void {
    if (this.seenTimer || document.visibilityState !== "visible" || !onFrontPage(this)) return;
    if (manaStore.getState().notificationsUnread === 0) return;
    this.seenTimer = setTimeout(() => {
      this.seenTimer = undefined;
      if (this.isConnected && document.visibilityState === "visible" && onFrontPage(this)) void manaStore.getState().markAllNotificationsRead();
    }, 800);
  }

  private act(n: NotificationRow): void {
    const action = parseAction(n.action);
    if (action.type === "agent") {
      this.handed = [...this.handed, { row: n, to: action.to }];
      setTimeout(() => { this.handed = this.handed.filter((h) => h.row.id !== n.id); }, HANDED_MS);
    } else if (action.type === "url") {
      window.open(action.href, "_blank", "noopener");
    } else if (action.type === "note") {
      openNote(this, action.file);
    } else if (action.type === "mode" && action.hash?.startsWith(`#/app/${action.mode}?`)) {
      // A place in the page: its address opens the page there (lib/tool-routes.ts), e.g. a WhatsApp chat.
      if (location.hash === action.hash) window.dispatchEvent(new HashChangeEvent("hashchange"));
      else location.hash = action.hash;
    } else if (action.type === "persona" || action.type === "mode") {
      // A "new face to add?" card lands on the Circle confirm review, not just
      // the tab: a one-shot intent the Circle pane consumes on arrival
      // (localStorage covers a fresh mount; the event covers it mounted).
      if (n.kind === "circle-suggest") {
        try { localStorage.setItem("circle.intent", "review"); } catch { /* private mode */ }
        document.dispatchEvent(new CustomEvent("circle-open-review"));
      }
      const detail = action.type === "persona" ? { persona: action.persona } : { mode: action.mode };
      this.dispatchEvent(new CustomEvent("notif-navigate", { detail, bubbles: true, composed: true }));
    }
    void manaStore.getState().actOnNotification(n.id);
  }

  private dismiss(id: number): void {
    void manaStore.getState().dismissNotification(id);
  }

  override render() {
    const items = this.store.state.notifications;
    const handedIds = new Set(this.handed.map((h) => h.row.id));
    // Handed cards keep their place in the list until they fade.
    const rows = [...items.filter((n) => !handedIds.has(n.id)), ...this.handed.map((h) => h.row)]
      .sort((a, b) => b.created_at - a.created_at || b.id - a.id);
    return html`
      <div class="flex flex-col flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable]">
        <div class="by-lights [--lead:16px] flex items-center justify-between gap-3 px-4 pt-3 pb-2">
          <div class="flex items-center gap-2">
            <h2 class="page-name text-base font-semibold text-ink">Notifications</h2>
            <button
              type="button"
              class="text-muted hover:text-ink text-sm leading-none"
              @click=${() => (this.aboutOpen = true)}
              aria-label="About notifications"
            >ⓘ</button>
          </div>
          ${items.length > 0
            ? html`<button
                type="button"
                class="text-xs text-muted hover:text-ink px-2 py-1 rounded-md hover:bg-hover"
                @click=${() => void manaStore.getState().clearAllNotifications()}
              >Clear all</button>`
            : nothing}
        </div>
        ${rows.length === 0
          ? this.loaded
            ? html`<div class="px-4 py-12 text-center text-sm text-muted">You're all caught up.</div>`
            : nothing
          : html`<ul class="px-2 pb-4 space-y-0.5">${rows.map((n) => this.renderCard(n))}</ul>`}
        <sc-dialog label="About notifications" ?open=${this.aboutOpen} @sc-hide=${() => (this.aboutOpen = false)}>
          <p class="text-muted leading-relaxed">
            Each card says what happened and has one button: it does the thing, or takes you where it gets done.
            Hand to an agent sends the details to that app's inbox, and the next agent session there picks them up.
            Cards clear themselves after 30 days, or sooner once they no longer apply.
          </p>
        </sc-dialog>
      </div>
    `;
  }

  private renderCard(n: NotificationRow) {
    const handed = this.handed.find((h) => h.row.id === n.id);
    if (handed) {
      const inbox = handed.to === "mana" ? "Mana's" : `${handed.to.charAt(0).toUpperCase()}${handed.to.slice(1)}'s`;
      return html`
        <li class="flex items-start gap-2.5 px-3 py-3 rounded-lg" role="status">
          <span class="mt-0.5 shrink-0 text-accent" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
          </span>
          <p class="flex-1 min-w-0 text-sm text-muted leading-snug">
            Handed to an agent. ${inbox} inbox has it, and the next agent session there picks it up.
          </p>
        </li>
      `;
    }
    const action = parseAction(n.action);
    const isNew = this.fresh.has(n.id);
    return html`
      <li class="group relative flex items-start gap-2.5 px-3 py-3 rounded-lg hover:bg-hover">
        <span
          class="mt-[7px] w-1.5 h-1.5 rounded-full shrink-0 ${isNew ? "bg-blue-500" : "bg-transparent"}"
          aria-label=${isNew ? "New" : nothing}
        ></span>
        <div class="flex-1 min-w-0">
          <p class="text-sm text-ink leading-snug pr-6">${n.title}</p>
          ${n.body ? html`<p class="text-xs text-muted mt-1 leading-snug whitespace-pre-line line-clamp-4">${n.body}</p>` : nothing}
          <div class="flex items-center justify-between gap-3 mt-1.5">
            <span class="text-[11px] text-muted truncate">${fromLabel(n)} · ${when(n.created_at)}</span>
            <button
              type="button"
              class="shrink-0 px-2 py-1 rounded-md text-xs font-semibold text-accent hover:bg-accent-soft"
              @click=${() => this.act(n)}
            >${buttonLabel(action)}</button>
          </div>
        </div>
        <button
          type="button"
          class="absolute top-2.5 right-2.5 p-1 rounded-md opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 text-muted hover:text-ink"
          aria-label="Dismiss"
          @click=${() => this.dismiss(n.id)}
        >
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </li>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "notifications-section": NotificationsSection;
  }
}
