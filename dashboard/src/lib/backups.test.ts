// Run with pnpm exec unrun src/lib/backups.test.ts. Temp folders under the home folder, no DB.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { backupHealth, lineTime, parseBackups, readBackups } from "./backups";

const root = mkdtempSync(path.join(os.homedir(), ".mana-backups-test-"));
const now = Math.floor(Date.UTC(2026, 11, 8, 12) / 1000);
const HOUR = 3600;
const file = (rel: string, ageHours: number, body = "x") => {
  const f = path.join(root, rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, body);
  utimesSync(f, now - ageHours * HOUR, now - ageHours * HOUR);
};
const base = { what: "Data", schedule: "Daily", where: ["the Pro"], keep: null, runsOn: null };

try {
  // Validation names the field that's wrong.
  assert.throws(() => parseBackups([{ what: "x", cadence: "hourly", where: ["a"], check: { kind: "job", job: "a" } }]), /cadence/);
  assert.throws(() => parseBackups([{ what: "x", cadence: "daily", where: [], check: { kind: "job", job: "a" } }]), /where/);
  assert.throws(() => parseBackups([{ what: "x", cadence: "daily", where: ["a"], check: { kind: "log", path: "~/x" } }]), /ok is required/);
  assert.throws(() => parseBackups([{ what: "x", cadence: "daily", where: ["a"], check: { kind: "folder", path: "~/x", match: "(" } }]), /not a valid pattern/);
  assert.deepEqual(readBackups("not json"), []);

  // Folder: the newest matching file wins, one level of dated subfolders included.
  file("pg/n8n-old.sql.gz", 50);
  file("pg/n8n-new.sql.gz", 3);
  file("pg/documenso-new.sql.gz", 1);
  file("acme/2026-12-01/a.zip", 24 * 7);
  file("acme/2026-12-08/a.zip", 5);
  const [n8n, acme, missing] = backupHealth([
    { ...base, cadence: "daily", check: { kind: "folder", path: path.join(root, "pg"), match: "^n8n-" } },
    { ...base, cadence: "weekly", check: { kind: "folder", path: path.join(root, "acme"), match: "\\.zip$" } },
    { ...base, cadence: "daily", check: { kind: "folder", path: path.join(root, "nowhere"), match: null } },
  ], { now });
  assert.equal(n8n!.status, "ok");
  assert.equal(n8n!.lastSuccessAt, new Date((now - 3 * HOUR) * 1000).toISOString());
  assert.equal(acme!.status, "ok");
  assert.equal(missing!.status, "missing");
  assert.match(missing!.problem!, /No copy found/);

  // Folder: an empty file doesn't count, and an old copy is late.
  file("steak/convex-1.sqlite3.gz", 30);
  file("steak/convex-2.sqlite3.gz", 1, "");
  assert.equal(backupHealth([{ ...base, cadence: "daily", check: { kind: "folder", path: path.join(root, "steak"), match: null } }], { now })[0]!.status, "late");

  // Log: last ok line's stamp; a failure after it marks it failing.
  writeFileSync(path.join(root, "a.log"), "[2026-12-07T02:00:04Z] pushed backup\n[2026-12-08T02:00:04Z] pushed backup\n");
  writeFileSync(path.join(root, "b.log"), "2026-12-08 10:00:00 done\n2026-12-08 11:00:00 PROBLEM: export failed\n");
  const [okLog, badLog] = backupHealth([
    { ...base, cadence: "daily", check: { kind: "log", path: path.join(root, "a.log"), ok: "pushed backup", fail: "FATAL" } },
    { ...base, cadence: "daily", check: { kind: "log", path: path.join(root, "b.log"), ok: " done", fail: "PROBLEM" } },
  ], { now });
  assert.equal(okLog!.lastSuccessAt, "2026-12-08T02:00:04.000Z");
  assert.equal(okLog!.status, "ok");
  assert.equal(badLog!.status, "failing");
  assert.match(badLog!.problem!, /export failed/);
  assert.equal(lineTime("no stamp"), null);

  // Job: the record the job posts through run-job.
  const job = (name: string) => name === "pull"
    ? { lastSuccess: now - 2 * HOUR, lastStatus: "failed" as const, lastRunAt: now - HOUR, lastSummary: "Documenso copy failed" }
    : { lastSuccess: null, lastStatus: null, lastRunAt: null, lastSummary: null };
  const [pull, never] = backupHealth([
    { ...base, cadence: "daily", check: { kind: "job", job: "pull" } },
    { ...base, cadence: "weekly", check: { kind: "job", job: "never" } },
  ], { now, job });
  assert.equal(pull!.status, "failing");
  assert.match(pull!.problem!, /Documenso copy failed/);
  assert.equal(never!.status, "missing");

  // Not backed up by choice: never red, and it needs a reason.
  assert.throws(() => parseBackups([{ what: "Site", check: { kind: "none" } }]), /reason is required/);
  const [skipped] = parseBackups([{ what: "Site", check: { kind: "none", reason: "Rebuildable from its source" } }]);
  assert.equal(backupHealth([skipped!], { now })[0]!.status, "skipped");

  // Paths outside the home folder are not read.
  const outside = backupHealth([{ ...base, cadence: "daily", check: { kind: "folder", path: "/etc", match: null } }], { now })[0]!;
  assert.equal(outside.status, "missing");
  assert.match(outside.problem!, /outside the home folder/);

  console.log("backups: ok");
} finally {
  rmSync(root, { recursive: true, force: true });
}
