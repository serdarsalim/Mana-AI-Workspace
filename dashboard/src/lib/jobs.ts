// Scheduled job health. Every memory job runs under scripts/run-job.sh, which
// posts each run to POST /api/jobs/runs. This module records the run and
// cards a failure. Once an hour it also cards any job that has gone too long
// without a success. That dead-man check catches what a job can't report
// itself: launchd never fired, the laptop slept through the week, the runner
// died before posting.
//
// One card per outage, not per day: an outage is everything since the job's
// last success, so the failure and the overdue check share one dedup key and
// the next success retires the card. The card says in plain words what the owner
// loses while it's down; its one action hands the technical detail to an
// agent through Mana's inbox. (Before: 52 cards in 30 days, the same few
// outages repeated daily, 15% opened.)

import { db, notify, runAsUser, getSetting, setSetting } from "./db";
import { retireNotifications } from "./notifications";
import { OWNER } from "./owner";
import type { NotificationAction } from "../types";

export type JobCadence = "daily" | "weekly";
/** `why`: what the owner loses while the job is down, finishing "…, so <why>." `check`: what to look at when it hasn't
 *  run, finishing "Check that … on the <host>.", for a job that launchd doesn't start. */
export interface JobSpec { name: string; title: string; cadence: JobCadence; host: string; log: string; why: string; check?: string }

// A daily job may slip an hour or two (launchd catch-up after sleep, DST)
// before it counts as overdue; a weekly one gets a day.
const OVERDUE_SECONDS: Record<JobCadence, number> = { daily: 26 * 3600, weekly: 8 * 86400 };
const KEEP_SECONDS = 180 * 86400;

export const JOBS: JobSpec[] = [
  { name: "transcript-harvest", title: "Transcript harvest", cadence: "daily", host: "laptop", log: "~/Library/Logs/mana-transcript-harvest.log on the laptop", why: "Mana isn't learning from your Claude chats on the laptop" },
  { name: "office-sync", title: "Projects sync", cadence: "daily", host: "laptop", log: "~/Library/Logs/mana-office-sync.log on the laptop", why: "Projects isn't picking up new work from the laptop" },
  { name: "distill", title: "Nightly distillation", cadence: "daily", host: "pro", log: "dashboard/distillation.log", why: "your chats aren't turning into memories" },
  { name: "circle-harvest", title: "Circle harvest", cadence: "daily", host: "pro", log: "dashboard/circle-harvest.log", why: "people you mention aren't reaching Circles" },
  { name: "memory-index", title: "Memory index", cadence: "daily", host: "pro", log: "dashboard/memory-index.log", why: "recall can't find your newest memories" },
  { name: "memory-eval", title: "Memory recall eval", cadence: "daily", host: "pro", log: "dashboard/memory-eval.log", why: "nobody is checking that recall still finds the right memories" },
  { name: "gardener", title: "Weekly memory consolidation", cadence: "weekly", host: "pro", log: "dashboard/gardener.log", why: "duplicate and outdated memories pile up" },
  { name: "usage-report", title: "Weekly usage report", cadence: "weekly", host: "laptop", log: "~/Library/Logs/mana-usage-report.log on the laptop", why: "this week's usage report and its note in Notes didn't arrive" },
  // It pulls on every day he writes to Claude, so a day without isn't a missed one: weekly.
  { name: "circle-whatsapp", title: "Circles from the laptop's WhatsApp", cadence: "weekly", host: "laptop", log: "~/Library/Logs/mana-circle-whatsapp.log on the laptop", why: "Circles doesn't see who you talk to outside the watched chats", check: "the hook that starts it with the first message to Claude each day is still in ~/.claude/settings.json (tools/circle/laptop/install.sh puts it there)" },
  { name: "pro-backup-pull", title: "Second backup copy on the M3", cadence: "daily", host: "laptop", log: "~/backups/pro-postgres/pull.log on the laptop", why: "the Pro's backups have no copy off its own disk" },
  { name: "character-sleep", title: "Character sleep", cadence: "daily", host: "pro", log: "dashboard/character-sleep.log", why: "the companion isn't taking in the day's conversations" },
];

