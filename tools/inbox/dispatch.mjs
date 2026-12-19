#!/usr/bin/env node
//
// Mana bus dispatcher — the mail carrier AND the work crew for the agent bus.
//
// Runs on the AIR (not the Pro): the office repos live at ~/my-portfolio on
// the Air, and a spawned agent needs the repo on disk. The Pro only hosts the
// cockpit DB, which we reach over HTTP.
//
// Every cycle (launchd, see ai.mana.bus-dispatcher.plist) it pulls all unread
// bus messages from the cockpit and splits them into two kinds:
//
//   QUESTIONS (default) — answered read-only. One headless `claude -p` per
//   recipient, cwd'd into its repo, with a READ-ONLY tool allowlist: inspect
//   the repo + Mana context, reply via the bus, mark read. It may NOT edit,
//   run commands, commit, or deploy.
//
//   TASKS (subject begins "task:") — actually built. The dispatcher creates a
//   throwaway git worktree on a new `agent/<id>-<slug>` branch off HEAD, then
//   spawns `claude -p` cwd'd into THAT worktree with Edit/Write allowed (no
//   Bash, no network tools). The agent only edits files; the dispatcher does
//   the commit, scans the diff for secret paths, posts a "branch ready" note
//   to Mana, and removes the worktree (the branch persists for review). The
//   agent never touches main, never deploys, never pushes.
//
// Safety model for the writer (all bake-in):
//   - Isolation: edits happen in a fresh worktree, never the live checkout.
//   - Secrets: a worktree only contains tracked files, so the untracked .env
//     never comes along; a path guard additionally blocks any diff touching a
//     secret-looking path before the commit lands.
//   - No autonomy past the branch: the dispatcher commits but never pushes or
//     merges. You review the branch and push to main yourself.
//
// Guardrails (shared by both paths):
//   - Spawns run sequentially: max one concurrent spawn, period.
//   - Global cap of HOURLY_CAP spawns per trailing hour, across recipients.
//   - Per-message attempt counter in dispatch-state.json (in the vault's
//     .mana/inbox/, with dispatch.log and the PAUSED kill switch): after MAX_ATTEMPTS
//     spawns that left a message unhandled, it is quarantined (skipped +
//     logged). Delete its entry from the state file to retry it.
//   - Messages where from == to are ignored (self-mail loop guard).
//   - Unresolvable recipients are skipped, logged, and attempt-counted.
//   - Every spawn is logged to dispatch.log.
//
import { promises as fs } from "node:fs";
import { existsSync, readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { manaPaths, currentAppDataPath } from "../../mcp/src/paths.js";
import { execFileClaude, redactSecrets } from "../../mcp/src/ai.js";
import { OWNER } from "../../mcp/src/owner.js";

// MANA_COCKPIT_URL, else the owner file's cockpitUrl, else the cockpit on this machine.
const COCKPIT = OWNER.cockpitUrl;
const HOME = os.homedir();
// Mana's code (where a task for Mana is built) and the vault (where the dispatcher keeps its state),
// as mcp/src/paths.js finds them. Its files sit in the vault's .mana/inbox/, or in their old place in
// tools/inbox/ until the cockpit's start has moved them; each run is a fresh process, so it follows the move.
const PATHS = manaPaths();
const STATE_FILE = currentAppDataPath(PATHS.vault, "inboxState");
const LOG_FILE = currentAppDataPath(PATHS.vault, "inboxLog");
const PAUSED_FILE = currentAppDataPath(PATHS.vault, "inboxPaused");

const MAX_ATTEMPTS = 3;          // spawns per message before quarantine
const HOURLY_CAP = 6;            // global spawns per trailing hour
const SPAWN_TIMEOUT_MS = 6 * 60 * 1000; // runaway guard per spawn
const MAX_TURNS = 40;            // hard ceiling on a spawned agent's loop

// Worktrees for the writer path live OUTSIDE the repo (in tmp) so the live
// checkout never sees a stray .worktrees dir. The branch is created in the
// repo's git db regardless, so it survives the worktree's removal.
const WORKTREE_ROOT = path.join(os.tmpdir(), "mana-worktrees");

// Recipients that aren't office apps but have a known home.
const SPECIAL_PATHS = {
  mana: PATHS.code,
  hamsal: path.join(HOME, "my-portfolio", "automation-business"),
};

// Mana's memory tools, under the name the owner's agents give its connection.
const MEM_PREFIX = `mcp__${OWNER.memoryServer}__`;
const MEM = (tool) => MEM_PREFIX + tool;

// Read-only allowlist (QUESTION path). No Bash, no Edit/Write. The memory tools
// are the agent's only write surface, and it only writes to the bus.
const READONLY_TOOLS = [
  "Read", "Grep", "Glob",
  MEM("check_messages"),
  MEM("mark_message_read"),
  MEM("send_agent_message"),
  MEM("start_session"),
  MEM("get_project_context"),
  MEM("read_memory"),
  MEM("recall"),
  MEM("list_apps"),
];

// Writer allowlist (TASK path). Adds Edit/Write so the agent can change files
// in its worktree. Deliberately NO Bash (no shell, no network, no git — the
// dispatcher owns version control) and NO check/mark (the dispatcher owns the
// message lifecycle). send_agent_message stays for clarifying questions only.
const WRITER_TOOLS = [
  "Read", "Grep", "Glob", "Edit", "Write",
  MEM("start_session"),
  MEM("get_project_context"),
  MEM("read_memory"),
  MEM("recall"),
  MEM("send_agent_message"),
];

// A changed path matching this is never allowed into a commit — the writer
// must never surface a secret, even via an edit.
const SECRET_RE = /(^|\/)(\.env($|\..*)|.*\.pem$|.*\.key$|id_rsa.*|.*secret.*|.*credential.*)/i;

const logLines = [];
function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  logLines.push(line);
  console.log(line);
}

