#!/usr/bin/env node
// Scrub secrets from the dev sandbox's copy of production data.
//
//   node scripts/dev/scrub.mjs --db <copy.db>     scrub a DB copy in place, then VACUUM
//   node scripts/dev/scrub.mjs --vault <dir>      blank secret-named keys in the vault's JSON
//                                                 files, report token-looking text (names only)
//   node scripts/dev/scrub.mjs --whatsapp <dir>   the WhatsApp watcher's copy: anything that must never
//                                                 come over goes, each draft's approval key is replaced,
//                                                 approve-link keys in the log tail are blanked
//
// Only ever pointed at the sandbox copy (pull-prod-data.sh refuses anything
// else). Prints what it scrubbed by name, never a value. Idempotent: a second
// run finds nothing new.
//
// How it decides, so the rules can be read in one place:
//   - settings-like tables (key/value): a row whose key names a secret
//     (token, secret, password, cookie, credential, api key, webhook, OAuth
//     state) is deleted, so the cockpit sees that integration as never set up
//   - any column whose name names a secret gets a random "dev-scrubbed-…" value
//     (keeps NOT NULL and UNIQUE happy; guest invite and session cookies stop
//     matching production's)
//   - JSON stored in any text column: secret-named keys are blanked
//   - columns that only sound like secrets (session ids, dedup keys, token
//     counts) are kept and listed with the reason
//   - free text that merely contains a token-looking string is reported, not changed

import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Name segments that mean "this holds a secret". Plurals like "tokens"
// (tokens_in, tokensOut) are counts, not secrets, so they don't match.
// "authorization" isn't here on purpose: in the memory store it's the
// governance note saying who allowed a memory, not an HTTP credential (a
// real "Bearer …" value is still caught by TOKEN_VALUE).
const SECRET_SEGMENTS = new Set(["token", "secret", "password", "passwd", "pwd", "cookie", "credential", "credentials", "apikey", "bearer", "otp"]);
const SECRET_JOINED = /(api_?key|access_?token|refresh_?token|id_?token|client_?secret|private_?key|webhook_?(url|secret)|session_?secret)/i;
// Settings keys: also webhook URLs (they carry n8n's address) and OAuth state.
const SECRET_SETTING = /(token|secret|password|passwd|cookie|credential|api[_.-]?key|bearer|private[_.-]?key|webhook|oauth|(^|[._:])state$|li_state)/i;
// Sound like secrets, aren't: listed as kept so the call is visible.
const LOOKALIKE_SEGMENTS = new Set(["session", "key", "auth", "hash", "tokens"]);
// Values that look like a credential on their own.
const TOKEN_VALUE = /(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}|\bsk-[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b|\bAQ[A-Za-z0-9_-]{100,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/-]{20,})/;

const segments = (name) => String(name).replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const isSecretName = (name) => SECRET_JOINED.test(name) || segments(name).some((s) => SECRET_SEGMENTS.has(s));
const lookalike = (name) => !isSecretName(name) && segments(name).some((s) => LOOKALIKE_SEGMENTS.has(s));
const fresh = () => `dev-scrubbed-${randomBytes(12).toString("hex")}`;

