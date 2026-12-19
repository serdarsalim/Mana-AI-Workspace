#!/bin/sh
set -eu
# Run on the server, never over a network mount.
# Codex's official CLI owns subscription authentication; no token copying.
if ! command -v codex >/dev/null 2>&1; then
  npm install -g @openai/codex@0.160.0
fi
# One-folder layout by default: the vault is the code root, two levels up.
VAULT="${MANA_VAULT_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
mkdir -p "$VAULT/.memory/qdrant"
chmod 700 "$VAULT/.memory"
IMAGE='qdrant/qdrant@sha256:f1c7272cdac52b38c1a0e89313922d940ba50afd90d593a1605dbbc214e66ffb'
if docker container inspect mana-memory-qdrant >/dev/null 2>&1; then
  docker start mana-memory-qdrant >/dev/null
else
  docker run -d --name mana-memory-qdrant --restart unless-stopped -p 127.0.0.1:6333:6333 -v "$VAULT/.memory/qdrant:/qdrant/storage" "$IMAGE"
fi
