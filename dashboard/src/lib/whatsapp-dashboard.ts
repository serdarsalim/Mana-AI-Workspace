// The WhatsApp page's Dashboard (GET /api/whatsapp/dashboard, owner only): what Mana's WhatsApp setup did today and
// in the past week, and what waits for the owner. Counted from the watcher's files (WA_HOME, else ~/.mana/whatsapp;
// tools/whatsapp/README.md, "Files"), so it answers while the watcher is down:
//   state.json          the messages read (from other people, not a chat's history), the voice notes transcribed, and
//                       the replies (tools/whatsapp/lib/replies.mjs): the draft answers Mana wrote for the owner, and
//                       what each reply's Claude call cost
//   triage.jsonl        the rows filed and updated, the week tasks added and notes written, and what Claude cost,
//                       as the activity model counts them (buildActivity)
//   work/sent.jsonl     every send and failed send: a draft the owner approved, one sent on his approval in an agent's
//                       chat, a voice note's reply sent on its own, his own message typed in the cockpit, Mana's own
//                       answer to an @mana
//   work/drafts.jsonl   the drafts waiting for his Send or Skip (their first words, never their keys)
//   work/dismissed.json the failed sends he dismissed from Waiting for you (POST /api/whatsapp/dashboard/dismiss),
//                       by their draft id; the cockpit writes it, the watcher never reads it
// Whether the watcher works, and a chat it can't read or file, are in its live status, which the page reads anyway.
//
// Small on purpose, for the road from Malaysia: counts, and at most 8 drafts and 5 failed sends with their first
// words, under 5 KB at the worst. The shape is in whatsapp-dashboard-types.ts. A new number is a key there and a
// source of ticks here: each source turns a file into ticks (when, which count, how many), and tally() buckets them.

import type http from "node:http";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crossSite, readJsonBody, readTail, signedInOwner, watcherHome } from "./whatsapp";
import { buildActivity, daysBetween, validTimeZone } from "./whatsapp-model";
import type { CountKey, DashboardCounts, FailedSend, WaitingDraft, WhatsappDashboard } from "./whatsapp-dashboard-types";

type SendJson = (res: http.ServerResponse, code: number, obj: unknown) => void;

export const DRAFTS_SHOWN = 8;
export const FAILED_SHOWN = 5;
export const PREVIEW_CHARS = 64;
export const ERROR_CHARS = 100;
/** The past week: the last 7 days in the time zone, today included, as the activity totals count it. */
export const WEEK_DAYS = 7;
/** A failed send waits for a look this long. */
export const FAILED_FOR_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
/** A dismissed send is remembered this long, well past the day it could show for; older ones go on the next write. */
export const DISMISSED_KEEP_MS = 7 * DAY_MS;
/** The draft ids the watcher gives (tools/whatsapp/lib/drafts.mjs, ID_RE). */
const DRAFT_ID = /^[A-Za-z0-9_-]{8}$/;
// A week of sends or triage is well under a megabyte; the caps keep a year of them from being read on every open.
// The drafts file is rewritten past 2000 lines, so its tail holds every draft still waiting.
const JSONL_TAIL = 2 * 1024 * 1024;
const DRAFTS_TAIL = 4 * 1024 * 1024;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** A positive number of ms, else 0. */
const ms = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const money = (n: number): number => Math.round(n * 10_000) / 10_000;
/** One line of text, at most max characters. */
const clip = (v: unknown, max: number): string => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

function jsonLines(text: string): unknown[] {
  const out: unknown[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* a torn or foreign line */ }
  }
  return out;
}

export function emptyCounts(): DashboardCounts {
  return {
    read: 0, rows: 0, updated: 0, tasks: 0, notes: 0, voice: 0, drafted: 0,
    sentApproved: 0, sentOnChat: 0, sentVoice: 0, sentTyped: 0, sentMana: 0, sendFailed: 0, costUsd: 0,
  };
}

/** One thing that happened: when (ms), which count it adds to, and by how much (1 unless said). */
export interface Tick { at: number; key: CountKey; n?: number }

/** The calendar day of a moment in a time zone, "2026-12-09", with one formatter for every tick (dayKey in
 *  whatsapp-model.ts makes a new one per call). */
function dayOf(tz: string): (at: number) => string {
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  return (at) => {
    const parts = fmt.formatToParts(new Date(at));
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  };
}

