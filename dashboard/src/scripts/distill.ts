#!/usr/bin/env node
// Nightly memory distillation. Walks recent chat messages for one user
// and asks claude -p to extract small, citable updates to five targets:
//   00_Core/profile.md             — learned identity + preferences
//   10_Now/observations-YYYY-MM.md — this month's notable moments
//   30_Decisions/decision-log.md   — explicit decisions
//   40_Patterns/*.md               — recurring behavioral patterns
//   20_Projects/*.md               — project STATE changes (existing files only)
//
// Output is written to {vault}/proposed/distillation-YYYY-MM-DD.md as a
// review draft — never directly merged into the live files. The user
// reviews + approves through the Settings → Memory surface before any
// permanent write.
//
// Usage: node dist/distill.mjs --user <login> [--since 24h | --since 168h]
// Runs under launchd nightly; same auth as cockpit mentor (Claude Code OAuth).

import { spawnOneShot } from "../lib/ai/index.js";
import { promises as fs, existsSync } from "node:fs";
import path from "node:path";
import { digestBatches, digestPrompts } from "../lib/memory-held.js";
import { captureEach, MemoryServiceError } from "../lib/capture-run.js";
import { runAsUser, recentMessages, allUserLogins, members, getSetting, setSetting, listOfficeApps } from "../lib/db.js";
import { OWNER } from "../lib/owner.js";
import { manaPaths } from "../lib/paths.js";
import { directoryFor } from "../lib/projects.js";
import { sessionProject } from "../lib/session-project.js";

// The apps whose folders tell which project a session was about. The night's
// capture goes on without them: a session then only has its folder's name.
function appsOf(login: string): ReturnType<typeof listOfficeApps> {
  try { return runAsUser(login, () => listOfficeApps()); }
  catch (e) { console.error(`[distill] the app directory can't be read: ${e instanceof Error ? e.message : String(e)}`); return []; }
}

