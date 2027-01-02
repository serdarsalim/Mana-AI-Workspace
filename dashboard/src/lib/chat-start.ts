// What a chat's Claude process is started with: its arguments, and the environment it gets on top of the cockpit's own.
// mentor.ts starts the process (spawnWarmChild); this module only decides, so every case can be read and tested without
// starting anything (chat-start.test.ts).
//
// One rule decides it (docs/decisions/0077-a-members-chat-has-nothing-of-the-machine.md): unless the caller says the
// chat is the owner's, its process gets nothing of the machine it runs on.
//   - Built-in tools: a web search and the loader for Mana's own tools. None that reads or writes a file, runs a
//     command or opens an address. They are given with --tools, which decides what exists; --allowedTools only approves.
//   - Connections: Mana's apps server, acting as that person and held to a member's tools. Never the owner's memory,
//     never the machine's own connections (--strict-mcp-config).
//   - None of the machine's settings, hooks, plugins, CLAUDE.md or slash commands, and no folder for file tools.
//   - No file attached because a message names one as @path: the CLI's switch is off, and chatTurnText breaks the names.
//   - Permissions aren't skipped. A call nothing approved is refused (--permission-mode dontAsk), and what is approved
//     is the two built-ins and Mana's apps server.
// A caller that leaves the operator out, or passes anything but { isOwner: true }, gets this start. The owner's chats,
// the companion and his WhatsApp chat start as they did before the rule. A room, where other people write, has its own
// tighter start.

import path from "node:path";
import { manaPaths } from "./paths";
import type { PersonaKey } from "../types";

const PATHS = manaPaths();
const VAULT_ROOT: string = PATHS.vault;

// The owner's lean chat: files for notes and canvas, the web, and ToolSearch, which loads Mana's MCP tools on demand
// (without it every MCP tool definition loads up front: 20k tokens). No Bash: the chat is not a coding console.
const LEAN_TOOLS_OWNER = "Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,ToolSearch";
// Somebody else's chat: a search and the loader. WebFetch stays out with the file tools: it opens any address, the
// cockpit's own port on this machine included, and a request from this machine with no user counts as the owner.
const MEMBER_TOOLS = "WebSearch,ToolSearch";
// WhatsApp: no file tools. What he quotes and forwards there was written by others, and his notes go through Mana's own
// tools, which can't reach anything else on the machine.
const LEAN_TOOLS_WHATSAPP = "WebSearch,WebFetch,ToolSearch";
// A WhatsApp room (whatsapp-room.ts), where other people write: a search and nothing that opens an address, since an
// address can carry what's in the chat to whoever wrote it there. Its few MCP tools load up front.
const LEAN_TOOLS_ROOM = "WebSearch";
// What a member's app tools may do: their own goals, the household's grocery
// and finance, their own people. Calendar, mail, apps, Publisher and the office
// character are the owner's.
const MEMBER_APP_TOOL_PREFIXES = "goals_,grocery_,finance_,people_,usage_";
// On WhatsApp there's no screen to open, read or click: all but the app_ tools that drive one, the office
// character's own (its context alone stays) and mail, which stays in the cockpit and with the owner's own agents.
const WHATSAPP_APP_TOOL_PREFIXES = "goals_,calendar_,grocery_,finance_,people_,publisher_,apps_,usage_,app_api_,character_context";
/** The name Mana's apps server has in a chat. A permission rule that names the server covers all its tools. */
const APPS_SERVER = "mana-apps";
/** The cockpit as its own processes reach it. */
export const COCKPIT_LOOPBACK = `http://127.0.0.1:${process.env.MANA_DASHBOARD_PORT || process.env.PORT || 7317}`;
const MANA_MCP_JS = process.env.MANA_MCP_SERVER_JS || path.join(PATHS.code, "mcp/src/server.js");

/** Who a chat is for. login: who Mana's app tools act as. */
export interface ChatOperator {
  isOwner: boolean;
  login?: string;
}

/** Whether the caller said the chat is the owner's. Only `isOwner: true` says so: a missing operator, a missing field
 * and every other value are somebody else. */
export const isOwnerOperator = (operator: unknown): boolean =>
  typeof operator === "object" && operator !== null && (operator as { isOwner?: unknown }).isOwner === true;

const loginOf = (operator: unknown): string => {
  const login = typeof operator === "object" && operator !== null ? (operator as { login?: unknown }).login : undefined;
  return typeof login === "string" ? login.trim() : "";
};

