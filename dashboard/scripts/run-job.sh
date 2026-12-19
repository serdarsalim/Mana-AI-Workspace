#!/bin/bash
# Run one scheduled Mana job and report how it went, so a failure is never
# silent. Every memory job's launchd plist calls this, on the Pro and on the
# laptop (installed there as ~/bin/mana-run-job, see tools/transcripts/).
#
#   run-job.sh <name> <command> [args...]
#
# Around <command> it:
#   - allows one run per job at a time. A lock older than the timeout counts
#     as stale, so a crashed run can't wedge the job forever.
#   - enforces MANA_JOB_TIMEOUT seconds (default 3600)
#   - passes the job's output through, so the plist's log file still gets it
#   - posts the run to the cockpit (POST /api/jobs/runs). The cockpit records
#     it and, on failure, posts one "job-failed" card per job per day. If the
#     cockpit is unreachable the record waits in a spool and is sent with the
#     next run of any job.
#   - exits with the job's exit code, so `launchctl list` shows failures too
#
# Which jobs exist and how often they must succeed (the hourly overdue
# check) lives in dashboard/src/lib/jobs.ts. Add a job there when you add one here.
#
# Env: MANA_COCKPIT_URL (default http://127.0.0.1:7317), MANA_JOB_TIMEOUT.
set -uo pipefail
export PATH=/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin

NAME="${1:?usage: run-job.sh <name> <command> [args...]}"
shift
[ $# -gt 0 ] || { echo "usage: run-job.sh <name> <command> [args...]" >&2; exit 2; }

COCKPIT="${MANA_COCKPIT_URL:-http://127.0.0.1:7317}"
TIMEOUT="${MANA_JOB_TIMEOUT:-3600}"
STATE="$HOME/.cache/mana-jobs"
SPOOL="$STATE/spool.jsonl"
mkdir -p "$STATE"

post() {
  curl -s -m 15 -o /dev/null -f -X POST -H 'content-type: application/json' \
    --data "$1" "$COCKPIT/api/jobs/runs"
}

# Send records that missed the cockpit earlier, oldest first; keep what still fails.
flush_spool() {
  [ -s "$SPOOL" ] || return 0
  local keep="$SPOOL.$$" line
  : > "$keep"
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    post "$line" || echo "$line" >> "$keep"
  done < "$SPOOL"
  mv "$keep" "$SPOOL"
}

# ── one run at a time ───────────────────────────────────────────────────────
LOCK="$STATE/$NAME.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  AGE=$(( $(date +%s) - $(stat -f %m "$LOCK" 2>/dev/null || echo 0) ))
  if [ "$AGE" -lt $(( TIMEOUT + 300 )) ]; then
    echo "[run-job] $NAME skipped: the previous run still holds its lock (${AGE}s)"
    exit 0
  fi
  echo "[run-job] $NAME: clearing a stale lock (${AGE}s old)"
  rmdir "$LOCK" 2>/dev/null
  mkdir "$LOCK" || exit 1
fi
trap 'rmdir "$LOCK" 2>/dev/null' EXIT

# ── run (perl alarm = timeout; macOS ships no coreutils timeout) ────────────
OUT="$STATE/$NAME.last.log"
START=$(date +%s)
perl -e 'alarm shift; exec @ARGV or die "cannot run $ARGV[0]: $!\n"' "$TIMEOUT" "$@" 2>&1 | tee "$OUT"
RC=${PIPESTATUS[0]}
END=$(date +%s)

if [ "$RC" -eq 0 ]; then STATUS=ok; LINES=1; else STATUS=failed; LINES=3; fi
NOTE=""
[ "$RC" -eq 142 ] && NOTE="timed out after ${TIMEOUT}s. "
# Last line(s) of output as the summary. Strip anything token-shaped.
SUMMARY="$NOTE$(grep -v '^[[:space:]]*$' "$OUT" | tail -n "$LINES" | tr '\n' ' ' \
  | sed -E 's/sk-ant-[A-Za-z0-9_-]+/[redacted]/g; s/(Bearer )[A-Za-z0-9._-]+/\1[redacted]/g' | cut -c1-600)"

PAYLOAD=$(JOB="$NAME" HOSTNAME_S="$(hostname -s)" STATUS="$STATUS" RC="$RC" START="$START" END="$END" SUMMARY="$SUMMARY" node -e '
  const e = process.env;
  process.stdout.write(JSON.stringify({ job: e.JOB, host: e.HOSTNAME_S, status: e.STATUS, exitCode: Number(e.RC),
    startedAt: Number(e.START), finishedAt: Number(e.END), summary: e.SUMMARY.trim() }));')

flush_spool
if [ -z "$PAYLOAD" ]; then
  echo "[run-job] $NAME: node unavailable, run not reported"
elif ! post "$PAYLOAD"; then
  echo "$PAYLOAD" >> "$SPOOL"
  echo "[run-job] $NAME: cockpit unreachable at $COCKPIT, run kept in $SPOOL"
fi
echo "[run-job] $(date -u +%Y-%m-%dT%H:%M:%SZ) $NAME $STATUS (exit $RC) in $(( END - START ))s"
exit "$RC"
