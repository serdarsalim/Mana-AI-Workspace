#!/bin/bash
# Install Mana Core on this Mac, for its owner. One command; safe to rerun (it keeps data and settings).
#
#   install.sh --repo <git url or path> --login <email> --name "<full name>" --tz <Area/City> \
#     [--home ~/mana] [--port 7317] [--qdrant-port 6333] [--claude subscription|api-key|off] [--openai chatgpt-login|api-key|off] \
#     [--hub <url> --install-id <id>]
#
# Keys never go on the command line: with --claude api-key or --openai api-key, the installer takes the key
# from MANA_ANTHROPIC_API_KEY or MANA_OPENAI_API_KEY in its environment, or asks for it. The check-in token
# for --hub comes the same way, from MANA_INSTALL_TOKEN or a prompt.
#
# Needs: macOS, git, Node.js 22 or 24, pnpm. The claude command line only for Claude on a subscription.
# What it makes is in lib.sh. It ends with the cockpit running on 127.0.0.1:<port>; putting it on the owner's
# network (Tailscale, a tunnel) is a separate step.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

repo="" login="" name="" tz="" port=7317 qport=6333 claude=subscription openai=chatgpt-login hub="" install_id=""
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) repo="$2"; shift 2;;
    --login) login="$2"; shift 2;;
    --name) name="$2"; shift 2;;
    --tz) tz="$2"; shift 2;;
    --home) MANA_HOME="$2"; shift 2;;
    --port) port="$2"; shift 2;;
    --qdrant-port) qport="$2"; shift 2;;
    --claude) claude="$2"; shift 2;;
    --openai) openai="$2"; shift 2;;
    --hub) hub="$2"; shift 2;;
    --install-id) install_id="$2"; shift 2;;
    *) echo "install: unknown option $1" >&2; exit 2;;
  esac
done
export MANA_HOME="${MANA_HOME:-$HOME/mana}"
. "$here/lib.sh"

# ── 1. What this Mac needs ──
[ "$(uname)" = Darwin ] || die "Mana runs on macOS"
command -v git >/dev/null || die "git is missing"
command -v node >/dev/null || die "Node.js is missing (22 or 24)"
# The database library ships ready-made for these; on other versions it compiles, which fails on a plain Mac.
case "$(node -p 'process.versions.node.split(".")[0]')" in 22|24) ;; *) die "Node.js is $(node -v); Mana needs 22 or 24 (nvm install 22)";; esac
command -v pnpm >/dev/null || die "pnpm is missing (npm install -g pnpm)"
[ -n "$repo" ] && [ -n "$login" ] && [ -n "$name" ] && [ -n "$tz" ] || die "--repo, --login, --name and --tz are required"
node -e 'new Intl.DateTimeFormat("en", { timeZone: process.argv[1] })' "$tz" 2>/dev/null || die "--tz $tz isn't a time zone like Europe/Istanbul"
case "$claude" in subscription|api-key|off) ;; *) die "--claude is subscription, api-key or off";; esac
case "$openai" in chatgpt-login|api-key|off) ;; *) die "--openai is chatgpt-login, api-key or off";; esac
[ "$claude" != subscription ] || command -v claude >/dev/null || log "note: the claude command line isn't installed; Claude answers once it is and has signed in"

secret() { # name, prompt: from the environment, else asked without echo
  local v="${!1:-}"
  if [ -z "$v" ] && [ -t 0 ]; then read -r -s -p "$2: " v; echo >&2; fi
  [ -n "$v" ] || die "$2 is needed"
  printf '%s' "$v"
}
anthropic_key="" openai_key="" token=""
[ "$claude" = api-key ] && anthropic_key=$(secret MANA_ANTHROPIC_API_KEY "Anthropic API key")
[ "$openai" = api-key ] && openai_key=$(secret MANA_OPENAI_API_KEY "OpenAI API key")
if [ -n "$hub" ]; then
  [ -n "$install_id" ] || die "--hub needs --install-id"
  token=$(secret MANA_INSTALL_TOKEN "Check-in token")
fi

mkdir -p "$MANA_HOME"/{releases,extensions,state,backups} "$MANA_HOME/data"/{db,uploads,books}
chmod 700 "$MANA_HOME"

