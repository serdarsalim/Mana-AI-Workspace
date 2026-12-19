#!/usr/bin/env node
// Records the backups in a seed file on each app, through the cockpit's
// PATCH /api/office/:id (the same door as the apps_update tool). Run once per
// cockpit after the backups column ships; afterwards agents keep each app's
// list current with apps_update.
//
//   node dashboard/scripts/seed-backups.mjs <seed.json>            dry run: what would change
//   node dashboard/scripts/seed-backups.mjs <seed.json> --apply
//
// The seed file maps an app's name to its backups, as in
// extensions/backups/backups-seed.json (the owner's own list, outside Core).
//
// MANA_COCKPIT_URL picks the cockpit: http://127.0.0.1:7317 on the Pro
// (default), http://127.0.0.1:7417 for dev on the Mac.
import { readFileSync } from "node:fs";

const COCKPIT = process.env.MANA_COCKPIT_URL || "http://127.0.0.1:7317";
const apply = process.argv.includes("--apply");
const seedFile = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (!seedFile) { console.error("usage: seed-backups.mjs <seed.json> [--apply]"); process.exit(2); }
const seed = JSON.parse(readFileSync(seedFile, "utf8"));
delete seed._about;

const norm = (s) => s.toLowerCase().replace(/\s*\(formerly[^)]*\)/, "").trim();
const r = await fetch(`${COCKPIT}/api/office?lean=1`);
if (!r.ok) throw new Error(`GET /api/office: ${r.status}`);
const { apps } = await r.json();

let failed = 0;
for (const [name, backups] of Object.entries(seed)) {
  const app = apps.find((a) => norm(a.name) === norm(name));
  if (!app) { console.log(`✗ ${name}: no such app`); failed++; continue; }
  if (!apply) { console.log(`· ${app.name} (#${app.id}): ${backups.length} backup(s)`); continue; }
  const p = await fetch(`${COCKPIT}/api/office/${app.id}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ backups }),
  });
  if (p.ok) console.log(`✓ ${app.name} (#${app.id}): ${backups.length} backup(s)`);
  else { console.log(`✗ ${app.name}: ${p.status} ${await p.text()}`); failed++; }
}
if (!apply) console.log("Dry run. Add --apply to record them.");
process.exit(failed ? 1 : 0);
