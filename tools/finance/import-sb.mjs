#!/usr/bin/env node
// One-off importer: Simplify Budget (Google Sheet CSV export) → Mana finance.
//
// The owner exports their SB sheet tabs to CSV (File → Download → CSV, one per tab),
// drops them in a folder, and this maps the rows into the finance tool via the
// cockpit API. Dependency-free (Node built-in fetch + fs). It posts through the
// same endpoints the UI/keeper use, so FX derive-on-read, category creation,
// etc. all apply.
//
// Usage:
//   node tools/finance/import-sb.mjs --dir ./sb-export --currency MYR [--dry-run] [--cockpit URL]
//
// Expected files in --dir (any subset; names matched case-insensitively, the
// "expenses"/"income"/"networth"/"recurring" substring is what matters):
//   expenses.csv, income.csv, net-worth.csv, recurring.csv
//
// IMPORTANT: run with --dry-run FIRST. It prints the detected column mapping and
// a few sample rows without writing anything. If a column is misdetected, set it
// explicitly in the MAPPING_OVERRIDES block below, then run for real.
//
// All amounts are tagged with --currency (your SB data is single-currency).
// Derive-on-read converts to your base currency at each row's historical rate.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// ── args ──
const args = process.argv.slice(2);
const getArg = (flag, def = null) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const DIR = getArg("--dir");
const CURRENCY = (getArg("--currency", "") || "").toUpperCase();
const DRY = args.includes("--dry-run");
const COCKPIT = (getArg("--cockpit", "http://127.0.0.1:7317")).replace(/\/$/, "");

if (!DIR || !CURRENCY) {
  console.error("Usage: node import-sb.mjs --dir <folder> --currency <CODE> [--dry-run] [--cockpit URL]");
  process.exit(1);
}

// Override fuzzy detection if a column is misdetected. Keyed by file kind, then
// by our field → the exact CSV header name. Leave empty to use fuzzy matching.
const MAPPING_OVERRIDES = {
  expenses: {}, // e.g. { date: "Date", amount: "Amount", category: "Category", name: "Description", notes: "Notes" }
  income: {},   // e.g. { date: "Date", amount: "Amount", name: "Name", source: "Source" }
  networth: {}, // e.g. { date: "Date", asset: "Asset", name: "Name", amount: "Amount", type: "Type" }
  recurring: {},// e.g. { name: "Name", amount: "Amount", category: "Category", frequency: "Frequency", start: "Start", type: "Type" }
};

// Fuzzy header → field. First matching keyword wins.
const FIELD_KEYWORDS = {
  date: ["date", "month", "day"],
  amount: ["amount", "value", "total", "sum"],
  category: ["category", "zategory"],
  name: ["name", "description", "desc", "label", "item", "merchant", "payee"],
  account: ["account", "from", "wallet"],
  source: ["source", "from"],
  notes: ["notes", "note", "memo"],
  asset: ["asset", "account", "holding"],
  type: ["type"],
  frequency: ["frequency", "freq", "interval", "recurrence"],
  start: ["start", "begin"],
};

// ── tiny CSV parser (handles quotes, commas, CRLF) ──
function parseCSV(text) {
  const rows = [];
  let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (c === "\r") { /* skip */ }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

// Find the header row: the first row where >=2 cells look like field headers.
function toRecords(rows) {
  if (!rows.length) return { headers: [], records: [] };
  let headerIdx = 0;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const nonEmpty = rows[i].filter((c) => c.trim() !== "").length;
    if (nonEmpty >= 2) { headerIdx = i; break; }
  }
  const headers = rows[headerIdx].map((h) => h.trim());
  const records = rows.slice(headerIdx + 1).map((r) => {
    const o = {};
    headers.forEach((h, i) => { o[h] = (r[i] ?? "").trim(); });
    return o;
  });
  return { headers, records };
}

function detectMapping(headers, kind) {
  const map = { ...MAPPING_OVERRIDES[kind] };
  for (const [field, keywords] of Object.entries(FIELD_KEYWORDS)) {
    if (map[field]) continue;
    const hit = headers.find((h) => keywords.some((k) => h.toLowerCase().includes(k)));
    if (hit) map[field] = hit;
  }
  return map;
}

function normalizeDate(raw) {
  if (!raw) return null;
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // "1-Jul-2025" / "1 Jul 2025" / "Jul 2025" / "01/15/2026"
  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  let m = s.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{4})$/);
  if (m) return `${m[3]}-${String(months[m[2].toLowerCase()]).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = s.match(/^([A-Za-z]{3})[A-Za-z]*[-\s](\d{4})$/); // "Jul 2025" → 15th
  if (m) return `${m[2]}-${String(months[m[1].toLowerCase()]).padStart(2, "0")}-15`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); // MM/DD/YYYY
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  const d = new Date(s);
  if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return null;
}

function parseAmount(raw) {
  if (raw == null) return NaN;
  const n = Number(String(raw).replace(/[^0-9.\-]/g, ""));
  return n;
}

async function post(pathname, body) {
  if (DRY) return { id: "(dry)" };
  const r = await fetch(`${COCKPIT}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${pathname} → ${r.status} ${await r.text()}`);
  return r.json();
}

function findFile(kind) {
  const f = readdirSync(DIR).find((n) => n.toLowerCase().includes(kind) && n.toLowerCase().endsWith(".csv"));
  return f ? path.join(DIR, f) : null;
}

async function importTxns(kind, type) {
  const file = findFile(kind === "expense" ? "expense" : "income");
  if (!file) { console.log(`[${kind}] no CSV found, skipping`); return 0; }
  const { headers, records } = toRecords(parseCSV(readFileSync(file, "utf8")));
  const map = detectMapping(headers, kind === "expense" ? "expenses" : "income");
  console.log(`\n[${kind}] ${path.basename(file)} — ${records.length} rows`);
  console.log(`  headers: ${headers.join(" | ")}`);
  console.log(`  mapping: ${JSON.stringify(map)}`);
  let n = 0, skipped = 0;
  for (const rec of records) {
    const date = normalizeDate(rec[map.date]);
    const amount = parseAmount(rec[map.amount]);
    if (!date || !Number.isFinite(amount) || amount <= 0) { skipped++; continue; }
    const body = { type, amount, currency: CURRENCY, date, name: rec[map.name] || null };
    if (type === "expense" && map.category) body.category = rec[map.category] || null;
    if (type === "income" && map.source) body.source = rec[map.source] || null;
    if (map.notes && rec[map.notes]) body.notes = rec[map.notes];
    if (n < 3) console.log(`  e.g. ${JSON.stringify(body)}`);
    await post("/api/finance/transaction", body);
    n++;
  }
  console.log(`  imported ${n}, skipped ${skipped}`);
  return n;
}

async function main() {
  console.log(`Import from ${DIR}  ·  currency=${CURRENCY}  ·  ${DRY ? "DRY RUN (no writes)" : "LIVE"}  ·  ${COCKPIT}`);
  await importTxns("expense", "expense");
  await importTxns("income", "income");
  // Net worth + recurring: mapping locks once we see the real CSV shape. The
  // hooks are here; fill MAPPING_OVERRIDES.networth / .recurring after a dry run.
  if (findFile("worth")) console.log("\n[networth] CSV present — finalize MAPPING_OVERRIDES.networth from the dry-run headers, then enable.");
  if (findFile("recurring")) console.log("\n[recurring] CSV present — finalize MAPPING_OVERRIDES.recurring from the dry-run headers, then enable.");
  console.log(`\nDone.${DRY ? " (dry run — re-run without --dry-run to write)" : ""}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
