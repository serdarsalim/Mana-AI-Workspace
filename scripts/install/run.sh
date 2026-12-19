#!/bin/bash
# What launchd runs for an owner's Mana: the settings from the env file, then the command.
#   run.sh cockpit    the cockpit server
#   run.sh update     the nightly check-in and update
#   run.sh qdrant     memory search
set -euo pipefail
export MANA_HOME="${MANA_HOME:-$HOME/mana}"
set -a; . "$MANA_HOME/env"; set +a
[ -n "${MANA_NODE_DIR:-}" ] && export PATH="$MANA_NODE_DIR:$PATH"
case "${1:-}" in
  cockpit) cd "$MANA_HOME/current/dashboard" && exec node dist/server.mjs ;;
  update) exec bash "$MANA_HOME/current/scripts/install/update.sh" ;;
  qdrant) mkdir -p "$MANA_HOME/state/qdrant" && cd "$MANA_HOME/state/qdrant" && exec "$MANA_HOME/bin/qdrant" ;;
  *) echo "run.sh: cockpit, update or qdrant" >&2; exit 2 ;;
esac