/** The Claude CLI takes @word at the start of a word for a file to attach. A word joiner in front keeps it a word, and it
 *  reads the same. */
export const noFileMentions = (text: string): string => text.replace(/(^|[^\p{L}\p{N}_\u2060])@(?=\S)/gu, "$1\u2060@");

/** A turn's text as the chat's process gets it. In a chat that isn't the owner's no @path in it names a file: whoever
 * wrote the words, the CLI would attach that file whatever tools the chat has. */
export const chatTurnText = (operator: unknown, text: string): string => (isOwnerOperator(operator) ? text : noFileMentions(text));

/** A lean chat's extras. */
export interface LeanStart {
  /** The owner's own WhatsApp chat. askFirst: the folder where deleting, sending and spending wait for his yes
   * (mcp/src/ask-first.js); its turn.json is written before each turn. */
  whatsapp?: { askFirst: string };
  /** A WhatsApp room: one turn in a process of its own, with that chat's tools and none of the owner's. file: what ties
   * them to the chat (mcp/src/room-tools.js). */
  room?: { file: string };
  /** The Claude model in a group chat (group-chat.ts): one answer in a process of its own, with a web search and nothing
   * else, whoever the chat is for. It reads what the GPT model wrote, which isn't the owner's word. */
  group?: true;
}

/** A start whose process gives one answer and ends: a room's, a group chat's. */
export const oneAnswer = (lean: LeanStart | undefined): boolean => !!(lean?.room || lean?.group);

export interface LeanChat extends LeanStart {
  isOwner: boolean;
  login: string;
}

/** The chat's MCP servers, passed inline with --strict-mcp-config so nothing
 * else on the machine loads. A room: its own alone. Owner: memory + apps. Member: apps only, acting
 * as them (the cockpit scopes every call to that login), limited to their
 * tools; their memories still arrive pasted, from their own vault. On
 * WhatsApp both servers ask first, for this session alone. */
export function leanMcpConfig(lean: LeanChat, sessionId: string): string {
  if (lean.room) return JSON.stringify({ mcpServers: { room: { command: process.execPath, args: [MANA_MCP_JS], env: { MANA_MCP_SURFACE: "room", MANA_MCP_ROOM: lean.room.file } } } });
  const owner = lean.isOwner === true;
  // The apps server takes a missing login for the owner, so somebody else without one gets no server at all.
  if (!owner && !lean.login.trim()) return JSON.stringify({ mcpServers: {} });
  // Asking first is for the owner's WhatsApp chat alone, and so is its wider set of app tools.
  const whatsapp = owner ? lean.whatsapp : undefined;
  const base = {
    MANA_VAULT_ROOT: VAULT_ROOT, MANA_COCKPIT_URL: COCKPIT_LOOPBACK, MANA_MCP_CLIENT_NAME: "mana-chat",
    ...(whatsapp ? { MANA_MCP_ASK_FIRST: whatsapp.askFirst, MANA_MCP_ASK_FIRST_SESSION: sessionId } : {}),
  };
  const servers: Record<string, unknown> = {};
  if (owner) servers.mana = { command: process.execPath, args: [MANA_MCP_JS], env: base };
  servers[APPS_SERVER] = {
    command: process.execPath,
    args: [MANA_MCP_JS],
    env: {
      ...base, MANA_MCP_SURFACE: "cockpit",
      ...(owner ? {} : { MANA_ACT_AS_LOGIN: lean.login.trim(), MANA_MCP_TOOL_PREFIXES: MEMBER_APP_TOOL_PREFIXES }),
      ...(whatsapp ? { MANA_MCP_TOOL_PREFIXES: WHATSAPP_APP_TOOL_PREFIXES } : {}),
    },
  };
  return JSON.stringify({ mcpServers: servers });
}

/** What decides a chat process's start. */
export interface ChatStartOptions {
  /** Who the chat is for. Every caller says it; what isn't the owner's starts with nothing of the machine. */
  operator: ChatOperator;
  /** True when Claude already has the session (--resume); false when this start creates it (--session-id). */
  resumeSession: boolean;
  systemPrompt: string;
  model?: string;
  /** The CLI's --effort; unset is its default. Mana, the companion, passes Settings › Mana effort. */
  effort?: string;
  /** The owner's chats that aren't lean pass it to --allowedTools. Their permissions are skipped, so it limits nothing. */
  allowedTools: string;
  /** The folder the process starts in. The owner's chats get it for their file tools as well. */
  vaultRoot: string;
  persona: PersonaKey;
  /** Lean chat: Mana's MCP tools looked up on demand (mentor.ts, "Lean chat"). */
  lean?: LeanStart;
}

