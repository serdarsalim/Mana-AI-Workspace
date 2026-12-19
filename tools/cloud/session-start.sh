#!/bin/bash
#
# Mana context for Claude Code cloud sessions (read-only).
#
# Cloud VMs can't reach the Mana server, so this reads last night's copy from
# the owner's two private GitHub backups instead: vault notes from <owner>/mana and
# the cockpit database dump from <owner>/<MANA_BACKUP_NAME, default mana-backups>. It prints the core
# context, this repo's project notes and its unread inbox; Claude reads the
# output as its Mana context.
#
# The cloud environment's setup script (tools/cloud/setup-script.sh) installs
# ~/.mana/start.sh, which fetches the latest copy of this file and runs it, and
# a ~/.claude/CLAUDE.md telling Claude to run start.sh before its first reply.
# Needs MANA_GH_TOKEN in the environment's variables: a fine-grained GitHub
# token with read-only Contents on both repos. MANA_GH_OWNER names the GitHub
# account that holds them; unset, it is the token's own account.
# raw.githubusercontent.com is used because the cloud GitHub proxy only serves
# repos attached to the session.
#
# Test locally: HOME=$(mktemp -d) MANA_GH_TOKEN=$(gh auth token) bash session-start.sh
set -uo pipefail

MANA="$HOME/.mana"
mkdir -p "$MANA"

if [ -z "${MANA_GH_TOKEN:-}" ]; then
  echo "Mana: MANA_GH_TOKEN isn't set on this cloud environment, so Mana context is unavailable. Tell the owner."
  exit 0
fi

GH_OWNER="${MANA_GH_OWNER:-$(curl -fsS --max-time 20 -H "Authorization: token $MANA_GH_TOKEN" https://api.github.com/user 2>/dev/null \
  | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("login",""))' 2>/dev/null)}"
if [ -z "$GH_OWNER" ]; then
  echo "Mana: can't tell which GitHub account holds the backups. Set MANA_GH_OWNER on this cloud environment. Tell the owner."
  exit 0
fi
RAW="https://raw.githubusercontent.com/$GH_OWNER"

fetch() { curl -fsS --max-time 90 -H "Authorization: token $MANA_GH_TOKEN" "$RAW/$1" -o "$2"; }

# Helper for reading any other vault file on demand.
cat > "$MANA/file" <<EOF
#!/bin/bash
# Print a Mana vault file from last night's backup, e.g.: ~/.mana/file 20_Projects/<app>.md
curl -fsS --max-time 30 -H "Authorization: token \$MANA_GH_TOKEN" \\
  "$RAW/mana/main/\$1" || echo "Mana: couldn't read \$1"
EOF
chmod +x "$MANA/file"

fetch mana/main/00_Core/context.md "$MANA/context.md" || echo "Mana: core context fetch failed." >&2
fetch mana/main/60_Agent-System/agent-rules.md "$MANA/agent-rules.md" 2>/dev/null || true

# Rebuild the database at most every 3h; the dump only changes nightly.
if [ -z "$(find "$MANA/mana.db" -mmin -180 2>/dev/null)" ]; then
  if fetch "${MANA_BACKUP_NAME:-mana-backups}/main/mana.sql" "$MANA/mana.sql" && fetch "${MANA_BACKUP_NAME:-mana-backups}/main/MANIFEST.txt" "$MANA/MANIFEST.txt"; then
    rm -f "$MANA/mana.db.new"
    python3 -I -c "import sqlite3,sys; c=sqlite3.connect(sys.argv[2]); c.executescript(open(sys.argv[1],encoding='utf-8').read()); c.close()" \
      "$MANA/mana.sql" "$MANA/mana.db.new" && mv "$MANA/mana.db.new" "$MANA/mana.db"
    rm -f "$MANA/mana.sql"
  else
    echo "Mana: database backup fetch failed; inbox and app directory unavailable." >&2
  fi
fi

# Which repo is this session in? Cloud remotes go through a local proxy, so
# keep only the trailing owner/repo.
REPO=$(git -C "${CLAUDE_PROJECT_DIR:-$PWD}" remote get-url origin 2>/dev/null | sed -E 's#\.git$##; s#.*[/:]([^/]+/[^/]+)$#\1#')
[ -n "$REPO" ] || REPO=$(basename "${CLAUDE_PROJECT_DIR:-$PWD}")

python3 -I - "$MANA" "$REPO" <<'PY'
import os, re, sqlite3, subprocess, sys

