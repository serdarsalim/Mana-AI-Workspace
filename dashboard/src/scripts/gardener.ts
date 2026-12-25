#!/usr/bin/env node
// Weekly memory curation ("the gardener").
//
// Owner: the memory consolidation in the cockpit (lib/memory-consolidate.ts),
// called over HTTP so its writes share the capture queue and the derived
// index. It merges duplicate facts, supersedes replaced ones, marks the ones in
// doubt, and suggests edits to hand-written notes.
//
// Members (legacy, below): the nightly distill pass appends; this pass rewrites. Without it the vault only grows: profile.md became a
// 479-line dated journal with live contradictions, and 40_Patterns/ sprawled
// to 77 files full of near-duplicates. Two jobs, per user:
//
//   1. Profile curation — rewrite 00_Core/profile.md into a curated core
//      (≤150 lines, organized by theme, contradictions resolved toward the
//      most recent evidence, SUPERSEDES markers applied). The previous
//      profile is preserved verbatim in 00_Core/profile-appendix.md, which
//      is NOT in the always-loaded HOT_FILES set — so session context stays
//      small forever while nothing is ever lost.
//   2. Pattern merge — consolidate 40_Patterns/*.md files that describe the
//      same behavior under one canonical name. Retired files are preserved
//      verbatim in 40_Patterns/_retired.md before deletion.
//
// Usage: node dist/scripts/gardener.mjs [--user <login>] [--force] [--dry-run]
// (--dry-run: the owner consolidation plans and reports, changes nothing)
// Runs under launchd weekly (Sunday 22:00, one hour before the nightly
// distill). Same auth as the cockpit mentor (Claude Code OAuth). Skips work
// below size thresholds unless --force, so a freshly-curated vault is a
// cheap no-op.

import { spawnOneShot } from "../lib/ai/index.js";
import { promises as fs, existsSync } from "node:fs";
import path from "node:path";
import { allUserLogins, members, getSetting, setSetting } from "../lib/db.js";
import { OWNER } from "../lib/owner.js";
import { manaPaths } from "../lib/paths.js";
import { postAndWait } from "../lib/post-and-wait.js";

const VAULT_ROOT = manaPaths().vault;
const OWNER_LOGIN = OWNER.login;

// Below these sizes there is nothing worth curating; the run is a no-op.
const PROFILE_LINE_THRESHOLD = 180;
const PATTERN_FILE_THRESHOLD = 25;

const GARDENER_MODEL = process.env.MANA_GARDENER_MODEL || "claude-haiku-5-5";
const GARDENER_BUDGET_USD = process.env.MANA_GARDENER_BUDGET_USD || "5.00";

function slugForLogin(login: string): string {
  const local = login.split("@")[0] || login;
  return local.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "user";
}

function vaultRootForUser(login: string): string {
  if (login === OWNER_LOGIN) return VAULT_ROOT;
  return path.join(VAULT_ROOT, "users", slugForLogin(login));
}

function isoDate(d: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: OWNER.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

// Members only (the owner's memory is consolidated without this call). Their files are their own words, so the call
// is sealed: no tool, no connection, an empty folder, no file for an @path (lib/ai/claude.ts).
function runClaude(prompt: string): Promise<string> {
  // Sonnet, not the CLI default (Opus). The patterns pass feeds ~100 KB of
  // 40_Patterns/ into one prompt; Opus blew through the old 1.50 cap every
  // week while the (smaller) profile pass squeaked by. A budget overrun exits
  // 1 with the error on STDOUT and nothing on stderr, hence the bare
  // "claude exited 1:" lines in gardener.log.
  const args = ["-p", "--model", GARDENER_MODEL, "--max-budget-usd", GARDENER_BUDGET_USD, prompt];
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const child = spawnOneShot(false, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, FORCE_COLOR: "0" },
    });
    child.stdout.on("data", (b: Buffer) => { stdout += b.toString(); });
    child.stderr.on("data", (b: Buffer) => { stderr += b.toString(); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`claude exited ${code}: ${(stderr.trim() || stdout.trim()).slice(0, 500)}`));
      // Strip harness system-reminder tags that occasionally leak into
      // claude -p output — one landed in profile.md as an instruction-shaped
      // line. Memory files must never contain them.
      else resolve(stdout.replace(/<system-reminder>[\s\S]*?<\/system-reminder>\n?/g, ""));
    });
  });
}

// ---------- job 1: profile curation ----------

