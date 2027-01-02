// Standby: the memory MCP server running on the M3 against a read-only copy of
// production, for when the Pro can't be reached (MANA_MCP_STANDBY=1).
//
// One memory, not two. The Pro stays the only writer. The copy at
// MANA_VAULT_ROOT (~/.mana-standby/vault; STANDBY.json, office.json and
// clients.json sit one level up, outside the mirror) is a one-way mirror that
// scripts/standby/sync.sh pulls every 15 minutes (rsync --delete, so it never
// drifts and is never merged back).
// Here every write is refused, so nothing an agent does in standby can create
// memory that production doesn't have. Answers say how old the copy is.
//
// What works: start_session (without the inbox), recall by keyword over the
// mirrored facts and vault notes, read_memory, get_project_context and
// list_apps (from the office and clients the sync saves), get_recent_activity
// (the vault half). Recall here is keyword-only: the semantic index (Qdrant
// and its model) stays on the Pro. The cockpit connection (goals, calendar,
// Publisher, ...) refuses everything: all of it lives on the server.

import { promises as fs } from "node:fs";
import path from "node:path";
import { OWNER } from "./owner.js";

export const STANDBY = process.env.MANA_MCP_STANDBY === "1";

// Tools that only read and can be answered from the copy.
export const STANDBY_TOOLS = new Set([
  "start_session", "recall", "read_memory", "get_project_context", "list_apps", "get_recent_activity",
]);

export class StandbyRefusal extends Error {}

let infoCache = null;
export async function standbyInfo(root) {
  if (infoCache && Date.now() - infoCache.at < 60_000) return infoCache.info;
  let info = { syncedAt: null, prodHead: null };
  try { info = { ...info, ...JSON.parse(await fs.readFile(path.join(root, "..", "STANDBY.json"), "utf8")) }; } catch {}
  infoCache = { at: Date.now(), info };
  return info;
}

