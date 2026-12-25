#!/usr/bin/env bash
# Ship main to production. Only with the owner's OK: it asks you to type "ship".
#
#   scripts/dev/ship.sh            check, list what ships, ask, push, deploy, then the demo
#   scripts/dev/ship.sh --yes      the same without the typed prompt: an agent ships after the owner said "ship it"
#                                  (or a clear yes) in chat for these changes (his call, 2026-11-22: "chat counts")
#   scripts/dev/ship.sh --check    the checks and the list only; no push, no deploy
#   scripts/dev/ship.sh --no-demo  skip the public demo
#   scripts/dev/ship.sh --no-core  skip the Core release
#
#   0. copy dev's office (floor plan, wall pictures, outfits) and Tools background into the demo and commit it
#   1. this checkout: on main, clean, not behind origin/main
#   2. typecheck server and client, run the server tests, start the built server once (boot-check.sh)
#   3. list the commits that would ship and ask for "ship"
#   4. git push origin main
#   5. on the server: git pull --rebase --autostash (the server has a dirty
#      tree and its own data commits). A conflict aborts the rebase, leaves
#      the server where it was, and stops before anything is built
#   6. the deploy loop from CLAUDE.md: client build, then deploy-server.sh
#      (which restarts the cockpit detached), then a health check
#   6b. reinstall the office runtime on the server (its own copy, plus the characters repo's prompt files)
#   6c. Core (asked for 2026-12-20: every ship releases it): copy it into the Core repo's checkout
#      with scripts/core/export.sh (refused while the privacy scan finds a private marker), push, and
#      tag a release (vYYYY.MM.DD, then .2, .3 the same day) that owners' Macs update to overnight
#   7. the public demo (asked for 2026-10-30: every ship updates it): rebuild it from
#      origin/main with ../mana-public/publish.sh, commit the bundle, push, and check it went live
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/env.sh"
# Production's environment, not dev mode's: this script only checks and talks to the server.
unset MANA_ENV

prod="$MANA_PROD_HOST"
root="$MANA_PROD_ROOT"
[ -n "$prod" ] && [ -n "$root" ] || { echo "ship: set MANA_PROD_HOST and MANA_PROD_ROOT (extensions/dev-env/env.sh)" >&2; exit 1; }
ssh_opts=(-o BatchMode=yes -o ConnectTimeout=15)
# Ride the always-open connection to the Pro (launchd ai.mana.ssh-master) when it's up: from Malaysia a fresh
# SSH handshake can take 7-38s or time out (2026-11-24: the ship's first ssh timed out during the banner).
master_sock="$HOME/.mana-standby/pro.sock"
if [ -S "$master_sock" ] && ssh -o ControlPath="$master_sock" -O check x 2>/dev/null; then
  ssh_opts+=(-o ControlMaster=no -o ControlPath="$master_sock")
else
  ssh_opts+=(-o ConnectTimeout=45)
fi
check_only=false demo=true core=true
yes=false
for arg in "$@"; do case "$arg" in --check) check_only=true ;; --no-demo) demo=false ;; --no-core) core=false ;; --yes) yes=true ;; *) echo "ship: unknown option $arg" >&2; exit 2 ;; esac; done
demo_repo="${MANA_DEMO_REPO:-$(cd "$MANA_DEV_REPO/../.." && pwd)/mana-public}"
core_repo="${MANA_CORE_REPO:-}"

die() { echo "ship: $*" >&2; exit 1; }
cd "$MANA_DEV_REPO"

