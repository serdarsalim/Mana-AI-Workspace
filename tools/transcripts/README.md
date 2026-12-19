# Transcript harvest

Feeds Claude Code sessions into Mana's nightly memory pass.

- `harvest.mjs` runs on the owner's laptop (launchd `ai.mana.transcript-harvest`, 22:30 local, wrapper `~/bin/mana-transcript-harvest`). It reads `~/.claude/projects/*/*.jsonl`, keeps only what the owner typed and what the assistant said in prose, and writes one digest per session per UTC day to `{vault}/.transcripts/<day>/`. Gitignored, pruned after 14 days, regenerated for the last two days on every run.
- `dashboard/src/scripts/distill.ts` (server, 23:00) reads digests modified inside its window and hands them to the distillation prompt next to cockpit chat, capped at 120 KB newest-first.

- Every run goes through the shared job runner (`dashboard/scripts/run-job.sh`, copied to `~/bin/mana-run-job` by the wrapper on each run) and is reported to the cockpit as job `transcript-harvest`. A failure, or no success in 26 hours (laptop asleep, mount missing, launchd job unloaded), posts a card.

Install on a machine: put `MANA_COCKPIT_URL` (the cockpit's address from the laptop) and `MANA_CODE_ROOT` (Mana's code as the laptop sees it) in `~/.mana/env`, one `KEY=value` per line; install the plist with `scripts/install-service.sh tools/transcripts/ai.mana.transcript-harvest.plist`, copy `mana-transcript-harvest` to `~/bin/` and `dashboard/scripts/run-job.sh` to `~/bin/mana-run-job`, then `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.mana.transcript-harvest.plist`.
