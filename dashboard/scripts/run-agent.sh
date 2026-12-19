#!/bin/bash
# Run one scheduled Mana agent: a single headless `claude -p` with a fixed
# prompt file, the Mana MCP server and an explicit tool allowlist.
#
#   run-agent.sh <name> <prompt-file> [allowed-tools]
#
#   <name>          slug, e.g. morning-brief. Used for the log, the lock, the
#                   optional context script dashboard/agents/<name>.context.sh
#                   and the tool list dashboard/agents/<name>.tools
#   <prompt-file>   the instructions, e.g. dashboard/agents/morning-brief.md
#   [allowed-tools] comma-separated MCP tools, used only when the agent has no
#                   <name>.tools file. The file wins because it ships with the
#                   prompt: a plist is copied into LaunchAgents once and never
#                   updated by a ship, so a tool renamed in the repo would
#                   otherwise break the agent until someone reinstalls it.
#
# Safety: the inner claude gets NO built-in tools (--tools ""), so no Bash,
# Read, Edit or Write, and only the MCP tools named above (--permission-mode
# dontAsk denies anything else). Whatever it needs from disk is gathered by
# the context script and pasted into the prompt.
#
# Env knobs (set them in the agent's plist):
#   MANA_AGENT_MODEL     default claude-haiku-5-5 (shares the owner's subscription)
#   MANA_AGENT_TITLE     human name for failure cards, default <name>
#   MANA_AGENT_TIMEOUT   seconds, default 300
#   MANA_AGENT_MAX_TURNS default 12
#   MANA_AGENT_EXPECT    regex the final reply must match, else it counts as
#                        a failure (e.g. the agent never posted its card)
#   AGENT_HOUR, AGENT_TZ the wall-clock hour the agent belongs to, see below;
#                        AGENT_TZ defaults to the owner file's timeZone
#
# Schedule vs DST: launchd fires in the server's zone (Europe, with DST) but
# the agent belongs to the owner's (AGENT_TZ, else the owner file's zone). The plist fires at BOTH server
# hours that can map to AGENT_HOUR. With AGENT_HOUR set, a run
# at AGENT_HOUR-1 (summer's early firing) is skipped, and a run at
# AGENT_HOUR+1 is skipped when the AGENT_HOUR run already succeeded today
# (winter's late firing). Any other hour, e.g. a manual kickstart, runs.
#
# Every run appends ONE line to dashboard/agents.log. A failed run also posts
# an "agent-run-failed" card to the cockpit, so failures are never silent.
# The full output of the last run is kept in ~/.cache/mana-agents/<name>/.
#
# Token rule: the OAuth token comes from ~/.config/mana/claude.env and only
# lives in this process's env. Never echo it, log it, or copy that file.
set -uo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin

NAME="${1:?usage: run-agent.sh <name> <prompt-file> [allowed-tools]}"
PROMPT_FILE="${2:?usage: run-agent.sh <name> <prompt-file> [allowed-tools]}"
TOOLS="${3:-}"

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
AGENTS_DIR="$ROOT/dashboard/agents"
# One tool per line, # comments allowed.
if [ -f "$AGENTS_DIR/$NAME.tools" ]; then
  TOOLS=$(grep -v '^[[:space:]]*#' "$AGENTS_DIR/$NAME.tools" | tr -s '[:space:],' '\n' | grep -v '^$' | paste -sd, -)
fi
LOG="$ROOT/dashboard/agents.log"
# The owner's zone: AGENT_TZ, else the owner file (mcp/src/owner.js), else UTC.
OWNER_TZ="${AGENT_TZ:-$(node --input-type=module -e "import(process.argv[1]).then((m) => process.stdout.write(m.OWNER.timeZone))" "$ROOT/mcp/src/owner.js" 2>/dev/null)}"
OWNER_TZ="${OWNER_TZ:-UTC}"
ENV_FILE="$HOME/.config/mana/claude.env"
STATE="$HOME/.cache/mana-agents/$NAME"
COCKPIT="${MANA_COCKPIT_URL:-http://127.0.0.1:7317}"
MODEL="${MANA_AGENT_MODEL:-claude-haiku-5-5}"
TITLE="${MANA_AGENT_TITLE:-$NAME}"
TIMEOUT="${MANA_AGENT_TIMEOUT:-300}"
MAX_TURNS="${MANA_AGENT_MAX_TURNS:-12}"
EXPECT="${MANA_AGENT_EXPECT:-}"

mkdir -p "$STATE"
START=$(date +%s)

log() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $NAME $*" >> "$LOG"; }

redact() {
  local s="$1"
  if [ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]; then s="${s//$CLAUDE_CODE_OAUTH_TOKEN/[redacted]}"; fi
  printf '%s' "$s" | sed -E 's/sk-ant-[A-Za-z0-9_-]+/[redacted]/g' | tr '\n' ' ' | cut -c1-300
}

