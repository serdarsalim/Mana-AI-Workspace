// What each project backs up, and whether it is still working. Shown as the
// Backups section of a project page (client office/project-detail.ts).
//
// The entries are data, kept per app in office_apps.backups (JSON) and set
// through PATCH /api/office/:id or the apps_update tool, so a new backup is
// recorded without a ship. Each entry says how its last success is proven:
//
//   folder  the newest matching file in a folder on the Pro (one level of
//           subfolders too, for dated folders). The copy itself is the proof,
//           so a job that logs "ok" but writes nothing still goes red.
//   log     the last line of a log on the Pro that matches `ok`, stamped at
//           its start ([ISO] or "YYYY-MM-DD HH:MM:SS" in the Pro's time). A
//           later line matching `fail` marks it failing.
//   none    not backed up, by the owner's choice (`reason` says why). Shown as
//           decided, never red.
//   job     the job-run record a job posts through scripts/run-job.sh. This
//           is how a job on the M3 reports: the cockpit can't read the M3's
//           disk, and run-job already reaches the cockpit over the tailnet.
//
// A backup is late when its last success is older than its cadence allows
// (the same grace as lib/jobs.ts: 26 hours daily, 8 days weekly).

import { readdirSync, statSync, openSync, readSync, closeSync, fstatSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BackupEntry, BackupCheck, BackupHealth } from "./projects-types";

const GRACE_SECONDS: Record<BackupEntry["cadence"], number> = { daily: 26 * 3600, weekly: 8 * 86400 };
const LOG_TAIL_BYTES = 64 * 1024;

const str = (v: unknown, max = 300): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

function validRegex(source: string | null, field: string): string | null {
  if (source == null) return null;
  try { new RegExp(source); } catch { throw new Error(`${field} is not a valid pattern`); }
  return source;
}

function parseCheck(raw: unknown, i: number): BackupCheck {
  const c = (raw ?? {}) as Record<string, unknown>;
  const where = `backups[${i}].check`;
  if (c.kind === "job") {
    const job = str(c.job, 48);
    if (!job || !/^[a-z0-9][a-z0-9-]*$/.test(job)) throw new Error(`${where}.job must be a lowercase slug`);
    return { kind: "job", job };
  }
  if (c.kind === "none") {
    const reason = str(c.reason, 200);
    if (!reason) throw new Error(`${where}.reason is required when it isn't backed up`);
    return { kind: "none", reason };
  }
  if (c.kind === "folder" || c.kind === "log") {
    const p = str(c.path, 300);
    if (!p || !(p.startsWith("~/") || p.startsWith("/"))) throw new Error(`${where}.path must start with ~/ or /`);
    if (c.kind === "folder") return { kind: "folder", path: p, match: validRegex(str(c.match), `${where}.match`) };
    const ok = validRegex(str(c.ok), `${where}.ok`);
    if (!ok) throw new Error(`${where}.ok is required for a log check`);
    return { kind: "log", path: p, ok, fail: validRegex(str(c.fail), `${where}.fail`) };
  }
  throw new Error(`${where}.kind must be folder, log, job or none`);
}

/** Validates a backups list from a request; throws a readable error. */
export function parseBackups(raw: unknown): BackupEntry[] {
  if (!Array.isArray(raw)) throw new Error("backups must be a list");
  if (raw.length > 20) throw new Error("at most 20 backups per app");
  return raw.map((r, i) => {
    const e = (r ?? {}) as Record<string, unknown>;
    const what = str(e.what, 160);
    if (!what) throw new Error(`backups[${i}].what is required`);
    const check = parseCheck(e.check, i);
    const none = check.kind === "none";
    if (!none && e.cadence !== "daily" && e.cadence !== "weekly") throw new Error(`backups[${i}].cadence must be daily or weekly`);
    const cadence = e.cadence === "daily" ? "daily" : "weekly";
    const where = Array.isArray(e.where) ? e.where.map((w) => str(w, 80)).filter((w): w is string => !!w).slice(0, 6) : [];
    if (!none && !where.length) throw new Error(`backups[${i}].where needs at least one place`);
    return {
      what,
      schedule: str(e.schedule, 80) ?? (none ? "" : cadence === "daily" ? "Daily" : "Weekly"),
      cadence,
      where,
      keep: str(e.keep, 120),
      runsOn: str(e.runsOn, 200),
      check,
    };
  });
}

