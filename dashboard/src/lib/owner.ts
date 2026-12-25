// Who owns this Mana. One file, <vault root>/.mana/owner.json, configures every
// process that reads the vault: the cockpit, the nightly jobs (distill, gardener,
// circle harvest) and the memory server (mcp/src/owner.js reads the same file).
// Each field can be overridden by an env var, for tests and one-off runs.
//
//   {
//     "login": "alex@example.com",      sign-in email (MANA_OWNER_LOGIN); required in production
//     "name": "Alex Doe",                full display name (MANA_OWNER_NAME); default: the login's local part
//     "firstName": "Alex",               how prompts address the owner (MANA_OWNER_FIRST_NAME); default: the name's first word
//     "timeZone": "Europe/Istanbul",     IANA zone for dates and weeks (MANA_OWNER_TZ); default: this machine's, with a warning
//     "household": "Alex and Sam",       who shares grocery and finance (MANA_OWNER_HOUSEHOLD); default: "Alex's household"
//     "memoryServer": "mana",            the name the owner's agents give Mana's memory connection (MANA_MEMORY_SERVER;
//                                        read by the memory server and the inbox dispatcher); default: "mana"
//     "family": ["Sam", "Mia"],          first names of close family; memory recall reads a question naming one as family
//                                        (MANA_OWNER_FAMILY, comma-separated); default: none
//     "cockpitToken": "…",               the memory server sends it as x-mana-token (MANA_COCKPIT_TOKEN)
//     "requireCockpitToken": false,      true: a local request with no user and no token gets 401 (MANA_REQUIRE_COCKPIT_TOKEN=1)
//     "cockpitUrl": "http://…",          where the memory server reaches the cockpit (MANA_COCKPIT_URL); the cockpit ignores it
//     "publicUrl": "https://…",          the cockpit's own address, for OAuth callbacks like LinkedIn's (MANA_PUBLIC_URL)
//     "signInUrl": "https://…",          the address members sign in at (MANA_SIGN_IN_URL); default: publicUrl
//     "blogUrl": "https://…",            the owner's blog that Notes publishes to (MANA_BLOG_URL)
//     "calendar": { "work": "alex@acme.example", "personal": "alex@example.com" }
//                                        the two Google calendars: work is the n8n login's own (primary), personal
//                                        is shared into it (MANA_CALENDAR_WORK, MANA_CALENDAR_PERSONAL)
//     "mail": { "work": "alex@acme.example", "personal": "alex@example.com" }
//                                        the Google account each mailbox has to be signed in to (MANA_MAIL_WORK,
//                                        MANA_MAIL_PERSONAL): mail from another one is refused (lib/mail.ts); default: not checked
//     "ai": { "claude": "subscription", "openai": "chatgpt-login" }
//                                        which AI accounts Mana runs on, and their keys (ai/config.ts has the fields)
//   }
//
// MANA_OWNER_FILE reads another file instead. Production refuses to start
// without a login. Dev (MANA_ENV=dev) runs on a placeholder with a warning,
// since scripts/dev writes dev's own file; tests (MANA_ENV=test) run on a
// placeholder and read no file unless MANA_OWNER_FILE names one.

import fs from "node:fs";
import path from "node:path";
import { AI_KEY_ENV, AiConfigError, resolveAiConfig, type AiConfig } from "./ai/config";
import { manaPaths } from "./paths";

export interface Owner {
  /** Lowercased sign-in email. Rows, members and the Tailscale header are keyed by it. */
  login: string;
  name: string;
  firstName: string;
  timeZone: string;
  /** The configured household, or "<firstName>'s household". */
  household: string;
  /** First names of close family, as written. */
  family: string[];
  /** Null when unset: then no local caller can prove it's the memory server. */
  cockpitToken: string | null;
  requireCockpitToken: boolean;
  /** The cockpit's own address (no trailing slash), or null when unset. */
  publicUrl: string | null;
  /** Where members sign in; publicUrl when unset. */
  signInUrl: string | null;
  /** The owner's blog that Notes publishes to, or null when unset. */
  blogUrl: string | null;
  /** The owner's Google calendar accounts: work is the calendar proxy's own login, personal is shared into it. */
  calendar: { work: string | null; personal: string | null };
  /** The Google account each mailbox has to be signed in to, or null when the owner file doesn't say. */
  mail: { work: string | null; personal: string | null };
  /** Which AI accounts Mana runs on. Its keys are non-enumerable, so serializing the owner leaves them out. */
  ai: AiConfig;
  /** The file it was read from, or null when none was read. */
  file: string | null;
}

