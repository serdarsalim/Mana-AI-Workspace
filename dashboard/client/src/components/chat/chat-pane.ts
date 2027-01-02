// Middle of the left pane. Scrollable list of <chat-message> rows + a
// live mentor bubble that streams text deltas during an in-flight SSE
// reply. Listens for `user-send` from <chat-composer> so it can append
// the optimistic user bubble + a live mentor bubble before the server
// has acknowledged anything.

import { html, nothing } from "lit";
import { customElement, state, query } from "lit/decorators.js";
import { TailwindElement } from "@/base/tailwind-element";
import { chatKey, manaStore, activePersona, openGroup, PERSONA_LABELS } from "@/store/mana-store";
import { bindStore } from "@/store/lit-binding";
import { SITE } from "@/lib/site";
import { ownerTimeZone } from "@/lib/owner-time";
import "./chat-message";
import "./group-start";
import type { ChatMessage as ChatMessageEl } from "./chat-message";
import type { MessageRow, Attachment, GroupSide } from "@shared/types";

// Full, readable thread timestamp for the top of the conversation, e.g.
// "Sat, May 30 2026 22:36" in the owner's zone. en-US gives us
// "Sat, May 30, 2026, 22:36"; strip the commas around the year to match.
function fmtDay(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString("en-GB", { timeZone: ownerTimeZone(), weekday: "short", day: "numeric", month: "short", year: "numeric" });
}
function fmtFull(ts: number): string {
  return new Date(ts * 1000)
    .toLocaleString("en-US", {
      timeZone: ownerTimeZone(),
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
    .replace(/(\d), (\d{4}),/, "$1 $2");
}

interface LiveBubble {
  id: string;
  role: "user" | "mentor";
  content: string;
  attachments: Attachment[];
  /** In a group chat: who is answering, and what went wrong with it. */
  speaker?: Speaker;
  problem?: string;
}

interface Speaker { side: GroupSide; name: string }

interface UserSendDetail {
  text: string;
  /** In a group chat: who answers. Each gets a bubble of its own. */
  speakers?: Speaker[];
  /** The two answer each other, with no message of his. */
  reply?: boolean;
  attachments: Array<{ url: string }>;
  liveDetail: {
    append?: (chunk: string, by?: GroupSide) => void;
    fail?: (problem: string, by: GroupSide) => void;
    finalize?: () => void;
  };
}

// A message the user submitted while a turn was already streaming. Shown
// immediately as a dim "waiting" bubble so the composer feels responsive;
// graduates into a real live turn when the queue drains. Kept separate from
// `live` so the post-turn messages refetch (which clears `live`) can't wipe
// messages that haven't been sent yet.
interface PendingBubble {
  id: string;
  text: string;
  attachments: Array<{ url: string }>;
}

@customElement("chat-pane")
export class ChatPane extends TailwindElement {
  @state() private live: LiveBubble[] = [];
  @state() private pending: PendingBubble[] = [];
  @query("[data-scroll]") private scroller?: HTMLElement;

  private unsubMessages?: () => void;
  private unsubCurrent?: () => void;
  private unsubThreads?: () => void;
  private unsubMode?: () => void;
  private unsubMore?: () => void;
  private unsubFresh?: () => void;
  /** At the end of the chat: what's new keeps it there. Scrolled up, it stays where he reads. */
  private atEnd = true;
  /** The pane shown (a phone's Chat tab), the keyboard up, a picture loaded: the end moves, and the chat with it. */
  private readonly resized = new ResizeObserver(() => { if (this.atEnd && this.keepFromEnd == null) this.scrollToBottom(); });
  /** How far from the end he was when he asked for earlier messages, to keep his place. */
  private keepFromEnd: number | null = null;
  private prevChat = 0;
  private liveMentorId: string | null = null;
  // Snapshot of the persisted messages taken when a live turn starts. While a
  // live overlay is showing, we render this frozen list instead of the live
  // store slice — otherwise a mid-stream refetch (e.g. the visibility/focus
  // sync in mana-app, which reloads messages) injects the just-persisted user
  // row and we render the in-flight turn twice. Cleared when the overlay is.
  private frozenMessages: MessageRow[] | null = null;

  private onUserSend = (e: Event): void => {
    const detail = (e as CustomEvent<UserSendDetail>).detail;
    if (!detail) return;
    const userId = `live_user_${Date.now()}`;
    const mentorId = `live_mentor_${Date.now()}`;
    const answers = detail.speakers?.length
      ? detail.speakers.map((speaker) => ({ id: `${mentorId}_${speaker.side}`, speaker }))
      : [{ id: mentorId, speaker: undefined }];
    const idOf = (by?: GroupSide): string => (answers.find((a) => a.speaker?.side === by) ?? answers[0]!).id;
    this.liveMentorId = mentorId;
    // Freeze the persisted list as it stands before we overlay the optimistic
    // turn, so a mid-stream refetch can't duplicate the new user bubble.
    if (!this.frozenMessages) this.frozenMessages = manaStore.getState().messages;
    this.live = [
      ...this.live,
      ...(detail.reply ? [] : [{
        id: userId,
        role: "user" as const,
        content: detail.text,
        attachments: detail.attachments.map((a) => ({ url: a.url })),
      }]),
      ...answers.map(({ id, speaker }) => ({ id, role: "mentor" as const, content: "", attachments: [], speaker })),
    ];
    detail.liveDetail.append = (chunk, by) => this.appendToMentor(idOf(by), chunk);
    detail.liveDetail.fail = (problem, by) => {
      this.live = this.live.map((b) => (b.id === idOf(by) ? { ...b, problem } : b));
    };
    detail.liveDetail.finalize = () => {
      // Don't clear `live` here — keep showing the bubble until the store
      // refetch swaps in the persisted message. We clear on the next
      // messages-slice change in the subscriber below.
      this.liveMentorId = null;
    };
    this.atEnd = true;
    void this.updateComplete.then(() => this.scrollToBottom());
  };

  private appendToMentor(id: string, chunk: string): void {
    this.live = this.live.map((b) => (b.id === id ? { ...b, content: b.content + chunk } : b));
    // Append directly to the DOM node to avoid full re-renders on every
    // text delta — Lit will still patch on the next render() but this
    // keeps incremental streaming smooth.
    const el = this.renderRoot.querySelector<ChatMessageEl>(`chat-message[data-live-id="${id}"]`);
    if (el) {
      el.content = (el.content || "") + chunk;
    }
    requestAnimationFrame(() => { if (this.atEnd) this.scrollToBottom(); });
  }

  private onScroll = (): void => {
    const sc = this.scroller;
    if (sc?.clientHeight) this.atEnd = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80;
  };

  private earlier = async (): Promise<void> => {
    const sc = this.scroller;
    if (sc) this.keepFromEnd = sc.scrollHeight - sc.scrollTop;
    try { await manaStore.getState().loadEarlier(); } catch { this.keepFromEnd = null; }
  };

  scrollToBottom(): void {
    const sc = this.scroller;
    if (!sc) return;
    sc.scrollTop = sc.scrollHeight;
  }

  // Light DOM rendering means the host element itself can be made into a
  // block-level flex column. Setting these styles in connectedCallback so we
  // don't fight whatever utility classes the parent slaps on the host.
  override createRenderRoot(): HTMLElement | DocumentFragment {
    const root = super.createRenderRoot();
    (this as unknown as HTMLElement).style.display = "block";
    return root;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubMessages = bindStore(this, manaStore, (s) => s.messages);
    this.unsubCurrent = bindStore(this, manaStore, (s) => s.currentThreadId);
    this.unsubMore = bindStore(this, manaStore, (s) => s.moreMessages);
    this.unsubFresh = bindStore(this, manaStore, (s) => s.freshChat);
    // Persona label tracks the current thread's persona (when one exists)
    // and the right-pane mode's default persona (when no thread is active).
    // Bind both slices so the "Talking to:" header stays accurate.
    this.unsubThreads = bindStore(this, manaStore, (s) => s.threads);
    this.unsubMode = bindStore(this, manaStore, (s) => s.rightPaneMode);
    this.prevChat = chatKey(manaStore.getState());

    // Clear the live overlay whenever the persisted messages slice changes
    // (the post-send refetch replaces our optimistic bubbles).
    manaStore.subscribe((s, prev) => {
      if (s.messages !== prev.messages) {
        // Only drop the live overlay if we're not actively streaming. When we
        // do, unfreeze so the fresh persisted list (with the full turn) shows.
        if (!this.liveMentorId) {
          this.live = [];
          this.frozenMessages = null;
        }
      }
      if (chatKey(s) !== this.prevChat) {
        this.prevChat = chatKey(s);
        this.atEnd = true;
        this.live = [];
        this.pending = [];
        this.liveMentorId = null;
        this.frozenMessages = null;
      }
    });

    void this.updateComplete.then(() => {
      const sc = this.scroller;
      if (sc && this.isConnected) for (const el of [sc, sc.firstElementChild]) if (el) this.resized.observe(el);
    });

    // composer is a sibling — listen on document so the bubbled event reaches us.
    document.addEventListener("user-send", this.onUserSend as EventListener);
    document.addEventListener("slash-message", this.onSlashMessage as EventListener);
    document.addEventListener("queue-add", this.onQueueAdd as EventListener);
    document.addEventListener("queue-remove", this.onQueueRemove as EventListener);
    document.addEventListener("queue-clear", this.onQueueClear as EventListener);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.resized.disconnect();
    this.unsubMessages?.();
    this.unsubCurrent?.();
    this.unsubMore?.();
    this.unsubFresh?.();
    this.unsubThreads?.();
    this.unsubMode?.();
    document.removeEventListener("user-send", this.onUserSend as EventListener);
    document.removeEventListener("slash-message", this.onSlashMessage as EventListener);
    document.removeEventListener("queue-add", this.onQueueAdd as EventListener);
    document.removeEventListener("queue-remove", this.onQueueRemove as EventListener);
    document.removeEventListener("queue-clear", this.onQueueClear as EventListener);
  }

  // Queued-message previews. queue-add shows the bubble the instant the user
  // hits Enter on a busy thread; queue-remove drops it as it graduates into a
  // live turn; queue-clear wipes them on /stop.
  private onQueueAdd = (e: Event): void => {
    const d = (e as CustomEvent<PendingBubble>).detail;
    if (!d) return;
    this.pending = [...this.pending, { id: d.id, text: d.text, attachments: d.attachments ?? [] }];
    void this.updateComplete.then(() => this.scrollToBottom());
  };

  private onQueueRemove = (e: Event): void => {
    const id = (e as CustomEvent<{ id: string }>).detail?.id;
    if (!id) return;
    this.pending = this.pending.filter((p) => p.id !== id);
  };

  private onQueueClear = (): void => {
    this.pending = [];
  };

  private onSlashMessage = (e: Event): void => {
    const detail = (e as CustomEvent<{ user: string; mentor: string }>).detail;
    if (!detail) return;
    const uid = `slash_user_${Date.now()}`;
    const mid = `slash_mentor_${Date.now()}`;
    if (!this.frozenMessages) this.frozenMessages = manaStore.getState().messages;
    this.live = [
      ...this.live,
      { id: uid, role: "user", content: detail.user, attachments: [] },
      { id: mid, role: "mentor", content: detail.mentor, attachments: [] },
    ];
    void this.updateComplete.then(() => this.scrollToBottom());
  };

  override updated(): void {
    // Auto-scroll after Lit paints the new rows. requestAnimationFrame
    // ensures layout has settled so scrollHeight reflects the new content.
    requestAnimationFrame(() => {
      const sc = this.scroller;
      if (sc && this.keepFromEnd != null) { sc.scrollTop = sc.scrollHeight - this.keepFromEnd; this.keepFromEnd = null; }
      else if (this.atEnd) this.scrollToBottom();
    });
  }

  private extractAttachments(m: MessageRow): Attachment[] {
    const tc = m.tool_calls;
    if (tc && Array.isArray(tc.attachments)) return tc.attachments as Attachment[];
    return [];
  }

  /** What somebody else wrote that came with a message of his on WhatsApp (tool_calls.quotes, .forwarded). */
  private passages(m: MessageRow, kind: "quotes" | "forwarded"): string[] {
    const list = m.tool_calls?.[kind];
    return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string" && !!t.trim()) : [];
  }

  /** Who gave an answer in a group chat. */
  private speakerOf(m: MessageRow): Speaker | null {
    const { by, name } = m.tool_calls ?? {};
    return m.role === "mentor" && by && name ? { side: by, name } : null;
  }

  /** In a group chat, once both have answered: one round in which they answer each other. */
  private renderReplyButton(messages: MessageRow[]) {
    if (!openGroup(manaStore.getState()) || this.live.length || this.pending.length || messages.at(-1)?.role !== "mentor") return nothing;
    const said = new Set(messages.filter((m) => m.content.trim()).map((m) => m.tool_calls?.by));
    if (!said.has("claude") || !said.has("gpt")) return nothing;
    return html`<div class="-mt-2"><button type="button" class="chat-reply-round" @click=${() => document.dispatchEvent(new CustomEvent("mana-group-reply"))}>
      <sc-icon name="lucide-messages-square"></sc-icon>Let them reply to each other</button></div>`;
  }

  private mapRole(m: MessageRow): "user" | "mentor" | "error" {
    if (m.role === "user") return "user";
    if (m.role === "mentor") return "mentor";
    // `system` and anything else falls through to mentor styling — errors
    // surface as live bubbles via the composer, not persisted rows.
    return "mentor";
  }

  override render() {
    const state = manaStore.getState();
    const { threads, currentThreadId } = state;
    // While a live turn is in flight, render the snapshot taken at send time —
    // not the live store slice, which a mid-stream refetch may have already
    // grown with the just-persisted user row (the double-bubble glitch).
    const messages = this.frozenMessages ?? state.messages;
    const personaLabel = PERSONA_LABELS[activePersona(state)];
    const current = currentThreadId ? threads.find((t) => t.id === currentThreadId) ?? null : null;
    return html`
      <div class="h-full flex flex-col min-h-0">
        <div
          data-scroll
          @scroll=${this.onScroll}
          class="flex-1 overflow-y-auto px-1 sm:px-4 py-3 min-h-0"
          style="scrollbar-gutter: stable;"
        >
          <!-- Inner column is at least the height of the scroller and uses
               justify-end. Short threads (1-2 messages) get anchored to the
               bottom against the composer (no big white gap on mobile).
               When messages overflow, this column just grows past min-h-full
               and scrolls normally — same pattern ChatGPT/Claude.ai use. -->
          <!-- Reading column: centered, capped at ~736px so a wide window
               doesn't stretch lines edge to edge. Same cap as the composer. -->
          <div class="chat-column min-h-full flex flex-col justify-end gap-7">
            ${state.moreMessages && !this.frozenMessages
              ? html`<div class="text-center text-xs"><button type="button" class="mana-chat-earlier" @click=${this.earlier}>Earlier messages</button></div>`
              : current && !current.main && messages.length
                ? html`<div class="text-center text-xs text-muted -mb-3"><span class="mana-chat-day">${fmtFull(current.started_at)}</span></div>`
                : null}
            ${import.meta.env.VITE_DEMO && !messages.length
              ? html`<chat-message class="block" .chatRole=${"mentor"} .content=${SITE?.greeting ?? ""}></chat-message>`
              : null}
            ${state.freshChat && state.oneChat && currentThreadId == null && !messages.length && !this.live.length && !import.meta.env.VITE_DEMO
              ? html`<group-start></group-start>` : nothing}
            ${messages.map(
            (m, i) => html`${current?.main && fmtDay(m.created_at) !== fmtDay(messages[i - 1]?.created_at ?? 0)
              ? html`<div class="text-center text-xs text-muted -mb-3"><span class="mana-chat-day">${fmtDay(m.created_at)}</span></div>` : null}
              ${m.role === "user" && m.tool_calls?.channel === "whatsapp" && messages[i - 1]?.tool_calls?.channel !== "whatsapp"
                ? html`<div class="text-right text-xs text-muted -mb-5">On WhatsApp</div>` : null}
              <chat-message
                class="block"
                data-row-key=${`chat:${m.id}`}
                data-mana-thread=${currentThreadId}
                .chatRole=${this.mapRole(m)}
                .content=${m.content}
                .attachments=${this.extractAttachments(m)}
                .quoted=${this.passages(m, "quotes")}
                .forwarded=${this.passages(m, "forwarded")}
                .speaker=${this.speakerOf(m)}
                .problem=${m.tool_calls?.problem ?? ""}
                .publisherReferences=${state.rightPaneMode === "publisher"}
              ></chat-message>
            `,
          )}
            ${this.live.map(
              (b) => html`
                <chat-message
                  data-live-id=${b.id}
                  .chatRole=${b.role}
                  .content=${b.content}
                  .attachments=${b.attachments}
                  .pending=${b.role === "mentor"}
                  .speaker=${b.speaker ?? null}
                  .problem=${b.problem ?? ""}
                  .publisherReferences=${state.rightPaneMode === "publisher"}
                ></chat-message>
              `,
            )}
            ${this.renderReplyButton(messages)}
            ${this.pending.map(
              (b) => html`
                <div class="opacity-50">
                  <chat-message
                    .chatRole=${"user"}
                    .content=${b.text}
                    .attachments=${b.attachments}
                    .publisherReferences=${state.rightPaneMode === "publisher"}
                  ></chat-message>
                </div>
              `,
            )}
          </div>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "chat-pane": ChatPane;
  }
}
