// Notifications: the producers that work out "what's due right now", and what
// happens when the owner presses a card's one action. The contract (one plain
// sentence, one action, gone after 30 days at most) is notification-kinds.ts.
//
// On every GET /api/notifications the server calls runProducers() for the
// current user. Each producer looks at DB state and today's date and posts
// the cards that should be live now, each under an occurrence-stamped dedup
// key (week, date, purchase), and returns those keys. notify() skips a key
// already used, live or dismissed, so re-running on every fetch adds nothing
// and a dismissed card stays gone. A live card whose key its producer no
// longer returns has had its moment (the payment got logged, the milk was
// used, the week got its plan), so it retires on the spot.
//
// Keep producers cheap: they run on every fetch.

import { db, currentUser, isoWeek, notify, listGrocery, getSetting, sendAgentMessage, listAgentMessages, listOfficeApps } from "./db";
import { recurringDueSoon } from "./finance-recurring";
import { nextMeetsDue, listPersonSuggestions } from "./circle";
import { actionOf, handOffMessage } from "./notification-kinds";
import { OWNER } from "./owner";
import type { ConsolidationReport } from "./memory-consolidate";
import type { IsoWeek, NotificationRow } from "../types";

// The toggles in Settings → Notifications. Each one mutes one or more kind
// slugs (the producers below and notify() callers emit them); muting writes
// `user:<login>:notif.<kind>.enabled = false` for every kind in the group.
// Kinds not listed can't be muted on purpose: system alerts (job-failed,
// job-overdue, agent-run-failed, memory-eval-regression, memory-consolidation,
// agent-report) and publisher cards always show, and the weekly planning
// nudges are already gated by the reviews setting. Add a group here only for
// a reminder someone would really want to turn off.
export const NOTIFICATION_GROUPS: Array<{ id: string; label: string; description: string; kinds: string[] }> = [
  { id: "morning-brief", label: "Morning brief", description: "The 07:00 card with today's top tasks, overnight status and deadlines.", kinds: ["morning-brief"] },
  { id: "recurring-due", label: "Payments due", description: "The day before a recurring payment or income is logged.", kinds: ["recurring-due"] },
  { id: "pantry-expiry", label: "Pantry expiry", description: "When something in the pantry is about to expire.", kinds: ["pantry-expiry"] },
  { id: "circle", label: "Circle reminders", description: "When a catch-up you planned is due, or Mana spots someone worth adding.", kinds: ["circle-meet", "circle-suggest"] },
  { id: "handoff-stale", label: "Waiting handoffs", description: "When a fix one project sent another has waited over a week.", kinds: ["handoff-stale"] },
];

const nowSeconds = (): number => Math.floor(Date.now() / 1000);
/** A fix unread this long gets a card (the owner's pick, 2026-12-03). */
export const STALE_HANDOFF_SECONDS = 7 * 86400;
/** Inbox addresses as one key: "Acme", "acme" and "contact_point" match their app. */
const normAddress = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "");
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const shortDay = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const capitalised = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

// 0 Sun .. 6 Sat, in the server's local timezone (the Pro runs in the owner's tz).
function dayOfWeek(): number {
  return new Date().getDay();
}

const commitmentCountStmt = db.prepare<[IsoWeek, string], { n: number }>(
  `SELECT COUNT(*) AS n FROM weekly_commitments WHERE week = ? AND user_login = ? AND hidden = 0`
);

// The weekly planning nudges are off for the owner unless reviews are on.
function reviewsOff(user: string): boolean {
  return user === OWNER.login
    && getSetting(`user:${user}:sentinel.reviews_enabled`) !== "true";
}

interface Ctx { week: IsoWeek; dow: number; user: string; commits: number }
// A producer posts the cards of its kind that should be live now and returns
// their dedup keys. Producers are independent; order doesn't matter.
interface Producer { kind: string; run: (ctx: Ctx) => string[] }

