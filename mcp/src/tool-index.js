// Mana's tools by name: the apps on its Tools page (Goals, Books, ...), not the tools this server offers.
// Each is a folder with a tool.json: tools/<name> in the code, or <extension>/tool in one of the owner's
// extensions, the folders the cockpit loads them from too (dashboard/src/lib/tools.ts).
// get_project_context answers with one when no app, project or client goes by the name asked for.
//
// `aliases` in a tool.json: what the owner calls the tool when that's neither its name nor its label.
//
// Read from disk each time. It's some twenty small files, and a tool that ships while a session runs is
// found at once.

import { promises as fs } from "node:fs";
import path from "node:path";
import { distance, norm } from "./directory.js";

const entries = (dir) => fs.readdir(dir).then((names) => names.filter((n) => !n.startsWith(".")).sort(), () => []);
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()) : []);
const isReadme = (file) => /^readme\.md$/i.test(file);

async function readTool(dir, code) {
  let m;
  try { m = JSON.parse(await fs.readFile(path.join(dir, "tool.json"), "utf8")); } catch { return null; }
  // A link is a tile that opens another site: there's nothing of it in Mana.
  if (typeof m?.name !== "string" || !m.name || m.type === "link") return null;
  const docs = (await entries(dir)).filter((f) => /\.md$/i.test(f));
  const folder = path.relative(code, dir);
  return {
    name: m.name,
    label: m.label || m.name,
    aliases: strings(m.aliases),
    dir,
    folder: folder.startsWith("..") ? dir : folder,
    // Without a target, the address the Tools page gives a tool that has a screen (dashboard/client/src/lib/tool-routes.ts).
    screen: m.target || (m.panel ? `#/tools/${m.name}` : null),
    tables: strings(m.tables),
    docs: [...docs.filter(isReadme), ...docs.filter((f) => !isReadme(f))],
    notes: typeof m.notes === "string" ? m.notes : null,
  };
}

/** Every tool, by label. Takes manaPaths(): the code, its tools folder and the extensions folder. */
export async function readTools({ code, tools, extensions }) {
  const dirs = [
    ...(await entries(tools)).map((n) => path.join(tools, n)),
    ...(await entries(extensions)).map((n) => path.join(extensions, n, "tool")),
  ];
  const found = (await Promise.all(dirs.map((dir) => readTool(dir, code)))).filter(Boolean);
  return found.sort((a, b) => a.label.localeCompare(b.label));
}

/** The tool that goes by this name, as { tool, how }: its label ("name"), its name in the code ("folder") or an "alias",
 *  in that order over all of them, so a nickname never hides a tool really called that. Null when none does. */
export function toolNamed(tools, query) {
  const key = norm(query);
  if (!key) return null;
  for (const [how, namesOf] of [["name", (t) => [t.label]], ["folder", (t) => [t.name]], ["alias", (t) => t.aliases]]) {
    const tool = tools.find((t) => namesOf(t).some((n) => norm(n) === key));
    if (tool) return { tool, how };
  }
  return null;
}

/** Labels of the tools that come close to a name, nearest first, by the directory's rule for apps: one holds the other
 *  (four letters or more), or a typo apart. */
export function toolsNear(tools, query) {
  const key = norm(query);
  const apart = (name) => {
    if (key.length >= 4 && name.length >= 4 && (name.includes(key) || key.includes(name))) return 0;
    const d = distance(key, name);
    return d <= Math.max(1, Math.floor(key.length / 4)) ? d : Infinity;
  };
  return tools
    .map((t) => ({ label: t.label, d: Math.min(...[t.label, t.name, ...t.aliases].map((n) => apart(norm(n)))) }))
    .filter((t) => t.d < Infinity)
    .sort((a, b) => a.d - b.d)
    .map((t) => t.label);
}

/** The README beside a tool's manifest, as { file, text }, or null. */
export async function toolReadme(tool) {
  const file = tool.docs.find(isReadme);
  if (!file) return null;
  try { return { file, text: await fs.readFile(path.join(tool.dir, file), "utf8") }; } catch { return null; }
}
