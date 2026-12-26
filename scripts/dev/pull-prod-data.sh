#!/usr/bin/env bash
# Pull a copy of production data into the dev sandbox, then scrub its secrets.
#
#   scripts/dev/pull-prod-data.sh
#
# Read-only on production. Over ssh it only reads files, plus one online
# SQLite backup written to a temp file in the server's /tmp, streamed back and
# removed in the same session. Safe to rerun: the sandbox ends up a fresh
# mirror of production every time (anything dev changed in it is replaced).
#
# What comes over (scripts/dev/pull-filter.rules has the exact list): the
# vault's markdown folders, 70_Self, the memory store minus model and Qdrant,
# the vault's app data (the floor plan and canvas pages in apps/; the office's
# settings, shift logs and agent memory and the bus dispatcher's state in
# .mana/), the SQLite DB and the uploads, the owner file without its cockpit
# token, and the WhatsApp watcher's chats, drafts and logs (never its env
# file, Chrome profile, approval offset or voice audio). No code folder: dev
# only ever runs this checkout's code, tools included.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"

data="$MANA_DEV_DATA"
prod="$MANA_PROD_HOST"
root="$MANA_PROD_ROOT"
[ -n "$prod" ] && [ -n "$root" ] || { echo "pull: set MANA_PROD_HOST and MANA_PROD_ROOT (extensions/dev-env/env.sh)" >&2; exit 1; }
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=15)

die() { echo "pull: $*" >&2; exit 1; }