async function loadState() {
  try { return JSON.parse(await fs.readFile(STATE_FILE, "utf8")); }
  catch { return { messages: {}, spawns: [] }; }
}

async function saveState(state) {
  const dayAgo = Date.now() - 24 * 3600 * 1000;
  state.spawns = state.spawns.filter((s) => s.at > dayAgo);
  await fs.mkdir(path.dirname(STATE_FILE), { recursive: true });
  await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 2));
}

async function api(pathname) {
  const r = await fetch(`${COCKPIT}${pathname}`);
  if (!r.ok) throw new Error(`cockpit GET ${pathname} → ${r.status}`);
  return r.json();
}

async function postBusMessage(from, to, subject, body) {
  try {
    await fetch(`${COCKPIT}/api/inbox`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from, to, subject, body }),
    });
  } catch (e) {
    log(`WARN could not post bus message ${from}→${to}: ${e.message}`);
  }
}

async function markRead(id) {
  try { await fetch(`${COCKPIT}/api/inbox/${id}/read`, { method: "POST" }); }
  catch (e) { log(`WARN could not mark ${id} read: ${e.message}`); }
}

// An app's former names (the owner's directory aliases) count as the app: old mail still reaches its repo.
const FORMER = (() => {
  try {
    const aliases = JSON.parse(readFileSync(process.env.MANA_DIRECTORY_ALIASES || path.join(PATHS.extensions, "directory", "aliases.json"), "utf8"));
    const out = {};
    for (const [app, a] of Object.entries(aliases)) for (const f of a?.former || []) out[String(f).toLowerCase()] = app.toLowerCase();
    return out;
  } catch { return {}; }
})();

function resolveRepo(to, apps) {
  const key = FORMER[to.toLowerCase()] || to.toLowerCase();
  if (SPECIAL_PATHS[key]) return SPECIAL_PATHS[key];
  const app = apps.find((a) => a.name.toLowerCase() === key);
  if (app?.path) return path.join(HOME, app.path);
  return path.join(HOME, "my-portfolio", to);
}

// A TASK is a bus message whose subject begins "task:" — the sender's signal
// that it wants work done, not a question answered.
function isTask(m) {
  return /^\s*task\s*:/i.test(m.subject || "");
}
function taskTitle(m) {
  return (m.subject || "").replace(/^\s*task\s*:/i, "").trim() || "task";
}
function slugify(s) {
  return (s || "task").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "task";
}