// The owner's memory goes through the cockpit's single-writer API. Other
// residents retain their existing opt-in pipeline until they choose migration.
async function captureSentinel(login: string, sinceHours: number): Promise<string> {
  const base = process.env.MANA_COCKPIT_URL || "http://127.0.0.1:7317";
  const post = async (endpoint: string, body: unknown) => {
    const response = await fetch(`${base}${endpoint}`, { method: "POST", headers: { "content-type": "application/json", "tailscale-user-login": login }, body: JSON.stringify(body), signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new MemoryServiceError(response.status);
    return response.json() as Promise<{ status?: string; failed?: number }>;
  };
  const items: Array<{ text: string; source: string; defaultProject?: string }> = [];
  const messages = runAsUser(login, () => recentMessages(Math.floor(Date.now() / 1000) - sinceHours * 3600));
  for (const m of messages) {
    if (m.role !== "user" || m.content.trim().length < 30 || /<private>[\s\S]*<\/private>/i.test(m.content)) continue;
    items.push({ text: m.content.slice(0, 32_000), source: `cockpit:thread:${m.thread_id}:user:${m.id}` });
  }
  // Preserve the existing transcript permission boundary: only previously
  // harvested user prose, never assistant claims or raw tool transcripts.
  const digests = await readTranscriptDigests(sinceHours);
  const { dir } = await directoryFor(VAULT_ROOT, appsOf(login));
  for (const chunk of digests.split(/^--- claude-code /m).slice(1)) {
    const source = chunk.split(" ---")[0]?.trim() || "session";
    const defaultProject = sessionProject(dir, source, chunk);
    // Bounded session batches amortise extraction.
    for (const { batch, text } of digestBatches(digestPrompts(chunk))) items.push({ text, source: `.transcripts/${source}:batch:${batch}`, defaultProject });
  }
  // One failed capture no longer stops the night (lib/capture-run.ts): the
  // memory service keeps it queued, and the retry below tries it again.
  const run = await captureEach(items, (item) => post("/api/memory/capture", { ...item, writerAgent: "distill" }));
  if (run.unreachable) throw new Error(`memory service unreachable for ${run.unreachable} of ${items.length} sources`);
  // Every queued source gets its retry; the ones that failed again make
  // this run report it, so the job card shows them.
  const retry = await post("/api/memory/retry", {});
  if (retry.failed) throw new Error(`${retry.failed} queued sources failed again (${run.failed} of ${run.attempted} failed on the first try)`);
  // Re-indexing the vault is its own job now (memory-index), so its
  // failures are reported against it instead of vanishing in a 202.
  return `ok: captured ${run.attempted} sources${run.failed ? ` (${run.failed} saved on the retry)` : ""}`;
}

// The vault the cockpit uses (lib/paths.ts): distill writes its proposed/ drafts and merged learnings there.
const VAULT_ROOT = manaPaths().vault;
const OWNER_LOGIN = OWNER.login;

const DISTILL_MODEL = process.env.MANA_DISTILL_MODEL || "claude-haiku-5-5";
const DISTILL_BUDGET_USD = process.env.MANA_DISTILL_BUDGET_USD || "2.00";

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


// Existing-memory snapshot fed into the distillation prompt so the model can
// reconcile instead of appending blind. Without this the "should be NEW
// signal" rule was unenforceable — the model never saw what was already in
// the files, so near-duplicates piled up (77 pattern files, a 479-line
// profile) and contradictions accumulated with equal weight.
interface ExistingMemory {
  profileTail: string;
  patternNames: string[];
  projectNames: string[];
  decisionTail: string;
}

async function readExistingMemory(vault: string): Promise<ExistingMemory> {
  const tail = async (rel: string, lines: number): Promise<string> => {
    try {
      const body = await fs.readFile(path.join(vault, rel), "utf8");
      return body.split("\n").slice(-lines).join("\n").trim();
    } catch {
      return "";
    }
  };
  const mdNames = async (rel: string): Promise<string[]> => {
    try {
      return (await fs.readdir(path.join(vault, rel)))
        .filter((n) => n.endsWith(".md") && !n.startsWith("_"))
        .map((n) => n.replace(/\.md$/, ""))
        .sort();
    } catch {
      return [];
    }
  };
  return {
    profileTail: await tail("00_Core/profile.md", 120),
    patternNames: await mdNames("40_Patterns"),
    projectNames: await mdNames("20_Projects"),
    decisionTail: await tail("30_Decisions/decision-log.md", 60),
  };
}

// Claude Code transcript digests, written nightly by tools/transcripts/
// harvest.mjs (launchd ai.mana.transcript-harvest on the Air, 22:30, ahead of
// this 23:00 pass). Raw transcripts never leave the Air; a digest is the
// user's typed prompts plus the assistant's prose, clipped, one file per
// session per UTC day under {vault}/.transcripts/<day>/. This is where nearly
// all of the owner's signal lives — cockpit chat is a rounding error next to it.
// Capped newest-first so a heavy week cannot blow the prompt budget.
const CC_DIGEST_TOTAL_CAP = 120_000;
async function readTranscriptDigests(sinceHours: number): Promise<string> {
  const root = path.join(VAULT_ROOT, ".transcripts");
  let days: string[];
  try {
    days = (await fs.readdir(root)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse();
  } catch {
    return "";
  }
  const cutoff = Date.now() - sinceHours * 3600 * 1000;
  const chunks: { mtime: number; body: string }[] = [];
  for (const day of days.slice(0, 6)) {
    const dir = path.join(root, day);
    let names: string[];
    try { names = (await fs.readdir(dir)).filter((n) => n.endsWith(".md")).sort(); } catch { continue; }
    for (const name of names) {
      const abs = path.join(dir, name);
      try {
        const st = await fs.stat(abs);
        if (st.mtimeMs < cutoff) continue;
        const body = (await fs.readFile(abs, "utf8")).trim();
        if (body) chunks.push({ mtime: st.mtimeMs, body: `--- claude-code ${day}/${name} ---\n${body}` });
      } catch {}
    }
  }
  chunks.sort((a, b) => b.mtime - a.mtime);
  const kept: string[] = [];
  let total = 0;
  for (const c of chunks) {
    if (total + c.body.length > CC_DIGEST_TOTAL_CAP) break;
    kept.push(c.body);
    total += c.body.length;
  }
  return kept.reverse().join("\n\n");
}


// Distillation prompt — written as a single instruction block, kept tight.
// The model is told to produce ONE markdown document with four sections,
// each entry sentence-length with a citation back to the chat that justifies
// it. Hallucination control = mandatory citations + "skip if no evidence."
// Dedup control = the existing-memory snapshot + "skip if already captured."
function buildPrompt(login: string, transcript: string, existing: ExistingMemory): string {
  const slug = slugForLogin(login);
  const ymd = isoDate();
  return `You are Companion's nightly memory pass for ${login}.

You will produce ONE markdown document of proposed updates to the user's
memory files. Do NOT write any other files. Output the markdown directly
in your response — the wrapping script captures stdout.

Read the transcript below carefully. Extract NEW signal in four categories.
Each entry must be sentence-length and cite the message that justifies it
(quote ≤15 words). If no evidence: skip the category entirely.

OUTPUT FORMAT (verbatim, including the headers):

# Proposed distillation — ${ymd} — ${login}

## profile.md (identity, preferences, communication style, recurring frictions)
- <entry> — _"<quote>"_
- ...

## observations-${ymd.slice(0,7)}.md (notable moments this session)
- <entry> — _"<quote>"_
- ...

## decision-log.md (explicit decisions committed to)
- ${ymd}: <decision> — _"<quote>"_
- ...

## 40_Patterns/<name>.md (multi-occurrence behaviors, name the pattern)
- **<pattern-name>**: <description> — _"<quote>"_
- ...

## 20_Projects/<name>.md (project state changes)
- **<project-name>**: <state change> — _"<quote>"_
- ...

RULES:
- Reconcile against EXISTING MEMORY below: if a candidate entry is already
  captured there (verbatim or paraphrased), SKIP it. If it contradicts an
  existing entry (a preference changed, a plan was replaced), DO include it
  and start the entry with "SUPERSEDES:" plus a ≤10-word quote of the old
  line, so the weekly curation pass can retire the stale one.
- Patterns: reuse an EXISTING pattern name exactly when the behavior
  matches — that appends to the existing file. Coin a new name only when
  nothing in the list fits.
- Projects: only STATE changes — shipped, blocked, decided, pivoted,
  milestone reached, direction changed. Implementation detail lives in git;
  do not restate it. Use a project name from the existing list exactly. If
  the work belongs to no listed project, put the entry under observations
  instead — do not invent project names.
- Profile entries: only specific-to-this-user facts. "Wants brevity" is
  fine; "values clarity" is too generic — anyone wants clarity.
- Decisions: only what was explicitly committed to ("let's do X", "yes
  ship it"). Hypotheticals do not count.
- Patterns: only if seen at least twice in this transcript or stated as a
  recurring behavior. One-offs go to observations, not patterns.
- Claude Code sessions are WORK sessions. From them extract how he works
  and decides: corrections he gives the agent, standing instructions,
  frustrations, explicit decisions, project state changes. Never restate
  code, file paths, commands or implementation detail — git holds those.
- Citation is mandatory. If you cannot cite, skip the entry.
- If a section has zero entries, write "- (no new signal)" under it.
- Total output ≤ 1500 words. Brevity beats completeness — better 5 sharp
  entries than 20 weak ones.

EXISTING MEMORY (for reconciliation — do NOT restate anything from here):

Existing pattern names (reuse these exactly when they fit):
${existing.patternNames.length ? existing.patternNames.map((n) => `- ${n}`).join("\n") : "- (none yet)"}

Existing project names (the ONLY valid targets for the 20_Projects section):
${existing.projectNames.length ? existing.projectNames.map((n) => `- ${n}`).join("\n") : "- (none — skip the 20_Projects section)"}

Recent profile entries:
${existing.profileTail || "(empty)"}

Recent decisions:
${existing.decisionTail || "(empty)"}

TRANSCRIPT (oldest first):

${transcript}
`;
}

interface DistillResult {
  ok: boolean;
  content?: string;
  bytes?: number;
  error?: string;
}

async function distillOne(login: string, sinceHours: number): Promise<DistillResult> {
  return runAsUser(login, async () => {
    const sinceTs = Math.floor(Date.now() / 1000) - sinceHours * 3600;
    const msgs = recentMessages(sinceTs);
    const ccDigests = login === OWNER_LOGIN ? await readTranscriptDigests(sinceHours) : "";
    if (msgs.length === 0 && !ccDigests) {
      return { ok: true, error: "no messages in window" };
    }
    // Build a flat transcript. Group by thread for context, then date-sort.
    const byThread = new Map<number, typeof msgs>();
    for (const m of msgs) {
      const arr = byThread.get(m.thread_id) ?? [];
      arr.push(m);
      byThread.set(m.thread_id, arr);
    }
    const lines: string[] = [];
    for (const [tid, ms] of byThread) {
      lines.push(`\n--- thread #${tid}${ms[0]?.thread_title ? ` "${ms[0].thread_title}"` : ""} ---`);
      for (const m of ms) {
        // Trim per-message — keep prompt reasonable. The mentor's full replies
        // are typically <2KB but pasted attachments can balloon.
        const body = m.content.length > 4000 ? m.content.slice(0, 4000) + "…[truncated]" : m.content;
        lines.push(`[${m.role}] ${body}`);
      }
    }
    if (ccDigests) {
      lines.push("\n--- Claude Code sessions (digests: his prompts + assistant prose; tool traffic removed) ---");
      lines.push(ccDigests);
    }
    const transcript = lines.join("\n").trim();
    const vault = vaultRootForUser(login);
    const existing = await readExistingMemory(vault);
    const prompt = buildPrompt(login, transcript, existing);

    // A pure text answer from claude -p, same auth as the cockpit mentor. The
    // transcript is a member's own words, so the call is sealed: no tool, no
    // connection, none of the machine's settings, an empty folder, and no
    // file for an @path in what they wrote (lib/ai/claude.ts).
    // Sonnet, not the CLI default (Opus): this is a background extraction, and
    // Opus on a 15-25 KB prompt blew through the old 0.50 cap most nights.
    // A budget overrun exits 1 with the error on STDOUT and nothing on stderr,
    // which is why the log showed a bare "claude exited 1:" for weeks.
    const args = [
      "-p",
      "--model", DISTILL_MODEL,
      "--max-budget-usd", DISTILL_BUDGET_USD,
      prompt,
    ];

    return new Promise<DistillResult>((resolve) => {
      let stdout = "";
      let stderr = "";
      const child = spawnOneShot(false, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, FORCE_COLOR: "0" },
      });
      child.stdout.on("data", (b: Buffer) => { stdout += b.toString(); });
      child.stderr.on("data", (b: Buffer) => { stderr += b.toString(); });
      child.on("error", (e) => resolve({ ok: false, error: e.message }));
      child.on("close", async (code) => {
        if (code !== 0) {
          resolve({ ok: false, error: `claude exited ${code}: ${(stderr.trim() || stdout.trim()).slice(0, 500)}` });
          return;
        }
        // Harness system-reminder tags occasionally leak into claude -p
        // output; one landed in profile.md as an instruction-shaped line.
        // Memory files must never contain them.
        const content = stdout.replace(/<system-reminder>[\s\S]*?<\/system-reminder>\n?/g, "");
        resolve({ ok: true, content, bytes: content.length });
      });
    });
  });
}

// Shared parse-and-append logic (mirrors /api/memory/approve in server.ts).
// Both code paths should land identical bytes on disk so the user can't tell
// whether a save came from clicking "Save to memory" or from auto-merge.
async function mergeDraftIntoVault(vault: string, raw: string): Promise<void> {
  type Section = { target: string; entries: string[] };
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const line of raw.split("\n")) {
    // \S+ (not [\w/.-]+) so placeholder headers like "## 40_Patterns/<name>.md
    // (multi-occurrence...)" still open a section. The model sometimes keeps
    // the literal <name> from the OUTPUT FORMAT; with the old strict charset
    // the header didn't match and the section's bullets silently fell through
    // into whatever section came before (patterns landed in decision-log).
    const h = line.match(/^##\s+(\S+\.md)\b/);
    if (h && h[1]) {
      current = { target: h[1], entries: [] };
      sections.push(current);
      continue;
    }
    const bullet = line.match(/^-\s+(.+)$/);
    if (bullet && bullet[1] && current) {
      const txt = bullet[1].trim();
      if (txt.startsWith("(no new signal)")) continue;
      current.entries.push(txt);
    }
  }
  for (const sec of sections) {
    if (!sec.entries.length) continue;
    const buckets = new Map<string, string[]>();
    const push = (rel: string, line: string): void => {
      const arr = buckets.get(rel) ?? [];
      arr.push(line);
      buckets.set(rel, arr);
    };
    // Header basename, usable as a fallback file name when the model wrote a
    // real name in the header ("## 40_Patterns/vent-then-redirect.md") and
    // plain bullets under it. Placeholders ("<name>") don't qualify.
    const headerBase = path.basename(sec.target, ".md");
    const headerName = /^[\w][\w .-]*$/.test(headerBase) ? headerBase : "";
    if (sec.target.endsWith("profile.md")) {
      for (const e of sec.entries) push("00_Core/profile.md", `- ${e}`);
    } else if (/observations-\d{4}-\d{2}\.md$/.test(sec.target)) {
      for (const e of sec.entries) push(`10_Now/observations-${isoDate().slice(0, 7)}.md`, `- ${e}`);
    } else if (sec.target.endsWith("decision-log.md")) {
      for (const e of sec.entries) push("30_Decisions/decision-log.md", `- ${e}`);
    } else if (sec.target.includes("20_Projects")) {
      const obsRel = `10_Now/observations-${isoDate().slice(0, 7)}.md`;
      for (const e of sec.entries) {
        const m = e.match(/^\*\*([\w .-]+)\*\*:\s*(.+)$/);
        const raw = m && m[1] ? m[1].trim() : headerName;
        const name = raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
        const body = m && m[2] ? m[2] : e;
        const rel = `20_Projects/${name}.md`;
        const exists = name ? await fs.access(path.join(vault, rel)).then(() => true, () => false) : false;
        // Only append to project files that already exist — new project
        // files are created deliberately (by the owner or an agent), never by
        // the nightly pass. Unmatched entries keep their signal in the
        // observations stream instead of spawning orphan project files.
        if (exists) push(rel, `- ${body}`);
        else push(obsRel, `- [project:${name || "unknown"}] ${body}`);
      }
    } else if (sec.target.includes("40_Patterns") || sec.target === "<name>.md") {
      for (const e of sec.entries) {
        const m = e.match(/^\*\*([\w-]+)\*\*:\s*(.+)$/);
        const slug = m && m[1] ? m[1] : (headerName || "uncategorized");
        const body = m && m[2] ? m[2] : e;
        push(`40_Patterns/${slug}.md`, `- ${body}`);
      }
    } else {
      continue;
    }
    for (const [rel, lines] of buckets) {
      const abs = path.join(vault, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      // isoDate() = the owner's zone, matching every other date stamp in the
      // pipeline. toISOString() is UTC and mislabeled entries near midnight.
      const header = `\n\n## ${isoDate()}\n`;
      let existing = "";
      try { existing = await fs.readFile(abs, "utf8"); } catch {}
      // Quote-based dedup: citations are mandatory, so an entry whose quote
      // already appears in the target file is a re-extraction of the same
      // moment (the prompt-side reconciliation only sees pattern NAMES, not
      // file contents — this is the deterministic backstop).
      const fresh = lines.filter((l) => {
        const q = l.match(/_"([^"]{8,})"_/);
        return !(q && q[1] && existing.includes(q[1]));
      });
      if (!fresh.length) continue;
      const next = (existing.trim() ? existing.trimEnd() : `# ${path.basename(rel, ".md")}`) + header + fresh.join("\n") + "\n";
      await fs.writeFile(abs, next, "utf8");
    }
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const userArgIdx = args.indexOf("--user");
  const userArg = userArgIdx >= 0 ? args[userArgIdx + 1] : null;
  const sinceArgIdx = args.indexOf("--since");
  const sinceRaw = sinceArgIdx >= 0 ? args[sinceArgIdx + 1] : null;
  const sinceOverride = sinceRaw ? parseInt(sinceRaw, 10) || 24 : null;

  // Watermark: without an explicit --since, walk from the last SUCCESSFUL run
  // instead of a fixed 24h. A failed night no longer silently drops a day —
  // the next run picks up the gap. Clamped to [24h, 96h] so a long outage
  // can't blow the prompt budget (beyond 96h the tail is lost; acceptable).
  const windowFor = (login: string): number => {
    if (sinceOverride !== null) return sinceOverride;
    const last = Number(getSetting(`user:${login}:distillation.last_success`) || 0);
    if (!last) return 24;
    const hours = Math.ceil((Date.now() / 1000 - last) / 3600);
    return Math.min(Math.max(hours, 24), 96);
  };

  const targets: string[] = userArg
    ? [userArg.toLowerCase()]
    // Members whose AI is off (Members page) get no nightly AI runs.
    : allUserLogins().filter((u) => members.aiAllowed(u)).filter((u) => {
        // Per-user opt-in via settings. Owner defaults to ON, members OFF.
        const key = `user:${u}:distillation.enabled`;
        const current = getSetting(key);
        if (current === null) return u === OWNER_LOGIN;
        return current === "true" || current === "1";
      });

  if (targets.length === 0) {
    console.log("[distill] no users have distillation enabled");
    return;
  }

  for (const login of targets) {
    const sinceHours = windowFor(login);
    if (login === OWNER_LOGIN) {
      try {
        const status = await captureSentinel(login, sinceHours);
        setSetting(`user:${login}:distillation.last_run`, String(Math.floor(Date.now() / 1000)));
        setSetting(`user:${login}:distillation.last_status`, status);
        setSetting(`user:${login}:distillation.last_success`, String(Math.floor(Date.now() / 1000)));
        console.log(`[distill] ${status}`);
      } catch (e) {
        setSetting(`user:${login}:distillation.last_status`, "error: memory capture incomplete; retry next run");
        console.error(`[distill] memory capture incomplete; retry next run: ${e instanceof Error ? e.message : String(e)}`);
        // Exit non-zero so run-job.sh reports it. The loop still finishes the other users.
        process.exitCode = 1;
      }
      continue;
    }
    console.log(`[distill] ${login} — walking last ${sinceHours}h`);
    const r = await distillOne(login, sinceHours);
    // Distill then merge in one pass — no draft, no grace window. The nightly
    // run extracts the last 24h and folds it straight into the vault, then
    // keeps a dated copy in proposed/reviewed/ for the record (this is what
    // the Memory tab lists). Manual edits still go through the cockpit UI.
    let status: string;
    if (r.ok && r.content && r.content.trim()) {
      try {
        const vault = vaultRootForUser(login);
        await runAsUser(login, () => mergeDraftIntoVault(vault, r.content as string));
        const reviewedDir = path.join(vault, "proposed", "reviewed");
        await fs.mkdir(reviewedDir, { recursive: true });
        const archive = path.join(reviewedDir, `distillation-${isoDate()}.md`);
        await fs.writeFile(archive, r.content, "utf8");
        status = `ok: ${r.bytes}B merged → ${path.basename(archive)}`;
      } catch (e) {
        status = `error: merge failed — ${e instanceof Error ? e.message : String(e)}`;
      }
    } else {
      status = r.ok ? `ok: ${r.error || "no work"}` : `error: ${r.error}`;
    }
    console.log(`[distill] ${login} — ${status}`);
    if (status.startsWith("error")) process.exitCode = 1;
    if (r.ok && !status.startsWith("error")) {
      setSetting(`user:${login}:distillation.last_success`, String(Math.floor(Date.now() / 1000)));
    }
    setSetting(`user:${login}:distillation.last_run`, String(Math.floor(Date.now() / 1000)));
    setSetting(`user:${login}:distillation.last_status`, status);
  }
}

void main().catch((e) => {
  console.error("[distill] fatal:", e);
  process.exit(1);
});
