// What went wrong, as cards in Mana's Notifications (README "Notifications"): a send that failed, a voice note's text
// that didn't go back into its chat, a chat whose triage keeps failing (its sheet, or Claude), an @mana or a question
// a chat's Replies couldn't answer, a sheet that can't take problems any more, and WhatsApp that stopped reading or got logged out. One plain sentence each, the
// one Telegram says where Telegram hears of it too, and the chat the card's button opens (none: the WhatsApp page's
// Dashboard). The chat on the WhatsApp page shows none of these: it shows what's in WhatsApp.
//
// The cockpit keeps one card per key, ever (dashboard/src/lib/whatsapp-actions.ts, POST /api/whatsapp/actions/notify),
// so a key names one failure: a retry, or the same failure told twice, adds nothing. clear(prefix) takes away the live
// cards whose key starts with it, once what they said is over (WhatsApp reads again, the chat's triage went through).
import { createHash } from "node:crypto";
import { cutText, loggedOutText, plainClaudeError, plainSendError, postBackFailedText, stoppedReadingText, triageFailedText, sheetGoneText } from "./telegram-messages.mjs";
import { turns } from "./turns.mjs";

/** How long to wait before asking the cockpit again, when it didn't answer or answered with a 5xx: it restarts in
 *  seconds, and after a reboot it can come up a minute or two after the watcher. */
export const NOTICE_WAIT_MS = [1000, 5000, 30_000, 120_000];
/** How much of a failed message the card shows under its sentence. */
export const TEXT_CHARS = 120;

// A short, fixed-length tag for a chat or a message in a key: keys stay short whatever the chat is called, and one
// chat's prefix can't be the start of another's.
const tag = (s) => createHash("sha256").update(String(s)).digest("hex").slice(0, 12);

export const STOPPED = "stopped:";
export const LOGGED_OUT = "logged-out:";
/** The prefix of a chat's triage cards: cleared when its triage goes through. */
export const triageKey = (chat) => `triage:${tag(chat)}:`;

/** A send that failed (lib/send.mjs, lib/drafts.mjs), whoever sent it: why, in plain words, and the start of its text. */
export function sendFailedNotice(d) {
  const text = cutText(String(d.text ?? "").replace(/\s+/g, " "), TEXT_CHARS).text;
  return { key: `send:${d.id}`, title: `Couldn't send to ${d.chat}: ${plainSendError(d.error)}.`, ...(text ? { body: `“${text}”` } : {}), chat: d.chat };
}

/** A voice note's text that was to go back into its chat on its own and didn't (lib/voice.mjs postBacker). note: its
 *  message id. */
export function postBackNotice({ chat, kind, error, note }) {
  return { key: `voice:${tag(`${chat}\n${note}`)}`, title: postBackFailedText({ chat, kind, error }), chat };
}

/** A chat's triage failed again and again (lib/pipeline.mjs), once a streak; at: the failure that told it. */
export function triageNotice({ chat, step, says, at }) {
  return { key: `${triageKey(chat)}${at}`, title: triageFailedText({ chat, step, says }), chat };
}

/** A sheet that problems were filed in can't take them any more (lib/sheet-links.mjs): cleared once it can. */
export const sheetKey = (id) => `sheet-gone:${tag(id)}:`;
export const sheetGoneNotice = ({ id, since, ...o }) => ({ key: `${sheetKey(id)}${since}`, title: sheetGoneText(o) });

/** A chat's Replies gave up on a batch (lib/replies.mjs): kind "mana" (an @mana) or "ask" (a question for the owner), or
 *  the owner's own assistant did ("owner", lib/assistant.mjs); id: the batch's last message; why: plain words. */
export function replyNotice({ chat, kind, id, why }) {
  const what = kind === "mana" ? "answer @mana" : kind === "owner" ? "answer you" : "draft an answer to a question";
  return { key: `reply:${tag(`${chat}\n${id}`)}`, title: `Mana couldn't ${what} in ${chat}: ${why}.`, chat };
}

/** The prefix of the cards about a chat the owner confirmed as his own, by its number: cleared once a read proves it. */
export const unprovenKey = (phone) => `owner:${tag(phone)}:`;

/** Reads of the owner's own chat with Mana can't prove it's his (lib/open.mjs readProven), so nothing there is answered.
 *  since: the first of them. */
export function unprovenNotice({ chat, phone, since }) {
  return {
    key: `${unprovenKey(phone)}${since}`, title: `Mana couldn't check that ${chat} is your own chat, so it isn't answering there.`,
    body: `WhatsApp doesn't show for certain that its number is ${phone}. Save that number as a contact on Mana's phone, then write there again. A WhatsApp Business account can't be checked.`, chat,
  };
}

/** Why Claude's answer for a chat's Replies didn't come, in plain words. */
export const replyWhy = (error) => plainClaudeError(error, /JSON/.test(String(error ?? "")) ? "answer" : "claude");

/** Listening stopped and stayed off (lib/listen.mjs). since: when it stopped. */
export const stoppedNotice = ({ since, timeZone }) => ({ key: `${STOPPED}${since}`, title: stoppedReadingText({ since, timeZone }) });

/** WhatsApp Web got logged out. at: when. */
export const loggedOutNotice = ({ at, timeZone }) => ({ key: `${LOGGED_OUT}${at}`, title: loggedOutText({ at, timeZone }) });

/**
 * → { post(notice), clear(prefix) }, each a promise that never rejects. They go one at a time, in the order they came,
 * so a clear never overtakes the card it clears. cockpit: lib/cockpit.mjs's client, or null with off saying why (no
 * WA_COCKPIT_SECRET, dev's copy): then a post only goes to the log, with its sentence, never its body.
 */
export function noticeBoard({ cockpit, off = "", log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), stopping = () => false }) {
  const inTurn = turns();
  const call = async (what, fn) => {
    for (let i = 0; ; i++) {
      try {
        return await fn();
      } catch (e) {
        if (!e?.retry || i >= NOTICE_WAIT_MS.length || stopping()) {
          log(`error notifications: couldn't ${what}: ${e?.message ?? e}`);
          return null;
        }
        await sleep(NOTICE_WAIT_MS[i]);
      }
    }
  };
  return {
    post(n) {
      if (!cockpit) {
        log(`notifications: off (${off}); the card would say: ${n.title}`);
        return Promise.resolve(null);
      }
      return inTurn(async () => {
        const r = await call(`post ${n.key}`, () => cockpit.notify(n));
        if (r?.added) log(`notifications: posted ${n.key}`);
        return r;
      });
    },
    clear(prefix) {
      if (!cockpit) return Promise.resolve(null);
      return inTurn(async () => {
        const r = await call(`clear ${prefix}`, () => cockpit.clear({ key: prefix }));
        if (r?.cleared) log(`notifications: cleared ${r.cleared} under ${prefix}`);
        return r;
      });
    },
  };
}