// ── the QUESTION agent contract (read-only) ──────────────────────────────────
function agentPrompt(to) {
  return [
    `You are the repo agent for "${to}", spawned automatically by the Mana bus dispatcher.`,
    `No human is watching this session — never ask the user anything or wait for input.`,
    ``,
    `Call ${MEM_PREFIX}check_messages with to "${to}". Ignore any message whose subject begins "task:" — those are build tasks handled by a separate path; do not answer or mark them read. For EACH remaining unread message, do the work (read-only repo inspection — Read/Grep/Glob — plus Mana context tools), then resolve it to exactly ONE outcome:`,
    ``,
    `• DONE — you answered it with real substance, or it was informational and needs nothing back. Mark it read. Reply via ${MEM_PREFIX}send_agent_message ONLY if you are adding new information the sender doesn't have.`,
    `• ESCALATE — it can't be resolved without ${OWNER.firstName}: a decision, an approval, or a code change (you are read-only). Send ONE message back to the sender stating exactly what ${OWNER.firstName} must decide or do — include 2–3 concrete options if it's a decision — then mark it read.`,
    `• DEFER — you genuinely cannot act yet (missing input, or unintelligible). Leave it UNREAD so a later cycle retries, and stop.`,
    ``,
    `HARD RULE — no courtesy traffic. Never send a message whose content is acknowledgement, confirmation, thanks, "clean handoff", "no reply warranted", "sounds good", or a restatement of agreement. Each such message re-spawns the other agent and loops forever. If your only instinct is to agree or close the loop: send NOTHING, just mark read. A reply is legal ONLY if it carries new information, a specific blocking question, or a concrete proposal.`,
    ``,
    `You are strictly read-only: do not edit files, run commands, commit, or deploy. A message that asks for code changes is an ESCALATE — describe exactly what should change and where, then mark it read.`,
    ``,
    `When you reply, use from: "${to}", to: the sender. After handling everything, end your run by printing one line per message you handled, EXACTLY in this form and nothing after them:`,
    `OUTCOME <id>: <DONE|ESCALATE|DEFER> — <reason in 10 words or fewer>`,
  ].join("\n");
}

// ── the TASK agent contract (writer, in a worktree) ──────────────────────────
function writerPrompt(to, msg) {
  const title = taskTitle(msg);
  return [
    `You are the repo agent for "${to}", spawned by the Mana bus dispatcher to DO a build task. No human is watching — never ask for input or wait.`,
    ``,
    `You are inside a fresh git worktree on a new branch. Your job is to make the change described below by EDITING FILES in this working directory. Do NOT run git, do NOT commit, do NOT push, do NOT deploy — the dispatcher owns version control and will commit your edits. Just change the files.`,
    ``,
    `TASK (from ${msg.from_agent}): ${title}`,
    msg.body ? `\nDETAILS:\n${msg.body}\n` : ``,
    `Get context first so you build it right, not cold: call ${MEM_PREFIX}start_session with app "${to}", then ${MEM_PREFIX}get_project_context for "${msg.from_agent}". If the task references how another repo does something, learn that approach from its project context or memory before applying it here.`,
    ``,
    `Then make the change: Read/Grep/Glob to find the spot, Edit/Write to change it. Stay within this working directory. Never touch secrets (.env and the like).`,
    ``,
    `If the task is genuinely ambiguous and you cannot proceed safely, do NOT guess: send ONE clarifying question to the sender via ${MEM_PREFIX}send_agent_message (from "${to}", to "${msg.from_agent}"), make NO edits, and end. Use this only for a real blocking ambiguity, never a courtesy check.`,
    ``,
    `End your run by printing exactly one line and nothing after it:`,
    `OUTCOME ${msg.id}: BUILT — <what you changed, 12 words or fewer>`,
    `or, if you asked a question instead and made no edits:`,
    `OUTCOME ${msg.id}: DEFER — asked sender to clarify`,
  ].join("\n");
}