# ── 2. Settings and keys: one file, readable by this user only ──
umask 077
{
  echo "# Mana's settings. Written by install.sh; rerunning it rewrites this file."
  echo "MANA_HOME=$MANA_HOME"
  echo "MANA_NODE_DIR=$(dirname "$(command -v node)")"
  echo "MANA_DATA_ROOT=$MANA_HOME/data"
  echo "MANA_EXTENSIONS_DIR=$MANA_HOME/extensions"
  echo "MANA_DASHBOARD_HOST=127.0.0.1"
  echo "MANA_DASHBOARD_PORT=$port"
  echo "MANA_COCKPIT_URL=http://127.0.0.1:$port"
  echo "MANA_QDRANT_URL=http://127.0.0.1:$qport"
  # Memory search's settings (Qdrant reads QDRANT__ names): this Mac only, storage beside the vault's memory.
  echo "QDRANT__SERVICE__HOST=127.0.0.1"
  echo "QDRANT__SERVICE__HTTP_PORT=$qport"
  echo "QDRANT__SERVICE__GRPC_PORT=$((qport + 1))"
  echo "QDRANT__STORAGE__STORAGE_PATH=$MANA_HOME/data/vault/.memory/qdrant"
  echo "QDRANT__STORAGE__SNAPSHOTS_PATH=$MANA_HOME/data/vault/.memory/qdrant-snapshots"
  echo "QDRANT__TELEMETRY_DISABLED=true"
  echo "MANA_AI_CLAUDE=$claude"
  echo "MANA_AI_OPENAI=$openai"
  [ -n "$anthropic_key" ] && echo "MANA_ANTHROPIC_API_KEY=$anthropic_key"
  [ -n "$openai_key" ] && echo "MANA_OPENAI_API_KEY=$openai_key"
  if [ -n "$hub" ]; then
    echo "MANA_HUB_URL=${hub%/}"
    echo "MANA_INSTALL_ID=$install_id"
    echo "MANA_INSTALL_TOKEN=$token"
  fi
} > "$MANA_HOME/env.new"
mv "$MANA_HOME/env.new" "$MANA_HOME/env"
umask 022

# ── 3. The owner's vault: its own git repo, and the owner file ──
vault="$MANA_HOME/data/vault"
if [ ! -d "$vault/.git" ]; then
  mkdir -p "$vault"/{00_Core,10_Now,20_Projects,30_Decisions,40_Patterns,50_Knowledge,90_Inbox,Notes,users}
  printf '# %s\n\nWho %s is, what matters to them and how they like to work. Mana fills this in over time.\n' "$name" "${name%% *}" > "$vault/00_Core/profile.md"
  printf '# Now\n\nNothing yet.\n' > "$vault/10_Now/current-state.md"
  printf '.mana/owner.json\n.memory/\n' > "$vault/.gitignore"
  git -C "$vault" init -q -b main
  git -C "$vault" add -A && git -C "$vault" -c user.name=Mana -c user.email=mana@localhost commit -q -m "A new vault"
  log "vault created"
fi
mkdir -p "$vault/.mana" && chmod 700 "$vault/.mana"
node -e '
  const fs = require("fs"); const [file, login, name, tz] = process.argv.slice(1);
  let o = {}; try { o = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  Object.assign(o, { login: login.toLowerCase(), name, timeZone: tz });
  fs.writeFileSync(file, JSON.stringify(o, null, 2) + "\n", { mode: 0o600 });
' "$vault/.mana/owner.json" "$login" "$name" "$tz"

# ── 4. The code: clone, newest release, build ──
if [ ! -d "$MANA_HOME/repo/.git" ]; then
  git clone -q --no-checkout "$repo" "$MANA_HOME/repo" || die "can't clone $repo"
else
  git -C "$MANA_HOME/repo" remote set-url origin "$repo"
fi
git -C "$MANA_HOME/repo" fetch -q --tags --prune origin || die "can't fetch $repo"
tag=$(latest_tag); [ -n "$tag" ] || die "$repo has no release tag (v…)"
if [ "$(current_tag)" != "$tag" ]; then
  log "building $tag (a few minutes)"
  load_env
  build_release "$tag" || die "the build of $tag failed"
  switch_to "$tag"
fi
write_state "{\"current\":\"$tag\",\"previous\":null,\"last\":null}"

# ── 5. Memory search ──
install_qdrant
mkdir -p "$vault/.memory/qdrant" && chmod 700 "$vault/.memory"
if [ ! -d "$vault/.memory/models/Qdrant_multilingual-e5-large-onnx" ]; then
  log "downloading memory search's language model (2.1 GB, once)"
  load_env; node "$MANA_HOME/current/scripts/install/fetch-model.mjs" "$vault" || die "the language model didn't download; rerun the installer to try again"
fi

# ── 6. Services: memory search, the cockpit, and the nightly update with its check-in ──
install_service ai.mana.qdrant
install_service ai.mana.cockpit
install_service ai.mana.update
if [ "${MANA_INSTALL_NO_SERVICES:-}" != 1 ]; then
  load_env; qdrant_up || die "memory search didn't start; its log is $MANA_HOME/state/qdrant.log"
fi
if [ "${MANA_INSTALL_NO_SERVICES:-}" != 1 ]; then
  cockpit_up || die "the cockpit didn't answer on port $port; its log is $MANA_HOME/state/cockpit.log"
  log "Mana $tag runs on http://127.0.0.1:$port"
fi
log "installed. Sign in as $login."