/** The ticks counted for today and the past week, in whole days in tz. A moment a little ahead of the clock counts
 *  as today. */
export function tally(ticks: Iterable<Tick>, now: number, tz: string): { today: DashboardCounts; week: DashboardCounts } {
  const day = dayOf(tz);
  const today = day(now);
  const out = { today: emptyCounts(), week: emptyCounts() };
  // Older than 8 days can't be in the week in any time zone: skipped before it's dated.
  const floor = now - (WEEK_DAYS + 1) * DAY_MS;
  for (const t of ticks) {
    const n = t.n ?? 1;
    if (!Number.isFinite(t.at) || t.at < floor || !Number.isFinite(n) || n === 0) continue;
    const ago = Math.max(0, daysBetween(day(t.at), today));
    if (ago >= WEEK_DAYS) continue;
    out.week[t.key] += n;
    if (ago === 0) out.today[t.key] += n;
  }
  return out;
}

// ── the sources ──────────────────────────────────────────────────────────────────────────────────────────────────

/** state.json's messages (tools/whatsapp/lib/state.mjs): each one from another person, by when Mana read it, and each
 *  voice note transcribed, by when it was. A chat's history (its first read, history WhatsApp Web loaded late) is
 *  kept but never handled, so it counts for none of it. And the replies, by when each was settled (m.ask and m.mana,
 *  tools/whatsapp/lib/replies.mjs; m.gate, someone new read by lib/gate.mjs): a reply he asked for (m.ask.suggested), a draft answer from before 0106 once, and what each
 *  reply's Claude call cost, kept on its batch's first message. An @mana's answer counts when it's sent
 *  (sentTicks). */
export function stateTicks(state: unknown): Tick[] {
  const messages = isObject(state) && Array.isArray(state.messages) ? state.messages : [];
  const out: Tick[] = [];
  const drafted = new Set<string>();
  for (const m of messages) {
    if (!isObject(m) || m.history) continue;
    const seen = ms(m.seenAt) || ms(m.ts);
    if (m.out !== true) out.push({ at: seen, key: "read" });
    if (isObject(m.voice) && m.voice.status === "done") out.push({ at: ms(m.voice.since) || seen, key: "voice" });
    for (const reply of [m.ask, m.mana, m.gate]) {
      if (!isObject(reply)) continue;
      const at = ms(reply.at) || seen;
      const cost = Number(reply.costUsd);
      if (Number.isFinite(cost) && cost > 0) out.push({ at, key: "costUsd", n: cost });
      if (reply === m.ask && typeof reply.draft === "string" && reply.draft && !drafted.has(reply.draft)) {
        drafted.add(reply.draft);
        out.push({ at, key: "drafted" });
      }
      const asked = reply === m.ask ? Number(reply.suggested) : 0;
      if (Number.isInteger(asked) && asked > 0) out.push({ at, key: "drafted", n: asked });
    }
  }
  return out;
}

/** Which kind of send a line of work/sent.jsonl is (recordSent in tools/whatsapp/watcher.mjs): Mana's own answer to
 *  an @mana (mana; it goes on its own, so it's auto too); a voice note posted back (kind: its transcript or summary,
 *  on its own or with Send to chat; auto on older lines); the owner's own, typed in the cockpit (direct); an agent's, on
 *  his approval in its chat (approval, his words); else a draft he approved on the page, or with an older Telegram
 *  message's Send. */
export function sentKind(line: Record<string, unknown>): CountKey {
  if (line.mana === true) return "sentMana";
  if (line.kind === "transcript" || line.kind === "summary" || line.auto === true) return "sentVoice";
  if (line.direct === true) return "sentTyped";
  if (typeof line.approval === "string" && line.approval.trim()) return "sentOnChat";
  return "sentApproved";
}

/** work/sent.jsonl: each send by its kind, and each send that failed, by when. */
export function sentTicks(lines: unknown[]): Tick[] {
  const out: Tick[] = [];
  for (const l of lines) {
    if (!isObject(l)) continue;
    const at = Date.parse(String(l.at ?? ""));
    if (l.status === "failed") out.push({ at, key: "sendFailed" });
    else if (l.status === "sent") out.push({ at, key: sentKind(l) });
  }
  return out;
}

