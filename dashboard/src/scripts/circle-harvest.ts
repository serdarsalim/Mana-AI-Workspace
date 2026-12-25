#!/usr/bin/env node
// Nightly circle harvest. Walks a wider window of recent chat (default 7 days)
// for one user and asks claude -p: which PEOPLE does he keep mentioning who
// aren't in his circle yet? Each hit is staged as a person-kind proposal in the
// circle confirm queue (circle_pending) — never added directly. The bell shows
// "Add <name>?"; the owner accepts (creates the contact) or rejects (and the name
// goes on an ignore list so we don't pester him about it again).
//
// This is the deliberately-quiet alternative to the keeper blurting "you sure
// mention Faruk a lot!" mid-conversation. Capture happens off to the side.
//
// Usage: node dist/scripts/circle-harvest.mjs --user <login> [--since 168h]
// Runs under launchd nightly, just after distill. Same auth as the mentor.

import { spawnOneShot } from "../lib/ai/index.js";
import { runAsUser, recentMessages, allUserLogins, members, getSetting, setSetting } from "../lib/db.js";
import { OWNER } from "../lib/owner.js";
import { manaPaths } from "../lib/paths.js";
import { listPeople, listPersonSuggestions, ignoredSuggestNames, createPending } from "../lib/circle.js";

const VAULT_ROOT = manaPaths().vault;
const OWNER_LOGIN = OWNER.login;


function normName(s: string): string { return s.trim().toLowerCase().replace(/\s+/g, " "); }

// What the model must NOT propose: people already in the circle, already waiting
// in the confirm queue, or already waved off. Returned as a display list for the
// prompt plus a normalized set for post-filtering (belt and suspenders).
function knownNames(): { display: string[]; skip: Set<string> } {
  const people = listPeople().map((p) => p.name);
  const pending = listPersonSuggestions().map((s) => s.person_hint ?? "").filter(Boolean);
  const ignored = ignoredSuggestNames();
  const skip = new Set([...people, ...pending, ...ignored].map(normName));
  return { display: people, skip };
}

function buildPrompt(transcript: string, known: string[]): string {
  return `You are Mana's nightly circle-harvest pass. Your only job: find PEOPLE the
user keeps talking about who are NOT yet saved in his circle, so he can be
offered to add them.

Read the transcript. Propose a person ONLY if ALL hold:
- They are a real, named individual (a first name at minimum), not a company,
  product, place, or public figure mentioned in passing.
- They come up more than once, OR are clearly someone in his life (a colleague,
  friend, family member, collaborator), not a one-off reference.
- They are NOT already in his circle. These people are already saved — never
  propose any of them: ${known.length ? known.join(", ") : "(none yet)"}.

For each person output EXACTLY one line, nothing else on the line:

SUGGEST: <name> :: <one sentence on who they are / why they matter> :: company=<co or -> title=<role or ->

Rules:
- Be conservative. A wrong suggestion is worse than a missed one. If unsure, skip.
- Quote ≤12 words of his own words inside the sentence as evidence.
- company/title only if the transcript actually says so, else a dash.
- If nobody qualifies, output the single line: NONE
- No preamble, no summary, no markdown — just SUGGEST lines or NONE.

TRANSCRIPT (oldest first):

${transcript}
`;
}

interface Suggestion { name: string; why: string; company: string | null; title: string | null; }

