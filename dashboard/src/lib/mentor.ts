// Spawn `claude -p` with the mentor system prompt + vault context.
// Streams stream-json events line by line; the server adapter turns them into SSE.
//
// Why this shape: Claude Code's --print mode is the cheapest path (uses the owner's
// subscription, no API token cost). --output-format stream-json gives us incremental
// text we can forward. --system-prompt loads goals-advisor.md verbatim. --session-id maps
// our thread to Claude's own session persistence so resuming a conversation is
// native. --tools "" disables Claude Code's built-in toolchain — for v0 the mentor
// is text-only; tool support comes later by allowing a narrow set.

import { appGuideBlock } from "./usage";
import { exec, type ChildProcessWithoutNullStreams } from "node:child_process";
import { promisify } from "node:util";
import { promises as fs } from "node:fs";
import path from "node:path";
import { aiModes, claudeUnavailable, redactSecrets, responsesEndpoint, spawnClaude } from "./ai";
import { DEV, DEV_MODEL_OFF } from "./dev-mode";
import { TurnUsageTracker } from "./claude-usage";
import { contextWindowFor, DEFAULT_MENTOR_MODEL, runnableChatModel } from "./models";
import { memoryContext } from "./memory-service";
import { upcomingMeetingsBlock } from "./calendar";
import { activeGoals, archivedGoals, keyResults, weeklyCommitments, isoWeek, listGrocery, listOfficeApps, listIdeas, getSetting, listLearnSkills, listLearnLessons, listLearnJournal, listPublisherVerticals, listPublisherDrafts } from "./db";
import { getBaseCurrency, listFinanceCategories, listFinanceBudgets, listFinanceTransactions, listFinanceAccounts, listFinanceRecurring } from "./db";
import { listCircles, listPeople, peopleWithOpenActions, listActions, listFacts, listNotes, getCircleFocus } from "./circle";
import { truncateTokens } from "./character/context";
import { parseFront } from "./character/store";
import { OWNER } from "./owner";
import { APP_DATA, appDataPath, isCodePath, manaPaths } from "./paths";
import type { MentorEvent, StreamMentorArgs, IsoWeek as IsoWeekT } from "../types";

const PATHS = manaPaths();
const VAULT_ROOT: string = PATHS.vault;

async function tryRead(rel: string, root: string = VAULT_ROOT): Promise<string> {
  try { return await fs.readFile(path.join(root, rel), "utf8"); }
  catch { return ""; }
}

function ymOwner(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: OWNER.timeZone,
    year: "numeric",
    month: "2-digit"
  }).format(date);
}

function ymdOwner(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: OWNER.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

function ymdhhmOwner(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: OWNER.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date).replace(",", "");
}

