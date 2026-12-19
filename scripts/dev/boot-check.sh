#!/usr/bin/env bash
# Builds the server and starts it once, in dev mode, on an empty data folder and a spare port, and fails
# unless it answers HTTP within 60 seconds. Typecheck and tests import modules one by one; only a real start
# runs the bundle top to bottom, which is where a load-order crash shows. ship.sh runs it before the push.
#   scripts/dev/boot-check.sh
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
out="$repo/dashboard/.boot-check"
data="$(mktemp -d "${TMPDIR:-/tmp}/mana-boot-XXXXXX")"
log="$data.log"
pid=""
cleanup() { [ -n "$pid" ] && { kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null || true; }; rm -rf "$out" "$data"; }
trap cleanup EXIT

cd "$repo/dashboard"
node scripts/extensions.mjs gen >/dev/null
rm -rf "$out"
npx tsdown --out-dir "$out" >/dev/null 2>&1 || { echo "boot-check: the server didn't build" >&2; exit 1; }

# The smallest owner data folder: an owner file and the DB's folder (docs/mana-core.md, "Data folder").
mkdir -p "$data/vault/.mana" "$data/db" "$data/uploads"
printf '{ "login": "boot-check@localhost", "name": "Boot Check", "timeZone": "UTC" }\n' >"$data/vault/.mana/owner.json"

port=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
env -i HOME="$HOME" PATH="$PATH" MANA_ENV=dev MANA_CODE_ROOT="$repo" MANA_DATA_ROOT="$data" \
  MANA_DASHBOARD_HOST=127.0.0.1 MANA_DASHBOARD_PORT="$port" MANA_WHATSAPP_PORT=$((port + 1)) \
  MANA_COCKPIT_URL="http://127.0.0.1:$port" \
  node "$out/server.mjs" >"$log" 2>&1 &
pid=$!

for _ in $(seq 1 120); do
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "boot-check: the server stopped while starting:" >&2; tail -25 "$log" >&2; rm -f "$log"; exit 1
  fi
  code=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:$port/api/me" || true)
  if [ -n "$code" ] && [ "$code" != 000 ]; then echo "boot-check: the server starts (HTTP $code)"; rm -f "$log"; exit 0; fi
  sleep 0.5
done
echo "boot-check: no answer in 60 seconds:" >&2; tail -25 "$log" >&2; rm -f "$log"; exit 1
