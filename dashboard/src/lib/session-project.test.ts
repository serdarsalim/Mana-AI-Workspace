// unrun src/lib/session-project.test.ts
// The project a session digest belongs to: the app whose folder the session
// ran in, else one named like that folder. A temp vault, no DB.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProjectApp } from "./projects";

const vault = mkdtempSync(path.join(os.tmpdir(), "mana-session-"));
process.env.MANA_PORTFOLIO_HOME = "/Users/alex"; // app paths start here
process.env.MANA_DIRECTORY_ALIASES = path.join(vault, "aliases.json");
writeFileSync(process.env.MANA_DIRECTORY_ALIASES, JSON.stringify({ Mana: { former: ["oldname"], paths: ["/Volumes/server/Mana"] } }));
mkdirSync(path.join(vault, "20_Projects"));
for (const note of ["oldname", "Acme", "Booking", "Garden"]) writeFileSync(path.join(vault, "20_Projects", `${note}.md`), `# ${note}\n`);
const { directoryFor } = await import("./projects");
const { sessionProject } = await import("./session-project");

const app = (id: number, name: string, folder: string): ProjectApp => ({ id, name, path: `code/${folder}`, status: "active", purpose: null, icon: null, repo: null });
const { dir } = await directoryFor(vault, [app(1, "Mana", "Mana"), app(2, "Acme", "acme"), app(3, "Acme Admin", "acme-admin"), app(4, "Booking", "randevu")]);

// A digest as tools/transcripts/harvest.mjs writes it, after the line distill.ts puts in front.
const at = (cwd: string, folder = path.basename(cwd), said = "Fix the header.") => {
  const file = `2026-12-30/${folder}__0a1b2c3d.md`;
  return sessionProject(dir, file, `${file} ---\n# Claude Code session — ${folder} — 2026-12-30\n\nproject: ${folder}\ncwd: ${cwd}\nsession: 0a1b2c3d\nprompts: 1\n\n[user] ${said}\n\n[assistant] Done.`);
};

try {
  assert.equal(at("/Users/alex/code/Mana/dev"), "oldname", "a folder inside an app's is that app, under its note's name");
  assert.equal(at("/Volumes/server/Mana"), "oldname", "and so is another folder the app has");
  assert.equal(at("/Users/alex/code/acme"), "acme");
  assert.equal(at("/Users/alex/code/acme-admin/src"), "acme-admin", "the longest folder wins; without a note it goes by the app's own name");
  assert.equal(at("/Users/alex/code/randevu"), "booking", "the folder's name isn't the app's");
  assert.equal(at("/Users/alex/code/acme/.claude/worktrees/brave-otter"), "acme");
  assert.equal(at("/Users/alex/.claude-worktrees/acme/brave-otter"), "acme");

  // No app has the folder: a whole name still finds the project, part of one doesn't.
  assert.equal(at("/home/alex/Acme"), "acme", "the same project on another computer");
  assert.equal(at("?", "garden"), "garden", "a note no app has");
  assert.equal(at("/tmp/booking-notes"), undefined);
  assert.equal(at("/tmp/notes"), undefined);
  assert.equal(at("?", "unknown"), undefined);
  assert.equal(at("/tmp/notes", "notes", "It says\ncwd: /Users/alex/code/acme\nand stops."), undefined, "only the digest's own header counts");
  assert.equal(sessionProject(dir, "2026-12-30/notes__0a1b2c3d.md", "[user] Look:\ncwd: /Users/alex/code/acme"), undefined);
} finally {
  rmSync(vault, { recursive: true, force: true });
}
console.log("session-project: ok");
