import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GIVE_UP_MS, RETRY_MS, THREAD, addLooks, looksReady, threadOf } from "../lib/looks.mjs";
import { emptyState, normalizeState, renameChat } from "../lib/state.mjs";
import { plainOf } from "../lib/telegram.mjs";

const PORTAL = { id: 1, name: "Quote portal" };
const CHAT = { name: "Ops", context: "Dana is the client." };
const msg = (id, ts, o = {}) => ({ id, group: "Ops", ts, seenAt: ts, sender: "Dana", text: `text ${id}`, links: [], out: false, ...o });
const issue = (o = {}) => ({ kind: "issue", problem: "The export fails", who: "Dana", app: PORTAL, no: 13, sheet: "s", sheetName: "Backlog", tab: "Issues", url: "https://docs.example/13", ...o });

function world(answers) {
  const w = { now: 1000, asked: [], briefs: [], lines: [], pings: [], logs: [], moved: 0, saves: 0, stop: false };
  w.state = emptyState();
  w.state.messages = [msg("m1", 1), msg("m2", 2, { out: true, sender: "~ alex", text: "On it" }), msg("m3", 3, { links: ["https://q.example/1"] })];
  w.ctx = {
    state: w.state, now: () => w.now, group: (n) => (n === "Ops" ? CHAT : null), cfg: { cockpitUrl: "https://mana.example.com" },
    look: async (b) => { w.asked.push(b); const a = answers.length > 1 ? answers.shift() : answers[0]; if (a instanceof Error) throw a; return a; },
    brief: async (b) => { w.briefs.push(b); return { ok: true, sent: true }; },
    record: (kind, line) => w.lines.push(line), ping: async (m) => { w.pings.push(plainOf(m.html)); }, log: (l) => w.logs.push(l), save: () => { w.saves++; }, stopping: () => w.stop, moved: () => { w.moved++; },
  };
  w.add = (issues) => addLooks(w.state, CHAT, { key: "k1", ids: ["m1", "m3"], issues }, w.now);
  return w;
}
const fails = (message, o) => Object.assign(new Error(message), { retry: false, started: true, why: "", ...o });

test("a look per project: asked with the chat's messages, its words told, and a line for the page", async () => {
  const w = world([{ ok: true, text: "It's there already.", reply: "Under Settings.", items: [{ n: 1, kind: "exists", says: "x" }], costUsd: 0.4 }]);
  assert.equal(w.add([issue(), issue({ no: 7, known: true, answer: "Use the menu" }), issue({ app: { id: 2, name: "Booking site" }, plan: { title: "t" } }), issue({ app: undefined }), issue({ asked: true }), issue({ closes: true, updated: true })]), 2);
  assert.deepEqual(await looksReady(w.ctx), { nextAt: Infinity });
  assert.equal(w.asked.length, 2);
  const [b] = w.asked;
  assert.deepEqual([b.key, b.account, b.chat, b.app, b.instructions], ["k1:1", "owner", "Ops", "1", "Dana is the client."]);
  assert.deepEqual(b.issues, [{ n: 1, problem: "The export fails", who: "Dana", no: "13" }, { n: 2, problem: "The export fails", who: "Dana", no: "7", known: { no: "7", answer: "Use the menu" } }]);
  // Alex's own under his full name, whatever WhatsApp calls him: the reply is written as he writes.
  assert.deepEqual(b.messages, [{ id: "m1", at: 1, sender: "Dana", text: "text m1" }, { id: "m2", at: 2, sender: "Alex Morgan", text: "On it" }, { id: "m3", at: 3, sender: "Dana", text: "text m3\nhttps://q.example/1" }]);
  assert.equal("plan" in w.asked[1].issues[0], false);
  assert.deepEqual(w.lines[0], { at: new Date(1000).toISOString(), group: "Ops", ids: ["m1", "m3"], key: "k1", look: { project: "Quote portal", at: 1000, text: "It's there already.", reply: "Under Settings.", items: [{ n: 1, kind: "exists", says: "x" }] }, costUsd: 0.4 });
  assert.equal(w.pings[0], "Quote portal: It's there already.\n\nA reply for Dana\nUnder Settings.");
  assert.deepEqual([w.state.looks, w.moved], [{}, 2]);
});

