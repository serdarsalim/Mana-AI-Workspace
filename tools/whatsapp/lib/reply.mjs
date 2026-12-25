// A voice note's reply in WhatsApp Web: it quotes the note when the page lets it (lib/wa.mjs JS_QUOTE_REPLY),
// else it goes as a plain message that says which note it answers ("*Re voice note (1:04)*" on a line of its own). lib/send.mjs
// calls these between opening the chat and pressing send; test/reply.test.mjs drives them with a fake page.
// evaluate is the Chrome session's (lib/chrome.mjs): (script, timeoutMs) => the script's value.
import { JS_QUOTE_REPLY, JS_QUOTE_PRESENT, JS_QUOTE_CLEAR } from "./wa.mjs";

// A send that can't go on: the message is the reason the draft fails with.
export class SendFailure extends Error {}
export const failure = (why) => new SendFailure(why);
// The chat isn't open as itself any more (its header names another chat, or none), so nothing was typed into another
// chat. Before send is pressed, lib/send.mjs opens the chat again; past its tries, the draft fails with this reason.
export class ChatLost extends SendFailure {}
export const chatLost = () => new ChatLost("another chat is open");

// Starts the quote for draft d (d.replyTo: the note's data-id, in d.chat): "set" when the banner is there,
// "fallback" when it couldn't be (the note scrolled out of the page, a menu that didn't open, a banner that
// didn't show), and the log says why. A banner open before it started is closed first; one that won't close
// fails the send, since the message would quote some other message.
export async function quoteNote({ d, evaluate, log = () => {} }) {
  const quote = () => Promise.resolve().then(() => evaluate(JS_QUOTE_REPLY(d.chat, d.replyTo), 15_000)).then(String, (e) => `error: ${e.message}`);
  let r = await quote();
  if (r === "already") {
    const c = await Promise.resolve().then(() => evaluate(JS_QUOTE_CLEAR(d.chat), 5000)).catch((e) => `error: ${e.message}`);
    if (c === "wrong-chat") throw chatLost();
    if (c !== "cleared") throw failure(`a quoted reply was already open in the chat and didn't close (${c}); check the chat`);
    r = await quote();
  }
  if (r === "wrong-chat") throw chatLost();
  if (r === "quoted") return "set";
  log(`send ${d.id}: couldn't quote the voice note (${r}); it goes as a plain message starting "Re voice note"`);
  return "fallback";
}

// Is the quote still there, right before the press? Typing can drop it; then the caller sends the plain reply.
export async function quoteHeld({ d, evaluate }) {
  const r = await Promise.resolve().then(() => evaluate(JS_QUOTE_PRESENT(d.chat), 5000)).catch(() => "error");
  if (r === "wrong-chat") throw chatLost();
  return r === "quoted";
}