# The sandbox must be a plain local folder outside this checkout and off the
# production mount, because the vault sync deletes whatever isn't on prod.
case "$data" in
  ""|/|/Volumes/*|/Users/slm/server*) die "refusing sandbox $data" ;;
esac
case "$data/" in "$MANA_DEV_REPO/"*) die "sandbox $data is inside the checkout" ;; esac
case "$MANA_DEV_REPO/" in "$data/"*) die "checkout is inside the sandbox $data" ;; esac

# A running dev server holds the DB open; swapping it underneath corrupts it.
if lsof -nP -iTCP:"$MANA_DASHBOARD_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  die "something is listening on $MANA_DASHBOARD_PORT (the dev server?). Stop it first."
fi
# So would dev's copy of the WhatsApp watcher, writing into the copy as it's replaced.
if lsof -nP -iTCP:"$MANA_WHATSAPP_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  die "something is listening on $MANA_WHATSAPP_PORT (dev's WhatsApp watcher?). Stop it first."
fi

mkdir -p "$data/vault" "$data/db" "$data/uploads" "$data/.pull"
stage="$data/.pull"
rm -f "$stage"/mana.db*
started=$(date +%s)

echo "pull: production is $prod:$root (read-only)"
prod_head=$(ssh "${ssh_opts[@]}" "$prod" "git -C '$root' rev-parse --short HEAD" 2>/dev/null || echo unknown)

# Which rsync answers on the Pro. This Mac's rsync (the openrsync of macOS 27)
# and the openrsync the Pro's rsync starts (macOS 15) disagree on the file list:
# every copy fails with "parent . is missing". The Pro's samba rsync works with
# it, so the far side runs that while the Pro has one, and plain rsync after.
remote_rsync=$(ssh "${ssh_opts[@]}" "$prod" \
  'p=/usr/libexec/rsync/rsync.samba; if [ -x "$p" ]; then echo "$p"; else echo rsync; fi')
prod_rsync=(rsync --rsync-path="$remote_rsync" -e "ssh ${ssh_opts[*]}")

# 1. DB: a consistent online backup (sqlite's .backup reads a live WAL DB
# safely), gzipped over the wire. The trap removes the server's temp file.
echo "pull: database (online backup)…"
ssh "${ssh_opts[@]}" "$prod" "set -e
  t=\$(mktemp /tmp/mana-dev-pull.XXXXXX)
  trap 'rm -f \"\$t\"' EXIT
  db='$root/dashboard/db/mana.db'
  /usr/bin/sqlite3 -readonly \"\$db\" \".backup '\$t'\"
  gzip -c \"\$t\"" | gunzip > "$stage/mana.db"
[ -s "$stage/mana.db" ] || die "the database copy came back empty"

# 2. Scrub the copy before it goes anywhere the dev server can see it.
node "$here/scrub.mjs" --db "$stage/mana.db" | tee "$stage/scrub-db.txt"

# Swap it in. The old WAL and SHM go first: replayed onto the new file they
# would corrupt it.
rm -f "$data/db/"*.db-wal "$data/db/"*.db-shm
mv "$stage/mana.db" "$data/db/mana.db"

# 3. Vault data: an exact mirror of the filter's set (--delete-excluded keeps
# the sandbox from collecting files production no longer has). The far side
# picks the files, so the filter's anchors are the "/" ones samba rsync reads.
echo "pull: vault data…"
"${prod_rsync[@]}" -a --delete --delete-excluded --prune-empty-dirs \
  --exclude-from="$here/pull-filter.rules" \
  "$prod:$root/" "$data/vault/" 2> >(grep -v "skipping excluded file" >&2)

# 3b. App data production still keeps in its old places inside tools/ and
# dashboard/ (its cockpit's next start moves it to apps/ and .mana/). Staged in
# a folder of its own, so each pull copies only what changed, then copied into
# the sandbox's new places unless production already had it there
# (pull-app-data.mjs). Nothing to stage once production has moved it.
echo "pull: app data in production's old places…"
node "$here/pull-app-data.mjs" --filter > "$stage/app-data.rules"
mkdir -p "$stage/app-data"
"${prod_rsync[@]}" -a --delete --delete-excluded --prune-empty-dirs \
  --exclude-from="$stage/app-data.rules" \
  "$prod:$root/" "$stage/app-data/" 2> >(grep -v "skipping excluded file" >&2)
node "$here/pull-app-data.mjs" "$stage/app-data" "$data/vault" | tee "$stage/app-data.txt"

# 4. Uploads (images and attachments), without in-flight temp files and without
# the recordings from Learn: his voice stays on the server, and WAV files are
# big for a slow line. Dev has those tries without their recording
# (dashboard/src/lib/learn-paths.ts).
echo "pull: uploads…"
"${prod_rsync[@]}" -a --delete --exclude="tmp/" --exclude="/learn/" \
  "$prod:$root/dashboard/db/uploads/" "$data/uploads/" 2> >(grep -v "skipping excluded file" >&2)

# 4b. The private bookshelf (books he owns but may not publish), when there is one.
echo "pull: private books…"
mkdir -p "$data/books"
if ssh "${ssh_opts[@]}" "$prod" "test -d '$root/dashboard/db/books'"; then
  "${prod_rsync[@]}" -a --delete "$prod:$root/dashboard/db/books/" "$data/books/"
fi

# 5. The emoji cache. The cockpit fetches each Twemoji SVG once and keeps it
# in dashboard/public/twemoji (gitignored); dev can't fetch, so it gets
# production's copies. An asset cache, not data, and git never sees it.
echo "pull: emoji cache…"
mkdir -p "$MANA_DEV_REPO/dashboard/public/twemoji"
"${prod_rsync[@]}" -a "$prod:$root/dashboard/public/twemoji/" "$MANA_DEV_REPO/dashboard/public/twemoji/"

node "$here/scrub.mjs" --vault "$data/vault" | tee "$stage/scrub-vault.txt"

# 5b. Dev's owner file (<vault>/.mana/owner.json, read by dashboard/src/lib/owner.ts).
# The vault mirror above leaves none. owner-file.mjs copies production's owner,
# name, timezone and household, never its cockpit token (dev gets its own), or
# writes a marked example when production has no file yet. After the scrub, so
# the scrub doesn't blank dev's token.
echo "pull: owner file…"
ssh "${ssh_opts[@]}" "$prod" "cat '$root/.mana/owner.json' 2>/dev/null || true" \
  | node "$here/owner-file.mjs" "$data/vault/.mana/owner.json" "$data/db/mana.db" | tee "$stage/owner.txt"

# 6. The WhatsApp watcher's files (~/.mana/whatsapp on the Pro) for dev's copy of
# the watcher (WA_SNAPSHOT=1, up.sh; tools/whatsapp/README.md "Dev's copy"). Read
# with tar over ssh from an explicit list: its chats, the Claude every chat runs
# on (claude.json), which sheet is whose and what was changed in them, what it
# read (state.json, and archive/ for older messages, without their photos), its
# drafts and sends (and the failed ones dismissed on the Dashboard), the triage's
# and the skips' logs, plus the end of its log. Never its env
# file (the secrets), the Chrome profile (the linked WhatsApp session), the
# approval bot's offset or voice audio: none is on the list, and scrub.mjs
# removes any that turns up. The copy starts empty every time, so a pull wipes
# whatever dev pretended in it.
echo "pull: WhatsApp…"
wa="$data/whatsapp"
rm -rf "$wa" "$stage/whatsapp.tar"
mkdir -p "$wa/work"
chmod 700 "$wa" "$wa/work"
ssh "${ssh_opts[@]}" "$prod" 'cd ~/.mana/whatsapp 2>/dev/null || exit 0
  set --
  for f in groups.json claude.json state.json $(find archive -maxdepth 1 -name "*.jsonl" 2>/dev/null) triage.jsonl skipped.jsonl sheets.json sheet-changes.jsonl work/drafts.jsonl work/sent.jsonl work/dismissed.json; do
    if [ -f "$f" ]; then set -- "$@" "$f"; fi
  done
  if [ $# -gt 0 ]; then COPYFILE_DISABLE=1 tar -cf - "$@"; fi' > "$stage/whatsapp.tar"
if [ -s "$stage/whatsapp.tar" ]; then tar -xf "$stage/whatsapp.tar" -C "$wa"; fi
rm -f "$stage/whatsapp.tar"
ssh "${ssh_opts[@]}" "$prod" 'tail -n 2000 ~/Library/Logs/mana-whatsapp.log 2>/dev/null || true' > "$wa/watcher.log"
chmod 600 "$wa/watcher.log"
printf '{"pulledAt":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$wa/SNAPSHOT.json"
node "$here/scrub.mjs" --whatsapp "$wa" | tee "$stage/scrub-whatsapp.txt"

secs=$(( $(date +%s) - started ))
{
  echo "pulled: $(date '+%Y-%m-%d %H:%M:%S %Z') from $prod:$root at $prod_head (${secs}s)"
  echo
  cat "$stage/scrub-db.txt" "$stage/scrub-vault.txt" "$stage/owner.txt" "$stage/app-data.txt"
  echo
  echo "WhatsApp (dev's copy of the watcher, whatsapp/): $(cd "$wa" && find . -type f ! -name SNAPSHOT.json | sed 's|^\./||' | sort | tr '\n' ' ')"
  echo "  never copied: the env file, the Chrome profile, the approval bot's offset, voice audio"
  cat "$stage/scrub-whatsapp.txt"
} > "$data/PULLED.txt"

files=$(find "$data/vault" -type f | wc -l | tr -d ' ')
[ "$files" -gt 100 ] || die "the vault copy has only $files files; the filter matched almost nothing"
echo "pull: done in ${secs}s. vault $(du -sh "$data/vault" | cut -f1) ($files files), db $(du -sh "$data/db/mana.db" | cut -f1), uploads $(du -sh "$data/uploads" | cut -f1)"
echo "pull: summary in $data/PULLED.txt"
