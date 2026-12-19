# Dev-mode environment for the cockpit. Source it, don't run it:
#   source scripts/dev/env.sh
#
# Code runs from this checkout; data lives in the sandbox next to it
# (MANA_DEV_DATA, default ../dev-data, outside git), the owner data folder
# MANA_DATA_ROOT names: vault/, db/mana.db, uploads/, books/ and
# openai-auth.json (dashboard/src/lib/paths.ts). Production is never
# touched: dev mode blocks outbound traffic, external CLIs and git writes
# (dashboard/src/lib/dev-mode.ts), and the cockpit URL every tool reads
# points at the dev server, not the Pro.

MANA_DEV_REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-${(%):-%x}}")/../.." && pwd)"
export MANA_DEV_REPO
export MANA_DEV_DATA="${MANA_DEV_DATA:-$(cd "$MANA_DEV_REPO/.." && pwd)/dev-data}"

export MANA_ENV=dev
export MANA_DATA_ROOT="$MANA_DEV_DATA"
# Calendar reads go to the Pro's n8n through an SSH tunnel up.sh opens on
# loopback; the key is copied in next to the data (outside git).
export MANA_CALENDAR_ENV="$MANA_DEV_DATA/calendar.env"
export MANA_DEV_CALENDAR_PORT="${MANA_DEV_CALENDAR_PORT:-15678}"
export MANA_DASHBOARD_HOST=127.0.0.1
export MANA_DASHBOARD_PORT="${MANA_DEV_PORT:-7417}"
# One-path overrides from the calling shell would point dev past the sandbox.
unset MANA_PUBLIC_MODE MANA_DASHBOARD_ROOT MANA_CODE_ROOT MANA_VAULT_ROOT MANA_DB_PATH \
  MANA_UPLOAD_DIR MANA_PRIVATE_BOOKS_DIR MANA_OPENAI_AUTH_PATH MANA_PROPOSAL_DIR

# Dev's copy of the WhatsApp watcher (tools/whatsapp, WA_SNAPSHOT=1; up.sh starts
# it) listens here, one port per dev server and never production's 8846.
export MANA_WHATSAPP_PORT="${MANA_DEV_WHATSAPP_PORT:-$((MANA_DASHBOARD_PORT + 11429))}"

# The Vite client dev server: 5173 and 5180 are taken on this Mac.
export MANA_CLIENT_HOST=127.0.0.1
export MANA_CLIENT_PORT="${MANA_DEV_CLIENT_PORT:-5181}"
export MANA_API_TARGET="http://127.0.0.1:$MANA_DASHBOARD_PORT"

# Tools that talk to the cockpit (mcp/src/server.js, extensions/newsroom/tool,
# tools/inbox, tools/office) default to production. From this shell they
# talk to dev instead.
export MANA_COCKPIT_URL="$MANA_API_TARGET"
export OFFICE_COCKPIT_URL="$MANA_API_TARGET"

# Homebrew's node first: it matches production's major version (25), and
# better-sqlite3 is built against it.
export PATH="/opt/homebrew/bin:$PATH"

# Production, read-only: the pull, ship.sh and up.sh's calendar tunnel use these. The owner's
# hosts (MANA_PROD_HOST, MANA_PROD_ROOT, MANA_SITE_URL) come from their extensions' dev-env/env.sh
# or the calling shell; Core names none.
_mana_dev_env="${MANA_EXTENSIONS_DIR:-$MANA_DEV_REPO/extensions}/dev-env/env.sh"
[ -f "$_mana_dev_env" ] && . "$_mana_dev_env"
unset _mana_dev_env
export MANA_PROD_HOST="${MANA_PROD_HOST:-}"
export MANA_PROD_ROOT="${MANA_PROD_ROOT:-}"
