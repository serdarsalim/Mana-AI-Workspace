#!/usr/bin/env bash
# The website preview: the public demo (the owner's website) from source, with
# hot reload, on http://127.0.0.1:5182/. Same sidebar, landing page and demo
# data as the live site; nothing here reads dev-data or production, because
# MSW answers every /api call from this browser's own storage. Runs beside
# Mana:dev (5181), which stays the copy with production's data.
#
#   scripts/dev/demo.sh      then open http://127.0.0.1:5182/
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
port="${MANA_DEMO_PORT:-5182}"

if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "demo: port $port is already in use." >&2; exit 1
fi
cd "$repo/dashboard/client"
[ -d node_modules ] || "$here/install.sh"
# The extensions' screens find the client's packages through a link (docs/mana-core.md, "Extensions").
node ../scripts/extensions.mjs link
MANA_CLIENT_HOST=127.0.0.1 MANA_CLIENT_PORT="$port" exec ./node_modules/.bin/vite --mode demo