export interface JobRunInput { job: string; host: string | null; status: "ok" | "failed"; exitCode: number | null; startedAt: number; finishedAt: number; summary: string | null }
interface JobRunRow { job: string; host: string | null; status: "ok" | "failed"; exit_code: number | null; started_at: number; finished_at: number; summary: string | null }

const insertRunStmt = db.prepare(
  `INSERT INTO job_runs (job, host, status, exit_code, started_at, finished_at, summary)
   VALUES (@job, @host, @status, @exit_code, @started_at, @finished_at, @summary)`
);
const lastRunStmt = db.prepare<[string], JobRunRow>(`SELECT * FROM job_runs WHERE job = ? ORDER BY finished_at DESC, id DESC LIMIT 1`);
const lastSuccessStmt = db.prepare<[string], { t: number | null }>(`SELECT MAX(finished_at) AS t FROM job_runs WHERE job = ? AND status = 'ok'`);
const pruneStmt = db.prepare<[number]>(`DELETE FROM job_runs WHERE finished_at < ?`);

const nowSeconds = (): number => Math.floor(Date.now() / 1000);
const iso = (unix: number | null | undefined): string | null => (unix ? new Date(unix * 1000).toISOString() : null);
const specFor = (name: string): JobSpec => JOBS.find((j) => j.name === name) ?? { name, title: name, cadence: "daily", host: "unknown host", log: "", why: "its work isn't getting done" };
const dayMonth = (unix: number): string => new Date(unix * 1000).toLocaleDateString("en-GB", { timeZone: OWNER.timeZone, day: "numeric", month: "short" });

// An outage is everything since the job's last success, so it's named by that.
const outageKey = (job: string, lastSuccess: number | null): string => `job:${job}:${lastSuccess ?? "never"}`;

/** The brief an agent gets when the owner hands the outage over. */
function outageBrief(spec: JobSpec, lines: string[]): NotificationAction {
  return {
    type: "agent",
    to: "mana",
    brief: [
      `Scheduled job: ${spec.name} (${spec.title}), runs ${spec.cadence} on the ${spec.host}.`,
      ...lines,
      spec.log ? `Log: ${spec.log}.` : "",
      "Runner: dashboard/scripts/run-job.sh. Job list and overdue rules: dashboard/src/lib/jobs.ts.",
      "Done when the job runs ok again; its card in Notifications then clears itself.",
    ].filter(Boolean).join("\n"),
  };
}

export function parseJobRun(body: Record<string, unknown>): JobRunInput {
  const job = String(body.job ?? "");
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(job)) throw new Error("job must be a lowercase slug");
  if (body.status !== "ok" && body.status !== "failed") throw new Error("status must be ok or failed");
  const startedAt = Number(body.startedAt), finishedAt = Number(body.finishedAt);
  if (!Number.isInteger(startedAt) || !Number.isInteger(finishedAt) || startedAt <= 0 || finishedAt < startedAt) {
    throw new Error("startedAt and finishedAt must be unix seconds, finishedAt not before startedAt");
  }
  const exitCode = body.exitCode == null ? null : Number(body.exitCode);
  return {
    job,
    host: body.host == null ? null : String(body.host).slice(0, 48),
    status: body.status,
    exitCode: Number.isFinite(exitCode) ? exitCode : null,
    startedAt,
    finishedAt,
    summary: body.summary == null ? null : String(body.summary).slice(0, 1000),
  };
}

export function recordJobRun(run: JobRunInput, ownerLogin: string): number {
  const info = insertRunStmt.run({ job: run.job, host: run.host, status: run.status, exit_code: run.exitCode, started_at: run.startedAt, finished_at: run.finishedAt, summary: run.summary });
  if (run.status === "ok") {
    // The outage is over: its card goes, and so do cards from before outages
    // had one card (keyed per day).
    runAsUser(ownerLogin, () => retireNotifications([`job:${run.job}:`, `job-failed:${run.job}:`, `job-overdue:${run.job}:`]));
  } else {
    const spec = specFor(run.job);
    const lastSuccess = lastSuccessStmt.get(run.job)?.t ?? null;
    runAsUser(ownerLogin, () => notify({
      source: run.job,
      kind: "job-failed",
      title: `${spec.title} stopped working on ${dayMonth(run.finishedAt)}, so ${spec.why}.`,
      action: outageBrief(spec, [
        `Failed run: ${iso(run.finishedAt)} on ${run.host || spec.host}, exit ${run.exitCode ?? "unknown"}: ${run.summary || "no output"}`,
        `Last success: ${iso(lastSuccess) ?? "none since Mana started watching it"}.`,
      ]),
      dedupKey: outageKey(run.job, lastSuccess),
    }));
  }
  return Number(info.lastInsertRowid);
}

