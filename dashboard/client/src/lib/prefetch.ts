import type { RightPaneMode } from "@/store/mana-store";
import { warmApi, whenApiQuiet } from "./api-cache";
import { noteCopies } from "./note-copies";
import worldUrl from "@/assets/been-to/world.json?url";
import { extensionScreen, type ExtensionWarmer } from "./screens";

// Once the first view has loaded, walk the sidebar one tab at a time and pull
// down what each tab needs to open: its lazy code (downloaded and evaluated,
// never rendered) and the exact reads it makes on mount, which land in the API
// cache (see api-cache.ts). Clicking a warmed tab then paints at once. Strictly
// one request at a time at low priority, so a tab the user opens meanwhile is
// never stuck behind it. The URLs must match what each pane really asks for,
// query string included, or the cache misses.

interface Warmer {
  code?: () => Promise<unknown>;
  reads: () => string[] | Promise<string[]>;
  files?: () => string[];
  /** Anything else the tab opens on, after its reads. */
  then?: () => Promise<void>;
}

const stored = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
// The month finance-section opens on.
const thisMonth = (): string => new Date().toISOString().slice(0, 7);

const TABS: Partial<Record<RightPaneMode, Warmer>> = {
  goals: {
    reads: () => ["/api/goals", "/api/week", "/api/north-stars", "/api/ideas", "/api/settings", "/api/me"],
  },
  grocery: { reads: () => [`/api/grocery?list=${stored("cockpit.shopping_tab") === "buy" ? "buy" : "grocery"}`] },
  finance: { code: () => import("chart.js/auto"), reads: () => ["/api/finance/settings", `/api/finance/budget?month=${thisMonth()}`] },
  circle: { reads: () => { const open = stored("circle.open"); return open ? ["/api/circle", `/api/circle/person/${Number(open)}`] : ["/api/circle"]; } },
  learn: { code: () => import("@/components/learn/learn-section"), reads: () => ["/api/learn/paths"] },
  "been-to": {
    code: () => import("@/components/been-to/been-to-section"),
    reads: () => ["/api/been-to", "/api/me", "/api/settings"],
    files: () => [worldUrl],
  },
  office: { reads: () => ["/api/projects", "/api/clients", "/api/office?lean=1"] },
  members: { reads: () => ["/api/members"] },
  canvas: { code: () => import("@/components/notes/notes-editor"), reads: () => ["/api/notes/files", "/api/notes/blog/status"], then: warmNotes },
};

export interface WarmUpHost {
  order(): readonly RightPaneMode[];     // the sidebar, top to bottom
  canOpen(mode: RightPaneMode): boolean;
  active(): RightPaneMode | null;
}

let started = false;

export function startWarmUp(host: WarmUpHost): void {
  if (started) return;
  started = true;
  if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
  void run(host).catch(() => undefined);
}

const idle = (): Promise<void> => new Promise((resolve) => {
  if ("requestIdleCallback" in window) requestIdleCallback(() => resolve(), { timeout: 2_000 });
  else setTimeout(resolve, 1_500);
});

async function run(host: WarmUpHost): Promise<void> {
  await whenApiQuiet(1_500);
  await idle();
  const last: Array<NonNullable<ExtensionWarmer["last"]>> = [];
  for (const mode of host.order()) {
    const tab: Warmer | ExtensionWarmer | undefined = TABS[mode] ?? extensionScreen(mode)?.warm;
    if (!tab || !host.canOpen(mode)) continue;
    if (mode !== host.active()) {                // an open tab has loaded its own reads
      if (tab.code) { await idle(); await quietly(tab.code); }
      for (const path of await tab.reads()) { await whenApiQuiet(300); await warmApi(path); }
      for (const url of tab.files?.() ?? []) { await whenApiQuiet(300); await warmFile(url); }
    }
    if ("then" in tab && tab.then) await quietly(tab.then); // still worth it there: the notes not open yet
    if ("last" in tab && tab.last) last.push(tab.last);
  }
  // Heavier downloads an extension's screen asks for (the office's 3D models), after every tab.
  for (const run of last) await quietly(() => run(host));
}

// The text of the notes most likely opened next (pinned, then most recently
// edited), into the device's note copies, so they open at once even offline.
// Only notes whose copy is missing or behind the server's version are fetched.
const WARM_NOTES = 12;
async function warmNotes(): Promise<void> {
  const list = await warmApi("/api/notes/files");
  let files: { name: string; version?: string }[] = [];
  try { files = list ? (JSON.parse(list) as { files?: typeof files }).files ?? [] : []; } catch { return; }
  await noteCopies.ready;
  for (const f of files.slice(0, WARM_NOTES)) {
    const copy = noteCopies.get(f.name);
    if (copy?.unsaved) continue;                        // the notes pane deals with unsent text
    if (copy && f.version && copy.version === f.version) continue;
    if (copy && copy.version && !f.version) continue;   // an older server: keep what we have
    await whenApiQuiet(300);
    try {
      const res = await fetch(`/api/notes/files/${encodeURIComponent(f.name)}`, { priority: "low" } as RequestInit);
      if (!res.ok) continue;
      const data = (await res.json()) as { content?: string; version?: string };
      if (noteCopies.get(f.name)?.unsaved) continue;     // typed meanwhile
      if (typeof data.content === "string") noteCopies.set(f.name, data.content, data.version);
    } catch { /* next time */ }
  }
}

// A deploy since this page loaded deletes its old chunks, and restart-retry.ts
// reloads onto the new build when an import finds that out. From a background
// import that reload would land under whatever the user is typing, so swallow
// it here; their own click on that tab still reloads.
export async function quietly<T>(load: () => Promise<T>): Promise<T | undefined> {
  const swallow = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
  window.addEventListener("vite:preloadError", swallow, { capture: true });
  try { return await load(); } catch { return undefined; /* next visit */ }
  finally { window.removeEventListener("vite:preloadError", swallow, { capture: true }); }
}

export async function warmFile(url: string): Promise<void> {
  try { await (await fetch(url, { priority: "low" } as RequestInit)).arrayBuffer(); } catch { /* next time */ }
}