/** Blank secret-named keys in parsed JSON. Returns the dotted paths it blanked. */
function scrubJson(value, at = "$", hits = []) {
  if (Array.isArray(value)) value.forEach((v, i) => scrubJson(v, `${at}[${i}]`, hits));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (isSecretName(k) && v !== "" && v != null && typeof v !== "object") { value[k] = ""; hits.push(`${at}.${k}`); }
      else scrubJson(v, `${at}.${k}`, hits);
    }
  }
  return hits;
}
const parseJson = (s) => {
  if (typeof s !== "string" || !/^\s*[[{]/.test(s)) return undefined;
  try { return JSON.parse(s); } catch { return undefined; }
};

function scrubDb(file) {
  const Database = createRequire(path.join(repo, "dashboard", "package.json"))("better-sqlite3");
  const db = new Database(file);
  const report = { deletedSettings: [], randomized: [], jsonFields: [], kept: [], freeText: [] };
  // Real tables only: not virtual (FTS) tables, and not their shadow tables
  // (messages_fts_data, _idx, …), which SQLite won't let anyone write. They
  // index text that's already in the real tables.
  const all = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  const virtual = all.filter((t) => /CREATE\s+VIRTUAL/i.test(t.sql || "")).map((t) => t.name);
  const tables = all.filter((t) => !virtual.includes(t.name) && !virtual.some((v) => t.name.startsWith(`${v}_`)));
  const quote = (id) => `"${String(id).replace(/"/g, '""')}"`;

  db.transaction(() => {
    for (const { name: table } of tables) {
      const cols = db.prepare(`PRAGMA table_info(${quote(table)})`).all();
      const names = cols.map((c) => c.name);

      // key/value tables: settings and the like
      const keyCol = ["key", "k"].find((n) => names.includes(n));
      const valueCol = ["value", "v", "val"].find((n) => names.includes(n));
      if (keyCol && valueCol) {
        for (const row of db.prepare(`SELECT rowid AS _r, ${quote(keyCol)} AS k, ${quote(valueCol)} AS v FROM ${quote(table)}`).all()) {
          const key = String(row.k);
          if (row.v == null || row.v === "") continue;
          if (SECRET_SETTING.test(key) || (typeof row.v === "string" && TOKEN_VALUE.test(row.v) && !/\s/.test(row.v.trim()))) {
            db.prepare(`DELETE FROM ${quote(table)} WHERE rowid = ?`).run(row._r);
            report.deletedSettings.push(`${table}: ${key}`);
          }
        }
      }

      for (const col of cols) {
        if (col.name === keyCol && valueCol) continue;
        if (isSecretName(col.name)) {
          const n = db.prepare(`SELECT count(*) AS n FROM ${quote(table)} WHERE ${quote(col.name)} IS NOT NULL AND ${quote(col.name)} != ''`).get().n;
          if (!n) continue;
          if (/INT|REAL|NUM/i.test(col.type || "")) { report.kept.push(`${table}.${col.name} (numeric, ${n} rows: not a credential value)`); continue; }
          const upd = db.prepare(`UPDATE ${quote(table)} SET ${quote(col.name)} = ? WHERE rowid = ?`);
          for (const r of db.prepare(`SELECT rowid AS _r FROM ${quote(table)} WHERE ${quote(col.name)} IS NOT NULL AND ${quote(col.name)} != ''`).all()) upd.run(fresh(), r._r);
          report.randomized.push(`${table}.${col.name} (${n} rows)`);
          continue;
        }
        if (lookalike(col.name)) report.kept.push(`${table}.${col.name} (an id, count or lookup key, not a credential)`);
        if (!/TEXT|CHAR|CLOB|^$/i.test(col.type || "")) continue;

        // JSON with secret-named fields, and token-looking free text
        let jsonRows = 0, textRows = 0, upd = null;
        const fieldNames = new Set();
        for (const r of db.prepare(`SELECT rowid AS _r, ${quote(col.name)} AS v FROM ${quote(table)} WHERE typeof(${quote(col.name)}) = 'text'`).all()) {
          const parsed = parseJson(r.v);
          if (parsed !== undefined) {
            const hits = scrubJson(parsed);
            if (hits.length) { (upd ??= db.prepare(`UPDATE ${quote(table)} SET ${quote(col.name)} = ? WHERE rowid = ?`)).run(JSON.stringify(parsed), r._r); jsonRows++; hits.forEach((h) => fieldNames.add(h.replace(/\[\d+\]/g, "[]"))); continue; }
          }
          // Inline images (data: URLs, SVG) are base64 soup, not credentials.
          if (!/^\s*(data:|<svg)/i.test(r.v) && TOKEN_VALUE.test(r.v)) textRows++;
        }
        if (jsonRows) report.jsonFields.push(`${table}.${col.name} ${[...fieldNames].join(", ")} (${jsonRows} rows)`);
        if (textRows) report.freeText.push(`${table}.${col.name} (${textRows} rows)`);
      }
    }
  })();

  const ok = db.prepare("PRAGMA integrity_check").get();
  // Deleted values linger in free pages until the file is rewritten.
  db.exec("VACUUM");
  db.close();
  if (Object.values(ok)[0] !== "ok") throw new Error(`integrity check failed on ${file}`);
  return report;
}

function scrubVault(dir) {
  const report = { jsonFields: [], tokenFiles: [] };
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!e.isFile() || fs.statSync(abs).size > 5 * 1024 * 1024) continue;
      const rel = path.relative(dir, abs);
      const text = fs.readFileSync(abs, "utf8");
      if (rel.endsWith(".json")) {
        const parsed = parseJson(text);
        if (parsed !== undefined) {
          const hits = scrubJson(parsed);
          if (hits.length) { fs.writeFileSync(abs, JSON.stringify(parsed, null, 2) + "\n"); report.jsonFields.push(`${rel} ${[...new Set(hits.map((h) => h.replace(/\[\d+\]/g, "[]")))].join(", ")}`); continue; }
        }
      }
      // Caches of embedding vectors are number soup that trips the patterns.
      if (!rel.split(path.sep).includes(".cache") && TOKEN_VALUE.test(text)) report.tokenFiles.push(rel);
    }
  };
  walk(dir);
  return report;
}

