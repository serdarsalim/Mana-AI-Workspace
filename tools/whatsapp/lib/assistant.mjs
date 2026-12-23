// The owner's own chat with Mana, the one he confirmed as his (lib/gate.mjs), answered by his full assistant: the cockpit
// runs what he wrote through the chat he has with Mana there, with his memory, his goals, calendar and notes
// (dashboard/src/lib/whatsapp-assistant.ts), and the watcher sends the answer back. No other chat's messages go there.
//
// - Whose: a message counts only when it was read while WhatsApp showed the number he confirmed as the chat's
//   (m.proof, lib/open.mjs readProven), and its answer goes out only into a chat proven the same way (the draft's owner).
// - When: SETTLE_MS after his last message, MAX_WAIT_MS after the first at the latest. What he writes while Mana is at
//   work is the next batch. It has a run of its own in the watcher, so a turn of minutes holds up nothing else.
// - Once: a turn may add, change or delete something, so none runs twice. A batch is written down as the cockpit's before
//   it's asked, and keeps its key and its messages until it's settled, over a restart too: the cockpit answers a key it
//   knows with what it has. It's asked again only when that starts nothing twice (lib/cockpit.mjs assistant).
// - Not at all: then the chat gets one short line saying why, and the owner's Notifications a card.
//
// What became of a message is kept on it as in lib/replies.mjs, m.mana: { at, key, and one of waiting (with the cockpit),
// draft, none, skipped, error }; costUsd on a batch's first message.
//
// Pure but for ctx, so test/assistant.test.mjs covers it without WhatsApp or a cockpit.
import { splitQuote } from "./chats.mjs";
import { turnKey } from "./cockpit.mjs";
import { phoneOf } from "./jid.mjs";
import { replyNotice } from "./notices.mjs";
import { cleanAnswer, HOUR_MS, MANA_MAX_AGE_MS } from "./replies.mjs";

export const SETTLE_MS = 4000;
export const MAX_WAIT_MS = 15_000;
export const RETRY_MS = 30_000;
export const TRIES = 3;
export const PER_HOUR = 60; // turns in any hour, in all his chats together
export const MAX_BATCH = 20; // messages in one turn, as the cockpit takes them,
export const MAX_TEXT = 8000; // and characters of each
export const MAX_ANSWER = 4000;

const when = (m) => Number(m.ts) || Number(m.seenAt) || 0;
const seen = (m) => Number(m.seenAt) || 0;
const short = (v, max) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};

// --- What the cockpit gets --------------------------------------------------------------------------------------------

// What Mana can't take in on WhatsApp yet, said so in his place: a voice note, or what WhatsApp Web showed as a file.
function standIn(m, text) {
  if (m.voice) return m.voice.status === "done" ? "" : "[a voice note, which Mana can't hear yet]";
  const name = String(m.attachment?.name ?? "").replace(/[[\]\s]+/g, " ").trim().slice(0, 40);
  switch (m.attachment?.kind) {
    case "image": return "[a photo, which Mana can't see yet]";
    case "video": return "[a video, which Mana can't see yet]";
    case "audio": return "[an audio file, which Mana can't hear yet]";
    case undefined: return text === "[media]" && !m.links?.length ? "[an attachment, which Mana can't see yet]" : "";
    default: return `[a file${name ? ` named ${name}` : ""}, which Mana can't open yet]`;
  }
}

/** A message as the cockpit takes it: his words, what he replied to apart from them, and a stand-in for what Mana can't
 *  take in. forwarded: somebody else wrote it, he only passed it on. */
