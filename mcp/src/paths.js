// Where Mana's code and the owner's data live, for the memory server and the scripts that run
// without the cockpit (tools/inbox/dispatch.mjs, tools/circle/seed-demo.mjs, dashboard/db/init.js, ...).
// The cockpit's copy is dashboard/src/lib/paths.ts: same env vars, same defaults, same answers
// (its paths.test.ts checks both). mcp has no build step and no dependencies, so it can't import
// that module. docs/mana-core.md, "Data folder", has the layout.
//
//   MANA_CODE_ROOT          the code checkout; default: the folder above this mcp package
//   MANA_DATA_ROOT          the owner data folder: vault/, db/<the DB file>, uploads/, books/, openai-auth.json.
//                           Unset: the one-folder layout, where the vault is the code root and the DB,
//                           uploads, books and OpenAI login sit inside dashboard/.
//   MANA_DASHBOARD_ROOT     the dashboard package; its parent is the code root unless MANA_CODE_ROOT is set
//   MANA_VAULT_ROOT, MANA_DB_PATH, MANA_UPLOAD_DIR, MANA_PRIVATE_BOOKS_DIR,
//   MANA_OPENAI_AUTH_PATH, MANA_PROPOSAL_DIR        one path each, over either layout
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** App data inside the vault, vault-relative: apps/ is tracked, .mana/ private (gitignored). */
export const APP_DATA = Object.freeze({
  floorPlan: "apps/office/floor-plan.json",
  canvas: "apps/companion/canvas",
  officeSettings: ".mana/office/settings.json",
  officeStaff: ".mana/office/staff",
  officeShifts: ".mana/office/shifts",
  officePaused: ".mana/office/PAUSED",
  inboxState: ".mana/inbox/dispatch-state.json",
  inboxLog: ".mana/inbox/dispatch.log",
  inboxPaused: ".mana/inbox/PAUSED",
  proposals: ".mana/memory/proposals",
});

/** Where each piece lived inside the code folders until the cockpit moved it (docs/decisions/0049). */
export const LEGACY_APP_DATA = Object.freeze({
  floorPlan: "tools/newsroom/office.json",
  canvas: "dashboard/companion/canvas",
  officeSettings: "tools/newsroom/settings.json",
  officeStaff: "tools/newsroom/.staff",
  officeShifts: "tools/newsroom/shifts",
  officePaused: "tools/newsroom/PAUSED",
  inboxState: "tools/inbox/dispatch-state.json",
  inboxLog: "tools/inbox/dispatch.log",
  inboxPaused: "tools/inbox/PAUSED",
  proposals: "mcp/proposals",
});

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The code root seen from a module's folder: the parent of the nearest folder above it with a package.json. */
export function codeRootFrom(from) {
  let dir = from;
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, "package.json"))) return path.resolve(dir, "..");
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.resolve(from, "..", "..");
}


export function manaPaths(env = process.env, from = HERE) {
  const code = env.MANA_CODE_ROOT || (env.MANA_DASHBOARD_ROOT ? path.dirname(path.resolve(env.MANA_DASHBOARD_ROOT)) : codeRootFrom(from));
  const dashboard = env.MANA_DASHBOARD_ROOT || path.join(code, "dashboard");
  const data = env.MANA_DATA_ROOT || null;
  const vault = env.MANA_VAULT_ROOT || (data ? path.join(data, "vault") : code);
  const place = (name, inData, inDashboard) =>
    env[name] || (data ? path.join(data, ...inData) : path.join(dashboard, ...inDashboard));
  return {
    code,
    dashboard,
    tools: path.join(code, "tools"),
    extensions: env.MANA_EXTENSIONS_DIR || path.join(code, "extensions"),
    data,
    vault,
    db: env.MANA_DB_PATH || (data ? path.join(data, "db", "mana.db") : path.join(dashboard, "db", "mana.db")),
    uploads: place("MANA_UPLOAD_DIR", ["uploads"], ["db", "uploads"]),
    privateBooks: place("MANA_PRIVATE_BOOKS_DIR", ["books"], ["db", "books"]),
    openaiAuth: place("MANA_OPENAI_AUTH_PATH", ["openai-auth.json"], [".openai-auth.json"]),
    proposals: env.MANA_PROPOSAL_DIR || path.join(vault, APP_DATA.proposals),
  };
}

/** For code that runs without the cockpit's move: the new place when it's there or the old one
 * isn't, else the old place. */
export function currentAppDataPath(vault, key) {
  const now = path.join(vault, APP_DATA[key]);
  const before = path.join(vault, LEGACY_APP_DATA[key]);
  return !existsSync(now) && existsSync(before) ? before : now;
}

// For shell scripts: `node mcp/src/paths.js` prints the paths as JSON, `node mcp/src/paths.js <key>` one of
// them, and `node mcp/src/paths.js --app <key>` where the vault keeps that piece of app data now
// (currentAppDataPath).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const p = manaPaths();
  const [first, second] = process.argv.slice(2);
  if (first === "--app") {
    if (!second || !Object.hasOwn(APP_DATA, second)) { console.error(`paths: no app data ${second ?? ""}`.trim()); process.exit(2); }
    console.log(currentAppDataPath(p.vault, second));
  } else if (first) {
    if (!(first in p) || p[first] == null) { console.error(`paths: no ${first}`); process.exit(2); }
    console.log(p[first]);
  } else console.log(JSON.stringify(p, null, 2));
}
