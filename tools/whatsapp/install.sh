#!/bin/bash
# Install or reload the WhatsApp watcher (launchd ai.mana.whatsapp) on this machine. On the Pro the repo
# is on local disk, so the job runs watcher.mjs straight from it: nothing is copied, and rerunning this
# (or `launchctl kickstart -k gui/$(id -u)/ai.mana.whatsapp`) restarts the watcher on the current code.
#
#   tools/whatsapp/install.sh              write the plist, make ~/.mana/whatsapp, (re)load the job
#   tools/whatsapp/install.sh --no-load    the same without loading: files only
#   tools/whatsapp/install.sh --repo DIR   run the watcher from DIR/tools/whatsapp (default: this checkout)
#   tools/whatsapp/install.sh --account mana --phone +6512345678
#                                          Mana's own WhatsApp account, a second job (ai.mana.whatsapp-mana) with its
#                                          own folder (~/.mana/whatsapp-mana) and port (8847), beside the owner's
#
# It never overwrites an existing env or groups.json; it starts them from env.example and
# groups.example.json when they're missing.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
LOAD=1
ACCOUNT=owner
PHONE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --no-load) LOAD=0 ;;
    --repo) [ -n "${2:-}" ] || { echo "install.sh: --repo needs a folder" >&2; exit 2; }; REPO="$(cd "$2" && pwd)"; shift ;;
    --account) [ "${2:-}" = mana ] || [ "${2:-}" = owner ] || { echo "install.sh: --account is owner or mana" >&2; exit 2; }; ACCOUNT="$2"; shift ;;
    --phone) [[ "${2:-}" =~ ^\+[0-9]{6,15}$ ]] || { echo "install.sh: --phone needs a number like +6512345678" >&2; exit 2; }; PHONE="$2"; shift ;;
    *) echo "usage: install.sh [--no-load] [--repo DIR] [--account mana --phone +NUMBER]" >&2; exit 2 ;;
  esac
  shift
done
WATCHER="$REPO/tools/whatsapp/watcher.mjs"
[ -f "$WATCHER" ] || { echo "install.sh: no watcher at $WATCHER" >&2; exit 1; }
case "$REPO$HOME" in *"#"*|*"&"*) echo "install.sh: the paths can't hold # or &" >&2; exit 1 ;; esac

WA="$HOME/.mana/whatsapp"
LABEL=ai.mana.whatsapp
LOG=mana-whatsapp
PORT=8846
if [ "$ACCOUNT" = mana ]; then
  [ -f "$WA/env" ] || { echo "install.sh: set up the owner's watcher first: Mana's account shares its $WA/env" >&2; exit 1; }
  WA="$WA-mana"; LABEL="$LABEL-mana"; LOG="$LOG-mana"; PORT=8847
  [ -n "$PHONE" ] || [ -f "$WA/env" ] || { echo "install.sh: give Mana's number, --phone +NUMBER" >&2; exit 2; }
fi
mkdir -p "$WA/profile" "$WA/work" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
chmod 700 "$WA" "$WA/profile" "$WA/work"
if [ "$ACCOUNT" = mana ]; then
  # Its chats find themselves, and the settings it doesn't have come from the owner's env file. WA_PHONE tells the
  # owner's watcher which messages are Mana's.
  [ -f "$WA/groups.json" ] || printf '{\n  "groups": []\n}\n' > "$WA/groups.json"
  if [ -n "$PHONE" ]; then
    touch "$WA/env"
    { grep -v '^WA_PHONE=' "$WA/env" || true; echo "WA_PHONE=$PHONE"; } > "$WA/env.tmp"
    mv "$WA/env.tmp" "$WA/env"
  fi
elif [ ! -f "$WA/env" ]; then
  install -m 600 "$HERE/env.example" "$WA/env"
  echo "wrote $WA/env: fill in TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID"
fi
if [ ! -f "$WA/groups.json" ]; then
  install -m 600 "$HERE/groups.example.json" "$WA/groups.json"
  echo "wrote $WA/groups.json from groups.example.json"
fi
chmod 600 "$WA/env" "$WA/groups.json"
[ "$ACCOUNT" = mana ] || [ -f "$WA/google-service-account.json" ] || echo "note: no $WA/google-service-account.json yet; triages fail (and wait) until the key is there"

# The plist names a node binary: the Pro has /usr/local/bin's, the laptop Homebrew's. An SSH shell may have
# neither on its PATH, so look in both places.
NODE="$(command -v node || true)"
for n in /usr/local/bin/node /opt/homebrew/bin/node; do [ -z "$NODE" ] && [ -x "$n" ] && NODE="$n"; done
[ -n "$NODE" ] || { echo "install.sh: no node on this machine (PATH, /usr/local/bin, /opt/homebrew/bin)" >&2; exit 1; }

PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
sed -e "s#__NODE__#$NODE#g" -e "s#__REPO__#$REPO#g" -e "s#__HOME__#$HOME#g" \
  -e "s#__LABEL__#$LABEL#g" -e "s#__LOG__#$LOG#g" -e "s#__ACCOUNT__#$ACCOUNT#g" "$HERE/ai.mana.whatsapp.plist" > "$PLIST"
chmod 644 "$PLIST"
plutil -lint "$PLIST" >/dev/null
if [ "$LOAD" = 0 ]; then echo "wrote $PLIST (not loaded); it runs $NODE $WATCHER"; exit 0; fi

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
# bootout finishes asynchronously: a bootstrap right after it can fail with an I/O error, so try a few times.
for i in 1 2 3 4 5; do
  launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null && break
  [ "$i" = 5 ] && { echo "could not load the watcher; run: launchctl bootstrap gui/$(id -u) $PLIST" >&2; exit 1; }
  sleep 1
done
echo "WhatsApp watcher loaded: $NODE $WATCHER"
echo "status: curl -s http://127.0.0.1:$PORT/status   log: ~/Library/Logs/$LOG.log"