export function asMessage(m) {
  const said = splitQuote(m.text);
  const words = m.voice && m.voice.status !== "done" ? "" : said.text === "[media]" ? (m.links || []).join("\n") : said.text;
  const cut = (s) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 40).trimEnd()} [cut here: the message goes on]` : s);
  return { id: m.id, at: when(m), text: cut([standIn(m, said.text), words].filter(Boolean).join("\n")), ...(said.quote ? { quote: cut(said.quote) } : {}), ...(m.forwarded === true ? { forwarded: true } : {}) };
}

// --- What waits for an answer -----------------------------------------------------------------------------------------

/** His messages in the chat that nothing was done about yet, oldest first. since: the chat is his, and not paused, since
 *  then; a message's own time is to the minute. */
export function ownCandidates(msgs, { phone, since, now }) {
  return msgs.filter((m) => !m.out && !m.history && !m.paused && !m.mana && m.proof === phone
    && seen(m) >= since && when(m) >= since - 60_000 && now - when(m) <= MANA_MAX_AGE_MS);
}

// The chat's next batch → { list, at (when it's due), since }, or null. One the cockpit was asked about goes first, as it
// was: what he wrote since then isn't added to it.
function nextBatch(g, ctx) {
  const phone = phoneOf(g);
  const since = Math.max(Number(ctx.state.owners?.[phone]?.at) || Infinity, Number(ctx.state.replies?.[g.name]?.mana) || Infinity);
  const msgs = ctx.state.messages.filter((m) => m.group === g.name).sort((a, b) => when(a) - when(b));
  const waiting = msgs.filter((m) => m.mana?.waiting === true);
  if (waiting.length) return { list: waiting, at: Number(waiting[0].mana.nextAt) || 0, since };
  const list = ownCandidates(msgs, { phone, since, now: ctx.now() }).slice(0, MAX_BATCH);
  return list.length ? { list, at: Math.min(seen(list.at(-1)) + SETTLE_MS, seen(list[0]) + MAX_WAIT_MS), since } : null;
}

// --- The runner -------------------------------------------------------------------------------------------------------

/**
 * The turns due in the chats he confirmed as his, one at a time. → { results: [{ group, status, ids, costUsd? }], nextAt }.
 * status: "sent" (the answer is queued to go out), "none" (nothing to say), "retry", "failed", "limit", "dropped" (the chat
 * was paused, or isn't his any more), "stopped" (the watcher stopped: the batch is asked again after the restart).
 * ctx: { state, now(), chats() (the entries he confirmed, paused ones left out, as they are now), claude(entry) → { model,
 * effort }, assistant(body) (lib/cockpit.mjs), answerMana({ group, text, answers, owner }) → { id } or { error }, notices?,
 * log(line), save(), stopping() }
 */
export async function assistantReady(ctx) {
  const results = [];
  let nextAt = Infinity;
  for (const phone of ctx.chats().map(phoneOf)) {
    while (!ctx.stopping()) {
      const g = ctx.chats().find((x) => phoneOf(x) === phone); // a turn takes minutes: the chat as it is now
      const batch = g && nextBatch(g, ctx);
      if (!batch) break;
      if (batch.at > ctx.now()) {
        nextAt = Math.min(nextAt, batch.at);
        break;
      }
      results.push(await turn(g, phone, batch, ctx));
    }
  }
  return { results, nextAt };
}

// Notes on the batch what became of it, and saves. costUsd goes on its first message.
function settle(ctx, g, list, status, record, costUsd = 0) {
  list.forEach((m, i) => { m.mana = { ...record, ...(i === 0 && costUsd ? { costUsd: Number(costUsd.toFixed(4)) } : {}) }; });
  ctx.save();
  return { group: g.name, status, ids: list.map((m) => m.id), ...(costUsd ? { costUsd } : {}) };
}

async function turn(g, phone, { list, since }, ctx) {
  const now = ctx.now();
  const had = list[0].mana; // asked before: it stays the same batch
  const last = list.at(-1);
  if (!had) {
    const used = new Set(ctx.state.messages.filter((m) => m.mana?.key && now - Number(m.mana.at) < HOUR_MS).map((m) => m.mana.key)).size;
    if (used >= PER_HOUR) {
      ctx.log(`assistant ${g.name}: not answered: Mana answered ${used} times in the last hour, the most it may`);
      return settle(ctx, g, list, "limit", { at: now, skipped: "limit" });
    }
  }
  const base = { at: had?.at ?? now, key: had?.key ?? turnKey(g.name, last.id), tries: Number(had?.tries) || 0 };
  const waiting = { ...base, waiting: true, ...(had?.started ? { started: true } : {}) };
  // Asked before a pause, before he confirmed the chat again, or before the watcher was down for long.
  if (seen(last) < since) return settle(ctx, g, list, "dropped", { ...base, skipped: "paused" });
  if (now - base.at > MANA_MAX_AGE_MS) return failed(ctx, g, phone, list, base, "Mana was stopped in the middle of it", true);
  settle(ctx, g, list, "waiting", waiting);

  let r;
  try {
    r = await ctx.assistant({ key: base.key, chat: g.name, messages: list.map(asMessage), ...ctx.claude(g) });
  } catch (e) {
    if (ctx.stopping()) return { group: g.name, status: "stopped", ids: list.map((m) => m.id) };
    base.tries++;
    const started = e.started ?? waiting.started ?? false;
    const again = e.retry === true && base.tries < TRIES;
    ctx.log(`error assistant ${g.name}: ${short(e.message, 300)}${again ? "; asking again" : ""}`);
    if (again) return settle(ctx, g, list, "retry", { ...base, waiting: true, nextAt: ctx.now() + RETRY_MS, ...(started ? { started } : {}) });
    return failed(ctx, g, phone, list, base, e.why || short(e.message, 120), started);
  }
  // Stopping: the batch stays with the cockpit, which has the answer when it's asked again.
  if (ctx.stopping()) return { group: g.name, status: "stopped", ids: list.map((m) => m.id) };
  const costUsd = Number(r.costUsd) || 0;
  const said = `${list.length} message(s), $${costUsd.toFixed(3)}`;
  const done = { at: base.at, key: base.key };
  const text = cleanAnswer(r.answer, MAX_ANSWER);
  if (!text) {
    ctx.log(`assistant ${g.name}: nothing to say (${said})`);
    return settle(ctx, g, list, "none", { ...done, none: true }, costUsd);
  }
  const q = say(ctx, phone, text, last.id);
  if (!q) {
    ctx.log(`assistant ${g.name}: answered (${said}), and not sent: the chat was paused, or isn't confirmed as his any more`);
    return settle(ctx, g, list, "dropped", { ...done, skipped: "paused" }, costUsd);
  }
  if (!q.id) {
    void ctx.notices?.post(replyNotice({ chat: g.name, kind: "owner", id: last.id, why: "Mana couldn't queue its answer" }));
    return settle(ctx, g, list, "failed", { ...done, error: short(q.error || "it couldn't be queued", 300), tries: TRIES, final: true }, costUsd);
  }
  ctx.log(`assistant ${g.name}: answered (${said})`);
  return settle(ctx, g, list, "sent", { ...done, draft: q.id }, costUsd);
}