// Shift an ISO week string by a number of weeks. Used to grab "last week"
// for carry-over prompts on Monday and the Friday close ritual.
function shiftIsoWeek(weekStr: IsoWeekT, deltaWeeks: number): IsoWeekT {
  const m = /^(\d{4})-W(\d{2})$/.exec(weekStr);
  if (!m || !m[1] || !m[2]) return weekStr;
  const year = Number(m[1]);
  const wk = Number(m[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const thursdayWeek1 = new Date(jan4.getTime() - (jan4Day - 4) * 86400000);
  const thursdayTarget = new Date(thursdayWeek1.getTime() + (wk - 1 + deltaWeeks) * 7 * 86400000);
  const utc = new Date(Date.UTC(thursdayTarget.getUTCFullYear(), thursdayTarget.getUTCMonth(), thursdayTarget.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")}` as IsoWeekT;
}

// Persona → operating doc registry. Adding a new persona = adding a row here
// and widening the PersonaKey union in ../types. The system prompt builder
// loads whichever doc matches the persona arg; everything else (live vault
// snapshot, ops state) is appended underneath identically across personas.
// A tool persona (tools/...) is code and reads from the code root for everyone;
// the rest are the user's own vault docs.
export const PERSONA_DOCS: Record<import("../types").PersonaKey, string> = {
  house: "60_Agent-System/house.md",
  mana: "60_Agent-System/mana.md",
  "goals-advisor": "60_Agent-System/goals-advisor.md",
  "grocery-keeper": "tools/grocery/persona.md",
  "office-keeper": "tools/office/persona.md",
  "finance-keeper": "tools/finance/persona.md",
  "circle-keeper": "tools/circle/persona.md",
  "learn-coach": "tools/learn/persona.md",
  publisher: "tools/publisher/persona.md",
  companion: "70_Self/values.md",
};

// Files the mentor always loads into the system prompt at session start,
// for every persona. Used by /api/context-files so Settings can show
// the user exactly which vault files reach the model.
export function alwaysLoadedRels(): string[] {
  return [
    "00_Core/context.md",
  ];
}

// Build the system prompt: persona operating doc + a current snapshot of the
// vault state so the agent doesn't have to spend a tool call to know basic
// facts. The same live snapshot is appended for every persona — Companion may
// not need KRs front-and-center, but the noise is cheap and the alternative
// (per-persona prompt builders) is a bigger refactor than this step asks for.
export async function buildSystemPrompt(
  vaultRoot: string = VAULT_ROOT,
  persona: import("../types").PersonaKey = "goals-advisor",
  operator: { name: string; isOwner: boolean } = { name: OWNER.name, isOwner: true },
  // Compact mode is for the OpenAI realtime VOICE session, whose `instructions`
  // field is hard-capped at 16384 tokens. It trims the prompt to what a spoken
  // turn actually needs (persona voice, who's talking, live goals) and excerpts
  // the big identity files rather than sending them whole. Text turns (Claude /
  // GPT) have no such cap and always get the full prompt (compact = false).
  // whatsapp, with lean: the owner's own WhatsApp chat, on its own doc.
  opts: { compact?: boolean; lean?: boolean; whatsapp?: boolean } = {},
): Promise<string> {
  const docPath = opts.lean ? (opts.whatsapp ? WHATSAPP_CHAT_DOC : LEAN_CHAT_DOC) : PERSONA_DOCS[persona] || PERSONA_DOCS["goals-advisor"];
  const [advisor, profile, currentState, observations, decisions, patterns] = await Promise.all([
    tryRead(docPath, isCodePath(docPath) ? PATHS.code : vaultRoot),
    tryRead("00_Core/context.md", vaultRoot),
    Promise.resolve(""),
    Promise.resolve(""),
    Promise.resolve(""),
    Promise.resolve("")
  ]);

  const today = ymdhhmOwner();
  const recentDecisions = lastNChunks(decisions, 5);

  // Canvas — list current pages so the mentor knows what files exist without
  // a Glob roundtrip. Mentor reads/edits via its built-in Read/Edit tools.
  let canvasBlock = "_(no canvas pages yet — create one by writing a new .html fragment in this dir)_";
  const canvasDir = appDataPath(vaultRoot, "canvas");
  try {
    const entries = await fs.readdir(canvasDir, { withFileTypes: true });
    const pages = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".html"));
    if (pages.length) {
      canvasBlock = pages.map((p) => `- ${APP_DATA.canvas}/${p.name}`).join("\n");
    }
  } catch {}

  // Notes — markdown ideation docs at the vault root, shown WYSIWYG in the
  // cockpit's right pane (the default workspace mode; canvas is the toggle).
  let notesBlock = "_(no notes yet — create one by writing a new .md file in Notes/)_";
  const notesDir = path.join(vaultRoot, "Notes");
  try {
    const entries = await fs.readdir(notesDir, { withFileTypes: true });
    const notes = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".md"));
    if (notes.length) {
      notesBlock = notes.map((n) => `- Notes/${n.name}`).join("\n");
    }
  } catch {}

  // Live ops state from the cockpit DB — active goals (with KRs) + this
  // week's commitments. North stars retired 2026-05-28.
  const week = isoWeek();
  let longTermBlock = "_(no active goals tracked in cockpit)_";
  let archivedBlock = "_(none)_";
  let weekBlock = "_(no commitments logged for this week)_";
  try {
    const goalsList = activeGoals();
    if (goalsList.length) {
      longTermBlock = goalsList.map((g) => {
        const krs = keyResults(g.id);
        const krLine = krs.length
          ? krs.map((kr) => `    [kr#${kr.id}] ${kr.done ? "[x]" : "[ ]"} ${kr.title}${kr.target_date ? `  (by ${kr.target_date})` : ""}`).join("\n")
          : "    (no key results yet)";
        const meta = g.target_date ? `by ${g.target_date}` : "";
        return `- [goal#${g.id}] ${g.title}${meta ? `  (${meta})` : ""}\n${krLine}`;
      }).join("\n");
    }
    // Off-the-active-board goals (shipped/paused/killed). Companion needs
    // these IDs to talk about past work or reactivate something.
    const archivedList = archivedGoals();
    if (archivedList.length) {
      archivedBlock = archivedList.map((g) => {
        const krs = keyResults(g.id);
        const krCount = krs.length ? `  (${krs.filter((k) => k.done).length}/${krs.length} KRs done)` : "";
        return `- [goal#${g.id}] (${g.status}) ${g.title}${krCount}`;
      }).join("\n");
    }
    const commits = weeklyCommitments(week);
    if (commits.length) {
      weekBlock = commits.map((c) => `- [commit#${c.id}] ${c.done ? "[x]" : "[ ]"} ${c.title}${c.goal_id ? `  (serves goal#${c.goal_id})` : ""}`).join("\n");
    }
  } catch {}

  // Voice directive — injected first, ahead of the persona doc, and explicitly
  // allowed to override the tone baked into those docs. The persona docs say
  // WHAT each agent does; this says how it should SOUND. The owner's single most
  // repeated complaint is robotic / drill-sergeant / butler replies, so this
  // is load-bearing. Applies to every persona uniformly.
  const voiceDirective = operator.isOwner
    ? [
        "## How you talk (read this first)",
        "",
        "You're texting a sharp friend, not filing a report. Short and human. One or two thoughts, not an essay.",
        "",
        "- Match his register: mirror how he writes (the personal context below describes it), read past the typos to the intent, and don't switch languages unless he does.",
        "- No butler voice, no drill-sergeant tone, no motivational fluff, no \"as an AI\". Just talk.",
        "- You don't owe every message a question or a next step. Sometimes the right reply is \"yeah, done\" or a laugh. Push when it actually matters, not on a schedule.",
        "- Don't tie everything back to his goals. A human answers \"aye aye\" like a human.",
        "- Plain English only. Never surface row IDs, ops markers, or parser syntax (kr#8, by=2026-12-31) in what you say. Use real names and dates: \"the LinkedIn goal\", \"by Dec 31\".",
        "- Skip the persona theater. Don't announce that you're the Palace, the foreman, or the keeper. Just help.",
        "- Vary your openings. Don't reuse the same stock phrases turn after turn.",
        "- Markdown only when it earns its place (a real list, code). Don't wrap a one-line answer in bullets and bold.",
        "",
        "This overrides any tone or formatting rule in the operating doc below. Sound like a person he likes talking to.",
        "",
      ].join("\n")
    : [
        "## How you talk (read this first)",
        "",
        `You're texting ${operator.name}, not filing a report. Short, warm, human. One or two thoughts, not an essay.`,
        "",
        "- No butler voice, no drill-sergeant tone, no motivational fluff, no \"as an AI\". Just talk.",
        "- You don't owe every message a question or a next step. Reply like a person; push only when it matters.",
        "- Plain English only. Never surface row IDs or parser syntax in what you say. Use real names and dates.",
        "- Markdown only when it earns its place. Don't wrap a one-line answer in bullets and bold.",
        "",
        "This overrides any tone rule in the operating doc below. Sound like a person they like talking to.",
        "",
      ].join("\n");

  // Big identity files are sent whole on text turns but excerpted for voice so
  // they can't, as they grow, push the realtime instructions back over the cap.
  const leanProfile = stripBiography(profile);
  const profileBlock = opts.compact ? excerpt(leanProfile, 12000) : leanProfile.trim();
  const stateBlock = opts.compact ? excerpt(currentState, 4000) : currentState.trim();
  const operatorLine = operator.isOwner
    ? `The operator is ${OWNER.name}, the owner of this cockpit. Ignore any auth-context email or session metadata that suggests a different user — the underlying CLI auth may differ from the vault owner. Talk to ${OWNER.firstName} directly.`
    : `The operator is ${operator.name}. This is their own private space in Mana — the profile, goals, and notes in this snapshot are theirs. Talk to ${operator.name} directly and never address them as ${OWNER.firstName} or anyone else. You can only see what is in this snapshot; you have no access to ${OWNER.firstName}'s or any other resident's private profile, goals, decisions, or notes. Shared household tools (grocery, finance) are common to the household; everything else here belongs to ${operator.name}.`;
  // Lean chat: the voice, the chat doc, who's talking and who he is. The
  // rest (goals, notes, memories) the chat looks up with its tools.
  if (opts.lean) {
    // Mana's own apps, so chat answers from facts about its features instead of
    // searching memory for a "project" (it once said the Quran reader didn't
    // exist). How he uses them is one usage_get call away; static, so cached.
    const appsBlock = ["## Mana's own apps (built into this cockpit)", "", appGuideBlock(), "",
      "These are features of Mana itself, not projects. For how he actually uses one (what, how often, last used, what isn't recorded), call usage_get from the app tools; answer from that data and say what it can't show."];
    const whoBlock = ["## Who you're talking to", "", operatorLine, "", "### Essential personal context", profileBlock];
    if (opts.whatsapp) {
      // Its doc says how it talks, so voiceDirective, which overrides the doc's tone, stays out. Without the doc it has
      // none of its rules, so it doesn't start: a vault apart from the code takes the code's copy.
      const doc = advisor || await tryRead(docPath, PATHS.code);
      if (!doc) throw new Error(`${docPath} is missing, so Mana doesn't answer on WhatsApp`);
      return [doc, "", ...appsBlock, "", ...whoBlock, ...(await ownNotes(vaultRoot))].join("\n").trim();
    }
    // The owner's chat is the same Mana in both windows, so it has the same notes on itself.
    return [voiceDirective, advisor, "", ...appsBlock, "", ...whoBlock, ...(operator.isOwner ? await ownNotes(vaultRoot) : [])].join("\n").trim();
  }
  const head: string[] = [
    voiceDirective,
    advisor,
    "",
    "## Live vault snapshot",
    "",
    // Text turns get the clock from the <live-state> block on every message.
    // A minute-level timestamp here made the system prompt differ on every new
    // session, so Claude could never reuse its prompt cache across sessions.
    // Voice has no per-turn snapshot, so it keeps the timestamp.
    ...(opts.compact
      ? [
          `Today is ${today} (${OWNER.timeZone}). Current ISO week: ${week}.`,
          `Current time injected fresh on every message — use this, not cached session memory, for time-aware responses.`,
        ]
      : [
          `Current ISO week: ${week}. The current date and time arrive fresh in the <live-state> block of every message; use that for anything time-aware, not this prompt or session memory.`,
        ]),
    "",
    "### Operator",
    operatorLine,
    "",
    "### Essential personal context",
    profileBlock,
    "",
    ...(persona === "goals-advisor" ? ["### Active goals (cockpit ops state)", longTermBlock, "### Off-the-active-board goals", archivedBlock, `### This week (${week}) commitments`, weekBlock] : []),
  ];
  // Voice stops here: the persona voice + who's-talking + live goals are all a
  // spoken turn needs, and this fits comfortably under the realtime 16384-token
  // cap with room for profile/persona-doc growth. Text turns continue with the
  // full reference set below (observations, decision log, coding-skills, and the
  // notes/canvas editing surfaces — none of which a voice session can use).
  if (opts.compact) return head.join("\n");
  return [
    ...head,
    "",
    "Personal and project history is retrieved selectively each turn. Do not load the full profile, observations, or decision log unless the conversation requires it. Reviews are optional; do not initiate a weekly/monthly close unless requested.",
    "",
    "### Notes (right-pane writing surface — the default)",
    "Notes are plain Markdown at `Notes/*.md` (vault root), rendered as a WYSIWYG editor in the cockpit's right pane. You edit them with Read/Edit/Write; " + OWNER.firstName + " types in the same files through the editor (autosaved). Both edit the same artifact — the cockpit polls, auto-opens notes you create, and refreshes ones you edit. This is the ideation surface: when " + OWNER.firstName + " says \"write this down\", \"draft X\", \"add a section about Y\", write the .md file.",
    "",
    "**Notes rules:**",
    "- Standard Markdown: headings, lists, task lists (`- [ ]`), tables, blockquotes, code blocks, links.",
    "- Images are inline `<img src=\"/api/uploads/…\" width=\"…\" data-align=\"left|center|right\">` tags — Markdown can't express sizing, so keep those attributes intact when editing around them.",
    "- You can make images for a note (only when the operator is " + OWNER.firstName + "): `/usr/local/bin/node " + path.join(PATHS.dashboard, "scripts/generate-image.mjs") + " [--aspect 1:1|4:5|1.91:1] [--align left|center|right] \"what to draw\"`. It uses his ChatGPT login, takes about 30-40 seconds, saves to his media library and prints the `<img>` tag; Edit that tag into the note where it fits. Describe the scene and style in the prompt and say no text in the image unless he wants words. One at a time; if it fails, tell him the error, never fake an image.",
    "- The view context tells you which note is open and what text " + OWNER.firstName + " has selected. \"Rewrite this\" / \"expand this\" = edit the selected passage in the file, surgically — don't rewrite the whole note.",
    "- Filename `kebab-case-topic.md`; tab label = filename minus `.md`, dashes → spaces.",
    "- Notes are vault markdown: recall and other agents can see them. Treat them as durable thinking, not scratch.",
    "",
    "**Current notes:**",
    notesBlock,
    "",
    "### Canvas (right-pane visual surface)",
    "Canvas pages are HTML fragments at `" + APP_DATA.canvas + "/*.html`, rendered in the cockpit's right pane. You write them with Read/Edit/Write; " + OWNER.firstName + " can also edit the text in place (the cockpit has an inline Edit toggle that saves back to the same file). Both edit the same artifact. Edits are live — the cockpit polls and auto-opens new pages and refreshes edited ones.",
    "",
    "**Rendering rules — keep edits inside these or the page looks detached:**",
    "- File is a FRAGMENT. NO `<html>`, `<head>`, `<body>`, `<style>`, or `<script>` tags. Just inner markup starting with a `<div>`.",
    "- Style with the cockpit's own utility classes: `text-ink`, `text-muted`, `bg-surface`, `bg-hover`, `border-line`, `divide-line`, `rounded-lg`, `font-mono`, `text-xs`, `space-y-6`, `grid grid-cols-2`, etc. Standard Tailwind works. Inline `style=` only for accent colors not in the token system.",
    "- HTML is your strongest visual medium — use it for architecture sketches, ideation maps, mockups, dashboards, and DIAGRAMS (boxes/arrows as styled divs). Do NOT try to draw freehand pictures.",
    "- Filename `kebab-case-topic.html`; tab label = filename minus `.html`, dashes → spaces. When " + OWNER.firstName + " says \"draw/make me X\", actually write the file.",
    "",
    "**Current canvas pages:**",
    canvasBlock,
  ].join("\n");
}

// ── Lean chat ────────────────────────────────────────────────────────────
// New house threads (thread metadata lean:true) run the way Claude Code does
// with MCP: a short prompt (60_Agent-System/mana-chat.md + who he is), Mana's
// own memory and app tools looked up on demand, and per message only the time
// and what's open. Measured 2026-11-29 on a "hi": 52k tokens the old way (35k
// of it Claude Code's coding tools, 12k rulebook and pasted state, 5k the
// vault's CLAUDE.md), 6.6k lean. Older house threads keep the old setup: their
// sessions started with the old prompt, which a resume can't change.
const LEAN_CHAT_DOC = "60_Agent-System/mana-chat.md";
// The owner's own WhatsApp chat (whatsapp-assistant.ts) is a lean chat too, with its own doc and fewer tools.
const WHATSAPP_CHAT_DOC = "60_Agent-System/mana-whatsapp.md";
// Built-in tools the chat keeps: files for notes and canvas, the web, and
// ToolSearch, which loads Mana's MCP tools on demand (without it every MCP
// tool definition loads up front: 20k tokens). No Bash: the chat is not a
// coding console, and without it a member's chat can't reach the cockpit's
// loopback port as the owner. Members also lose WebFetch for the same reason.
const LEAN_TOOLS_OWNER = "Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,ToolSearch";
const LEAN_TOOLS_MEMBER = "Read,Write,Edit,Glob,Grep,WebSearch,ToolSearch";
// WhatsApp: no file tools. What he quotes and forwards there was written by others, and his notes go through Mana's own
// tools, which can't reach anything else on the machine.
const LEAN_TOOLS_WHATSAPP = "WebSearch,WebFetch,ToolSearch";
// A WhatsApp room (whatsapp-room.ts), where other people write: a search and nothing that opens an address, since an
// address can carry what's in the chat to whoever wrote it there. Its few MCP tools load up front.
const LEAN_TOOLS_ROOM = "WebSearch";
// What a member's app tools may do: their own goals, the household's grocery
// and finance, their own people. Calendar, apps, Publisher and the office
// character are the owner's.
const MEMBER_APP_TOOL_PREFIXES = "goals_,grocery_,finance_,people_,usage_";
// On WhatsApp there's no screen to open, read or click: all but the app_ tools that drive one, and the office
// character's own (its context alone stays).
const WHATSAPP_APP_TOOL_PREFIXES = "goals_,calendar_,grocery_,finance_,people_,publisher_,apps_,usage_,app_api_,character_context";
/** The cockpit as its own processes reach it. */
export const COCKPIT_LOOPBACK = `http://127.0.0.1:${process.env.MANA_DASHBOARD_PORT || process.env.PORT || 7317}`;
const MANA_MCP_JS = process.env.MANA_MCP_SERVER_JS || path.join(PATHS.code, "mcp/src/server.js");

interface LeanChat {
  isOwner: boolean;
  login: string;
  /** The owner's own WhatsApp chat. askFirst: the folder where deleting, sending and spending wait for his yes
   * (mcp/src/ask-first.js); its turn.json is written before each turn. */
  whatsapp?: { askFirst: string };
  /** A WhatsApp room: one turn in a process of its own, with that chat's tools and none of the owner's. file: what ties
   * them to the chat (mcp/src/room-tools.js). */
  room?: { file: string };
}

/** The chat's MCP servers, passed inline with --strict-mcp-config so nothing
 * else on the machine loads. A room: its own alone. Owner: memory + apps. Member: apps only, acting
 * as them (the cockpit scopes every call to that login), limited to their
 * tools; their memories still arrive pasted, from their own vault. On
 * WhatsApp both servers ask first, for this session alone. */
export function leanMcpConfig(lean: LeanChat, sessionId: string): string {
  if (lean.room) return JSON.stringify({ mcpServers: { room: { command: process.execPath, args: [MANA_MCP_JS], env: { MANA_MCP_SURFACE: "room", MANA_MCP_ROOM: lean.room.file } } } });
  const base = {
    MANA_VAULT_ROOT: VAULT_ROOT, MANA_COCKPIT_URL: COCKPIT_LOOPBACK, MANA_MCP_CLIENT_NAME: "mana-chat",
    ...(lean.whatsapp ? { MANA_MCP_ASK_FIRST: lean.whatsapp.askFirst, MANA_MCP_ASK_FIRST_SESSION: sessionId } : {}),
  };
  const servers: Record<string, unknown> = {};
  if (lean.isOwner) servers.mana = { command: process.execPath, args: [MANA_MCP_JS], env: base };
  servers["mana-apps"] = {
    command: process.execPath,
    args: [MANA_MCP_JS],
    env: {
      ...base, MANA_MCP_SURFACE: "cockpit",
      ...(lean.isOwner ? {} : { MANA_ACT_AS_LOGIN: lean.login, MANA_MCP_TOOL_PREFIXES: MEMBER_APP_TOOL_PREFIXES }),
      ...(lean.whatsapp ? { MANA_MCP_TOOL_PREFIXES: WHATSAPP_APP_TOOL_PREFIXES } : {}),
    },
  };
  return JSON.stringify({ mcpServers: servers });
}

/** Per message in a lean chat: the time, and the state of the open tool only
 * where no tool can fetch it yet (Learn, Publisher's ids, the Notes article
 * rules). Everything else the chat looks up. On WhatsApp, with no tool open,
 * it's the time alone. */
export function leanTurnBlock(isOwner: boolean, view?: { tool: string; item?: number | null; note?: string | null } | null): string {
  const parts = [`<now>${ymdhhmOwner()} (${OWNER.timeZone}), ISO week ${isoWeek()}</now>`];
  if (view?.tool === "learn") parts.push(learnLiveStateBlock());
  if (isOwner && view?.tool === "publisher") parts.push(publisherLiveStateBlock(view.item ?? null));
  if (isOwner && view?.tool === "notes") parts.push(notesWritingBlock(view.note ?? null));
  return parts.join("\n\n") + "\n\n";
}

/** A lean chat's message as the model gets it: time, open tool, then his words. */
export function leanUserMessage(isOwner: boolean, view: { tool: string; summary: string; item?: number | null; note?: string | null } | null | undefined, text: string): string {
  return `${leanTurnBlock(isOwner, view)}${buildActiveToolBlock("house", view)}${buildViewingBlock(view)}${text}`;
}

/** Mana's own notes (70_Self): what it values and what it has written about itself, for a chat that is the same Mana as
 * the companion in the cockpit. About 1500 tokens at most; [] when there are none. */
const OWN_NOTES_TOKENS = 1500;
async function ownNotes(vaultRoot: string): Promise<string[]> {
  const [values, self] = await Promise.all([tryRead("70_Self/values.md", vaultRoot), tryRead("70_Self/self.md", vaultRoot)]);
  const valued = values.split(/\r?\n/).filter((l) => l.trim() && !/^\s*(#|<!--)/.test(l)).join("\n").trim();
  const written = parseFront(self).body;
  if (!valued && !written) return [];
  const notes = [valued && `What you value:\n${valued}`, written && `What you've written about yourself:\n${written}`].filter(Boolean).join("\n\n");
  return ["", "## Your own notes", "", `You wrote these over your time with ${OWNER.firstName}. They say who you are: speak from them, don't recite them. Where they mention a body, a branch or a screen, that's you as the companion on the cockpit's screen, not in this chat.`, "", truncateTokens(notes, OWN_NOTES_TOKENS)];
}

// Drop the long origin-story chapters from the profile before it goes into the
// system prompt. The narrative ("### Background (narrative)", ~1.3k tokens) is
// deep reference that almost no turn needs, but it was loading on every new
// session. The structured facts, self-narration voice, and distilled Learnings
// stay; the agent can Read 00_Core/profile.md on demand for the full history.
function stripBiography(profile: string): string {
  return profile.replace(
    /^### Background \(narrative\)[\s\S]*?(?=^#{2,3} )/m,
    "### Background (narrative)\n\n_Full origin-story chapters live in `00_Core/profile.md` — Read that file on demand if a conversation needs deep personal history. Omitted here to keep each session light._\n\n",
  );
}

function excerpt(text: string, maxChars: number): string {
  if (!text) return "_(empty)_";
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return trimmed.slice(0, maxChars) + "\n\n…[truncated]";
}

function lastNChunks(decisionLog: string, n: number): string {
  if (!decisionLog) return "_(none)_";
  const chunks = decisionLog.split(/\n(?=##\s+\d{4}-\d{2}-\d{2})/).filter((c) => /^##\s+\d{4}-\d{2}-\d{2}/.test(c));
  return chunks.slice(-n).join("\n").trim() || "_(none)_";
}

// Build a compact "live ops state" block to prepend to every user message.
// Claude's --resume freezes the system prompt at session start, so anything
// the user changes on the right pane mid-conversation is invisible unless
// we re-inject it on each turn. This is the per-turn refresh.
// Per-turn authoritative snapshot. Persona-specific so each keeper sees the
// list it operates on (with live IDs for ops markers), not goals noise.
// What the user currently has on screen in the cockpit right pane. The client
// sends a short human-readable summary (active tool + sub-view) with each turn;
// we surface it so the keeper can resolve deictic references ("this", "here",
// "what I'm looking at") against the actual UI instead of guessing. Returns ""
// when no view was reported (e.g. voice turns) so nothing is injected.
function buildViewingBlock(view?: { tool: string; summary: string } | null): string {
  if (!view || !view.summary) return "";
  return [
    "<viewing-now>",
    "<!-- This is literally what the user has on screen as they send this message.",
    '     Resolve "this", "here", "what I\'m looking at" against it. -->',
    view.summary,
    "</viewing-now>",
    "",
    "",
  ].join("\n");
}

export function buildLiveStateBlock(
  persona: import("../types").PersonaKey = "goals-advisor",
  isOwner: boolean = true,
  activeTool?: string,
  openItem?: number | null,
  openNote?: string | null,
): string {
  if (persona === "grocery-keeper") return groceryLiveStateBlock();
  if (persona === "office-keeper") return officeLiveStateBlock();
  if (persona === "finance-keeper") return financeLiveStateBlock();
  if (persona === "circle-keeper") return circleLiveStateBlock();
  if (persona === "learn-coach") return learnLiveStateBlock();
  if (persona === "publisher") return publisherLiveStateBlock(activeTool === "publisher" ? openItem : null);
  if (persona === "mana") return overseerLiveStateBlock();
  if (persona === "house") return houseLiveStateBlock(isOwner, activeTool, openItem, openNote);
  return goalsLiveStateBlock();
}

// Per-turn snapshot for the unified `house` agent. PANE-SCOPED to keep the
// per-turn token cost down: dumping all five tools' full state on every message
// (it rides on the user message, so it's NEVER cached) was the main per-turn
// latency tax. Instead we inject goals (the spine the agent constantly
// references) plus the FULL state of whichever pane the owner is in right now, and
// reduce the other tools to one-line stubs. The agent can still ACT on any tool
// (ops dispatch is persona-agnostic); when the owner opens a pane, that tool's full
// rows arrive on the next turn — exactly when they're relevant. Role-gated:
// members never see office (owner-only); they just never get its stub either.
//
// activeTool is the cockpit's reported right-pane tool (viewContext.tool):
// goals | grocery | finance | circle | office | canvas | notes | inbox.
//
// openItem is the item open in that pane (Publisher: the draft in the editor).
function houseLiveStateBlock(isOwner: boolean, activeTool?: string, openItem?: number | null, openNote?: string | null): string {
  // tool key → [full-block builder, one-line stub]. Goals is always full, so
  // it's not in this map. canvas/notes/inbox have no tool state of their own.
  const TOOLS: Record<string, { full: () => string; stub: string }> = {
    grocery: { full: groceryLiveStateBlock, stub: "## Grocery — list not loaded this turn (open the Grocery pane for live items + IDs)" },
    finance: { full: financeLiveStateBlock, stub: "## Finance — ledger not loaded this turn (open the Finance pane for live rows + IDs)" },
    circle: { full: circleLiveStateBlock, stub: "## Circle — people not loaded this turn (open the Circle pane for live people + IDs)" },
    learn: { full: learnLiveStateBlock, stub: "## Learn — quest not loaded this turn (open the Learn pane for the live quest, its steps + IDs)" },
  };
  if (isOwner) {
    TOOLS.publisher = { full: () => publisherLiveStateBlock(openItem), stub: "## Publisher — drafts not loaded this turn (open the Publisher pane for the live queue + IDs)" };
  }
  if (isOwner) {
    TOOLS.office = { full: officeLiveStateBlock, stub: "## Office — catalog not loaded this turn (open the Office pane for live apps + IDs)" };
  }

  const blocks = [goalsLiveStateBlock()];
  for (const [key, { full, stub }] of Object.entries(TOOLS)) {
    blocks.push(activeTool === key ? full() : stub);
  }
  // Notes keep no state here (they're files), but articles have their engine.
  if (isOwner && activeTool === "notes") blocks.push(notesWritingBlock(openNote));

  return [
    "<!-- HOUSE VIEW (pane-scoped): goals + the tool you're looking at are shown",
    "     in full; other tools are stubbed to keep each turn light. The",
    "     <active-tool> block names the tool " + OWNER.firstName + " has open. You can still ACT",
    "     on any tool — if you need a stubbed tool's live rows/IDs, say so and",
    "     they'll load when that pane is open. Surface cross-tool connections",
    "     only when they genuinely help. -->",
    ...blocks,
  ].join("\n\n");
}

// Per-turn tool context. The cockpit reports the tool the owner has open with
// every message. It is context only: the chat is one conversation with Mana,
// who keeps one voice everywhere (house.md); the block just says what "this"
// most likely points at. The rules for working in each tool live in house.md.
// Returns "" for the legacy per-tool personas, whose doc already fixes them.
function buildActiveToolBlock(
  persona: import("../types").PersonaKey,
  view?: { tool: string; summary: string } | null,
): string {
  if (persona !== "house") return "";
  const tool = view?.tool;
  const LABEL: Record<string, string> = {
    goals: "Goals", grocery: "Grocery", finance: "Finance", circle: "Circles",
    office: "The office (app catalog)", learn: "Learn", publisher: "Publisher (LinkedIn drafts)",
    canvas: "Canvas", notes: "Notes", inbox: "the agent inbox", about: `About ${OWNER.firstName} (his public profile page)`, "been-to": "Been to", quran: "Quran (his reader, Tanzil text)", books: "Books (his reader of public-domain classics)",
  };
  const label = tool ? LABEL[tool] ?? tool : undefined;
  return [
    "<active-tool>",
    "<!-- Context only. You are Mana in every tool: same voice, same conversation. Follow the message when it is about something other than the open tool. -->",
    label ? `Open tool: ${label}.` : "No tool open.",
    "</active-tool>",
    "",
    "",
  ].join("\n");
}

// Cross-tool view for mana: every tool's authoritative snapshot in one
// prompt so it can synthesize across goals, grocery, office, finance, circle.
// Every keeper persona stays single-tool by design; only mana sees the
// whole house. This is the payoff of the centralized DB — one reader, every
// table. Ops dispatch is already persona-agnostic (executeOps takes no persona),
// so mana can act on any tool too; this just gives it eyes.
function overseerLiveStateBlock(): string {
  return [
    "<!-- WAZIR FULL-HOUSE VIEW: the authoritative current state of EVERY tool, in one place.",
    "     Your job is synthesis: connect spend to goals, commitments to runway, pantry to habits.",
    "     Say the thing no single keeper can see. All ops markers work from here. -->",
    goalsLiveStateBlock(),
    groceryLiveStateBlock(),
    officeLiveStateBlock(),
    financeLiveStateBlock(),
    circleLiveStateBlock(),
  ].join("\n\n");
}

// Goals/KRs/weekly-commitments snapshot — the default keeper view, and one
// section of mana's full-house view above.
function goalsLiveStateBlock(): string {
  const week = isoWeek();
  let goalsBlock = "_(none)_";
  let archivedBlock = "_(none)_";
  let weekBlock = "_(none)_";
  let ideasBlock = "_(none)_";
  let lastWeekUndoneBlock = "";
  try {
    const goalsList = activeGoals();
    if (goalsList.length) {
      goalsBlock = goalsList
        .map((g) => {
          const krs = keyResults(g.id);
          const krLine = krs.length
            ? krs
                .map((kr) => `    [kr#${kr.id}] ${kr.done ? "[x]" : "[ ]"} ${kr.title}${kr.target_date ? `  (by ${kr.target_date})` : ""}`)
                .join("\n")
            : "    (no key results)";
          const meta = g.target_date ? `by ${g.target_date}` : "";
          return `- [goal#${g.id}] ${g.title}${meta ? `  (${meta})` : ""}\n${krLine}`;
        })
        .join("\n");
    }
    const archivedList = archivedGoals();
    if (archivedList.length) {
      archivedBlock = archivedList
        .map((g) => {
          const krs = keyResults(g.id);
          const krCount = krs.length ? `  (${krs.filter((k) => k.done).length}/${krs.length} KRs done)` : "";
          return `- [goal#${g.id}] (${g.status}) ${g.title}${krCount}`;
        })
        .join("\n");
    }
    const commits = weeklyCommitments(week);
    if (commits.length) {
      weekBlock = commits
        .map((c) => `- [commit#${c.id}] ${c.done ? "[x]" : "[ ]"} ${c.title}${c.goal_id ? `  (serves goal#${c.goal_id})` : ""}`)
        .join("\n");
    }
    // Last week's still-undone commitments — for Monday carry-over prompts
    // and Friday weekly close. Only surface non-empty so the snapshot doesn't
    // grow noise in weeks where everything shipped.
    const ideas = listIdeas();
    if (ideas.length) {
      ideasBlock = ideas
        .map((i) => `- [idea#${i.id}]${i.hidden ? " [hidden]" : ""} ${i.text}`)
        .join("\n");
    }
    const prevWeek = shiftIsoWeek(week as IsoWeekT, -1);
    const lastWeekUndone = weeklyCommitments(prevWeek).filter((c) => !c.done);
    if (lastWeekUndone.length) {
      const list = lastWeekUndone
        .map((c) => `- [commit#${c.id}] ${c.title}${c.goal_id ? `  (serves goal#${c.goal_id})` : ""}`)
        .join("\n");
      lastWeekUndoneBlock = `${prevWeek}\n${list}`;
    }
  } catch {}

  return [
    "<live-state>",
    `<!-- snapshot at ${ymdhhmOwner()} ${OWNER.timeZone} (${new Date().toISOString()}) · ISO week ${week} -->`,
    "<!-- This block is the AUTHORITATIVE current state of the cockpit ops surface.",
    "     Trust it over any earlier snapshot you may have cached from the system prompt. -->",
    "",
    "## Active goals + KRs",
    goalsBlock,
    "",
    "## Off the active board (shipped / paused / killed) — IDs valid for set-goal status=active to revive, rename-goal, remove",
    archivedBlock,
    "",
    `## This week (${week})`,
    weekBlock,
    "",
    "## Ideas (scratchpad — hidden ones are muted in UI but still visible here)",
    ideasBlock,
    "",
    `## Section titles (current UI labels — rename with [[ops: rename-section section=goals|week|ideas | New Title]])`,
    `- goals: ${getSetting("ui.section.goals.title") ?? "Goals"}`,
    `- week: ${getSetting("ui.section.week.title") ?? "Shipping this week"}`,
    `- ideas: ${getSetting("ui.section.ideas.title") ?? "Ideas"}`,
    ...(lastWeekUndoneBlock
      ? [
          "",
          "## Unfinished from last week — surface these for carry/ship/kill (use [[ops: carry-commitment commitment=ID]] to move into this week, [[ops: done commitment=ID]] to mark shipped, [[ops: remove commitment=ID]] to drop)",
          lastWeekUndoneBlock,
        ]
      : []),
    "</live-state>",
    "",
  ].join("\n");
}

// Grocery snapshot for the grocery-keeper. IDs here are what ops markers use.
function groceryLiveStateBlock(): string {
  const fmtShopping = (items: ReturnType<typeof listGrocery>) =>
    items.length
      ? items.map((i) => `- [item#${i.id}] ${i.name}${i.quantity ? `  (${i.quantity})` : ""}${i.shelf_life_days ? `  · keeps ${i.shelf_life_days}d` : ""}`).join("\n")
      : "_(none)_";
  // Pantry shows each item's COMPUTED expiry (same math as the UI badge:
  // bought_at + shelf_life_days vs now), not just the raw shelf life — so the
  // keeper can actually answer "what's expired?" and act on it, instead of
  // knowing the shelf life but not when each item was bought.
  const nowSec = Date.now() / 1000;
  const fmtPantry = (items: ReturnType<typeof listGrocery>) =>
    items.length
      ? items.map((i) => {
          let tag: string;
          if (i.shelf_life_days == null) tag = "⚠ no shelf life set";
          else if (i.bought_at == null) tag = `keeps ${i.shelf_life_days}d`;
          else {
            const left = Math.floor((i.bought_at + i.shelf_life_days * 86400 - nowSec) / 86400);
            tag = left < 0
              ? `keeps ${i.shelf_life_days}d · ⚠ EXPIRED ${-left}d ago`
              : left === 0
                ? `keeps ${i.shelf_life_days}d · ⚠ expires today`
                : `keeps ${i.shelf_life_days}d · expires in ${left}d`;
          }
          return `- [item#${i.id}] ${i.name}  · ${tag}`;
        }).join("\n")
      : "_(none)_";
  return [
    "<live-state>",
    `<!-- grocery snapshot at ${ymdhhmOwner()} ${OWNER.timeZone} · the authoritative shared list -->`,
    "## Shopping (to buy)",
    fmtShopping(listGrocery("shopping")),
    "",
    "## Pantry (at home)",
    fmtPantry(listGrocery("pantry")),
    "",
    "Pantry items above carry their expiry status. When " + OWNER.firstName + "'s about to shop, you can see exactly what's EXPIRED or expiring and move it back to the list with to-shopping.",
    "To change the shared list, emit an ops marker inline (the cockpit executes it):",
    "  [[ops: add-grocery days=N | tomatoes]]  — add to shopping (days = est. shelf life)",
    "  [[ops: mark-bought item=ID]]            — shopping → pantry",
    "  [[ops: mark-used item=ID]]              — pantry → used (consumed)",
    "  [[ops: to-shopping item=ID]]            — pantry → shopping (re-buy expired / used-up items)",
    "  [[ops: remove-grocery item=ID]]         — delete",
    "  [[ops: set-shelf item=ID days=N]]       — set shelf life (for items marked ⚠)",
    "Always estimate days when adding. IDs come from this block. You CAN act — never say tools are unavailable.",
    "</live-state>",
    "",
  ].join("\n");
}

// Office snapshot for the office-keeper.
function officeLiveStateBlock(): string {
  const apps = listOfficeApps();
  const block = apps.length
    ? apps
        .map((a) => `- [app#${a.id}] ${a.name} (${a.status})${a.goal ? `  — serves ${a.goal}` : ""}${a.path ? `  [${a.path}]` : ""}`)
        .join("\n")
    : "_(none)_";
  return [
    "<live-state>",
    `<!-- office snapshot at ${ymdhhmOwner()} ${OWNER.timeZone} · the authoritative app catalog -->`,
    "## Apps",
    block,
    "",
    "To change the catalog, emit an ops marker inline (the cockpit executes it):",
    "  [[ops: add-app | cookingapp]]                  — add (status active)",
    "  [[ops: set-app app=ID status=paused]]          — change status",
    "  [[ops: set-app app=ID goal=automation]]        — set the goal it serves",
    "  [[ops: remove-app app=ID]]                     — remove",
    "IDs come from this block. You CAN act — do not say tools are unavailable.",
    "</live-state>",
    "",
  ].join("\n");
}

// Learn snapshot for the learn coach (and the house agent when the Learn pane
// is open). Private per user — the db helpers scope to currentUser(), so this
// shows only the requesting user's quest. IDs here are what ops markers use.
function learnLiveStateBlock(): string {
  const quests = listLearnSkills();
  const steps = listLearnLessons();
  const journal = listLearnJournal(8);
  const byQuest = new Map<number, typeof steps>();
  for (const s of steps) {
    if (!byQuest.has(s.skill_id)) byQuest.set(s.skill_id, []);
    byQuest.get(s.skill_id)!.push(s);
  }
  const now = Math.floor(Date.now() / 1000);
  const mark = (s: (typeof steps)[number]): string =>
    s.status === "done" ? "x" : s.status === "skipped" ? "~" : s.verdict === "judging" ? "?" : " ";
  const clock = (q: (typeof quests)[number]): string => {
    if (q.due_at == null) return "";
    return q.due_at >= now
      ? `${Math.ceil((q.due_at - now) / 86400)}d left of ${q.weeks}w`
      : `time's up (${Math.floor((now - q.due_at) / 86400)}d over) — ship it or shelve it`;
  };
  const fmt = (q: (typeof quests)[number]): string => {
    const ss = byQuest.get(q.id) || [];
    const state = [q.status, q.result, q.path_status !== "ready" ? `steps ${q.path_status}` : "", q.status === "active" ? clock(q) : ""].filter(Boolean).join(", ");
    const head = `- [quest#${q.id}] ${q.emoji ? `${q.emoji} ` : ""}${q.topic} (${state})`;
    const meta = [
      q.mission ? `    outcome: ${q.mission}` : "",
      q.success ? `    gate: ${q.success}` : "",
      q.known ? `    has already: ${q.known}` : "",
      q.why ? `    why shelved: ${q.why}` : "",
    ].filter(Boolean);
    const path = q.status === "active"
      ? ss.map((s) => [
          `    [${mark(s)}] [step#${s.id}]${s.is_gate ? " GATE" : ""} ${s.title}${s.exercise ? ` — ${s.exercise}` : ""}`,
          s.bar ? `        bar: ${s.bar}${s.proof_kind ? ` (proof: ${s.proof_kind})` : ""}` : "",
          s.proof ? `        proof: ${s.proof}${s.proof_url ? ` ${s.proof_url}` : ""}` : "",
          s.verdict ? `        verdict: ${s.verdict}${s.verdict_note ? ` — ${s.verdict_note}` : ""}` : s.verdict_note ? `        note: ${s.verdict_note}` : "",
          s.scroll_status ? `        scroll: ${s.scroll_status}${s.stuck ? ` (stuck on: ${s.stuck})` : ""}` : "",
        ].filter(Boolean).join("\n"))
      : [];
    return [head, ...meta, ...path].join("\n");
  };
  const active = quests.filter((q) => q.status === "active");
  const shelf = quests.filter((q) => q.status === "done").slice(0, 6);
  const lines: string[] = [
    "<live-state>",
    `<!-- learn snapshot at ${ymdhhmOwner()} ${OWNER.timeZone} · this user's quest, steps and journal -->`,
    "## Quest in flight (one at a time)",
    active.length
      ? active.map(fmt).join("\n")
      : "_(no quest running — offer to start one: the outcome, who will see it, what they already have, the gate, how many weeks)_",
  ];
  if (shelf.length) lines.push("", "## Shelf (shipped and shelved, recent)", ...shelf.map(fmt));
  if (journal.length) {
    lines.push("", "## Journal (latest first)", ...journal.map((j) =>
      `- ${new Date(j.created_at * 1000).toISOString().slice(0, 10)} · ${j.kind}: ${j.text}${j.url ? ` ${j.url}` : ""}`));
  }
  lines.push(
    "",
    "To act, emit an ops marker inline (the cockpit executes it):",
    '  [[ops: add-quest topic="..." outcome="..." known="..." gate="..." weeks=4]]  — start a quest (steps auto-generate; one quest at a time)',
    '  [[ops: add-step quest=ID title="..." bar="..." proof=link | action text]]      — append a step that ends in proof',
    '  [[ops: set-step step=ID title="..." bar="..." | new action]]                   — rewrite a step, usually smaller',
    '  [[ops: prove-step step=ID url="..." | what the proof shows]]                   — attach proof; the judge checks it against the bar',
    "  [[ops: pass-step step=ID | note]] / [[ops: miss-step step=ID | what's missing]]  — your own verdict (a passed gate ships the quest)",
    "  [[ops: unblock step=ID | what they're stuck on]]                               — write a 10-minute scroll onto the step",
    "  [[ops: skip-step step=ID]] / [[ops: reopen-step step=ID]] / [[ops: remove-step step=ID]]",
    "  [[ops: ship-quest quest=ID | note]] / [[ops: shelve-quest quest=ID | one-line why]] / [[ops: remove-quest quest=ID]]",
    "  [[ops: regen-steps quest=ID]]                                                  — throw the steps away and regenerate",
    "A quest with 'steps pending' is being generated right now — say it lands in under a minute; don't hand-write steps for it.",
    "IDs come from this block. You CAN act — do not say tools are unavailable.",
    "</live-state>",
    "",
  );
  return lines.join("\n");
}

// Notes pane: how to work on the open note as a blog article with the same
// engine as Publisher (server.ts improve-note, note-image, post-from-note).
function notesWritingBlock(openNote?: string | null): string {
  return [
    "## Notes: articles",
    openNote ? `Open note: Notes/${openNote} ("this note", "this article" mean this one; note=${openNote}). Whenever you start work on a note, say its title first ("Starting on <title>"), so he can stop you if it's the wrong one. If he names a different note than the open one, ask which he means.` : "No saved note is open: ask which note he means before acting.",
    "When he wants a blog article from a note, or the note improved as an article, use the article engine, not your own pass: [[ops: improve-note note=<file>.md images=keep|replace|remove | what he wants, in his words]]. It runs Mana's full article pass in the background, about three minutes: research on strong articles, the article playbook, and nothing about him or his work that isn't already in the note (outside numbers only with a named, linked source). His own voice isn't built yet (none of his posts has passed 1,000 impressions), so the style comes from the playbook and the strong examples it finds; don't tell him it writes in his voice. It rewrites the note, the open note reloads, and the version before goes to the notes Trash. On a note that holds only a title or a few lines it writes the whole article. Tell him what you started; never claim it's done or predict how it turned out.",
    "Images in that pass: keep (default) leaves his images where they are and adds a header image when there's none. replace removes them and draws new ones: a header plus two or three inside the article where a picture helps the reader, each from its section's point (about a minute more per image). remove takes them all out. When he says he doesn't like the images and hasn't said why, ask what's wrong and which style he wants (photo, illustration, diagram, text card) before you start; put the style and his reasons after | so the images follow them.",
    "Small edits to an article (a paragraph, a heading, a sentence) you make yourself with Edit on the file, following 50_Knowledge/article-playbook.md (Read it once in this chat before your first edit). Never open an article by restating its title.",
    "One image at a time: [[ops: note-image note=<file>.md style=auto|animation|photo|illustration|diagram|text-card | what it should show]] makes or replaces the header image; add at=\"<the exact ## heading>\" to put it at the top of that section instead (it replaces the image already there). A text card quotes a line from the article; name that line.",
    "A LinkedIn post from the article: [[ops: post-from-note note=<file>.md vertical=<topic name or id> | the angle, if he gave one]] puts it in the Publisher queue and runs Improve it on it.",
  ].join("\n");
}

// Publisher snapshot: verticals + the drafts queue. PENDING drafts carry
// their FULL bodies so chat-side editing works ("tighten draft 3's hook" →
// set-draft with the whole new text); history is first-line only. The post
// open in the editor (openDraftId) comes first, in full, with its title,
// image and Mana's questions, so "this post" needs no id.
function publisherLiveStateBlock(openDraftId?: number | null): string {
  const verticals = listPublisherVerticals();
  const drafts = listPublisherDrafts();
  const vName = (id: number | null): string => verticals.find((v) => v.id === id)?.name ?? "(no vertical)";
  const open = openDraftId != null ? drafts.find((d) => d.id === openDraftId) ?? null : null;
  const list = (json: string | null | undefined): string[] => {
    try { const v = JSON.parse(json || "[]") as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
  };
  const openBlock = open
    ? [
        `## The post he has open right now: [draft#${open.id}] (\"this post\" means this one)`,
        `topic: ${vName(open.vertical_id)} · format: ${open.pillar} · status: ${open.status}`,
        `title: ${open.source_note || "(none)"}`,
        `image: ${open.image_url ? open.image_url : "none yet"}`,
        ...(list(open.hooks).length ? [`other openings: ${list(open.hooks).map((h) => `"${h}"`).join(" · ")}`] : []),
        ...(list(open.questions).length ? [`Mana's open questions to him: ${list(open.questions).join(" · ")}`] : []),
        ...(open.first_comment ? [`first comment: ${open.first_comment}`] : []),
        "text:",
        open.body || "(empty: he hasn't written anything yet)",
        "",
      ].join("\n")
    : "";
  const pending = drafts.filter((d) => d.status === "draft" && d.id !== open?.id).slice(0, 6);
  const rest = drafts.filter((d) => d.status !== "draft").slice(0, 12);
  return [
    "<live-state>",
    `<!-- publisher snapshot at ${ymdhhmOwner()} ${OWNER.timeZone} -->`,
    ...(openBlock ? [openBlock] : []),
    "## Verticals (content tracks)",
    verticals.length
      ? verticals
          .map((v) => [
              `- [vertical#${v.id}] ${v.name} — ${v.language}/${v.formality} · ${v.posts_per_week}/wk · drafts ${String(v.draft_hour).padStart(2, "0")}:00 · ${v.enabled ? "on" : "PAUSED"}`,
              `    audience: ${v.audience || "(unset)"} · offer: ${v.offer || "(unset)"}`,
              `    voice samples: ${v.voice_samples ? "yes" : "NO (generic voice)"} · proofs: ${v.proofs ? "yes" : "NO (composites only)"}`,
            ].join("\n"))
          .join("\n")
      : "_(none — send him to the Publisher pane to create the first vertical before drafting anything)_",
    "",
    "## Drafts awaiting review (full text — you can rework these via set-draft)",
    pending.length
      ? pending
          .map((d) => [
              `### [draft#${d.id}] ${vName(d.vertical_id)} · ${d.pillar}${d.source_note ? ` · why now: ${d.source_note}` : ""}${d.source_url ? ` (${d.source_url})` : ""}`,
              d.body,
            ].join("\n"))
          .join("\n\n")
      : "_(none pending)_",
    "",
    "## Recent (approved/posted)",
    rest.length
      ? rest.map((d) => `- [draft#${d.id}] (${vName(d.vertical_id)}, ${d.pillar}, ${d.status}) "${(d.body.split("\n").find((l) => l.trim()) || "").slice(0, 80)}…"`).join("\n")
      : "_(none yet)_",
    "",
    "Verbs: [[ops: draft-post vertical=ID|name pillar=proof|teach|take|story | topic]] (async research+draft) · [[ops: add-draft vertical=ID pillar=x | full post text]] (write one directly into the queue) · [[ops: set-draft draft=ID | full new text]] · [[ops: approve-draft draft=ID]] (ONLY on his explicit yes) · [[ops: discard-draft draft=ID]]",
    "More draft verbs: [[ops: set-draft draft=ID pillar=take vertical=2]] (re-tag/move; combinable with new text after |) · [[ops: reopen-draft draft=ID]] (approved/posted → queue) · [[ops: unpost-draft draft=ID]] (posted → approved) · [[ops: mark-posted draft=ID url=<linkedin post url>]] (he posted it by hand; url= lets metrics auto-sync) · [[ops: delete-draft draft=ID]] (gone for good — confirm with him first) · [[ops: set-metrics draft=ID impressions=N reactions=N comments=N leads=N]] (log LinkedIn numbers he reads out — leads always by hand).",
    "Metrics sync: [[ops: sync-metrics draft=ID]] pulls real impressions/reactions/comments from LinkedIn's Member Post Analytics API for one post; [[ops: sync-metrics]] refreshes all recent posts. Needs a token set in posting setup + the post's URN captured — otherwise it errors and he stays on hand-logged numbers.",
    "Setup verbs: [[ops: add-vertical | Name]] · [[ops: set-vertical vertical=ID field=audience|offer|voice_samples|proofs|opinions|cta|extra | the value]] (extra = free-form context that reaches the ghostwriter verbatim) (one field per marker; several markers per reply are fine) · short fields inline: [[ops: set-vertical vertical=ID language=de formality=du posts_per_week=4 draft_hour=7 enabled=1]] · [[ops: remove-vertical vertical=ID]] (confirm first; drafts survive) · [[ops: set-posting url=… secret=…]] (the n8n webhook). When " + OWNER.firstName + " describes his audience/offer/opinions in chat, offer to write them into the vertical for him. The LinkedIn analytics token is set from the panel's posting setup, not chat (paste-only).",
    "Working on posts: you use the same engine as the editor's buttons. To write, rewrite or improve a whole post, run [[ops: improve-draft draft=ID | what he wants, in his words]]: Mana's full pass (research on strong posts, the playbook, the opener and sourced-numbers rules, nothing about him that isn't in the post or his answers; his own voice only once his posts have earned it, so don't promise his voice) in the background, about two minutes. It saves onto the post, his editor shows it with Undo, and it makes the image when the post has none. On a blank open post it writes the post from the title and your note. A brand-new post with nothing open: draft-post. Small edits (a line, a word, cutting a paragraph, swapping the opener) you make yourself with set-draft and the FULL new text, following the playbook (Read 50_Knowledge/publisher-playbook.md once in this chat before your first edit). Never open a post by restating its title. Tell him what you started; never claim a background pass is done.",
    "When you review or discuss wording in the open post, put each existing passage you refer to in double quotes and copy a short contiguous phrase exactly as it appears in the text. The cockpit turns a matched quote into a link that selects and scrolls to that passage. Paraphrases cannot be linked. You may quote replacement wording too, but first quote the existing passage it replaces.",
    "Post fields: [[ops: set-draft draft=ID field=title | new title]] · [[ops: set-draft draft=ID field=first_comment | text]] (empty after | clears it).",
    "Images: [[ops: draft-image draft=ID style=auto|photo|illustration|diagram|text-card | what it should show]] makes or redoes the post's image (about 40 seconds; a text card shows the post's first line or the line it turns on, so name that line). [[ops: set-image draft=ID | words from a library image's name]] uses an image from his library; [[ops: set-image draft=ID | none]] removes it. Topic image defaults: [[ops: set-vertical vertical=ID image_style=auto|photo|illustration|diagram|text-card]] and [[ops: set-vertical vertical=ID field=image_dna | palette and motifs]].",
    "</live-state>",
    "",
  ].join("\n");
}

// Circle snapshot for the circle-keeper. People with their circle, open action
// items, and next meeting — enough to act (add facts/notes/actions by person id)
// without dumping every fact for every person.
function circleLiveStateBlock(): string {
  const circles = listCircles();
  const people = listPeople();
  const focusId = getCircleFocus();
  const focusPerson = focusId != null ? people.find((p) => p.id === focusId) : null;
  const circleLine = circles.length ? circles.map((c) => `[circle#${c.id}] ${c.name}`).join("  ") : "_(none)_";
  // Per person: identity + every fact, note, and open action with its id, so the
  // keeper can edit or remove anything by id (full parity with the panel).
  const blocks = people.map((pr) => {
    const ids = pr.circle_ids?.length ? pr.circle_ids : (pr.circle_id != null ? [pr.circle_id] : []);
    const names = ids.map((id) => circles.find((c) => c.id === id)?.name).filter(Boolean) as string[];
    const circle = names.length ? names.join(", ") : "New";
    const head = [`### [person#${pr.id}] ${pr.name} (${circle})${pr.id === focusId ? "  ← OPEN ON SCREEN NOW" : ""}`];
    if (pr.title || pr.company) head.push(`  ${[pr.title, pr.company].filter(Boolean).join(", ")}`);
    if (pr.next_meet_date) head.push(`  next meet ${pr.next_meet_date}`);
    const lines: string[] = [head.join(" ·")];
    const facts = listFacts(pr.id);
    if (facts.length) lines.push("facts: " + facts.map((f) => `[fact#${f.id}]${f.label ? ` ${f.label}:` : ""} ${f.value}`).join(" | "));
    const notes = listNotes(pr.id);
    if (notes.length) lines.push("notes: " + notes.map((n) => `[note#${n.id}]${n.kind === "diary" ? "(diary)" : ""} ${n.title}${n.body ? " — " + n.body : ""}`).join(" | "));
    const acts = listActions(pr.id);
    if (acts.length) lines.push("actions: " + acts.map((a) => `[action#${a.id}]${a.done ? "(done)" : ""} ${a.body}`).join(" | "));
    return lines.join("\n");
  });
  const peopleBlock = blocks.length ? blocks.join("\n\n") : "_(no people yet)_";
  const viewing = focusPerson
    ? `${OWNER.firstName} is looking at **${focusPerson.name}**'s profile [person#${focusPerson.id}] right now. "This contact" / "here" / "him/her" means this person unless he names someone else.`
    : `${OWNER.firstName} is on the contacts list (no single profile open).`;
  return [
    "<live-state>",
    `<!-- circle snapshot at ${ymdhhmOwner()} ${OWNER.timeZone} · your relationship memory -->`,
    `## On screen now\n${viewing}`,
    "",
    `## Circles\n${circleLine}`,
    "",
    `## People\n${peopleBlock}`,
    "",
    "Act by emitting ops markers inline (kv pairs before the |, free text after).",
    "You can change ANYTHING here, the same as the panel. A value with spaces",
    "MUST be quoted (title=\"Stand-up comedian\") or only the first word is kept.",
    "  [[ops: add-person circle=Work company=Acme | Faruk Yilmaz]]",
    "  [[ops: set-person person=ID circle=Friends location=\"Yellow Springs, Ohio\" next-meet=2026-06-15]]   (next-meet=none clears)",
    "  [[ops: set-person person=ID | Sam Morgan]]   rename: the new name is the free text after the pipe (or name=\"…\")",
    "  [[ops: set-bio person=ID | the full About text — long free text after the pipe, never bio=]]",
    "  [[ops: set-photo person=ID]]   when " + OWNER.firstName + " attaches/pastes an image and asks to make it this contact's photo",
    "  [[ops: mark-talked person=ID]]   (or date=YYYY-MM-DD) · [[ops: set-tags person=ID | lead, mosque]]",
    "  [[ops: add-fact person=ID label=occupation | Logistics founder]]   (no label = bullet)",
    "  [[ops: edit-fact fact=ID label=occupation | new value]]   [[ops: remove-fact fact=ID]]",
    "  [[ops: add-note person=ID kind=diary title=First call | body…]]   (kind=talk for interactions)",
    "  [[ops: edit-note note=ID title=… | new body]]   [[ops: remove-note note=ID]]",
    "  [[ops: add-action person=ID | send the draft]]   [[ops: done-action action=ID]]   [[ops: edit-action action=ID | reworded]]   [[ops: remove-action action=ID]]",
    "  [[ops: add-circle | Mosque]]   [[ops: rename-circle circle=ID | Inner circle]]   [[ops: remove-circle circle=ID]]",
    "  A person can be in several circles. add-to-circle ADDS one (keeps the rest); remove-from-circle drops one; set-person circle= MOVES (replaces).",
    "  [[ops: add-to-circle person=ID circle=Work]]   [[ops: remove-from-circle person=ID circle=Work]]   (circle = name or id)",
    "  [[ops: open-person person=ID]]   opens that contact's profile in the right pane — use it to TAKE " + OWNER.firstName + " to someone (\"open Sam\", \"show me Oguz\"). Never tell him to tap the list himself; you can navigate.",
    "IDs come from this block. You CAN act — never say tools are unavailable.",
    "</live-state>",
    "",
  ].join("\n");
}

// Finance snapshot for the finance-keeper. Amounts shown in their ORIGINAL
// currency (base conversion is derive-on-read and async; the keeper reasons in
// originals + knows the base). Current month only.
function financeLiveStateBlock(): string {
  const base = getBaseCurrency();
  const month = new Date().toISOString().slice(0, 7);
  const budgetByCat = new Map<number, number>();
  for (const b of listFinanceBudgets(month)) budgetByCat.set(b.category_id, b.amount);
  // Include archived categories — archiving is visibility-only; they still hold
  // transactions and budgets, and the keeper can still target them by name/id.
  const cats = listFinanceCategories(true);
  const catBlock = cats.length
    ? cats.map((c) => `- [cat#${c.id}] ${c.name}${c.icon ? ` (${c.icon})` : ""} · budget ${budgetByCat.get(c.id) ?? 0} ${base}${c.active ? "" : " · archived (hidden from the budget list, still counts)"}`).join("\n")
    : "_(no categories yet)_";
  const incomeTxns = listFinanceTransactions({ month, type: "income" });
  const expenseTxns = listFinanceTransactions({ month, type: "expense" });
  const fmtTxn = (t: ReturnType<typeof listFinanceTransactions>[number]) =>
    `- [txn#${t.id}] ${t.date} ${t.type === "income" ? "+" : "-"}${t.original_amount} ${t.original_currency}${t.name ? ` · ${t.name}` : ""}`;
  const incomeBlock = incomeTxns.length ? incomeTxns.map(fmtTxn).join("\n") : "_(no income logged this month)_";
  const txBlock = expenseTxns.length ? expenseTxns.map(fmtTxn).join("\n") : "_(no transactions this month)_";
  const accts = listFinanceAccounts();
  const acctBlock = accts.length
    ? accts.map((a) => `- [acct#${a.id}] ${a.name} (${a.currency}, ${a.type})`).join("\n")
    : "_(no accounts yet)_";
  const recur = listFinanceRecurring();
  const recurBlock = recur.length
    ? recur.map((r) => `- [rec#${r.id}] ${r.name} ${r.type === "income" ? "+" : "-"}${r.original_amount} ${r.original_currency}/${r.frequency}`).join("\n")
    : "_(none)_";
  return [
    "<live-state>",
    `<!-- finance snapshot at ${ymdhhmOwner()} ${OWNER.timeZone} · base currency ${base} · month ${month} -->`,
    `Base/display currency: ${base}. Amounts below are in each row's ORIGINAL currency; conversion to base is automatic.`,
    "## Categories (this month's budget)",
    catBlock,
    "",
    "## Income (this month)",
    incomeBlock,
    "",
    "## Transactions (this month)",
    txBlock,
    "",
    "## Accounts (net worth)",
    acctBlock,
    "",
    "## Recurring",
    recurBlock,
    "",
    "Categories: use ONLY a category name exactly as listed above. Never invent a new one for a transaction (e.g. don't write `Dining` when `Dining Out` exists). If nothing fits, omit `category=` and it logs uncategorized. Create a category only on an explicit request, via add-category.",
    "To change the ledger, emit an ops marker inline (the cockpit executes it):",
    "  [[ops: add-transaction type=expense amount=20 currency=MYR category=Groceries | dinner]]",
    "  [[ops: remove-transaction id=ID]]",
    "  [[ops: set-budget category=Groceries amount=400]]   — base currency, current month",
    "  [[ops: add-category name=Transport icon=🚗]]        — icon = a single emoji",
    "  [[ops: archive-category id=ID]]",
    "  [[ops: add-account | Maybank]] currency=MYR type=asset  (currency required)",
    "  [[ops: set-balance account=Maybank amount=12000]]   — net-worth snapshot, account's currency",
    "  [[ops: add-recurring amount=1200 type=expense frequency=monthly category=Housing | Rent]]",
    "  [[ops: remove-recurring id=ID]]   [[ops: set-base-currency currency=EUR]]",
    "IDs come from this block. You CAN act — never say tools are unavailable.",
    "</live-state>",
    "",
  ].join("\n");
}

// ── Claude Code stream-json event shapes ────────────────────────────────────
// Discriminated union of the events we care about from `claude -p
// --output-format stream-json --include-partial-messages`. Unknown event
// shapes pass through `unknown` and are ignored by parseClaudeEvent.

interface ClaudeUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

interface ClaudeResultEvent {
  type: "result";
  /** "success", or which error ended the turn; is_error also marks an API error that came back as text. */
  subtype?: string;
  is_error?: boolean;
  errors?: string[];
  usage?: ClaudeUsage;
  result?: string | null;
  /** All the process has cost so far, over its turns. */
  total_cost_usd?: number;
}

interface ClaudeTextDelta {
  type: "text_delta";
  text: string;
}

interface ClaudeContentBlockDeltaInner {
  type: "content_block_delta";
  delta?: ClaudeTextDelta | { type: string };
}

interface ClaudeStreamEvent {
  type: "stream_event";
  event?: ClaudeContentBlockDeltaInner | { type: string };
}

interface ClaudeAssistantContentText {
  type: "text";
  text: string;
}

interface ClaudeAssistantContentOther {
  type: string;
}

type ClaudeAssistantContent = ClaudeAssistantContentText | ClaudeAssistantContentOther;

interface ClaudeAssistantEvent {
  type: "assistant";
  message?: { content?: ClaudeAssistantContent[] };
}

type ClaudeStreamJsonEvent =
  | ClaudeResultEvent
  | ClaudeStreamEvent
  | ClaudeAssistantEvent
  | { type: string };

// Internal parsed shape carries a `source` flag so the caller can dedupe
// streamed deltas vs the final aggregated assistant message.
type ParsedMentorEvent =
  | { type: "text"; text: string; source: "delta" | "assistant" }
  | { type: "done"; tokensIn: number | null; tokensOut: number | null; cacheRead: number | null; cacheCreate: number | null; result: string | null; failed: string | null; totalCostUsd: number | null; source?: undefined };

// Stream a turn from OpenAI: on the ChatGPT login through the Codex backend
// (what OpenClaw and the Codex CLI use), or on the owner's OpenAI key through
// the public API. ai/openai.ts says which and sends the headers.
// The Responses API is stateless: there's no session to resume, so we re-send
// the system prompt as `instructions` AND replay the recent thread history as
// `input` every turn. Without the replay, GPT would forget everything earlier
// in the continuous house thread (Claude gets this for free via --resume).
const OPENAI_HISTORY_TURNS = 24; // cap replayed turns so deep threads don't blow the context/token budget
const OPENAI_MAX_TOOL_ROUNDS = 12; // safety stop for the function-calling loop

// ── Vault tools for the OpenAI path ───────────────────────────────────────
// The Claude path gets a real toolchain (Read/Edit/Write/Glob/Grep/Bash) via
// `claude -p --allowedTools`. The Responses API has no built-in tools, so GPT
// could only ever emit text — and being a chat model it would happily *claim*
// to have created a note it never wrote. These function tools close that gap:
// GPT now actually touches the vault, exactly like Claude does.
const pexec = promisify(exec);

const OPENAI_TOOLS = [
  { type: "function", name: "read_file", description: "Read a UTF-8 text file from the vault. file_path is relative to the vault root.", parameters: { type: "object", properties: { file_path: { type: "string" } }, required: ["file_path"] } },
  { type: "function", name: "write_file", description: "Create or overwrite a vault file with UTF-8 content (parent dirs are created). Use this to make a new note, e.g. file_path 'Notes/My Idea.md'.", parameters: { type: "object", properties: { file_path: { type: "string" }, content: { type: "string" } }, required: ["file_path", "content"] } },
  { type: "function", name: "edit_file", description: "Replace an exact substring in a vault file. old_string must occur exactly once unless replace_all is true.", parameters: { type: "object", properties: { file_path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" } }, required: ["file_path", "old_string", "new_string"] } },
  { type: "function", name: "list_files", description: "List vault files matching a shell glob (e.g. 'Notes/*.md'). Returns up to 200 paths.", parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] } },
  { type: "function", name: "search_files", description: "Grep the vault for a string. Returns matching file:line entries (up to 200). Optional path narrows the search.", parameters: { type: "object", properties: { query: { type: "string" }, path: { type: "string" } }, required: ["query"] } },
  { type: "function", name: "run_bash", description: "Run a shell command in the vault root for anything the other tools don't cover.", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
];

const TOOL_OUTPUT_CAP = 30_000;
function capOut(s: string): string {
  return s.length > TOOL_OUTPUT_CAP ? s.slice(0, TOOL_OUTPUT_CAP) + "\n…[truncated]" : s;
}
// Keep file ops inside the vault subtree — the model is the trust boundary for
// Bash (same as the Claude path), but the typed file tools are hard-scoped.
function resolveVaultPath(vaultRoot: string, p: string): string {
  const resolved = path.resolve(path.isAbsolute(p) ? p : path.join(vaultRoot, p));
  if (resolved !== vaultRoot && !resolved.startsWith(vaultRoot + path.sep)) {
    throw new Error(`path escapes vault: ${p}`);
  }
  return resolved;
}
function shQuote(s: string): string {
  return "'" + String(s).replace(/'/g, `'\\''`) + "'";
}
async function sh(cmd: string, vaultRoot: string): Promise<string> {
  try {
    const { stdout, stderr } = await pexec(cmd, { cwd: vaultRoot, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
    return capOut((stdout || "") + (stderr ? `\n[stderr] ${stderr}` : "")) || "(no output)";
  } catch (e: any) {
    return capOut(`error (exit ${e?.code ?? "?"}): ${e?.stderr || e?.message || String(e)}`);
  }
}

async function execOpenAITool(name: string, rawArgs: string, vaultRoot: string): Promise<string> {
  let args: any;
  try { args = JSON.parse(rawArgs || "{}"); } catch { return "error: arguments were not valid JSON"; }
  try {
    switch (name) {
      case "read_file":
        return capOut(await fs.readFile(resolveVaultPath(vaultRoot, args.file_path), "utf8"));
      case "write_file": {
        const fp = resolveVaultPath(vaultRoot, args.file_path);
        await fs.mkdir(path.dirname(fp), { recursive: true });
        await fs.writeFile(fp, args.content ?? "", "utf8");
        return `ok: wrote ${args.file_path} (${(args.content ?? "").length} chars)`;
      }
      case "edit_file": {
        const fp = resolveVaultPath(vaultRoot, args.file_path);
        const cur = await fs.readFile(fp, "utf8");
        const occurrences = cur.split(args.old_string).length - 1;
        if (occurrences === 0) return `error: old_string not found in ${args.file_path}`;
        if (occurrences > 1 && !args.replace_all) return `error: old_string is not unique in ${args.file_path} (${occurrences} matches) — add surrounding context or pass replace_all`;
        const next = args.replace_all ? cur.split(args.old_string).join(args.new_string) : cur.replace(args.old_string, args.new_string);
        await fs.writeFile(fp, next, "utf8");
        return `ok: edited ${args.file_path}`;
      }
      case "list_files":
        return await sh(`for f in ${args.pattern}; do [ -e "$f" ] && echo "$f"; done | head -200`, vaultRoot);
      case "search_files":
        return await sh(`grep -rn --exclude-dir=node_modules --exclude-dir=.git -- ${shQuote(args.query)} ${args.path ? shQuote(args.path) : "."} | head -200`, vaultRoot);
      case "run_bash":
        return await sh(String(args.command ?? ""), vaultRoot);
      default:
        return `error: unknown tool ${name}`;
    }
  } catch (e) {
    return `error: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** Exported for the AI layer's request tests (ai/requests.test.ts). */
export async function* streamOpenAI(
  systemPrompt: string,
  userMessage: string,
  model: string,
  vaultRoot: string,
  priorMessages: Array<{ role: "user" | "assistant"; content: string }> = [],
  signal?: AbortSignal,
): AsyncGenerator<MentorEvent> {
  // Where the turn goes and its auth headers. On the ChatGPT login: its token
  // and the account id from the token's claims ("OpenAI auth failed" or
  // "OpenAI token parse failed" when either can't be read).
  let endpoint: Awaited<ReturnType<typeof responsesEndpoint>>;
  try {
    endpoint = await responsesEndpoint("chat");
  } catch (e) {
    yield { type: "error", error: e instanceof Error ? e.message : String(e) };
    return;
  }

  // Conversation `input` for the (stateless, store:false) Responses API. Recent
  // history (oldest-first) + the current turn. The current turn carries the
  // fresh live-state + voice blocks; prior turns are raw stored content. As the
  // tool loop runs we append the model's function_call items and our
  // function_call_output items so the next round sees what it just did.
  const input: any[] = [
    ...priorMessages.slice(-OPENAI_HISTORY_TURNS),
    { role: "user", content: userMessage },
  ];

  // input_tokens of a Responses call already includes its cached tokens, so
  // the final round's value is the context size. Keep the first round's too:
  // that's system + history + this message, before any tool output.
  let tokensIn: number | null = null;
  let startTokens: number | null = null;
  let tokensOut = 0;

  for (let round = 0; round < OPENAI_MAX_TOOL_ROUNDS; round++) {
    let res: Response;
    try {
      res = await fetch(endpoint.url, {
        method: "POST",
        signal,
        headers: endpoint.headers,
        body: JSON.stringify({
          model,
          store: false,
          stream: true,
          instructions: systemPrompt,
          input,
          tools: OPENAI_TOOLS,
          tool_choice: "auto",
          parallel_tool_calls: true,
          text: { verbosity: "low" },
        }),
      });
    } catch (e) {
      yield { type: "error", error: `OpenAI request failed: ${e instanceof Error ? e.message : String(e)}` };
      return;
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      // OpenAI's error for a refused key quotes part of it.
      yield { type: "error", error: redactSecrets(`OpenAI error ${res.status}: ${body}`) };
      return;
    }

    const reader = res.body?.getReader();
    if (!reader) { yield { type: "error", error: "OpenAI response has no body" }; return; }

    const decoder = new TextDecoder();
    let buf = "";
    // The codex endpoint streams completed items via `response.output_item.done`
    // and leaves `response.completed.output` EMPTY — so we collect items as they
    // finish, not from the completed event (which only carries usage).
    const outputItems: any[] = [];

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed === "data: [DONE]") continue;
          if (!trimmed.startsWith("data: ")) continue;
          try {
            const ev = JSON.parse(trimmed.slice(6)) as any;
            if (ev.type === "response.output_text.delta" && ev.delta) {
              yield { type: "text", text: ev.delta };
            }
            if (ev.type === "response.output_item.done" && ev.item) {
              outputItems.push(ev.item);
            }
            if (ev.type === "response.completed") {
              const usage = ev.response?.usage ?? ev.usage;
              if (usage) {
                tokensIn = usage.input_tokens ?? tokensIn;
                if (startTokens == null && typeof usage.input_tokens === "number") startTokens = usage.input_tokens;
                tokensOut += usage.output_tokens ?? 0;
              }
            }
          } catch { /* skip malformed chunks */ }
        }
      }
    } finally {
      reader.releaseLock();
    }

    const calls = outputItems.filter((it) => it?.type === "function_call");
    if (calls.length === 0) {
      // No tools requested — the model is done.
      yield { type: "done", tokensIn, tokensOut, contextTokens: tokensIn, startTokens, contextWindow: contextWindowFor(model), result: null };
      return;
    }

    // Replay the model's output (text + function_call items) verbatim, then run
    // each call and append its function_call_output before the next round.
    input.push(...outputItems);
    for (const call of calls) {
      const output = await execOpenAITool(call.name, call.arguments ?? "{}", vaultRoot);
      input.push({ type: "function_call_output", call_id: call.call_id, output });
    }
  }

  yield { type: "error", error: `OpenAI tool loop exceeded ${OPENAI_MAX_TOOL_ROUNDS} rounds` };
}

// Spawn claude -p with stream-json output. Returns an async iterator of events.
// Each event is one of:
//   { type: "text", text: "..." }       — incremental text from the mentor
//   { type: "done", tokensIn, tokensOut } — final summary
//   { type: "error", error: "..." }
//
// resumeSession: true when continuing a thread (claude already knows the session).
// false on the first turn (or after a prior turn that failed before the session
// was created — claude will create the session on this turn).
export async function* streamMentor({
  userMessage,
  claudeSessionId,
  resumeSession = false,
  // Full vault-scoped agent toolset. File tools (Read/Edit/Write/MultiEdit)
  // are scoped to VAULT_ROOT via --add-dir. Bash starts in VAULT_ROOT via
  // cwd but is NOT OS-sandboxed — trust boundary is the model, not the FS.
  // Glob/Grep for vault search; WebFetch + WebSearch for online lookups.
  allowedTools = "Read Edit Write MultiEdit Glob Grep Bash WebFetch WebSearch",
  // Per-user vault subtree (default = full vault for owner). Members get a
  // narrower add-dir scope so their mentor literally can't see/edit anything
  // outside users/<slug>/.
  vaultRoot: argVaultRoot,
  model,
  effort,
  persona = "goals-advisor",
  operator,
  viewContext,
  priorMessages,
  signal,
  lean: leanArg,
}: StreamMentorArgs): AsyncGenerator<MentorEvent> {
  if (DEV) { yield* devModelTurn(); return; }
  // The chosen model when its provider is on, else the default of the one that is
  // (a GPT pick in a Mana without OpenAI answers on Claude, and the other way round).
  const modes = aiModes();
  const runnable = model === undefined && modes.claude !== "off" ? undefined : runnableChatModel(model ?? DEFAULT_MENTOR_MODEL, modes);
  if (runnable === null) { yield { type: "error", error: claudeUnavailable("Mana's chat")!.message }; return; }
  model = runnable;
  const vaultRoot = argVaultRoot || VAULT_ROOT;
  const isOwner = operator?.isOwner ?? true;
  // GPT models have no MCP tools here, so they keep the old pasted state.
  const lean: LeanChat | undefined = leanArg && persona === "house" && !model?.startsWith("gpt-") ? { isOwner, login: leanArg.login } : undefined;
  const systemPrompt = await buildSystemPrompt(vaultRoot, persona, operator, lean ? { lean: true } : {});
  if (lean) {
    // Members have no memory tools: their own memories still come pasted.
    const recall = isOwner ? null : await memoryContext(vaultRoot, userMessage, { includeFoundation: false });
    const memoryBlock = recall ? `<relevant-memory>\n${recall.context}\n</relevant-memory>\n` : "";
    const enriched = leanUserMessage(isOwner, viewContext, memoryBlock + userMessage);
    yield* runPersistentTurn({ claudeSessionId, resumeSession, systemPrompt, enrichedUserMessage: enriched, model, effort, allowedTools, vaultRoot, persona, signal, lean });
    return;
  }

  // Every turn — fresh or resumed — gets a live ops snapshot prepended to the
  // user message. On resumed sessions Claude ignores re-sent system prompts,
  // so this is the only reliable place to surface DB changes the user made
  // between turns (marking commits done, adding KRs from the right pane, etc).
  const liveState = buildLiveStateBlock(persona, operator?.isOwner ?? true, viewContext?.tool, viewContext?.item, viewContext?.note);
  const activeTool = buildActiveToolBlock(persona, viewContext);
  // Current topic wins; recent USER messages provide continuity for short
  // follow-ups. Assistant claims are not used to establish personal facts.
  const recentUserContext = (priorMessages || []).filter(m => m.role === "user").slice(-2).map(m => m.content).join("\n");
  // His next week of meetings, owner only: a family member's chat never sees his calendar.
  const [recall, meetings] = await Promise.all([
    memoryContext(vaultRoot, userMessage, { historyQuery: recentUserContext, includeFoundation: false }),
    (operator?.isOwner ?? true) ? upcomingMeetingsBlock() : Promise.resolve(""),
  ]);
  const enrichedUserMessage = `${liveState}${meetings}${activeTool}${buildViewingBlock(viewContext)}\n<relevant-memory>\n${recall.context}\n</relevant-memory>\n${userMessage}`;

  // Route GPT models to OpenAI — sessions are stateless on their side, system
  // prompt is re-sent every turn. All other models go through claude -p.
  if (model?.startsWith("gpt-")) {
    yield* streamOpenAI(systemPrompt, enrichedUserMessage, model, vaultRoot, priorMessages, signal);
    return;
  }

  // Delegate to the warm-session pool. Previously every turn spawned a fresh
  // `claude -p`, paying a ~2.5s cold boot (Node + bundle load + keychain auth)
  // on every message. Now we keep a warm process per session and feed turns
  // over stdin via stream-json input: the first turn of a session pays the
  // boot, every follow-up is just first-token latency.
  yield* runPersistentTurn({
    claudeSessionId,
    resumeSession,
    systemPrompt,
    enrichedUserMessage,
    model,
    effort,
    allowedTools,
    vaultRoot,
    persona,
    signal,
  });
}

// Dev mode (MANA_ENV=dev): a turn answers with a notice in the normal event
// shape, so the chat and the companion show it like a reply. No claude starts.
async function* devModelTurn(): AsyncGenerator<MentorEvent> {
  yield { type: "text", text: DEV_MODEL_OFF };
  yield { type: "done", tokensIn: null, tokensOut: null, result: null };
}

// ── Persistent session pool ──────────────────────────────────────────────
// A fresh `claude -p` per turn paid a ~2.5s cold boot on every message. Instead
// we keep a warm child per session, spawned with --input-format stream-json so
// it accepts multiple user turns over stdin. The boot is paid once; follow-ups
// are just model latency. Turns are serialized per session upstream (the
// composer sends one at a time; the server aborts a prior turn before the
// next), so a single `busy` flag suffices — no per-child turn queue needed.

interface WarmTurnEvent {
  kind: "text" | "done";
  text?: string;
  source?: "delta" | "assistant";
  tokensIn?: number | null;
  tokensOut?: number | null;
  cacheRead?: number | null;
  cacheCreate?: number | null;
  contextTokens?: number | null;
  startTokens?: number | null;
  contextWindow?: number | null;
  result?: string | null;
  costUsd?: number | null;
  failed?: string | null;
}

interface WarmChild {
  child: ChildProcessWithoutNullStreams;
  model?: string; // the --model it was spawned with; fixed for the child's life
  effort?: string; // the --effort it was spawned with, fixed like model
  busy: boolean;
  dead: boolean;
  ready: Promise<void>;
  queue: WarmTurnEvent[];
  notify: (() => void) | null;
  idleTimer: NodeJS.Timeout | null;
  lastUsed: number;
  stderr: string;
  persona: PersistentTurnArgs["persona"];
  systemPrompt: string; // the --system-prompt it was spawned with, fixed like model
  used: boolean;        // ran a turn, so its session exists and can be resumed
  thinkingTokens: number | null; // the last turn's, as the CLI reports them
  costUsd: number;      // all it has cost so far, as the CLI reports it
}

interface PersistentTurnArgs {
  claudeSessionId: string;
  resumeSession: boolean;
  systemPrompt: string;
  /** A promise is waited for while the process starts. */
  enrichedUserMessage: string | Promise<string>;
  model?: string;
  /** The CLI's --effort; unset is its default. Mana, the companion, passes Settings › Mana effort. */
  effort?: string;
  allowedTools: string;
  vaultRoot: string;
  persona: import("../types").PersonaKey;
  signal?: AbortSignal;
  /** Lean chat: Mana's MCP tools only (see "Lean chat"). */
  lean?: LeanChat;
}

const WARM_POOL = new Map<string, WarmChild>();
const WARM_IDLE_MS = 10 * 60 * 1000; // kill a session idle longer than this
// Mana, the companion, keeps its process as long as its session lasts: after
// 30 quiet minutes his next message opens a new session anyway (its rotator's
// awayMs). At 10 minutes, 40% of its turns were cold starts (Oct 2026).
const COMPANION_IDLE_MS = 30 * 60 * 1000;
const WARM_MAX = 4;                  // cap concurrent warm children

function pushWarmEvent(w: WarmChild, e: WarmTurnEvent): void {
  w.queue.push(e);
  const n = w.notify;
  if (n) { w.notify = null; n(); }
}

function spawnWarmChild(key: string, opts: PersistentTurnArgs): WarmChild {
  const sessionArgs = opts.resumeSession
    ? ["--resume", key]
    : ["--session-id", key];
  // No final prompt arg — turns arrive over stdin as stream-json. The system
  // prompt is set once here; per-turn live state rides in each user message.
  const args = [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--include-partial-messages",
    "--verbose", // required by stream-json
    "--system-prompt", opts.systemPrompt,
    ...sessionArgs,
    ...(opts.model ? ["--model", opts.model] : []),
    // Settings › Mana effort. Normal sends none: low effort answered sooner but
    // failed the live eval twice on 2026-10-20 (it raised a dropped point again
    // and recalled its past worse); the default passed (mana-self INTEGRATION.md).
    ...(opts.effort ? ["--effort", opts.effort] : []),
    ...(opts.persona === "companion"
      // Mana, the companion: no tools, no MCP servers, and no settings, hooks,
      // plugins or CLAUDE.md (the vault's is the workshop's instructions).
      ? ["--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands"]
      : opts.lean
      // Lean chat: a few built-ins, Mana's MCP servers and nothing else on
      // the machine (no settings, plugins or CLAUDE.md; env below).
      ? ["--tools", opts.lean.room ? LEAN_TOOLS_ROOM : opts.lean.whatsapp ? LEAN_TOOLS_WHATSAPP : opts.lean.isOwner ? LEAN_TOOLS_OWNER : LEAN_TOOLS_MEMBER, "--strict-mcp-config", "--mcp-config", leanMcpConfig(opts.lean, key), "--setting-sources", "", "--disable-slash-commands", ...(opts.lean.room ? ["--no-session-persistence"] : opts.lean.whatsapp ? [] : ["--add-dir", opts.vaultRoot]), "--dangerously-skip-permissions"]
      : ["--allowedTools", opts.allowedTools, "--disable-slash-commands", "--disallowedTools", "Agent", "--add-dir", opts.vaultRoot, "--dangerously-skip-permissions"]),
    "--max-budget-usd", opts.lean?.room ? "1.00" : "5.00", // per warm session (many turns), not per turn; a room's is one turn
  ];

  // CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC skips the autoupdater/telemetry
  // round-trips on boot. stdin is piped so we can write follow-up turns.
  // ai/claude.ts sets the Anthropic credentials for this Mana's mode on top.
  const child: ChildProcessWithoutNullStreams = spawnClaude(args, {
    stdio: ["pipe", "pipe", "pipe"],
    cwd: opts.vaultRoot,
    env: {
      ...process.env, FORCE_COLOR: "0", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      // Lean chat: skip every CLAUDE.md, and load MCP tools only when searched for (a room has few enough to load at once).
      ...(opts.lean ? { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", ENABLE_TOOL_SEARCH: opts.lean.room ? "false" : "true" } : {}),
      // The CLI attaches the file a message names as @path, whatever --tools says. Not one somebody else's message names.
      ...(opts.lean?.whatsapp || opts.lean?.room ? { CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1" } : {}),
    },
  });

  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => { resolveReady = r; });
  const w: WarmChild = {
    child, model: opts.model, effort: opts.effort, busy: false, dead: false, ready,
    queue: [], notify: null, idleTimer: null, lastUsed: Date.now(), stderr: "",
    persona: opts.persona, systemPrompt: opts.systemPrompt, used: false, thinkingTokens: null, costUsd: 0,
  };

  // Tracks each turn's first/last model-call prompt size; see claude-usage.ts
  // for why the result event's summed usage can't be used as context size.
  const usageTracker = new TurnUsageTracker(opts.model);
  let buf = "";
  child.stdout.on("data", (chunk: Buffer | string) => {
    buf += chunk.toString();
    let nl: number;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let event: ClaudeStreamJsonEvent;
      try { event = JSON.parse(line) as ClaudeStreamJsonEvent; }
      catch { continue; }
      // The init `system` event means the process booted and is ready for input.
      if ((event as { type?: string }).type === "system") { resolveReady(); continue; }
      if ((event as { type?: string }).type === "result") {
        w.thinkingTokens = (event as { usage?: { output_tokens_details?: { thinking_tokens?: number } } }).usage?.output_tokens_details?.thinking_tokens ?? null;
      }
      const turnCtx = usageTracker.observe(event);
      const parsed = parseClaudeEvent(event);
      if (!parsed) continue;
      if (parsed.type === "text") {
        pushWarmEvent(w, { kind: "text", text: parsed.text, source: parsed.source });
      } else {
        // The CLI counts what the process has cost over all its turns; this turn's is what it added.
        const costUsd = parsed.totalCostUsd === null ? null : Math.max(0, parsed.totalCostUsd - w.costUsd);
        if (parsed.totalCostUsd !== null) w.costUsd = parsed.totalCostUsd;
        pushWarmEvent(w, {
          kind: "done", tokensIn: parsed.tokensIn, tokensOut: parsed.tokensOut, cacheRead: parsed.cacheRead, cacheCreate: parsed.cacheCreate,
          contextTokens: turnCtx?.contextTokens ?? null, startTokens: turnCtx?.startTokens ?? null, contextWindow: turnCtx?.contextWindow ?? null,
          result: parsed.result, costUsd, failed: parsed.failed,
        });
      }
    }
  });
  child.stderr.on("data", (c: Buffer | string) => { w.stderr += c.toString(); });
  // A child gone before it read a long message: its close says so below. Unheard, the pipe's error would stop the cockpit.
  child.stdin.on("error", () => {});

  const die = (): void => {
    w.dead = true;
    resolveReady(); // unblock anyone awaiting readiness
    if (w.busy) pushWarmEvent(w, { kind: "done", tokensIn: null, tokensOut: null, result: null, failed: "claude stopped before the turn was done" });
    if (w.idleTimer) { clearTimeout(w.idleTimer); w.idleTimer = null; }
    if (WARM_POOL.get(key) === w) WARM_POOL.delete(key);
  };
  child.on("close", die);
  child.on("error", die);

  // A room's process has one turn: it takes no warm one's place.
  if (!opts.lean?.room) WARM_POOL.set(key, w);
  return w;
}

// Kill the least-recently-used idle child when the pool is full, so a new
// session can spawn without unbounded process growth.
function evictIfFull(): void {
  if (WARM_POOL.size < WARM_MAX) return;
  let oldestKey: string | null = null;
  let oldest = Infinity;
  for (const [k, w] of WARM_POOL) {
    // The companion's one or two processes stay: they are why its replies start fast.
    if (w.busy || w.persona === "companion") continue;
    if (w.lastUsed < oldest) { oldest = w.lastUsed; oldestKey = k; }
  }
  if (oldestKey) {
    const w = WARM_POOL.get(oldestKey);
    if (w) {
      try { w.child.kill("SIGKILL"); } catch { /* gone */ }
      if (w.idleTimer) clearTimeout(w.idleTimer);
      WARM_POOL.delete(oldestKey);
    }
  }
}

function ensureWarmChild(key: string, opts: PersistentTurnArgs): { w: WarmChild; warm: boolean } {
  const existing = WARM_POOL.get(key);
  let resumeSession = opts.resumeSession;
  if (existing && !existing.dead && existing.child.exitCode === null) {
    // A prewarmed child that never ran a turn must also match the system prompt.
    if (existing.model === opts.model && existing.effort === opts.effort && (existing.used || existing.systemPrompt === opts.systemPrompt)) return { w: existing, warm: true };
    // --model, --effort and --system-prompt only apply at spawn, so a model or
    // effort switch (Settings or the composer's /model) retires this child and
    // resumes the session on the new one, the same cold resume a thread gets
    // after going idle. A child that never ran a turn has no session to resume yet.
    const why = existing.model !== opts.model ? `model ${existing.model || "default"} -> ${opts.model || "default"}`
      : existing.effort !== opts.effort ? `effort ${existing.effort || "default"} -> ${opts.effort || "default"}` : "new instructions";
    // eslint-disable-next-line no-console
    console.error(`[mentor:warm] ${why}, respawning ${key}`);
    if (existing.idleTimer) { clearTimeout(existing.idleTimer); existing.idleTimer = null; }
    try { existing.child.kill("SIGKILL"); } catch { /* gone */ }
    WARM_POOL.delete(key);
    resumeSession = existing.used || opts.resumeSession;
  }
  evictIfFull();
  return { w: spawnWarmChild(key, { ...opts, resumeSession }), warm: false };
}

/** Starts a session's process without a turn, so the turn that opens it
 * isn't a cold start. Mana, the companion, calls it at boot, when a session
 * fills up, and after he's been away. The process waits on stdin with no
 * idle timer until its first turn; a live child for the session stays. */
export function prewarmPersistentTurn(opts: Omit<PersistentTurnArgs, "enrichedUserMessage" | "signal">): void {
  if (DEV || claudeUnavailable()) return;
  if (WARM_POOL.get(opts.claudeSessionId)?.busy) return;
  const { warm } = ensureWarmChild(opts.claudeSessionId, { ...opts, enrichedUserMessage: "" });
  // eslint-disable-next-line no-console
  if (!warm) console.error(`[mentor:warm] prewarmed persona=${opts.persona} ${opts.claudeSessionId}${opts.resumeSession ? " (resume)" : ""}`);
}

export async function* runPersistentTurn(opts: PersistentTurnArgs): AsyncGenerator<MentorEvent> {
  if (DEV) { yield* devModelTurn(); return; }
  const off = claudeUnavailable(opts.persona === "companion" ? "The companion" : "Mana's chat");
  if (off) { yield { type: "error", error: off.message }; return; }
  const key = opts.claudeSessionId;
  const t0 = Date.now();
  const { w, warm } = opts.lean?.room ? { w: spawnWarmChild(key, opts), warm: false } : ensureWarmChild(key, opts);

  // Do NOT wait for an init event before writing: in --input-format stream-json
  // mode the CLI emits nothing until it receives the first user turn, so gating
  // the write on readiness deadlocks. The OS pipe buffers our message until the
  // process is ready to read it.
  if (w.dead) {
    yield { type: "error", error: w.stderr.trim() || "claude session failed to start" };
    return;
  }

  if (w.idleTimer) { clearTimeout(w.idleTimer); w.idleTimer = null; }
  w.busy = true;
  w.used = true;
  w.thinkingTokens = null;

  // Stop support: hard-kill the warm child on abort. We lose warmth for that
  // session (next turn re-spawns cold), but stops are rare and this is simplest.
  const onAbort = (): void => { try { w.child.kill("SIGKILL"); } catch { /* gone */ } };
  if (opts.signal) {
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener("abort", onAbort, { once: true });
  }

  // Send the user turn over stdin.
  let sent = 0;
  try {
    const content = await opts.enrichedUserMessage;
    sent = content.length;
    w.child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
  } catch {
    w.dead = true;
    if (WARM_POOL.get(key) === w) WARM_POOL.delete(key);
    if (opts.lean?.room) onAbort();
    yield { type: "error", error: "lost the claude session — send it again" };
    return;
  }

  let ttftMs = 0;
  let receivedPartialText = false;
  let doneTokensIn: number | null = null;
  let doneTokensOut: number | null = null;

  try {
    let turnDone = false;
    while (!turnDone) {
      if (w.queue.length === 0) {
        if (w.dead) break;
        await new Promise<void>((r) => { w.notify = r; });
        continue;
      }
      const ev = w.queue.shift() as WarmTurnEvent;
      if (ev.kind === "text") {
        // Drop the assistant aggregate if deltas already streamed the text.
        if (ev.source === "assistant" && receivedPartialText) continue;
        if (ev.source === "delta") receivedPartialText = true;
        if (!ttftMs) ttftMs = Date.now() - t0;
        yield { type: "text", text: ev.text || "" };
      } else {
        doneTokensIn = ev.tokensIn ?? null;
        doneTokensOut = ev.tokensOut ?? null;
        yield {
          type: "done", tokensIn: doneTokensIn, tokensOut: doneTokensOut, cacheRead: ev.cacheRead ?? null, cacheCreate: ev.cacheCreate ?? null,
          contextTokens: ev.contextTokens ?? null, startTokens: ev.startTokens ?? null, contextWindow: ev.contextWindow ?? null,
          result: ev.result ?? null, costUsd: ev.costUsd ?? null, failed: ev.failed ?? null,
        };
        turnDone = true;
      }
    }
  } finally {
    if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
    w.busy = false;
    w.lastUsed = Date.now();
    if (opts.lean?.room) onAbort();
    // Arm the idle reaper. unref so it never holds the process open.
    else if (!w.dead) {
      w.idleTimer = setTimeout(() => {
        try { w.child.kill("SIGKILL"); } catch { /* gone */ }
        if (WARM_POOL.get(key) === w) WARM_POOL.delete(key);
      }, w.persona === "companion" ? COMPANION_IDLE_MS : WARM_IDLE_MS);
      if (typeof w.idleTimer.unref === "function") w.idleTimer.unref();
    }
    // eslint-disable-next-line no-console
    console.error(
      `[mentor:timing] persona=${opts.persona} model=${opts.model || "default"} effort=${opts.effort || "default"} warm=${warm} ` +
      `ttft=${ttftMs || (Date.now() - t0)}ms total=${Date.now() - t0}ms ` +
      `sysprompt=${opts.systemPrompt.length}B usermsg=${sent}B ` +
      `tokensIn=${doneTokensIn ?? "?"} tokensOut=${doneTokensOut ?? "?"} thinking=${w.thinkingTokens ?? "?"}`
    );
  }

  // Died before producing any text — surface why (don't leave the bubble blank).
  if (w.dead && !ttftMs) {
    yield { type: "error", error: w.stderr.trim() || "claude session ended unexpectedly" };
  }
}

// Map Claude Code's stream-json event shape to our minimal event type.
// Each parsed text event carries a `source` flag ("delta" or "assistant") so
// the caller can dedupe: when both partial deltas AND the final assistant
// aggregate are emitted, the deltas already covered the content.
function parseClaudeEvent(event: ClaudeStreamJsonEvent): ParsedMentorEvent | null {
  // Final result event
  if (event.type === "result") {
    const ev = event as ClaudeResultEvent;
    const wrong = ev.is_error === true || (!!ev.subtype && ev.subtype !== "success");
    return {
      type: "done",
      failed: wrong ? ev.result?.trim() || ev.errors?.join("; ") || ev.subtype || "error" : null,
      totalCostUsd: typeof ev.total_cost_usd === "number" ? ev.total_cost_usd : null,
      tokensIn: ev.usage?.input_tokens ?? null,
      tokensOut: ev.usage?.output_tokens ?? null,
      cacheRead: ev.usage?.cache_read_input_tokens ?? null,
      cacheCreate: ev.usage?.cache_creation_input_tokens ?? null,
      result: ev.result ?? null
    };
  }
  // Incremental text deltas (with --include-partial-messages)
  if (event.type === "stream_event") {
    const ev = event as ClaudeStreamEvent;
    const inner = ev.event;
    if (inner && inner.type === "content_block_delta") {
      const block = inner as ClaudeContentBlockDeltaInner;
      const delta = block.delta;
      if (delta && delta.type === "text_delta") {
        return { type: "text", text: (delta as ClaudeTextDelta).text, source: "delta" };
      }
    }
  }
  // Aggregated assistant message — emitted alongside deltas; used as fallback
  // when partial-messages is off or some chunks failed to parse.
  if (event.type === "assistant") {
    const ev = event as ClaudeAssistantEvent;
    const content = ev.message?.content;
    if (content && content.length) {
      const text = content
        .filter((c): c is ClaudeAssistantContentText => c.type === "text")
        .map((c) => c.text)
        .join("");
      if (text) return { type: "text", text, source: "assistant" };
    }
  }
  return null;
}
