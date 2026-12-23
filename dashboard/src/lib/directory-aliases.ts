// The office directory's extra names, the owner's: <extensions>/directory/aliases.json, or the file
// MANA_DIRECTORY_ALIASES names. { "<App>": { "called": "...", "former": [...], "names": [...], "paths": [...] } }.
// Read once per process; a missing or broken file means no extra names.
import { readFileSync } from "node:fs";
import path from "node:path";
import { manaPaths } from "./paths";

type Aliases = Record<string, { called?: string; former?: string[]; names?: string[]; paths?: string[] }>;
let cache: Aliases | null = null;

export function directoryAliases(): Aliases {
  if (cache) return cache;
  try { cache = JSON.parse(readFileSync(process.env.MANA_DIRECTORY_ALIASES || path.join(manaPaths().extensions, "directory", "aliases.json"), "utf8")) as Aliases; }
  catch { cache = {}; }
  return cache;
}

/** What the people an app is built for call it (its name there may be a repository's), or undefined. */
export const calledName = (app: string): string | undefined => directoryAliases()[app]?.called?.trim() || undefined;
/** The same in a list, to go with an app's other names. */
export const calledNames = (app: string): string[] => [calledName(app)].filter((n) => n !== undefined);

/** An app's name for one of its former names (any case), or undefined. */
export function appForFormerName(name: string): string | undefined {
  const key = name.toLowerCase();
  for (const [app, a] of Object.entries(directoryAliases())) if ((a.former ?? []).some((f) => f.toLowerCase() === key)) return app;
  return undefined;
}
