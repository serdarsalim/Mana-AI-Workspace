// A send from the open chat to the press (lib/send.mjs) against a scripted WhatsApp Web: which chat is open, each
// chat's composer, and steps where the page misbehaves (it closes the chat, another chat comes up). The send opens its
// chat again when it went away before the press, never types into another chat, never presses twice, and fails only
// when its chat can't be opened as itself. Then Chrome's turns (lib/turns.mjs): a send waits for a read.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { deliverDraft, chatHere, REOPENS, SEND_CHECK_MS } from "../lib/send.mjs";
import { SendFailure } from "../lib/reply.mjs";
import { openProblem } from "../lib/open.mjs";
import { sameTitle } from "../lib/title.mjs";
import { turns } from "../lib/turns.mjs";

const CHAT = "Alex Singapore";
const WANT = { name: CHAT, phone: "+6594665648" };

// The page. at: { step: fn(w) } runs right after that step (open, quote, type, press), as WhatsApp Web would act
// between two of the watcher's scripts; header: what the header shows once the chat opens (the chat's title unless
// said); quote: what starting the quote does ("set", or "fallback" when the page has no menu for it).
function whatsapp({ at = {}, header = CHAT, quote = "fallback", openAs = { ok: true, title: CHAT, fresh: true } } = {}) {
  let clock = Date.UTC(2026, 11, 9, 6, 23);
  const w = {
    open: null, composer: new Map(), banner: false, rows: new Map([[CHAT, [{ id: "in1", out: false, text: "voice" }]]]),
    opens: 0, presses: 0, typedInto: [], sent: [], log: [], typing: 0,
  };
  const run = (step) => at[step]?.(w);
  const here = (t) => w.open != null && sameTitle(w.open, t);
  const io = {
    open: async () => {
      w.opens++;
      const o = typeof openAs === "function" ? openAs(w) : openAs;
      if (o.ok) w.open = header;
      run("open");
      return o;
    },
    facts: async () => ({ title: w.open ?? "", jid: null }),
    isOpen: async (t) => here(t),
    rows: async () => [...(w.rows.get(w.open) || [])],
    quote: async (t) => {
      if (!here(t)) return "wrong-chat";
      w.banner = quote === "set";
      run("quote");
      return quote;
    },
    quoteHeld: async (t) => {
      if (!here(t)) throw new Error("not open");
      return w.banner;
    },
    unquote: async (t) => {
      if (!here(t)) return "wrong-chat";
      const had = w.banner;
      w.banner = false;
      return had ? "cleared" : "none";
    },
    type: async (t, text) => {
      if (!here(t)) return "wrong-chat";
      w.composer.set(w.open, text);
      w.typedInto.push(w.open);
      run("type");
      return `typed:${text.length}`;
    },
    composer: async () => (w.open == null ? null : w.composer.get(w.open) ?? ""),
    paste: async (t, text) => {
      if (!here(t)) return "wrong-chat";
      w.composer.set(w.open, text);
      run("paste");
      return "pasted";
    },
    press: async (t) => {
      if (!here(t)) return "wrong-chat";
      run("press");
      if (!here(t)) return "wrong-chat";
      w.presses++;
      const text = w.composer.get(w.open) ?? "";
      const id = `out${w.presses}`;
      w.sent.push({ chat: w.open, text, quoted: w.banner });
      w.rows.set(w.open, [...(w.rows.get(w.open) || []), { id, out: true, text }]);
      w.composer.set(w.open, "");
      w.banner = false;
      return "clicked";
    },
    focus: async () => "focused",
    enter: async () => {},
    read: async () => [...(w.rows.get(w.open) || [])],
    replyText: () => `Re voice note 14:22: ${D.text}`,
    typing: () => { w.typing++; },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    log: (line) => w.log.push(line),
  };
  return { w, io };
}

const D = { id: "lusV10TK", chat: CHAT, text: "Bugün gelmiyorum, yarın konuşalım.", replyTo: "3EB0NOTE", replyAt: Date.UTC(2026, 11, 9, 6, 22) };
const plain = () => ({ id: "pkM5SF6v", chat: CHAT, text: "Test 123" });

test("a plain send: the chat opens once, the text goes in once, send is pressed once", async () => {
  const { w, io } = whatsapp();
  const d = plain();
  assert.equal(await deliverDraft(d, WANT, io), "out1");
  assert.deepEqual(w.sent, [{ chat: CHAT, text: "Test 123", quoted: false }]);
  assert.equal(w.opens, 1);
  assert.equal(w.typing, 1);
  assert.deepEqual(w.log, []);
});