/** work/drafts.jsonl, the last line per draft winning as the watcher reads it (tools/whatsapp/lib/drafts.mjs): the
 *  drafts waiting for the owner, oldest first, since the oldest expires first. A pending draft past its time doesn't
 *  count, whether or not the watcher has marked it expired yet. Never a draft's key: only what the panel shows. */
export function waitingDrafts(lines: unknown[], now: number): { drafts: WaitingDraft[]; more: number } {
  const last = new Map<string, Record<string, unknown>>();
  for (const l of lines) if (isObject(l) && typeof l.id === "string" && l.id) last.set(l.id, l);
  const waiting = [...last.values()]
    .filter((d) => d.status === "pending" && typeof d.chat === "string" && typeof d.text === "string" && !(ms(d.expiresAt) && ms(d.expiresAt) <= now))
    .sort((a, b) => ms(a.createdAt) - ms(b.createdAt));
  return {
    drafts: waiting.slice(0, DRAFTS_SHOWN).map((d) => ({
      chat: String(d.chat).trim(), text: clip(d.text, PREVIEW_CHARS), from: clip(d.from, 40) || "unknown",
      kind: d.kind === "transcript" || d.kind === "summary" ? d.kind : null, at: ms(d.createdAt),
    })),
    more: Math.max(0, waiting.length - DRAFTS_SHOWN),
  };
}

/** The sends that failed in the last 24 hours, newest first: each wants a look at its chat before it's sent again
 *  (README, "When it goes wrong"). One the owner dismissed (by its draft id) stays out; it still counts as failed, and
 *  still shows in its chat. id: its draft's, "" for a line without one (it can't be dismissed). */
export function failedSends(lines: unknown[], now: number, dismissed: Record<string, number> = {}): FailedSend[] {
  const out: FailedSend[] = [];
  for (const l of lines) {
    if (!isObject(l) || l.status !== "failed" || typeof l.chat !== "string") continue;
    const at = Date.parse(String(l.at ?? ""));
    if (!Number.isFinite(at) || now - at > FAILED_FOR_MS) continue;
    const id = typeof l.id === "string" && DRAFT_ID.test(l.id) ? l.id : "";
    if (id && Object.hasOwn(dismissed, id)) continue;
    out.push({ id, chat: l.chat.trim(), text: clip(l.text, PREVIEW_CHARS), error: clip(l.error, ERROR_CHARS) || "failed", at });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, FAILED_SHOWN);
}

// ── dismissed failed sends ───────────────────────────────────────────────────────────────────────────────────

const dismissedFile = (home: string): string => join(home, "work", "dismissed.json");

/** work/dismissed.json, { failed: { <draft id>: <when dismissed, ms> } }; empty when there's none or it doesn't
 *  parse. */
export function readDismissed(home: string): Record<string, number> {
  let raw: unknown = null;
  try { raw = JSON.parse(readFileSync(dismissedFile(home), "utf8")) as unknown; } catch { return {}; }
  const failed = isObject(raw) && isObject(raw.failed) ? raw.failed : {};
  const out: Record<string, number> = {};
  for (const [id, at] of Object.entries(failed)) if (DRAFT_ID.test(id) && ms(at)) out[id] = ms(at);
  return out;
}

/** Remembers a failed send as dismissed, and forgets the ones past DISMISSED_KEEP_MS. Written whole and renamed into
 *  place, so a read sees the old file or the new one. */
