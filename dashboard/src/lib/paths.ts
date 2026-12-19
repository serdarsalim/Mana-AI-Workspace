// Where Mana's code and the owner's data live. This module, and mcp/src/paths.js for the memory
// server, are the only places that work them out (docs/mana-core.md, "Data folder").
//
// Code: dashboard/, mcp/ and tools/ under the code root. Data: the vault, the SQLite DB, uploads,
// the private bookshelf and the OpenAI login under the owner data folder, MANA_DATA_ROOT:
//
//   <data>/vault/              the vault, its own git repo
//   <data>/db/mana.db
//   <data>/uploads/
//   <data>/books/              the private bookshelf
//   <data>/openai-auth.json
//
// With MANA_DATA_ROOT unset, the one-folder layout the owner's production runs: the vault is the code
// root, and the DB, uploads, books and OpenAI login sit inside dashboard/ (the DB file, db/uploads,
// db/books, .openai-auth.json).
//
//   MANA_CODE_ROOT          the code checkout; default: the folder above the dashboard package
//                           this module runs from (src/lib in source, dist/ or dist/scripts built)
//   MANA_DATA_ROOT          the owner data folder above
//   MANA_EXTENSIONS_DIR     the owner's extensions; default: extensions/ under the code root
//   MANA_DASHBOARD_ROOT     the dashboard package; its parent is the code root unless MANA_CODE_ROOT is set
//   MANA_VAULT_ROOT, MANA_DB_PATH, MANA_UPLOAD_DIR, MANA_PRIVATE_BOOKS_DIR,
//   MANA_OPENAI_AUTH_PATH, MANA_PROPOSAL_DIR        one path each, over either layout (tests use them)
//
// Call manaPaths() where a module starts, not once for the whole process: tests set these vars
// before they import the module under test, and each module reads them when it loads.

import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type Env = Record<string, string | undefined>;

export interface ManaPaths {
  /** The code checkout: dashboard/, mcp/, tools/. */
  code: string;
  /** The cockpit package (code): its db/schema.sql, public/, data/, scripts/. */
  dashboard: string;
  /** Every tool's code, manifest, schema, persona and prompts. */
  tools: string;
  /** The owner's extensions, one folder each (MANA_EXTENSIONS_DIR; docs/mana-core.md, "Extensions"). */
  extensions: string;
  /** The owner data folder, or null in the one-folder layout. */
  data: string | null;
  vault: string;
  db: string;
  uploads: string;
  privateBooks: string;
  openaiAuth: string;
  /** Memory proposals the memory server stages for the owner's OK. */
  proposals: string;
}

/** App data inside the vault, vault-relative. apps/ is tracked (the cockpit commits what it saves
 * there); .mana/ is private and gitignored, like the owner file. None of it sits in a code folder,
 * so the code can be removed from the vault without taking data along. Members keep the same
 * layout under users/<slug>/. */
export const APP_DATA = {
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
} as const;
export type AppDataKey = keyof typeof APP_DATA;

/** Where each piece lived inside the code folders before (docs/decisions/0049). The cockpit moves
 * them on start (app-data.ts); code that runs without the cockpit reads the new place first, then
 * this one, until the cockpit has moved it. */
export const LEGACY_APP_DATA: Record<AppDataKey, string> = {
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
};

/** App data the vault repo tracks: the cockpit commits it, and the move is committed too. */
export const isTrackedAppData = (key: AppDataKey): boolean => APP_DATA[key].startsWith("apps/");

/** The folders that hold code, under the code root. */
export const CODE_FOLDERS = ["dashboard", "mcp", "tools"] as const;

/** A root-relative path inside a code folder (tools/grocery/persona.md): code, read from the code root. */
export const isCodePath = (rel: string): boolean =>
  !path.isAbsolute(rel) && (CODE_FOLDERS as readonly string[]).includes(rel.split(/[\\/]/)[0] ?? "");

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The code root seen from a module's folder: the parent of the nearest folder above it with a
 * package.json (the dashboard package, from src/lib, dist/ or dist/scripts alike). */
export function codeRootFrom(from: string): string {
  let dir = from;
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, "package.json"))) return path.resolve(dir, "..");
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return path.resolve(from, "..", "..", "..");
}


export function manaPaths(env: Env = process.env, from: string = HERE): ManaPaths {
  const code = env.MANA_CODE_ROOT || (env.MANA_DASHBOARD_ROOT ? path.dirname(path.resolve(env.MANA_DASHBOARD_ROOT)) : codeRootFrom(from));
  const dashboard = env.MANA_DASHBOARD_ROOT || path.join(code, "dashboard");
  const data = env.MANA_DATA_ROOT || null;
  const vault = env.MANA_VAULT_ROOT || (data ? path.join(data, "vault") : code);
  // One path: its own var, else its place in the data folder, else its place inside dashboard/.
  const place = (name: string, inData: string[], inDashboard: string[]) =>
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

/** One piece of app data in a vault (the owner's, or a member's users/<slug>/ root). */
export const appDataPath = (vault: string, key: AppDataKey): string => path.join(vault, APP_DATA[key]);

/** For code that runs without the cockpit's move: the new place when it's there or the old one
 * isn't, else the old place. */
export function currentAppDataPath(vault: string, key: AppDataKey): string {
  const now = path.join(vault, APP_DATA[key]);
  const before = path.join(vault, LEGACY_APP_DATA[key]);
  return !existsSync(now) && existsSync(before) ? before : now;
}

const real = (p: string): string => { try { return realpathSync(p); } catch { return path.resolve(p); } };

/** The one-folder layout: the vault is the code checkout (the owner's production today). */
export const sharesCodeFolder = (p: ManaPaths): boolean => real(p.vault) === real(p.code);

const inside = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** A file the running app must not write: inside a code folder while the data lives elsewhere.
 * In the one-folder layout the code folders are also the vault, so writes there stay allowed. */
export function isReadOnlyCode(abs: string, p: ManaPaths): boolean {
  if (sharesCodeFolder(p)) return false;
  return CODE_FOLDERS.some((f) => inside(real(abs), path.join(real(p.code), f)));
}
