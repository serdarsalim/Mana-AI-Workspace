#!/usr/bin/env bash
# Dev Mana in one command: the server (rebuilds and restarts on save) on
# 127.0.0.1:7417, the client with hot reload on 127.0.0.1:5181 and dev's copy
# of the WhatsApp watcher. All stop together. OpenPort's Mana:dev row and
# start-dev.command both run this.
#
#   scripts/dev/up.sh      then open http://127.0.0.1:5181 (redirects to /dist/)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"

# Fresh production data on every start, so dev never runs on a stale copy
# (asked for 2026-11-19). It replaces the sandbox, so anything dev changed
# there is gone. If the Pro can't be reached, start on the last copy instead
# of not starting. MANA_DEV_SKIP_PULL=1 skips it.
if [ "${MANA_DEV_SKIP_PULL:-}" = 1 ]; then
  echo "up: MANA_DEV_SKIP_PULL=1, using the last pulled data"
elif ! "$here/pull-prod-data.sh"; then
  [ -f "$(node "$here/../../mcp/src/paths.js" db)" ] || { echo "up: the pull failed and there's no earlier copy to fall back on" >&2; exit 1; }
  echo "up: the pull failed; starting on the last copy ($(head -1 "$MANA_DEV_DATA/PULLED.txt" 2>/dev/null))" >&2
fi

# Stop only what this script started: its descendants, deepest first. Not
# `kill 0`: a launcher (OpenPort) may share our process group, and that
# would take the launcher down too.
killtree() { local c; for c in $(pgrep -P "$1"); do killtree "$c"; done; kill -TERM "$1" 2>/dev/null || true; }
stop() { trap - EXIT INT TERM; local c; for c in $(pgrep -P $$); do killtree "$c"; done; }
trap stop EXIT INT TERM

# Your real meetings in dev (asked for 2026-11-19): a tunnel from this
# Mac's loopback to n8n on the Pro, and the proxy key copied next to the data.
# Dev only ever reads the calendar; the server refuses calendar writes in dev.
# If the Pro can't be reached, the Weekly tab falls back to a sample week.
rm -f "$MANA_CALENDAR_ENV"
if key="$(ssh -o BatchMode=yes -o ConnectTimeout=8 "$MANA_PROD_HOST" 'grep ^MANA_CALENDAR_KEY= ~/.mana/calendar.env' 2>/dev/null)" && [ -n "$key" ]; then
  ( umask 077; printf 'MANA_CALENDAR_URL=http://127.0.0.1:%s/webhook/mana-calendar\n%s\n' "$MANA_DEV_CALENDAR_PORT" "$key" > "$MANA_CALENDAR_ENV" )
  ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
    -L "127.0.0.1:$MANA_DEV_CALENDAR_PORT:127.0.0.1:5678" "$MANA_PROD_HOST" &
  echo "up: calendar tunnel on 127.0.0.1:$MANA_DEV_CALENDAR_PORT"
else
  echo "up: couldn't reach the calendar on the Pro; the Weekly tab shows a sample week" >&2
fi
unset key

# Dev's copy of the WhatsApp watcher (asked for 2026-12-07): production's
# chats as the pull copied them into the sandbox, sends and Telegram messages
# pretended in the copy, no host but this Mac (WA_SNAPSHOT=1;
# tools/whatsapp/README.md "Dev's copy"). A throwaway secret each start, shared
# with the dev server alone, opens the cockpit's door to it. Its log goes after
# the pulled tail of production's.
wa_home="$MANA_DEV_DATA/whatsapp"
wa_secret="dev-$(openssl rand -hex 16)"
mkdir -p "$wa_home"
WA_HOME="$wa_home" WA_SNAPSHOT=1 WA_PORT="$MANA_WHATSAPP_PORT" WA_COCKPIT_SECRET="$wa_secret" \
  WA_COCKPIT_URL="$MANA_API_TARGET" node "$MANA_DEV_REPO/tools/whatsapp/watcher.mjs" >> "$wa_home/watcher.log" 2>&1 &
echo "up: WhatsApp, dev's copy, on 127.0.0.1:$MANA_WHATSAPP_PORT (log: $wa_home/watcher.log)"

# Dev seeds (2026-12-25): data that isn't in production yet but has to be in
# dev after every pull, such as clients filled for a feature that hasn't
# shipped. Each *.mjs in the seeds folder (next to dev-data, outside git and
# outside the sandbox, so a pull never wipes it) runs once the server answers,
# with --base=<this server>. Seeds must be safe to run again. Delete a seed
# once production holds its data. No folder, nothing runs.
seeds="${MANA_DEV_SEEDS:-$(dirname "$MANA_DEV_DATA")/dev-seeds}"
if compgen -G "$seeds/*.mjs" > /dev/null; then
  (
    for _ in $(seq 1 90); do
      curl -fsS -m 2 -o /dev/null "$MANA_API_TARGET/api/office?lean=1" 2>/dev/null && break
      sleep 2
    done
    for seed in "$seeds"/*.mjs; do
      if node "$seed" "--base=$MANA_API_TARGET" >> "$seeds/seeds.log" 2>&1; then
        echo "up: dev seed $(basename "$seed") applied"
      else
        echo "up: dev seed $(basename "$seed") failed (log: $seeds/seeds.log)" >&2
      fi
    done
  ) &
fi

# All in the background so a stop signal reaches the trap at once (a
# foreground child would hold it until the child exits).
WA_HOME="$wa_home" WA_COCKPIT_SECRET="$wa_secret" "$here/server.sh" --watch &
"$here/client.sh" &
wait
