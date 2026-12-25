// What Mana tells the owner in Telegram about WhatsApp (README "Telegram"), all in one place. Telegram reads like the
// chat: who and which chat in bold, then their words, and a button for anything to open. Nothing technical: no
// sender ids, no arrows, no steps or stack traces, no raw links (the buttons carry them). It speaks only when the owner
// is needed or asked for it: issues a triage filed, what Mana found out about them, a draft waiting for him, a send failure, or something that stopped working.
//
// Every builder returns a message, { html, buttons }, that lib/telegram.mjs sends: html in Telegram's HTML parse mode
// with every text escaped (esc), buttons rows of { text, url }. test/telegram-messages.test.mjs has each shape.
import { esc } from "./telegram.mjs";
import { TIME_ZONE } from "./approvals.mjs";
import { chatLink, noteLink } from "./actions.mjs";

/** The most text a message shows: Telegram's 4096 characters, with room for the names and lines around it. */
export const ROOM = 3800;
/** The issues one triage's message shows; the rest are counted, and the chat in Mana has them. */
export const MAX_ISSUES = 10;

const bold = (s) => `<b>${esc(s)}</b>`;
const button = (text, url) => ({ text, url });

/** text trimmed and cut to max characters, "…" where it was cut. → { text, cut } */
export function cutText(s, max) {
  const t = String(s ?? "").trim();
  if (t.length <= max) return { text: t, cut: false };
  return { text: `${t.slice(0, Math.max(0, max - 1)).trimEnd()}…`, cut: true };
}

/** "Maya · Quote portal": who, then the chat; the chat alone when nobody is named, or when it's theirs. */
export function whoIn(who, chat) {
  const w = String(who ?? "").trim();
  return w && w !== String(chat ?? "").trim() ? `${w} · ${chat}` : String(chat ?? "");
}

/** "21:04" on the owner's clock. */
export const hhmm = (t, timeZone = TIME_ZONE) =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t));

/** The WhatsApp page's Dashboard in Mana: Restart, linking WhatsApp again, the failed sends. */
export const dashboardLink = (cockpitUrl) => `${cockpitUrl}/#/app/whatsapp?view=dashboard`;
/** The owner's week in Mana, where a week task lands. */
export const weekLink = (cockpitUrl) => `${cockpitUrl}/#/app/goals`;

// --- Plain reasons ------------------------------------------------------------------------------------------
// The watcher's reasons are for its log. The owner gets what went wrong in words he reads at a glance.

const firstLine = (s) => String(s ?? "").trim().split(/\r?\n/)[0].replace(/^error:\s*/i, "").trim();

/** A reason as a short clause: one line, at most max characters, no full stop (the message adds one). */
export function plainShort(s, max = 120) {
  let t = firstLine(s).replace(/\s+/g, " ").replace(/[.\s]+$/, "");
  if (t.length > max) t = `${t.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
  return t;
}

const SEND_REASONS = [
  [/WhatsApp Web is not linked/i, "WhatsApp isn't linked"],
  [/another chat is open/i, "another chat was open in WhatsApp"],
  [/the chat kept closing/i, "WhatsApp kept closing the chat"],
  [/not seen as sent/i, "it didn't show up as sent, so check the chat"],
  [/composer text differs|couldn't type into the chat|no send button/i, "the text couldn't be typed into the chat"],
  [/restarted before this was confirmed sent/i, "the watcher restarted while sending it, so check the chat"],
  [/stopped before sending/i, "the watcher stopped before sending it"],
  [/isn't in groups\.json any more/i, "Mana doesn't watch that chat any more"],
  [/WhatsApp id changed/i, "the chat changed since this was written"],
  [/^chat not found/i, "WhatsApp didn't find the chat"],
  [/two chats are called/i, "two chats in WhatsApp have that name"],
  [/isn't the one in groups\.json|couldn't confirm/i, "Mana couldn't be sure it was the right chat"],
  [/isn't confirmed as the owner's/i, "the chat isn't confirmed as yours any more"],
  [/the chat didn't open/i, "the chat didn't open"],
  [/fixture mode/i, "this run has no WhatsApp"],
];

/** Why a WhatsApp send failed (lib/reply.mjs, lib/open.mjs, lib/drafts.mjs), in plain words. */
export function plainSendError(error) {
  const e = firstLine(error);
  for (const [re, words] of SEND_REASONS) if (re.test(e)) return words;
  if (/^error:/i.test(String(error ?? "").trim())) return "something went wrong while sending";
  return plainShort(e) || "it didn't go out";
}

const TIMEOUT = /timed? ?out|timeout|took longer|aborted/i;
const NETWORK = /ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN|ETIMEDOUT|fetch failed|socket hang up/i;

/** What's wrong with a sheet (lib/sheets.mjs, lib/sheet-live.mjs), in a sentence, and what the owner can do about it. Google's
 *  own words are for the log. name: the sheet's; email: who it's shared with, left out where others read it too; retries:
 *  whether Mana tries again by itself. */
export function sheetSays(error, { name = error?.sheet ?? "", email = "", retries = false } = {}) {
  const e = firstLine(error?.message ?? error);
  const it = name ? `"${name}"` : "the sheet";
  const again = retries ? " Mana will try again by itself." : "";
  if (error?.readOnly || (/HTTP 403\b|PERMISSION_DENIED|does not have permission/i.test(e) && /^sheets POST\b/i.test(e))) return SHEET_GONE.readonly(it, email);
  if (error?.noTab) return SHEET_GONE.tab(it);
  if (error?.name === "SheetError") return `${e}${error.unsure || error.again || error.stale ? again : ""}`;
  if (/protected (cell|range|sheet)/i.test(e)) return `Part of ${it} is protected, so Mana can't write there.${email ? ` Let ${email} edit it.` : ""}`;
  if (/Google key/i.test(e)) return "Mana can't open Google Sheets: its Google key is missing or can't be read.";
  if (/google token/i.test(e)) return `Google didn't let Mana sign in.${again}`;
  if (/HTTP 40[34]\b|PERMISSION_DENIED|does not have permission|not found/i.test(e)) return SHEET_GONE.lost(it, email);
  if (/HTTP 5\d\d\b|HTTP 429\b|quota/i.test(e) || TIMEOUT.test(e) || NETWORK.test(e)) return `Google Sheets isn't answering right now.${again}`;
  return `Mana couldn't use ${it}.${again}`;
}
const SHEET_GONE = {
  lost: (it, email) => `Mana can't open ${it} any more.${email ? ` Share it again with ${email}.` : ""}`,
  readonly: (it, email) => `Mana can only read ${it}, so it can't write in it.${email ? ` Let ${email} edit it.` : ""}`,
  tab: (it) => `${it[0].toUpperCase()}${it.slice(1)} has no tab for problems any more. Bring the tab back, or add one with the same columns.`,
};

