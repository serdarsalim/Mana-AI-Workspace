// Every app there is to open, for the Tools grid (phones) and the desktop's app list: which ones count, finding one by
// name, and the colour of a tile without art.

import type { ToolInfo } from "@/api/client";
import { manaStore } from "@/store/mana-store";
import { EXTENSION_SCREENS } from "./screens";
import { layoutSpots, parseSpots } from "./tool-grid";

/** Settings isn't a registry tool, but it sits among the apps like one. */
export const SETTINGS_TILE: ToolInfo = { name: "settings", label: "Settings", icon: "settings", type: "link", placement: "standalone", target: "#/tools/settings", scope: "all", order: 10_000 };

/** Where each app sits on the Tools page (see lib/tool-grid). */
export const SPOTS_KEY = "cockpit.tools_grid";

/** Any non-view tool (a link, an agent: pure data, no page) and any view tool that has a page here. Leaves out page-less
 *  view tools like the agents' bus. Empty until the registry is in, so nobody sees Settings alone. */
export function everyApp(): ToolInfo[] {
  const tools = manaStore.getState().tools.filter((t) => t.type !== "view" || !!t.panel);
  return tools.length ? [...tools, SETTINGS_TILE] : tools;
}

/** The apps in the order he arranged them on the Tools page, without its empty spots. */
export function appsInOrder(): ToolInfo[] {
  const apps = everyApp(), byName = new Map(apps.map((t) => [t.name, t]));
  return layoutSpots([...byName.keys()], parseSpots(manaStore.getState().settings[SPOTS_KEY])).flatMap((n) => (n ? [byName.get(n)!] : []));
}

/** Lower case without accents, so "ozet" finds "Özet". */
const fold = (s: string): string => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Apps whose name matches, names that start with it first. */
export function searchApps(apps: ToolInfo[], query: string): ToolInfo[] {
  const q = fold(query.trim());
  if (!q) return [];
  return apps.map((t) => {
    const label = fold(t.label || t.name);
    const at = label.startsWith(q) ? 0 : label.split(/[\s-]+/).some((w) => w.startsWith(q)) ? 1 : label.includes(q) || fold(t.name).includes(q) ? 2 : -1;
    return { t, at };
  }).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at).map((x) => x.t);
}

const COLOURS: Record<string, string> = {
  settings: "slate", notify: "red", goals: "orange", circle: "indigo", finance: "green",
  "been-to": "teal", quran: "green", grocery: "blue", whatsapp: "red", members: "pink", learn: "violet", office: "slate", publisher: "teal",
  ...Object.fromEntries(EXTENSION_SCREENS.filter((s) => s.tile).map((s) => [s.key, s.tile!])),
};
export const tileColour = (name: string): string => COLOURS[name] ?? "blue";
