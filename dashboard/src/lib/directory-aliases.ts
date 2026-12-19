// The office directory's extra names, the owner's: <extensions>/directory/aliases.json, or the file
// MANA_DIRECTORY_ALIASES names. { "<App>": { "former": [...], "names": [...], "paths": [...] } }.
// Read once per process; a missing or broken file means no extra names.
import { readFileSync } from "node:fs";
import path from "node:path";
import { manaPaths } from "./paths";

type Aliases = Record<string, { former?: string[]; names?: string[]; paths?: string[] }>;
let cache: Aliases | null = null;

export function directoryAliases(): Aliases {
  if (cache) return cache;
  try { cache = JSON.parse(readFileSync(process.env.MANA_DIRECTORY_ALIASES || path.join(manaPaths().extensions, "directory", "aliases.json"), "utf8")) as Aliases; }
  catch { cache = {}; }
  return cache;
}

/** An app's name for one of its former names (any case), or undefined. */
export function appForFormerName(name: string): string | undefined {
  const key = name.toLowerCase();
  for (const [app, a] of Object.entries(directoryAliases())) if ((a.former ?? []).some((f) => f.toLowerCase() === key)) return app;
  return undefined;
}