test("the chat's last messages, and always the batch's own", () => {
  const all = Array.from({ length: 200 }, (_, i) => msg(`m${i}`, i + 1));
  const got = threadOf([...all, msg("x", 500, { group: "Other" })], { chat: "Ops", ids: ["m3", "m199"] });
  assert.deepEqual([got.length, got[0].id, got[1].id, got.at(-1).id], [THREAD + 1, "m3", "m160", "m199"]);
  const big = threadOf(all, { chat: "Ops", ids: all.slice(0, 100).map((m) => m.id) });
  assert.deepEqual([big.length, big[0].id, big.at(-1).id], [100, "m0", "m99"], "never more than the cockpit takes");
});

test("the cockpit busy or away: asked again with the same key, over a restart too, and given up on in the end", async () => {
  const w = world([fails("the cockpit said 503: still looking into something else", { retry: true, started: false, why: "still looking into something else" }), { ok: true, text: "Done.", items: [] }]);
  w.add([issue()]);
  assert.deepEqual(await looksReady(w.ctx), { nextAt: 1000 + RETRY_MS });
  assert.deepEqual([w.lines.length, w.pings.length], [0, 0]);
  // A restart: the state is read back, and the chat has another name by then.
  Object.assign(w.state, normalizeState(JSON.parse(JSON.stringify(w.state))));
  renameChat(w.state, "Ops", "Ops team");
  w.now += RETRY_MS;
  await looksReady(w.ctx);
  assert.deepEqual([w.asked.map((b) => b.key), w.asked[1].chat], [["k1:1", "k1:1"], "Ops team"]);
  assert.equal(w.lines.length, 1);

  const g = world([fails("the cockpit didn't answer (ECONNREFUSED)", { retry: true, started: null, why: "Mana's cockpit isn't answering" })]);
  g.add([issue()]);
  while ((await looksReady(g.ctx)).nextAt !== Infinity) g.now += RETRY_MS;
  assert.ok(g.now - 1000 >= GIVE_UP_MS);
  assert.deepEqual(g.lines[0].look, { project: "Quote portal", at: g.now, error: "Mana's cockpit isn't answering." });
});

test("a look that failed for good: said on the page, and a real piece of work still reaches its project", async () => {
  const w = world([fails("the cockpit said 409: 12 looks in a day is the most", { why: "12 looks in a day is the most" })]);
  w.add([issue({ plan: { title: "Export as CSV", questions: "Which columns?" } }), issue({ no: 14, problem: "A typo" })]);
  await looksReady(w.ctx);
  assert.deepEqual([w.asked.length, w.lines[0].look.error, w.pings.length], [1, "12 looks in a day is the most.", 0]);
  assert.equal(w.briefs.length, 1);
  const { said, ...b } = w.briefs[0];
  assert.deepEqual(b, { key: "Ops#13", account: "owner", chat: "Ops", project: "Quote portal", from: "Dana", title: "Export as CSV", problem: "The export fails", wants: "", questions: "Which columns?", sheet: { no: "13", name: "Backlog", tab: "Issues", link: "https://docs.example/13" } });
  assert.deepEqual(said.map((m) => m.sender), ["Dana", "Dana"]);
});

test("a stop in the middle leaves it for the next start", async () => {
  const w = world([{ ok: true, text: "x" }]);
  w.add([issue()]);
  w.ctx.look = async () => { w.stop = true; return { ok: true, text: "x" }; };
  await looksReady(w.ctx);
  assert.deepEqual([Object.keys(w.state.looks), w.lines.length], [["k1:1"], 0]);
});