// The WhatsApp watcher's copy (dev-data/whatsapp, for dev's copy of the watcher). The pull names its files one
// by one, so its env file (the secrets), the Chrome profile (the linked session), the approval bot's offset and
// voice audio never come over; any that turns up anyway is removed here. Each draft's approval key becomes a
// fresh one (dev's approve links work with dev's keys; production's stay on the Pro), a line that doesn't parse
// goes with its key, and approve-link keys and bot tokens in the log tail are blanked.
const NEVER_COPIED = ["env", "profile", "work/approvals.json", "work/voice", "google-service-account.json", "mcp.json", "fixture.json"];

function scrubWhatsapp(dir) {
  const report = { removed: [], draftKeys: 0, droppedLines: 0, logKeys: 0, tokenFiles: [] };
  for (const rel of NEVER_COPIED) {
    const abs = path.join(dir, rel);
    if (fs.existsSync(abs)) { fs.rmSync(abs, { recursive: true, force: true }); report.removed.push(rel); }
  }
  const drafts = path.join(dir, "work", "drafts.jsonl");
  if (fs.existsSync(drafts)) {
    const kept = [];
    for (const line of fs.readFileSync(drafts, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const d = parseJson(line);
      if (!d || typeof d !== "object" || Array.isArray(d)) { report.droppedLines++; continue; }
      if ("key" in d) { d.key = randomBytes(16).toString("hex"); report.draftKeys++; }
      kept.push(JSON.stringify(d));
    }
    fs.writeFileSync(drafts, kept.length ? `${kept.join("\n")}\n` : "", { mode: 0o600 });
    fs.chmodSync(drafts, 0o600);
  }
  const logFile = path.join(dir, "watcher.log");
  if (fs.existsSync(logFile)) {
    const text = fs.readFileSync(logFile, "utf8")
      .replace(/([?&]k=)[0-9a-f]{32}/g, (_, at) => { report.logKeys++; return `${at}${"0".repeat(32)}`; })
      .replace(/\bbot\d{5,}:[A-Za-z0-9_-]{20,}/g, () => { report.logKeys++; return "bot<scrubbed>"; });
    fs.writeFileSync(logFile, text, { mode: 0o600 });
    fs.chmodSync(logFile, 0o600);
  }
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile() && TOKEN_VALUE.test(fs.readFileSync(abs, "utf8"))) report.tokenFiles.push(path.relative(dir, abs));
    }
  };
  walk(dir);
  return report;
}

function print(title, items, empty = "none") {
  console.log(`  ${title}: ${items.length ? "" : empty}`);
  for (const i of items) console.log(`    - ${i}`);
}

const [flag, target] = process.argv.slice(2);
if (!target || !["--db", "--vault", "--whatsapp"].includes(flag)) {
  console.error("usage: scrub.mjs --db <copy.db> | --vault <dir> | --whatsapp <dir>");
  process.exit(2);
}
const abs = path.resolve(target);
if (abs.startsWith("/Volumes/") || abs.startsWith(repo + path.sep)) {
  console.error(`scrub: refusing ${abs}: only the dev sandbox's copies get scrubbed`);
  process.exit(2);
}
if (flag === "--db") {
  const r = scrubDb(abs);
  console.log("DB scrub (names only, no values):");
  print("settings deleted", r.deletedSettings);
  print("columns given random values", r.randomized);
  print("JSON fields blanked", r.jsonFields);
  print("kept on purpose", r.kept);
  print("free text that looks like a token (left as is)", r.freeText);
} else if (flag === "--whatsapp") {
  const r = scrubWhatsapp(abs);
  console.log("WhatsApp scrub (names only, no values):");
  print("never copied, removed", r.removed);
  console.log(`  draft approval keys replaced: ${r.draftKeys}${r.droppedLines ? ` (${r.droppedLines} line(s) that didn't parse dropped)` : ""}`);
  console.log(`  keys and tokens blanked in the log tail: ${r.logKeys}`);
  print("files with token-looking text (left as is)", r.tokenFiles);
} else {
  const r = scrubVault(abs);
  console.log("Vault scrub (names only, no values):");
  print("JSON fields blanked", r.jsonFields);
  print("files with token-looking text (left as is)", r.tokenFiles);
}
