// Putting an approved draft into its chat and pressing send (watcher.mjs sendDraft, README "Sending, with the owner's
// approval"). The chat is opened as itself (lib/open.mjs openVerified), and every step after that checks it is still
// that chat before it types or presses anything: by its WhatsApp id or number where the page shows one, else by the
// title it was opened under. When it isn't any more before send is pressed (WhatsApp Web closed it, another chat came
// up), nothing has been sent: the chat is opened again, as itself, and the text typed again, at most REOPENS times.
// Only a chat that can't be opened as the draft's own fails at once (lib/open.mjs openProblem). Once send is pressed
// nothing is tried again: a message that doesn't show up as sent fails, and the owner looks at the chat.
//
// io, the page as watcher.mjs drives it (test/deliver.test.mjs scripts one):
//   open()             opens the chat as itself → { ok: true, title, fresh } (title: WhatsApp's for it now; fresh: it
//                      wasn't open before) or { ok: false, why }
//   facts()            what the open chat shows about who it is, clicking nothing → { title, jid } (JS_CHAT_FACTS)
//   isOpen(title)      whether the header names that title (JS_IS_OPEN)
//   rows(fresh)        the message rows on screen → [{ id, out, text }]
//   quote(title)       starts the quoted reply to d.replyTo → "set" or "fallback" (lib/reply.mjs quoteNote)
//   quoteHeld(title)   whether the quote is still over the composer (lib/reply.mjs quoteHeld)
//   unquote(title)     closes a quote over the composer → "cleared", "none" or why not (JS_QUOTE_CLEAR)
//   type(title, text)  empties the composer and types text → "typed:<n>" or why not (JS_COMPOSER_TYPE)
//   paste(title, text) replaces the composer through its paste handler (JS_COMPOSER_PASTE)
//   composer()         the composer's text, or null (JS_COMPOSER_READ)
//   prove()            only for an answer made with the owner's memory: whether the open chat is his beyond doubt, asked
//                      with the text in its composer → "match", "mismatch" or "unknown" (lib/open.mjs prove)
//   press(title)       clicks send → "clicked", "no-button" or "wrong-chat" (JS_SEND_BUTTON)
//   focus(title)       focuses the composer for Enter → "focused" or why not (JS_COMPOSER_FOCUS)
//   enter()            presses Enter
//   read()             the message rows, after the press (JS_READ_MESSAGES)
//   replyText()        the draft as a plain reply that names its note ("*Re voice note (1:04)*" over it, lib/drafts.mjs)
//   typing()           told once, before the first step that may put something into the chat
//   sleep(ms), now(), log(line)
import { cleanPhone, identityMatch } from "./jid.mjs";
import { ChatLost, chatLost, failure } from "./reply.mjs";
import { sameText, sentReplyMatches } from "./drafts.mjs";

export const REOPENS = 2; // how often a chat that went away before the press is opened again
export const SEND_CHECK_MS = 15_000; // how long a sent message has to show up in the chat
const COMPOSER_RECHECKS = [0, 75, 150, 300];

const ask = (fn) => Promise.resolve().then(fn).catch(() => null);

/**
 * Whether the open chat is want's, by its id or number first, where the page shows one (the header shows a number
 * only for a contact that isn't saved, and today's WhatsApp Web no id), else by the title it was opened under.
 * → { title, shown }: title, the one the page scripts check from here on (the header's own, when the id or number
 * said it's this chat), or null when another chat, or none, is open; shown, what the header names ("" for none).
 */
export async function chatHere(want, title, io) {
  const f = (await ask(() => io.facts())) || {};
  const shown = String(f.title ?? "").trim();
  const v = identityMatch(want, { jid: f.jid, phone: cleanPhone(shown) });
  if (v === "mismatch") return { title: null, shown };
  if (v === "match" && shown) return { title: shown, shown };
  return (await io.isOpen(title)) ? { title, shown } : { title: null, shown };
}

/**
 * Puts draft d into its chat and presses send → the sent message's id. want: the chat as groups.json knows it now
 * (name, title, jid, phone). Every failure throws SendFailure (lib/reply.mjs) with the reason the draft fails with.
 * Sets d.quote for a voice note's reply: "set" when it went quoting the note, "fallback" when it went as a plain
 * "Re voice note" message.
 */
