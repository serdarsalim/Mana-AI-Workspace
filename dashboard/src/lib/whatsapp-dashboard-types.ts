// What the WhatsApp page's Dashboard gets from GET /api/whatsapp/dashboard (lib/whatsapp-dashboard.ts): what Mana's
// WhatsApp setup did today and in the past week, and what waits for the owner. Types only, so the panel
// (client/src/components/whatsapp/whatsapp-watcher-panel.ts) and public Mana's demo import them too.
//
// Whether the watcher works, and a chat that can't be read or filed, come from the watcher's live status, which the
// page already reads every 5 s; this answer is only what its files on disk say, so it shows while the watcher is down.

/** What happened in a stretch of days. Every key is a count, except costUsd.
 *  A new number is one more key here, one more source of ticks in lib/whatsapp-dashboard.ts, and one more tile in
 *  the panel. */
export interface DashboardCounts {
  /** Messages from other people that Mana read in the watched chats. Not the owner's own, and not the history a chat
   *  showed when Mana started watching it. */
  read: number;
  /** Issues filed as rows in the chats' sheets. */
  rows: number;
  /** Rows already in a sheet that a triage updated: an issue that went on. */
  updated: number;
  /** Tasks added to the owner's week, for issues that need him (a chat's Add tasks to my week). */
  tasks: number;
  /** Notes with a plan written in Notes, or given an update's section (a chat's Write a plan in my notes). */
  notes: number;
  /** Voice notes turned into text. */
  voice: number;
  /** Draft answers Mana wrote for the owner to a question someone asked him (a chat's Draft answers when someone asks me
   *  something): one per draft, however many messages it answers. Each waits for his Send or Skip like any draft. */
  drafted: number;
  /** Drafts the owner approved that went out: on the cockpit's page, or with an older Telegram message's Send. */
  sentApproved: number;
  /** An agent's messages sent on his approval in his chat with that agent. */
  sentOnChat: number;
  /** Voice notes posted back into their chat, a transcript or a summary: on their own (the chat's Post back set to
   *  Automatically) or with Send to chat under the note. */
  sentVoice: number;
  /** His own messages, typed in the cockpit's composer. */
  sentTyped: number;
  /** Mana's own answers to an @mana, sent without his tap and starting "Mana: " (a chat's Mana answers @mana). */
  sentMana: number;
  /** Sends that failed. */
  sendFailed: number;
  /** What Mana's Claude calls would cost at API prices, in dollars: the triage's, and the replies' (a draft answer, an
   *  @mana's answer). Voice-note summaries aren't in it: their cost is written only to the watcher's log. */
  costUsd: number;
}

export type CountKey = keyof DashboardCounts;

/** A draft waiting for the owner's Send or Skip. text: its first words. from: who asked ("mcp:claude-code", "cli",
 *  "transcribe"). kind: a voice note's reply. at: when it was queued, in ms. */
export interface WaitingDraft { chat: string; text: string; from: string; kind: "transcript" | "summary" | null; at: number }

/** A send that failed in the last day: its draft's id (what Dismiss sends; "" when it has none), its chat, its first
 *  words, why, and when, in ms. */
export interface FailedSend { id: string; chat: string; text: string; error: string; at: number }

export interface WhatsappDashboard {
  /** The time zone the days are counted in: the browser's, else the server's. */
  tz: string;
  /** Today in tz, "2026-12-09". */
  today: string;
  /** Today, and the past week: the last 7 days in tz, today included (the activity totals' week). */
  counts: { today: DashboardCounts; week: DashboardCounts };
  /** Drafts waiting for the owner, oldest first (the first to expire), at most DRAFTS_SHOWN. */
  drafts: WaitingDraft[];
  /** How many more wait. */
  draftsMore: number;
  /** Sends that failed in the last 24 hours, newest first, at most FAILED_SHOWN; not the ones the owner dismissed. */
  failed: FailedSend[];
}