const PRODUCERS: Producer[] = [
  // Start of the week with nothing planned yet. Retires once it has a plan,
  // and on Wednesday.
  {
    kind: "monday-standup",
    run: ({ week, dow, commits, user }) => {
      if (reviewsOff(user) || !(dow === 1 || dow === 2) || commits > 0) return [];
      const key = `monday-standup:${week}`;
      notify({ source: "system", kind: "monday-standup", title: "This week has no commitments yet; pick 1 to 3 so it has a plan.", dedupKey: key });
      return [key];
    },
  },
  // End of a week that had a plan: time to close it out. Retires on Monday.
  {
    kind: "weekly-review-due",
    run: ({ week, dow, commits, user }) => {
      if (reviewsOff(user) || !(dow === 5 || dow === 6 || dow === 0) || commits === 0) return [];
      const key = `weekly-review-due:${week}`;
      notify({ source: "system", kind: "weekly-review-due", title: "The week ends Sunday; close it out and set next week's commitments.", dedupKey: key });
      return [key];
    },
  },
  // Pantry items from 2 days before their expiry to a week after it.
  // Expiry = bought_at + shelf_life_days (the keeper estimates shelf life).
  // Shared list, so both residents get their own card. Older than a week, the
  // card is stale (in May's data: "milk expired 115d ago"): it retires and the
  // pantry list still shows the item.
  {
    kind: "pantry-expiry",
    run: () => {
      const now = nowSeconds();
      const keys: string[] = [];
      for (const it of listGrocery("pantry")) {
        if (!it.shelf_life_days || !it.bought_at) continue;
        const daysLeft = Math.floor((it.bought_at + it.shelf_life_days * 86400 - now) / 86400);
        if (daysLeft > 2 || daysLeft < -7) continue;
        // bought_at in the key: a dismissed card stays gone for this purchase,
        // and a re-bought item gets a fresh one.
        const key = `pantry-expiry:${it.id}:${it.bought_at}`;
        const name = capitalised(it.name.trim());
        const title =
          daysLeft < -1 ? `${name} expired ${-daysLeft} days ago and is still in the pantry.`
          : daysLeft === -1 ? `${name} expired yesterday and is still in the pantry.`
          : daysLeft === 0 ? `${name} expires today; use it or toss it.`
          : daysLeft === 1 ? `${name} expires tomorrow; use it soon.`
          : `${name} expires in ${daysLeft} days; use it soon.`;
        notify({ source: "grocery", kind: "pantry-expiry", title, dedupKey: key });
        keys.push(key);
      }
      return keys;
    },
  },
  // Recurring payments and income that auto-log today or tomorrow, one card
  // per day, so there's a window to skip or change them. Retires once the day
  // has passed.
  {
    kind: "recurring-due",
    run: () => {
      const today = isoDay(Date.now());
      const byDate = new Map<string, ReturnType<typeof recurringDueSoon>>();
      for (const r of recurringDueSoon(1)) byDate.set(r.date, [...(byDate.get(r.date) ?? []), r]);
      const keys: string[] = [];
      for (const [date, items] of byDate) {
        const when = date === today ? "today" : "tomorrow";
        const money = (r: (typeof items)[number]) => `${r.type === "income" ? "+" : ""}${r.amount} ${r.currency}`;
        const key = `recurring-due:${date}:${items.map((r) => r.id).sort((a, b) => a - b).join(",")}`;
        const what = items.every((r) => r.type === "income") ? "incomes" : items.some((r) => r.type === "income") ? "items" : "payments";
        const first = items[0]!;
        notify({
          source: "finance",
          kind: "recurring-due",
          title: items.length === 1
            ? `${first.name} (${money(first)}) gets logged ${when}; skip or change it before then.`
            : `${items.length} recurring ${what} get logged ${when}; skip or change any before then.`,
          body: items.length === 1 ? null : items.map((r) => `${r.name} ${money(r)}`).join(" · "),
          dedupKey: key,
        });
        keys.push(key);
      }
      return keys;
    },
  },
  // A catch-up he planned, from its day to a week late. dedupKey carries the
  // date, so rescheduling retires the old card and the new date gets one.
  {
    kind: "circle-meet",
    run: () => {
      const today = isoDay(Date.now());
      const weekAgo = isoDay(Date.now() - 7 * 86400_000);
      const keys: string[] = [];
      for (const m of nextMeetsDue(today)) {
        if (m.date < weekAgo) continue;
        const key = `circle-meet:${m.id}:${m.date}`;
        notify({
          source: "circle",
          kind: "circle-meet",
          title: m.date < today
            ? `Your catch-up with ${m.name} was due ${shortDay(m.date)} and isn't logged yet.`
            : `You planned to catch up with ${m.name} today.`,
          dedupKey: key,
        });
        keys.push(key);
      }
      return keys;
    },
  },
  // People the nightly harvest noticed in his chats who aren't in Circles. The
  // action opens the Circle pane's "to confirm" review; confirming or
  // rejecting deletes the suggestion, which retires the card.
  {
    kind: "circle-suggest",
    run: () => {
      const keys: string[] = [];
      for (const s of listPersonSuggestions()) {
        const key = `circle-suggest:${s.id}`;
        const who = s.person_hint?.trim() || "Someone";
        notify({ source: "circle", kind: "circle-suggest", title: `${who} came up in your chats and isn't in Circles yet.`, body: s.suggestion, dedupKey: key });
        keys.push(key);
      }
      return keys;
    },
  },
  // Agent handoffs mostly don't come here: agents read their own inbox at
  // session start, and a bell card per message was pure noise (127 in a
  // month, every one dismissed). What does come: one card per project whose
  // fixes from other projects have sat unread over a week, because nobody
  // opened a session there (one app's waited two months, found 2026-12-03).
  // FYIs never count. The key carries the newest stale id, so a dismissed
  // card stays gone until another fix goes stale; it retires once all are read.
  {
    kind: "handoff-stale",
    run: () => {
      const cutoff = nowSeconds() - STALE_HANDOFF_SECONDS;
      const stale = listAgentMessages({ unreadOnly: true }).filter((m) => m.kind !== "fyi" && m.created_at <= cutoff);
      if (!stale.length) return [];
      const names = new Map<string, string>();
      for (const a of listOfficeApps()) names.set(normAddress(a.name.replace(/\s*\(.*\)\s*$/, "")), a.name.replace(/\s*\(.*\)\s*$/, ""));
      const byInbox = new Map<string, typeof stale>();
      for (const m of stale) {
        const k = normAddress(m.to_agent);
        if (!byInbox.has(k)) byInbox.set(k, []);
        byInbox.get(k)!.push(m);
      }
      const keys: string[] = [];
      for (const [k, msgs] of byInbox) {
        const who = names.get(k) || msgs[0]!.to_agent;
        const oldestDays = Math.floor((nowSeconds() - Math.min(...msgs.map((m) => m.created_at))) / 86400);
        const n = msgs.length;
        const key = `handoff-stale:${k}:${Math.max(...msgs.map((m) => m.id))}`;
        notify({
          source: "inbox",
          kind: "handoff-stale",
          title: `${who} has ${n === 1 ? "a fix" : `${n} fixes`} from other projects waiting ${oldestDays} days; open a session there to clear ${n === 1 ? "it" : "them"}.`,
          body: msgs.slice(0, 3).map((m) => `From ${m.from_agent}: ${m.subject || m.body.replace(/\s+/g, " ").slice(0, 80)}`).join("\n"),
          dedupKey: key,
        });
        keys.push(key);
      }
      return keys;
    },
  },
];