export async function deliverDraft(d, want, io) {
  let reopens = 0;
  let typing = false;
  let quoteTried = false;
  let title = "";
  let text = d.text;
  let before = new Set();

  const here = async () => {
    const at = await chatHere(want, title, io);
    if (!at.title) throw chatLost();
    title = at.title;
  };
  const typeIn = async (words) => {
    const typed = String(await io.type(title, words));
    if (typed === "wrong-chat") throw chatLost();
    if (!typed.startsWith("typed:")) throw failure(`couldn't type into the chat (${typed})`);
    const matches = async () => {
      for (const delay of COMPOSER_RECHECKS) {
        if (delay) await io.sleep(delay);
        const inBox = await io.composer();
        if (typeof inBox === "string" && sameText(inBox, words)) return true;
        await here();
      }
      return false;
    };
    if (await matches()) return;
    const pasted = await io.paste(title, words);
    if (pasted === "wrong-chat") throw chatLost();
    if (pasted === "pasted" && await matches()) return;
    throw failure("composer text differs");
  };

  for (;;) {
    const o = await io.open();
    if (!o.ok) throw failure(o.why);
    title = o.title;
    try {
      await here();
      // The rows already there: the sent message is the new one.
      before = new Set((await io.rows(o.fresh)).map((r) => r.id));
      if (!typing) { typing = true; io.typing(); }
      text = d.text;
      if (d.replyTo && !quoteTried) {
        // A voice note's reply quotes the note (lib/reply.mjs); when it can't, it says which note it answers.
        quoteTried = true;
        d.quote = await io.quote(title);
      } else if (d.replyTo) {
        // Opened again after the quote was tried: the reply goes plain, with no quote left over the composer.
        d.quote = "fallback";
        const u = await io.unquote(title);
        if (u === "wrong-chat") throw chatLost();
        if (u !== "cleared" && u !== "none") throw failure(`a quoted reply was open in the chat and didn't close (${u}); check the chat`);
      }
      if (d.quote === "fallback") text = io.replyText();
      await typeIn(text);
      // The chat may have switched since (a call, a notification, another chat with the same title).
      await here();
      // So may the quote: gone while typing, the message says which note it answers instead.
      if (d.quote === "set" && !(await io.quoteHeld(title))) {
        d.quote = "fallback";
        text = io.replyText();
        io.log(`send ${d.id}: the quote went while typing; it goes as a plain message starting "Re voice note"`);
        await typeIn(text);
        await here();
      }
      // The press checks the title and the text, which only this chat's composer has: what's proven here is what's sent to.
      if (io.prove && (await io.prove()) !== "match") throw failure("couldn't confirm this is the owner's own chat");
      const pressed = await io.press(title, text);
      if (pressed === "wrong-chat") throw chatLost();
      if (pressed === "wrong-text") throw failure("composer text differs");
      if (pressed !== "clicked") {
        const focus = await io.focus(title, text);
        if (focus === "wrong-chat") throw chatLost();
        if (focus === "wrong-text") throw failure("composer text differs");
        if (focus !== "focused") throw failure(`no send button, and Enter has no composer to go to (${focus})`);
        await io.enter();
      }
      break;
    } catch (e) {
      if (!(e instanceof ChatLost)) throw e;
      // Nothing was pressed: the chat is opened again as itself, or the draft fails saying what WhatsApp showed.
      const shown = String((await ask(() => io.facts()))?.title ?? "").trim();
      if (reopens >= REOPENS) throw failure(shown ? "another chat is open" : "the chat kept closing");
      reopens++;
      io.log(`send ${d.id}: ${shown ? `WhatsApp showed "${shown}"` : "WhatsApp had closed the chat"} before the send; opening it again (${reopens} of ${REOPENS})`);
    }
  }

  // Sent, unless it doesn't show up: never tried again, since WhatsApp may have sent it anyway.
  const end = io.now() + SEND_CHECK_MS;
  while (io.now() < end) {
    await io.sleep(500);
    try {
      const box = await io.composer();
      if (typeof box === "string" && box.trim()) continue;
      if (!(await io.isOpen(title))) continue;
      const rows = await io.read();
      const mine = (Array.isArray(rows) ? rows : []).filter((r) => r.out && !before.has(r.id) && sentReplyMatches(r.text, text));
      if (mine.length) return mine.at(-1).id;
    } catch { /* Chrome busy or the page redrawing: look again */ }
  }
  throw failure("not seen as sent");
}