# 1. this checkout
[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || die "ship from main (this is $(git rev-parse --abbrev-ref HEAD))"

# 0. the demo's office and Tools background follow dev's
if $demo && ! $check_only; then
  # The website extension holds the demo (docs/mana-core.md, "Extensions"); without it there's nothing to sync.
  office=(extensions/website/client/demo/office-plan.json extensions/website/client/public/demo-office-art
    extensions/website/client/demo/tools-background.json extensions/website/client/public/demo-background)
  if [ -f extensions/website/scripts/sync-demo-office.ts ]; then
    (cd dashboard && pnpm -s exec unrun ../extensions/website/scripts/sync-demo-office.ts) >/dev/null || die "couldn't copy dev's office into the demo"
  fi
  if [ -f extensions/website/scripts/sync-demo-background.ts ]; then
    (cd dashboard && pnpm -s exec unrun ../extensions/website/scripts/sync-demo-background.ts) >/dev/null || die "couldn't copy dev's Tools background into the demo"
  fi
  if [ -n "$(git status --porcelain -- "${office[@]}")" ]; then
    git add -- "${office[@]}"
    git commit -q -m "Demo: sync the office and Tools background from dev" -- "${office[@]}"
    echo "ship: committed dev's office layout and Tools background for the demo"
  fi
fi
if [ -n "$(git status --porcelain)" ]; then git status --short >&2; die "the tree isn't clean: commit or stash first"; fi
git fetch -q origin main
behind=$(git rev-list --count HEAD..origin/main)
[ "$behind" = 0 ] || die "origin/main has $behind commit(s) this checkout doesn't. Run: git pull --rebase origin main"
ahead=$(git rev-list --count origin/main..HEAD)
[ "$ahead" -gt 0 ] || { echo "ship: nothing to ship, main matches origin/main"; exit 0; }

# 2. checks
echo "ship: typecheck and tests…"
log="$(mktemp)"
(cd dashboard && pnpm -s typecheck && pnpm -s test) >"$log" 2>&1 || { tail -30 "$log" >&2; die "server typecheck or tests failed"; }
rm -f "$log"
(cd dashboard/client && pnpm -s typecheck) || die "client typecheck failed"
# The public site is built with the client's packages alone, after production is live. A client file that reaches one of
# the server's packages passes here and fails there, so look before anything goes out.
server_only=$(cd dashboard/client && node node_modules/typescript/bin/tsc --noEmit --listFilesOnly | grep '/dashboard/node_modules/' || true)
[ -z "$server_only" ] || die "a client file imports server code that needs a server package, so the public site can't build: $(echo "$server_only" | head -3)"
scripts/dev/boot-check.sh || die "the server crashes on start; nothing was pushed"

# The server must not be mid-rebase or mid-merge before we add to it.
ssh "${ssh_opts[@]}" "$prod" "cd '$root' && test ! -d .git/rebase-merge && test ! -d .git/rebase-apply && test ! -f .git/MERGE_HEAD" && rc=0 || rc=$?
case $rc in
  0) ;;
  255) die "can't reach the server over SSH; nothing was pushed" ;;
  *) die "the server's repo is mid-rebase or mid-merge; sort that out first" ;;
esac

# The cockpit and its nightly jobs refuse to start without the owner file (docs/mana-core.md, Owner config).
ssh "${ssh_opts[@]}" "$prod" "test -s '$root/.mana/owner.json'" \
  || die "production has no .mana/owner.json; create it before shipping (docs/mana-core.md, Owner config)"

# 3. what ships
echo
echo "ship: $ahead commit(s) to production:"
git log --oneline origin/main..HEAD | sed 's/^/  /'
echo
$check_only && { echo "ship: checks passed (--check: nothing pushed)"; exit 0; }
where="production"; $demo && where="production and the demo"
if $yes; then echo "ship: --yes (the owner said ship in chat): shipping to $where"; answer=ship; else read -r -p "Type ship to push and deploy to $where: " answer < /dev/tty; fi
[ "$answer" = ship ] || die "not shipped"

# 4. push
git push origin main

