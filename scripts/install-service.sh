#!/bin/bash
# Install one or more of Mana's background services (launchd .plist files in this repo) on this Mac.
#
#   scripts/install-service.sh dashboard/scripts/ai.mana.gardener.plist [more.plist ...]
#
# The repo's service files name no machine's folders: __MANA_CODE__ stands for Mana's code (MANA_CODE_ROOT,
# else this checkout) and __HOME__ for this user's home. Each file is filled in, checked, copied into
# ~/Library/LaunchAgents and (re)loaded. Safe to rerun after a change.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
code="${MANA_CODE_ROOT:-$repo}"
agents="$HOME/Library/LaunchAgents"
gui="gui/$(id -u)"
[ $# -gt 0 ] || { echo "usage: install-service.sh <file.plist> ..." >&2; exit 2; }
mkdir -p "$agents" "$HOME/Library/Logs"
for f in "$@"; do
  [ -f "$f" ] || f="$repo/$f"
  [ -f "$f" ] || { echo "install-service: no file $1" >&2; exit 1; }
  name="$(basename "$f")" label="$(basename "$f" .plist)"
  sed -e "s|__MANA_CODE__|$code|g" -e "s|__HOME__|$HOME|g" "$f" > "$agents/$name.new"
  plutil -lint -s "$agents/$name.new" || { rm -f "$agents/$name.new"; echo "install-service: $name isn't a valid service file" >&2; exit 1; }
  mv "$agents/$name.new" "$agents/$name"
  launchctl bootout "$gui/$label" 2>/dev/null || true
  launchctl bootstrap "$gui" "$agents/$name"
  echo "install-service: $label installed"
done
