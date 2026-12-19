#!/usr/bin/env bash
# Copy the owner's favourite Quran recordings from production into a public build,
# so public Mana's Quran can play them (2026-12-06).
#
#   scripts/dev/pull-quran-recordings.sh <public dir>
#
# Writes <public dir>/quran-recordings/<id>/<sssaaa>.mp3 (one file per ayah)
# and <public dir>/quran-recordings/index.json, the list the public demo's
# GET /api/quran returns (same fields and version as production's). The site's
# host serves them as plain files, so they cost nothing beyond the site itself.
# Read-only on production. ../mana-public/publish.sh runs it after each build;
# for the local preview, point it at dashboard/client/public (git ignores the
# folder there).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"

dest="${1:?usage: pull-quran-recordings.sh <public dir>}"
out="$dest/quran-recordings"
mkdir -p "$out"
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=15)
# The far side runs the Pro's samba rsync while it has one: this Mac's rsync
# (macOS 27) can't read the file list the Pro's default openrsync sends
# (pull-prod-data.sh says more).
remote_rsync=$(ssh "${ssh_opts[@]}" "$MANA_PROD_HOST" \
  'p=/usr/libexec/rsync/rsync.samba; if [ -x "$p" ]; then echo "$p"; else echo rsync; fi')
rsync -a --delete --rsync-path="$remote_rsync" -e "ssh ${ssh_opts[*]}" \
  --include='*/' --include='*.mp3' --include='manifest.json' --exclude='*' \
  "$MANA_PROD_HOST:$MANA_PROD_ROOT/dashboard/data/quran/recordings/" "$out/"

OUT="$out" node --input-type=module <<'NODE'
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const root = process.env.OUT, list = [];
for (const id of readdirSync(root)) {
  const file = path.join(root, id, "manifest.json");
  if (!/^[a-z0-9-]+$/.test(id) || !existsSync(file)) continue;
  const raw = readFileSync(file, "utf8"), m = JSON.parse(raw);
  // Matches production's version (dashboard/src/lib/quran.ts), so a recut busts the cache.
  list.push({ id, reciter: m.reciter, surah: m.surah, from: m.from, to: m.to, version: createHash("sha1").update(raw).digest("hex").slice(0, 12) });
}
list.sort((x, y) => x.surah - y.surah || x.from - y.from);
writeFileSync(path.join(root, "index.json"), JSON.stringify(list) + "\n");
console.log(`quran recordings: ${list.length} copied to ${root}`);
NODE
