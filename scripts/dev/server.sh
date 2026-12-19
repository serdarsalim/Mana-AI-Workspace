#!/usr/bin/env bash
# The cockpit server in dev mode, from this checkout, on 127.0.0.1:7417,
# against the sandbox (scripts/dev/pull-prod-data.sh fills it).
#
#   scripts/dev/server.sh          build once and run
#   scripts/dev/server.sh --watch  rebuild and restart on every save
#
# It serves the last built client at http://127.0.0.1:7417 (build it with
# `pnpm build` in dashboard/client); scripts/dev/client.sh serves the client
# from source with hot reload instead.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"

db="$(node "$here/../../mcp/src/paths.js" db)"
[ -f "$db" ] || { echo "dev: no sandbox data yet. Run scripts/dev/pull-prod-data.sh first." >&2; exit 1; }
# A sandbox pulled before owner files existed has none: write the example one.
owner_file="$MANA_DATA_ROOT/vault/.mana/owner.json"
[ -f "$owner_file" ] || node "$here/owner-file.mjs" "$owner_file" "$db" < /dev/null
if lsof -nP -iTCP:"$MANA_DASHBOARD_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "dev: port $MANA_DASHBOARD_PORT is already in use." >&2; exit 1
fi
cd "$MANA_DEV_REPO/dashboard"
[ -d node_modules ] || "$here/install.sh"
# The extensions this checkout has, for the server build (docs/mana-core.md, "Extensions").
node scripts/extensions.mjs gen

if [ "${1:-}" = "--watch" ]; then
  exec ./node_modules/.bin/tsdown --watch --on-success "node --watch dist/server.mjs"
fi
./node_modules/.bin/tsdown -l warn
exec node dist/server.mjs
