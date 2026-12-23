// What Mana finds out about what was reported. Once a batch's issues are filed (lib/pipeline.mjs), the cockpit is asked to
// look into each project's code (dashboard/src/lib/whatsapp-look.ts): what happens there today, whether it's possible
// already, how big a change is. The owner gets its words and a reply he can send, in Telegram and under the messages on the
// page. Nothing of it goes into a chat by itself. A real change also reaches the project's inbox, which the cockpit does.
//
// A look takes minutes, so it runs beside everything else, one at a time, after its thread is done. Until it's settled it's
// in state.looks, over a restart too, and is asked with the same key: the cockpit answers a key it knows with what it has,
// so none runs twice. It's asked again only when nothing was started, for GIVE_UP_MS at most.
//
// What came of it is a line of its own in triage.jsonl, { at, group, ids, key, look: { project, at, text, reply, items } or
// { project, at, error }, costUsd? }, which lib/chats.mjs puts to the batch.
//
// Pure but for ctx, so test/looks.test.mjs covers it without a cockpit.
import { issueKey } from "./actions.mjs";
import { FULL_NAME } from "./owner.mjs";
import { instructionsOf } from "./triage.mjs";
import { lookMessage } from "./telegram-messages.mjs";

export const RETRY_MS = 60_000;
export const GIVE_UP_MS = 2 * 60 * 60_000;
/** The chat's messages a look gets: what was said around the issues, and how the owner writes there, which the reply it
 *  drafts goes by. */
export const THREAD = 40;
const MOST = 100; // the cockpit takes no more

const short = (v, max) => { const s = String(v ?? "").replace(/\s+/g, " ").trim(); return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s; };

/** The looks of a batch, one per project, waiting to run. o: { key, ids, issues (as filed: app, no, known, answer, …),
 *  listOf(issue) (what its log is called), of? (the one issue of the batch it's about, when the owner placed it) } → how many. An issue that only says one is closed needs none. */
export function addLooks(state, group, { key, ids, issues, listOf = () => group.name, of = null }, now) {
  const by = new Map();
  for (const it of issues) if (it.app && it.problem && !it.asked && !it.closes) by.set(it.app.id, [...(by.get(it.app.id) ?? []), it]);
  for (const [id, list] of by) {
    state.looks[`${key}:${id}${of == null ? "" : `:${of}`}`] = {
      chat: group.name, batch: key, ids, ...(of == null ? {} : { of }), app: { id, name: list[0].app.name }, at: now, nextAt: now,
      issues: list.map((it, i) => ({
        n: i + 1, problem: it.problem, who: it.who, ...(it.no != null ? { no: String(it.no) } : {}),
        ...(it.known && it.answer ? { known: { no: String(it.no ?? ""), answer: it.answer } } : {}),
        // For a brief, when the look can't be had.
        ...(it.plan ? { plan: { title: it.plan.title ?? "", questions: it.plan.questions ?? "" }, key: issueKey(listOf(it), it, { at: now, index: i }), sheet: it.sheet && it.no != null ? { no: String(it.no), name: it.sheetName, tab: it.tab, link: it.url } : null } : {}),
      })),
    };
  }
  return by.size;
}

/**
 * The looks that are due, one after the other. → { nextAt } (Infinity when none waits).
 * ctx: { state, now(), look(body), brief(body) (lib/cockpit.mjs), group(name) (its entry, or null), record("triage", line),
 *        ping(message), cfg: { cockpitUrl }, log(line), save(), stopping(), moved(chat) (something for the page changed) }
 */
export async function looksReady(ctx) {
  for (;;) {
    const waiting = Object.entries(ctx.state.looks).sort(([, a], [, b]) => a.nextAt - b.nextAt || a.at - b.at)[0];
    if (!waiting || ctx.stopping()) return { nextAt: Infinity };
    if (waiting[1].nextAt > ctx.now()) return { nextAt: waiting[1].nextAt };
    await look(...waiting, ctx);
  }
}

const when = (m) => Number(m.ts) || Number(m.seenAt) || 0;
const sent = (m) => ({
  id: m.id, at: when(m), sender: m.out ? FULL_NAME : String(m.sender ?? ""),
  text: [String(m.text ?? ""), ...(m.links ?? []).filter((x) => !String(m.text ?? "").includes(x))].filter(Boolean).join("\n"),
});