# Post the failure card straight to the cockpit (no MCP needed), then log.
fail() {
  local reason
  reason=$(redact "$1")
  log "FAIL $(( $(date +%s) - START ))s | $reason"
  local payload
  payload=$(TITLE="$TITLE" REASON="$reason" NAME="$NAME" OWNER_TZ="$OWNER_TZ" node -e '
    const day = new Date().toLocaleDateString("en-CA", { timeZone: process.env.OWNER_TZ });
    const name = process.env.NAME;
    process.stdout.write(JSON.stringify({
      title: `${process.env.TITLE} failed, so its card is missing.`,
      action: { type: "agent", to: "mana", brief: `Scheduled agent ${name} (${process.env.TITLE}) failed: ${process.env.REASON}\nLog: dashboard/agents.log. Output of the last run: ~/.cache/mana-agents/${name}/. Prompt: dashboard/agents/${name}.md. Runner: dashboard/scripts/run-agent.sh.` },
      kind: "agent-run-failed", source: name,
      dedupKey: `agent-run-failed:${name}:${day}`,
    }));')
  if ! curl -s -m 10 -o /dev/null -f -X POST -H 'content-type: application/json' \
      --data "$payload" "$COCKPIT/api/notifications"; then
    log "FAIL could not post the failure card, cockpit unreachable at $COCKPIT"
  fi
  exit 1
}

# ── schedule gate (see header) ──────────────────────────────────────────────
STAMP="$STATE/last-scheduled-success"
TODAY=""
if [ -n "${AGENT_HOUR:-}" ]; then
  TZ_NAME="$OWNER_TZ"
  H=$((10#$(TZ="$TZ_NAME" date +%H)))
  TODAY=$(TZ="$TZ_NAME" date +%F)
  if [ "$H" -eq $((AGENT_HOUR - 1)) ]; then
    log "SKIP early DST firing ($H:00 $TZ_NAME, runs at $AGENT_HOUR:00)"; exit 0
  fi
  if [ "$H" -eq $((AGENT_HOUR + 1)) ] && [ "$(cat "$STAMP" 2>/dev/null)" = "$TODAY" ]; then
    log "SKIP late DST firing, already ran today"; exit 0
  fi
  [ "$H" -eq "$AGENT_HOUR" ] || TODAY=""   # only the on-time run writes the stamp
fi

# One run per agent at a time.
if ! mkdir "$STATE/lock" 2>/dev/null; then
  log "SKIP previous run still holds $STATE/lock"; exit 0
fi
trap 'rmdir "$STATE/lock" 2>/dev/null' EXIT

[ -r "$PROMPT_FILE" ] || fail "prompt file not found: $PROMPT_FILE"
[ -r "$ENV_FILE" ] || fail "token file $ENV_FILE missing, headless claude is not logged in"
set -a; . "$ENV_FILE"; set +a

# ── assemble the prompt: instructions + runner-gathered context ─────────────
PROMPT="$STATE/prompt.md"
{
  cat "$PROMPT_FILE"
  printf '\n\n## Context gathered by the runner\n\n'
  if [ -x "$AGENTS_DIR/$NAME.context.sh" ]; then
    "$AGENTS_DIR/$NAME.context.sh" 2>&1 || echo "(context script exited non-zero)"
  else
    echo "Now: $(TZ="$OWNER_TZ" date '+%a %F %H:%M') $OWNER_TZ"
  fi
} > "$PROMPT"

# Mana's two connections for this run, from this checkout: memory as "mana", the cockpit apps as
# "mana-cockpit" (the .tools files name their tools so). Settings like MANA_DATA_ROOT pass through.
node -e '
  const [root, port] = process.argv.slice(1);
  const server = (surface) => ({ command: process.execPath, args: [`${root}/mcp/src/server.js`],
    env: { MANA_COCKPIT_URL: `http://127.0.0.1:${port}`, ...(surface ? { MANA_MCP_SURFACE: surface } : {}) } });
  process.stdout.write(JSON.stringify({ mcpServers: { mana: server(), "mana-cockpit": server("cockpit") } }));
' "$ROOT" "${MANA_DASHBOARD_PORT:-7317}" > "$STATE/mcp.json"

# ── run (perl alarm = timeout; macOS ships no coreutils timeout) ────────────
cd "$STATE"
perl -e 'alarm shift; exec @ARGV or die "exec: $!"' "$TIMEOUT" \
  claude -p --model "$MODEL" --output-format json --no-session-persistence \
    --strict-mcp-config --mcp-config "$STATE/mcp.json" \
    --tools "" --allowedTools "$TOOLS" --permission-mode dontAsk \
    --max-turns "$MAX_TURNS" \
  < "$PROMPT" > "$STATE/last.json" 2> "$STATE/last.err"
RC=$?

[ "$RC" -eq 142 ] && fail "timed out after ${TIMEOUT}s"

# Pull status out of claude's JSON result. Tab-separated: ok, turns, cost, text.
PARSED=$(node -e '
  let j; try { j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); }
  catch { console.log("parse\t0\t0\t"); process.exit(0); }
  const text = String(j.result ?? j.subtype ?? "").replace(/\s+/g, " ").trim();
  const ok = !j.is_error && j.subtype === "success";
  console.log([ok ? "ok" : "error", j.num_turns ?? 0, (j.total_cost_usd ?? 0).toFixed(3), text].join("\t"));
' "$STATE/last.json")
IFS=$'\t' read -r STATUS TURNS COST TEXT <<< "$PARSED"

if [ "$STATUS" = "parse" ]; then
  fail "claude exited $RC without a result: $(tail -n 3 "$STATE/last.err")"
fi
[ "$STATUS" = "ok" ] || fail "claude reported an error (exit $RC): $TEXT"
if [ -n "$EXPECT" ] && ! printf '%s' "$TEXT" | grep -Eq "$EXPECT"; then
  fail "finished without the expected result: $TEXT"
fi

[ -n "$TODAY" ] && echo "$TODAY" > "$STAMP"
log "OK $(( $(date +%s) - START ))s turns=$TURNS \$$COST model=$MODEL | $(redact "$TEXT" | cut -c1-160)"
