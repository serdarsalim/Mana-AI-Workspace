#!/bin/bash
# Mana's nightly update (launchd ai.mana.update): check in with the hub, then move to the newest release
# when there is one and the hub allows it. Before the switch it backs up the database; when the new release
# doesn't answer within two minutes it goes back to the old one and puts the database back.
#
#   update.sh            check in, update if allowed
#   update.sh --check    check in only
set -uo pipefail
export MANA_HOME="${MANA_HOME:-$HOME/mana}"
# Run from a copy: this file belongs to the release being replaced.
if [ "${MANA_UPDATE_COPY:-}" != 1 ]; then
  mkdir -p "$MANA_HOME/state"
  cp "$(dirname "$0")/update.sh" "$MANA_HOME/state/update.run.sh"
  cp "$(dirname "$0")/lib.sh" "$MANA_HOME/state/lib.run.sh"
  cp "$(dirname "$0")/checkin.mjs" "$MANA_HOME/state/checkin.run.mjs"
  MANA_UPDATE_COPY=1 exec bash "$MANA_HOME/state/update.run.sh" "$@"
fi
. "$MANA_HOME/state/lib.run.sh"
load_env
checkin() { node "$MANA_HOME/state/checkin.run.mjs"; }

# 1. Check in. The hub answers "allowed" or "held"; with no hub, or no answer, updates go ahead.
allowed=$(checkin 2>>"$MANA_HOME/state/checkin.log" || echo allowed)
[ "${1:-}" = --check ] && { log "checked in ($allowed)"; exit 0; }
[ "$allowed" = held ] && { log "updates are on hold"; exit 0; }

# 2. A newer release?
git -C "$MANA_HOME/repo" fetch -q --tags --prune origin || { log "can't reach the release repo"; exit 0; }
from=$(current_tag) to=$(latest_tag)
[ -n "$to" ] && [ "$to" != "$from" ] || { log "up to date ($from)"; exit 0; }
# Only forward: a tag older than the current one is never installed.
[ "$(printf '%s\n%s\n' "$from" "$to" | sort -V | tail -1)" = "$to" ] || { log "$to is older than $from; staying"; exit 0; }
# A release that already failed here waits for the next one.
failed=$(node -p 'try { const u = require(process.argv[1]); u.last && u.last.ok === false ? u.last.to : "" } catch { "" }' "$MANA_HOME/state/update.json" 2>/dev/null)
[ "$failed" = "$to" ] && { log "$to failed here before; waiting for the next release"; exit 0; }
at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
prev=$(node -p 'try { require(process.argv[1]).previous || "" } catch { "" }' "$MANA_HOME/state/update.json" 2>/dev/null)
result() { # ok, error: previous is the release before the one running now
  local err="" before="$from"; [ "$1" = true ] || before="$prev"; [ -n "${2:-}" ] && err=",\"error\":$(node -p 'JSON.stringify(process.argv[1].slice(0,200))' "$2")"
  write_state "{\"current\":\"$(current_tag)\",\"previous\":$( [ -n "$before" ] && echo "\"$before\"" || echo null),\"last\":{\"from\":\"$from\",\"to\":\"$to\",\"ok\":$1,\"at\":\"$at\"$err}}"
  checkin >/dev/null 2>>"$MANA_HOME/state/checkin.log" || true
}

# 3. Build it beside the running one: nothing stops while it builds.
log "building $to"
if ! build_release "$to" >>"$MANA_HOME/state/update.log" 2>&1; then
  log "the build of $to failed; staying on $from"; result false "build failed"; exit 1
fi

# 4. Back up, switch, restart, check.
db="$MANA_HOME/data/db/mana.db" backup="$MANA_HOME/backups/$(date +%Y%m%d-%H%M%S)-$from"
mkdir -p "$backup"
if [ -f "$db" ]; then
  sqlite3 "$db" ".backup '$backup/mana.db'" || { log "the database backup failed; staying on $from"; result false "backup failed"; exit 1; }
fi
switch_to "$to"
restart_cockpit
if cockpit_up; then
  log "updated $from -> $to"; result true
  # Keep the last three releases and the last five backups.
  ls -1t "$MANA_HOME/backups" | tail -n +6 | while read -r b; do rm -rf "$MANA_HOME/backups/$b"; done
  for r in $(ls -1t "$MANA_HOME/releases" | tail -n +4); do
    [ "$r" = "$to" ] || git -C "$MANA_HOME/repo" worktree remove --force "$MANA_HOME/releases/$r" 2>/dev/null || rm -rf "$MANA_HOME/releases/$r"
  done
  exit 0
fi

# 5. It didn't answer: the old release and the old database go back.
log "$to didn't answer; going back to $from"
[ "${MANA_INSTALL_NO_SERVICES:-}" = 1 ] || launchctl bootout "gui/$(id -u)/ai.mana.cockpit" 2>/dev/null
switch_to "$from"
if [ -f "$backup/mana.db" ]; then
  rm -f "$db-wal" "$db-shm"; cp "$backup/mana.db" "$db"
fi
[ "${MANA_INSTALL_NO_SERVICES:-}" = 1 ] || launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/ai.mana.cockpit.plist" 2>/dev/null
restart_cockpit
cockpit_up && log "back on $from" || log "ERROR: $from doesn't answer either"
result false "the new release didn't answer"
exit 1
