#!/usr/bin/env bash
#
# Install and start Mana on a freshly prepared macOS server. Run ON the server
# (usually over ssh from the Air) from Mana's checkout on it (code and vault in one
# folder). Idempotent: safe to re-run after a code update.
#
# Assumes the base-server checklist in 50_Knowledge/second-server-bootstrap.md
# (Part A) is done: Homebrew, node, pnpm, git, claude CLI, Tailscale, Remote Login.
#
# Usage (on the server):
#   <checkout>/dashboard/scripts/install-mana-server.sh <owner-login> [https-port]
#   defaults: tailscale serve on 7443 -> localhost:7317
set -euo pipefail

OWNER="${1:?owner login required: the owner Google email}"
TS_PORT="${2:-7443}"
VAULT="$(cd "$(dirname "$0")/../.." && pwd)"
DASH="$VAULT/dashboard"
AGENTS="$HOME/Library/LaunchAgents"
UID_="$(id -u)"

# Homebrew prefix differs by CPU: /usr/local (Intel) vs /opt/homebrew (Apple Silicon).
BREW_PREFIX="$(brew --prefix 2>/dev/null || echo /usr/local)"
export PATH="$BREW_PREFIX/bin:$HOME/.local/bin:/usr/local/bin:$PATH"

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing: $1 (see Part A of the bootstrap doc)" >&2; exit 1; }; }
need node; need pnpm; need git; need claude; need sqlite3
NODE="$(command -v node)"

[ -d "$DASH" ] || { echo "vault not found at $VAULT, rsync it first" >&2; exit 1; }

echo "== node $("$NODE" -v) at $NODE, pnpm $(pnpm -v), claude $(claude --version 2>/dev/null | head -1)"

# ── 1. Dependencies + build (server bundle + client bundle). ──
cd "$DASH" && pnpm install --frozen-lockfile
cd "$DASH/client" && pnpm install --frozen-lockfile
cd "$DASH" && pnpm build
cd "$DASH/client" && pnpm build

# ── 2. Fresh DB, schema applied. Never overwrite an existing one. ──
mkdir -p "$DASH/db/uploads" "$HOME/server/logs"
if [ ! -f "$DASH/db/mana.db" ]; then
  cd "$DASH" && "$NODE" db/init.js
else
  echo "== db exists, leaving it alone (schema is re-applied by the cockpit on boot)"
fi

# ── 3. The memory server finds the vault from where it runs; it only needs its proposals folder. ──
mkdir -p "$VAULT/mcp/proposals"

# ── 4. launchd agents. Node path and owner are substituted, not hardcoded. ──
mkdir -p "$AGENTS"

write_plist() { # label, stdout-log, then program args...
  local label="$1" log="$2"; shift 2
  local args=""
  for a in "$@"; do args="$args    <string>$a</string>\n"; done
  printf '%b' "<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
$args  </array>
  <key>WorkingDirectory</key><string>$DASH</string>
  <key>StandardOutPath</key><string>$log</string>
  <key>StandardErrorPath</key><string>$log</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$BREW_PREFIX/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key><string>$HOME</string>
    <key>SHELL</key><string>/bin/zsh</string>
    <key>MANA_VAULT_ROOT</key><string>$VAULT</string>
    <key>MANA_OWNER_LOGIN</key><string>$OWNER</string>
    <key>MANA_DASHBOARD_HOST</key><string>0.0.0.0</string>
  </dict>
__TAIL__
</dict>
</plist>
"
}

# cockpit: always on
write_plist ai.mana.cockpit "$DASH/cockpit.log" "$NODE" "$DASH/dist/server.mjs" \
  | sed 's|__TAIL__|  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><true/>|' \
  | sed 's|\\n|\n|g' > "$AGENTS/ai.mana.cockpit.plist"

# nightly distill 23:00
write_plist ai.mana.distillation "$DASH/distillation.log" "$NODE" "$DASH/dist/scripts/distill.mjs" \
  | sed 's|__TAIL__|  <key>RunAtLoad</key><false/>\n  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>23</integer><key>Minute</key><integer>0</integer></dict>|' \
  | sed 's|\\n|\n|g' > "$AGENTS/ai.mana.distillation.plist"

# weekly gardener, Sunday 22:00
write_plist ai.mana.gardener "$DASH/gardener.log" "$NODE" "$DASH/dist/scripts/gardener.mjs" \
  | sed 's|__TAIL__|  <key>RunAtLoad</key><false/>\n  <key>StartCalendarInterval</key><dict><key>Weekday</key><integer>0</integer><key>Hour</key><integer>22</integer><key>Minute</key><integer>0</integer></dict>|' \
  | sed 's|\\n|\n|g' > "$AGENTS/ai.mana.gardener.plist"

# keep-awake (same as the Pro's ai.slm.caffeinate)
cat > "$AGENTS/ai.slm.caffeinate.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>ai.slm.caffeinate</string>
  <key>ProgramArguments</key>
  <array><string>/usr/bin/caffeinate</string><string>-s</string><string>-d</string><string>-i</string><string>-m</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/server/logs/caffeinate.log</string>
  <key>StandardErrorPath</key><string>$HOME/server/logs/caffeinate.log</string>
</dict>
</plist>
EOF

for p in ai.slm.caffeinate ai.mana.cockpit ai.mana.distillation ai.mana.gardener; do
  plutil -lint -s "$AGENTS/$p.plist"
  launchctl bootout "gui/$UID_/$p" 2>/dev/null || true
  launchctl bootstrap "gui/$UID_" "$AGENTS/$p.plist"
done
launchctl kickstart -k "gui/$UID_/ai.mana.cockpit"

# ── 5. Tailnet-only HTTPS in front of the cockpit. Not Funnel. ──
TS=/Applications/Tailscale.app/Contents/MacOS/Tailscale
if [ -x "$TS" ]; then
  "$TS" serve --bg --https="$TS_PORT" "http://localhost:7317" >/dev/null
  HOST="$("$TS" status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')"
  echo "== cockpit: https://$HOST:$TS_PORT/"
else
  echo "== Tailscale.app not found, skipping serve. Cockpit is on http://<tailnet-ip>:7317"
fi

# ── 6. Smoke test. ──
sleep 2
if curl -fsS -m 5 http://127.0.0.1:7317/ >/dev/null; then
  echo "== cockpit answering on :7317"
else
  echo "== cockpit NOT answering, check $DASH/cockpit.log" >&2
  tail -20 "$DASH/cockpit.log" >&2 || true
  exit 1
fi

echo
echo "done. Remaining manual step: run 'claude' once in a Terminal ON THIS MACHINE and log in,"
echo "so the cockpit's 'claude -p' brain has a session. Then open the cockpit URL from a tailnet device."
