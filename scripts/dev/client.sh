#!/usr/bin/env bash
# The cockpit client from source, with hot reload, on 127.0.0.1:5181. /api,
# the office models, emoji and icons go to the dev server on 7417
# (scripts/dev/server.sh), never to production.
#
#   scripts/dev/client.sh      then open http://127.0.0.1:5181/dist/
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"

if lsof -nP -iTCP:"$MANA_CLIENT_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "dev: port $MANA_CLIENT_PORT is already in use." >&2; exit 1
fi
cd "$MANA_DEV_REPO/dashboard/client"
[ -d node_modules ] || "$here/install.sh"
# The extensions' screens find the client's packages through a link (docs/mana-core.md, "Extensions").
node ../scripts/extensions.mjs link
exec ./node_modules/.bin/vite