export function ageText(syncedAt, now = Date.now()) {
  const t = Date.parse(syncedAt || "");
  if (!Number.isFinite(t)) return "of unknown age";
  const min = Math.max(0, Math.round((now - t) / 60_000));
  if (min < 90) return `${min} minute${min === 1 ? "" : "s"} old`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} hours old`;
  return `${Math.round(h / 24)} days old`;
}

export async function standbyBanner(root) {
  const { syncedAt } = await standbyInfo(root);
  return `STANDBY: Mana's server can't be reached, so this is a read-only copy on the M3, ${ageText(syncedAt)} (synced ${syncedAt || "never"}). Recall works by keyword. Writes, messages, goals, Publisher and everything else that needs the server are refused; tell ${OWNER.firstName} the server is down instead of retrying.`;
}

export async function refusal(root, what) {
  const { syncedAt } = await standbyInfo(root);
  return new StandbyRefusal(`Mana's server can't be reached, and the standby copy on the M3 is read-only (${ageText(syncedAt)}), so ${what} has to wait until the server is back. Nothing was written. Tell ${OWNER.firstName} the server is down.`);
}

// ── keyword recall over the copy ─────────────────────────────────────────────

const STOP = new Set("a an and are as at be but by for from has have i in is it its of on or that the this to was were what when where which who why will with you your he his him my me we our".split(" "));
export function tokens(text) {
  return String(text || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s-]/g, " ").split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

function parseFact(raw) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return null;
  const meta = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([a-z_]+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    try { v = JSON.parse(v); } catch {}
    meta[kv[1]] = v;
  }
  return { meta, text: m[2].trim() };
}

let factsCache = null;
async function loadFacts(root) {
  if (factsCache && Date.now() - factsCache.at < 5 * 60_000) return factsCache.facts;
  const dir = path.join(root, ".memory", "facts");
  const facts = [];
  let names = [];
  try { names = await fs.readdir(dir); } catch {}
  for (const name of names) {
    if (!name.endsWith(".md")) continue;
    try {
      const f = parseFact(await fs.readFile(path.join(dir, name), "utf8"));
      if (f && f.meta.status === "active" && !f.meta.valid_to) facts.push({ id: f.meta.id || name.slice(0, -3), ...f, toks: new Set(tokens(f.text)) });
    } catch {}
  }
  factsCache = { at: Date.now(), facts };
  return facts;
}

const NOTE_FOLDERS = ["00_Core", "10_Now", "20_Projects", "30_Decisions", "40_Patterns", "50_Knowledge", "60_Agent-System"];

async function walkMarkdown(root, rel, out) {
  let entries = [];
  try { entries = await fs.readdir(path.join(root, rel), { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) await walkMarkdown(root, r, out);
    else if (e.name.endsWith(".md")) out.push(r);
  }
}

/** Keyword recall shaped like the cockpit's /api/memory/context answer. */
export async function standbyContext(root, { query = "", project, domain, folders, maxMatches } = {}) {
  const banner = await standbyBanner(root);
  const q = tokens(query);
  if (!q.length) {
    let core = "";
    try { core = await fs.readFile(path.join(root, "00_Core", "context.md"), "utf8"); } catch {}
    return { context: `${banner}\n\n${core}`, scope: "standby", degraded: true, matches: [] };
  }
  const limit = Math.min(Math.max(Number(maxMatches) || 12, 1), 30);
  const scored = [];
  const score = (toks) => q.reduce((s, t) => s + (toks.has(t) ? 2 : [...toks].some((x) => x.startsWith(t)) ? 1 : 0), 0);

  if (!folders?.length) {
    for (const f of await loadFacts(root)) {
      if (domain && f.meta.domain && f.meta.domain !== domain) continue;
      if (project && f.meta.project && String(f.meta.project).toLowerCase() !== String(project).toLowerCase()) continue;
      const s = score(f.toks) + (project && String(f.meta.project || "").toLowerCase() === String(project).toLowerCase() ? 2 : 0);
      if (s > 0) scored.push({ s, id: f.id, source: f.meta.source || `.memory/facts/${f.id}.md`, text: f.text, observedAt: f.meta.observed_at || null });
    }
  }
  const files = [];
  for (const folder of folders?.length ? folders : NOTE_FOLDERS) await walkMarkdown(root, folder, files);
  for (const rel of files) {
    let lines = [];
    try { lines = (await fs.readFile(path.join(root, rel), "utf8")).split("\n"); } catch { continue; }
    lines.forEach((line, i) => {
      if (line.trim().length < 20) return;
      const s = score(new Set(tokens(line)));
      if (s >= Math.max(2, Math.ceil(q.length * 0.8))) scored.push({ s, id: `${rel}:${i + 1}`, source: `${rel}:${i + 1}`, text: line.trim().slice(0, 600) });
    });
  }
  scored.sort((a, b) => b.s - a.s);
  const top = scored.slice(0, limit);
  const body = top.map((m) => `- ${m.text} (${m.source})`).join("\n");
  return {
    context: `${banner}\n\n${body || "Nothing in the standby copy matches that."}`,
    scope: "standby",
    degraded: true,
    matches: top.map((m) => ({ id: m.id, memory: m.text, metadata: { source: m.source, observedAt: m.observedAt ?? null } })),
  };
}

/** The office directory from the snapshot sync.sh saves (GET /api/office). */
export async function standbyOffice(root, pathname) {
  let snap;
  try { snap = JSON.parse(await fs.readFile(path.join(root, "..", "office.json"), "utf8")); }
  catch { throw await refusal(root, "the app directory (no snapshot yet)"); }
  const url = new URL(pathname, "http://x");
  const status = url.searchParams.get("status");
  const apps = (snap.apps || []).filter((a) => !status || a.status === status);
  return { apps };
}

/** The clients, from the snapshot sync.sh saves (GET /api/clients). A copy from before it saved any has none. */
async function standbyClients(root) {
  try { return JSON.parse(await fs.readFile(path.join(root, "..", "clients.json"), "utf8")); } catch { return { clients: [] }; }
}

/** The cockpit, as far as the copy can stand in for it. GETs only. */
export async function standbyFetch(root, method, pathname) {
  if (method === "GET" && pathname.startsWith("/api/memory/context")) {
    const sp = new URL(pathname, "http://x").searchParams;
    return standbyContext(root, {
      query: sp.get("query") || "", project: sp.get("project") || undefined, domain: sp.get("domain") || undefined,
      folders: sp.get("folders")?.split(",").filter(Boolean), maxMatches: sp.get("maxMatches") || undefined,
    });
  }
  if (method === "GET" && (pathname === "/api/office" || pathname.startsWith("/api/office?"))) return standbyOffice(root, pathname);
  if (method === "GET" && pathname === "/api/clients") return standbyClients(root);
  throw await refusal(root, method === "GET" ? `this (${pathname.split("?")[0]})` : "this change");
}
