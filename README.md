# Mana

Mana is a self-hosted AI workspace. It runs on your own Mac and gives every AI tool you use one memory: Claude, Codex and ChatGPT read from and write to the same notes, facts and decisions, so you stop explaining yourself again in each new chat.

It also has a cockpit you open in the browser, with goals, a calendar, people, finance, a grocery list, a Quran reader and a chat that knows what your memory knows.

Your data stays on your machine. The vault is a folder of Markdown notes in its own git repo, the rest is one SQLite database, and memory search runs locally.

## Install

You need a Mac, git, Node.js 22 or 24 and pnpm.

```bash
git clone https://github.com/serdarsalim/mana-core.git
cd mana-core
scripts/install/install.sh --login you@example.com --name "Your Name"
```

The installer sets up `~/mana`, builds the newest release, downloads memory search (Qdrant, plus a 2.1 GB language model the first time) and starts three background services. It asks for your AI keys; they never go on the command line. Then open http://127.0.0.1:7317.

Mana updates itself every night at 03:30. If a new release doesn't start, it goes back to the previous one and keeps your data as it was.

## What's in here

| Folder | What it is |
|---|---|
| `dashboard/` | The cockpit: server, browser app and the database |
| `mcp/` | The memory server your AI tools connect to |
| `tools/` | The cockpit's apps |
| `scripts/` | Install, update and development scripts |
| `mac/` | The Mac app wrapper |

Your own apps go in `~/mana/extensions/`. Mana builds them in when they're there.

## Licence

GNU Affero General Public License v3.0. You can use, change and share Mana. If you run a changed version as a service for other people, you have to share your changes with them.