/** A sheet problems were filed in can't take them any more. kind: "lost" (deleted, or not shared), "readonly", "tab". */
export function sheetGoneText({ kind, name, email }) {
  return `${SHEET_GONE[kind](name ? `"${name}"` : "a sheet", email)} Until then Mana keeps what people report itself.`;
}
export function sheetGoneMessage({ link = "", cockpitUrl = "", ...o }) {
  return { html: esc(sheetGoneText(o)), buttons: [[...(link ? [button("Sheet", link)] : []), button("Open in Mana", dashboardLink(cockpitUrl))]] };
}

/** Why Claude couldn't go through a chat's new messages (lib/claude.mjs; step "answer": its answer didn't read). */
export function plainClaudeError(error, step = "claude") {
  if (step === "answer") return "Claude's answer couldn't be read";
  const e = firstLine(error);
  if (/took longer than|timed? ?out/i.test(e)) return "Claude took too long";
  if (/cap before answering/i.test(e)) return "it would have cost more than its cap";
  if (/couldn't start claude/i.test(e)) return "Claude didn't start";
  if (/out of turns/i.test(e)) return "Claude ran out of turns";
  if (/without an answer|was stopped/i.test(e)) return "Claude stopped without an answer";
  const said = plainShort(e.replace(/^claude failed:\s*/i, ""), 100);
  return said ? `Claude said: ${said}` : "Claude failed";
}

/** Why a week task or a note wasn't made (lib/actions.mjs through lib/cockpit.mjs), in plain words. */
export function plainActionError(error) {
  const e = firstLine(error);
  if (/no way to the cockpit|cockpit said 5\d\d|ECONNREFUSED|fetch failed/i.test(e) || TIMEOUT.test(e)) return "Mana didn't answer";
  return plainShort(e.replace(/^the cockpit said \d+:?\s*/i, "")) || "Mana refused it";
}

// --- Messages -----------------------------------------------------------------------------------------------

const words = (s, max) => cutText(String(s ?? "").replace(/\s+/g, " "), max).text;
const numbered = (it) => it.no != null && it.no !== "";

// One issue's block, its problem cut to room characters.
function issueLines(it, chat, room) {
  // Which project it's for, where the chat doesn't say it.
  const app = it.app?.name && it.app.name !== chat ? `, for ${it.app.name}` : "";
  const more = !it.updated ? "" : it.closes ? `, says ${numbered(it) ? `#${it.no}` : "it"} is done` : numbered(it) ? `, more on #${it.no}` : ", more on an issue";
  const lines = [];
  if (it.known) lines.push(`Already answered in #${it.no ?? "?"}: ${words(it.answer, 300) || "it's finished"}`);
  if (it.again != null) lines.push(`Came up before in #${it.again}.`);
  if (it.closes && it.updated && !it.already) lines.push(it.proposes ? `Set it to "${it.proposes}"? Its status hasn't changed.` : "Its status hasn't changed.");
  if (it.asked) lines.push(`Not filed. Which project is it${it.project ? `, ${it.project}` : ""}?`);
  if (it.task?.added) lines.push(`+ Task: ${words(it.task.title || it.todo, 200)}`);
  if (it.task?.error) lines.push(`Couldn't add the task: ${plainActionError(it.task.error)}.`);
  if (it.note?.added || it.note?.appended) lines.push(`+ Note: ${words(it.plan?.title || String(it.note.name ?? "").replace(/\.md$/i, ""), 200)}`);
  if (it.note?.error) lines.push(`Couldn't write the note: ${plainActionError(it.note.error)}.`);
  return [`${bold(whoIn(it.who, chat))}${esc(app + more)}: ${esc(words(it.problem, room) || (it.updated && room ? "the same again" : ""))}`, ...lines.map(esc)].join("\n");
}

// The plain length of an issue's block without its problem: what its room is shared after.
const issueFrame = (it, chat) => issueLines({ ...it, problem: "" }, chat, 0).replace(/<[^>]*>/g, "").length;

/** One message per triage, one block per issue, as the chat would say it: a new issue "*Maya · Ops chat*, for Quote
 *  portal: <the problem in Claude's words>", one that goes on "…, more on #14: …", then what else there is to know: that
 *  it's already answered, that someone says it's done and the status it could get, which project it is when Mana isn't
 *  sure, a week task or a note Mana made for it ("+ Task: …", "+ Note: …"). Buttons, a row per issue: its row in the sheet,
 *  the week, the note; with more than one issue each says which (#14). issues: the triage's (lib/pipeline.mjs), each with
 *  the url of its row. */
export function issuesMessage(issues, { chat, cockpitUrl = "" } = {}) {
  const all = Array.isArray(issues) ? issues : [];
  const shown = all.slice(0, MAX_ISSUES);
  const rest = all.length - shown.length;
  const tail = rest ? `${rest} more in Mana.` : "";
  const frames = shown.reduce((n, it) => n + issueFrame(it, chat) + 2, tail.length);
  const room = Math.min(1000, Math.max(60, Math.floor((ROOM - frames) / Math.max(1, shown.length))));
  const blocks = shown.map((it) => issueLines(it, chat, room));
  const rows = shown.map((it, i) => {
    const tag = all.length > 1 ? (numbered(it) ? ` #${it.no}` : ` ${i + 1}`) : "";
    return [
      it.sheet && it.url ? button(`Sheet${tag}`, it.url) : null,
      it.task?.added ? button(`Task${tag}`, weekLink(cockpitUrl)) : null,
      it.note?.added || it.note?.appended ? button(`Note${tag}`, noteLink(cockpitUrl, it.note.name)) : null,
    ].filter(Boolean);
  });
  if (rest || shown.some((it) => it.asked)) rows.push([button("Open in Mana", chatLink(cockpitUrl, chat))]);
  return { html: [...blocks, ...(tail ? [esc(tail)] : [])].join("\n\n"), buttons: rows.filter((r) => r.length) };
}

/** What Mana found out about what was reported (lib/looks.mjs), and a reply the owner can copy. Nothing of it has been sent
 *  to anyone. who: who reported it. */
export function lookMessage({ chat, project, who = [], text, reply = "", cockpitUrl = "" }) {
  const said = cutText(text, reply ? 2200 : ROOM - 200).text;
  return {
    html: [`${bold(project)}: ${esc(said)}`, reply ? `${bold(`A reply for ${who.length === 1 ? who[0] : chat}`)}\n${esc(cutText(reply, 1200).text)}` : ""].filter(Boolean).join("\n\n"),
    buttons: [[button("Open in Mana", chatLink(cockpitUrl, chat))]],
  };
}

/** A draft waiting for the owner. ManaMeet is where he reads and decides it. */
export function draftMessage(d) {
  return { html: `Draft ready to review in ${bold(d.chat)}.`, buttons: [] };
}

/** Someone Mana's own account doesn't talk with yet (lib/gate.mjs): who, what they want in Claude's words, and that Mana
 *  waits. kind: "contact" or "group"; known: what the owner calls them; hello: Mana told them it passes the message on;
 *  suggested: a reply is ready. */
export function gateMessage({ chat, kind, wants = "", known = "", addedBy = "", hello = false, suggested = false }) {
  if (kind === "group") {
    const called = wants || suggested ? ` Someone there called it${wants ? `: ${esc(wants.replace(/[.\s]+$/, ""))}` : ""}.${suggested ? " A reply is ready." : ""}` : "";
    return { html: `${addedBy ? `${esc(addedBy)} added Mana` : "Mana was added"} to the group ${bold(chat)}.${called} It stays silent there until you let it in.`, buttons: [] };
  }
  const who = known && known !== chat ? `${bold(known)} (${esc(chat)})` : bold(chat);
  const next = hello ? "Mana said it passes the message on." : suggested ? "A reply is ready. Nothing goes out until you decide." : "Mana hasn't answered.";
  return { html: `${who} wrote to Mana${wants ? `: ${esc(wants.replace(/[.\s]+$/, ""))}` : ""}. ${next}`, buttons: [] };
}

/** What became of a draft, as the last line of its message: "✓ Sent 21:04", "Skipped", "Not sent: <why>". */
export function outcomeLine(d, timeZone = TIME_ZONE) {
  switch (d?.status) {
    case "approved": return "Sending…";
    case "sent": return `✓ Sent ${hhmm(d.sentAt || Date.now(), timeZone)}`;
    case "rejected": return d.by === "auto:answered" ? "Not needed: you answered yourself" : "Skipped";
    case "expired": return "Not sent: it expired";
    case "failed": return `Not sent: ${plainSendError(d.error)}`;
    default: return "";
  }
}

/** Update an alert or report a failed send without exposing its message text. */
export function outcomeMessage(d, { timeZone = TIME_ZONE } = {}) {
  const line = outcomeLine(d, timeZone);
  return { html: `${bold(d.chat)}${line ? `: ${esc(line)}` : ""}`, buttons: [] };
}

/** A voice note's text that was to go back into its chat on its own and didn't (lib/voice.mjs postBacker), as one
 *  sentence: Telegram's message and Mana's Notifications (lib/notices.mjs) both say it. kind: "transcript" or
 *  "summary"; error: the note's voice.reply.error. */
export function postBackFailedText({ chat, kind, error }) {
  const why = /no summary/i.test(String(error ?? "")) ? "Claude made no summary" : /^Mana's own WhatsApp (?:isn't running|didn't get)/.test(String(error ?? "")) ? String(error) : "Mana couldn't queue it";
  return `Couldn't post the voice note's ${kind === "summary" ? "summary" : "transcript"} back to ${chat}: ${why}.`;
}

export function postBackFailedMessage({ chat, kind, error, cockpitUrl = "" }) {
  return { html: esc(postBackFailedText({ chat, kind, error })), buttons: [[button("Open in Mana", chatLink(cockpitUrl, chat))]] };
}

/** Listening stopped and stayed off (lib/listen.mjs): no chat is read until it's back. since: when it stopped. */
export const stoppedReadingText = ({ since, timeZone = TIME_ZONE }) => `WhatsApp stopped reading at ${hhmm(since, timeZone)}. Restart it in Mana.`;

export function stoppedReadingMessage({ since, cockpitUrl = "", timeZone = TIME_ZONE }) {
  return { html: esc(stoppedReadingText({ since, timeZone })), buttons: [[button("Open in Mana", dashboardLink(cockpitUrl))]] };
}

/** Listening is back after a stop the owner was told about. off: how long it was off, "13 min". */
export function readingAgainMessage({ off }) {
  return { html: esc(`WhatsApp is reading again after ${off} off.`), buttons: [] };
}

/** WhatsApp Web got logged out on the Pro: nothing is read until the owner links it again. at: when. */
export const loggedOutText = ({ at, timeZone = TIME_ZONE }) =>
  `WhatsApp got logged out at ${hhmm(at, timeZone)}, so no chat is read. Scan the code in Mana to link it again.`;

export function loggedOutMessage({ at, cockpitUrl = "", timeZone = TIME_ZONE }) {
  return { html: esc(loggedOutText({ at, timeZone })), buttons: [[button("Open in Mana", dashboardLink(cockpitUrl))]] };
}

/** What stands in a chat's way while its new messages can't be sorted or filed, in sentences: for the chat's header. */
export const triageSays = (step, error, o) => (step === "sheet" ? sheetSays(error, o) : `${plainClaudeError(error, step)}. Mana will try again by itself.`);

/** A chat's triage failed again and again (lib/pipeline.mjs): the sheet, or Claude. Its messages wait. says: triageSays. */
export function triageFailedText({ chat, step, says }) {
  return step === "sheet" ? `What came in on ${chat} isn't filed yet. ${says}` : `Couldn't go through the new messages in ${chat}. ${says}`;
}

export function triageFailedMessage({ chat, step, says, cockpitUrl = "" }) {
  return { html: esc(triageFailedText({ chat, step, says })), buttons: [[button("Open in Mana", chatLink(cockpitUrl, chat))]] };
}