mana, repo = sys.argv[1], sys.argv[2]

def read(name):
    try:
        with open(os.path.join(mana, name), encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return ""

def norm(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())

backed_up = ""
for line in read("MANIFEST.txt").splitlines():
    if line.startswith("last_backup_utc:"):
        backed_up = line.split(":", 1)[1].strip()

print(f"""# Mana (cloud, read-only)

Mana is the owner's shared memory. This cloud session can't reach the live Mana server, so the mcp__slmai__* tools aren't here. What follows comes from the nightly GitHub backup (database backed up {backed_up or "at an unknown time"}), so it can be up to a day old.

- Read more vault notes: `~/.mana/file <path>`, e.g. `~/.mana/file 30_Decisions/decision-log.md`.
- Query the database (office apps, agent inbox, goals): Python's sqlite3 on `~/.mana/mana.db`. It also holds finance and people tables; open those only when the task needs them.
- You can't save memories, send agent messages or mark messages read from here. If something should go into Mana, end your final reply with a short "For Mana" list so the owner or a local session can save it.""")

for title, name in (("Core context", "context.md"), ("Agent rules", "agent-rules.md")):
    body = read(name)
    if body:
        print(f"\n## {title}\n\n{body}")

db = os.path.join(mana, "mana.db")
if not os.path.exists(db):
    sys.exit(0)
con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
con.row_factory = sqlite3.Row

# Match the repo to its office app: by repo URL first, then by name.
owner_repo = norm(repo)
short = norm(repo.split("/")[-1])
app = None
for row in con.execute("select * from office_apps where status != 'archived' order by updated_at desc"):
    if row["repo"] and norm(re.sub(r"\.git$", "", row["repo"])).endswith(owner_repo):
        app = row
        break
if app is None:
    for row in con.execute("select * from office_apps where status != 'archived' order by updated_at desc"):
        if short and short in (norm(row["name"]), norm(os.path.basename(row["path"] or ""))):
            app = row
            break

if app is None:
    print(f"\n## This project\n\nNo office app matches `{repo}`. List them with: select name, repo, purpose from office_apps.")
    sys.exit(0)

print(f"\n## This project: {app['name']}\n")
for field in ("purpose", "stack", "goal", "status", "repo"):
    if app[field]:
        print(f"- {field}: {app[field]}")

# Vault note names don't always match the app's casing (WebApp -> webapp.md).
candidates = dict.fromkeys([app["name"], app["name"].lower(), os.path.basename(app["path"] or "")])
for name in filter(None, candidates):
    path = f"20_Projects/{name}.md"
    note = subprocess.run([os.path.join(mana, "file"), path], capture_output=True, text=True).stdout.strip()
    if note and not note.startswith("Mana: couldn't read"):
        if len(note) > 8000:
            note = note[:8000] + f"\n\n(Truncated. Full note: ~/.mana/file {path})"
        print(f"\n### Project note ({path})\n\n{note}")
        break

inbox = con.execute(
    "select from_agent, subject, body, datetime(created_at, 'unixepoch') as at from agent_messages "
    "where to_agent = ? collate nocase and read_at is null order by created_at desc",
    (app["name"],)).fetchall()
print(f"\n## Inbox for {app['name']}: {len(inbox)} unread\n")
if inbox:
    print("Read-only here: you can't mark these read. Mention the relevant ones to the owner.\n")

# A sender with 3+ unread is a routine report (e.g. newsroom runs): collapse it
# to one line so real handoffs aren't buried.
by_sender = {}
for m in inbox:
    by_sender.setdefault(m["from_agent"], []).append(m)
routine = {s for s, ms in by_sender.items() if len(ms) >= 3}
for s in sorted(routine):
    ms = by_sender[s]
    print(f"- {len(ms)} routine reports from {s}, latest {ms[0]['at']}: {ms[0]['subject'] or '(no subject)'}")
handoffs = [m for m in inbox if m["from_agent"] not in routine]
for m in handoffs[:15]:
    print(f"- {m['at']} from {m['from_agent']}: {m['subject'] or '(no subject)'}")
if len(handoffs) > 15:
    print(f"\n({len(handoffs) - 15} older unread not listed; query agent_messages for them.)")
for m in handoffs[:3]:
    body = m["body"] if len(m["body"]) <= 2000 else m["body"][:2000] + "\n(truncated)"
    print(f"\n### {m['subject'] or '(no subject)'} (from {m['from_agent']}, {m['at']})\n\n{body}")
PY
exit 0