/** The chat's last messages, oldest first, the owner's own among them. The batch's are always there, however old. */
export function threadOf(messages, l) {
  const chat = messages.filter((m) => m.group === l.chat).sort((a, b) => when(a) - when(b));
  const batch = new Set(l.ids);
  const last = new Set(chat.slice(-THREAD));
  const rest = chat.filter((m) => last.has(m) && !batch.has(m.id));
  const mine = chat.filter((m) => batch.has(m.id));
  const keep = new Set([...mine, ...rest.slice(Math.max(0, rest.length - Math.max(0, MOST - mine.length)))]);
  return chat.filter((m) => keep.has(m)).map(sent);
}
/** What was reported, in people's own words. */
const said = (messages, l) => messages.filter((m) => m.group === l.chat && l.ids.includes(m.id) && !m.out).map(sent);

async function look(key, l, ctx) {
  const settle = (what, costUsd) => {
    // The line first: a stop between the two asks once more, and gets the same answer.
    ctx.record("triage", { at: new Date(ctx.now()).toISOString(), group: l.chat, ids: l.ids, key: l.batch, look: { project: l.app.name, at: ctx.now(), ...(l.of == null ? {} : { of: l.of }), ...what }, ...(costUsd ? { costUsd } : {}) });
    delete ctx.state.looks[key];
    ctx.save();
    ctx.moved?.(l.chat);
  };
  let r;
  try {
    r = await ctx.look({
      key, account: "owner", chat: l.chat, app: String(l.app.id), issues: l.issues.map(({ plan: _p, key: _k, sheet: _s, ...i }) => i), messages: threadOf(ctx.state.messages, l),
      ...(instructionsOf(ctx.group(l.chat)) ? { instructions: instructionsOf(ctx.group(l.chat)) } : {}),
    });
  } catch (e) {
    if (ctx.stopping()) return;
    const why = e.why || short(e.message, 200);
    if (e.retry && ctx.now() - l.at < GIVE_UP_MS) {
      ctx.log(`look ${l.chat} (${l.app.name}): ${short(e.message, 200)}; asking again`);
      l.nextAt = ctx.now() + RETRY_MS;
      ctx.save();
      return;
    }
    ctx.log(`error look ${l.chat} (${l.app.name}): ${short(e.message, 300)}`);
    settle({ error: /[.!?]$/.test(why) ? why : `${why}.` });
    await briefs(l, ctx);
    return;
  }
  if (ctx.stopping()) return;
  const text = String(r.text ?? "").trim();
  const reply = String(r.reply ?? "").trim();
  const costUsd = Number(r.costUsd) || 0;
  settle({ text, ...(reply ? { reply } : {}), items: Array.isArray(r.items) ? r.items : [] }, costUsd);
  ctx.log(`look ${l.chat} (${l.app.name}): ${(r.items ?? []).map((i) => i.kind).join(", ") || "no items"} ($${costUsd.toFixed(3)})`);
  if (text) await ctx.ping(lookMessage({ chat: l.chat, project: l.app.name, who: [...new Set(l.issues.map((i) => i.who).filter(Boolean))], text, reply, cockpitUrl: ctx.cfg.cockpitUrl })).catch(() => {});
}

// Nobody looked: a real piece of work still reaches its project, in the words it came in.
async function briefs(l, ctx) {
  for (const i of l.issues.filter((x) => x.plan)) {
    try {
      const r = await ctx.brief({
        key: i.key, account: "owner", chat: l.chat, project: l.app.name, from: i.who || l.chat, title: i.plan.title || short(i.problem, 100), problem: i.problem, wants: "", questions: i.plan.questions,
        said: said(ctx.state.messages, l).slice(-30).map(({ at, sender, text }) => ({ at, sender, text })), ...(i.sheet ? { sheet: i.sheet } : {}),
      });
      ctx.log(`look ${l.chat} (${l.app.name}): ${r.sent ? "sent the project a brief instead" : "no brief sent, the project isn't in the directory"}`);
    } catch (e) { ctx.log(`error look ${l.chat} (${l.app.name}): no brief sent either: ${short(e.message, 200)}`); }
  }
}
