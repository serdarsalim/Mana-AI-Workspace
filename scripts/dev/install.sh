#!/usr/bin/env bash
# Install the cockpit's dependencies in this checkout (server and client).
#
# better-sqlite3 compiles from source for node 25. On macOS 27 the Command
# Line Tools have no pkgutil receipt, so node-gyp can't tell they're there
# ("No Xcode or CLT version detected"). When xcodebuild can't answer, a
# stand-in on PATH for this install only answers its version check.
#
# The client's lockfile isn't in git (dashboard/.gitignore); without one,
# pnpm would resolve newer versions than production runs, so it's copied
# from the server first (read-only).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"

shim="$(mktemp -d)"
trap 'rm -rf "$shim"' EXIT
if ! xcodebuild -version >/dev/null 2>&1; then
  printf '#!/bin/sh\nif [ "$1" = "-version" ] && [ -z "$2" ]; then echo "Xcode 17.0"; echo "Build version 17A324"; exit 0; fi\nexit 1\n' > "$shim/xcodebuild"
  chmod +x "$shim/xcodebuild"
  export PATH="$shim:$PATH"
fi

cd "$MANA_DEV_REPO/dashboard"
pnpm install --frozen-lockfile
node -e "new (require('better-sqlite3'))(':memory:').close()" || { echo "install: better-sqlite3 didn't build" >&2; exit 1; }

cd client
if [ ! -f pnpm-lock.yaml ]; then
  scp -q -o BatchMode=yes -o ConnectTimeout=15 "$MANA_PROD_HOST:$MANA_PROD_ROOT/dashboard/client/pnpm-lock.yaml" pnpm-lock.yaml \
    || echo "install: couldn't copy the client lockfile from production; resolving fresh" >&2
fi
if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile; else pnpm install; fi
