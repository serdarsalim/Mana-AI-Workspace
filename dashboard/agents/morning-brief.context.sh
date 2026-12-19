#!/bin/bash
# Context for the morning brief, gathered here so the agent needs no file or
# shell access. Called by dashboard/scripts/run-agent.sh; stdout is appended
# to the prompt. Facts are precomputed (ages, counts) so the model does not
# do date math on raw log lines.
set -uo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin
DASH=$(cd "$(dirname "$0")/.." && pwd)
# The vault holds the owner file (.mana/owner.json): its own folder under MANA_DATA_ROOT, else the code checkout.
VAULT="${MANA_DATA_ROOT:+$MANA_DATA_ROOT/vault}"; VAULT="${VAULT:-$(dirname "$DASH")}"
OWNER_FILE="${MANA_OWNER_FILE:-$VAULT/.mana/owner.json}"
PRIORITIES="$VAULT/.mana/morning-brief-priorities.md"
COCKPIT="${MANA_COCKPIT_URL:-http://127.0.0.1:7317}"

INBOX=$(curl -s -m 10 "$COCKPIT/api/inbox?unread=1" || echo '{"error":"cockpit unreachable"}')
JOBS=$(launchctl list | grep 'ai\.mana\.' || true)

INBOX="$INBOX" JOBS="$JOBS" DASH="$DASH" OWNER_FILE="$OWNER_FILE" PRIORITIES="$PRIORITIES" node <<'JS'
const fs = require("fs");
const now = new Date();
const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };
// The owner's clock: MANA_OWNER_TZ, else the owner file's timeZone, else this machine's.
const tz = process.env.MANA_OWNER_TZ || (() => { try { return JSON.parse(read(process.env.OWNER_FILE)).timeZone; } catch { return ""; } })() || Intl.DateTimeFormat().resolvedOptions().timeZone;
const fmt = (o) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, ...o }).format(now);
const weekday = fmt({ weekday: "short" });
const ago = (t) => `${((now - t) / 3600e3).toFixed(1)}h ago`;

console.log(`Now: ${fmt({ weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })} (${tz}).`);
console.log(`dedupKey: "morning-brief:${new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(now)}"`);
console.log(weekday === "Mon" ? "Monday: the weekly review is due. Say so in the card." : "Not Monday: no weekly review line.");
const priorities = read(process.env.PRIORITIES).trim();
if (priorities) console.log(`\nOwner's priorities (rank today's tasks by these):\n${priorities}`);

// ── backups ──
// The server runs the DB backup at 03:00 and the vault backup at 03:10 in its
// own zone, once a day, so the most recent run is fine if under ~26h old.
const lines = read(`${process.env.DASH}/backup.log`).trim().split("\n");
const stamp = (l) => { const m = l.match(/^\[(\d{4}-\d\d-\d\dT[\d:]+Z)\]/); return m ? new Date(m[1]) : null; };
const last = (re) => { for (let i = lines.length - 1; i >= 0; i--) if (re.test(lines[i])) return { line: lines[i], t: stamp(lines[i]), i }; return null; };
const db = last(/pushed backup/);
const vault = last(/pushed vault|nothing to push|committed memory snapshot/);
const fatal = last(/FATAL|fatal:|error/i);
console.log("\nBackups (each should be under 26h old):");
console.log(`- DB backup: ${db?.t ? `last success ${db.t.toISOString()} (${ago(db.t)})` : "NO successful run found"}`);
console.log(`- Vault backup: ${vault?.t ? `last success ${vault.t.toISOString()} (${ago(vault.t)})` : "NO successful run found"}`);
if (fatal && (!db || fatal.i > db.i)) console.log(`- Error after the last DB success: ${fatal.line}`);
console.log("Raw tail of backup.log:");
for (const l of lines.slice(-6)) console.log(`  ${l}`);

// ── agent inbox ──
console.log("\nAgent inbox (unread):");
try {
  const msgs = JSON.parse(process.env.INBOX).messages || [];
  const fresh = msgs.filter((m) => now / 1000 - m.created_at < 86400);
  console.log(`- ${msgs.length} unread in total, ${fresh.length} new in the last 24h.`);
  for (const m of fresh.slice(0, 8)) console.log(`  - ${m.from_agent} -> ${m.to_agent}: ${m.subject || m.body.slice(0, 80)}`);
} catch { console.log("- could not read the inbox (cockpit unreachable?)"); }

// ── scheduled jobs: launchctl list = PID, last exit status, label ──
const bad = process.env.JOBS.split("\n").filter(Boolean).map((l) => l.split(/\s+/))
  .filter(([pid, code]) => pid === "-" && code !== "0");
console.log("\nScheduled jobs:");
console.log(bad.length ? bad.map(([, code, label]) => `- ${label} last exited with ${code}`).join("\n") : "- all last exits clean");

const agentFails = read(`${process.env.DASH}/agents.log`).trim().split("\n")
  .filter((l) => / FAIL /.test(l) && stamp(l) && now - stamp(l) < 86400e3);
console.log(agentFails.length ? `Agent runs that failed in the last 24h:\n${agentFails.map((l) => `- ${l}`).join("\n")}` : "- no failed agent runs in the last 24h");
JS