// Live cards of a kind whose key isn't in `keep`: their moment has passed.
const retireKindStmt = db.prepare(
  `UPDATE notifications SET expires_at = @ts
   WHERE user_login = @user AND kind = @kind AND dismissed_at IS NULL AND expires_at > @ts
     AND (dedup_key IS NULL OR dedup_key NOT IN (SELECT value FROM json_each(@keep)))`
);

export function runProducers(): void {
  const week = isoWeek();
  const dow = dayOfWeek();
  const user = currentUser();
  const commits = commitmentCountStmt.get(week, user)?.n ?? 0;
  const ctx = { week, dow, user, commits };
  for (const p of PRODUCERS) {
    try {
      const keep = p.run(ctx);
      retireKindStmt.run({ user, kind: p.kind, keep: JSON.stringify(keep), ts: nowSeconds() });
    } catch {
      // A bad producer must never break the page. Its cards stay as they were.
    }
  }
}

const retireKeyPrefixStmt = db.prepare(
  `UPDATE notifications SET expires_at = @ts
   WHERE user_login = @user AND dismissed_at IS NULL AND expires_at > @ts
     AND dedup_key IS NOT NULL AND substr(dedup_key, 1, length(@prefix)) = @prefix`
);

/** Retire the current user's live cards whose dedup key starts with one of
 * these: what they were about is over (a broken job ran ok again). */