/** The arguments `claude` is started with for the session `key`, and the environment it gets on top of the cockpit's own. */
export function chatStart(key: string, opts: ChatStartOptions): { args: string[]; env: Record<string, string> } {
  const owner = isOwnerOperator(opts.operator);
  const login = loginOf(opts.operator);
  const sessionArgs = opts.resumeSession
    ? ["--resume", key]
    : ["--session-id", key];
  // No final prompt arg — turns arrive over stdin as stream-json. The system
  // prompt is set once here; per-turn live state rides in each user message.
  const head = [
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
  ];
  // CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC skips the autoupdater/telemetry round-trips on boot.
  const plain = { FORCE_COLOR: "0", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };

  if (opts.lean?.group) {
    return {
      args: [
        ...head,
        "--tools", LEAN_TOOLS_ROOM, "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence",
        "--permission-mode", "dontAsk", "--allowedTools", LEAN_TOOLS_ROOM, "--max-budget-usd", "2.00",
      ],
      env: { ...plain, CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1" },
    };
  }

  // Somebody else's chat, whatever its persona and however old its thread: the rule at the top. A room has its own
  // start below, whoever the caller names.
  if (!owner && !opts.lean?.room) {
    return {
      args: [
        ...head,
        "--tools", MEMBER_TOOLS, "--strict-mcp-config", "--mcp-config", leanMcpConfig({ isOwner: false, login }, key), "--setting-sources", "", "--disable-slash-commands",
        "--permission-mode", "dontAsk", "--allowedTools", login ? `${MEMBER_TOOLS},mcp__${APPS_SERVER}` : MEMBER_TOOLS,
        "--max-budget-usd", "5.00", // per warm session (many turns), not per turn
      ],
      // No CLAUDE.md, Mana's tools loaded when searched for, and no file attached for an @path.
      env: { ...plain, CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", ENABLE_TOOL_SEARCH: "true", CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1" },
    };
  }

  // The owner's chats and a room.
  const lean: LeanChat | undefined = opts.lean ? { ...opts.lean, isOwner: owner, login } : undefined;
  const args = [
    ...head,
    ...(opts.persona === "companion"
      // Mana, the companion: no tools, no MCP servers, and no settings, hooks,
      // plugins or CLAUDE.md (the vault's is the workshop's instructions).
      ? ["--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands"]
      : lean
      // Lean chat: a few built-ins, Mana's MCP servers and nothing else on
      // the machine (no settings, plugins or CLAUDE.md; env below).
      ? ["--tools", lean.room ? LEAN_TOOLS_ROOM : lean.whatsapp ? LEAN_TOOLS_WHATSAPP : LEAN_TOOLS_OWNER, "--strict-mcp-config", "--mcp-config", leanMcpConfig(lean, key), "--setting-sources", "", "--disable-slash-commands", ...(lean.room ? ["--no-session-persistence"] : lean.whatsapp ? [] : ["--add-dir", opts.vaultRoot]), "--dangerously-skip-permissions"]
      // His other chats (a thread older than lean, /goals, /grocery, a question by voice): Claude Code as it is on his
      // machine, with its own connections and settings and every built-in tool but Agent.
      : ["--allowedTools", opts.allowedTools, "--disable-slash-commands", "--disallowedTools", "Agent", "--add-dir", opts.vaultRoot, "--dangerously-skip-permissions"]),
    "--max-budget-usd", lean?.room ? "1.00" : "5.00", // per warm session (many turns), not per turn; a room's is one turn
  ];
  const env: Record<string, string> = {
    ...plain,
    // Lean chat: skip every CLAUDE.md, and load MCP tools only when searched for (a room has few enough to load at once).
    ...(lean ? { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", ENABLE_TOOL_SEARCH: lean.room ? "false" : "true" } : {}),
    // The CLI attaches the file a message names as @path, whatever --tools says. Not one somebody else's message names.
    ...(lean?.whatsapp || lean?.room ? { CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1" } : {}),
  };
  return { args, env };
}