// Sends text into his chat, called whatever it's called by now. → the queue's { id } or { error }, or null when the chat
// was paused or isn't confirmed as his any more.
function say(ctx, phone, text, answers) {
  const group = ctx.chats().find((x) => phoneOf(x) === phone);
  return group ? ctx.answerMana({ group, text, answers, owner: phone }) : null;
}

// Given up on. why: the reason in plain words, one sentence or more; started: something may have been done.
function failed(ctx, g, phone, list, base, why, started) {
  const { reason, rest } = plainWhy(why, started);
  const id = list.at(-1).id;
  say(ctx, phone, `That didn't work: ${reason}. ${rest}`, id);
  void ctx.notices?.post({ ...replyNotice({ chat: g.name, kind: "owner", id, why: reason }), body: rest });
  return settle(ctx, g, list, "failed", { ...base, error: short(why, 300), final: true });
}

/** Why a turn failed as he reads it → { reason: a clause, rest: whether to ask again }. The cockpit's own words come as
 *  sentences, and one that started a turn says itself what may have been done. */
export function plainWhy(why, started) {
  const s = short(why, 300);
  const end = /[.!?](?=\s|$)/.exec(s)?.index ?? s.length;
  const reason = s.slice(0, end).replace(/^(?!(?:Mana|Claude|WhatsApp|AI)\b)[A-Z](?=[a-z])/, (c) => c.toLowerCase());
  const rest = s.slice(end + 1).trim();
  return { reason, rest: !started ? "Nothing was done, so you can ask again." : rest || "Some of it may be done already, so check before you ask again." };
}
