// Where one of Mana's n8n workflows answers, and the key it asks for: two KEY=value lines in a file under ~/.mana on the
// server. The calendar (lib/calendar.ts) and mail (lib/mail.ts) each have a file and names of their own.

import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface N8nLink { url: string; key: string }

/** file: its name in ~/.mana. The rest are env vars: `at` names another file to read, `url` and `key` win over the file's
 *  lines of the same name. Read again on every call, so a change needs no restart. Null when the file, the address or the
 *  key is missing. */
export function n8nLink(names: { file: string; at: string; url: string; key: string }): N8nLink | null {
  const env: Record<string, string> = {};
  try {
    for (const line of readFileSync(process.env[names.at] || path.join(os.homedir(), ".mana", names.file), "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch { return null; }
  const url = process.env[names.url] || env[names.url] || "";
  const key = process.env[names.key] || env[names.key] || "";
  return url && key ? { url, key } : null;
}