# 5. pull on the server. Untracked files stay; local edits ride along in the
# autostash. Exit codes: 3 rebase conflict (aborted), 4 autostash didn't reapply.
echo "ship: pulling on the server…"
set +e
ssh "${ssh_opts[@]}" "$prod" bash -s -- "$root" <<'REMOTE'
set -u
root="$1"
export PATH=/usr/local/bin:$PATH
cd "$root" || exit 1
before=$(git rev-parse HEAD)
stashes_before=$(git stash list | wc -l)
# The client's lockfile is tracked now (Core builds from it); an untracked copy the server's own builds left
# would block the pull, and the pulled one replaces it.
git ls-files --error-unmatch dashboard/client/pnpm-lock.yaml >/dev/null 2>&1 || rm -f dashboard/client/pnpm-lock.yaml
if ! git pull --rebase --autostash origin main; then
  echo "ship: the pull hit a conflict; aborting the rebase so the server stays at ${before:0:7}." >&2
  git rebase --abort >/dev/null 2>&1
  git status --short | head -20 >&2
  exit 3
fi
if [ "$(git stash list | wc -l)" -gt "$stashes_before" ]; then
  echo "ship: pulled, but the server's local edits didn't reapply; they're safe in git stash@{0}. Nothing was built." >&2
  exit 4
fi
changed=$(git diff --name-only "$before" HEAD)
if printf '%s\n' "$changed" | grep -qE '^dashboard/(package\.json|pnpm-lock\.yaml)$'; then
  (cd dashboard && pnpm install --frozen-lockfile) || exit 5
fi
if printf '%s\n' "$changed" | grep -qE '^dashboard/client/package\.json$'; then
  (cd dashboard/client && pnpm install) || exit 5
fi
echo "ship: server at $(git rev-parse --short HEAD) (was ${before:0:7})"
REMOTE
status=$?
set -e
case $status in
  0) ;;
  3) die "the server's pull conflicted and was aborted. Production runs what it ran before; main is pushed." ;;
  4) die "the server pulled but its local edits are parked in git stash@{0}. Nothing was built or restarted." ;;
  5) die "pnpm install failed on the server. Nothing was built or restarted." ;;
  *) die "the server step failed (exit $status). Nothing was built or restarted." ;;
esac

# 6. the deploy loop, exactly as CLAUDE.md has it
echo "ship: building the client on the server…"
ssh "${ssh_opts[@]}" "$prod" "export PATH=/usr/local/bin:\$PATH; cd '$root/dashboard/client' && pnpm build" \
  || die "client build failed on the server; the server bundle wasn't touched"
echo "ship: building and restarting the server…"
ssh "${ssh_opts[@]}" "$prod" "'$root/dashboard/deploy-server.sh'" || die "deploy-server.sh failed"

# The restart is detached and delayed ~3s; give it a few seconds to come back.
for _ in 1 2 3 4 5 6 7 8 9 10; do
  sleep 3
  code=$(ssh "${ssh_opts[@]}" "$prod" "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:7317/api/me" 2>/dev/null || true)
  if [ "$code" = 200 ]; then echo "ship: production is up on the new build."; up=true; break; fi
done
${up:-false} || die "the cockpit didn't answer on the server after 30s. Check $root/dashboard/cockpit.log"

# 6b. the office runs from its own copy (~/.mana/newsroom/app and voice/), which the pull doesn't touch: it sat
# on Oct 31's code until 2026-11-02. Reinstall it with the characters repo's prompt files. The poller is only
# reloaded when no shift is running. Production is live already, so a failure here warns and goes on.
voice_src="${OFFICE_VOICE_DIR:-$HOME/my-portfolio/principles}"
echo "ship: updating the office on the server…"
if [ -f "$voice_src/house/style.md" ] && [ -f "$voice_src/house/cast.md" ] && [ -f "$voice_src/docs/voice.md" ] \
  && ssh "${ssh_opts[@]}" "$prod" "rm -rf /tmp/office-voice && mkdir -p /tmp/office-voice/house /tmp/office-voice/docs" \
  && scp -q "${ssh_opts[@]}" "$voice_src/house/cast.md" "$voice_src/house/style.md" "$prod:/tmp/office-voice/house/" \
  && scp -q "${ssh_opts[@]}" "$voice_src/docs/voice.md" "$prod:/tmp/office-voice/docs/"; then voice_args="--voice /tmp/office-voice"
