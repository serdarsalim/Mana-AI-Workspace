// How a message reaches the owner's Telegram. Same bot as the website chat's ping (public-site/convex/chat.ts).
// What each message says is lib/telegram-messages.mjs; here is how it travels.
//
// A message is { html, buttons }: html in Telegram's HTML parse mode (only <b> is used, and every other &, < and >
// escaped: esc), buttons rows of { text, url } shown under it, so a link never shows as a raw address in the text.
// When Telegram refuses one, it goes once more in a form it takes: as plain text when it can't read the markup, and
// without the buttons when it refuses a link in them. Telegram takes 4096 characters at most, counted on the text
// as shown; the messages stay well under that, and anything longer goes as cut plain text.
// Never log the URL: it holds the token.

const LIMIT = 4096;

/** Text for Telegram's HTML parse mode: &, < and > escaped, nothing else to escape. */
export const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A message's text as Telegram shows it, tags gone and entities read back. bold: what stands for bold ("*" in the
 *  log, so it reads like the message), "" for nothing. */
export function plainOf(html, { bold = "" } = {}) {
  return String(html ?? "")
    .replace(/<\/?b>/g, bold)
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

/** Text as a message: a plain string is escaped, so a caller can't send markup by accident. */
export const asMessage = (m) => (typeof m === "string" ? { html: esc(m), buttons: [] } : { html: String(m?.html ?? ""), buttons: Array.isArray(m?.buttons) ? m.buttons : [] });

/** The message's buttons as Telegram's inline keyboard: rows of link buttons, empty rows and buttons without a web
 *  address left out. null when none is left. */
export function keyboardOf(buttons) {
  const rows = (Array.isArray(buttons) ? buttons : [])
    .map((row) => (Array.isArray(row) ? row : [row]).filter((b) => b && b.text && /^https?:\/\//i.test(String(b.url ?? ""))).map((b) => ({ text: String(b.text), url: String(b.url) })))
    .filter((row) => row.length);
  return rows.length ? { inline_keyboard: rows } : null;
}

/** An inline keyboard as one line, for the log: "[Open in Mana → https://…] [Sheet → …]". */
export function buttonsLine(markup) {
  const buttons = Array.isArray(markup?.inline_keyboard) ? markup.inline_keyboard.flat() : [];
  return buttons.map((b) => `[${b.text}${b.url ? ` → ${b.url}` : ""}]`).join(" ");
}

/** A message as the log shows it (no Telegram settings, dev's copy, a dry run): bold as *…*, its buttons under it. */
export function forLog(m) {
  const msg = asMessage(m);
  const buttons = buttonsLine(keyboardOf(msg.buttons));
  return `${plainOf(msg.html, { bold: "*" })}${buttons ? `\n${buttons}` : ""}`;
}

const cutPlain = (text) => (text.length > LIMIT ? `${text.slice(0, LIMIT - 1)}…` : text);

// One Bot API call. result is Telegram's own answer; error is its description, or the HTTP status.
export async function telegramCall({ token, method, payload, timeoutMs = 20_000, signal }, fetchFn = fetch) {
  const r = await fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload ?? {}),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  });
  const data = await r.json().catch(() => ({}));
  return { ok: !!data.ok, status: r.status, result: data.result, ...(data.ok ? {} : { error: String(data.description || `HTTP ${r.status}`) }) };
}

const UNREADABLE = /can't parse entities|unsupported start tag|can't find end tag|unexpected end tag/i;
const BAD_BUTTON = /button|url|keyboard/i;

// sendMessage or editMessageText with the message as HTML and its buttons, and the fallbacks above. → the call's
// answer, with fallback: "plain" or "no buttons" when it went the second way, and refused: Telegram's words about
// the first.
async function deliver({ token, method, target, msg }, fetchFn) {
  const m = asMessage(msg);
  const markup = keyboardOf(m.buttons);
  const keys = markup ? { reply_markup: markup } : {};
  const call = (payload) => telegramCall({ token, method, payload: { ...target, disable_web_page_preview: true, ...payload } }, fetchFn);
  const shown = plainOf(m.html);
  if (shown.length > LIMIT) return { ...(await call({ text: cutPlain(shown), ...keys })), fallback: "plain" };
  const r = await call({ text: m.html, parse_mode: "HTML", ...keys });
  if (r.ok || r.status !== 400 || /message is not modified/i.test(r.error || "")) return r;
  if (UNREADABLE.test(r.error || "")) return { ...(await call({ text: cutPlain(shown), ...keys })), fallback: "plain", refused: r.error };
  if (markup && BAD_BUTTON.test(r.error || "")) return { ...(await call({ text: m.html, parse_mode: "HTML" })), fallback: "no buttons", refused: r.error };
  return r;
}

const fellBack = (r) => (r.fallback ? { fallback: r.fallback, ...(r.refused ? { refused: r.refused } : {}) } : {});

// A new message. msg: { html, buttons } (lib/telegram-messages.mjs), or plain text.
export async function telegramSend({ token, chatId, msg }, fetchFn = fetch) {
  if (!token || !chatId) return { ok: false, skipped: "no telegram settings" };
  const r = await deliver({ token, method: "sendMessage", target: { chat_id: chatId }, msg }, fetchFn);
  return { ok: r.ok, status: r.status, id: r.result?.message_id, ...(r.ok ? {} : { error: r.error }), ...fellBack(r) };
}

// Rewrites a message this bot sent earlier, so the owner's Telegram shows what became of a draft. A message without
// buttons drops the ones it had. The same message again ("message is not modified") counts as done.
export async function telegramEdit({ token, chatId, messageId, msg }, fetchFn = fetch) {
  if (!token || !chatId) return { ok: false, skipped: "no telegram settings" };
  if (!messageId) return { ok: false, skipped: "no message to edit" };
  const r = await deliver({ token, method: "editMessageText", target: { chat_id: chatId, message_id: messageId }, msg }, fetchFn);
  if (!r.ok && /message is not modified/i.test(r.error || "")) return { ok: true, status: r.status, unchanged: true };
  return { ok: r.ok, status: r.status, ...(r.ok ? {} : { error: r.error }), ...fellBack(r) };
}
