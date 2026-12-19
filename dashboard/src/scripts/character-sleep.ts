#!/usr/bin/env node
// The character's nightly sleep, as a Mana job. Copy to
// dashboard/src/scripts/character-sleep.ts and add it to tsdown's entries.
//
// Like the gardener, it calls the cockpit over HTTP instead of opening the
// folder itself, so its writes share the cockpit's queue (one writer). The
// cockpit first extracts any conversation the idle timer missed, then sleeps.
// Exits non-zero on any failure, so run-job.sh cards it: a job that
// swallows its errors is how failures go unnoticed for weeks.
//
// Usage: node dist/scripts/character-sleep.mjs [--dry-run]
import { postAndWait } from "../lib/post-and-wait.js";

const COCKPIT = (process.env.MANA_COCKPIT_URL || "http://127.0.0.1:7317").replace(/\/$/, "");
const dryRun = process.argv.includes("--dry-run");

// postAndWait, not fetch: fetch drops a run that takes over 5 minutes.
const r = await postAndWait(`${COCKPIT}/api/character/consolidate?wait=1${dryRun ? "&dryRun=1" : ""}`).catch((e: Error) => {
  console.error(`character-sleep: cockpit unreachable at ${COCKPIT}: ${e.message}`);
  process.exit(1);
});
const text = r.text;
if (!r.ok) {
  console.error(`character-sleep: ${r.status} ${text.slice(0, 500)}`);
  process.exit(1);
}
const report = JSON.parse(text) as { run: number; newEpisodes: number; lessons: unknown[]; reflections: unknown[]; self: { changed: boolean; version: number } | null; faded: unknown[]; skipped: string[]; errors: string[]; report: string | null; caughtUp?: { extracted: string[]; errors: string[] } };
const errors = [...report.errors, ...(report.caughtUp?.errors ?? []).map(e => `extraction ${e}`)];
console.log([
  `run ${report.run}${dryRun ? " (dry run)" : ""}`,
  `${report.caughtUp?.extracted.length ?? 0} conversations extracted`,
  `${report.newEpisodes} new episodes`,
  `${report.lessons.length + report.reflections.length} reflections`,
  report.self?.changed ? `self-description v${report.self.version}` : "self-description unchanged",
  `${report.faded.length} faded`,
  ...report.skipped.map(s => `skipped ${s}`),
  report.report ? `report 70_Self/${report.report}` : "",
].filter(Boolean).join(", "));
if (errors.length) {
  for (const e of errors) console.error(`character-sleep: ${e}`);
  process.exit(1);
}
