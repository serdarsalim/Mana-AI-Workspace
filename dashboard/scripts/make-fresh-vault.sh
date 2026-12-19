#!/usr/bin/env bash
#
# Build a FRESH Mana vault (code + governance docs + blank memory) from this repo.
#
# Use case: a second server that the owner manages but that must not carry the
# owner's personal memory. Copies the app (dashboard/, mcp/, tools/), the agent-system
# docs (protocols, personas), and the system/design knowledge docs. Everything
# that is the owner's life (profile, observations, decisions, patterns, projects,
# notes, residents, proposals, DB, logs, transcripts, model binaries) is left
# out and replaced with blank placeholders the cockpit expects to exist.
#
# Usage:
#   dashboard/scripts/make-fresh-vault.sh <target-dir> <owner-login>
#   e.g. dashboard/scripts/make-fresh-vault.sh /tmp/mana-fresh owner@example.com
#
# Run from the Air against the NFS mount, or on the Pro. Read-only on the source.
set -euo pipefail

SRC="$(cd "$(dirname "$0")/../.." && pwd)"
DEST="${1:?target dir required}"
OWNER="${2:?owner login required: the owner Google email}"

if [ -e "$DEST" ] && [ -n "$(ls -A "$DEST" 2>/dev/null)" ]; then
  echo "refusing: $DEST exists and is not empty" >&2
  exit 1
fi
mkdir -p "$DEST"

echo "source: $SRC"
echo "target: $DEST"

# ── 1. Code. Never node_modules, dist, DBs, logs, secrets, or model binaries. ──
rsync -a \
  --exclude node_modules --exclude dist --exclude '*.log' \
  --exclude 'db/*.db*' --exclude 'db/uploads' --exclude '.openai-auth.json' \
  --exclude 'public/twemoji' --exclude 'companion' \
  "$SRC/dashboard/" "$DEST/dashboard/"

rsync -a --exclude node_modules --exclude proposals \
  "$SRC/mcp/" "$DEST/mcp/"
mkdir -p "$DEST/mcp/proposals" "$DEST/mcp/config"

# tools/: code only. Whisper/Piper/Kokoro model files are gitignored and huge;
# the installer fetches them on the new box if voice is wanted.
rsync -a \
  --exclude node_modules --exclude 'models' --exclude 'voices' \
  --exclude '*.onnx' --exclude '*.bin' --exclude 'dispatch-state.json' \
  --exclude 'assets' --exclude '.archived' \
  "$SRC/tools/" "$DEST/tools/"

# ── 2. Repo-level docs and config. ──
cp "$SRC/AGENTS.md" "$SRC/README.md" "$SRC/CLAUDE.md" "$SRC/.gitignore" "$DEST/"

# ── 3. Agent system: protocols + personas. Not owner-specific by design. ──
mkdir -p "$DEST/60_Agent-System"
for f in agent-rules coding-skills consent-boundaries goals-advisor house mana \
         mcp-usage memory-protocol memory-taxonomy reflection-protocol review-rhythm \
         bootstrap-prompt blank-template-plan; do
  [ -f "$SRC/60_Agent-System/$f.md" ] && cp "$SRC/60_Agent-System/$f.md" "$DEST/60_Agent-System/"
done

# ── 4. Knowledge: system/design docs only. No life-domain notes, no assessments. ──
mkdir -p "$DEST/50_Knowledge"
for f in mana-design mana-multi-user mana-distribution-spec design-language \
         engineering-principles concepts documentation-map life-domains \
         finance-tool-spec circle-tool-spec; do
  [ -f "$SRC/50_Knowledge/$f.md" ] && cp "$SRC/50_Knowledge/$f.md" "$DEST/50_Knowledge/"
done

# ── 5. Blank memory. These exact paths are read by the cockpit and MCP server. ──
mkdir -p "$DEST"/{00_Core,10_Now,20_Projects,30_Decisions,40_Patterns,90_Inbox,Notes,users,proposed}
TODAY="$(date +%Y-%m-%d)"

cat > "$DEST/00_Core/profile.md" <<EOF
# Profile

Curated profile for the owner of this Mana. Organized by stable theme, not by date.
Fresh install on $TODAY. Nothing here yet; the nightly distill and explicit
"remember this" requests fill it in.

## Identity & background

## Work & ventures

## Values & drives

## Communication style

## Working preferences

## Reference — accounts & infra

- Owner login (Tailscale identity): $OWNER
EOF

cat > "$DEST/10_Now/current-state.md" <<EOF
# Current state

Architecture snapshot for any agent picking up this Mana cold. Update when shape changes.

This is a fresh, isolated Mana install ($TODAY). Same code as the main instance,
blank memory, its own SQLite DB, its own vault. See \`50_Knowledge/mana-design.md\`
for what Mana is and \`60_Agent-System/memory-protocol.md\` for how memory is written.

## Current objective

Not set yet.
EOF

cat > "$DEST/10_Now/open-loops.md" <<'EOF'
# Open loops

None yet.
EOF

cat > "$DEST/20_Projects/Mana.md" <<EOF
# Mana (this instance)

Fresh, isolated Mana. Installed $TODAY.

Workdir: $DEST

## What it is

Same codebase as the main Mana (cockpit + MCP server + tools). Separate vault,
separate DB, separate memory. Managed from the operator MacBook over Tailscale.

## Thesis

See \`50_Knowledge/mana-design.md\`.
EOF

cat > "$DEST/30_Decisions/decision-log.md" <<EOF
# Decision log

Append-only. Newest at the bottom. Format: date, decision, rationale.

## $TODAY
- Fresh Mana install with a blank profile. Rationale: isolate this instance from the owner's main vault while keeping the same code.
EOF

cat > "$DEST/40_Patterns/preferences.md" <<'EOF'
# Preferences

Observed working preferences of the owner. Empty on a fresh install.
EOF
cat > "$DEST/40_Patterns/_retired.md" <<'EOF'
# Retired patterns

Patterns that no longer hold. Empty on a fresh install.
EOF

cat > "$DEST/50_Knowledge/references.md" <<'EOF'
# References

External resources worth keeping a pointer to. Empty on a fresh install.
EOF

cat > "$DEST/90_Inbox/raw-captures.md" <<'EOF'
# Raw captures

Unsorted captures land here first. Empty on a fresh install.
EOF

touch "$DEST/Notes/.keep" "$DEST/users/.keep" "$DEST/proposed/.keep" "$DEST/mcp/proposals/.keep"

# ── 6. Sanity: nothing personal leaked. ──
if grep -rIl --exclude-dir=node_modules --exclude-dir=dashboard --exclude-dir=mcp --exclude-dir=tools \
     -E 'Koyunculu|Domurcuk|Hilda' "$DEST" >/dev/null 2>&1; then
  echo "WARNING: personal markers found in the fresh vault docs, review before shipping:" >&2
  grep -rIl --exclude-dir=node_modules --exclude-dir=dashboard --exclude-dir=mcp --exclude-dir=tools \
     -E 'Koyunculu|Domurcuk|Hilda' "$DEST" >&2
fi

# ── 8. Own git history. ──
( cd "$DEST" && git init -q -b main && git add -A && git -c user.name='Mana' -c user.email="$OWNER" commit -q -m "Fresh Mana vault ($TODAY)" )

echo
echo "fresh vault ready at $DEST"
du -sh "$DEST" | awk '{print "size: " $1}'
echo "next: rsync it to the new server, then run dashboard/scripts/install-mana-server.sh there"
