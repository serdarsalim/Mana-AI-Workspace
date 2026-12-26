// How a member uses Mana's own apps, on demand. Raw usage stays raw (the owner,
// 2026-12-03): nothing here is summarised into memory or pushed into agents'
// context. Mana chat and agents call it (usage_get on the cockpit MCP) only
// when a question needs it, e.g. "is this blurb about my Quran reader right?".
//
// Read-only, from the apps' own tables. What an app doesn't store can't show
// here: no app opens, no listening history, no time on screen (see the usage
// log in reports/mana-usage-tracking-spec.md, step 3).

import type Database from "better-sqlite3";
import { QURAN_RECITERS } from "../types";
import { OWNER } from "./owner";
import { dayStart, isoWeekName, localYmd } from "./zone";

/** What each built-in app does and what it records. Given to Mana chat so it
 * knows its own features instead of guessing, and returned with usage. */
export const APP_GUIDE: Record<string, { name: string; does: string; records: string }> = {
  goals: { name: "Goals", does: "Goals with key results, and a weekly plan of tasks (commitments) linked to them. Unfinished tasks carry over to the next week; tasks can repeat weekly. A Parked list holds ideas for later.", records: "goals, key results (done or not), weekly tasks with created/done times and carry-over count (since 29 Nov 2026)" },
  chat: { name: "Chat", does: "One Mana chat across all apps, opened from any app with that app as context, or from a selection (select text, ask about it).", records: "threads and messages, with the app each thread was opened from" },
  quran: { name: "Quran reader", does: "Reads the Quran in Arabic (Madani mushaf layout, tajweed colours) with the Saheeh International English translation (Tanzil, 2011). Plays recitation by Abdullah Al-Matrood or Saad Al-Ghamdi. Keeps the reading spot, one page pin, and a note per verse. Select or highlight a verse to discuss it with Mana in chat.", records: "the latest reading position and reciter, the latest pin, notes per verse, verse discussions in chat, and (from the usage log, since it shipped) each listening session: surah, from which verse to which, minutes, reciter, device, finished or not. Not recorded: silent reading history, or whether two people read together." },
  notes: { name: "Notes", does: "Markdown notes in the vault, editable with chat beside them; a note can be published to the owner's blog as a blog post.", records: "the note files and when they changed (no edit history), and from the usage log which notes he opened" },
  publisher: { name: "Publisher", does: "Drafts LinkedIn posts by pillar (proof, teach, take, story) in his voice, posts them, and tracks impressions, reactions, comments and leads.", records: "drafts, posted posts and their metrics. Posts made directly on LinkedIn are not seen." },
  clips: { name: "Clipper", does: "A Chrome extension that clips a passage from any page and drafts a post from it.", records: "clips, drafts and what was posted" },
  ideas: { name: "Ideas", does: "A quick list of ideas (the Parked tab in Goals).", records: "ideas and when they were added" },
  learn: { name: "Learn", does: "Learning paths that Claude writes for a goal: stops where he watches a clip, questions a client, speaks to an audience, teaches somebody or does a real task, each try measured.", records: "every try at a stop with what was counted, and recordings of his speaking (the first, the best and the two latest per stop)" },
  finance: { name: "Finance", does: "Accounts, budgets per category, transactions in several currencies, recurring items logged automatically, and net worth.", records: "transactions (manual or recurring), budgets, balances, net worth snapshots" },
  grocery: { name: "Grocery", does: "A shared household shopping list and pantry.", records: "items, who added them, when bought or used (not who ticked them)" },
  people: { name: "People (Circles)", does: "People he knows, facts about them, follow-up actions and interactions.", records: "people, facts, actions and when they were done" },
};

export const USAGE_APPS = Object.keys(APP_GUIDE);

/** The app list for Mana chat's instructions: one line each. */
export function appGuideBlock(): string {
  return Object.values(APP_GUIDE).map((a) => `- ${a.name}: ${a.does}`).join("\n");
}

const DAY = 86400;
// The owner's days: every date here is a day on the owner's clock.
const ZONE = OWNER.timeZone;

function ymdToTs(ymd: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || !Number.isFinite(Date.parse(`${ymd}T00:00:00Z`))) throw new UsageError(`dates are YYYY-MM-DD, not "${ymd}"`);
  return dayStart(ymd, ZONE);
}
const klDay = (ts: number) => localYmd(ts, ZONE);
const isoWeekOf = (ts: number) => isoWeekName(ts, ZONE);

