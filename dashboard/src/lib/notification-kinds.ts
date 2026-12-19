// The notification contract. Every card is one plain sentence (its title)
// about what happened and why it matters to the owner, with exactly one action:
// do it, or open the place where it gets done. A card clears itself 30 days
// after it's posted, or sooner when its moment passes (2026-11-22).
//
// Per kind, this file says who it's from (the small label on the card), the
// action it gets when its poster sends none, and whether a newer card of the
// kind replaces the live one. Pure data and helpers with no DB, so db.ts, the
// API and the tests share it.
//
// Why: in the 30 days before this (measured 2026-11-22) about 110 cards
// reached the page and 1 had a button. About half were the same broken jobs
// reported again every day.

import type { NotificationAction, NotificationRow, PersonaKey } from "../types";
import { OWNER } from "./owner";

export const NOTIFICATION_TTL_SECONDS = 30 * 86400;

export interface KindSpec {
  /** Who it's from, shown small on the card. */
  from: string;
  /** The action a card of this kind gets when its poster sends none. */
  action?: NotificationAction;
  /** At most one live card per kind and source: a repost with the same
   * sentence refreshes it quietly, a new sentence replaces it. */
  single?: boolean;
  /** Its body is detail for the agent it's handed to, not for the owner. */
  technical?: boolean;
}

/** Hand the follow-up to the agents that work on Mana, through its inbox. */
const handOff: NotificationAction = { type: "agent", to: "mana" };
const open = (mode: string): NotificationAction => ({ type: "mode", mode });

export const NOTIFICATION_KINDS: Record<string, KindSpec> = {
  "morning-brief": { from: "Morning brief", action: open("goals"), single: true },
  "monday-standup": { from: "Goals", action: { type: "persona", persona: "goals-advisor", label: "Plan the week" } },
  "weekly-review-due": { from: "Goals", action: { type: "persona", persona: "goals-advisor", label: "Review the week" } },
  "recurring-due": { from: "Finance", action: open("finance") },
  "pantry-expiry": { from: "Pantry", action: open("grocery") },
  "circle-meet": { from: "Circles", action: open("circle") },
  "circle-suggest": { from: "Circles", action: { type: "mode", mode: "circle", label: "Review" } },
  "publisher-draft": { from: "Publisher", action: open("publisher") },
  "publisher-post": { from: "Publisher", action: open("publisher") },
  "publisher-metrics": { from: "Publisher", action: open("publisher") },
  notes: { from: "Notes", action: open("canvas") },
  "guest-invite": { from: "Guests", action: open("guests") },
  "job-failed": { from: "Mana jobs", action: handOff, technical: true },
  "job-overdue": { from: "Mana jobs", action: handOff, technical: true },
  "agent-run-failed": { from: "Agents", action: handOff, single: true, technical: true },
  "memory-eval-regression": { from: "Memory", action: handOff, single: true, technical: true },
  "memory-consolidation": { from: "Memory", action: handOff, single: true, technical: true },
  "agent-report": { from: "Agents" },
  "handoff-stale": { from: "Handoffs", action: { type: "mode", mode: "office", label: "Open Projects" } },
  // What the WhatsApp watcher couldn't do: a send, a voice note's post-back, a chat's sheet, reading at all. Each
  // card opens its chat, or the WhatsApp page's Dashboard (dashboard/src/lib/whatsapp-actions.ts).
  whatsapp: { from: "WhatsApp", action: { type: "mode", mode: "whatsapp", hash: "#/app/whatsapp?view=dashboard" } },
};

