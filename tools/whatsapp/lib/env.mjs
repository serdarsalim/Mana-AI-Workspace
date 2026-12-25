// Settings: ~/.mana/whatsapp/env (KEY=value lines, mode 600); the process environment wins.
// WA_HOME moves the whole folder (tests and dry runs); launchd runs without it.
// Two watchers can run beside each other (docs/decisions/0053): the owner's account, and with WA_ACCOUNT=mana Mana's own,
// in a folder and on a port of its own (~/.mana/whatsapp-mana, 8847). Mana's reads the owner's env file under its own.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findWhisper } from "./voice.mjs";
import { cockpitApi } from "./cockpit.mjs";
import { findClaudeBin } from "../../../mcp/src/ai.js";
import { OWNER } from "../../../mcp/src/owner.js";
import { ME, publicUrl } from "./owner.mjs";

/** Whose WhatsApp this watcher is linked to: "mana" (its own number) or "owner". */
export const ACCOUNT = process.env.WA_ACCOUNT === "mana" ? "mana" : "owner";
export const PORTS = { owner: 8846, mana: 8847 };
const SUFFIX = "-mana";
/** The folder of Mana's account beside the owner's, and the other way round. */
export const manaHome = (ownerHome) => `${ownerHome}${SUFFIX}`;
export const ownerHome = (home) => (home.endsWith(SUFFIX) ? home.slice(0, -SUFFIX.length) : home);

const DEFAULT_HOME = join(homedir(), ".mana", "whatsapp");
export const HOME_DIR = process.env.WA_HOME || (ACCOUNT === "mana" ? manaHome(DEFAULT_HOME) : DEFAULT_HOME);
/** The owner's folder, whichever account this is: its env and claude.json hold for both. */
export const OWNER_HOME = ACCOUNT === "mana" ? ownerHome(HOME_DIR) : HOME_DIR;