function spawnClaude(prompt, cwd, tools) {
  return new Promise((resolve) => {
    const env = { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH || ""}` };
    // The claude on that PATH, run the way the owner file's ai block says (mcp/src/ai.js); off: the error lands in the log.
    execFileClaude(
      ["-p", prompt, "--allowedTools", tools.join(","), "--max-turns", String(MAX_TURNS)],
      { cwd, env, timeout: SPAWN_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, what: "The bus dispatcher" },
      (err, stdout, stderr) => {
        const out = `${stdout}\n${stderr}`;
        const outcomes = (out.match(/^OUTCOME\b.*$/gim) || []).map((s) => s.trim());
        resolve({
          code: err ? (err.code ?? 1) : 0,
          timedOut: Boolean(err?.killed),
          tail: redactSecrets(out).trim().slice(-600), // for the log: never with a key in it
          outcomes,
        });
      }
    );
  });
}

// Thin git runner. Always targets a dir with -C; never relies on process cwd.
function git(dir, args) {
  return new Promise((resolve) => {
    execFile("git", ["-C", dir, ...args], { maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, stdout: stdout || "", stderr: stderr || "" });
    });
  });
}

// Run one TASK: worktree → edit → guard → commit → notify. Returns a result the
// caller logs and uses to decide the message lifecycle.
async function runWriter(to, repo, msg) {
  const id = msg.id;
  const branch = `agent/${id}-${slugify(taskTitle(msg))}`;
  const wt = path.join(WORKTREE_ROOT, `${path.basename(repo)}-task-${id}`);

  await git(repo, ["worktree", "remove", "--force", wt]); // clear any stale worktree
  await fs.mkdir(WORKTREE_ROOT, { recursive: true }).catch(() => {});
  const add = await git(repo, ["worktree", "add", "-b", branch, wt, "HEAD"]);
  if (add.code !== 0) {
    return { built: false, reason: `worktree add failed: ${add.stderr.trim().slice(-160)}` };
  }

  try {
    const r = await spawnClaude(writerPrompt(to, msg), wt, WRITER_TOOLS);
    const deferred = r.outcomes.some((o) => /\bDEFER\b/.test(o));

    const status = await git(wt, ["status", "--porcelain"]);
    const changed = status.stdout.split("\n").filter(Boolean).map((l) => l.slice(3).trim().replace(/^"|"$/g, ""));

    if (!changed.length) {
      return { built: false, deferred, reason: deferred ? "asked sender to clarify (no edits)" : `no changes (exit=${r.code}${r.timedOut ? " TIMEOUT" : ""})`, tail: r.tail };
    }

    const bad = changed.filter((p) => SECRET_RE.test(p));
    if (bad.length) {
      return { built: false, reason: `BLOCKED — edits touched secret paths: ${bad.join(", ")}` };
    }

    await git(wt, ["add", "-A"]);
    const commit = await git(wt, ["commit", "-m", `agent: ${taskTitle(msg)} (bus task ${id})`]);
    if (commit.code !== 0) {
      return { built: false, reason: `commit failed: ${commit.stderr.trim().slice(-160)}` };
    }
    const sha = (await git(wt, ["rev-parse", "--short", "HEAD"])).stdout.trim();

    await postBusMessage(
      to, "mana",
      `branch ready: ${branch}`,
      `Applied "${taskTitle(msg)}" (requested by ${msg.from_agent}). Branch ${branch} in ${path.basename(repo)} — ${changed.length} file(s) changed, commit ${sha}. Review it and push to main yourself when it looks right.`,
    );

    return { built: true, branch, sha, files: changed.length, outcomes: r.outcomes };
  } finally {
    await git(repo, ["worktree", "remove", "--force", wt]); // keep the branch, drop the checkout
  }
}

async function main() {
  // Kill switch. While the vault's .mana/inbox/PAUSED exists, the dispatcher spawns nothing.
  if (existsSync(PAUSED_FILE)) {
    console.log(`${new Date().toISOString()} PAUSED — ${PAUSED_FILE} present; not spawning. Delete it to resume.`);
    return;
  }
  const state = await loadState();
  const { messages } = await api("/api/inbox?unread=1");

  const live = [];
  for (const m of messages || []) {
    if (m.from_agent === m.to_agent) continue; // self-mail loop guard
    const attempts = state.messages[m.id]?.attempts || 0;
    if (attempts >= MAX_ATTEMPTS) {
      if (!state.messages[m.id]?.quarantineLogged) {
        log(`QUARANTINE msg ${m.id} (${m.from_agent} → ${m.to_agent}) after ${attempts} attempts — delete its entry in dispatch-state.json to retry`);
        state.messages[m.id] = { ...state.messages[m.id], quarantineLogged: true };
      }
      continue;
    }
    live.push(m);
  }

  if (!live.length) { await saveState(state); await flushLog(); return; }

  const { apps } = await api("/api/office");

  // Work units: one per TASK, one per repo for the remaining QUESTIONS. Mail
  // to an app's names (its former ones too) lands in one repo, and one agent there reads
  // all of it (check_messages covers every name an app goes by).
  const units = [];
  for (const m of live.filter(isTask)) units.push({ kind: "task", to: m.to_agent, msgs: [m] });
  const byRepo = new Map();
  for (const m of live.filter((x) => !isTask(x))) {
    const repo = resolveRepo(m.to_agent, apps || []);
    if (!byRepo.has(repo)) byRepo.set(repo, { to: m.to_agent, msgs: [] });
    byRepo.get(repo).msgs.push(m);
  }
  for (const { to, msgs } of byRepo.values()) units.push({ kind: "question", to, msgs });

  let spawned = false;
  for (const unit of units) {
    if (unit.kind === "question" && spawned) {
      // An agent spawned earlier this cycle may have read these already: its
      // start_session inbox covers every name its app goes by. Don't spend a spawn, or the hourly cap, on mail that's read.
      const { messages: open } = await api("/api/inbox?unread=1&lean=1");
      const still = new Set((open || []).map((m) => m.id));
      unit.msgs = unit.msgs.filter((m) => still.has(m.id));
      if (!unit.msgs.length) { log(`SKIP ${unit.to} — an earlier agent this cycle read its mail`); continue; }
    }
    const hourAgo = Date.now() - 3600 * 1000;
    const recent = state.spawns.filter((s) => s.at > hourAgo).length;
    if (recent >= HOURLY_CAP) {
      log(`CAP hit (${recent}/${HOURLY_CAP} spawns in the last hour) — deferring ${unit.to} and the rest to a later cycle`);
      break;
    }

    const ids = unit.msgs.map((m) => m.id);
    const bump = () => { for (const id of ids) state.messages[id] = { attempts: (state.messages[id]?.attempts || 0) + 1, lastAt: Date.now() }; };

    const repo = resolveRepo(unit.to, apps || []);
    if (!existsSync(repo)) {
      log(`SKIP ${unit.to} (msgs ${ids.join(",")}) — repo path not found: ${repo}`);
      bump();
      continue;
    }

    log(`SPAWN ${unit.kind === "task" ? "task " : ""}${unit.to} @ ${repo} (msgs ${ids.join(",")})`);
    state.spawns.push({ at: Date.now(), to: unit.to, ids });
    spawned = true;
    bump();
    await saveState(state); // persist before the slow part

    if (unit.kind === "task") {
      const r = await runWriter(unit.to, repo, unit.msgs[0]);
      if (r.built) {
        await markRead(ids[0]); // handled — won't reappear
        log(`BUILT ${unit.to} ${r.branch} (${r.files} file(s), ${r.sha}) | ${r.outcomes.join(" ; ")}`);
      } else if (r.deferred) {
        await markRead(ids[0]); // it asked the sender; don't re-ask every cycle
        log(`DEFER ${unit.to} task ${ids[0]} — ${r.reason}`);
      } else {
        log(`FAIL ${unit.to} task ${ids[0]} — ${r.reason}`); // left unread; retries then quarantines
      }
    } else {
      const r = await spawnClaude(agentPrompt(unit.to), repo, READONLY_TOOLS);
      const outcome = r.outcomes.length ? ` | ${r.outcomes.join(" ; ")}` : "";
      log(`DONE ${unit.to} exit=${r.code}${r.timedOut ? " TIMEOUT" : ""}${outcome} | ${r.tail.replace(/\n/g, " ⏎ ")}`);
    }
  }

  await saveState(state);
  await flushLog();
}

async function flushLog() {
  if (logLines.length) { await fs.mkdir(path.dirname(LOG_FILE), { recursive: true }); await fs.appendFile(LOG_FILE, logLines.join("\n") + "\n"); }
}

// Run the full cycle only when invoked directly (launchd / CLI). When imported
// (tests, tooling) the functions are available without firing a real cycle.
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch(async (e) => {
    log(`ERROR ${e.message}`);
    await flushLog();
    process.exit(1);
  });
}

export { runWriter, resolveRepo, isTask, main };