const PAGE: Record<string, string> = {
  goals: "Goals", grocery: "Shopping", finance: "Finance", circle: "Circles", learn: "Learn", about: `About ${OWNER.firstName}`, "been-to": "Been to", quran: "Quran", books: "Books",
  office: "Projects", publisher: "Publisher", newsroom: "The office", canvas: "Notes", guests: "Guests",
  inbox: "Inbox", tools: "Tools", notify: "Notifications", whatsapp: "WhatsApp",
};
const KEEPER: Partial<Record<PersonaKey, string>> = {
  "goals-advisor": "Ask the advisor",
  "grocery-keeper": "Ask about it",
  "finance-keeper": "Ask about it",
  "circle-keeper": "Ask about it",
  "office-keeper": "Ask about it",
  "learn-coach": "Ask the coach",
  publisher: "Open Publisher",
};

/** The button: the poster's label, or one that says what pressing it does. */
export function actionLabel(a: NotificationAction): string {
  const own = a.label?.trim();
  if (own) return own;
  switch (a.type) {
    case "mode": return `Open ${PAGE[a.mode] ?? a.mode}`;
    case "persona": return KEEPER[a.persona] ?? "Ask Mana";
    case "url": return "Open link";
    case "note": return "Open the note";
    case "agent": return "Hand to an agent";
    default: return "Got it";
  }
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** A place in a page, as its address after the #: the page's own route, then a query of URL-safe characters
 *  (client/src/lib/tool-routes.ts reads it, e.g. requestedChat). */
const PAGE_HASH = /^#\/app\/([a-z0-9-]+)(\?[\w\-.~%!$&'()*+,;=:@/?]*)?$/;

/** Whether hash is a place in mode's page: "#/app/whatsapp?chat=Ops" in whatsapp. */
export function pageHash(mode: string, hash: string): boolean {
  return hash.length <= 2000 && PAGE_HASH.exec(hash)?.[1] === mode;
}

/** An action from outside (the API, agents). An error says what to fix. */
export function parseNotificationAction(raw: unknown): { action: NotificationAction | null } | { error: string } {
  if (raw == null) return { action: null };
  if (typeof raw !== "object" || Array.isArray(raw)) return { error: "action must be an object" };
  const r = raw as Record<string, unknown>;
  const label = typeof r.label === "string" && r.label.trim() ? r.label.trim().slice(0, 40) : undefined;
  const labelled = (a: NotificationAction): { action: NotificationAction } => ({ action: label ? { ...a, label } : a });
  switch (r.type) {
    case "mode": {
      if (typeof r.mode !== "string" || !SLUG.test(r.mode)) return { error: "action.mode must be a page, e.g. goals or finance" };
      const hash = typeof r.hash === "string" ? r.hash.trim() : "";
      if (hash && !pageHash(r.mode, hash)) return { error: `action.hash must be a place in that page, e.g. #/app/${r.mode}?…` };
      return labelled(hash ? { type: "mode", mode: r.mode, hash } : { type: "mode", mode: r.mode });
    }
    case "persona":
      if (typeof r.persona !== "string" || !SLUG.test(r.persona)) return { error: "action.persona must be a persona slug" };
      return labelled({ type: "persona", persona: r.persona as PersonaKey });
    case "url": {
      const href = typeof r.href === "string" ? r.href.trim() : "";
      if (!/^https?:\/\/\S+$/i.test(href)) return { error: "action.href must be an http(s) link" };
      return labelled({ type: "url", href: href.slice(0, 2000) });
    }
    case "note": {
      const file = typeof r.file === "string" ? r.file.trim() : "";
      if (!file || file.startsWith("/") || file.split("/").includes("..")) return { error: "action.file must be a note's file name, e.g. Ideas.md" };
      return labelled({ type: "note", file: file.slice(0, 300) });
    }
    case "agent": {
      const to = (typeof r.to === "string" && r.to.trim() ? r.to.trim() : "mana").toLowerCase();
      if (!SLUG.test(to)) return { error: "action.to must be an app's inbox name, e.g. mana" };
      const brief = typeof r.brief === "string" && r.brief.trim() ? r.brief.trim().slice(0, 6000) : undefined;
      return labelled(brief ? { type: "agent", to, brief } : { type: "agent", to });
    }
    case "none":
      return { action: { type: "none" } };
    default:
      return { error: "action.type must be mode, persona, url, note, agent or none" };
  }
}

export interface CardInput {
  kind: string;
  title: string;
  body?: string | null;
  action?: NotificationAction | null;
  /** Sooner than 30 days, for a card whose moment passes earlier. */
  expiresAt?: number | null;
}

/** A card as it's stored: its one action filled in and labelled, its expiry
 * set and never later than 30 days out. */
export function shapeCard(c: CardInput, now: number): { title: string; body: string | null; action: NotificationAction; expiresAt: number } {
  const spec = NOTIFICATION_KINDS[c.kind];
  let body = c.body?.trim() ? c.body.trim() : null;
  let action: NotificationAction;
  if (c.action && c.action.type !== "none") {
    action = { ...c.action };
  } else if (spec?.action) {
    action = { ...spec.action };
    // A technical card's detail goes with the hand-off, not on the page.
    if (spec.technical && body) {
      if (action.type === "agent") action = { ...action, brief: body };
      body = null;
    }
  } else {
    action = { type: "none" };
  }
  if (action.type === "agent" && !action.brief && body) action = { ...action, brief: body };
  action.label = actionLabel(action);
  const cap = now + NOTIFICATION_TTL_SECONDS;
  const expiresAt = c.expiresAt && c.expiresAt > now ? Math.min(c.expiresAt, cap) : cap;
  return { title: c.title.trim(), body, action, expiresAt };
}

/** What a stored row's action is, legacy rows included: none stored means the
 * kind's default. */
export function actionOf(row: Pick<NotificationRow, "kind" | "action">): NotificationAction {
  let stored: NotificationAction | null = null;
  try {
    stored = row.action ? (JSON.parse(row.action) as NotificationAction) : null;
  } catch {
    stored = null;
  }
  const spec = NOTIFICATION_KINDS[row.kind];
  const action = stored && stored.type !== "none" ? stored : spec?.action ?? stored ?? { type: "none" as const };
  return { ...action, label: actionLabel(action) };
}

/** Who a card is from, for the small label on it. */
export function fromLabel(kind: string, source: string): string {
  const spec = NOTIFICATION_KINDS[kind];
  if (spec && kind !== "agent-report") return spec.from;
  if (source === "claude-code") return "Claude Code";
  const s = source.replace(/[-_]+/g, " ").trim();
  if (!s || s === "agent") return "Agents";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A row as the page gets it: its action labelled and without the agent's
 * brief, technical detail left off, and who it's from. */
export function presentNotification(row: NotificationRow): NotificationRow {
  const action = actionOf(row);
  const shown: NotificationAction = action.type === "agent" ? { type: "agent", to: action.to, label: action.label } : action;
  // Cards from before the contract kept their technical detail in the body.
  const technical = NOTIFICATION_KINDS[row.kind]?.technical === true;
  return { ...row, action: JSON.stringify(shown), body: technical ? null : row.body, from: fromLabel(row.kind, row.source) };
}

const day = (unix: number): string =>
  new Date(unix * 1000).toLocaleDateString("en-GB", { timeZone: OWNER.timeZone, weekday: "short", day: "numeric", month: "short" });

/** The inbox message a hand-off sends: the card's sentence, the brief for the
 * agent, and where it came from. */
export function handOffMessage(row: Pick<NotificationRow, "title" | "body" | "kind" | "source" | "created_at">, brief: string | undefined, at: number): { subject: string; body: string } {
  const detail = brief?.trim() || row.body?.trim() || "";
  return {
    subject: row.title.slice(0, 200),
    body: [
      `${OWNER.firstName} handed this to you from Mana's Notifications on ${day(at)}.`,
      "",
      row.title,
      ...(detail ? ["", detail] : []),
      "",
      `The card: ${row.kind} from ${row.source}, posted ${day(row.created_at)}.`,
    ].join("\n"),
  };
}