export class UsageError extends Error {}

type Row = Record<string, unknown>;

/** Counts per ISO week and the last time, from a list of timestamps. */
function pattern(ts: number[]) {
  const weeks: Record<string, number> = {};
  for (const t of ts) weeks[isoWeekOf(t)] = (weeks[isoWeekOf(t)] || 0) + 1;
  const days = new Set(ts.map(klDay));
  return { total: ts.length, activeDays: days.size, perWeek: weeks, last: ts.length ? klDay(Math.max(...ts)) : null };
}

export interface UsageOpts { app: string; from?: string; to?: string; surahName?: (n: number) => string | null; notesDir?: string; noteMtimes?: { name: string; mtime: number }[] }

/**
 * Usage of one app (or "all") for a login between from and to (inclusive,
 * days on the owner's clock; default the last 30 days). Every app answer carries its
 * guide (what it does, what it records) so the reader knows the blind spots.
 */
export function usageSummary(db: Database.Database, login: string, opts: UsageOpts): Record<string, unknown> {
  const app = (opts.app || "all").toLowerCase();
  if (app !== "all" && !APP_GUIDE[app]) throw new UsageError(`app is one of: all, ${USAGE_APPS.join(", ")}`);
  const now = Math.floor(Date.now() / 1000);
  const to = opts.to ? ymdToTs(opts.to) + DAY : ymdToTs(klDay(now)) + DAY;
  const from = opts.from ? ymdToTs(opts.from) : to - 30 * DAY;
  if (from >= to) throw new UsageError("from must be before to");
  const all = <T = Row>(sql: string, ...a: unknown[]) => db.prepare(sql).all(...a) as T[];
  const get = <T = Row>(sql: string, ...a: unknown[]) => db.prepare(sql).get(...a) as T | undefined;
  const window = { from: klDay(from), to: klDay(to - 1), timezone: OWNER.timeZone };

  const one = (name: string): Record<string, unknown> => {
    const guide = APP_GUIDE[name];
    switch (name) {
      case "goals": {
        const created = all<{ title: string; created_at: number; recurring: number }>("SELECT title, created_at, recurring FROM weekly_commitments WHERE user_login=? AND created_at>=? AND created_at<?", login, from, to);
        const done = all<{ title: string; completed_at: number }>("SELECT title, completed_at FROM weekly_commitments WHERE user_login=? AND done=1 AND completed_at>=? AND completed_at<?", login, from, to);
        const krs = all("SELECT k.title, g.title AS goal FROM key_results k JOIN goals g ON g.id=k.goal_id WHERE k.done=1 AND k.completed_at>=? AND k.completed_at<? AND (g.user_login=? OR g.user_login IS NULL)", from, to, login);
        const byGoal = all("SELECT COALESCE(g.title,'(no goal)') AS goal, COUNT(*) AS tasks, SUM(c.done) AS done FROM weekly_commitments c LEFT JOIN goals g ON g.id=c.goal_id WHERE c.user_login=? AND c.created_at>=? AND c.created_at<? GROUP BY c.goal_id ORDER BY tasks DESC LIMIT 8", login, from, to);
        return { tasksCreated: created.filter((r) => !r.recurring).length, recurringCopies: created.filter((r) => r.recurring).length, tasksDone: done.length, keyResultsDone: krs, tasksByGoal: byGoal, activity: pattern([...created.filter((r) => !r.recurring).map((r) => r.created_at), ...done.map((r) => r.completed_at)]) };
      }
      case "chat": {
        const msgs = all<{ created_at: number; tool: string | null; tid: number; title: string | null }>("SELECT m.created_at, t.tool, t.id AS tid, t.title FROM messages m JOIN threads t ON t.id=m.thread_id WHERE m.role='user' AND t.user_login=? AND m.created_at>=? AND m.created_at<?", login, from, to);
        const surfaces: Record<string, number> = {}; const per: Record<number, { title: string; app: string; messages: number }> = {};
        for (const m of msgs) {
          const s = m.tool || "chat"; surfaces[s] = (surfaces[s] || 0) + 1;
          per[m.tid] ??= { title: m.title || "(untitled)", app: s, messages: 0 }; per[m.tid]!.messages++;
        }
        return { messages: msgs.length, threads: Object.keys(per).length, openedFrom: surfaces, busiestThreads: Object.values(per).sort((a, b) => b.messages - a.messages).slice(0, 6), activity: pattern(msgs.map((m) => m.created_at)) };
      }
      case "quran": {
        const reader = get<{ surah: number; ayah: number; reciter: string; updated_at: number }>("SELECT surah, ayah, reciter, updated_at FROM quran_reader WHERE user_login=?", login);
        const pin = get<{ page: number; updated_at: number }>("SELECT page, updated_at FROM quran_pins WHERE user_login=?", login);
        const notes = all<{ surah: number; ayah: number; updated_at: number }>("SELECT surah, ayah, updated_at FROM quran_notes WHERE user_login=? ORDER BY updated_at DESC", login);
        const asks = all<{ created_at: number; title: string | null }>("SELECT m.created_at, t.title FROM messages m JOIN threads t ON t.id=m.thread_id WHERE m.role='user' AND t.user_login=? AND t.tool='quran' AND m.created_at>=? AND m.created_at<?", login, from, to);
        const verses: Record<string, number> = {};
        for (const q of asks) { const m = /(\d{1,3}):(\d{1,3})/.exec(q.title || ""); if (m) verses[`${m[1]}:${m[2]}`] = (verses[`${m[1]}:${m[2]}`] || 0) + 1; }
        const named = (s: number) => opts.surahName?.(s) ? `${s} ${opts.surahName(s)}` : String(s);
        const reciterName = QURAN_RECITERS.find((r) => r.id === reader?.reciter)?.name ?? reader?.reciter ?? null;
        const inWin = notes.filter((n) => n.updated_at >= from && n.updated_at < to);
        const listens = loggedEvents(db, login, "quran", from, to).filter((e) => e.action === "listened");
        const bySurah: Record<string, { sessions: number; minutes: number; finished: number }> = {};
        const reciters: Record<string, number> = {}, devices: Record<string, number> = {};
        let finished = 0, seconds = 0;
        for (const l of listens) {
          const m = (() => { try { return JSON.parse(l.meta || "{}"); } catch { return {}; } })() as { reciter?: string; finished?: boolean };
          const key = named(Number(l.item));
          const b = (bySurah[key] ??= { sessions: 0, minutes: 0, finished: 0 });
          b.sessions++; b.minutes += (l.value || 0) / 60; if (m.finished) { b.finished++; finished++; }
          seconds += l.value || 0;
          if (m.reciter) reciters[QURAN_RECITERS.find((r) => r.id === m.reciter)?.name ?? m.reciter] = (reciters[QURAN_RECITERS.find((r) => r.id === m.reciter)?.name ?? m.reciter] || 0) + 1;
          if (l.device) devices[l.device] = (devices[l.device] || 0) + 1;
        }
        const listening = {
          sessions: listens.length, minutes: Math.round(seconds / 60), surahsFinished: finished,
          topSurahs: Object.entries(bySurah).sort((a, b) => b[1].minutes - a[1].minutes).slice(0, 8).map(([surah, v]) => ({ surah, sessions: v.sessions, minutes: Math.round(v.minutes), finished: v.finished })),
          reciters, devices, perWeek: pattern(listens.map((l) => l.at)).perWeek,
          loggedSince: (db.prepare("SELECT MIN(at) AS t FROM usage_events WHERE app='quran'").get() as { t: number | null } | undefined)?.t ?? null,
        };
        return {
          listening: { ...listening, loggedSince: listening.loggedSince ? klDay(listening.loggedSince) : "not yet: listening is logged from the day this shipped" },
          readingPosition: reader ? { surah: named(reader.surah), ayah: reader.ayah, savedOn: klDay(reader.updated_at) } : null,
          reciter: reciterName, pin: pin ? { page: pin.page, savedOn: klDay(pin.updated_at) } : null,
          notesTotal: notes.length, notesInWindow: inWin.length, notedVerses: notes.slice(0, 10).map((n) => `${named(n.surah)}:${n.ayah}`),
          verseQuestions: asks.length, versesAsked: verses,
          activity: pattern([...inWin.map((n) => n.updated_at), ...asks.map((a) => a.created_at), ...listens.map((l) => l.at), ...(reader && reader.updated_at >= from && reader.updated_at < to ? [reader.updated_at] : [])]),
        };
      }
      case "notes": {
        const files = (opts.noteMtimes || []).filter((f) => f.mtime >= from && f.mtime < to);
        const opened: Record<string, number> = {};
        for (const ev of loggedEvents(db, login, "notes", from, to)) if (ev.action === "opened" && ev.item) opened[ev.item] = (opened[ev.item] || 0) + 1;
        return { mostOpened: Object.entries(opened).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([note, times]) => ({ note, times })), notesChanged: files.length, names: files.sort((a, b) => b.mtime - a.mtime).slice(0, 15).map((f) => f.name), activity: pattern(files.map((f) => f.mtime)) };
      }
      case "publisher": {
        const made = all<{ created_at: number }>("SELECT created_at FROM publisher_drafts WHERE user_login=? AND created_at>=? AND created_at<?", login, from, to);
        const posted = all<{ posted_at: number; pillar: string; impressions: number | null; reactions: number | null; comments: number | null }>("SELECT posted_at, pillar, impressions, reactions, comments FROM publisher_drafts WHERE user_login=? AND status='posted' AND posted_at>=? AND posted_at<?", login, from, to);
        return { draftsCreated: made.length, posted: posted.map((p) => ({ on: klDay(p.posted_at), pillar: p.pillar, impressions: p.impressions, reactions: p.reactions, comments: p.comments })), activity: pattern([...made.map((r) => r.created_at), ...posted.map((r) => r.posted_at)]) };
      }
      case "clips": {
        // clips store UTC text times and no user (a single owner's extension). An install without the clipper
        // extension has no clips table.
        if (!all<{ n: string }>("SELECT name AS n FROM sqlite_master WHERE type='table' AND name='clips'").length) return { clipped: 0, posted: 0, activity: pattern([]) };
        const rows = all<{ c: number; p: number | null }>("SELECT CAST(strftime('%s', created_at) AS INTEGER) AS c, CAST(strftime('%s', posted_at) AS INTEGER) AS p FROM clips");
        const cap = rows.filter((r) => r.c >= from && r.c < to); const post = rows.filter((r) => r.p && r.p >= from && r.p < to);
        return { clipped: cap.length, posted: post.length, activity: pattern([...cap.map((r) => r.c), ...post.map((r) => r.p!)]) };
      }
      case "ideas": {
        const rows = all<{ created_at: number; text: string }>("SELECT created_at, text FROM ideas WHERE user_login=? AND created_at>=? AND created_at<? ORDER BY created_at DESC", login, from, to);
        return { added: rows.length, latest: rows.slice(0, 8).map((r) => r.text.slice(0, 120)), activity: pattern(rows.map((r) => r.created_at)) };
      }
      case "learn": {
        const tries = all<{ at: number; title: string | null }>("SELECT t.at, p.title FROM learn_tries t LEFT JOIN learn_paths p ON p.id = t.path_id WHERE t.user_login=? AND t.at>=? AND t.at<?", login, from, to);
        return { tries: tries.length, paths: [...new Set(tries.flatMap((t) => t.title ?? []))].slice(0, 8), activity: pattern(tries.map((t) => t.at)) };
      }
      case "finance": {
        const manual = all<{ created_at: number }>("SELECT created_at FROM finance_transactions WHERE user_login=? AND recurring_id IS NULL AND created_at>=? AND created_at<?", login, from, to);
        const auto = get<{ n: number }>("SELECT COUNT(*) AS n FROM finance_transactions WHERE user_login=? AND recurring_id IS NOT NULL AND created_at>=? AND created_at<?", login, from, to)?.n ?? 0;
        return { manualTransactions: manual.length, recurringLogged: auto, activity: pattern(manual.map((r) => r.created_at)) };
      }
      case "grocery": {
        const added = all<{ added_at: number; added_by: string | null }>("SELECT added_at, added_by FROM grocery_items WHERE added_at>=? AND added_at<?", from, to);
        const bought = get<{ n: number }>("SELECT COUNT(*) AS n FROM grocery_items WHERE bought_at>=? AND bought_at<?", from, to)?.n ?? 0;
        return { addedByYou: added.filter((r) => r.added_by === login).length, addedByOthers: added.filter((r) => r.added_by !== login).length, boughtByAnyone: bought, activity: pattern(added.filter((r) => r.added_by === login).map((r) => r.added_at)) };
      }
      case "people": {
        const acts = all<{ created_at: number; done_at: number | null }>("SELECT created_at, done_at FROM circle_actions WHERE user_login=? AND (created_at>=? AND created_at<? OR done_at>=? AND done_at<?)", login, from, to, from, to);
        return { actionsAddedOrDone: acts.length, activity: pattern(acts.flatMap((r) => [r.created_at, ...(r.done_at ? [r.done_at] : [])]).filter((t) => t >= from && t < to)) };
      }
    }
    return { app: guide?.name };
  };

  if (app !== "all") return { window, app: APP_GUIDE[app]!.name, about: APP_GUIDE[app], usage: one(app) };
  const apps: Record<string, unknown> = {};
  for (const name of USAGE_APPS) {
    const u = one(name) as { activity?: { total: number; last: string | null } };
    apps[name] = { total: u.activity?.total ?? 0, last: u.activity?.last ?? null };
  }
  const opens: Record<string, number> = {};
  for (const ev of loggedEvents(db, login, "mana", from, to)) if (ev.action === "opened" && ev.item) opens[ev.item] = (opens[ev.item] || 0) + 1;
  return { window, apps, appOpens: opens, note: "Totals are actions saved in each app; appOpens counts how often each app was opened (logged since the usage log shipped). Call again with one app for detail and what it records." };
}

