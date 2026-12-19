#!/bin/bash
#
# Remote backup of the cockpit SQLite DB to a private GitHub repo.
#
# Dumps the database to a text .sql file (git delta-compresses text well, gives
# readable diffs, and restores engine-version-independently) plus a small
# manifest, then commits and pushes to the backups repo. The .dump runs
# against the live WAL database without blocking the cockpit.
#
# Restore:  sqlite3 restored.db < mana.sql
#
# Driven by launchd agent ai.mana.backup (every 6h). Logs to dashboard/backup.log.
set -euo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin

# Where the DB, the vault and the app data are, as the cockpit finds them (mcp/src/paths.js).
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PATHS_JS="$ROOT/mcp/src/paths.js"
where() { node "$PATHS_JS" "$@"; }
DB=$(where db)
VAULT=$(where vault)
# The backups repo: MANA_BACKUP_REPO, else mana-backups beside the code checkout.
REPO="${MANA_BACKUP_REPO:-$(dirname "$ROOT")/mana-backups}"
TS=$(date -u +%Y-%m-%dT%H:%M:%SZ)

if [ ! -f "$DB" ]; then
  echo "[$TS] FATAL: db not found at $DB" >&2
  exit 1
fi

# Integrity gate: never overwrite a good backup with a corrupt dump.
if ! sqlite3 "$DB" 'PRAGMA integrity_check;' | grep -q '^ok$'; then
  echo "[$TS] FATAL: integrity_check failed, aborting backup" >&2
  exit 1
fi

sqlite3 "$DB" ".dump" > "$REPO/mana.sql"

# Memory. .memory/ is gitignored in the vault, so this is its only off-box copy.
# Canonical: facts/ (one markdown file per captured fact, log.jsonl, chunk
# overrides) and captures/ (the private evidence they point to). The Qdrant
# index and embedding models are NOT backed up: the index is derived from the
# vault and facts/ and comes back with tools/memory/rebuild.mjs.
MEM="$VAULT/.memory"
mkdir -p "$REPO/memory/proposals"
rsync -a --delete "$MEM/facts/" "$REPO/memory/facts/"
rsync -a --delete "$MEM/captures/" "$REPO/memory/captures/"
# The character's memory (gitignored in the vault): episodes, reflections, the
# ledger, self.md and its history, and the companion's records in .companion/.
# Skipped until the cockpit's first start creates the folder.
if [ -d "$VAULT/70_Self" ]; then
  mkdir -p "$REPO/self"
  rsync -a --delete "$VAULT/70_Self/" "$REPO/self/"
fi
# Each office agent's own memory (private, same engine): <staff>/<who>/, in the vault's
# .mana/office/staff, or its old place until the cockpit's start has moved it.
STAFF=$(where --app officeStaff)
if [ -d "$STAFF" ]; then
  mkdir -p "$REPO/office-staff"
  rsync -a --delete "$STAFF/" "$REPO/office-staff/"
fi
# Recall eval: the pinned baseline is the only record of how a replaced engine
# scored, so it can't be regenerated. Nightly results are kept on the Pro only.
mkdir -p "$REPO/memory/eval"
cp "$MEM"/eval/baseline*.json "$MEM/eval/latest.json" "$REPO/memory/eval/" 2>/dev/null || true
cp -R "$(where --app proposals)/." "$REPO/memory/proposals/" 2>/dev/null || true

# Manifest for a human-readable at-a-glance status in the repo.
{
  echo "last_backup_utc: $TS"
  echo "source: $DB"
  echo "db_bytes: $(stat -f%z "$DB")"
  echo "sql_bytes: $(stat -f%z "$REPO/mana.sql")"
  echo "sqlite: $(sqlite3 --version | awk '{print $1}')"
} > "$REPO/MANIFEST.txt"

cd "$REPO"
git add -A
if git diff --cached --quiet; then
  echo "[$TS] no changes, skipping commit"
  exit 0
fi
git commit -q -m "backup $TS"
git push -q
echo "[$TS] pushed backup ($(stat -f%z "$REPO/mana.sql") bytes)"
