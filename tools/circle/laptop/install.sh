#!/bin/bash
# Install or update Circles' daily pull on the Mac with the owner's WhatsApp app: the script, its starter and the shared
# job runner go to ~/bin, and Claude Code's settings get the hook that starts it. Run it again after changing any of
# them. It needs Node 22.13 or newer, the cockpit's address in ~/.mana/env (MANA_COCKPIT_URL=...), and Full Disk Access
# for the Claude app (System Settings, Privacy & Security).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$HOME/bin" "$HOME/.claude"
install -m 755 "$HERE/mana-circle-whatsapp" "$HOME/bin/mana-circle-whatsapp"
install -m 644 "$HERE/whatsapp-days.mjs" "$HOME/bin/mana-circle-whatsapp.mjs"
# Shared with the laptop's other jobs.
install -m 755 "$HERE/../../../dashboard/scripts/run-job.sh" "$HOME/bin/mana-run-job"

node - "$HOME/.claude/settings.json" <<'JS'
const fs = require("node:fs");
const command = "$HOME/bin/mana-circle-whatsapp";
const file = fs.existsSync(process.argv[2]) ? fs.realpathSync(process.argv[2]) : process.argv[2];
const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
const groups = ((settings.hooks ??= {}).UserPromptSubmit ??= []);
if (groups.some((g) => g.hooks?.some((h) => h.command === command))) console.log("the hook is already in Claude Code's settings");
else {
  groups.push({ hooks: [{ type: "command", command, timeout: 5 }] });
  // Swapped in whole: every open session reads this file, and half of it would switch all its settings off.
  fs.writeFileSync(`${file}.new`, `${JSON.stringify(settings, null, 2)}\n`);
  fs.renameSync(`${file}.new`, file);
  console.log("the hook is in Claude Code's settings");
}
JS
echo "Circles' daily pull is installed: the first message to Claude each day starts it (log: ~/Library/Logs/mana-circle-whatsapp.log)"