function profilePrompt(login: string, profile: string): string {
  return `You are Mana's weekly memory curation pass for ${login}.

Below is the user's accumulated profile file. It has grown by nightly
appends into a dated journal. Rewrite it into a CURATED PROFILE.

RULES:
- ≤150 lines total. Organize by stable theme (identity & background, work &
  ventures, communication style, working preferences, values, current
  focus), NOT by date.
- Merge duplicates and paraphrases into one entry each.
- Resolve contradictions in favor of the most recent dated evidence. Apply
  any entry starting with "SUPERSEDES:" — keep the new fact, drop the old.
- Keep at most one short citation per entry, only where it carries real
  evidential weight. Drop the rest.
- Preserve genuinely distinct facts. When unsure whether two entries are
  the same, keep both.
- Do not invent anything that is not in the input.
- Output ONLY the rewritten markdown document, starting with "# Profile".
  No preamble, no commentary.

CURRENT PROFILE:

${profile}
`;
}

async function curateProfile(vault: string, login: string, force: boolean): Promise<string> {
  const profilePath = path.join(vault, "00_Core", "profile.md");
  let profile: string;
  try {
    profile = await fs.readFile(profilePath, "utf8");
  } catch {
    return "profile: none";
  }
  const lineCount = profile.split("\n").length;
  if (!force && lineCount < PROFILE_LINE_THRESHOLD) {
    return `profile: skipped (${lineCount} lines < ${PROFILE_LINE_THRESHOLD})`;
  }

  const out = (await runClaude(profilePrompt(login, profile))).trim();
  // Guard: never replace the profile with chatter or a refusal. The output
  // must be a markdown doc that is meaningfully smaller than the input.
  if (!out.startsWith("# ") || out.split("\n").length < 10 || out.length >= profile.length) {
    throw new Error("profile curation output failed validation — leaving profile.md untouched");
  }

  // Preserve the pre-curation profile verbatim in the appendix (append-only,
  // never hot-loaded). Data loss is impossible even outside git.
  const appendixPath = path.join(vault, "00_Core", "profile-appendix.md");
  let appendix = "";
  try { appendix = await fs.readFile(appendixPath, "utf8"); } catch {}
  if (!appendix.trim()) {
    appendix = "# Profile appendix\n\nVerbatim pre-curation snapshots, newest last. The live curated profile is profile.md; this file is history and is not loaded into sessions.\n";
  }
  await fs.writeFile(appendixPath, `${appendix.trimEnd()}\n\n---\n\n## Archived ${isoDate()}\n\n${profile.trim()}\n`, "utf8");
  await fs.writeFile(profilePath, out + "\n", "utf8");
  return `profile: curated ${lineCount} → ${out.split("\n").length} lines`;
}

// ---------- job 2: pattern merge ----------

function patternsPrompt(login: string, files: Map<string, string>): string {
  const blocks = [...files.entries()]
    .map(([name, body]) => `### FILE: ${name}\n${body.trim()}`)
    .join("\n\n");
  return `You are Mana's weekly memory curation pass for ${login}.

Below are the user's behavioral pattern files. Nightly extraction coined
names freely, so many files describe the same behavior. Consolidate them.

RULES:
- Merge files that describe the same underlying behavior under ONE
  canonical kebab-case name (pick the clearest existing name).
- Within a merged file, dedup bullets that say the same thing; keep the
  sharpest phrasing and the strongest citation.
- PRESERVE substantive content: operational lessons, how-to-apply notes,
  and project-specific knowledge must survive verbatim or near-verbatim.
  When unsure whether two files are the same behavior, keep them separate.
- Do not invent anything that is not in the input.
- Every input file must be accounted for: either its content appears under
  a section below, or it was fully merged into another section.
- OUTPUT FORMAT — one section per surviving file, nothing else:

## <canonical-name>.md
# <canonical-name>
<merged body, keeping the "## YYYY-MM-DD" entry structure where present>

INPUT FILES:

${blocks}
`;
}

