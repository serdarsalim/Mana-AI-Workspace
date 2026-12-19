#!/usr/bin/env node
// For the per-message hook on the owner's Macs (mana-whatsapp-news.py in the infra repo): new WhatsApp messages in
// the watched chats of the app a folder belongs to, since this session's last look. Runs on the Pro, where
// the watcher's files are, over ssh.
//
//   node mcp/src/whatsapp-news-cli.js --folder <cwd> --session <claude session id> [--from <ms>]
//
// Prints one JSON line: { app, messages: ["Maya in Automation Check, 2 min ago: …"] }; { noChats: true } when
// the folder is no app or its app has no watched chat (the hook then stops asking for a while); {} when
// nothing is new. A session's first call counts from --from (when the session started) or only starts its
// cursor (start_session shows what came before). Exit 0 always unless the arguments are wrong (2).
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { buildDirectory, appForDir, inboxKeysFor, displayName } from "./directory.js";
import { newsFor, line } from "./whatsapp-news.js";
import { OWNER, cockpitAuthHeaders } from "./owner.js";
import { manaPaths } from "./paths.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const VAULT_ROOT = manaPaths().vault;
// MANA_COCKPIT_URL, the owner file's cockpitUrl, or the cockpit's port on this machine (owner.js).
const COCKPIT_URL = OWNER.cockpitUrl;

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

async function directory() {
  const [office, aliases, entries] = await Promise.all([
    fetch(`${COCKPIT_URL}/api/office?lean=1`, { headers: cockpitAuthHeaders(), signal: AbortSignal.timeout(3000) }).then((r) => (r.ok ? r.json() : { apps: [] })),
    fs.readFile(process.env.MANA_DIRECTORY_ALIASES || path.join(manaPaths().extensions, "directory", "aliases.json"), "utf8").then(JSON.parse).catch(() => ({})),
    fs.readdir(path.join(VAULT_ROOT, "20_Projects"), { withFileTypes: true }).catch(() => []),
  ]);
  const notes = entries.filter((e) => e.isFile() && e.name.endsWith(".md")).map((e) => ({ name: path.basename(e.name, ".md"), path: `20_Projects/${e.name}` }));
  return buildDirectory(office.apps || [], { aliases, notes, home: process.env.MANA_PORTFOLIO_HOME || os.homedir() });
}

async function main() {
  const folder = arg("folder");
  const session = String(arg("session") || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
  if (!folder || !session) { console.error("usage: whatsapp-news-cli.js --folder <cwd> --session <id>"); return 2; }
  const dir = await directory();
  const app = appForDir(dir, folder);
  if (!app) { console.log(JSON.stringify({ noChats: true })); return 0; }
  const news = await newsFor({ keys: inboxKeysFor(dir, app), key: `hook:${session}`, first: "none", from: Number(arg("from")) || null, max: 20 });
  if (!news) { console.log(JSON.stringify({ noChats: true })); return 0; }
  if (!news.messages.length) { console.log("{}"); return 0; }
  const now = Date.now();
  console.log(JSON.stringify({ app: displayName(app), messages: news.messages.map((m) => line(m, now)) }));
  return 0;
}

main().then((code) => { process.exitCode = code; }, () => { console.log("{}"); });
