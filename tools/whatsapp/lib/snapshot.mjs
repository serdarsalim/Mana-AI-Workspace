// Dev Mana's copy of the watcher (WA_SNAPSHOT=1, started by scripts/dev/up.sh; README "Dev's copy"). It serves
// production's files as scripts/dev/pull-prod-data.sh copied them into dev-data/whatsapp, and changes only that
// copy. Nothing reaches past this Mac: no Chrome or WhatsApp, no listening, no triage or Claude, no whisper, no
// sheet, no Telegram. A send is pretended (sendInCopy), a Telegram message goes to the log (devTelegram), and
// any other fetch to a host that isn't this Mac fails before it leaves (loopbackOnly). The next pull replaces
// the copy, and with it everything dev pretended.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buttonsLine, plainOf } from "./telegram.mjs";

export const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v ?? "").trim());

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

// fetch for this Mac only: a request to any other host is refused before it leaves.
export function loopbackOnly(realFetch) {
  return (input, init) => {
    let host = "";
    try { host = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url).hostname; } catch { /* not a URL */ }
    if (!LOOPBACK.has(host)) return Promise.reject(new Error(`dev's copy reaches no host but this Mac (${host || "no host"} refused)`));
    return realFetch(input, init);
  };
}

const answer = (result) => new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { "content-type": "application/json" } });

// Telegram for dev's copy, as lib/telegram.mjs's fetch: each message the watcher would send or rewrite goes to the
// log as the owner would read it (bold as *…*), with its buttons, and is answered as Telegram would (a send gets a
// message id). The URL, which holds the token, is read for its method only.
export function devTelegram(log) {
  let next = 1;
  return async (url, init) => {
    const method = String(url).split("/").pop();
    let body = {};
    try { body = JSON.parse(String(init?.body ?? "{}")); } catch { /* nothing to show */ }
    const buttons = buttonsLine(body.reply_markup);
    const shown = body.parse_mode === "HTML" ? plainOf(body.text, { bold: "*" }) : String(body.text ?? "");
    const text = `${shown}${buttons ? `\n${buttons}` : ""}`;
    if (method === "sendMessage") {
      log(`telegram (dev, not sent): ${text}`);
      return answer({ message_id: next++ });
    }
    if (method === "editMessageText") {
      log(`telegram (dev, not sent): message ${body.message_id} rewritten: ${text}`);
      return answer(true);
    }
    log(`telegram (dev, not sent): ${method}`);
    return answer(method === "getUpdates" ? [] : true);
  };
}

// When the copy was pulled: SNAPSHOT.json, written by the pull. → { pulledAt: an ISO time, or null }
export function readSnapshot(home) {
  try {
    const t = Date.parse(JSON.parse(readFileSync(join(home, "SNAPSHOT.json"), "utf8"))?.pulledAt);
    return { pulledAt: Number.isFinite(t) ? new Date(t).toISOString() : null };
  } catch {
    return { pulledAt: null };
  }
}

// A send in dev's copy: nothing goes to WhatsApp. The message joins its chat in the copy as the owner's, marked dev,
// where WhatsApp would have shown it, and the draft is marked dev (the page says "Dev, not sent").
// → the message's id, which the draft is sent as.
export function sendInCopy(state, d, now) {
  const id = `dev_${d.id}`;
  d.dev = true;
  if (!state.messages.some((m) => m.id === id)) {
    state.messages.push({ id, group: d.chat, sender: "", ts: now, text: d.text, links: [], out: true, seenAt: now, triagedAt: now, dev: true });
  }
  return id;
}