test("a composer mismatch falls back to a single paste and checks the full draft before sending", async () => {
  const d = { ...plain(), text: "Hello 🙂\n\nHere is the summary." };
  const lostText = (w) => w.composer.set(CHAT, "Hello");
  const recovered = whatsapp({ at: { type: lostText } });
  assert.equal(await deliverDraft(d, WANT, recovered.io), "out1");
  assert.deepEqual(recovered.w.sent, [{ chat: CHAT, text: d.text, quoted: false }]);
  const corrupt = whatsapp({ at: { type: lostText, paste: lostText } });
  await assert.rejects(deliverDraft(d, WANT, corrupt.io), /composer text differs/);
  assert.equal(corrupt.w.presses, 0);
});

// What failed on the Pro, 2026-12-09: the quote found no menu, WhatsApp Web closed the chat, and the send gave up.
test("the voice note's reply whose quote closed the chat: the chat opens again and the plain reply goes out", async () => {
  const { w, io } = whatsapp({ at: { quote: (x) => { x.open = null; } } });
  const d = { ...D };
  assert.equal(await deliverDraft(d, WANT, io), "out1");
  assert.deepEqual(w.sent, [{ chat: CHAT, text: `Re voice note 14:22: ${D.text}`, quoted: false }]);
  assert.equal(d.quote, "fallback");
  assert.equal(w.opens, 2);
  assert.equal(w.presses, 1);
  assert.deepEqual(w.typedInto, [CHAT], "typed only into its own chat, once it was open again");
  assert.deepEqual(w.log, [`send lusV10TK: WhatsApp had closed the chat before the send; opening it again (1 of ${REOPENS})`]);
});

test("another chat that comes up after typing: nothing goes into it; the chat opens again and the text is typed again", async () => {
  let once = true;
  const { w, io } = whatsapp({ at: { type: (x) => { if (once) { once = false; x.open = "Sam Lila"; } } } });
  assert.equal(await deliverDraft(plain(), WANT, io), "out1");
  assert.deepEqual(w.sent, [{ chat: CHAT, text: "Test 123", quoted: false }]);
  assert.deepEqual(w.typedInto, [CHAT, CHAT]);
  assert.equal(w.composer.get("Sam Lila"), undefined, "Sam Lila's composer untouched");
  assert.match(w.log[0], /^send pkM5SF6v: WhatsApp showed "Sam Lila" before the send; opening it again \(1 of 2\)$/);
});

test("a chat lost right at the press: nothing was pressed, so it opens again and sends once", async () => {
  let once = true;
  const { w, io } = whatsapp({ at: { press: (x) => { if (once) { once = false; x.open = null; } } } });
  assert.equal(await deliverDraft(plain(), WANT, io), "out1");
  assert.equal(w.presses, 1);
  assert.equal(w.opens, 2);
});

test("a quote that held goes out quoting the note; one lost with the chat goes plain, with no quote left over", async () => {
  const { w, io } = whatsapp({ quote: "set" });
  const d = { ...D };
  assert.equal(await deliverDraft(d, WANT, io), "out1");
  assert.deepEqual(w.sent, [{ chat: CHAT, text: D.text, quoted: true }]);
  assert.equal(d.quote, "set");
  let once = true;
  const lost = whatsapp({ quote: "set", at: { type: (x) => { if (once) { once = false; x.open = null; } } } });
  const d2 = { ...D };
  assert.equal(await deliverDraft(d2, WANT, lost.io), "out1");
  assert.equal(d2.quote, "fallback");
  assert.deepEqual(lost.w.sent, [{ chat: CHAT, text: `Re voice note 14:22: ${D.text}`, quoted: false }]);
});

test("a chat that keeps closing, or another chat that keeps coming up, fails after its tries, with nothing pressed", async () => {
  const closing = whatsapp({ at: { open: (x) => { x.open = null; } } });
  await assert.rejects(deliverDraft(plain(), WANT, closing.io), (e) => e instanceof SendFailure && e.message === "the chat kept closing");
  assert.equal(closing.w.opens, REOPENS + 1);
  assert.equal(closing.w.presses, 0);
  assert.equal(closing.w.typing, 0, "nothing was typed, so nothing needs emptying");
  const other = whatsapp({ at: { type: (x) => { x.open = "Sam Lila"; } } });
  await assert.rejects(deliverDraft(plain(), WANT, other.io), (e) => e instanceof SendFailure && e.message === "another chat is open");
  assert.equal(other.w.presses, 0);
  assert.deepEqual(other.w.typedInto, [CHAT, CHAT, CHAT]);
});

