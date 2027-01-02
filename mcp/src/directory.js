// The office directory as the one identity for every app. Project lookup,
// inbox addresses and "which app is this session in" all resolve through it,
// so an app, its folder and its repo (which can each have another name) are
// one app everywhere. Before this (2026-11), an agent in an app's folder checked
// the inbox named after the folder while other agents wrote to the app's name,
// and 27 project lookups by folder name failed outright.
//
// Pure functions over the app list (GET /api/office) and the 20_Projects note
// names; server.js does the fetching and caching.

import path from "node:path";

/** Lowercase letters and digits only: "Contact Point", "contact-point" and "contact_point" are one key. */
export const norm = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "");

const STATUS_RANK = { active: 0, idea: 1, paused: 2, shipped: 3, archived: 4 };
const rank = (app) => STATUS_RANK[app.status] ?? 5;

/** "sketchbook (formerly characters)" → ["sketchbook", "characters"]. */
export function namesOf(app) {
  const name = String(app?.name ?? "").trim();
  const m = name.match(/^(.*?)\s*\((?:formerly|was|aka)\s+([^)]+)\)\s*$/i);
  if (!m) return [name];
  return [m[1].trim(), ...m[2].split(/\s*(?:,|\/|\bor\b)\s*/i).map((s) => s.trim()).filter(Boolean)];
}

/** What people call the app now: the name without "(formerly …)". */
export const displayName = (app) => namesOf(app)[0];

/** The inbox address an app's mail is filed under from now on. */
export const inboxAddress = (app) => displayName(app).toLowerCase().replace(/\s+/g, "-");