// ── Usage log (writes) ─────────────────────────────────────────────────────
// The client batches events and posts them; the server stamps who and when.
// Only meaningful actions are sent (a surah listened to, an app or note
// opened), never every click. Guests (@guests.mana) are never logged.

export interface UsageEventIn { app?: unknown; action?: unknown; item?: unknown; value?: unknown; meta?: unknown; at?: unknown }

const SLUG = /^[a-z][a-z0-9_-]{0,31}$/;
const MAX_BATCH = 50;

/** "phone" or "desktop" from a user agent: enough to tell how he reads. */
export function deviceOf(userAgent: string | undefined): string {
  return /iPhone|Android.*Mobile|Mobile Safari/i.test(userAgent || "") ? "phone" : /iPad|Android/i.test(userAgent || "") ? "tablet" : "desktop";
}

export function isLoggedLogin(login: string): boolean {
  return !!login && !login.endsWith("@guests.mana");
}

/**
 * Store a batch for a login. Bad events are skipped, not fatal: a client bug
 * must never lose the good ones. Returns how many were stored.
 */
export function recordUsageEvents(db: Database.Database, login: string, events: unknown, device: string, now = Math.floor(Date.now() / 1000)): number {
  if (!isLoggedLogin(login) || !Array.isArray(events)) return 0;
  const insert = db.prepare("INSERT INTO usage_events (user_login, app, action, item, value, meta, device, at) VALUES (?,?,?,?,?,?,?,?)");
  let n = 0;
  const run = db.transaction((list: UsageEventIn[]) => {
    for (const e of list.slice(0, MAX_BATCH)) {
      if (!e || typeof e !== "object") continue;
      const app = String(e.app ?? ""), action = String(e.action ?? "");
      if (!SLUG.test(app) || !SLUG.test(action)) continue;
      const item = e.item == null ? null : String(e.item).slice(0, 200);
      const value = typeof e.value === "number" && Number.isFinite(e.value) ? e.value : null;
      const meta = e.meta && typeof e.meta === "object" ? JSON.stringify(e.meta).slice(0, 2000) : null;
      // A client clock may be off, and a batch may wait offline: keep its time
      // only within the last week and never in the future.
      const at = typeof e.at === "number" && e.at <= now + 60 && e.at >= now - 7 * DAY ? Math.floor(e.at) : now;
      insert.run(login, app, action, item, value, meta, device, at);
      n++;
    }
  });
  run(events as UsageEventIn[]);
  return n;
}

/** Logged events of one app in a window, newest first (for usage_get). */
export function loggedEvents(db: Database.Database, login: string, app: string, from: number, to: number): { action: string; item: string | null; value: number | null; meta: string | null; device: string | null; at: number }[] {
  try {
    return db.prepare("SELECT action, item, value, meta, device, at FROM usage_events WHERE user_login=? AND app=? AND at>=? AND at<? ORDER BY at DESC LIMIT 2000").all(login, app, from, to) as never;
  } catch { return []; } // table not there yet (older DB in a test)
}