else echo "ship: no prompt files at $voice_src; the office keeps the ones it has." >&2; voice_args=""; fi
ssh "${ssh_opts[@]}" "$prod" "export PATH=/usr/local/bin:\$PATH; load=''; [ -f ~/.mana/newsroom/running.json ] && load=--no-load; bash '$root/extensions/newsroom/tool/install.sh' $voice_args \$load | tail -3" \
  || echo "ship: production is live, but the office didn't update. Run extensions/newsroom/tool/install.sh on the server." >&2
# 6c. Core. Production is live, so a failure here warns and goes on to the demo.
if $core; then
  if [ -z "$core_repo" ] || [ ! -d "$core_repo/.git" ]; then
    echo "ship: no Core checkout (MANA_CORE_REPO); Core wasn't released." >&2
  elif ! out=$("$MANA_DEV_REPO/scripts/core/export.sh" "$core_repo" 2>&1); then
    echo "$out" >&2; echo "ship: production is live, but Core wasn't released (above). Nothing went out." >&2
  elif [[ "$out" == *"already up to date"* ]]; then
    echo "ship: Core had no changes; no new release."
  else
    tag="v$(date +%Y.%m.%d)" n=2
    while git -C "$core_repo" rev-parse -q --verify "refs/tags/$tag" >/dev/null || git -C "$core_repo" ls-remote --exit-code --tags origin "$tag" >/dev/null 2>&1; do
      tag="v$(date +%Y.%m.%d).$n"; n=$((n + 1))
    done
    if git -C "$core_repo" tag -a "$tag" -m "Mana Core from $(git rev-parse --short HEAD)" \
      && git -C "$core_repo" push -q origin main "$tag"; then echo "ship: Core released as $tag."
    else echo "ship: production is live, but Core's push failed; push $core_repo and its tag $tag by hand." >&2; fi
  fi
fi

$demo || exit 0

# 7. the public demo. Production is already live, so a failure here only leaves the demo behind.
[ -x "$demo_repo/publish.sh" ] || die "production is live, but there's no demo repo at $demo_repo"
echo "ship: rebuilding the demo…"
log="$(mktemp)"
"$demo_repo/publish.sh" >"$log" 2>&1 || { tail -30 "$log" >&2; die "production is live, but the demo build failed"; }
rm -f "$log"
git -C "$demo_repo" add public README.md publish.sh vercel.json scripts api
if git -C "$demo_repo" diff --cached --quiet; then echo "ship: the demo was already current."; exit 0; fi
git -C "$demo_repo" commit -q -m "Update demo to mana $(git rev-parse --short HEAD)"
git -C "$demo_repo" push -q origin main || die "production is live, but the demo push failed"
want=$(grep -oE '/assets/index-[^"]+\.js' "$demo_repo/public/index.html" | head -1)
site="${MANA_SITE_URL:-}"
[ -n "$site" ] || { echo "ship: the demo is pushed; no MANA_SITE_URL to check it went live."; exit 0; }
for attempt in 1 2; do
  for _ in $(seq 1 12); do
    sleep 10
    if [ "$(curl -s "${site%/}/" | grep -oE '/assets/index-[^"]+\.js' | head -1)" = "$want" ]; then echo "ship: the demo is live."; exit 0; fi
  done
  # Vercel now and then misses the push webhook (DEMO.md); an empty commit triggers it again.
  [ $attempt = 1 ] && { git -C "$demo_repo" commit -q --allow-empty -m "redeploy" && git -C "$demo_repo" push -q origin main; }
done
die "production is live and the demo is pushed, but $site still serves the old build"