/** Reads the stored column. A broken value reads as none rather than breaking the page. */
export function readBackups(json: string | null | undefined): BackupEntry[] {
  if (!json) return [];
  try { return parseBackups(JSON.parse(json)); } catch { return []; }
}

// Only paths under the home folder are read: the entries are owner-written,
// but nothing on this page needs to look anywhere else.
function resolveHome(p: string): string | null {
  const home = os.homedir();
  const abs = path.resolve(p.startsWith("~/") ? path.join(home, p.slice(2)) : p);
  return abs === home || abs.startsWith(home + path.sep) ? abs : null;
}

function newestFile(dir: string, match: RegExp | null): { t: number; name: string } | null {
  let best: { t: number; name: string } | null = null;
  const consider = (full: string, name: string) => {
    if (match && !match.test(name)) return;
    const st = statSync(full);
    if (!st.isFile() || st.size === 0) return;
    const t = Math.floor(st.mtimeMs / 1000);
    if (!best || t > best.t) best = { t, name };
  };
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (d.name.startsWith(".")) continue;
    const full = path.join(dir, d.name);
    try {
      if (d.isDirectory()) {
        for (const sub of readdirSync(full, { withFileTypes: true })) if (!sub.name.startsWith(".") && sub.isFile()) consider(path.join(full, sub.name), sub.name);
      } else if (d.isFile()) consider(full, d.name);
    } catch {}
  }
  return best;
}

function tail(file: string): string {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, LOG_TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** A log line's time: "[2026-12-08T02:00:04Z] …" or "2026-12-08 03:45:07 …" (this machine's local time). */
export function lineTime(line: string): number | null {
  const iso = /^\[?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)\]?/.exec(line);
  if (iso?.[1]) return Math.floor(Date.parse(iso[1]) / 1000);
  const local = /^\[?(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(line);
  if (local) {
    const [, y, mo, d, h, mi, s] = local.map(Number) as number[];
    return Math.floor(new Date(y!, mo! - 1, d!, h!, mi!, s!).getTime() / 1000);
  }
  return null;
}

export interface JobRecord { lastSuccess: number | null; lastStatus: "ok" | "failed" | null; lastRunAt: number | null; lastSummary: string | null }

/** Health of each entry, from its folder, log or job record. */
export function backupHealth(entries: BackupEntry[], opts: { now?: number; job?: (name: string) => JobRecord } = {}): BackupHealth[] {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  return entries.map((e) => {
    let lastSuccess: number | null = null;
    let failing = false;
    let problem: string | null = null;
    const c = e.check;
    if (c.kind === "none") return { ...e, lastSuccessAt: null, status: "skipped" as const, problem: null };
    try {
      if (c.kind === "job") {
        const r = opts.job?.(c.job);
        lastSuccess = r?.lastSuccess ?? null;
        if (r?.lastStatus === "failed") {
          failing = true;
          problem = r.lastSummary ? `Last run failed: ${r.lastSummary.slice(0, 200)}` : "Last run failed.";
        }
      } else {
        const abs = resolveHome(c.path);
        if (!abs) problem = "Its path is outside the home folder, so it isn't checked.";
        else if (c.kind === "folder") {
          lastSuccess = newestFile(abs, c.match ? new RegExp(c.match) : null)?.t ?? null;
        } else {
          const lines = tail(abs).split("\n").filter(Boolean);
          const ok = new RegExp(c.ok), fail = c.fail ? new RegExp(c.fail) : null;
          let okAt = -1;
          for (let i = lines.length - 1; i >= 0; i--) if (ok.test(lines[i]!)) { okAt = i; break; }
          if (okAt >= 0) lastSuccess = lineTime(lines[okAt]!);
          if (fail) {
            const after = lines.slice(okAt + 1).filter((l) => fail.test(l));
            if (after.length) { failing = true; problem = after[after.length - 1]!.slice(0, 200); }
          }
        }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      problem = code === "ENOENT" ? "No copy found where it should be." : "Couldn't read it.";
    }
    const late = lastSuccess == null || now - lastSuccess > GRACE_SECONDS[e.cadence];
    const status: BackupHealth["status"] = failing ? "failing" : lastSuccess == null ? "missing" : late ? "late" : "ok";
    return { ...e, lastSuccessAt: lastSuccess ? new Date(lastSuccess * 1000).toISOString() : null, status, problem };
  });
}