async function mergePatterns(vault: string, login: string, force: boolean): Promise<string> {
  const dir = path.join(vault, "40_Patterns");
  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith(".md") && !n.startsWith("_"));
  } catch {
    return "patterns: none";
  }
  if (!force && names.length < PATTERN_FILE_THRESHOLD) {
    return `patterns: skipped (${names.length} files < ${PATTERN_FILE_THRESHOLD})`;
  }

  const files = new Map<string, string>();
  for (const n of names.sort()) {
    files.set(n, await fs.readFile(path.join(dir, n), "utf8"));
  }

  const out = await runClaude(patternsPrompt(login, files));
  // Parse "## <name>.md" sections.
  const merged = new Map<string, string>();
  let current: string | null = null;
  let body: string[] = [];
  for (const line of out.split("\n")) {
    const h = line.match(/^##\s+([\w-]+\.md)\s*$/);
    if (h && h[1]) {
      if (current) merged.set(current, body.join("\n").trim() + "\n");
      current = h[1];
      body = [];
    } else if (current) {
      body.push(line);
    }
  }
  if (current) merged.set(current, body.join("\n").trim() + "\n");

  // Guard: a merge that loses most of the corpus is a failed merge. Require
  // at least a third of the input file count and half the input volume.
  const inputBytes = [...files.values()].reduce((s, b) => s + b.length, 0);
  const outputBytes = [...merged.values()].reduce((s, b) => s + b.length, 0);
  if (merged.size < Math.ceil(names.length / 3) || outputBytes < inputBytes * 0.5) {
    throw new Error(`pattern merge output failed validation (${merged.size} files, ${outputBytes}/${inputBytes} bytes) — leaving 40_Patterns/ untouched`);
  }

  // Preserve everything being retired verbatim, then apply the merge.
  const retiredNames = names.filter((n) => !merged.has(n));
  if (retiredNames.length) {
    const retiredPath = path.join(dir, "_retired.md");
    let retired = "";
    try { retired = await fs.readFile(retiredPath, "utf8"); } catch {}
    if (!retired.trim()) {
      retired = "# Retired patterns\n\nVerbatim content of pattern files merged into canonical ones by the weekly gardener. History only — not loaded into sessions.\n";
    }
    const chunks = retiredNames.map((n) => `## ${n} (retired ${isoDate()})\n\n${(files.get(n) || "").trim()}`);
    await fs.writeFile(retiredPath, `${retired.trimEnd()}\n\n${chunks.join("\n\n")}\n`, "utf8");
  }
  for (const [name, content] of merged) {
    await fs.writeFile(path.join(dir, name), content, "utf8");
  }
  for (const n of retiredNames) {
    await fs.unlink(path.join(dir, n));
  }
  return `patterns: merged ${names.length} → ${merged.size} files (${retiredNames.length} retired)`;
}

// ---------- owner: consolidation ----------

async function consolidateOwner(login: string, dryRun: boolean): Promise<string> {
  const base = process.env.MANA_COCKPIT_URL || "http://127.0.0.1:7317";
  try {
    const response = await postAndWait(`${base}/api/memory/consolidate?wait=1${dryRun ? "&dryRun=1" : ""}`,
      { "tailscale-user-login": login }, 55 * 60_000);
    const r = JSON.parse(response.text) as { error?: string; merged?: unknown[]; superseded?: unknown[]; doubts?: unknown[]; suggestions?: unknown[]; errors?: string[]; report?: string };
    if (!response.ok) throw new Error(r.error || `HTTP ${response.status}`);
    // A failed model call skips that step; the job still reports failure so
    // a broken provider doesn't go quiet for weeks.
    if (r.errors?.length) process.exitCode = 1;
    return `consolidation${dryRun ? " (dry run)" : ""}: ${r.merged?.length ?? 0} merged, ${r.superseded?.length ?? 0} replaced, ${r.doubts?.length ?? 0} in doubt, ${r.suggestions?.length ?? 0} note edits suggested${r.errors?.length ? `, ${r.errors.length} errors: ${r.errors[0]}` : ""}; ${r.report}`;
  } catch (e) {
    process.exitCode = 1;
    return `error: consolidation failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

// ---------- main ----------

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const userArgIdx = args.indexOf("--user");
  const userArg = userArgIdx >= 0 ? args[userArgIdx + 1] : null;
  const force = args.includes("--force");

  // Same opt-in as nightly distillation: owner defaults ON, members OFF.
  const targets: string[] = userArg
    ? [userArg.toLowerCase()]
    // Members whose AI is off (Members page) get no nightly AI runs.
    : allUserLogins().filter((u) => members.aiAllowed(u)).filter((u) => {
        const key = `user:${u}:distillation.enabled`;
        const current = getSetting(key);
        if (current === null) return u === OWNER_LOGIN;
        return current === "true" || current === "1";
      });

  if (targets.length === 0) {
    console.log("[gardener] no users have distillation enabled");
    return;
  }

  for (const login of targets) {
    if (login === OWNER_LOGIN) {
      const status = await consolidateOwner(login, args.includes("--dry-run"));
      console.log(`[gardener] ${login} — ${status}`);
      setSetting(`user:${login}:gardener.last_run`, String(Math.floor(Date.now() / 1000)));
      setSetting(`user:${login}:gardener.last_status`, status);
      continue;
    }
    const vault = vaultRootForUser(login);
    console.log(`[gardener] ${login} — ${vault}`);
    const results: string[] = [];
    for (const job of [curateProfile, mergePatterns]) {
      try {
        results.push(await job(vault, login, force));
      } catch (e) {
        results.push(`error: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const status = results.join(" | ");
    console.log(`[gardener] ${login} — ${status}`);
    // Exit non-zero so run-job.sh reports it; the other users still run.
    if (results.some((r) => r.startsWith("error"))) process.exitCode = 1;
    setSetting(`user:${login}:gardener.last_run`, String(Math.floor(Date.now() / 1000)));
    setSetting(`user:${login}:gardener.last_status`, status);
  }
}

void main().catch((e) => {
  console.error("[gardener] fatal:", e);
  process.exit(1);
});