export function retireNotifications(keyPrefixes: string[]): number {
  const user = currentUser();
  const ts = nowSeconds();
  let n = 0;
  for (const prefix of keyPrefixes) n += retireKeyPrefixStmt.run({ user, prefix, ts }).changes;
  return n;
}

const liveCardStmt = db.prepare<[number, string, number], NotificationRow>(
  `SELECT * FROM notifications WHERE id = ? AND user_login = ? AND dismissed_at IS NULL AND expires_at > ?`
);
const actedStmt = db.prepare(
  `UPDATE notifications SET acted_at = @ts, read_at = COALESCE(read_at, @ts), dismissed_at = @ts
   WHERE id = @id AND user_login = @user AND dismissed_at IS NULL`
);

/** He pressed a card's action. Navigation happens in the page; here the card
 * is done (acted on and cleared), and a hand-off goes to that agent's inbox,
 * where its next session picks it up. Pressing twice sends it once. */
export const actOnNotification = db.transaction((id: number): { ok: boolean; handedTo?: string } => {
  const user = currentUser();
  const ts = nowSeconds();
  const row = liveCardStmt.get(id, user, ts);
  if (!row) return { ok: false };
  const action = actionOf(row);
  let handedTo: string | undefined;
  if (action.type === "agent") {
    const msg = handOffMessage(row, action.brief, ts);
    sendAgentMessage({ from: "notifications", to: action.to, subject: msg.subject, body: msg.body });
    handedTo = action.to;
  }
  actedStmt.run({ id, user, ts });
  return handedTo ? { ok: true, handedTo } : { ok: true };
});

/** The weekly memory tidy-up, only when something in it needs a person: a
 * memory to check, a note edit to approve, or a step that failed. Merges and
 * replacements alone stay in the vault's report: he opened 2 of 9 of those
 * cards. The details go to the agent he hands it to. */
export function notifyConsolidation(r: ConsolidationReport): void {
  const doubts = r.doubts.length, edits = r.suggestions.length, errors = r.errors.length;
  if (!doubts && !edits && !errors) return;
  const parts = [
    doubts ? `${doubts} ${doubts === 1 ? "memory" : "memories"} in doubt` : "",
    edits ? `${edits} note ${edits === 1 ? "edit" : "edits"} to approve` : "",
  ].filter(Boolean);
  const title = parts.length
    ? `This week's memory tidy-up left ${parts.join(" and ")}.`
    : `This week's memory tidy-up hit ${errors} ${errors === 1 ? "error" : "errors"}; the rest ran.`;
  const clip = (t: string, n = 200) => { const s = t.replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
  const brief = [
    ...r.doubts.slice(0, 10).map((x) => `In doubt: ${clip(x.text)} (${x.id}: ${x.note})`),
    ...r.suggestions.slice(0, 10).map((x) => `Note edit, ${x.source}: ${x.replacement ? `"${clip(x.replacement, 240)}"` : x.dated ? "take out of recall" : "remove"} (${x.reason})`),
    ...r.errors.slice(0, 5).map((e) => `Failed step: ${clip(e)}`),
    `Also in this run: ${r.merged.length} merged, ${r.superseded.length} replaced.`,
    `Full report: ${r.report}. Undo the run: ${r.run}.`,
    doubts ? `Settle the doubts yourself; the report lists them all. For each, look at what it's about: the project's repo and decision records (get_project_context gives the folder), its notes, or the live address. Then revise_memory: its own text confirms it, new text corrects it. Ask ${OWNER.firstName} only what nothing else can answer. Dropping one takes his yes.` : "",
    edits ? `Go through the note edits with ${OWNER.firstName}. Change no note he hasn't agreed to.` : "",
  ].filter(Boolean).join("\n");
  notify({ source: "memory", kind: "memory-consolidation", title, action: { type: "agent", to: "mana", brief }, dedupKey: `memory-consolidation:${r.run}` });
}
