#!/usr/bin/env node
// The daily check-in with the hub (the Mana that installed this one): who, which release, how the last
// update went, whether the cockpit answers, free disk, errors in the cockpit's log since the last check-in,
// and how often each app was opened in the last day. Counts only, never content.
//
// Reads MANA_HUB_URL, MANA_INSTALL_ID and MANA_INSTALL_TOKEN (the env file). Prints the hub's answer,
// "allowed" or "held", and exits 1 when there is no hub or it can't be reached.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statfsSync, statSync, writeFileSync, openSync, readSync, closeSync } from "node:fs";
import path from "node:path";

const home = process.env.MANA_HOME || path.join(process.env.HOME || "", "mana");
const hub = process.env.MANA_HUB_URL, id = process.env.MANA_INSTALL_ID, token = process.env.MANA_INSTALL_TOKEN;
if (!hub || !id || !token) { console.error("checkin: no hub set up"); process.exit(1); }

const state = path.join(home, "state");
const read = (f, fallback) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return fallback; } };
const update = read(path.join(state, "update.json"), {});
const port = process.env.MANA_DASHBOARD_PORT || "7317";

// The owner's login, from the owner file.
const owner = read(path.join(home, "data", "vault", ".mana", "owner.json"), {}).login || "";

// Errors written to the cockpit's log since the last check-in.
function errorsSinceLast() {
  const log = path.join(state, "cockpit.log"), mark = path.join(state, "checkin.json");
  if (!existsSync(log)) return 0;
  const size = statSync(log).size;
  let from = read(mark, {}).logOffset || 0;
  if (from > size) from = 0; // the log was rotated
  const len = Math.min(size - from, 8 << 20), buf = Buffer.alloc(len);
  const fd = openSync(log, "r"); readSync(fd, buf, 0, len, size - len); closeSync(fd);
  writeFileSync(mark, JSON.stringify({ logOffset: size }) + "\n");
  return buf.toString("utf8").split("\n").filter((l) => /\berror\b/i.test(l)).length;
}

// App opens in the last day, per app.
function appOpens() {
  const db = path.join(home, "data", "db", "mana.db");
  if (!existsSync(db)) return {};
  try {
    const since = Math.floor(Date.now() / 1000) - 86400;
    const rows = execFileSync("sqlite3", ["-readonly", "-separator", "\t", db,
      `SELECT app, COUNT(*) FROM usage_events WHERE action = 'opened' AND at >= ${since} GROUP BY app ORDER BY 2 DESC LIMIT 60`], { encoding: "utf8", timeout: 10_000 });
    const out = {};
    for (const line of rows.trim().split("\n").filter(Boolean)) {
      const [app, n] = line.split("\t");
      if (/^[a-z0-9-]{1,40}$/.test(app)) out[app] = Number(n);
    }
    return out;
  } catch { return {}; }
}

async function cockpitUp() {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/me`, { signal: AbortSignal.timeout(5000) });
    return r.status === 200 || r.status === 401;
  } catch { return false; }
}

const fs = statfsSync(home);
const report = {
  install: id,
  owner,
  version: update.current || "unknown",
  updated: update.last || null,
  disk_free_gb: Math.round((fs.bavail * fs.bsize) / 1e8) / 10,
  cockpit_up: await cockpitUp(),
  errors_24h: errorsSinceLast(),
  apps: appOpens(),
  at: new Date().toISOString(),
};

try {
  const r = await fetch(`${hub.replace(/\/$/, "")}/api/installs/checkin`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(20_000),
  });
  if (r.status === 403) { console.log("held"); console.error("checkin: the hub revoked this install"); process.exit(0); }
  if (!r.ok) { console.error(`checkin: the hub answered ${r.status}`); process.exit(1); }
  const answer = await r.json().catch(() => ({}));
  console.log(answer.updates === "held" ? "held" : "allowed");
} catch (e) {
  console.error(`checkin: ${e.message}`);
  process.exit(1);
}
