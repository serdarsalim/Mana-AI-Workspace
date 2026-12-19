#!/usr/bin/env node
// The owner's extensions in the server build (docs/mana-core.md, "Extensions").
//
//   node scripts/extensions.mjs gen     write src/extensions.gen.ts: one import per <ext>/server/index.ts
//   node scripts/extensions.mjs link    only the node_modules links (the client's scripts run it)
//   node scripts/extensions.mjs test    run every <ext>/server/**/*.test.ts and <ext>/tests.json's "test" list
//   node scripts/extensions.mjs test office   only <ext>/tests.json's "office" list (pnpm test:office)
//   node scripts/extensions.mjs check   build the server, the client and the client's website build (demo mode)
//                                       against an empty extensions folder and fail when the output holds
//                                       any extension's markers
//
// The folder is MANA_EXTENSIONS_DIR, else extensions/ under the code root (src/lib/paths.ts).
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dashboard = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const code = process.env.MANA_CODE_ROOT || path.dirname(dashboard);
const dir = process.env.MANA_EXTENSIONS_DIR || path.join(code, "extensions");
const names = () => { try { return readdirSync(dir).filter((n) => !n.startsWith(".") && n !== "node_modules" && statSync(path.join(dir, n)).isDirectory()).sort(); } catch { return []; } };
const rel = (abs) => { const r = path.relative(path.join(dashboard, "src"), abs).split(path.sep).join("/"); return r.startsWith(".") ? r : `./${r}`; };

// Extensions import the packages Core has: a node_modules link in the extensions folder to the dashboard's
// (better-sqlite3 for server code), and one in each <ext>/client to the client's (lit, three), lets Node, tsc and
// the bundlers find them from there. Not in git.
function linkTo(at, target) {
  try { lstatSync(at); return; } catch { /* none yet */ }
  symlinkSync(path.relative(path.dirname(at), target), at, "dir");
}
function linkPackages() {
  if (!existsSync(dir)) return;
  linkTo(path.join(dir, "node_modules"), path.join(dashboard, "node_modules"));
  for (const n of names()) {
    const client = path.join(dir, n, "client");
    if (existsSync(client)) linkTo(path.join(client, "node_modules"), path.join(dashboard, "client", "node_modules"));
  }
}

function gen() {
  linkPackages();
  const entries = names().map((n) => path.join(dir, n, "server", "index.ts")).filter(existsSync);
  const lines = [
    "// Written by scripts/extensions.mjs gen before every typecheck, test and build; not in git.",
    'import type { ManaExtension } from "./lib/extension-api";',
    ...entries.map((e, i) => `import e${i} from "${rel(e).replace(/\.ts$/, "")}";`),
    `export const EXTENSIONS: ManaExtension[] = [${entries.map((_, i) => `e${i}`).join(", ")}];`,
    "",
  ].join("\n");
  const file = path.join(dashboard, "src", "extensions.gen.ts");
  if (!existsSync(file) || readFileSync(file, "utf8") !== lines) writeFileSync(file, lines);
}

function walk(d, out = []) {
  for (const n of readdirSync(d)) { const p = path.join(d, n); if (statSync(p).isDirectory()) walk(p, out); else if (n.endsWith(".test.ts")) out.push(p); }
  return out;
}

// Each test runs through a one-line entry inside the dashboard package: unrun keeps a package external only
// when the entry's own folder can resolve it, and better-sqlite3's native binding breaks when it's bundled.
// `test` runs every <ext>/server/**/*.test.ts plus the files <ext>/tests.json lists under "test"; `test <suite>`
// runs only those it lists under that suite (pnpm test:office runs "office"). A .mjs test runs on plain Node.
function test(suite = process.argv[3]) {
  const shims = path.join(dashboard, "node_modules", ".extension-tests");
  mkdirSync(shims, { recursive: true });
  const run = (n, t) => {
    if (t.endsWith(".mjs")) { execFileSync("node", [t], { cwd: dashboard, stdio: "inherit" }); return; }
    const shim = path.join(shims, `${n}--${path.basename(t)}`);
    writeFileSync(shim, `await import(${JSON.stringify(t)});\n`);
    execFileSync("npx", ["unrun", shim], { cwd: dashboard, stdio: "inherit" });
  };
  for (const n of names()) {
    const listed = existsSync(path.join(dir, n, "tests.json")) ? JSON.parse(readFileSync(path.join(dir, n, "tests.json"), "utf8")) : {};
    const server = path.join(dir, n, "server");
    const files = suite ? [] : existsSync(server) ? walk(server).sort() : [];
    for (const t of [...files, ...(listed[suite ?? "test"] ?? []).map((f) => path.join(dir, n, f))]) run(n, t);
  }
}

// What a build without extensions must never contain: each extension lists strings only its own code holds,
// in <extension>/markers.json ({ "server": [...], "client": [...] }).
function markers() {
  const out = { server: [], client: [] };
  for (const n of names()) {
    const f = path.join(dir, n, "markers.json");
    if (!existsSync(f)) continue;
    const m = JSON.parse(readFileSync(f, "utf8"));
    for (const side of ["server", "client"]) for (const s of m[side] ?? []) out[side].push(s);
  }
  return out;
}

function check() {
  const want = markers();
  const empty = mkdtempSync(path.join(os.tmpdir(), "mana-no-ext-"));
  const env = { ...process.env, MANA_EXTENSIONS_DIR: empty, CI: "1" };
  const outServer = mkdtempSync(path.join(os.tmpdir(), "mana-server-"));
  const outClient = mkdtempSync(path.join(os.tmpdir(), "mana-client-"));
  const outSite = mkdtempSync(path.join(os.tmpdir(), "mana-site-"));
  try {
    execFileSync("node", ["scripts/extensions.mjs", "gen"], { cwd: dashboard, env, stdio: "inherit" });
    execFileSync("npx", ["tsdown", "--out-dir", outServer, "--no-clean"], { cwd: dashboard, env, stdio: "inherit" });
    execFileSync("npx", ["vite", "build", "--outDir", outClient, "--emptyOutDir"], { cwd: path.join(dashboard, "client"), env, stdio: "inherit" });
    execFileSync("npx", ["vite", "build", "--mode", "demo", "--outDir", outSite, "--emptyOutDir"], { cwd: path.join(dashboard, "client"), env, stdio: "inherit" });
    const hits = [];
    for (const [label, root] of [["server", outServer], ["client", outClient], ["client", outSite]]) {
      // Built code only: source maps also carry comments, which name things without holding them.
      const files = []; (function w(d) { for (const n of readdirSync(d)) { const p = path.join(d, n); if (statSync(p).isDirectory()) w(p); else if (/\.(m?js|css|html)$/.test(n)) files.push(p); } })(root);
      for (const f of files) { const t = readFileSync(f, "utf8"); for (const m of want[label]) if (t.includes(m)) hits.push(`${root === outSite ? "website" : label}: ${path.relative(root, f)} names "${m}"`); }
    }
    if (hits.length) { console.error(`A build without extensions still holds their code:\n${hits.join("\n")}`); process.exitCode = 1; }
    else console.log(`A build without extensions holds none of their code (${want.server.length + want.client.length} markers checked).`);
  } finally {
    execFileSync("node", ["scripts/extensions.mjs", "gen"], { cwd: dashboard, stdio: "inherit" });
    for (const d of [empty, outServer, outClient, outSite]) rmSync(d, { recursive: true, force: true });
  }
}

const run = { gen, test, check, link: linkPackages }[process.argv[2]];
if (!run) { console.error("usage: extensions.mjs gen|link|test|check"); process.exit(2); }
run();
