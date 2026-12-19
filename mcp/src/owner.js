// The owner of this Mana, as the memory server needs it: the first name its
// tool descriptions use, the timezone for dates, and how to reach the cockpit
// (its URL and the token that proves a call comes from the memory server), and
// calendarGuide: which of the owner's two Google calendars (work, personal)
// an event goes on, in their words, for calendar_schedule's description.
//
// Reads the same file as dashboard/src/lib/owner.ts (<vault root>/.mana/owner.json,
// or MANA_OWNER_FILE) with the same env overrides; mcp has no build step and no
// dependencies, so it can't import that module. Unlike the cockpit it never
// refuses to start, since agents depend on it: a missing or broken file leaves
// generic names and this machine's timezone, with a warning on stderr.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { manaPaths } from "./paths.js";

const text = (v) => (typeof v === "string" ? v.trim() : "");

export function isTimeZone(zone) {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function readOwner({ env = process.env, vaultRoot = manaPaths(env).vault, warn = (m) => console.error(m) } = {}) {
  const file = text(env.MANA_OWNER_FILE) || path.join(vaultRoot, ".mana", "owner.json");
  let fromFile = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) fromFile = parsed;
    else warn(`mana: the owner file ${file} isn't one JSON object; using defaults`);
  } catch (e) {
    if (e?.code !== "ENOENT") warn(`mana: can't read the owner file ${file} (${e.message}); using defaults`);
  }
  const pick = (envKey, key) => text(env[envKey]) || text(fromFile[key]);

  const login = pick("MANA_OWNER_LOGIN", "login").toLowerCase();
  const name = pick("MANA_OWNER_NAME", "name") || login.split("@")[0] || "";
  const firstName = pick("MANA_OWNER_FIRST_NAME", "firstName") || name.split(/\s+/)[0] || "the owner";
  let timeZone = pick("MANA_OWNER_TZ", "timeZone");
  if (!isTimeZone(timeZone)) {
    const machine = Intl.DateTimeFormat().resolvedOptions().timeZone;
    warn(`mana: ${timeZone ? `the owner timeZone "${timeZone}" isn't an IANA zone` : `no owner timeZone in ${file}`}; dates use this machine's zone (${machine || "UTC"})`);
    timeZone = isTimeZone(machine) ? machine : "UTC";
  }
  const household = pick("MANA_OWNER_HOUSEHOLD", "household") || `${firstName}'s household`;
  // The name the owner's agents give Mana's memory connection in their own settings (their tools are
  // mcp__<name>__*); the dispatcher's agents and the cockpit tools' hints use it. Default: "mana".
  const memoryServer = /^[a-z0-9_-]+$/i.test(pick("MANA_MEMORY_SERVER", "memoryServer")) ? pick("MANA_MEMORY_SERVER", "memoryServer") : "mana";
  const cockpitToken = pick("MANA_COCKPIT_TOKEN", "cockpitToken");
  const cockpitUrl = (pick("MANA_COCKPIT_URL", "cockpitUrl") || `http://127.0.0.1:${text(env.MANA_DASHBOARD_PORT) || 7317}`).replace(/\/+$/, "");
  const calendarGuide = pick("MANA_CALENDAR_GUIDE", "calendarGuide");
  return { login, name, firstName, timeZone, household, memoryServer, calendarGuide, cockpitToken, cockpitUrl, file };
}

/** This process's owner, read once at startup. */
export const OWNER = readOwner();

/** The header that tells the cockpit a call comes from the memory server (lib/cockpit-token.ts there). */
export const cockpitAuthHeaders = (owner = OWNER) => (owner.cockpitToken ? { "x-mana-token": owner.cockpitToken } : {});

const PUBLIC_FIELDS = ["login", "name", "firstName", "timeZone", "household", "calendarGuide"];

/** The owner file's fields that aren't secrets: never the cockpit token or the ai block (its API keys). Throws when the file is missing or not JSON. */
export function publicOwner(file) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${file} isn't one JSON object`);
  return Object.fromEntries(PUBLIC_FIELDS.filter((k) => text(parsed[k])).map((k) => [k, text(parsed[k])]));
}

// `node owner.js --public <owner file>` prints publicOwner as JSON. The M3's
// standby sync runs it on the Pro (scripts/standby/sync.sh), so standby names
// the owner and keeps their zone while the token stays on the Pro.
if (process.argv[2] === "--public" && process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    process.stdout.write(JSON.stringify(publicOwner(process.argv[3] || OWNER.file), null, 2) + "\n");
  } catch (e) {
    console.error(`mana: no owner file to copy (${e.message})`);
    process.exitCode = 1;
  }
}
