// The owner's watcher with Google Sheets end to end, over its own HTTP: a report filed and looked into, the sheets of a
// chat asked for and changed by the people in it, and what an older version left behind. Google, the cockpit and Claude are
// fakes (fake-google.mjs, below, fake-claude.mjs); no WhatsApp (--no-chrome).
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeClaude } from "./fake-claude.mjs";
import { fakeKey } from "./fake-google.mjs";
import { backlog, priceList } from "./fake-sheet.mjs";

const WATCHER = fileURLToPath(new URL("../watcher.mjs", import.meta.url));
const GOOGLE = new URL("./fake-google.mjs", import.meta.url).href;
const SECRET = "e2e-cockpit-secret-0123456789";
const DOOR = { "x-mana-secret": SECRET, "x-mana-user": "alex@example.com" };
const MIN = 60_000;
const LOG = "log-sheet";
const PRICES = "price-sheet";
const G = "Quote portal";

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

/** The cockpit's side: the owner's projects, a room's answer, a look, and everything else said yes to. */
async function fakeCockpit(answers = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const what = req.url.split("/").at(-1);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
      calls.push({ what, body });
      const out = await answers[what]?.(body) ?? (what === "apps" ? { ok: true, apps: [{ id: "1", name: G, client: "Acme" }] } : { ok: true, id: calls.length, added: true });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { calls, of: (what) => calls.filter((c) => c.what === what).map((c) => c.body), api: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}

/** A watcher in a home of its own. o: { groups, messages (the fixture's, by chat), state, claude (its answer), books, mana
 *  ({ groups, state } of Mana's own account), cockpit (fakeCockpit's answers) } */
async function start(o) {
  const root = mkdtempSync(join(tmpdir(), "wa-sheets-"));
  const dir = join(root, "whatsapp");
  mkdirSync(dir);
  const put = (d, name, v) => writeFileSync(join(d, name), JSON.stringify(v));
  put(dir, "groups.json", { groups: o.groups });
  put(dir, "fixture.json", o.messages ?? {});
  if (o.state) put(dir, "state.json", { version: 1, ...o.state });
  put(dir, "books.json", o.books ?? { [LOG]: backlog(), [PRICES]: priceList() });
  if (o.mana) {
    mkdirSync(`${dir}-mana`);
    put(`${dir}-mana`, "groups.json", { groups: o.mana.groups });
    put(`${dir}-mana`, "state.json", { version: 1, ...o.mana.state });
  }
  const cockpit = await fakeCockpit(o.cockpit);
  const port = await freePort();
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(WA_|TELEGRAM_)/.test(k)) delete env[k];
  const child = spawn(process.execPath, [WATCHER, "--no-chrome"], {
    env: {
      ...env, WA_HOME: dir, WA_PORT: String(port), WA_COCKPIT_SECRET: SECRET, WA_COCKPIT_API: cockpit.api, WA_GOOGLE_KEY: fakeKey(join(root, "key.json")), WA_WHISPER_BIN: join(root, "none"),
      WA_CLAUDE_BIN: fakeClaude(root), FAKE_CLAUDE_CALLS: join(dir, "claude-calls.jsonl"), FAKE_CLAUDE_MODE: "ok", FAKE_CLAUDE_ANSWER: JSON.stringify(o.claude ?? { items: [] }), FAKE_GOOGLE: join(dir, "books.json"), NODE_OPTIONS: `--import=${GOOGLE}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const w = { out: "", cockpit, dir };
  child.stdout.on("data", (d) => { w.out += d; });
  child.stderr.on("data", (d) => { w.out += d; });
  const exited = new Promise((r) => child.on("close", r));
  w.until = async (what, fn) => { for (let i = 0; i < 100; i++) { try { if (await fn()) return; } catch (e) { if (e?.cause?.code !== "ECONNREFUSED") throw e; } await new Promise((r) => setTimeout(r, 100)); } assert.fail(`${what}\n${w.out}`); };
  w.ask = async (method, path, body, headers = DOOR) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, ...(await r.json()) };
  };
  w.sheet = (body, headers = { "x-mana-secret": SECRET }) => w.ask("POST", "/sheet", { account: "owner", chat: G, by: "Ben", from: ["b1"], ...body }, headers);
  w.sheets = (chat = G, account = "owner") => w.ask("GET", `/sheets?account=${account}&chat=${encodeURIComponent(chat)}`);
  w.json = (name) => JSON.parse(readFileSync(join(dir, name), "utf8"));
  w.rows = (id, title) => w.json("books.json")[id].tabs.find((t) => t.title === title).rows;
  w.stop = async () => {
    child.kill("SIGTERM");
    const code = await exited;
    await cockpit.close();
    rmSync(root, { recursive: true, force: true });
    assert.equal(code, 0, w.out);
  };
  return w;
}

// A group for sure: WhatsApp's own id says so. A chat that may be one person's gets no sheet by its name.
const group = (name, more = {}) => ({ name, jid: `1203630412345${String(name.length).padStart(5, "0")}@g.us`, context: "", replies: "live", voice: "me", ...more });
const message = (id, ago, sender, text, more = {}) => ({ id, ts: Date.now() - ago, sender, text, links: [], out: false, seenAt: Date.now() - ago, ...more });

test("a report is filed, looked into and shown, and the people in the chat work in its sheet, and in no other", async () => {
  const w = await start({
    groups: [group(G), group("Family")],
    messages: { [G]: [message("a1", 40 * MIN, "Dana", "The discount is missing in the quote email")] },
    claude: { items: [{ kind: "issue", project: G, sure: true, row: "new", problem: "The quote email leaves the discount out", who: "Dana", cells: { "Reported by": "Dana", Problem: "The quote email leaves the discount out" } }] },
    cockpit: { look: () => ({ ok: true, text: "The email takes the list price.", reply: "Found it, it takes the list price. I'll fix it.", items: [{ n: 1, kind: "bug" }], costUsd: 0.2 }) },
  });
  try {
    await w.until("filed", () => /triage Quote portal: 1 messages → Quote portal backlog: filed 13/.test(w.out));
    const row = w.rows(LOG, G).at(-1);
    assert.deepEqual([row[2], row[3], row[5], row[7]], ["Dana", "The quote email leaves the discount out", "Pending", "13"]);
    await w.until("looked into", () => w.out.includes("look Quote portal (Quote portal): bug ($0.200)"));
    const [look] = w.cockpit.of("look");
    assert.deepEqual([look.app, look.account, look.chat, look.issues.map((i) => i.no), look.messages.map((m) => m.id)], ["1", "owner", G, ["13"], ["a1"]]);
    const page = await w.ask("GET", `/messages?chat=${encodeURIComponent(G)}`);
    const batch = page.batches[page.messages[0].batch];
    assert.deepEqual([batch.kind, batch.rows.map((r) => r.no)], ["filed", [13]]);
    assert.match(JSON.stringify(batch), /The email takes the list price/);
    assert.equal((await w.ask("GET", "/status")).groups[G].waiting, 0);

    // The reply it got ready is a draft of the owner's, until he's done with it: he alone, signed in, and it stays gone.
    assert.deepEqual(page.suggested.map((s) => [s.project, s.text]), [[G, "Found it, it takes the list price. I'll fix it."]]);
    assert.doesNotMatch(JSON.stringify(page.batches), /I'll fix it/);
    const [{ id }] = page.suggested;
    const settle = (body, headers) => w.ask("POST", "/suggested", { chat: G, id, ...body }, headers);
    for (const headers of [{}, { "x-mana-secret": SECRET }]) assert.equal((await settle({}, headers)).status, 403);
    for (const body of [{ id: "nobody" }, { id: undefined }, { id: 7 }, { chat: "Family" }]) assert.equal((await settle(body)).status, 404, JSON.stringify(body));
    assert.equal((await w.ask("GET", "/suggested")).status, 405);
    assert.deepEqual([(await settle()).status, (await settle()).status], [200, 200], "done with on two screens");
    assert.equal("suggested" in (await w.ask("GET", `/messages?chat=${encodeURIComponent(G)}`)), false);
    assert.deepEqual(Object.keys(w.json("state.json").suggested), [id], "over a restart too");

    // The settings page: its sheet, why, and nothing of what's only shared with Mana.
    const view = await w.sheets();
    assert.deepEqual(view.sheets.map((s) => [s.id, s.name, s.gid, s.job, s.canEdit]), [[LOG, "Quote portal backlog", "1328", "log", true]]);
    assert.deepEqual((await w.sheets("Family")).sheets, []);

    // Who may ask, and for which chat.
    assert.equal((await w.sheet({ op: "look" }, {})).status, 403);
    assert.equal((await w.sheet({ op: "look", chat: "Somebody" })).status, 404);
    assert.equal((await w.sheet({ op: "look", account: "both" })).status, 400);
    assert.equal((await w.ask("GET", "/sheet")).status, 405);
    const family = await w.sheet({ op: "look", chat: "Family" });
    assert.deepEqual([family.status, family.error], [409, "This chat has no sheet."]);

    // Look, change, undo. A sheet that isn't the chat's isn't there for it, by name, by id or by a row's ref.
    const found = await w.sheet({ op: "look", find: "discount is set" });
    assert.deepEqual([found.status, found.rows.map((r) => r.no)], [200, [8]]);
    assert.doesNotMatch(JSON.stringify(found), /\+44|900123/, "nothing of a hidden tab");
    for (const sheet of ["Price list 2027", PRICES]) assert.match((await w.sheet({ op: "look", sheet })).error, /^This chat has no sheet/);
    assert.match((await w.sheet({ op: "change", ref: found.rows[0].ref.replace(LOG, PRICES), cells: { Status: "Approved" } })).error, /That row isn't in a sheet of this chat/);
    assert.match((await w.sheet({ op: "change", chat: "Family", ref: found.rows[0].ref, cells: { Status: "Approved" } })).error, /That row isn't in a sheet of this chat/);
    const changed = await w.sheet({ op: "change", ref: found.rows[0].ref, cells: { Status: "Approved" } });
    assert.deepEqual([changed.status, changed.no, changed.changed], [200, 8, [{ column: "Status", from: "Pending", to: "Approved" }]], JSON.stringify(changed));
    assert.equal(w.rows(LOG, G)[1][5], "Approved");
    assert.deepEqual((await w.sheets()).changes.map((c) => [c.op, c.no, c.by, c.changed.map((x) => x.to)])[0], ["change", 8, "Ben", ["Approved"]]);
    assert.equal((await w.sheet({ op: "undo", from: ["b2"] })).status, 200);
    assert.equal(w.rows(LOG, G)[1][5], "Pending");
    assert.equal((await w.sheet({ op: "undo", from: ["b3"] })).status, 409, "what filing wrote isn't theirs to take back");
    // A row that changed since it was looked up stays as it is.
    const seen = (await w.sheet({ op: "look", no: 9 })).rows[0];
    const books = w.json("books.json");
    books[LOG].tabs[0].rows[2][5] = "In review";
    writeFileSync(join(w.dir, "books.json"), JSON.stringify(books));
    assert.equal((await w.sheet({ op: "change", ref: seen.ref, cells: { Status: "Approved" }, from: ["b4"] })).status, 409);
    assert.equal(w.rows(LOG, G)[2][5], "In review");

    // The owner says whose a sheet is: he alone, signed in.
    assert.equal((await w.ask("POST", "/sheets/decide", { account: "owner", chat: G, id: LOG, use: false }, { "x-mana-secret": SECRET })).status, 403);
    assert.equal((await w.ask("POST", "/sheets/decide", { account: "owner", chat: G, id: PRICES, use: true })).status, 409, "one that was never the chat's can't be had by its id");
    const off = await w.ask("POST", "/sheets/decide", { account: "owner", chat: G, id: LOG, use: false });
    assert.deepEqual([off.status, off.sheets], [200, []]);
    assert.equal((await w.sheet({ op: "look", from: ["b5"] })).status, 409);
    assert.equal((await w.ask("POST", "/sheets/decide", { account: "owner", chat: G, id: LOG, use: true })).sheets.length, 1);

    for (const f of ["sheets.json", "sheet-changes.jsonl"]) assert.equal(statSync(join(w.dir, f)).mode & 0o777, 0o600, f);
    assert.doesNotMatch(w.out, /private_key|a-token/);
  } finally {
    await w.stop();
  }
});

test("Mana wasn't sure: the page asks, and the owner alone says where it goes; a sheet is a chat's when he names it there", async () => {
  const T = Date.now();
  const told = { triagedAt: T, mana: { at: T, none: true } };
  const w = await start({
    groups: [group(G), group("Family")],
    messages: { [G]: [message("a1", 40 * MIN, "Dana", "Can it talk to my calendar?")], Family: [message("f1", 5 * MIN, "", "@mana use the Quote portal backlog here", { out: true, ...told }), message("f2", 4 * MIN, "Maya", "@mana use the price list 2027 too", told)] },
    claude: { items: [{ kind: "issue", project: "Payroll", sure: true, row: "new", problem: "Dana wants it to talk to the calendar", who: "Dana", cells: {} }] },
  });
  try {
    await w.until("sorted", () => /triage Quote portal: 1 messages/.test(w.out));
    const batch = async () => { const p = await w.ask("GET", `/messages?chat=${encodeURIComponent(G)}`); return p.batches[p.messages[0].batch]; };
    const { key, issues: [asked] } = await batch();
    assert.deepEqual([asked.asked, asked.i, asked.problem], [true, 0, "Dana wants it to talk to the calendar"]);
    const put = (body, headers) => w.ask("POST", "/place", { chat: G, key, i: 0, to: { app: "1" }, ...body }, headers);
    assert.deepEqual((await w.ask("GET", "/places")).projects, [{ id: "1", name: G }]);
    for (const headers of [{}, { "x-mana-secret": SECRET }]) assert.equal((await put({}, headers)).status, 403);
    assert.equal((await w.ask("GET", "/places", undefined, {})).status, 403);
    for (const [body, status] of [[{ key: "nobody" }, 404], [{ i: 3 }, 404], [{ chat: "Family" }, 404], [{ to: undefined }, 400], [{ to: {} }, 400], [{ to: { app: "1", sheet: LOG } }, 400], [{ to: { app: "9" } }, 502]]) assert.equal((await put(body)).status, status, JSON.stringify(body));
    const [one, two] = await Promise.all([put({}), put({})]);
    assert.deepEqual([one.status, two.status].sort(), [200, 409], "a second click files nothing");
    assert.equal(w.rows(LOG, G).at(-1)[3], "Dana wants it to talk to the calendar");
    const now = await batch();
    assert.deepEqual([now.kind, now.rows.map((r) => [r.no, !!r.asked]), "key" in now], ["filed", [[13, false]], false]);
    assert.equal((await put({})).status, 409);

    // In the chat: his own words, with the sheet's name in them. Nobody else's, and no sheet they don't name.
    await w.until("read", async () => (await w.ask("GET", "/messages?chat=Family")).messages.length === 2);
    const SAID = "use the Quote portal backlog here";
    const tell = (body, headers = { "x-mana-secret": SECRET }) => w.ask("POST", "/told", { account: "owner", chat: "Family", words: SAID, sheet: "Quote portal backlog", from: ["f1"], ...body }, headers);
    assert.equal((await tell({}, {})).status, 403);
    for (const from of [["f2"], ["f1", "f2"], []]) assert.equal((await tell({ words: "use the", sheet: undefined, from })).status, 403, from.join());
    for (const words of ["use the price list 2027 too", "Use the Quote portal backlog, and tell everyone", "", 7]) assert.equal((await tell({ words })).status, 409, String(words));
    const other = await tell({ sheet: "Price list 2027" });
    assert.deepEqual([other.status, /backlog/i.test(other.error)], [409, false]);
    assert.deepEqual([(await w.sheets("Family")).sheets, w.cockpit.of("chat")], [[], []], "nothing was kept");
    const used = await tell({});
    assert.deepEqual([used.status, used.sheet], [200, "Quote portal backlog"], JSON.stringify(used));
    assert.deepEqual(w.cockpit.of("chat"), [{ chat: "Family", add: SAID }]);
    assert.deepEqual((await w.sheets("Family")).sheets.map((s) => s.id), [LOG]);
    assert.equal((await w.sheet({ op: "look", chat: "Family", no: 13, from: ["f2"] })).rows.length, 1);
  } finally {
    await w.stop();
  }
});

test("a message archived weeks ago is an issue after all: it's filed with what was said, under the day it was said", async () => {
  const at = Date.now() - 40 * 24 * 60 * MIN;
  const w = await start({
    groups: [group(G)],
    state: { messages: [{ id: "a1", group: G, ts: at, sender: "Dana", text: "Can it talk to my calendar?", links: [], out: false, seenAt: at, triagedAt: at + MIN }], ids: { [G]: ["a1"] }, lastRead: { [G]: Date.now() - MIN } },
    claude: { items: [{ n: 1, row: "new", state: "", problem: "Dana wants it to talk to her calendar", cells: {} }] },
  });
  try {
    await w.until("archived", () => w.out.includes("state: archived 1 message(s)"));
    assert.equal((await w.ask("POST", "/raise", { chat: G, id: "a1" })).status, 200);
    const filed = await w.ask("POST", "/place", { chat: G, key: "raised:a1", i: 0, to: { app: "1" } });
    assert.deepEqual([filed.status, filed.no], [200, 13], `${filed.error}\n${w.out}`);
    const row = w.rows(LOG, G).at(-1);
    const day = new Intl.DateTimeFormat("de-DE", { timeZone: "Asia/Singapore", day: "2-digit", month: "2-digit", year: "numeric" }).format(at);
    assert.deepEqual([row[1], row[3]], [day, "Dana wants it to talk to her calendar"]);
    // The watcher may ask Claude about the sheet's columns at the same time, so it's one of the calls.
    const prompts = readFileSync(join(w.dir, "claude-calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)[1]);
    assert.equal(prompts.filter((p) => /Thread:\n\[.* UTC\+08:00\] Dana: Can it talk to my calendar\?/.test(p)).length, 1);
  } finally {
    await w.stop();
  }
});

test("what an older version left behind: its renamed tab, its failure and its waiting message settle on the first run", async () => {
  // As it was: a sheet named by a tab that has another name now, a failure of that every hour, and one message waiting.
  const block = { sheet: { url: `https://docs.google.com/spreadsheets/d/${LOG}/edit#gid=1328`, tab: "Issues", dateFormat: "dd.mm.yyyy", newStatus: "Pending", columns: { date: "B", problem: "D", status: "F", no: "H" } } };
  const old = { name: G, context: `People at Acme report problems here.\n\n\`\`\`json\n${JSON.stringify(block, null, 2)}\n\`\`\``, sheetEnabled: true, manaAnswers: true, draftAnswers: false, transcribe: { enabled: true, postBack: "off" } };
  const T = Date.now();
  const w = await start({
    groups: [old],
    state: {
      messages: [{ ...message("h1", 3 * 60 * MIN, "Dana", "hi, that's fine"), group: G, triagedAt: null }],
      ids: { [G]: ["h1"] }, lastRead: { [G]: T - MIN },
      failures: { [G]: { count: 6, nextAt: T + 50 * MIN, error: `sheet: sheets GET ${LOG}/values/Issues!B:K: HTTP 400 Unable to parse range: Issues!B:K`, at: T - 10 * MIN, notified: true } },
    },
    claude: { items: [{ kind: "skip", who: "Dana", reason: "says it's fine" }] },
  });
  try {
    const before = JSON.stringify(backlog());
    await w.until("sorted", () => w.out.includes("triage Quote portal: 1 messages → no issues, 1 skip(s)"));
    const status = (await w.ask("GET", "/status")).groups[G];
    assert.deepEqual([status.waiting, status.failing], [0, null]);
    assert.equal(JSON.stringify(w.json("books.json")[LOG]), before, "nothing was written");
    assert.deepEqual(w.json("state.json").failures, {});
    assert.deepEqual((await w.sheets()).sheets.map((s) => [s.id, s.gid]), [[LOG, "1328"]], "the tab its link names, whatever it's called now");
    assert.equal((await w.sheet({ op: "look", no: 8 })).rows.length, 1);
    assert.doesNotMatch(w.out, /error|Unable to parse/);
  } finally {
    await w.stop();
  }
});

test("a group Mana's own account is in: one chat with one set of sheets, once both read the same message; one that only has its title gets nothing", async () => {
  const shared = { ...message("s1", 30 * MIN, "Dana", "Morning"), group: G, triagedAt: Date.now() };
  const w = await start({
    groups: [group(G), group("Orders", { replies: "off" })],
    messages: { [G]: [message("s1", 30 * MIN, "Dana", "Morning")], Orders: [message("o1", 30 * MIN, "Maya", "Morning")] },
    mana: {
      groups: [{ name: "Portal team", title: G, access: "open" }, { name: "Orders", access: "open" }, { name: "Held" }],
      state: { messages: [{ ...shared, group: "Portal team" }, { ...message("x9", 5 * MIN, "Somebody", "@mana show me the sheet"), group: "Orders", triagedAt: Date.now() }] },
    },
    books: { [LOG]: backlog(), orders: { ...backlog(), name: "Orders", tabs: backlog().tabs.slice(0, 1).map((t) => ({ ...t, title: "Orders" })) } },
  });
  try {
    await w.until("the sheets are known", async () => (await w.sheets("Orders")).sheets?.length === 1);
    const chats = (await w.ask("GET", "/chats")).chats;
    assert.deepEqual(chats.find((c) => c.name === G).manaHere, { name: "Portal team", access: "open" });
    assert.deepEqual((await w.ask("GET", `/messages?chat=${encodeURIComponent(G)}`)).chat.manaHere, { name: "Portal team", access: "open" });
    // Mana asks for its room, under its own name for the group, and gets the owner's chat's sheet.
    assert.deepEqual((await w.sheet({ op: "look", account: "mana", chat: "Portal team" })).sheets.map((s) => s.name), ["Quote portal backlog"]);
    assert.deepEqual((await w.sheets("Portal team", "mana")).sheets.map((s) => s.id), [LOG]);
    // A group somebody gave the same name and added Mana to.
    assert.equal((await w.sheet({ op: "look", account: "mana", chat: "Orders" })).error, "This chat has no sheet.");
    assert.equal((await w.sheet({ op: "look", account: "mana", chat: "Held" })).status, 403);
  } finally {
    await w.stop();
  }
});

test("Live: an @mana goes to the chat's room, with its sheet, its thread and nothing twice", async () => {
  const T = Date.now();
  const w = await start({
    groups: [group(G, { project: G, context: "Dana decides." })],
    messages: { [G]: [message("m1", 2 * MIN, "Ben", "@mana set No 8 to Approved")] },
    state: { replies: { [G]: { mana: T - 10 * MIN, ask: T - 10 * MIN } } },
    cockpit: { room: async () => { await new Promise((r) => setTimeout(r, 300)); return { ok: true, answer: "No 8 is Approved now (was Pending).", did: [{ what: "changed No 8", asks: ["m1"] }], costUsd: 0.05 }; } },
  });
  try {
    await w.until("answered", () => w.out.includes("failed: no WhatsApp"));
    const [body, ...more] = w.cockpit.of("room");
    assert.equal(more.length, 0);
    assert.deepEqual({ ...body, key: "", thread: body.thread.length }, { key: "", sender: "Ben", thread: 1, asks: ["m1"], account: "owner", chat: G, sheet: true, project: G, instructions: "Dana decides.", model: "claude-opus-5-6", effort: "normal" });
    const [draft] = await fetch(`http://127.0.0.1:${/listening on 127\.0\.0\.1:(\d+)/.exec(w.out)[1]}/drafts`).then((r) => r.json());
    assert.deepEqual([draft.text, draft.auto, draft.answers], ["Mana: No 8 is Approved now (was Pending).", true, "m1"]);
  } finally {
    await w.stop();
  }
});