test("a chat that can't be opened as itself fails at once: nothing typed, nothing pressed", async () => {
  for (const result of ["mismatch", "ambiguous", "unconfirmed", "not-found"]) {
    const why = openProblem(result, CHAT);
    const { w, io } = whatsapp({ openAs: { ok: false, why } });
    await assert.rejects(deliverDraft(plain(), WANT, io), (e) => e instanceof SendFailure && e.message === why, result);
    assert.equal(w.opens, 1, result);
    assert.equal(w.typing, 0);
    assert.deepEqual(w.typedInto, []);
  }
  // Opened again after a loss, the chat under its title turned out to be another one: that fails, as genuine.
  let n = 0;
  const { w, io } = whatsapp({ at: { quote: (x) => { x.open = null; } }, openAs: () => (++n === 1 ? { ok: true, title: CHAT, fresh: true } : { ok: false, why: openProblem("mismatch", CHAT) }) });
  await assert.rejects(deliverDraft({ ...D }, WANT, io), (e) => e.message === openProblem("mismatch", CHAT));
  assert.equal(w.presses, 0);
});

test("by its number first: a header that shows the chat's number is the chat, whatever title it was opened under", async () => {
  // An unsaved contact's header is its number: the chat, by its number, though its title isn't the one in Mana.
  const { w, io } = whatsapp({ header: "+65 9466 5648" });
  assert.equal(await deliverDraft(plain(), WANT, io), "out1");
  assert.deepEqual(w.sent.map((s) => s.chat), ["+65 9466 5648"]);
  assert.equal(w.opens, 1);
  // Another number under the chat's own title is another chat.
  const twin = await chatHere(WANT, CHAT, { facts: async () => ({ title: "+65 9123 4567" }), isOpen: async () => true });
  assert.equal(twin.title, null);
  assert.deepEqual(await chatHere(WANT, CHAT, { facts: async () => ({ title: CHAT }), isOpen: async () => true }), { title: CHAT, shown: CHAT });
  assert.deepEqual(await chatHere(WANT, CHAT, { facts: async () => { throw new Error("busy"); }, isOpen: async () => false }), { title: null, shown: "" });
});

test("an answer made with his memory: proven his with the text in the composer, right before the press, or not sent", async () => {
  const steps = [];
  const { w, io } = whatsapp({ at: { open: () => steps.push("open"), type: () => steps.push("type"), press: () => steps.push("press") } });
  io.prove = async () => { steps.push("prove"); return "match"; };
  assert.equal(await deliverDraft(plain(), WANT, io), "out1");
  assert.deepEqual([steps, w.presses], [["open", "type", "prove", "press"], 1]);
  for (const v of ["mismatch", "unknown"]) {
    const other = whatsapp();
    other.io.prove = async () => v;
    await assert.rejects(deliverDraft(plain(), WANT, other.io), (e) => e instanceof SendFailure && e.message === "couldn't confirm this is the owner's own chat", v);
    assert.deepEqual([other.w.presses, other.w.opens], [0, 1], v);
  }
});

test("a chat with his chat's title comes up right after the proof: its composer hasn't the text, so nothing is pressed there", async () => {
  const { w, io } = whatsapp();
  io.prove = async () => { w.composer.set(CHAT, ""); return "match"; }; // the same title, another composer
  const press = io.press;
  io.press = async (t, text) => (w.composer.get(w.open) === text ? press(t) : "wrong-text"); // as JS_SEND_BUTTON checks
  await assert.rejects(deliverDraft(plain(), WANT, io), (e) => e instanceof SendFailure);
  assert.equal(w.presses, 0);
});

test("pressed but not seen as sent: it fails and is never pressed again", async () => {
  const { w, io } = whatsapp();
  io.read = async () => [];
  const started = io.now();
  await assert.rejects(deliverDraft(plain(), WANT, io), (e) => e.message === "not seen as sent");
  assert.equal(w.presses, 1);
  assert.ok(io.now() - started >= SEND_CHECK_MS);
});

test("Chrome's turns: a send that comes while a read has another chat open waits, then goes in its own chat", async () => {
  const withChrome = turns();
  const page = { open: null };
  const order = [];
  const read = withChrome(async () => {
    page.open = "Sam Lila";
    order.push("read starts");
    await new Promise((r) => setTimeout(r, 30));
    order.push("read ends");
  });
  const { w, io } = whatsapp();
  const sent = withChrome(async () => {
    order.push(`send starts with "${page.open}" open`);
    return deliverDraft(plain(), WANT, io);
  });
  const failing = withChrome(async () => { throw new Error("a page check failed"); });
  const after = withChrome(async () => "next turn");
  await read;
  assert.equal(await sent, "out1");
  await assert.rejects(failing, /page check failed/);
  assert.equal(await after, "next turn", "a failed turn doesn't hold up the next");
  assert.deepEqual(order, ["read starts", "read ends", `send starts with "Sam Lila" open`]);
  assert.deepEqual(w.sent.map((s) => s.chat), [CHAT]);
});
