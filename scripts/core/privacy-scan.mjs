#!/usr/bin/env node
// The privacy gate: refuses Core while any file in it carries one of the
// owner's private markers (names, emails, hosts, clients, writers). The
// markers live outside Core, in the owner's extensions, so the list itself
// never ships.
//
//   node scripts/core/privacy-scan.mjs              every hit, file:line
//   node scripts/core/privacy-scan.mjs --summary    hits per marker and per folder
//   MANA_PRIVACY_MARKERS=<file>                     another marker list
//
// Marker file: one marker per line, matched case-insensitively as a word
// part; "re:<regex>" for a pattern; "#" starts a comment. Exit 1 on any hit.
// Hits checked by hand and found harmless (a word in a Quran translation, a
// city in a time zone table) go in privacy-allow.txt beside the markers, one
// "<file> <marker>" per line: that marker no longer counts in that file.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const markersFile = process.env.MANA_PRIVACY_MARKERS || path.join(repo, "extensions/privacy-markers.txt");
const summary = process.argv.includes("--summary");

if (!existsSync(markersFile)) {
  console.error(`privacy-scan: no marker list at ${markersFile}`);
  process.exit(2);
}

const lines = (f) => readFileSync(f, "utf8").split("\n").map((l) => l.replace(/\s+#.*$|^#.*$/, "").trim()).filter(Boolean);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const markers = lines(markersFile).map((m) => ({
  name: m,
  re: m.startsWith("re:") ? new RegExp(m.slice(3), "i") : new RegExp(escape(m), "i"),
}));
const allowFile = path.join(path.dirname(markersFile), "privacy-allow.txt");
const allowed = new Set(existsSync(allowFile) ? lines(allowFile) : []);
const paths = lines(path.join(repo, "scripts/core/core-paths.txt"));
const roots = paths.filter((p) => !p.startsWith("!"));
const excluded = paths.filter((p) => p.startsWith("!")).map((p) => p.slice(1));

const files = execFileSync("git", ["ls-files", "-z", "--", ...roots], { cwd: repo, maxBuffer: 1 << 28 })
  .toString().split("\0").filter((f) => f && !excluded.some((x) => f === x || f.startsWith(x)));

const BINARY = /\.(png|jpe?g|webp|gif|ico|glb|gltf|bin|fbx|bvh|mp3|wav|ogg|m4a|woff2?|ttf|otf|zip|gz|br|pdf|sqlite|db)$/i;
const found = [];
for (const f of files) {
  for (const m of markers) if (m.re.test(f)) found.push({ f, line: 0, m: m.name, text: "(file name)" });
  if (BINARY.test(f)) continue;
  let body;
  try { body = readFileSync(path.join(repo, f)); } catch { continue; }
  if (body.includes(0)) continue;
  body.toString("utf8").split("\n").forEach((text, i) => {
    for (const m of markers) if (m.re.test(text)) found.push({ f, line: i + 1, m: m.name, text: text.trim().slice(0, 140) });
  });
}
const hits = found.filter((h) => !allowed.has(`${h.f} ${h.m}`));

if (summary) {
  const by = (key) => Object.entries(hits.reduce((a, h) => ((a[key(h)] = (a[key(h)] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]);
  console.log(`${hits.length} hits in ${new Set(hits.map((h) => h.f)).size} of ${files.length} files\n\nBy marker:`);
  for (const [k, n] of by((h) => h.m)) console.log(`  ${String(n).padStart(6)}  ${k}`);
  console.log("\nBy folder:");
  for (const [k, n] of by((h) => h.f.split("/").slice(0, 2).join("/"))) console.log(`  ${String(n).padStart(6)}  ${k}`);
} else {
  for (const h of hits) console.log(`${h.f}:${h.line}  [${h.m}]  ${h.text}`);
}
if (hits.length) {
  console.error(`privacy-scan: ${hits.length} hits; Core is not clean.`);
  process.exit(1);
}
console.log(`privacy-scan: ${files.length} files, no private markers${found.length ? ` (${found.length} allowed by hand)` : ""}.`);
