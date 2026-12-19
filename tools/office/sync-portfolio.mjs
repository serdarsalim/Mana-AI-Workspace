#!/usr/bin/env node
// Office auto-sync. Runs on the owner's laptop (where ~/my-portfolio lives),
// pushes into Mana's office catalog over the cockpit HTTP API — the same
// /api/office endpoints the MCP tools wrap. The Pro can't see the laptop's
// disk, so the scan has to originate here and push out. launchd runs a local
// copy through mana-office-sync (see that wrapper for why).
//
// Sync semantics (deliberately conservative):
//   - New app dir  → add it (status active, goal left blank for the owner).
//   - Known app    → fill ONLY blank auto-fields (purpose/stack/repo). Never
//                    overwrites goal, status, name, or a purpose you edited.
//   - Removed dir  → left alone (archiving stays manual). No deletes.
// So the automation does the grunt work and your manual edits always win.
//
// Usage:  node sync-portfolio.mjs [--dry]
// Env:    OFFICE_PORTFOLIO_DIR (default ~/my-portfolio)
//         OFFICE_COCKPIT_URL   (default MANA_COCKPIT_URL, which the wrapper sets)

import { readdir, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";

const run = promisify(execFile);

const PORTFOLIO = process.env.OFFICE_PORTFOLIO_DIR || path.join(os.homedir(), "my-portfolio");
const COCKPIT = (process.env.OFFICE_COCKPIT_URL || process.env.MANA_COCKPIT_URL || "").replace(/\/$/, "");
if (!COCKPIT) { console.error("office-sync: set OFFICE_COCKPIT_URL or MANA_COCKPIT_URL to the cockpit's address"); process.exit(1); }
const DRY = process.argv.includes("--dry");

// Most apps are children of ~/my-portfolio. A few standalone workspaces live
// elsewhere (e.g. ~/infra, the ops/OpenClaw/n8n home) — each is ITSELF one app,
// not a parent of apps. List their absolute dirs here (comma-separated env to
// override) so they're catalogued and kept current like everything else.
const EXTRA_APP_DIRS = (process.env.OFFICE_EXTRA_DIRS || path.join(os.homedir(), "infra"))
  .split(",").map((s) => s.trim()).filter(Boolean);

const IGNORE = new Set(["node_modules", ".git", ".DS_Store", "dist", "build", ".next"]);

async function readJson(p) {
  try { return JSON.parse(await readFile(p, "utf8")); } catch { return null; }
}

// Derive a one-line purpose: package.json description, else the first real
// prose line of the README (skip headings, badges, blank lines).
async function derivePurpose(dir, pkg) {
  if (pkg?.description) return pkg.description.trim();
  for (const name of ["README.md", "readme.md", "README.MD"]) {
    const rp = path.join(dir, name);
    if (!existsSync(rp)) continue;
    const text = await readFile(rp, "utf8").catch(() => "");
    let inCode = false;
    for (let line of text.split("\n")) {
      line = line.trim();
      if (line.startsWith("```")) { inCode = !inCode; continue; } // toggle code fence
      if (inCode) continue;                                       // skip code contents
      // Only the intro counts: stop at the first section heading ("## ..."),
      // so "Getting Started"/"Installation" boilerplate never becomes a purpose.
      if (/^##\s/.test(line)) break;
      if (!line || line.startsWith("#") || line.startsWith("![") || line.startsWith("[!")) continue;
      if (/^copyright/i.test(line) || /all rights reserved/i.test(line)) continue;
      if (/this is a .*project bootstrapped/i.test(line)) continue;
      // strip simple markdown emphasis
      return line.replace(/[*_`]/g, "").slice(0, 200);
    }
  }
  return null;
}

// Derive a short stack string from deps + marker files.
async function deriveStack(dir, pkg) {
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  const has = (n) => n in deps;
  const parts = [];
  if (has("next")) parts.push("Next.js");
  else if (has("vite")) parts.push("Vite");
  else if (has("react")) parts.push("React");
  if (has("@supabase/supabase-js")) parts.push("Supabase");
  if (has("@prisma/client") || has("prisma")) parts.push("Prisma");
  if (has("@neondatabase/serverless")) parts.push("Neon");
  if (existsSync(path.join(dir, "requirements.txt")) || existsSync(path.join(dir, "pyproject.toml"))) parts.push("Python");
  if (existsSync(path.join(dir, "docker-compose.yml")) || existsSync(path.join(dir, "Dockerfile"))) parts.push("Docker");
  return parts.length ? parts.slice(0, 3).join(" + ") : null;
}

async function deriveRepo(dir) {
  try {
    const { stdout } = await run("git", ["-C", dir, "remote", "get-url", "origin"], { timeout: 4000 });
    return stdout.trim() || null;
  } catch { return null; }
}

// Pull the app's own logo straight from its files and inline it as a data URL.
// App icons live in too many spots and under too many names for a fixed path
// list (favicon.ico, src/app/icon.png, icons/icon.svg, public/logo.webp,
// egitim-irlanda-favicon.png, AppIcon.png …), so instead we scan the
// conventional dirs SHALLOWLY (never node_modules/.next/dist/worktrees) and
// score every icon-looking file. A file wins on, in order: which dir it sits in
// (app/ identity beats a mixed assets/ folder), what its name signals
// (favicon/app-icon represent THE app; "logo" can be a partner's mark), then
// file type (svg > png > webp > ico). Capped so a row stays a thumbnail.
const ICON_MIME = { ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };
const ICON_EXT_RANK = { ".svg": 5, ".png": 4, ".webp": 3, ".ico": 2, ".jpg": 1, ".jpeg": 1 };
// Dirs to look in, most app-defining first. "" is the app root (catches a bare
// AppIcon.png). Each is read shallowly so nested asset folders (e.g.
// public/images/universities/*) never leak in.
const ICON_DIRS = ["app", "src/app", "public", "icons", "static", "src/assets", "assets/brand", ""];
// Name → weight. A file must match one of these to count as an icon at all.
const ICON_NAME_RANK = [
  [/favicon/i, 5], [/app[-_]?icon/i, 5], [/(^|[-_])icon([-_.]|$)/i, 4], [/logo/i, 3], [/brand/i, 2],
];
// Reject decorations and OTHER brands' marks that share an icon-ish name.
const ICON_NAME_NEG = /(scrim|placeholder|[-_]mark|sprite|universit|telegram|gemini|claude|chatgpt|openclaw)/i;
// 300KB catches chunky multi-res .ico homepage favicons; most are far smaller.
// Stored as base64 in the row, but /api/office hands out a cached byte route
// (/api/office/:id/icon?v=hash), so the list JSON doesn't carry the bytes.
const ICON_MAX_BYTES = 300 * 1024;

async function deriveIcon(dir) {
  let best = null; // { fp, score }
  for (let di = 0; di < ICON_DIRS.length; di++) {
    const sub = path.join(dir, ICON_DIRS[di]);
    let entries;
    try { entries = await readdir(sub, { withFileTypes: true }); } catch { continue; }
    const dirRank = ICON_DIRS.length - di; // earlier dir → higher
    for (const e of entries) {
      if (!e.isFile()) continue;
      if (ICON_NAME_NEG.test(e.name)) continue;
      const ext = path.extname(e.name).toLowerCase();
      const extRank = ICON_EXT_RANK[ext];
      if (!extRank) continue;
      const nameRank = ICON_NAME_RANK.find(([rx]) => rx.test(e.name))?.[1];
      if (!nameRank) continue;
      const score = dirRank * 100 + nameRank * 10 + extRank;
      if (!best || score > best.score) best = { fp: path.join(sub, e.name), score };
    }
  }
  if (!best) return null;
  try {
    const s = await stat(best.fp);
    if (!s.isFile() || s.size === 0 || s.size > ICON_MAX_BYTES) return null;
    const mime = ICON_MIME[path.extname(best.fp).toLowerCase()];
    if (!mime) return null;
    const buf = await readFile(best.fp);
    return `data:${mime};base64,${buf.toString("base64")}`;
  } catch { return null; }
}

// Capture the repo's markdown so the cockpit (which can't see the laptop's disk)
// can show "what docs exist + what the agents are told". We list every .md at
// the repo root and one level into docs/, and inline the CONTENT of each so the
// cockpit can open any of them — capped per-doc and by file count below.
const DOC_CONTENT_MAX = 16 * 1024; // per-doc content cap (chars)
const DOC_MAX_FILES = 40; // ceiling on listed files, so a docs-heavy repo can't bloat the row
async function docUpdatedAt(dir, file, modifiedAt) {
  try {
    // A clean checkout's mtime may be the day it was cloned. Use Git's
    // date for the most recent change, and the file date for local edits.
    await run("git", ["-C", dir, "diff", "--quiet", "HEAD", "--", file], { timeout: 4000 });
    const { stdout } = await run("git", ["-C", dir, "log", "-1", "--format=%cI", "--", file], { timeout: 4000 });
    if (stdout.trim()) return new Date(stdout.trim()).toISOString();
  } catch {}
  return modifiedAt.toISOString();
}

async function markdownFiles(dir) {
  const found = []; // repo-relative paths
  try {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isFile() && /\.md$/i.test(e.name)) found.push(e.name);
    }
  } catch { return []; }
  try {
    for (const e of await readdir(path.join(dir, "docs"), { withFileTypes: true })) {
      if (e.isFile() && /\.md$/i.test(e.name)) found.push(`docs/${e.name}`);
    }
  } catch {}
  return found.sort();
}

async function deriveDocs(dir) {
  const dirs = [{ source: dir, prefix: "" }];
  // A portfolio entry can group separate repositories, such as Contact
  // Point's extension and platform. Keep the repo name in each document path.
  if (!existsSync(path.join(dir, ".git"))) {
    const children = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const child of children.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!child.isDirectory() || child.name.startsWith(".") || IGNORE.has(child.name)) continue;
      const source = path.join(dir, child.name);
      if (existsSync(path.join(source, ".git"))) dirs.push({ source, prefix: `${child.name}/` });
    }
  }
  const docs = [];
  for (const { source, prefix } of dirs) {
    if (docs.length === DOC_MAX_FILES) break;
    for (const file of (await markdownFiles(source)).slice(0, DOC_MAX_FILES - docs.length)) {
      const localPath = path.join(source, file);
      try {
        const [text, info] = await Promise.all([readFile(localPath, "utf8"), stat(localPath)]);
        const updatedAt = await docUpdatedAt(source, file, info.mtime);
        docs.push({ file: prefix + file, updatedAt, ...(text.trim() ? { content: text.slice(0, DOC_CONTENT_MAX) } : {}) });
      } catch {}
    }
  }
  return docs;
}

function capturedDocs(docs, previous = []) {
  const prior = new Map((previous ?? []).map((d) => [d.file, d]));
  const now = new Date().toISOString();
  return docs.map((doc) => {
    const old = prior.get(doc.file);
    const unchanged = old?.content === doc.content && old?.updatedAt === doc.updatedAt;
    return { ...doc, capturedAt: (unchanged && old.capturedAt) || now };
  });
}

// A dir counts as an app if it looks like a project. README/AGENTS alone is
// enough — ~/infra is a real workspace with no package.json or git remote.
function looksLikeProject(dir) {
  return existsSync(path.join(dir, "package.json")) ||
    existsSync(path.join(dir, ".git")) ||
    existsSync(path.join(dir, "README.md")) ||
    existsSync(path.join(dir, "AGENTS.md"));
}

// Build one catalog app object from a project directory.
async function buildApp(dir, name, relPath) {
  const pkg = await readJson(path.join(dir, "package.json"));
  return {
    name,
    path: relPath,
    purpose: await derivePurpose(dir, pkg),
    stack: await deriveStack(dir, pkg),
    repo: await deriveRepo(dir),
    icon: await deriveIcon(dir),
    docs: await deriveDocs(dir),
  };
}

async function catalogApps(dir, name, relPath, existing) {
  // A repo may move under a workspace wrapper while its catalog row still
  // carries the project note, status and handoffs. Keep that row as the
  // project's home and include the wrapper's repository-qualified docs there.
  const children = existsSync(path.join(dir, ".git")) ? [] : existing.filter((app) =>
    app.path && path.dirname(app.path) === relPath && existsSync(path.join(dir, path.basename(app.path), ".git")));
  const primary = children.find((app) => app.name.toLowerCase() === name.toLowerCase());
  const apps = [await buildApp(dir, name, primary?.path ?? relPath)];
  for (const child of children) {
    if (child === primary) continue;
    apps.push(await buildApp(path.join(dir, path.basename(child.path)), child.name, child.path));
  }
  return apps;
}

async function scan(existing) {
  const apps = [];
  // Children of ~/my-portfolio: each subdir is its own app.
  for (const e of await readdir(PORTFOLIO, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith(".") || IGNORE.has(e.name)) continue;
    const dir = path.join(PORTFOLIO, e.name);
    if (!looksLikeProject(dir)) continue;
    apps.push(...await catalogApps(dir, e.name, `my-portfolio/${e.name}`, existing));
  }
  // Standalone workspaces outside my-portfolio (each is itself one app).
  for (const dir of EXTRA_APP_DIRS) {
    if (!existsSync(dir) || !looksLikeProject(dir)) continue;
    apps.push(...await catalogApps(dir, path.basename(dir), path.relative(os.homedir(), dir), existing));
  }
  return apps;
}

async function api(method, p, body) {
  const res = await fetch(`${COCKPIT}${p}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`${method} ${p} → ${res.status}`);
  return res.json().catch(() => ({}));
}

async function main() {
  const { apps: existing } = await api("GET", "/api/office");
  const scanned = await scan(existing);
  const byPath = new Map(existing.map((a) => [a.path, a]));

  let added = 0, filled = 0, unchanged = 0;
  for (const app of scanned) {
    const cur = byPath.get(app.path);
    if (!cur) {
      if (DRY) console.log(`+ add   ${app.name}  (${app.stack || "?"})  ${app.icon ? "[icon] " : ""}${app.docs.length ? `[${app.docs.length} docs] ` : ""}${app.purpose || ""}`.slice(0, 120));
      else await api("POST", "/api/office", { name: app.name, path: app.path, purpose: app.purpose, stack: app.stack, repo: app.repo, icon: app.icon, docs: capturedDocs(app.docs), status: "active" });
      added++;
      continue;
    }
    // Fill only blanks; never overwrite an existing value (your edits win).
    const patch = {};
    for (const f of ["purpose", "stack", "repo", "icon"]) {
      if (app[f] && !cur[f]) patch[f] = app[f];
    }
    // docs are pure-derived (no manual editing), so keep them current rather
    // than fill-once — a CLAUDE.md edit or a new doc should show up next sync.
    const newDocs = app.docs.length ? capturedDocs(app.docs, cur.docs) : null;
    if (JSON.stringify(newDocs) !== JSON.stringify(cur.docs ?? null)) patch.docs = newDocs;
    if (Object.keys(patch).length) {
      if (DRY) console.log(`~ fill  ${app.name}  ${Object.keys(patch).join(",")}`);
      else await api("PATCH", `/api/office/${cur.id}`, patch);
      filled++;
    } else {
      unchanged++;
    }
  }
  console.log(`[office-sync] ${DRY ? "(dry) " : ""}${scanned.length} scanned · ${added} added · ${filled} filled · ${unchanged} unchanged`);
}

main().catch((e) => { console.error("[office-sync] failed:", e.message); process.exit(1); });
