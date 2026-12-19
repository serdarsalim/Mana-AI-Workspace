# Shared by install.sh and update.sh: the layout of an owner's Mana on their Mac and the steps both take.
#
#   $MANA_HOME (default ~/mana)
#     repo/              a clone of Mana Core, fetched for new releases
#     releases/<tag>/    one built checkout per release (git worktrees of repo/)
#     current            -> releases/<tag>, what the services run
#     data/              the owner's data folder (MANA_DATA_ROOT): vault/, db/, uploads/, books/
#     extensions/        the owner's own apps, if any (MANA_EXTENSIONS_DIR)
#     env                settings and keys for every Mana process (mode 600)
#     state/             update.json (current and previous release, last update), logs, check-in state
#     backups/<time>/    the database and release before each update
#
# MANA_INSTALL_NO_SERVICES=1 skips launchd (for tests on a throwaway folder); MANA_TEST_RESTART is then the
# command that restarts the test's cockpit.

MANA_HOME="${MANA_HOME:-$HOME/mana}"
log() { echo "[$(date '+%F %T')] mana: $*"; }
die() { log "ERROR: $*" >&2; exit 1; }

# Settings every process reads: the env file, exported.
# The Node.js the install was built with comes first, so builds and the cockpit use the same one.
load_env() {
  [ -f "$MANA_HOME/env" ] && { set -a; . "$MANA_HOME/env"; set +a; }
  [ -n "${MANA_NODE_DIR:-}" ] && export PATH="$MANA_NODE_DIR:$PATH"
  return 0
}

# The newest release tag in repo/ (tags look like v2026.12.19 or v2026.12.19.2).
latest_tag() { git -C "$MANA_HOME/repo" tag --list 'v*' --sort=-version:refname | head -1; }
current_tag() { basename "$(readlink "$MANA_HOME/current" 2>/dev/null || echo none)"; }

# A release's own checkout, built: server bundle and client. The owner's extensions are built in.
build_release() {
  local tag="$1" dir="$MANA_HOME/releases/$1"
  if [ ! -d "$dir" ]; then
    git -C "$MANA_HOME/repo" worktree add -q --detach "$dir" "$tag" || return 1
  fi
  # CI: no prompts; a nightly job has nobody to answer them (corepack asks before fetching pnpm).
  export MANA_EXTENSIONS_DIR="$MANA_HOME/extensions" CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
  (cd "$dir/dashboard" && pnpm install --frozen-lockfile --silent && pnpm -s build) || return 1
  (cd "$dir/dashboard/client" && pnpm install --frozen-lockfile --silent && pnpm -s build) || return 1
  [ -f "$dir/dashboard/dist/server.mjs" ] && [ -f "$dir/dashboard/public/dist/index.html" ]
}

# Point current at a release (atomic: a new link renamed over the old one).
switch_to() { ln -sfn "releases/$1" "$MANA_HOME/current.new" && mv -fh "$MANA_HOME/current.new" "$MANA_HOME/current"; }

# The cockpit answers (signed out or in) within two minutes.
cockpit_up() {
  local port="${MANA_DASHBOARD_PORT:-7317}" code
  for _ in $(seq 1 60); do
    code=$(curl -s -m 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/api/me" || true)
    case "$code" in 200|401) return 0;; esac
    sleep 2
  done
  return 1
}

restart_cockpit() {
  # Tests without launchd restart their own server.
  [ "${MANA_INSTALL_NO_SERVICES:-}" = 1 ] && { [ -n "${MANA_TEST_RESTART:-}" ] && eval "$MANA_TEST_RESTART"; return 0; }
  launchctl kickstart -k "gui/$(id -u)/ai.mana.cockpit"
}

# Fill in a service file from scripts/install and load it.
install_service() {
  local name="$1" src="$MANA_HOME/current/scripts/install/$1.plist" dst="$HOME/Library/LaunchAgents/$1.plist"
  [ "${MANA_INSTALL_NO_SERVICES:-}" = 1 ] && return 0
  mkdir -p "$HOME/Library/LaunchAgents"
  sed -e "s|__MANA_HOME__|$MANA_HOME|g" -e "s|__PATH__|$PATH|g" "$src" > "$dst.new"
  plutil -lint -s "$dst.new" || { rm -f "$dst.new"; die "$name isn't a valid service file"; }
  mv "$dst.new" "$dst"
  launchctl bootout "gui/$(id -u)/$name" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$dst"
}

# update.json: { "current", "previous", "last": { from, to, ok, at, error? } }
write_state() { mkdir -p "$MANA_HOME/state"; printf '%s\n' "$1" > "$MANA_HOME/state/update.json.new" && mv "$MANA_HOME/state/update.json.new" "$MANA_HOME/state/update.json"; }

# Memory search: Qdrant's own Mac build, pinned and checked against the checksum its release publishes.
QDRANT_VERSION=1.17.0
install_qdrant() {
  local bin="$MANA_HOME/bin/qdrant" arch sum
  if [ -x "$bin" ] && "$bin" --version 2>/dev/null | grep -q " $QDRANT_VERSION"; then return 0; fi
  case "$(uname -m)" in
    arm64) arch=aarch64; sum=43feed023b4737a509f81dbe695afbb355346a4884482fe1026d23f4d68ab183 ;;
    x86_64) arch=x86_64; sum=1e826b058c4b5a83cc937ffc02135405beffd96161bd4fcda9f97a59b659d712 ;;
    *) die "no memory search build for $(uname -m)" ;;
  esac
  local tmp; tmp=$(mktemp -d)
  log "downloading memory search (Qdrant $QDRANT_VERSION, 26 MB)"
  curl -fsSL --retry 3 -o "$tmp/q.tgz" "https://github.com/qdrant/qdrant/releases/download/v$QDRANT_VERSION/qdrant-$arch-apple-darwin.tar.gz" || { rm -rf "$tmp"; die "can't download Qdrant"; }
  [ "$(shasum -a 256 "$tmp/q.tgz" | cut -d' ' -f1)" = "$sum" ] || { rm -rf "$tmp"; die "the Qdrant download doesn't match its published checksum"; }
  tar -xzf "$tmp/q.tgz" -C "$tmp" && [ -f "$tmp/qdrant" ] || { rm -rf "$tmp"; die "the Qdrant download holds no qdrant binary"; }
  mkdir -p "$MANA_HOME/bin" && mv -f "$tmp/qdrant" "$bin" && chmod 755 "$bin"
  rm -rf "$tmp"
}

qdrant_up() {
  local url="${MANA_QDRANT_URL:-http://127.0.0.1:6333}"
  for _ in $(seq 1 30); do curl -s -m 2 -o /dev/null "$url/readyz" && return 0; sleep 1; done
  return 1
}
