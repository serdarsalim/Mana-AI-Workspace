#!/usr/bin/env sh
# Build the cockpit server bundle, then restart it — with the restart DETACHED.
#
# WHY THE DETACH MATTERS (do not "simplify" this back to `&& launchctl kickstart -k`):
# An in-chat agent deploys by running this from its Bash tool. `kickstart -k`
# SIGTERMs the cockpit — which is the parent of the agent's own Bash call. If the
# kill lands while the tool call is still in flight, the call never returns; the
# warm/resumable session (perf commit 5c53b40) then resumes that incomplete call
# on the next boot and re-runs the deploy. Kill -> resume -> kill = a restart loop
# (we hit ~236 restarts once). Detaching fixes it: pnpm build finishes, this script
# returns 0 immediately, the agent's turn completes and its session closes cleanly,
# and only THEN (after a short delay, from a nohup'd process that the kickstart
# can't kill) does the cockpit restart. Nothing is left mid-call to resume into.
set -e
export PATH=/usr/local/bin:$PATH
cd "$(dirname "$0")"

pnpm build

# Detached + delayed restart: nohup survives SIGHUP when this shell/ssh closes,
# the 3s delay lets the agent's response finish streaming and the session close,
# and backgrounding returns control to the caller right away.
nohup sh -c 'sleep 3; launchctl kickstart -k "gui/$(id -u)/ai.mana.cockpit"' >/dev/null 2>&1 &

echo "build OK — cockpit restart scheduled (detached, ~3s)"