export function dismissFailed(home: string, id: string, now: number): void {
  if (!DRAFT_ID.test(id)) throw new Error("not a draft id");
  const kept = Object.fromEntries(Object.entries(readDismissed(home)).filter(([, at]) => now - at < DISMISSED_KEEP_MS));
  const file = dismissedFile(home);
  mkdirSync(join(home, "work"), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${now}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ failed: { ...kept, [id]: now } }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

// ── the whole answer ─────────────────────────────────────────────────────────────────────────────────────────────

export interface DashboardInput {
  /** state.json, parsed; null when there is none. */
  state: unknown;
  /** triage.jsonl, sent.jsonl and drafts.jsonl, one parsed object per line. */
  triage: unknown[];
  sent: unknown[];
  drafts: unknown[];
  /** The failed sends dismissed, readDismissed(). */
  dismissed?: Record<string, number>;
}

export function buildDashboard(input: DashboardInput, o: { now: number; tz?: string }): WhatsappDashboard {
  const tz = o.tz && validTimeZone(o.tz) ? o.tz : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const counts = tally([...stateTicks(input.state), ...sentTicks(input.sent)], o.now, tz);
  // The rows, tasks, notes and the cost as the activity model counts them (its today and its 7-day week), so the two
  // agree.
  const activity = buildActivity(input.triage, [], { now: o.now, days: 1, tz, maxRuns: 0 });
  for (const span of ["today", "week"] as const) {
    const a = activity.totals[span];
    counts[span].rows += a.rows;
    counts[span].updated += a.updated ?? 0;
    counts[span].tasks += a.tasks ?? 0;
    counts[span].notes += a.notes ?? 0;
    counts[span].costUsd = money(counts[span].costUsd + activity.totals[span].costUsd);
  }
  const waiting = waitingDrafts(input.drafts, o.now);
  return { tz, today: activity.today, counts, drafts: waiting.drafts, draftsMore: waiting.more, failed: failedSends(input.sent, o.now, input.dismissed) };
}

/** The Dashboard from the watcher's folder. A file that isn't there yet counts as empty. */
export function readDashboard(home: string, o: { now: number; tz?: string }): WhatsappDashboard {
  let state: unknown = null;
  // Written atomically by the watcher (rename), so a read sees the old file or the new one.
  try { state = JSON.parse(readFileSync(join(home, "state.json"), "utf8")) as unknown; } catch { /* none yet: no messages */ }
  return buildDashboard({
    state,
    triage: jsonLines(readTail(join(home, "triage.jsonl"), JSONL_TAIL)),
    sent: jsonLines(readTail(join(home, "work", "sent.jsonl"), JSONL_TAIL)),
    drafts: jsonLines(readTail(join(home, "work", "drafts.jsonl"), DRAFTS_TAIL)),
    dismissed: readDismissed(home),
  }, o);
}

export interface DashboardDeps {
  role: string; // the request's user.role
  dev: boolean; // DEV: no doors on this Mac (signedInOwner)
  sendJson: SendJson;
  home?: string; // the watcher's folder, watcherHome(); dev mode passes its sandbox copy
  now?: () => number;
}

/** GET /api/whatsapp/dashboard?tz=<the browser's time zone>, and POST /api/whatsapp/dashboard/dismiss { id }, which
 *  takes a failed send off Waiting for you. The same gate as the rest of WhatsApp: the owner through a signed-in door,
 *  never the loopback owner fallback (lib/whatsapp.ts). Dev mode's home is its sandbox copy, so a dismissal there
 *  stays in the copy. */
export async function routeWhatsappDashboard(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: DashboardDeps): Promise<void> {
  // Live and private: nothing here goes into a cache.
  res.setHeader("cache-control", "no-store");
  if (!signedInOwner(deps.role, req.headers, deps.dev)) return deps.sendJson(res, 403, { error: "Only the owner, signed in, can see WhatsApp." });
  const home = deps.home ?? watcherHome();
  const now = (deps.now ?? Date.now)();
  if (url.pathname === "/api/whatsapp/dashboard/dismiss") {
    if (req.method !== "POST") return deps.sendJson(res, 405, { error: "use POST" });
    if (crossSite(req.headers)) return deps.sendJson(res, 403, { error: "same-origin only" });
    let body: unknown;
    try { body = await readJsonBody(req, 4 * 1024); } catch { return deps.sendJson(res, 400, { error: "send { id } as JSON" }); }
    const id = isObject(body) && typeof body.id === "string" ? body.id.trim() : "";
    if (!DRAFT_ID.test(id)) return deps.sendJson(res, 400, { error: "id must be a draft's id" });
    try {
      dismissFailed(home, id, now);
    } catch (e) {
      return deps.sendJson(res, 500, { error: `Couldn't dismiss it: ${(e as Error).message}` });
    }
    return deps.sendJson(res, 200, { ok: true });
  }
  if (req.method !== "GET") return deps.sendJson(res, 405, { error: "use GET" });
  const tz = url.searchParams.get("tz")?.trim() || undefined;
  try {
    deps.sendJson(res, 200, readDashboard(home, { now, tz }));
  } catch (e) {
    deps.sendJson(res, 500, { error: `Couldn't count the WhatsApp activity: ${(e as Error).message}` });
  }
}