function parseSuggestions(raw: string, skip: Set<string>): Suggestion[] {
  const out: Suggestion[] = [];
  const seen = new Set<string>();
  for (const line of raw.split("\n")) {
    const m = line.match(/^\s*SUGGEST:\s*(.+)$/i);
    if (!m || !m[1]) continue;
    const parts = m[1].split("::").map((s) => s.trim());
    const name = (parts[0] || "").replace(/^["']|["']$/g, "").trim();
    if (!name) continue;
    const key = normName(name);
    if (skip.has(key) || seen.has(key)) continue;
    seen.add(key);
    const why = parts[1] || `You mentioned ${name} recently.`;
    const kv = (parts[2] || "");
    const co = kv.match(/company=([^]*?)(?:\s+title=|$)/i)?.[1]?.trim();
    const ti = kv.match(/title=([^]*?)$/i)?.[1]?.trim();
    out.push({
      name,
      why,
      company: co && co !== "-" ? co : null,
      title: ti && ti !== "-" ? ti : null,
    });
  }
  return out;
}

async function harvestOne(login: string, sinceHours: number): Promise<{ ok: boolean; staged: number; error?: string }> {
  return runAsUser(login, async () => {
    const sinceTs = Math.floor(Date.now() / 1000) - sinceHours * 3600;
    const msgs = recentMessages(sinceTs);
    if (msgs.length === 0) return { ok: true, staged: 0, error: "no messages in window" };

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
        const body = m.content.length > 4000 ? m.content.slice(0, 4000) + "…[truncated]" : m.content;
        lines.push(`[${m.role}] ${body}`);
      }
    }
    const transcript = lines.join("\n").trim();
    const { display, skip } = knownNames();
    const prompt = buildPrompt(transcript, display);

    // The owner's harvest runs as before. A member's transcript is their own words, so their call is sealed: no
    // tool, no file, and an empty folder instead of the owner's vault (lib/ai/claude.ts).
    const raw = await new Promise<string>((resolve, reject) => {
      let stdout = ""; let stderr = "";
      const child = spawnOneShot(login === OWNER_LOGIN, ["-p", "--max-budget-usd", "0.30", prompt], {
        stdio: ["ignore", "pipe", "pipe"],
        cwd: VAULT_ROOT,
        env: { ...process.env, FORCE_COLOR: "0" },
      });
      child.stdout.on("data", (b: Buffer) => { stdout += b.toString(); });
      child.stderr.on("data", (b: Buffer) => { stderr += b.toString(); });
      child.on("error", (e) => reject(e));
      child.on("close", (code) => code === 0 ? resolve(stdout) : reject(new Error(`claude exited ${code}: ${stderr.slice(0, 300)}`)));
    });

    const suggestions = parseSuggestions(raw, skip);
    for (const s of suggestions) {
      createPending({
        targetKind: "person",
        personHint: s.name,
        suggestion: s.why,
        payload: { name: s.name, company: s.company, title: s.title },
        source: "harvest",
      });
    }
    return { ok: true, staged: suggestions.length };
  });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const userArgIdx = args.indexOf("--user");
  const userArg = userArgIdx >= 0 ? args[userArgIdx + 1] : null;
  const sinceArgIdx = args.indexOf("--since");
  const sinceRaw = sinceArgIdx >= 0 ? args[sinceArgIdx + 1] : "168h";
  const sinceHours = parseInt(sinceRaw || "168", 10) || 168;

  const targets: string[] = userArg
    ? [userArg.toLowerCase()]
    // Members whose AI is off (Members page) get no nightly AI runs.
    : allUserLogins().filter((u) => members.aiAllowed(u)).filter((u) => {
        // Opt-in. Owner defaults ON, members OFF — mirrors distillation.
        const key = `user:${u}:circle.suggest.enabled`;
        const current = getSetting(key);
        if (current === null) return u === OWNER_LOGIN;
        return current === "true" || current === "1";
      });

  if (targets.length === 0) {
    console.log("[circle-harvest] no users opted in");
    return;
  }

  for (const login of targets) {
    console.log(`[circle-harvest] ${login} — walking last ${sinceHours}h`);
    let status: string;
    try {
      const r = await harvestOne(login, sinceHours);
      status = r.ok ? `ok: ${r.staged} staged${r.error ? ` (${r.error})` : ""}` : `error: ${r.error}`;
    } catch (e) {
      status = `error: ${e instanceof Error ? e.message : String(e)}`;
    }
    console.log(`[circle-harvest] ${login} — ${status}`);
    // Exit non-zero so run-job.sh reports it; the other users still run.
    if (status.startsWith("error")) process.exitCode = 1;
    setSetting(`user:${login}:circle.suggest.last_run`, String(Math.floor(Date.now() / 1000)));
    setSetting(`user:${login}:circle.suggest.last_status`, status);
  }
}

void main().catch((e) => {
  console.error("[circle-harvest] fatal:", e);
  process.exit(1);
});