export function readEnvFile(file = join(HOME_DIR, "env")) {
  const out = {};
  let text = "";
  try { text = readFileSync(file, "utf8"); } catch { return out; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

// This account's settings: its env file, for Mana's account over the owner's (whose port is the owner's watcher's).
export function accountEnv() {
  if (ACCOUNT !== "mana") return readEnvFile();
  const { WA_PORT: _port, ...shared } = readEnvFile(join(OWNER_HOME, "env"));
  return { ...shared, ...readEnvFile() };
}

const expand = (p) => (typeof p === "string" && p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

// The model voice notes are transcribed with: the repo's tools/whisper/models (gitignored; on the Pro it's
// there, install-whisper.sh fetches it elsewhere). Multilingual, Turkish and English.
export const WHISPER_MODEL = fileURLToPath(new URL("../../whisper/models/ggml-large-v3-turbo-q5_0.bin", import.meta.url));
/** The small model that only tells which language a note is in (lib/voice.mjs). Notes work without it. */
export const WHISPER_DETECT_MODEL = fileURLToPath(new URL("../../whisper/models/ggml-small-q5_1.bin", import.meta.url));

// The claude CLI: /usr/local/bin on the Pro, Homebrew's on the laptop; else the usual install places
// (mcp/src/ai.js finds it), else whatever PATH finds.
export function findClaude() {
  return findClaudeBin({ searchPath: ["/usr/local/bin", "/opt/homebrew/bin"].join(":") });
}

// An empty value counts as unset. A number that doesn't parse falls back to the default and one out of
// range is held to the range: a typo in WA_POLL_SECONDS must not turn a fixture run into a loop with no pause.
export function settings(env = process.env, file = accountEnv()) {
  const pick = (v) => (v == null || String(v).trim() === "" ? undefined : String(v).trim());
  const get = (k, d) => pick(env[k]) ?? pick(file[k]) ?? d;
  const num = (k, d, min, max = Infinity) => {
    const raw = get(k, "");
    const n = Number(raw);
    return raw === "" || !Number.isFinite(n) ? d : Math.min(max, Math.max(min, n));
  };
  const port = Number(get("WA_PORT", ""));
  // The approve links in Telegram point here. Anything that isn't an http(s) address would make dead links.
  const cockpit = get("WA_COCKPIT_URL", "").replace(/\/+$/, "");
  return {
    chrome: expand(get("WA_CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")),
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : PORTS[ACCOUNT],
    // Fixture runs (--no-chrome) only: they have no chat list to listen to, so they read the fixture this
    // often. With WhatsApp Web a chat is read when its row changes (lib/listen.mjs, README "Listening").
    pollMs: num("WA_POLL_SECONDS", 90, 15) * 1000,
    quietMs: num("WA_QUIET_MINUTES", 15, 0) * 60 * 1000,
    claudeBin: expand(get("WA_CLAUDE_BIN", "")) || findClaude(),
    model: get("WA_MODEL", "claude-opus-5-6"),
    capUsd: num("WA_TRIAGE_CAP_USD", 0.6, 0.05),
    // A chat with notes on asks Claude for a plan per issue, a longer answer: its triage may spend up to this instead.
    notesCapUsd: num("WA_NOTES_CAP_USD", 1.2, 0.05),
    mcpConfig: expand(get("WA_MCP_CONFIG", "")),
    googleKey: expand(get("WA_GOOGLE_KEY", join(HOME_DIR, "google-service-account.json"))),
    telegramToken: get("TELEGRAM_BOT_TOKEN", ""),
    telegramChat: get("TELEGRAM_CHAT_ID", ""),
    // Empty: a desktop Chrome user agent with the installed Chrome's version (lib/chrome.mjs).
    userAgent: get("WA_USER_AGENT", ""),
    // Sending (README, "Sending, with the owner's approval"). A second bot just for Approve/Reject buttons: the
    // site chat bot can't have them, its updates go to the website's webhook. Unset: links only.
    approvalBotToken: get("WA_APPROVAL_BOT_TOKEN", ""),
    cockpitUrl: /^https?:\/\/[^\s/]+/i.test(cockpit) ? cockpit : publicUrl() || OWNER.cockpitUrl,
    draftTtlMs: num("WA_DRAFT_TTL_HOURS", 24, 1, 168) * 60 * 60 * 1000,
    // Shared with the cockpit's proxy: with it, the proxy may approve or reject for the signed-in owner
    // without the draft's key, and a transcribe draft may go out without asking. Unset: the key only.
    cockpitSecret: get("WA_COCKPIT_SECRET", ""),
    // Where the watcher asks the cockpit for a week task or a note (lib/actions.mjs), with that secret: an address on
    // this machine only.
    cockpitApi: cockpitApi(get("WA_COCKPIT_API", "")),
    // Voice notes (README, "Voice notes"). WA_VOICE=0 turns transcription off for every chat, whatever
    // groups.json says. The chat needs a display or WhatsApp post-back option on.
    voice: !/^(0|false|off|no)$/i.test(get("WA_VOICE", "1")),
    whisperBin: expand(get("WA_WHISPER_BIN", "")) || findWhisper(),
    whisperModel: expand(get("WA_WHISPER_MODEL", "")) || WHISPER_MODEL,
    whisperDetectModel: expand(get("WA_WHISPER_DETECT_MODEL", "")) || WHISPER_DETECT_MODEL,
    voiceLanguage: get("WA_VOICE_LANGUAGE", "auto"),
    voiceTimeoutMs: num("WA_VOICE_TIMEOUT_MINUTES", 15, 1) * 60 * 1000,
    voiceWaitMs: num("WA_VOICE_WAIT_MINUTES", 20, 1) * 60 * 1000,
    // A chat's Replies (lib/replies.mjs, README "Replies"): what one Claude call for an @mana answer or a draft answer
    // may cost, and what people call the owner in his chats (a group's message naming him may ask him something).
    replyCapUsd: num("WA_REPLY_CAP_USD", 0.25, 0.05),
    myNames: get("WA_MY_NAMES", ME).split(",").map((s) => s.trim()).filter(Boolean),
  };
}