export type OwnerMode = "production" | "dev" | "test";

export class OwnerConfigError extends Error {}

export const PLACEHOLDER_LOGIN = "owner@localhost";
const MIN_TOKEN = 24;
const FIELDS = "login (required), name, firstName, timeZone, household, memoryServer, family, cockpitToken, requireCockpitToken, publicUrl, signInUrl, blogUrl, calendar, mail, ai";

type Env = Record<string, string | undefined>;

export interface ResolveOptions {
  env?: Env;
  /** The owner file to read; null reads none. */
  file: string | null;
  mode: OwnerMode;
  /** The machine's zone, used when none is configured. */
  machineTimeZone?: string;
  warn?: (message: string) => void;
}

function text(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function readOwnerFile(file: string | null): Record<string, unknown> {
  if (!file) return {};
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new OwnerConfigError(`Mana can't read the owner file ${file}: ${(e as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new OwnerConfigError(`The owner file ${file} isn't valid JSON: ${(e as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new OwnerConfigError(`The owner file ${file} must hold one JSON object with the fields ${FIELDS}.`);
  }
  return parsed as Record<string, unknown>;
}

function flag(envValue: string | undefined, fileValue: unknown): boolean {
  const v = text(envValue).toLowerCase();
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  return fileValue === true;
}

/** The owner from the file and the env. Throws OwnerConfigError on a missing login (production only) or a bad value. */
export function resolveOwner(o: ResolveOptions): Owner {
  const env = o.env ?? {};
  const warn = o.warn ?? (() => {});
  const fromFile = readOwnerFile(o.file);
  const pick = (envKey: string, key: string): string => text(env[envKey]) || text(fromFile[key]);
  const where = o.file ?? "the owner file";

  let login = pick("MANA_OWNER_LOGIN", "login").toLowerCase();
  if (!login) {
    if (o.mode === "production") {
      throw new OwnerConfigError(
        `Mana can't start: no owner login. Write ${where} with at least {"login": "you@example.com", "name": "Your Name", "timeZone": "Area/City"}. ` +
        `Fields: ${FIELDS}. MANA_OWNER_LOGIN overrides login; tests run with MANA_ENV=test.`,
      );
    }
    if (o.mode === "dev") warn(`dev: no owner login in ${where}; running as ${PLACEHOLDER_LOGIN} (scripts/dev/pull-prod-data.sh writes dev's owner file).`);
    login = PLACEHOLDER_LOGIN;
  }
  if (!/^[^\s@]+@[^\s@]+$/.test(login)) throw new OwnerConfigError(`The owner login "${login}" in ${where} isn't an email address.`);

  const name = pick("MANA_OWNER_NAME", "name") || login.split("@")[0]!;
  const firstName = pick("MANA_OWNER_FIRST_NAME", "firstName") || name.split(/\s+/)[0]!;

  let timeZone = pick("MANA_OWNER_TZ", "timeZone");
  if (timeZone && !isTimeZone(timeZone)) throw new OwnerConfigError(`The owner timeZone "${timeZone}" in ${where} isn't an IANA zone name (like "America/New_York").`);
  if (!timeZone) {
    timeZone = o.machineTimeZone && isTimeZone(o.machineTimeZone) ? o.machineTimeZone : "UTC";
    if (o.mode !== "test") {
      warn(`WARNING: no owner timeZone in ${where}. Dates, days and weeks use this machine's zone (${timeZone}), which is wrong when the owner lives elsewhere. Set "timeZone" to the owner's IANA zone.`);
    }
  }

  const household = pick("MANA_OWNER_HOUSEHOLD", "household") || `${firstName}'s household`;

  const familyRaw: unknown = text(env.MANA_OWNER_FAMILY) ? text(env.MANA_OWNER_FAMILY).split(",") : fromFile.family;
  if (familyRaw !== undefined && !Array.isArray(familyRaw)) throw new OwnerConfigError(`The owner family in ${where} must be a list of first names, like ["Sam", "Mia"].`);
  const family = [...new Set((familyRaw ?? []).map(text).filter(Boolean))];

  const cockpitToken = pick("MANA_COCKPIT_TOKEN", "cockpitToken") || null;
  if (cockpitToken && cockpitToken.length < MIN_TOKEN) throw new OwnerConfigError(`The cockpitToken in ${where} is too short: use at least ${MIN_TOKEN} random characters (openssl rand -hex 32).`);
  const requireCockpitToken = flag(env.MANA_REQUIRE_COCKPIT_TOKEN, fromFile.requireCockpitToken);
  if (requireCockpitToken && !cockpitToken) throw new OwnerConfigError(`requireCockpitToken is on but ${where} sets no cockpitToken, so no local caller could reach the cockpit.`);

  const url = (envKey: string, key: string): string | null => {
    const v = pick(envKey, key).replace(/\/+$/, "");
    if (!v) return null;
    if (!/^https?:\/\/[^\s/]+/i.test(v)) throw new OwnerConfigError(`The owner ${key} "${v}" in ${where} isn't an http(s) address.`);
    return v;
  };
  const publicUrl = url("MANA_PUBLIC_URL", "publicUrl");
  const signInUrl = url("MANA_SIGN_IN_URL", "signInUrl") || publicUrl;
  const blogUrl = url("MANA_BLOG_URL", "blogUrl");

  // The two Google accounts a block names.
  const accounts = (block: "calendar" | "mail", envKeys: { work: string; personal: string }): { work: string | null; personal: string | null } => {
    const raw = fromFile[block];
    const named = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const email = (key: "work" | "personal"): string | null => {
      const v = (text(env[envKeys[key]]) || text(named[key])).toLowerCase();
      if (!v) return null;
      if (!/^[^\s@]+@[^\s@]+$/.test(v)) throw new OwnerConfigError(`The owner ${block}.${key} "${v}" in ${where} isn't an email address.`);
      return v;
    };
    return { work: email("work"), personal: email("personal") };
  };
  const calendar = accounts("calendar", { work: "MANA_CALENDAR_WORK", personal: "MANA_CALENDAR_PERSONAL" });
  const mail = accounts("mail", { work: "MANA_MAIL_WORK", personal: "MANA_MAIL_PERSONAL" });

  let ai: AiConfig;
  try {
    ai = resolveAiConfig({ block: fromFile.ai, env, where, strict: o.mode !== "dev", warn });
  } catch (e) {
    if (e instanceof AiConfigError) throw new OwnerConfigError(e.message);
    throw e;
  }

  return { login, name, firstName, timeZone, household, family, cockpitToken, requireCockpitToken, publicUrl, signInUrl, blogUrl, calendar, mail, ai, file: o.file };
}

export function ownerModeFor(env: Env = process.env): OwnerMode {
  if (env.MANA_ENV === "dev") return "dev";
  if (env.MANA_ENV === "test") return "test";
  return "production";
}

/** Where the owner file lives: MANA_OWNER_FILE, else <vault root>/.mana/owner.json. Tests read none unless named. */
export function ownerFileFor(env: Env = process.env, mode: OwnerMode = ownerModeFor(env)): string | null {
  if (text(env.MANA_OWNER_FILE)) return text(env.MANA_OWNER_FILE);
  if (mode === "test") return null;
  return path.join(manaPaths(env).vault, ".mana", "owner.json");
}

function loadOwner(): Owner {
  const mode = ownerModeFor();
  try {
    const owner = resolveOwner({
      env: process.env,
      file: ownerFileFor(process.env, mode),
      mode,
      machineTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      warn: (m) => console.warn(m),
    });
    // The keys now live on owner.ai only: no child process (a model's shell, an MCP server) inherits them.
    for (const k of AI_KEY_ENV) delete process.env[k];
    return owner;
  } catch (e) {
    if (e instanceof OwnerConfigError && mode !== "test") {
      // Refuse to start: every caller of OWNER runs at startup, before any request.
      console.error(e.message);
      process.exit(78);
    }
    throw e;
  }
}

/** This process's owner, read once when the module first loads. */
export const OWNER: Owner = loadOwner();
