#!/bin/bash
# Copy Mana Core out of this repo into the Core repo's checkout, as one commit.
#
#   scripts/core/export.sh <core-checkout>          copy and commit there
#   scripts/core/export.sh <core-checkout> --push   then push it
#
# What Core holds is scripts/core/core-paths.txt. Nothing is copied while the privacy gate
# (privacy-scan.mjs) finds any of the owner's markers in it. The checkout's own files outside
# those paths (its README, its own rules) stay; every file under them is replaced, so a file
# deleted here is deleted there.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
dest="${1:?usage: export.sh <core-checkout> [--push]}"
push="${2:-}"
die() { echo "export: $*" >&2; exit 1; }

[ -d "$dest/.git" ] || die "$dest is no git checkout"
[ -z "$(git -C "$dest" status --porcelain)" ] || die "$dest has uncommitted changes"
node "$repo/scripts/core/privacy-scan.mjs" --summary >/dev/null 2>&1 \
  || die "the privacy gate found private markers: run scripts/core/privacy-scan.mjs and clear them first"

# The file list, exactly as the gate scanned it.
list=$(mktemp); trap 'rm -f "$list"' EXIT
roots=() excluded=()
while IFS= read -r line; do
  line="${line%%#*}"; line="$(echo "$line" | xargs)"; [ -n "$line" ] || continue
  if [ "${line:0:1}" = "!" ]; then excluded+=("${line:1}"); else roots+=("$line"); fi
done < "$repo/scripts/core/core-paths.txt"
git -C "$repo" ls-files -- "${roots[@]}" | while IFS= read -r f; do
  for x in ${excluded[@]+"${excluded[@]}"}; do case "$f" in "$x"|"$x"*) continue 2;; esac; done
  echo "$f"
done > "$list"
[ -s "$list" ] || die "no files to copy"

# Replace everything under Core's paths with this repo's tracked files.
for r in "${roots[@]}"; do git -C "$dest" rm -rq --ignore-unmatch -- "$r"; done
rsync -a --files-from="$list" "$repo/" "$dest/"
git -C "$dest" add -A -- "${roots[@]}"
if git -C "$dest" diff --cached --quiet; then echo "export: Core is already up to date"; exit 0; fi
src=$(git -C "$repo" rev-parse --short HEAD)
git -C "$dest" commit -q -m "Core from $src"
echo "export: $(wc -l < "$list" | xargs) files, committed as $(git -C "$dest" rev-parse --short HEAD) (from $src)"
[ "$push" = "--push" ] && git -C "$dest" push -q origin HEAD && echo "export: pushed"
exit 0
