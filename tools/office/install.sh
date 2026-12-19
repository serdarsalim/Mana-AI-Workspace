#!/bin/bash
# Install or update the office sync on the laptop. Run it from a terminal
# after changing any of these files: launchd jobs can't reliably read the
# vault mount, so the job runs entirely from these local copies.
#
#   <Mana's code>/tools/office/install.sh
#
# The job reads the cockpit's address from ~/.mana/env (MANA_COCKPIT_URL=...).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$HOME/bin" "$HOME/Library/LaunchAgents"
install -m 755 "$HERE/mana-office-sync" "$HOME/bin/mana-office-sync"
install -m 644 "$HERE/sync-portfolio.mjs" "$HOME/bin/mana-office-sync.mjs"
# Shared with the transcript harvest.
install -m 755 "$HERE/../../dashboard/scripts/run-job.sh" "$HOME/bin/mana-run-job"
"$HERE/../../scripts/install-service.sh" "$HERE/ai.mana.office-sync.plist"
echo "office sync installed; it runs once now (log: ~/Library/Logs/mana-office-sync.log)"
