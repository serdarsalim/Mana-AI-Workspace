#!/usr/bin/env node
// The owner's app data for the dev sandbox (scripts/dev/pull-prod-data.sh). The vault keeps it in apps/ and
// .mana/ (APP_DATA in mcp/src/paths.js), and the pull's vault mirror copies those. Production keeps a piece in
// its old place inside tools/ or dashboard/ until its cockpit's next start moves it: the pull stages those old
// places in a folder of their own (so each pull copies only what changed) and this puts each staged piece in
// the sandbox's new place, unless production already had it there. The sandbox ends up with the new layout
// and no code folders. Members' canvases come over with users/ and move on dev's start, as on production's.
//
//   node scripts/dev/pull-app-data.mjs --filter            rsync filter rules for the old places
//   node scripts/dev/pull-app-data.mjs <staged> <vault>    copy the staged pieces into the vault's new places
import fs from "node:fs";
import path from "node:path";
import { APP_DATA, LEGACY_APP_DATA } from "../../mcp/src/paths.js";

// Staged memory proposals are production's own: the pull never copies them.
const KEYS = Object.keys(LEGACY_APP_DATA).filter((key) => key !== "proposals");
const PRIVATE = (key) => APP_DATA[key].startsWith(".mana/");

const [flag, vault] = process.argv.slice(2);
if (flag === "--filter") {
  // First match wins; "/" anchors (the vault root), as in pull-filter.rules.
  const lines = ["- .git/", "- .DS_Store", "- *.tmp"];
  const parents = new Set();
  for (const key of KEYS) {
    const parts = LEGACY_APP_DATA[key].split("/");
    for (let i = 1; i < parts.length; i++) parents.add(`+ /${parts.slice(0, i).join("/")}/`);
  }
  lines.push(...parents);
  for (const key of KEYS) lines.push(`+ /${LEGACY_APP_DATA[key]}`, `+ /${LEGACY_APP_DATA[key]}/**`);
  lines.push("- *");
  console.log(lines.join("\n"));
} else if (flag && vault && !flag.startsWith("-")) {
  const staged = flag;
  for (const key of KEYS) {
    const from = path.join(staged, LEGACY_APP_DATA[key]), to = path.join(vault, APP_DATA[key]);
    if (!fs.existsSync(from)) continue;
    if (fs.existsSync(to)) {
      console.log(`app data: ${APP_DATA[key]} as production has it; its old ${LEGACY_APP_DATA[key]} there is a leftover`);
      continue;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true, ...(PRIVATE(key) ? { mode: 0o700 } : {}) });
    fs.cpSync(from, to, { recursive: true, preserveTimestamps: true });
    console.log(`app data: ${APP_DATA[key]} from production's ${LEGACY_APP_DATA[key]}`);
  }
} else {
  console.error("usage: pull-app-data.mjs --filter | <staged> <vault>");
  process.exit(2);
}
