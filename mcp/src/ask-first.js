// Ask first: a chat that reaches the owner away from the cockpit (his own WhatsApp chat) does harmless things in Mana at
// once, but deleting, sending to someone and spending wait for his yes. The chat's prompt says so too. This file is what
// holds it, because one misread message is enough to talk a model past its prompt.
//
// On with MANA_MCP_ASK_FIRST=<folder>, which the cockpit sets for that chat's two servers. Without it nothing here runs.
// A risky call isn't carried out: it's held, and the answer says to ask him. It goes through only when the very same call
// was held in an earlier turn, at most MAX_TURNS ago, and he had read that turn's answer when he wrote this message. So
// something he wrote always sits between the question and the act. Going through uses the hold up.
//
// In the folder:
//   turn.json          { turn, session, read }: written by the cockpit before each turn (dashboard/src/lib/
//                      whatsapp-assistant.ts). read: the turns whose answer he had read when he wrote. One that failed,
//                      that said nothing, or whose answer came after he wrote isn't among them. session: a server lets a
//                      call through only in a turn of its own (MANA_MCP_ASK_FIRST_SESSION), so a call left over from a
//                      stopped session can't run in the turn that came after it.
//   held-<hash>.json   one held call, { tool, turn, at }: written here. Each call has its own file, so the two servers
//                      never write the same one.
// All of it is read again on every call, because a server lives across turns. When something can't be read or written, the
// call is held and doesn't run.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { OWNER } from "./owner.js";

/** How many turns ago he may have been asked, at most. */
export const MAX_TURNS = 3;

// ── what asks first ──────────────────────────────────────────────────────

const always = (why) => () => why;

/**
 * The tools that ask first, each with a rule: the call's arguments → why it waits, in words that go into the answer, or
 * nothing when this call is harmless. A test fails when a tool that deletes (destructiveHint) or reaches outside Mana
 * (openWorldHint) is neither here nor in HARMLESS.
 */
export const RISKY = {
  forget_memory: always("it takes a memory away"),
  // With section and no text, that part of the note goes.
  save_memory: (a) => a.section != null && !String(a.text ?? "").trim() && "it removes a part of a note",
  // Without his words it only queues, and he approves it in the cockpit. From Mana's own account unless account names his.
  whatsapp_draft: (a) => !!String(a.authorization ?? "").trim() && (a.account && a.account !== "mana" ? "it sends a message in his name" : "it sends a WhatsApp message to someone"),
  goals_delete_commitment: always("it deletes a task"),
  goals_edit: (a) => a.status === "archived" && "it takes a goal off his board",
  // A block of time for himself reaches nobody.
  calendar_schedule: (a) => a.guests?.length > 0 && "it emails an invitation to every guest",
  calendar_move: always("it changes an event, and its guests are told"),
  calendar_cancel: always("it cancels an event, and its guests are told"),
  calendar_answer_invite: always("the organiser is told his answer"),
  grocery_remove: always("it deletes an item"),
  apps_remove: always("it deletes an app from his directory"),
  finance_remove_transaction: always("it deletes a transaction"),
  publisher_generate_image: always("it spends on making an image"),
  character_consolidate: always("it rewrites the character's memory"),
  app_click: always("it presses a button on his screen"),
  app_type: (a) => a.submit === true && "it sends what's typed",
  app_api_call: apiRisk,
};

/** Tools that carry one of the two hints and still run at once. */
export const HARMLESS = new Set([
  "calendar_upcoming", // reads his calendars, which are at Google
  "mail_search", "mail_read", "mail_thread", // read his mail, which is there too
]);

