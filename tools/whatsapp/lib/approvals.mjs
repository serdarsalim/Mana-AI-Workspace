// How the owner says yes or no to a WhatsApp draft (README.md, "Sending, with the owner's approval"): in Mana, on the
// chat's page (its Send and Skip under the draft). Telegram only tells him a draft waits, with a button to that chat
// (lib/telegram-messages.mjs draftMessage), and decides nothing.
//
// What's left here serves drafts asked before that: their Telegram messages carried Send and Skip, which keep
// working until the draft is decided. Door A's were links to the cockpit's approve page (lib/approve-page.mjs),
// which still answers them. Door B's, with WA_APPROVAL_BOT_TOKEN, were the approval bot's own buttons, which
// approvalPoller() long-polls that bot for. The site chat bot (TELEGRAM_BOT_TOKEN) can't be door B: its updates go
// to the website's webhook, so getUpdates answers 409 and no button press would ever reach the watcher. Only a
// press by the owner's own Telegram account (TELEGRAM_CHAT_ID, his private chat with the bot) counts.
// fetch is passed in: test/approvals.test.mjs uses a fake Telegram.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { telegramCall } from "./telegram.mjs";

// The owner's clock, for "Sent 14:05" (lib/owner.mjs): the server's clock may be another zone's.
export { TIME_ZONE } from "./owner.mjs";

// A press of door B's Send or Skip, as older drafts' messages carry them: "a:<id>:<key>" or "r:<id>:<key>".
export function parseCallback(data) {
  const m = /^([ar]):([A-Za-z0-9_-]{8}):([0-9a-f]{32})$/.exec(String(data ?? ""));
  return m ? { decision: m[1] === "a" ? "approve" : "reject", id: m[2], key: m[3] } : null;
}

// ~/.mana/whatsapp/work/approvals.json: the next getUpdates offset, so a restart neither replays old
// presses nor skips new ones.
export function loadOffset(file) {
  try {
    const n = Number(JSON.parse(readFileSync(file, "utf8")).telegramOffset);
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function saveOffset(file, offset) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ telegramOffset: offset }), { mode: 0o600 });
  renameSync(tmp, file);
}

export const WEBHOOK_LINE = "approval bot: it has a webhook, inline buttons can't work; set WA_APPROVAL_BOT_TOKEN to a bot without one";

// Door B's loop, while the watcher runs (never in --once): getUpdates with a 50 s long poll, only
// callback queries. A press from chatId goes to onDecision({ decision, id, key, who }), which answers
// { ok, error }; the outcome pops up on his phone (answerCallbackQuery). A press from anyone else is told
// no and logged. A 409 (a webhook, or another program polling the bot) stops it with one line; it never
// touches the webhook, which another program may rely on. Other errors wait 5 s, doubling to 5 minutes.
export function approvalPoller({ token, chatId, file, onDecision, log = () => {}, fetchFn = fetch, wait }) {
  let stopped = false;
  let controller = null;
  let wake = null;
  let offset = loadOffset(file);
  let failures = 0;
  const pause = wait || ((ms) => new Promise((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r(); }; }));
  const say = (cq, text) => telegramCall({ token, method: "answerCallbackQuery", payload: { callback_query_id: cq.id, text: String(text).slice(0, 190) } }, fetchFn)
    .catch((e) => log(`error approval bot: answerCallbackQuery: ${e.message}`));

  async function press(cq) {
    const user = String(cq?.from?.id ?? "");
    if (!user || user !== String(chatId)) {
      log(`approval refused: telegram user ${user || "unknown"}`);
      return say(cq, "Not for you.");
    }
    const c = parseCallback(cq.data);
    if (!c) return say(cq, "That button isn't a draft's.");
    let r;
    try {
      r = await onDecision({ ...c, who: `telegram:${user}` });
    } catch (e) {
      log(`error approval bot: ${e.message}`);
      return say(cq, "That didn't work; decide it in Mana.");
    }
    return say(cq, r?.ok ? (c.decision === "approve" ? "Sending it now." : "Skipped: it won't be sent.") : `Not done: ${r?.error || "unknown"}.`);
  }

  async function run() {
    while (!stopped) {
      let r;
      try {
        controller = new AbortController();
        r = await telegramCall({ token, method: "getUpdates", payload: { ...(offset ? { offset } : {}), timeout: 50, allowed_updates: ["callback_query"] }, timeoutMs: 65_000, signal: controller.signal }, fetchFn);
      } catch (e) {
        r = { ok: false, error: e.message };
      }
      if (stopped) break;
      if (r.status === 409) { log(WEBHOOK_LINE); break; }
      if (r.status === 401 || r.status === 404) { log(`approval bot: Telegram doesn't know WA_APPROVAL_BOT_TOKEN (${r.error}); stopped`); break; }
      if (!r.ok) {
        const ms = Math.min(5000 * 2 ** failures++, 5 * 60_000);
        log(`error approval bot: ${r.error}; next try in ${ms / 1000}s`);
        await pause(ms);
        continue;
      }
      failures = 0;
      const updates = Array.isArray(r.result) ? r.result : [];
      for (const u of updates) {
        if (u?.callback_query) await press(u.callback_query);
        if (Number.isSafeInteger(u?.update_id)) offset = Math.max(offset, u.update_id + 1);
      }
      if (updates.length) {
        try { saveOffset(file, offset); } catch (e) { log(`error approval bot: ${file}: ${e.message}`); }
      }
    }
    stopped = true;
  }

  let running = null;
  return {
    start() { running ||= run(); return running; },
    stop() { stopped = true; controller?.abort(); wake?.(); return running; },
    offset: () => offset,
    running: () => !!running && !stopped,
  };
}
