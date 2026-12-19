#!/usr/bin/env node
// Mana transcript harvest — Claude Code sessions → vault digests.
//
// Why: nearly all of the owner's interaction happens in Claude Code, not cockpit
// chat, and the nightly distill only ever saw cockpit chat (plus the remember
// plugin's one-line notes, which went stale in June). This job condenses each
// day's Claude Code sessions into small markdown digests inside the vault so
// distill.ts can read them alongside cockpit chat.
//
// What it writes: {vault}/.transcripts/<UTC day>/<project>__<session8>.md —
// the user's typed prompts and the assistant's prose, clipped. Tool calls,
// tool results, thinking, slash-command scaffolding, subagent sidechains and
// harness meta lines are dropped. Raw transcripts never leave this machine.
//
// Idempotent: every day-file for the last two UTC days is regenerated from
// scratch on each run, so a missed night is repaired by the next one.
// Day folders older than KEEP_DAYS are pruned. The folder is gitignored.
//
// Runs on the owner's laptop via launchd ai.mana.transcript-harvest (22:30 local, before
// the server's 23:00 distill). Run by hand: node tools/transcripts/harvest.mjs
// Env: MANA_VAULT_ROOT, CLAUDE_PROJECTS_DIR, HARVEST_DAYS (default 2).

import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { manaPaths } from "../../mcp/src/paths.js";

// The vault as mcp/src/paths.js finds it: MANA_VAULT_ROOT, else the code root this file runs from.
const VAULT = manaPaths().vault;
const SRC = process.env.CLAUDE_PROJECTS_DIR || path.join(os.homedir(), ".claude", "projects");
const OUT = path.join(VAULT, ".transcripts");
const HARVEST_DAYS = Math.max(1, Number(process.env.HARVEST_DAYS || 2));
const KEEP_DAYS = 14;
const USER_CAP = 800;      // chars per user prompt
const ASSIST_CAP = 300;    // chars per assistant reply
const SESSION_CAP = 16000; // chars per session-day digest

const log = (...a) => console.log(new Date().toISOString(), "[harvest]", ...a);
const dayOf = (iso) => iso.slice(0, 10);
const utcDayShift = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

const NOISE = ["<command-", "<local-command", "[Request interrupted", "<system-reminder", "<task-notification", "<ci-monitor-event", "<bash-input", "<bash-stdout"];
function isNoise(t) {
  const s = t.trimStart();
  return !s || NOISE.some((p) => s.startsWith(p));
}

function clip(s, n) {
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  return s.length > n ? s.slice(0, n) + "…[truncated]" : s;
}

async function harvestFile(file, minDay, buckets) {
  let raw;
  try { raw = await fs.readFile(file, "utf8"); } catch { return; }
  for (const line of raw.split("\n")) {
    if (!line) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== "user" && o.type !== "assistant") continue;
    if (o.isMeta || o.isSidechain) continue;
    const ts = o.timestamp;
    if (typeof ts !== "string" || dayOf(ts) < minDay) continue;
    const text = textOf(o.message?.content);
    if (!text) continue;
    if (o.type === "user" && isNoise(text)) continue;
    const session = o.sessionId || path.basename(file, ".jsonl");
    const key = `${dayOf(ts)}|${session}`;
    let b = buckets.get(key);
    if (!b) {
      b = { day: dayOf(ts), session, cwd: o.cwd || "", entries: [], first: ts, last: ts };
      buckets.set(key, b);
    }
    if (!b.cwd && o.cwd) b.cwd = o.cwd;
    b.last = ts;
    const prev = b.entries[b.entries.length - 1];
    // Streaming writes one jsonl line per content block; fold same-role runs.
    if (prev && prev.role === o.type) prev.text += "\n" + text;
    else b.entries.push({ role: o.type, text });
  }
}

function render(b) {
  const project = b.cwd ? path.basename(b.cwd) : "unknown";
  const prompts = b.entries.filter((e) => e.role === "user").length;
  const head = [
    `# Claude Code session — ${project} — ${b.day}`,
    "",
    `project: ${project}`,
    `cwd: ${b.cwd || "?"}`,
    `session: ${b.session}`,
    `span: ${b.first} → ${b.last}`,
    `prompts: ${prompts}`,
    "",
  ].join("\n");
  const lines = b.entries.map((e) => `[${e.role}] ${clip(e.text, e.role === "user" ? USER_CAP : ASSIST_CAP)}`);
  let body = lines.join("\n\n");
  if (body.length > SESSION_CAP) {
    // Keep the opening (what he asked for) and the ending (what he corrected).
    const half = Math.floor(SESSION_CAP / 2);
    const headPart = [], tailPart = [];
    let n = 0;
    for (const l of lines) { if (n + l.length > half) break; headPart.push(l); n += l.length + 2; }
    n = 0;
    for (let i = lines.length - 1; i >= headPart.length; i--) { const l = lines[i]; if (n + l.length > half) break; tailPart.unshift(l); n += l.length + 2; }
    body = [...headPart, "…[middle of session elided]", ...tailPart].join("\n\n");
  }
  return { project, prompts, text: head + "\n" + body + "\n" };
}

async function main() {
  const minDay = utcDayShift(HARVEST_DAYS - 1);
  let dirs;
  try { dirs = await fs.readdir(SRC); } catch (e) { log(`no transcripts dir at ${SRC}: ${e.message}`); return; }

  // Only files touched recently can contain entries in the window.
  const mtimeCutoff = Date.now() - (HARVEST_DAYS + 1) * 86400000;
  const buckets = new Map();
  let scanned = 0;
  for (const d of dirs) {
    const dir = path.join(SRC, d);
    let names;
    try { names = await fs.readdir(dir); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      const abs = path.join(dir, n);
      let st;
      try { st = await fs.stat(abs); } catch { continue; }
      if (st.mtimeMs < mtimeCutoff) continue;
      scanned++;
      await harvestFile(abs, minDay, buckets);
    }
  }

  // Regenerate the window's day folders wholesale so removed/renamed sessions
  // do not leave stale digests behind.
  for (let i = 0; i < HARVEST_DAYS; i++) {
    await fs.rm(path.join(OUT, utcDayShift(i)), { recursive: true, force: true });
  }

  let written = 0, bytes = 0, prompts = 0;
  const perProject = new Map();
  for (const b of buckets.values()) {
    if (!b.entries.some((e) => e.role === "user")) continue; // nothing he typed
    const r = render(b);
    const dir = path.join(OUT, b.day);
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${r.project}__${b.session.slice(0, 8)}.md`);
    await fs.writeFile(file, r.text, "utf8");
    written++; bytes += r.text.length; prompts += r.prompts;
    perProject.set(r.project, (perProject.get(r.project) || 0) + r.prompts);
  }

  // Prune old day folders.
  const keepFrom = utcDayShift(KEEP_DAYS);
  let pruned = 0;
  try {
    for (const d of await fs.readdir(OUT)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < keepFrom) { await fs.rm(path.join(OUT, d), { recursive: true, force: true }); pruned++; }
    }
  } catch {}

  const summary = [...perProject.entries()].sort((a, b) => b[1] - a[1]).map(([p, n]) => `${p}:${n}`).join(" ");
  log(`scanned ${scanned} files → ${written} session-days, ${prompts} prompts, ${(bytes / 1024).toFixed(0)} KB (since ${minDay}); pruned ${pruned}; ${summary}`);
}

main().catch((e) => { log(`fatal: ${e?.stack || e}`); process.exit(1); });