// Any write to the cockpit's API, except the two he wants done at once: a new note, and an edit to one. An edit has to
// carry the version the note was read at (baseVersion): the cockpit refuses it when the note has changed since, so it
// can't write over text nobody has read. The path is matched as it's written, so nothing but a note's own file fits.
function apiRisk({ method, path: to, body }) {
  const verb = String(method || "GET").toUpperCase();
  const at = String(to || "");
  if (verb === "GET") return "";
  if (verb === "DELETE") return "it deletes something";
  const create = verb === "POST" && at === "/api/notes/files";
  const edit = verb === "PUT" && /^\/api\/notes\/files\/[^/?#\\]+\.md$/i.test(at);
  if (!create && !edit) return "it changes something in Mana";
  if (!String(body?.content ?? "").trim()) return "it leaves the note empty";
  if (edit && !String(body.baseVersion ?? "").trim()) return "it writes over the note without checking it's still the one you read (with baseVersion, the version from your GET, an edit runs at once)";
  return "";
}

/** Why a call asks first, or null when it runs at once. A tool in neither list runs only when it says itself that it
 *  neither deletes nor reaches outside. */
export function riskOf(tool, args) {
  if (Object.hasOwn(RISKY, tool.name)) return RISKY[tool.name](args) || null;
  if (HARMLESS.has(tool.name)) return null;
  const hints = tool.annotations || {};
  if (hints.openWorldHint !== false) return "it reaches outside Mana";
  if (hints.readOnlyHint !== true && hints.destructiveHint !== false) return "it may delete something";
  return null;
}

// ── the same call ────────────────────────────────────────────────────────

const sorted = (v) => {
  if (Array.isArray(v)) return v.map(sorted);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
};

/** What makes two calls the same: the tool and its arguments, in any key order. Left out are the two that say he agreed,
 *  authorization (his words) and confirmed: they change between the question and his yes, and the act doesn't. */
export function callKey(name, args) {
  const { authorization: _words, confirmed: _yes, ...act } = args || {};
  return createHash("sha256").update(JSON.stringify([name, sorted(act)])).digest("hex").slice(0, 40);
}

// ── the folder ───────────────────────────────────────────────────────────

const isTurn = (n) => Number.isSafeInteger(n) && n >= 1;

function readTurn(folder, session) {
  if (!folder) throw new Error("no folder to keep the question in");
  const now = JSON.parse(readFileSync(path.join(folder, "turn.json"), "utf8"));
  if (!isTurn(now?.turn) || !Array.isArray(now.read)) throw new Error("the turn isn't known");
  if (String(now.session ?? "") !== session) throw new Error("that conversation has ended");
  return { turn: now.turn, read: now.read };
}

function readHold(file) {
  let held;
  try { held = JSON.parse(readFileSync(file, "utf8")); } catch { return 0; }
  return isTurn(held?.turn) ? held.turn : 0;
}

const besides = (file) => `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;

// Written whole and swapped in, for his user alone.
function writeHold(file, hold) {
  const tmp = besides(file);
  try {
    writeFileSync(tmp, JSON.stringify(hold), { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

// Uses up the hold that was read, once whoever asks: renaming a file away has one winner. Deleting it doesn't: on macOS
// two processes can both delete one file and both be told it worked. What was taken is read again, since the file may
// have become a newer hold in between.
function useUp(file, turn) {
  const mine = besides(file);
  try { renameSync(file, mine); } catch { return false; }
  const taken = readHold(mine);
  rmSync(mine, { force: true });
  return taken === turn;
}

// Holds nobody can use any more: too many turns ago, or from a count that has started again.
function sweep(folder, turn) {
  try {
    for (const name of readdirSync(folder)) {
      if (!/^held-[a-f0-9]+\.json$/.test(name)) continue;
      const at = readHold(path.join(folder, name));
      if (at > turn || turn - at > MAX_TURNS) rmSync(path.join(folder, name), { force: true });
    }
  } catch { /* they're ignored wherever they're read, so they may stay */ }
}

// ── the gate ─────────────────────────────────────────────────────────────

/**
 * The gate for one server's calls: (tool, args) → { run: args } to carry the call out, or { held: words } to answer with
 * those words instead. null when MANA_MCP_ASK_FIRST isn't set. Everything here is synchronous, so two calls sent at once
 * can't both use one hold.
 */
export function askFirst(env = process.env) {
  if (env.MANA_MCP_ASK_FIRST === undefined) return null;
  const given = env.MANA_MCP_ASK_FIRST.trim();
  const folder = path.isAbsolute(given) ? given : "";
  const session = String(env.MANA_MCP_ASK_FIRST_SESSION ?? "").trim();
  const him = OWNER.firstName;
  return (tool, args) => {
    const why = riskOf(tool, args);
    if (!why) return { run: args };
    try {
      const { turn, read } = readTurn(folder, session);
      const file = path.join(folder, `held-${callKey(tool.name, args)}.json`);
      const held = readHold(file);
      if (held && held < turn && turn - held <= MAX_TURNS && read.includes(held) && useUp(file, held)) {
        // The tool's own "did he say yes" is answered by the hold, so it doesn't ask him a second time.
        return { run: tool.inputSchema?.properties?.confirmed ? { ...args, confirmed: true } : args };
      }
      if (held === turn) return { held: `Still not done: ${him} hasn't answered yet, and calling it again before he writes changes nothing. Ask him, and leave it there.` };
      writeHold(file, { tool: tool.name, turn, at: Date.now() });
      sweep(folder, turn);
      return { held: `Not done yet: ${why}, so it needs ${him}'s yes first. Ask him now, in one line that names exactly what will happen. If his next message says yes to that, call ${tool.name} again with the same arguments and it runs. If he says anything else, leave it.` };
    } catch (error) {
      return { held: `Not done, and it can't be done from this chat right now: ${why}, so it needs ${him}'s yes first, and Mana can't keep track of the question (${error instanceof Error ? error.message : error}). Tell him plainly that it isn't done and that he can do it in the cockpit. Don't ask him for a yes.` };
    }
  };
}
