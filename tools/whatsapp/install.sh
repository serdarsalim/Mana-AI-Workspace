#!/bin/bash
# Install or reload the WhatsApp watcher (launchd ai.mana.whatsapp) on this machine. On the Pro the repo
# is on local disk, so the job runs watcher.mjs straight from it: nothing is copied, and rerunning this
# (or `launchctl kickstart -k gui/$(id -u)/ai.mana.whatsapp`) restarts the watcher on the current code.
#
#   tools/whatsapp/install.sh              write the plist, make ~/.mana/whatsapp, (re)load the job
#   tools/whatsapp/install.sh --no-load    the same without loading: files only
#   tools/whatsapp/install.sh --repo DIR   run the watcher from DIR/tools/whatsapp (default: this checkout)
#
# It never overwrites an existing env or groups.json; it starts them from env.example and
# groups.example.json when they're missing.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
LOAD=1
while [ $# -gt 0 ]; do
  case "$1" in
    --no-load) LOAD=0 ;;
    --repo) [ -n "${2:-}" ] || { echo "install.sh: --repo needs a folder" >&2; exit 2; }; REPO="$(cd "$2" && pwd)"; shift ;;
    *) echo "usage: install.sh [--no-load] [--repo DIR]" >&2; exit 2 ;;
  esac
  shift
done
WATCHER="$REPO/tools/whatsapp/watcher.mjs"
[ -f "$WATCHER" ] || { echo "install.sh: no watcher at $WATCHER" >&2; exit 1; }
case "$REPO$HOME" in *"#"*|*"&"*) echo "install.sh: the paths can't hold # or &" >&2; exit 1 ;; esac

WA="$HOME/.mana/whatsapp"
mkdir -p "$WA/profile" "$WA/work" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
chmod 700 "$WA" "$WA/profile" "$WA/work"
if [ ! -f "$WA/env" ]; then
  install -m 600 "$HERE/env.example" "$WA/env"
  echo "wrote $WA/env: fill in TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID"
fi
if [ ! -f "$WA/groups.json" ]; then
  install -m 600 "$HERE/groups.example.json" "$WA/groups.json"
  echo "wrote $WA/groups.json from groups.example.json"
fi
chmod 600 "$WA/env" "$WA/groups.json"
[ -f "$WA/google-service-account.json" ] || echo "note: no $WA/google-service-account.json yet; triages fail (and wait) until the key is there"

# The plist names a node binary: the Pro has /usr/local/bin's, the laptop Homebrew's. An SSH shell may have
# neither on its PATH, so look in both places.
NODE="$(command -v node || true)"
for n in /usr/local/bin/node /opt/homebrew/bin/node; do [ -z "$NODE" ] && [ -x "$n" ] && NODE="$n"; done
[ -n "$NODE" ] || { echo "install.sh: no node on this machine (PATH, /usr/local/bin, /opt/homebrew/bin)" >&2; exit 1; }

PLIST="$HOME/Library/LaunchAgents/ai.mana.whatsapp.plist"
sed -e "s#__NODE__#$NODE#g" -e "s#__REPO__#$REPO#g" -e "s#__HOME__#$HOME#g" "$HERE/ai.mana.whatsapp.plist" > "$PLIST"
chmod 644 "$PLIST"
plutil -lint "$PLIST" >/dev/null
if [ "$LOAD" = 0 ]; then echo "wrote $PLIST (not loaded); it runs $NODE $WATCHER"; exit 0; fi

launchctl bootout "gui/$(id -u)/ai.mana.whatsapp" 2>/dev/null || true
# bootout finishes asynchronously: a bootstrap right after it can fail with an I/O error, so try a few times.
for i in 1 2 3 4 5; do
  launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null && break
  [ "$i" = 5 ] && { echo "could not load the watcher; run: launchctl bootstrap gui/$(id -u) $PLIST" >&2; exit 1; }
  sleep 1
done
echo "WhatsApp watcher loaded: $NODE $WATCHER"
echo "status: curl -s http://127.0.0.1:8846/status   log: ~/Library/Logs/mana-whatsapp.log"
