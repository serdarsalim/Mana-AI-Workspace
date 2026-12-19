// Run with pnpm exec unrun src/lib/projects.test.ts. A temp vault, no DB.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProjectApp } from "./projects";
import { appDataPath } from "./paths";

const vault = mkdtempSync(path.join(os.tmpdir(), "mana-projects-"));
const note = (name: string, text: string) => writeFileSync(path.join(vault, "20_Projects", `${name}.md`), text);
mkdirSync(path.join(vault, "20_Projects"));
// The directory's extra names: Mana went by "oldname" before, and its note kept that name.
process.env.MANA_DIRECTORY_ALIASES = path.join(vault, "aliases.json");
writeFileSync(process.env.MANA_DIRECTORY_ALIASES, JSON.stringify({ Mana: { former: ["oldname"] } }));
const { listProjects, projectDetail } = await import("./projects");
mkdirSync(path.dirname(appDataPath(vault, "inboxPaused")), { recursive: true });

try {
  // Mana's note is oldname.md (its former name, from the aliases).
  note("oldname", [
    "# Mana", "", "## State", "", "_Updated 2026-11-22 by claude-code in Mana._", "",
    "**Goal:** Mana MCP v2 in daily use", "",
    "**Decided**", "- One start_session call. Why: about 1k tokens (verified: 58996d7)", "",
    "**Blockers**", "- Transcript harvest failed (intended)", "",
    "**Next**", "- Redo Projects (intended)", "- Recall eval (intended)", "- Rehearsal reports (intended)", "- A fourth, by hand", "",
    "## 2026-11-01 - project_context", "", "Older notes.",
  ].join("\n"));
  note("northwind", "# Northwind\n\nNo block yet.\n");
  note("Mahlas", "# Mahlas\n\n## State\n\n_Updated 2026-10-01 by codex._\n\n**Next**\n- Pick a name (intended)\n");
  note("OpenClaw", "# OpenClaw\n\nNo block, no app: not shown.\n");
  writeFileSync(appDataPath(vault, "inboxPaused"), "paused\n");

  const apps: ProjectApp[] = [
    { id: 40, name: "Mana", status: "active", purpose: "Cockpit", icon: "/api/office/40/icon?v=1", path: "my-portfolio/Mana", repo: null },
    { id: 19, name: "Northwind", status: "active", purpose: "WhatsApp leads", icon: null, path: "my-portfolio/northwind", repo: null },
    { id: 2, name: "Old thing", status: "archived", purpose: null, icon: null, path: null, repo: null },
  ];
  const unread = [{ to_agent: "mana" }, { to_agent: "oldname" }, { to_agent: "northwind" }, { to_agent: "nobody" }];
  const r = await listProjects({ vaultRoot: vault, apps, unread });

  assert.deepEqual(r.projects.map((p) => p.key), ["note:Mahlas", "app:40", "app:19", "app:2"], "name order; a note with a block but no app is a project too");
  const mana = r.projects.find((p) => p.key === "app:40")!;
  assert.equal(mana.note, "20_Projects/oldname.md");
  assert.equal(mana.unread, 2, "mail to its name and its former name both count");
  assert.deepEqual(mana.state, {
    updated: "2026-11-22", by: "claude-code", goal: "Mana MCP v2 in daily use",
    blockers: [{ text: "Transcript harvest failed", status: "intended" }],
    next: [{ text: "Redo Projects", status: "intended" }, { text: "Recall eval", status: "intended" }, { text: "Rehearsal reports", status: "intended" }],
  });
  const northwind = r.projects.find((p) => p.key === "app:19")!;
  assert.deepEqual([northwind.state, northwind.unread, northwind.note], [null, 1, "20_Projects/northwind.md"]);
  assert.equal(r.projects.find((p) => p.key === "note:Mahlas")!.state!.by, "codex");
  assert.equal(r.staleDays, 14);
  assert.equal(r.dispatcher?.paused, true);

  // The detail: the whole block, unread mail to it first, then the newest either way.
  const messages = [
    { id: 1, from_agent: "infra", to_agent: "mana", subject: "old, read", created_at: 100, read_at: 150 },
    { id: 2, from_agent: "mana", to_agent: "northwind", subject: "sent", created_at: 300, read_at: null },
    { id: 3, from_agent: "northwind", to_agent: "oldname", subject: "waiting", created_at: 200, read_at: null },
    { id: 4, from_agent: "infra", to_agent: "northwind", subject: "not mine", created_at: 400, read_at: null },
  ];
  const d = (await projectDetail({ vaultRoot: vault, apps, messages, key: "app:40" }))!;
  assert.equal(d.state?.next.length, 4, "the detail keeps every item");
  assert.deepEqual(d.state?.decided, [{ text: "One start_session call", why: "about 1k tokens", proof: "58996d7", status: "verified" }]);
  assert.deepEqual(d.messages.map((m) => [m.id, m.inbound]), [[3, true], [2, false], [1, true]]);
  assert.equal(d.more, 0);
  assert.equal(await projectDetail({ vaultRoot: vault, apps, messages, key: "app:999" }), null);
  assert.equal(await projectDetail({ vaultRoot: vault, apps, messages, key: "note:../../etc/passwd" }), null, "only notes in 20_Projects");
  assert.equal((await projectDetail({ vaultRoot: vault, apps, messages, key: "note:Mahlas" }))?.state?.goal, null);

  // An edited note is read again.
  note("northwind", "# Northwind\n\n## State\n\n_Updated 2026-11-22 by codex in Northwind._\n\n**Goal:** Fleet deploys\n");
  const again = await listProjects({ vaultRoot: vault, apps, unread: [] });
  assert.equal(again.projects.find((p) => p.key === "app:19")!.state?.goal, "Fleet deploys");
  console.log("projects: ok");
} finally {
  rmSync(vault, { recursive: true, force: true });
}