/** One job's last run and last success, for a backup checked by its job record (lib/backups.ts). */
export function jobRecord(name: string): { lastSuccess: number | null; lastStatus: "ok" | "failed" | null; lastRunAt: number | null; lastSummary: string | null } {
  const last = lastRunStmt.get(name);
  return { lastSuccess: lastSuccessStmt.get(name)?.t ?? null, lastStatus: last?.status ?? null, lastRunAt: last?.finished_at ?? null, lastSummary: last?.summary ?? null };
}

export interface JobHealth {
  name: string; title: string; cadence: JobCadence; host: string;
  lastRunAt: string | null; lastStatus: "ok" | "failed" | null; lastSummary: string | null;
  lastSuccessAt: string | null; hoursSinceSuccess: number | null; overdue: boolean;
}

// A job with no success yet is measured from when the watch first saw it,
// so a newly registered job isn't overdue the moment the cockpit deploys.
export function jobHealth(now = nowSeconds()): JobHealth[] {
  return JOBS.map((spec) => {
    const last = lastRunStmt.get(spec.name);
    const success = lastSuccessStmt.get(spec.name)?.t ?? null;
    const watchedSince = Number(getSetting(`jobs.${spec.name}.watch_since`) || 0);
    const reference = Math.max(success ?? 0, watchedSince);
    return {
      name: spec.name, title: spec.title, cadence: spec.cadence, host: spec.host,
      lastRunAt: iso(last?.finished_at), lastStatus: last?.status ?? null, lastSummary: last?.summary ?? null,
      lastSuccessAt: iso(success), hoursSinceSuccess: success ? Math.round((now - success) / 360) / 10 : null,
      overdue: reference > 0 && now - reference > OVERDUE_SECONDS[spec.cadence],
    };
  });
}

export function checkOverdueJobs(ownerLogin: string, now = nowSeconds()): string[] {
  pruneStmt.run(now - KEEP_SECONDS);
  for (const spec of JOBS) if (!getSetting(`jobs.${spec.name}.watch_since`)) setSetting(`jobs.${spec.name}.watch_since`, now);
  const overdue = jobHealth(now).filter((j) => j.overdue);
  for (const j of overdue) {
    const spec = specFor(j.name);
    const lastSuccess = lastSuccessStmt.get(j.name)?.t ?? null;
    const since = lastSuccess ?? Number(getSetting(`jobs.${j.name}.watch_since`) || now);
    const lastRun = j.lastRunAt ? `Last run: ${j.lastRunAt.slice(0, 16).replace("T", " ")} UTC, ${j.lastStatus}${j.lastSummary ? `: ${j.lastSummary}` : ""}.` : "It has not run since Mana started watching it.";
    runAsUser(ownerLogin, () => notify({
      source: j.name,
      kind: "job-overdue",
      title: `${j.title} hasn't run ok since ${dayMonth(since)}, so ${spec.why}.`,
      action: outageBrief(spec, [
        `No successful run ${j.lastSuccessAt ? `in ${Math.floor(j.hoursSinceSuccess ?? 0)} hours` : "yet"}; it should succeed ${j.cadence}.`,
        lastRun,
        `Check that ${spec.check ?? "its launchd job is loaded"} on the ${j.host}.`,
      ]),
      dedupKey: outageKey(j.name, lastSuccess),
    }));
  }
  return overdue.map((j) => j.name);
}

export function startJobWatch(ownerLogin: string): void {
  const check = (): void => {
    try {
      checkOverdueJobs(ownerLogin);
    } catch (e) {
      console.error("[jobs] overdue check failed:", e instanceof Error ? e.message : String(e));
    }
  };
  setInterval(check, 60 * 60 * 1000);
  setTimeout(check, 60_000); // and shortly after boot, so restarts never skip a check
}
