#!/bin/bash
# Nightly vault backup. Commits the memory folders and pushes the repo to
# GitHub, so the markdown memory never lives only on this disk.
#
# Only memory paths are staged. Code is left to the agent working on it:
# auto-committing half-finished code would bake broken states into history.
# The push still carries any code commits that were made but never pushed.
set -euo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin

# The vault, as the cockpit finds it (mcp/src/paths.js).
VAULT=$(node "$(cd "$(dirname "$0")/../.." && pwd)/mcp/src/paths.js" vault)
TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)
MEMORY_PATHS=(00_Core 10_Now 20_Projects 30_Decisions 40_Patterns 50_Knowledge 60_Agent-System 90_Inbox Notes proposed users)

cd "$VAULT"
GIT_DIR=$(git rev-parse --git-dir)

# An agent mid-commit, merge or rebase owns the index right now. Try again tomorrow.
for marker in index.lock MERGE_HEAD rebase-merge rebase-apply; do
  if [ -e "$GIT_DIR/$marker" ]; then
    echo "[$TS] SKIP: $marker present, git is busy"
    exit 0
  fi
done

git add -A -- "${MEMORY_PATHS[@]}"
if ! git diff --cached --quiet; then
  git commit -q -m "chore(vault): nightly memory snapshot $TS"
  echo "[$TS] committed memory snapshot"
fi

if [ -z "$(git log --oneline @{u}..HEAD)" ]; then
  echo "[$TS] nothing to push"
  exit 0
fi

if ! GIT_TERMINAL_PROMPT=0 git push -q; then
  echo "[$TS] FATAL: push failed, vault is only on this disk" >&2
  exit 1
fi
echo "[$TS] pushed vault"
