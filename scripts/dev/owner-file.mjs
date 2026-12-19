#!/usr/bin/env node
// Write dev's owner file (dashboard/src/lib/owner.ts reads it at <vault>/.mana/owner.json).
//
//   ssh pro 'cat <root>/.mana/owner.json' | node scripts/dev/owner-file.mjs <out file> <sandbox db>
//   node scripts/dev/owner-file.mjs <out file> <sandbox db> < /dev/null
//
// Production's file on stdin: dev gets its login, name, firstName, timeZone,
// household, family, calendar accounts and calendarGuide, never its cockpitToken, requireCockpitToken or ai block (its API
// keys stay on the Pro, and dev runs no model); dev gets a token of its own and
// the default AI accounts. Nothing on stdin (production has no owner file yet): an example
// file, marked as one, for the owner the pulled data belongs to (the login with
// the most chats, tasks and goals in the sandbox DB), so dev still opens on
// his data. Prints one line saying which it wrote.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [out, dbPath] = process.argv.slice(2);
if (!out || !dbPath) {
  console.error("usage: owner-file.mjs <out file> <sandbox db>  (production's owner.json on stdin, or nothing)");
  process.exit(2);
}

const COPIED = ["login", "name", "firstName", "timeZone", "household", "family", "calendar", "calendarGuide"];
const devToken = () => randomBytes(32).toString("hex");

function fromProduction(text) {
  let prod;
  try { prod = JSON.parse(text); } catch { return null; }
  if (!prod || typeof prod !== "object" || Array.isArray(prod) || typeof prod.login !== "string" || !prod.login.trim()) return null;
  const file = { _note: "Dev's owner file: production's owner, written by scripts/dev/owner-file.mjs on every pull. The cockpitToken is dev's own." };
  for (const k of COPIED) if (typeof prod[k] === "string" && prod[k].trim()) file[k] = prod[k];
  file.cockpitToken = devToken();
  return file;
}

// Opened immutable: the pulled DB is in WAL mode with no -shm next to it yet, and a
// -readonly open can't create one, so it fails and every pull wrote the placeholder.
function sql(query) {
  const db = `${pathToFileURL(path.resolve(dbPath)).href}?immutable=1`;
  return execFileSync("/usr/bin/sqlite3", [db, query], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function example() {
  let login = "";
  let name = "";
  try {
    login = sql("SELECT user_login FROM (SELECT user_login FROM threads UNION ALL SELECT user_login FROM weekly_commitments UNION ALL SELECT user_login FROM goals) WHERE user_login IS NOT NULL AND user_login <> '' GROUP BY user_login ORDER BY COUNT(*) DESC LIMIT 1;");
    if (login) name = sql(`SELECT value FROM settings WHERE key = 'user:${login.replace(/'/g, "''")}:display_name';`);
  } catch { /* no DB yet, or no sqlite3: the placeholder below */ }
  const file = {
    _note: "EXAMPLE, not production's: production has no .mana/owner.json yet. scripts/dev/owner-file.mjs wrote this for the owner the pulled data belongs to. The next pull after production has its file replaces it.",
    login: login || "owner@example.com",
  };
  if (name) file.name = name;
  file.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  file.cockpitToken = devToken();
  return file;
}

const stdin = fs.fstatSync(0).isFIFO() || fs.fstatSync(0).isFile() ? fs.readFileSync(0, "utf8") : "";
const prod = stdin.trim() ? fromProduction(stdin) : null;
const file = prod ?? example();
fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
fs.writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
fs.chmodSync(out, 0o600);
const why = stdin.trim() ? "production's file has no login or isn't JSON" : "production has none yet";
console.log(prod
  ? `owner file: production's (${COPIED.filter((k) => k in file).join(", ")}), with dev's own cockpit token`
  : `owner file: EXAMPLE (${why}) for the login with the most data in the sandbox${file.login === "owner@example.com" ? " (none found: a placeholder)" : ""}`);