/** "my-portfolio/randevu" → "randevu"; "server/docuseal (on the Pro, …)" → "docuseal". */
function folderOf(app) {
  const p = String(app?.path ?? "").trim().split(/\s+\(/)[0].trim();
  return p ? path.basename(p) : "";
}

/** "https://github.com/example/booking.git" → "booking"; "…/characters (private)" → "characters". */
function repoOf(app) {
  const r = String(app?.repo ?? "").trim().replace(/\s*\(.*\)\s*$/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  return r ? r.split(/[/:]/).pop() : "";
}

/**
 * Build the lookup tables.
 * - Live apps outrank archived ones for every key, so "principles" (the folder
 *   sketchbook lives in) finds sketchbook, not the archived app of that name.
 * - Within a tier: names, then former names, then folder names, then repo
 *   names (only when a single app uses that repo: pulse-lisa shares Pulse's).
 * - `aliases` ({ appName: [extra names] }) are for lookup only. They never
 *   widen an inbox: "newsroom" finds Mana's project, but mail addressed to
 *   "newsroom" belongs to the newsroom runtime, not to Mana's agents.
 */
export function buildDirectory(apps, { aliases = {}, notes = [], home = "/Users/slm" } = {}) {
  const list = (apps || []).filter((a) => a && a.name).map((a) => ({ ...a }));
  const ordered = [...list].sort((a, b) => rank(a) - rank(b) || (a.id ?? 0) - (b.id ?? 0));
  const live = ordered.filter((a) => a.status !== "archived");
  const archived = ordered.filter((a) => a.status === "archived");
  const repoUse = new Map();
  for (const a of list) { const r = norm(repoOf(a)); if (r) repoUse.set(r, (repoUse.get(r) || 0) + 1); }

  const keys = new Map(); // key → { app, how }
  const inboxKeys = new Map(); // app → Set(key)
  const claim = (key, app, how, inbox) => {
    if (!key || keys.has(key)) return;
    keys.set(key, { app, how });
    if (inbox) {
      if (!inboxKeys.has(app)) inboxKeys.set(app, new Set());
      inboxKeys.get(app).add(key);
    }
  };
  for (const tier of [live, archived]) {
    for (const a of tier) claim(norm(namesOf(a)[0]), a, "name", true);
    for (const a of tier) for (const n of namesOf(a).slice(1)) claim(norm(n), a, "former name", true);
    for (const a of tier) claim(norm(folderOf(a)), a, "folder", true);
    for (const a of tier) { const r = norm(repoOf(a)); if (r && repoUse.get(r) === 1) claim(r, a, "repo", true); }
  }
  const byName = (name) => keys.get(norm(name))?.app || null;
  for (const [appName, extra] of Object.entries(aliases || {})) {
    if (appName.startsWith("_")) continue;
    const app = byName(appName);
    if (!app) continue;
    // former: names the app had (Globex was Initech), so old mail still reaches it.
    for (const old of [].concat(extra?.former || [])) if (typeof old === "string") claim(norm(old), app, "former name", true);
    for (const alias of [].concat(Array.isArray(extra) ? extra : extra?.names || [])) if (typeof alias === "string") claim(norm(alias), app, "alias", false);
  }

  // Project notes (20_Projects/<name>.md) attach to the app they name.
  const notesFor = new Map(); // app → [{ name, path, how }]
  const looseNotes = [];
  for (const note of notes || []) {
    const hit = keys.get(norm(note.name));
    if (hit) {
      if (!notesFor.has(hit.app)) notesFor.set(hit.app, []);
      notesFor.get(hit.app).push({ ...note, how: hit.how });
    } else looseNotes.push(note);
  }
  // A nickname's note never outranks the app's own: an app keeps the note
  // under its former name even if a newsroom.md ever appears.
  const HOW_ORDER = ["name", "former name", "folder", "repo", "alias"];
  for (const arr of notesFor.values()) arr.sort((a, b) => HOW_ORDER.indexOf(a.how) - HOW_ORDER.indexOf(b.how));

  // Folders an app lives in, for "which app is this session in". Extra paths
  // come from the aliases file (Mana's production checkout, say).
  const roots = [];
  for (const a of ordered) {
    const p = String(a.path ?? "").trim().split(/\s+\(/)[0].trim();
    if (p) roots.push({ dir: path.isAbsolute(p) ? p : path.join(home, p), app: a });
  }
  for (const [appName, extra] of Object.entries(aliases || {})) {
    const app = byName(appName);
    for (const p of [].concat(extra?.paths || [])) if (app && typeof p === "string") roots.push({ dir: p, app });
  }
  roots.sort((x, y) => y.dir.length - x.dir.length);

  return { apps: list, keys, inboxKeys, notesFor, looseNotes, roots, home };
}

/** Edit distance, for "did you mean". Small inputs only. */
export function distance(a, b) {
  if (a === b) return 0;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

/**
 * Resolve what someone called a project. Returns { app, note, how } where
 * either may be null (a note with no app, or an app with no note), or
 * { suggestions } when nothing fits.
 */
export function resolve(dir, query) {
  const key = norm(query);
  if (!key) return { suggestions: [] };
  const hit = dir.keys.get(key);
  if (hit) return { app: hit.app, note: dir.notesFor.get(hit.app)?.[0] || null, how: hit.how };
  const loose = dir.looseNotes.find((n) => norm(n.name) === key);
  if (loose) return { app: null, note: loose, how: "note" };

  // One app containing the query (or contained in it) is a match: "contact point
  // cloud" finds contact-point-cloud-platform. Two or more is a question.
  if (key.length >= 4) {
    const partial = new Map();
    for (const [k, v] of dir.keys) if (k.includes(key) || (k.length >= 4 && key.includes(k))) partial.set(v.app, v);
    const live = [...partial.keys()].filter((a) => a.status !== "archived");
    const pool = live.length ? live : [...partial.keys()];
    if (pool.length === 1) return { app: pool[0], note: dir.notesFor.get(pool[0])?.[0] || null, how: "partial" };
    if (pool.length > 1) return { suggestions: [...new Set(pool.map(displayName))].slice(0, 6) };
  }
  const scored = [];
  for (const [k, v] of dir.keys) {
    const d = distance(key, k);
    if (d <= Math.max(1, Math.floor(key.length / 4))) scored.push({ d, name: displayName(v.app), live: v.app.status !== "archived" });
  }
  for (const n of dir.looseNotes) {
    const d = distance(key, norm(n.name));
    if (d <= Math.max(1, Math.floor(key.length / 4))) scored.push({ d, name: n.name, live: true });
  }
  scored.sort((a, b) => a.d - b.d || Number(b.live) - Number(a.live));
  return { suggestions: [...new Set(scored.map((s) => s.name))].slice(0, 6) };
}

/** Which app a folder belongs to: the longest app folder it sits in. Handles Claude worktrees. */
export function appForDir(dir, folder) {
  if (!folder) return null;
  let f = String(folder).replace(/^file:\/\//, "");
  try { f = decodeURIComponent(f); } catch { /* keep as is */ }
  f = f.replace(/\/+$/, "");
  for (const r of dir.roots) {
    const d = r.dir.replace(/\/+$/, "");
    if (f === d || f.startsWith(`${d}/`)) return r.app;
  }
  // ~/.claude-worktrees/<repo folder>/<name> and similar: match the repo
  // folder as it is (contact-point-cloud-platform is its own app).
  const m = f.match(/\/\.claude-worktrees\/([^/]+)/) || f.match(/\/\.worktrees\/([^/]+)/);
  if (m) {
    const hit = dir.keys.get(norm(m[1]));
    if (hit) return hit.app;
  }
  return null;
}

/** The keys an app's mail can be addressed to (name, former names, folder, repo). */
export function inboxKeysFor(dir, app) {
  return dir.inboxKeys.get(app) || new Set([norm(inboxAddress(app))]);
}

/**
 * What an app shares with other apps: its own "shares" lines ("login:
 * language-schools, pulse-lisa") plus the lines of other live apps that name
 * it, merged by area. Returns [{ area, with: [display names] }]. Names that
 * don't resolve stay as written, so a typo still shows.
 */
export function sharedAreas(dir, app) {
  if (!dir || !app) return [];
  const parse = (text) => String(text ?? "").split(/\r?\n|;/).map((line) => {
    const m = line.match(/^\s*([^:]+?)\s*:\s*(.+?)\s*$/);
    return m ? { area: m[1].trim(), names: m[2].split(/\s*,\s*/).map((n) => n.trim()).filter(Boolean) } : null;
  }).filter((x) => x && x.names.length);
  const appOf = (name) => { const hit = dir.keys.get(norm(name)); return hit && hit.how !== "alias" ? hit.app : null; };
  const areas = new Map(); // norm(area) → { area, with: Set }
  const add = (area, who) => {
    const k = norm(area);
    if (!areas.has(k)) areas.set(k, { area, with: new Set() });
    areas.get(k).with.add(who);
  };
  for (const { area, names } of parse(app.shares)) {
    for (const n of names) { const other = appOf(n); if (other !== app) add(area, other ? displayName(other) : n); }
  }
  for (const other of dir.apps) {
    if (other === app || other.status === "archived" || !other.shares) continue;
    for (const { area, names } of parse(other.shares)) if (names.some((n) => appOf(n) === app)) add(area, displayName(other));
  }
  return [...areas.values()].map((a) => ({ area: a.area, with: [...a.with] }));
}
