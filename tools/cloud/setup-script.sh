#!/bin/bash
# Setup script for the owner's Claude Code cloud environment. Paste this into the
# environment's "Setup script" box at claude.ai/code (gear next to the
# environment name). It runs once per cached environment, before Claude Code
# starts, and only installs a small loader; the loader fetches the latest
# tools/cloud/session-start.sh from the vault each session, so changing that
# file never needs this script re-pasted.
#
# Also set MANA_GH_TOKEN, MANA_GH_OWNER (the GitHub account holding the
# backups) and MANA_GH_REPO (the repo holding this code; default mana) in the
# environment's variables (see session-start.sh).

mkdir -p ~/.mana ~/.claude

cat > ~/.mana/start.sh <<'EOF'
#!/bin/bash
# Load Mana context: fetch the latest loader from the vault, fall back to the last copy.
if [ -n "${MANA_GH_TOKEN:-}" ] && [ -n "${MANA_GH_OWNER:-}" ] && curl -fsS --max-time 20 \
    -H "Authorization: token $MANA_GH_TOKEN" \
    "https://raw.githubusercontent.com/$MANA_GH_OWNER/${MANA_GH_REPO:-mana}/main/tools/cloud/session-start.sh" \
    -o ~/.mana/session-start.sh.new 2>/dev/null; then
  mv ~/.mana/session-start.sh.new ~/.mana/session-start.sh
fi
if [ -f ~/.mana/session-start.sh ]; then
  exec bash ~/.mana/session-start.sh
fi
echo "Mana: couldn't load. MANA_GH_TOKEN or MANA_GH_OWNER is missing on this cloud environment, or GitHub is unreachable. Tell the owner."
EOF
chmod +x ~/.mana/start.sh

cat > ~/.claude/CLAUDE.md <<'EOF'
# Mana

Before your first reply in this session, run `bash ~/.mana/start.sh` and read all of its output. It is Mana, the owner's shared memory: who they are, how they work, this project's notes and its agent inbox. Follow it the way you'd follow this file. Run it once per session, not again after that.

The product is called Mana. Its older name only appears in paths and tool names; don't use it with the owner.
EOF

exit 0
