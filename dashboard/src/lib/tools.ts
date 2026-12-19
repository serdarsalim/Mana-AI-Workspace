// Mana tools framework — minimal loader + registry.
//
// Each tool is a folder under <code root>/tools/<name>/ with a tool.json
// manifest: tools are code, and load from the checkout the cockpit runs from
// (lib/paths.ts), whatever vault it serves. On cockpit startup we walk the directory, parse manifests,
// apply each tool's schema.sql (additive only), and expose the registry
// over /api/tools so the client + agents can discover what's installed.
//
// V1 explicitly does NOT auto-generate REST endpoints, MCP tools, or UI.
// Each tool's mutations are hand-wired in server.ts today; the registry
// just makes the contract declarative. Auto-generation is V2 once we have
// >= 2 tools to validate the abstraction.

import { promises as fs, readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { db, allToolPrefs, migrateLearnColumns } from "./db";
import { isCodePath, manaPaths } from "./paths";

const PATHS = manaPaths();
const TOOLS_DIR = PATHS.tools;

export interface ToolMutation {
  name: string;
  args?: Record<string, string>;
  description?: string;
}

export interface ToolManifest {
  name: string;
  label?: string;
  mode: "private" | "shared";
  persona?: string;
  personaPath?: string;
  tables: string[];
  mutations?: ToolMutation[];
  panel?: string;
  ownerOnly?: boolean;
  // ── placement model (the "tools platform" overlay) ─────────────────────────
  // `type` is the one-way door: only "view" (a cockpit panel) is implemented,
  // but a tool can later be a pure link/embed/agent without a code rewrite.
  // `target` is the standalone destination — a hash route today (the server has
  // no SPA fallback), a full URL once a tool graduates to its own deploy. Stored,
  // never computed, so promotion is a one-field edit.
  // `defaultPlacement` is the manifest's opinion; the live value is overlaid from
  // the tool_prefs table (user toggles). `scope` is the multi-tenant seam —
  // defaulted to "owner" and otherwise ignored until a tool is shared/handed off.
  type?: "view" | "link" | "embed" | "agent";
  target?: string;
  defaultPlacement?: "cockpit" | "standalone";
  scope?: string;
  order?: number;
  icon?: string;
}

interface LoadedTool {
  manifest: ToolManifest;
  dir: string;
}

const registry: Map<string, LoadedTool> = new Map();

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Idempotent schema apply. We just exec the whole file every startup —
// SQL is required to be additive (CREATE TABLE IF NOT EXISTS / ALTER ADD
// COLUMN with default). The cockpit owns the responsibility of not
// shipping destructive changes here.
function applySchema(toolName: string, schemaPath: string): void {
  if (!existsSync(schemaPath)) return;
  try {
    const sql = readFileSync(schemaPath, "utf8");
    db.exec(sql);
  } catch (e) {
    console.error(`[tools] ${toolName} schema apply failed:`, errMsg(e));
  }
}

function loadOneTool(dir: string): LoadedTool | null {
  const manifestPath = path.join(dir, "tool.json");
  if (!existsSync(manifestPath)) return null;
  try {
    const raw = readFileSync(manifestPath, "utf8");
    const manifest = JSON.parse(raw) as ToolManifest;
    if (!manifest.name) {
      console.error(`[tools] ${dir}: tool.json missing 'name'`);
      return null;
    }
    if (manifest.mode !== "private" && manifest.mode !== "shared") {
      console.error(`[tools] ${manifest.name}: invalid mode '${manifest.mode}'`);
      return null;
    }
    applySchema(manifest.name, path.join(dir, "schema.sql"));
    return { manifest, dir };
  } catch (e) {
    console.error(`[tools] failed to load ${dir}:`, errMsg(e));
    return null;
  }
}

// Synchronous registry hydration at module load. Tools are discovered by
// walking `tools/` top-level (no recursion). Folders starting with '.' are
// skipped — that's how `.archived/` disabled tools stay invisible.
let loadedFolders = "";
const folderNames = (dir: string): string[] => {
  try { return readdirSync(dir).filter((n) => !n.startsWith(".")).sort(); } catch { return []; }
};
// Tool folders: tools/<name> in the code, and <extension>/tool in each of the owner's extensions.
const EXTENSIONS_DIR = PATHS.extensions;
const toolDirs = (): string[] => [
  ...folderNames(TOOLS_DIR).map((n) => path.join(TOOLS_DIR, n)),
  ...folderNames(EXTENSIONS_DIR).map((n) => path.join(EXTENSIONS_DIR, n, "tool")).filter((d) => existsSync(path.join(d, "tool.json"))),
];
const toolFolders = (): string => toolDirs().join("\n");

function loadRegistry(): void {
  registry.clear();
  loadedFolders = toolFolders();
  if (!existsSync(TOOLS_DIR)) {
    console.log(`[tools] no tools/ directory yet at ${TOOLS_DIR}`);
    return;
  }
  for (const dir of toolDirs()) {
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch { continue; }
    const tool = loadOneTool(dir);
    if (tool) registry.set(tool.manifest.name, tool);
  }
  if (registry.size > 0) {
    console.log(`[tools] loaded ${registry.size}: ${[...registry.keys()].join(", ")}`);
  }
}

loadRegistry();
// Learn's post-July columns ride on tables this registry just created.
migrateLearnColumns();

export function listTools(): ToolManifest[] {
  // A tool folder added, removed or renamed (a ship, a pull) shows up
  // without a server restart. One directory read per call.
  if (toolFolders() !== loadedFolders) loadRegistry();
  return [...registry.values()].map((t) => t.manifest);
}

// The placement-resolved view the client/launcher consumes: manifest defaults
// overlaid with the tool_prefs row, with every optional field filled in. The
// raw listTools() stays untouched for callers that want the literal manifest.
export interface EffectiveTool extends ToolManifest {
  type: "view" | "link" | "embed" | "agent";
  placement: "cockpit" | "standalone";
  target: string;
  scope: string;
  order: number;
}

export function listToolsEffective(): EffectiveTool[] {
  const prefs = allToolPrefs();
  return listTools()
    .map((m) => {
      const p = prefs[m.name];
      const placement =
        (p?.placement as "cockpit" | "standalone" | undefined) || m.defaultPlacement || "cockpit";
      return {
        ...m,
        type: m.type || "view",
        placement,
        target: m.target || `#/t/${m.name}`,
        scope: m.scope || "owner",
        order: p?.sort_order ?? m.order ?? 100,
      };
    })
    .sort((a, b) => a.order - b.order);
}

export function getTool(name: string): ToolManifest | undefined {
  return registry.get(name)?.manifest;
}

export function reloadRegistry(): void {
  loadRegistry();
}

/** Where a doc path from a manifest or the agent docs lives: under a code folder
 * (tools/, dashboard/, mcp/) it is code, read from the code root; any other path
 * (60_Agent-System/...) is the owner's, read from the vault. */
export function docPath(rel: string, p = PATHS): string {
  if (path.isAbsolute(rel)) return rel;
  return path.join(isCodePath(rel) ? p.code : p.vault, rel);
}

// Async variant useful for an admin endpoint that needs the persona body.
export async function readToolPersona(name: string): Promise<string | null> {
  const t = registry.get(name);
  if (!t) return null;
  try {
    return await fs.readFile(docPath(t.manifest.personaPath || path.join("tools", name, "persona.md")), "utf8");
  } catch {
    return null;
  }
}

export { TOOLS_DIR };
