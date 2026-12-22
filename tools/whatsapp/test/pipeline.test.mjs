import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { triageReady, triageThread, MAX_THREAD } from "../lib/pipeline.mjs";
import { emptyState, mergeRead, canTriage, PAUSE_MS } from "../lib/state.mjs";
import { sheetOf } from "../lib/sheet-config.mjs";
import { colIndex, colLetter } from "../lib/triage.mjs";
import { ANSWER } from "./fake-claude.mjs";
import { plainOf } from "../lib/telegram.mjs";
import { triageKey } from "../lib/notices.mjs";

const GROUP = JSON.parse(readFileSync(new URL("../groups.example.json", import.meta.url), "utf8")).groups[0];
const SHEET = sheetOf(GROUP); // the example's sheet block: the Issues tab, columns B to K
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 7, 2, 0); // 10:00 in Singapore

// The example's Issues tab, cells from column A (empty in every row): its header row, No 11 closed in November and
// No 12 open since 5 December.
const nudgeTab = () => [
  ["", "Tarih", "İşletme", "Kim", "Sorun", "Örnek", "Durum", "Sonuç", "No", "Claude", "Alex"],
  ["", "20.11.2026", "ES", "Elif", "Ödeme linki açılmıyor", "", "Çözüldü", "Link yenilendi", "11", "1. Linki yenile", ""],
  ["", "05.12.2026", "EI", "Murat", "Form gönderilmiyor", "https://forms.example/a", "Bekliyor", "", "12", "1. Form loglarına bak", ""],
];

// The sheets client over a tab kept as the Sheets API keeps it (w.tab: rows from row 1, cells from column A).
function fakeSheets(w) {
  const span = (range) => {
    const m = /!([A-Z]+):([A-Z]+)$/.exec(range);
    return m ? [colIndex(m[1]), colIndex(m[2])] : [0, Infinity];
  };
  return {
    read: async (id, range) => {
      w.reads.push({ id, range });
      if (w.readError) throw new Error(w.readError);
      const [a, b] = span(range);
      return w.tab.map((r) => r.slice(a, b + 1));
    },
    batchUpdate: async (id, data) => {
      w.updates.push({ id, data });
      w.order.push("update");
      for (const { range, values } of data) {
        const [, col, row] = /!([A-Z]+)(\d+)$/.exec(range);
        w.tab[Number(row) - 1][colIndex(col)] = values[0][0];
      }
    },
    append: async (id, range, rows) => {
      if (w.appendError) throw new Error(w.appendError);
      w.appends.push({ id, range, rows });
      w.order.push("append");
      const [a] = span(range);
      const at = w.tab.length + 1;
      for (const r of rows) w.tab.push([...new Array(a).fill(""), ...r]);
      return `${range.slice(0, range.lastIndexOf("!"))}!${colLetter(a)}${at}:${colLetter(a + rows[0].length - 1)}${at + rows.length - 1}`;
    },
  };
}

// A world of fakes around one state: Claude answers with `answer`, the sheet is `tab`.
// The cockpit's two routes as dashboard/src/lib/whatsapp-actions.ts keeps them: one task and one note per issue key.
// fail: how many calls in a row fail before one answers (retry: true, as a restart would), or "always" (a 403).
function fakeCockpit(w) {
  const keys = new Map();
  let tasks = 0;
  const answer = (kind, body) => {
    w.cockpitCalls.push({ kind, body });
    if (w.cockpitFail === "always") throw Object.assign(new Error("the cockpit said 403: only the WhatsApp watcher"), { retry: false });
    if (w.cockpitFail > 0) { w.cockpitFail--; throw Object.assign(new Error("the cockpit didn't answer (ECONNREFUSED)"), { retry: true }); }
    const had = keys.get(body.key) ?? {};
    if (kind === "task") {
      if (had.task) return { ok: true, id: had.task, added: false };
      keys.set(body.key, { ...had, task: 500 + tasks++ });
      return { ok: true, id: keys.get(body.key).task, added: true };
    }
    if (had.note) return { ok: true, name: had.note, added: false, appended: !!body.section };
    keys.set(body.key, { ...had, note: `note-${body.key.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.md` });
    return { ok: true, name: keys.get(body.key).note, added: true, appended: false };
  };
  return { task: async (b) => answer("task", b), note: async (b) => answer("note", b) };
}

function world({ answer = ANSWER, claudeError = null, appendError = null, tab = nudgeTab(), sheets = true, dry = false, cockpit = true } = {}) {
  const w = { now: T0 + 30 * MIN, calls: [], appends: [], updates: [], order: [], reads: [], pings: [], buttons: [], records: [], logs: [], saves: 0, tab, appendError, readError: null, cockpitCalls: [], cockpitFail: 0, waits: [], cards: [] };
  w.ctx = {
    state: emptyState(),
    cfg: { claudeBin: "claude", model: "m", capUsd: 0.6, notesCapUsd: 1.2, mcpConfig: "", quietMs: 15 * MIN, cockpitUrl: "https://app.example.com" },
    cockpit: cockpit ? fakeCockpit(w) : null,
    noCockpit: "no WA_COCKPIT_SECRET",
    sleep: async (ms) => { w.waits.push(ms); },
    now: () => w.now,
    runTriage: async (opts) => { w.calls.push(opts); return claudeError ? { error: claudeError, costUsd: 0.01 } : { answer: typeof answer === "string" ? answer : JSON.stringify(answer), costUsd: 0.02 }; },
    sheets: sheets ? fakeSheets(w) : null,
    noSheets: "no Google key at /k.json",
    dry,
    // Telegram's messages as Alex reads them (bold as *…*), their buttons apart.
    ping: async (msg) => { w.pings.push(plainOf(msg.html, { bold: "*" })); w.buttons.push(msg.buttons); return { ok: true }; },
    record: (kind, line) => w.records.push({ kind, line }),
    save: () => { w.saves++; },
    log: (l) => w.logs.push(l),
    // Mana's Notifications (lib/notices.mjs): each card posted, and each prefix cleared, in order.
    notices: { post: async (n) => { w.cards.push(n); }, clear: async (prefix) => { w.cards.push(`clear ${prefix}`); } },
    stopping: () => false,
  };
  return w;
}

// Messages as the watcher keeps them, read at T0 + minutes.
function read(w, rows) {
  for (const [id, minutes, extra] of rows) {
    mergeRead(w.ctx.state, GROUP.name, [{ id, ts: T0 + minutes * MIN, sender: "Elif", text: `text ${id}`, links: [], out: false, ...extra }], T0 + minutes * MIN, { baseline: false });
  }
}

const waiting = (w) => w.ctx.state.messages.filter((m) => !m.triagedAt).map((m) => m.id);

test("a quiet thread becomes numbered rows from column B, a Telegram message and two logs", async () => {
  const w = world();
  read(w, [["m1", 2], ["m2", 4], ["m3", 11, { sender: "Ahmet", text: "Teşekkürler" }]]);
  const results = await triageReady([GROUP], w.ctx);
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "done");
  assert.equal(w.calls.length, 1);
  assert.match(w.calls[0].prompt, /\[2026-12-07 10:02 UTC\+08:00\] Elif: text m1/);
  // Read before Claude (the rows it sees) and again just before writing (the tab as it is then).
  assert.deepEqual(w.reads, [{ id: SHEET.id, range: "Issues!B:K" }, { id: SHEET.id, range: "Issues!B:K" }]);
  assert.equal(w.appends.length, 1);
  assert.equal(w.appends[0].id, SHEET.id);
  assert.equal(w.appends[0].range, "Issues!B:K");
  assert.deepEqual(w.appends[0].rows, [[
    "07.12.2026", "ES", "Elif", "Onay WhatsApp'tan gitmemiş, e-posta gitmiş", ANSWER.items[0].link, "Bekliyor", "", 13, ANSWER.items[0].steps, "",
  ]]);
  assert.equal(w.updates.length, 0);
  assert.deepEqual(waiting(w), []);
  assert.deepEqual(w.records.map((r) => r.kind), ["triage", "skipped"]);
  assert.deepEqual(w.records[0].line.ids, ["m1", "m2", "m3"]);
  assert.equal(w.records[0].line.range, "Issues!B4:K4");
  assert.deepEqual(w.records[0].line.items.map((it) => [it.kind, it.no, it.row, it.updated]), [["issue", 13, 4, undefined], ["skip", undefined, undefined, undefined]]);
  assert.equal(w.records[0].line.costUsd, 0.02);
  assert.deepEqual(w.records[1].line, { at: new Date(w.now).toISOString(), group: GROUP.name, who: "Ahmet", reason: "teşekkür" });
  assert.equal(w.pings.length, 1);
  assert.equal(w.pings[0], "*Elif · Automation Check*: Onay WhatsApp'tan gitmemiş, e-posta gitmiş");
  assert.deepEqual(w.buttons[0], [[{ text: "Sheet", url: `https://docs.google.com/spreadsheets/d/${SHEET.id}/edit#gid=${SHEET.gid}&range=B4:K4` }]], "the button opens the new row");
  assert.match(w.logs.at(-1), /^triage Automation Check: 3 messages → 1 row\(s\) \(No 13\) at Issues!B4:K4, 1 skip\(s\), \$0\.020 on m$/);
});

test("the chat's Claude runs its triage, and the log and triage.jsonl say which", async () => {
  const w = world();
  const asked = [];
  w.ctx.claude = (g) => { asked.push(g.name); return { model: "claude-sonnet-5-6", effort: "high" }; };
  read(w, [["m1", 2], ["m2", 4]]);
  await triageReady([GROUP], w.ctx);
  assert.deepEqual(asked, [GROUP.name]);
  assert.deepEqual([w.calls[0].model, w.calls[0].effort], ["claude-sonnet-5-6", "high"]);
  assert.deepEqual([w.records[0].line.model, w.records[0].line.effort], ["claude-sonnet-5-6", "high"]);
  assert.match(w.logs.at(-1), /, \$0\.020 on claude-sonnet-5-6 at high effort$/);
  // Normal effort isn't written down: the CLI's own.
  const n = world();
  n.ctx.claude = () => ({ model: "claude-opus-5-6", effort: "normal" });
  read(n, [["m1", 2]]);
  await triageReady([GROUP], n.ctx);
  assert.equal(n.calls[0].effort, "normal");
  assert.deepEqual([n.records[0].line.model, "effort" in n.records[0].line], ["claude-opus-5-6", false]);
  assert.match(n.logs.at(-1), /, \$0\.020 on claude-opus-5-6$/);
});

test("Claude sees the open rows and the others filed in the last two weeks, and can say an issue goes on", async () => {
  const w = world();
  w.tab.push(["", "01.12.2026", "AD", "Elif", "Oda anahtarı verilmemiş", "", "Çözüldü", "Verildi", "13", "", ""]);
  read(w, [["m1", 2]]);
  await triageReady([GROUP], w.ctx);
  const p = w.calls[0].prompt;
  assert.match(p, /The sheet already has these rows, the open ones and others filed in the last 14 days/);
  assert.match(p, /^No 12 · 05\.12\.2026 · Bekliyor · EI · Murat: Form gönderilmiyor · Link: https:\/\/forms\.example\/a$/m);
  assert.match(p, /^No 13 · 01\.12\.2026 · Çözüldü · AD · Elif: Oda anahtarı verilmemiş · Answer: Verildi$/m);
  assert.doesNotMatch(p, /No 11 /, "closed, and filed more than two weeks ago");
  assert.match(p, /- row: "update No N" when the issue goes on with row No N above, else "new"/);
  assert.match(p, /\{"items":\[\{"kind":"issue"\|"skip","row":"new"\|"update No N",/);
});

test("an issue that goes on updates its row: the gist joins its problem, new links join, the steps are refreshed", async () => {
  const goesOn = { items: [{ kind: "issue", row: "update No 12", problem: "Form bugün de gönderilmiyor", business: "EI", who: "Murat", link: "https://forms.example/a https://forms.example/b", steps: "1. Form loglarına bak\n2. Webhook'u kontrol et" }] };
  const w = world({ answer: goesOn });
  read(w, [["m1", 2]]);
  const r = (await triageReady([GROUP], w.ctx))[0];
  assert.equal(r.status, "done");
  assert.equal(w.appends.length, 0, "no new row");
  assert.deepEqual(w.updates, [{ id: SHEET.id, data: [
    { range: "Issues!E3", values: [["Form gönderilmiyor\n07.12.2026: Form bugün de gönderilmiyor"]] },
    { range: "Issues!F3", values: [["https://forms.example/a\nhttps://forms.example/b"]] },
    { range: "Issues!J3", values: [["1. Form loglarına bak\n2. Webhook'u kontrol et"]] },
  ] }]);
  assert.deepEqual(w.tab[2].slice(1, 4).concat(w.tab[2].slice(6, 9)), ["05.12.2026", "EI", "Murat", "Bekliyor", "", "12"], "its date, who, status and No stay");
  const line = w.records[0].line;
  assert.equal(line.range, "Issues!B3:K3");
  assert.deepEqual([line.items[0].no, line.items[0].row, line.items[0].updated, "update" in line.items[0]], [12, 3, true, false]);
  assert.equal(w.pings[0], "*Murat · Automation Check*, more on #12: Form bugün de gönderilmiyor");
  assert.deepEqual(w.buttons[0], [[{ text: "Sheet", url: `https://docs.google.com/spreadsheets/d/${SHEET.id}/edit#gid=${SHEET.gid}&range=B3:K3` }]]);
  assert.match(w.logs.at(-1), /^triage Automation Check: 1 messages → 0 row\(s\), 1 updated \(No 12\) at Issues!B3:K3, 0 skip\(s\), \$0\.020 on m$/);
});

const BOTH = { items: [
  { kind: "issue", row: "new", problem: "Kayıt formu açılmıyor", who: "Elif", steps: "1. Formu aç" },
  { kind: "issue", row: "update No 12", problem: "Hâlâ gönderilmiyor", who: "Murat", steps: "1. Form loglarına bak" },
] };

test("an update and a new issue: the update is written first, only the new issue gets the next number", async () => {
  const w = world({ answer: BOTH });
  read(w, [["m1", 2]]);
  const r = (await triageReady([GROUP], w.ctx))[0];
  assert.deepEqual(w.order, ["update", "append"]);
  assert.deepEqual(w.updates[0].data, [{ range: "Issues!E3", values: [["Form gönderilmiyor\n07.12.2026: Hâlâ gönderilmiyor"]] }], "the same steps and no link: only the problem changes");
  assert.deepEqual(w.appends[0].rows.map((row) => [row[3], row[7]]), [["Kayıt formu açılmıyor", 13]]);
  assert.deepEqual(r.issues.map((it) => [it.no, it.row, !!it.updated]), [[13, 4, false], [12, 3, true]]);
  assert.equal(w.records[0].line.range, "Issues!B4:K4");
  assert.equal(w.pings[0], "*Elif · Automation Check*: Kayıt formu açılmıyor\n\n*Murat · Automation Check*, more on #12: Hâlâ gönderilmiyor");
  assert.deepEqual(w.buttons[0].map((row) => row.map((b) => b.text)), [["Sheet #13"], ["Sheet #12"]]);
});

test("a retry after the new row failed writes the update again without doubling it", async () => {
  const w = world({ answer: BOTH, appendError: "sheets POST: HTTP 503" });
  read(w, [["m1", 2]]);
  const r1 = (await triageReady([GROUP], w.ctx))[0];
  assert.deepEqual([r1.status, r1.step], ["failed", "sheet"]);
  assert.equal(w.updates.length, 1, "the update went in before the append failed");
  w.appendError = null;
  w.now += 2 * MIN;
  const r2 = (await triageReady([GROUP], w.ctx))[0];
  assert.deepEqual([r2.status, r2.cached], ["done", true]);
  assert.equal(w.calls.length, 1, "Claude's kept answer");
  assert.equal(w.updates.length, 1, "nothing left to update");
  assert.equal(w.tab[2][4], "Form gönderilmiyor\n07.12.2026: Hâlâ gönderilmiyor");
  assert.deepEqual(w.appends.map((a) => a.rows.map((row) => row[7])), [[13]]);
});

test("an update naming a No the tab doesn't have becomes a new row, and the log says so", async () => {
  const w = world({ answer: { items: [{ kind: "issue", row: "update No 99", problem: "Bir sorun", who: "Elif" }] } });
  read(w, [["m1", 2]]);
  await triageReady([GROUP], w.ctx);
  assert.equal(w.updates.length, 0);
  assert.deepEqual(w.appends[0].rows.map((row) => row[7]), [13]);
  assert.ok(w.logs.includes("triage Automation Check: Claude said an issue goes on with No 99, which the Issues tab doesn't have; filed as a new row"));
  assert.equal(w.pings[0], "*Elif · Automation Check*: Bir sorun");
});

test("a sheet Mana can't read fails the thread before Claude is paid", async () => {
  const w = world();
  w.readError = "sheets GET: HTTP 403 The caller does not have permission";
  read(w, [["m1", 2]]);
  const r = (await triageReady([GROUP], w.ctx))[0];
  assert.deepEqual([r.status, r.step, r.costUsd], ["failed", "sheet", 0]);
  assert.equal(w.calls.length, 0);
  assert.deepEqual(waiting(w), ["m1"]);
});

// A chat whose sheet block names no columns: its tab's header row says which column is which.
const QUOTES = {
  name: "Teklif Portali",
  context: `What this chat is: quote requests.\n\n\`\`\`json\n${JSON.stringify({ sheet: { url: "https://docs.google.com/spreadsheets/d/quotes123/edit#gid=0", tab: "Teklifler", newStatus: "Open" } }, null, 2)}\n\`\`\``,
};
const say = (w, chat, id, minutes) => mergeRead(w.ctx.state, chat.name, [{ id, ts: T0 + minutes * MIN, sender: "Elif", text: `text ${id}`, links: [], out: false }], T0 + minutes * MIN, { baseline: false });

test("a sheet block without columns: the header row under a title says which column is which", async () => {
  const w = world({ tab: [
    ["Quote requests"],
    ["No", "Date", "Reported by", "Problem", "Status", "Steps", "Notes"],
    ["1", "2026-12-01", "Ann", "Old one", "Done", "", ""],
    ["2", "2026-12-06", "Bob", "Login fails", "Open", "1. Check the login log", ""],
  ] });
  say(w, QUOTES, "q1", 2);
  const r = (await triageReady([QUOTES], w.ctx))[0];
  assert.equal(r.status, "done");
  assert.deepEqual(w.reads.map((x) => x.range), ["Teklifler", "Teklifler"], "the whole tab");
  assert.match(w.calls[0].prompt, /^No 2 · 2026-12-06 · Open · Bob: Login fails$/m);
  assert.match(w.calls[0].prompt, /^What this chat is: quote requests\.$/m);
  assert.doesNotMatch(w.calls[0].prompt, /```json|"sheet"/, "the block is settings, not instructions");
  assert.equal(w.appends[0].id, "quotes123");
  assert.equal(w.appends[0].range, "Teklifler!A:F");
  assert.deepEqual(w.appends[0].rows, [[3, "2026-12-07", "Elif", ANSWER.items[0].problem, "Open", ANSWER.items[0].steps]]);
  assert.equal(r.range, "Teklifler!A5:F5");
  assert.match(w.pings[0], /^\*Elif · Teklif Portali\*: /);
});

test("a header row with no problem column: a failure that says how to name the columns, and no Claude", async () => {
  const w = world({ tab: [["Name", "Phone"], ["Ann", "123"]] });
  say(w, QUOTES, "q1", 2);
  const r = (await triageReady([QUOTES], w.ctx))[0];
  assert.deepEqual([r.status, r.step], ["failed", "sheet"]);
  assert.match(r.error, /^the Teklifler tab has no header row Mana can read a problem column from \(it starts Name, Phone\); name the columns in the knowledge base's sheet block, like "columns": \{ "problem": "E" \}$/);
  assert.equal(w.calls.length, 0);
});

test("several issues get consecutive numbers", async () => {
  const two = { items: [{ kind: "issue", problem: "A", who: "Elif" }, { kind: "issue", problem: "B", who: "Murat" }] };
  const w = world({ answer: two, tab: [nudgeTab()[0]] });
  read(w, [["m1", 2]]);
  await triageReady([GROUP], w.ctx);
  assert.deepEqual(w.appends[0].rows.map((r) => r[7]), [1, 2]);
  assert.equal(w.pings[0], "*Elif · Automation Check*: A\n\n*Murat · Automation Check*: B");
  assert.deepEqual(w.buttons[0].map((row) => row.map((b) => b.text)), [["Sheet #1"], ["Sheet #2"]]);
});

test("a thread waits for its quiet minutes; force doesn't", async () => {
  const w = world();
  read(w, [["m1", 2], ["m2", 25]]); // the newest is 5 minutes old at T0 + 30
  assert.deepEqual(await triageReady([GROUP], w.ctx), []);
  assert.equal(w.calls.length, 0);
  assert.equal((await triageReady([GROUP], w.ctx, { force: true }))[0].status, "done");
});

test("Claude failing: messages wait, retries back off, the third failure tells Alex once, plainly", async () => {
  const w = world({ claudeError: "claude failed: Invalid API key" });
  read(w, [["m1", 2]]);
  const r1 = (await triageReady([GROUP], w.ctx))[0];
  assert.deepEqual([r1.status, r1.step], ["failed", "claude"]);
  assert.deepEqual(waiting(w), ["m1"]);
  assert.equal(w.appends.length, 0);
  assert.equal(canTriage(w.ctx.state, GROUP.name, w.now + MIN), false);
  assert.deepEqual(await triageReady([GROUP], w.ctx), [], "inside the pause nothing runs");
  w.now += 2 * MIN;
  await triageReady([GROUP], w.ctx);
  w.now += 5 * MIN;
  await triageReady([GROUP], w.ctx);
  assert.equal(w.calls.length, 3);
  assert.equal(w.pings.length, 1);
  assert.equal(w.pings[0], "Couldn't go through the new messages in Automation Check: Claude said: Invalid API key.");
  assert.deepEqual(w.buttons[0], [[{ text: "Open in Mana", url: "https://app.example.com/#/app/whatsapp?chat=Automation%20Check" }]]);
  assert.equal(w.ctx.state.failures[GROUP.name].nextAt, w.now + PAUSE_MS);
  w.now += PAUSE_MS;
  await triageReady([GROUP], w.ctx);
  assert.equal(w.pings.length, 1, "no second ping in the same streak");
  assert.match(w.logs.find((l) => l.startsWith("error triage")), /\(claude\): claude failed: Invalid API key; failure 1, next try .*, \$0\.010 spent/);
});

test("a sheet that keeps failing is one card in Mana's Notifications, gone once the rows are written", async () => {
  const w = world({ appendError: "sheets POST /v4/spreadsheets/S1/values/Issues!B:K:append: HTTP 503 backend error" });
  read(w, [["m1", 2]]);
  await triageReady([GROUP], w.ctx);
  w.now += 2 * MIN;
  await triageReady([GROUP], w.ctx);
  w.now += 5 * MIN;
  const third = w.now;
  await triageReady([GROUP], w.ctx);
  assert.deepEqual(w.cards, [{ key: `${triageKey(GROUP.name)}${third}`, title: "Couldn't write to the sheet for Automation Check: Google had a problem on its side.", chat: GROUP.name }]);
  assert.equal(w.cards[0].title, w.pings[0], "Telegram's words");
  w.now += PAUSE_MS;
  await triageReady([GROUP], w.ctx);
  assert.equal(w.cards.length, 1, "one card for one streak");
  w.appendError = null;
  w.now += PAUSE_MS;
  assert.equal((await triageReady([GROUP], w.ctx))[0].status, "done");
  assert.deepEqual(w.cards.slice(1), [`clear ${triageKey(GROUP.name)}`], "written: the card goes");
  assert.ok(!triageKey("Automation Check").startsWith(triageKey("Automation")) && !`${triageKey("Automation Check 2")}1`.startsWith(triageKey("Automation Check")), "a chat's cards are its own");
});

test("a sheet failure keeps Claude's answer: the retry doesn't pay twice", async () => {
  const w = world({ appendError: "sheets POST: HTTP 503" });
  read(w, [["m1", 2]]);
  const r1 = (await triageReady([GROUP], w.ctx))[0];
  assert.deepEqual([r1.status, r1.step], ["failed", "sheet"]);
  assert.deepEqual(waiting(w), ["m1"]);
  w.appendError = null;
  w.now += 2 * MIN;
  const r2 = (await triageReady([GROUP], w.ctx))[0];
  assert.equal(r2.status, "done");
  assert.equal(r2.cached, true);
  assert.equal(w.calls.length, 1, "one Claude call for both tries");
  assert.equal(w.ctx.state.answers[GROUP.name], undefined, "the kept answer goes once it's written");
  assert.equal(w.ctx.state.failures[GROUP.name], undefined);
});

test("a new message after a failure means a new thread and a new answer", async () => {
  const w = world({ appendError: "HTTP 500" });
  read(w, [["m1", 2]]);
  await triageReady([GROUP], w.ctx);
  w.appendError = null;
  read(w, [["m2", 3]]);
  w.now += 2 * MIN;
  await triageReady([GROUP], w.ctx);
  assert.equal(w.calls.length, 2);
  assert.deepEqual(waiting(w), []);
});

test("only Alex's own messages: no call, marked done, logged as a skip", async () => {
  const w = world();
  read(w, [["mine", 2, { out: true, sender: "Alex" }]]);
  const r = (await triageReady([GROUP], w.ctx))[0];
  assert.equal(r.status, "own");
  assert.equal(w.calls.length, 0);
  assert.deepEqual(waiting(w), []);
  assert.deepEqual(w.records.map((x) => [x.kind, x.line.reason]), [["skipped", "only Alex's own messages"]]);
});

test("an answer with skips only: nothing written, no ping, done", async () => {
  const w = world({ answer: { items: [{ kind: "skip", who: "Ahmet", reason: "teşekkür" }] } });
  read(w, [["m1", 2]]);
  assert.equal((await triageReady([GROUP], w.ctx))[0].status, "done");
  assert.deepEqual([w.reads.length, w.updates.length, w.appends.length, w.pings.length], [1, 0, 0, 0], "one read, for the rows Claude sees");
  assert.deepEqual(waiting(w), []);
});

test("an answer that isn't the JSON asked for is a failure, not an empty thread", async () => {
  const w = world({ answer: "I could not decide." });
  read(w, [["m1", 2]]);
  const r = (await triageReady([GROUP], w.ctx))[0];
  assert.deepEqual([r.status, r.step], ["failed", "answer"]);
  assert.deepEqual(waiting(w), ["m1"]);
});

test("no Google key: a failure, the messages wait", async () => {
  const w = world({ sheets: false });
  read(w, [["m1", 2]]);
  const r = (await triageReady([GROUP], w.ctx))[0];
  assert.deepEqual([r.status, r.step, r.error], ["failed", "sheet", "no Google key at /k.json"]);
  assert.deepEqual(waiting(w), ["m1"]);
});

test("dry run: Claude is asked, the rows and the Telegram message are logged, nothing is written or marked", async () => {
  const w = world({ sheets: false, dry: true });
  read(w, [["m1", 2], ["m2", 4]]);
  const r = (await triageReady([GROUP], w.ctx))[0];
  assert.equal(r.status, "dry");
  assert.equal(w.calls.length, 1);
  assert.deepEqual([w.appends.length, w.pings.length, w.records.length], [0, 0, 0]);
  assert.deepEqual(waiting(w), ["m1", "m2"]);
  const text = w.logs.join("\n");
  assert.match(text, /dry run Automation Check: 2 messages → 1 issue\(s\), 1 skip\(s\), \$0\.020 on m; nothing written, nothing marked/);
  assert.match(text, /would append to Issues!B:K: "07\.12\.2026" \| "ES" \| "Elif" \| .* \| "Bekliyor" \| "" \| "\(No from the sheet\)" \| /);
  assert.match(text, /would tell Alex in Telegram:\n\*Elif · Automation Check\*: Onay WhatsApp'tan gitmemiş, e-posta gitmiş\n\[Sheet → https:\/\/docs\.google\.com\//);
});

test("a long backlog goes a hundred messages at a time", async () => {
  const w = world();
  read(w, Array.from({ length: MAX_THREAD + 20 }, (_, i) => [`m${i}`, 1 + i / 1000]));
  await triageThread({ group: GROUP, messages: w.ctx.state.messages.slice() }, w.ctx);
  assert.equal(waiting(w).length, 20);
  assert.equal(waiting(w)[0], `m${MAX_THREAD}`);
});

test("stopping mid-call leaves the thread for the next start, without counting a failure", async () => {
  const w = world({ claudeError: "claude was stopped (SIGTERM)" });
  w.ctx.stopping = () => true;
  read(w, [["m1", 2]]);
  assert.equal((await triageThread({ group: GROUP, messages: w.ctx.state.messages.slice() }, w.ctx)).status, "stopped");
  assert.equal(w.ctx.state.failures[GROUP.name], undefined);
  assert.deepEqual(waiting(w), ["m1"]);
});

test("a transcribed voice note goes to Claude with its marker and becomes a row", async () => {
  const w = world();
  read(w, [["v1", 2, { voice: { status: "done" }, text: "[voice, transcribed] Bu kişiye randevu onayı WhatsApp'tan gitmemiş" }]]);
  const r = (await triageReady([GROUP], w.ctx))[0];
  assert.equal(r.status, "done");
  assert.match(w.calls[0].prompt, /\[2026-12-07 10:02 UTC\+08:00\] Elif: \[voice, transcribed\] Bu kişiye randevu onayı WhatsApp'tan gitmemiş/);
  assert.match(w.calls[0].prompt, /is a voice note turned into text by speech recognition/);
  assert.equal(w.appends[0].rows.length, 1);
  assert.deepEqual(waiting(w), []);
});

test("a thread waits for a pending voice note; past the wait the note fails and the thread goes on", async () => {
  const w = world();
  w.ctx.cfg.voiceWaitMs = 20 * MIN;
  read(w, [["t1", 2], ["v1", 3, { voice: true }]]); // seen at T0 + 3; the quiet window ends at T0 + 18
  w.now = T0 + 19 * MIN;
  assert.deepEqual(await triageReady([GROUP], w.ctx, { force: true }), [], "force doesn't skip the wait: the transcript would be lost");
  assert.equal(w.calls.length, 0);
  w.now = T0 + 23 * MIN;
  const r = (await triageReady([GROUP], w.ctx))[0];
  assert.equal(r.status, "done");
  assert.match(w.calls[0].prompt, /Elif: \[voice note, not transcribed: took too long\]/);
  assert.match(w.calls[0].prompt, /means a voice note was sent that couldn't be turned into text/);
  assert.ok(w.logs.includes("voice Automation Check: a note waited 20 minutes for its transcript; its thread goes on without it"));
});

test("a chat with every switch off: no Claude, its messages marked handled with a skip and a log line", async () => {
  const chat = { name: "+65 9466 5648", sheetEnabled: false, tasksEnabled: false, transcribe: { enabled: true, postBack: "transcript" } };
  const w = world();
  for (const [id, minutes] of [["c1", 2], ["c2", 3]]) {
    mergeRead(w.ctx.state, chat.name, [{ id, ts: T0 + minutes * MIN, sender: "Alex Domurcuk", text: `text ${id}`, links: [], out: false }], T0 + minutes * MIN, { baseline: false });
  }
  const r = (await triageReady([chat], w.ctx))[0];
  assert.equal(r.status, "sheet-off");
  assert.deepEqual([w.calls.length, w.reads.length, w.appends.length, w.pings.length], [0, 0, 0, 0]);
  assert.deepEqual(w.ctx.state.messages.filter((m) => !m.triagedAt), []);
  assert.deepEqual(w.records, [{ kind: "skipped", line: { at: new Date(w.now).toISOString(), group: chat.name, ids: ["c1", "c2"], who: "", reason: "nothing switched on for this chat" } }]);
  assert.deepEqual(w.logs, ["triage +65 9466 5648: 2 message(s), nothing switched on for this chat"]);
  const dry = world({ dry: true });
  mergeRead(dry.ctx.state, chat.name, [{ id: "d1", ts: T0, sender: "x", text: "x", links: [], out: false }], T0, { baseline: false });
  assert.equal((await triageReady([chat], dry.ctx))[0].status, "dry");
  assert.equal(dry.ctx.state.messages[0].triagedAt, null, "a dry run marks nothing");
});

// ── What Claude can do: a week task, a note with a plan ─────────────────────────────────────────────────────────

const ALL_ON = { ...GROUP, tasksEnabled: true, notesEnabled: true };
const PLAN = { title: "WhatsApp onayı gitmiyor", cause: "Şablon onaysız.", steps: "1. Şablonu kontrol et\n2. Yeniden gönder", questions: "Hangi şube?", prompt: "In the Acme Booking repo, WhatsApp confirmations don't go out..." };
const WITH_ACTIONS = { items: [{ ...ANSWER.items[0], task: "Fix the WhatsApp confirmation", plan: PLAN }, ANSWER.items[1]] };

test("sheet, task and note on: Claude is asked for all three, then the note and the task follow the new row", async () => {
  const w = world({ answer: WITH_ACTIONS });
  read(w, [["m1", 2], ["m2", 4], ["m3", 11, { sender: "Ahmet", text: "Teşekkürler" }]]);
  const r = (await triageReady([ALL_ON], w.ctx))[0];
  assert.equal(r.status, "done");
  const call = w.calls[0];
  assert.equal(call.capUsd, 1.2, "notes on: the notes cap");
  assert.match(call.systemPrompt, /Your task and plan go to Alex alone/);
  assert.match(call.prompt, /- task: when the issue needs Alex themselves/);
  assert.match(call.prompt, /- plan: Alex's plan/);
  assert.match(call.prompt, /"task":"","plan":\{"title":"","cause":"","steps":"","questions":"","prompt":""\}/);
  assert.deepEqual(w.appends[0].rows[0][7], 13, "the row is filed as before");
  // The note, then the task, which links the chat, the row and the note.
  assert.deepEqual(w.cockpitCalls.map((c) => [c.kind, c.body.key]), [["note", "Automation Check#13"], ["task", "Automation Check#13"]]);
  const note = w.cockpitCalls[0].body;
  assert.equal(note.title, "WhatsApp: WhatsApp onayı gitmiyor (Automation Check, No 13)");
  assert.equal(note.section, "");
  assert.match(note.full, /^# WhatsApp: WhatsApp onayı gitmiyor \(Automation Check, No 13\)\n\nFrom \[Automation Check\]\(https:\/\/app\.example\.com\/#\/app\/whatsapp\?chat=Automation%20Check\) on WhatsApp, \[No 13\]\(https:\/\/docs\.google\.com\/spreadsheets\/d\/[^)]+&range=B4:K4\) in the sheet\./);
  // When: the thread's newest message, on the chat's clock.
  assert.match(note.full, /## Reported\nElif, 07\.12\.2026 10:11: Onay WhatsApp'tan gitmemiş, e-posta gitmiş\nLinks: https:\/\/app\.hubspot\.com/);
  assert.match(note.full, /## Likely cause\nŞablon onaysız\.\n\n## Plan\n1\. Şablonu kontrol et\n2\. Yeniden gönder\n\n## Open questions\nHangi şube\?\n\n## Prompt for a coding session\n```text\nIn the Acme Booking repo/);
  const task = w.cockpitCalls[1].body;
  assert.equal(task.title, "Fix the WhatsApp confirmation");
  assert.deepEqual(task.links.map((l) => l.label), ["Automation Check", "No 13", "plan"]);
  assert.equal(task.links[2].url, "https://app.example.com/#/notes/note-automation-check-13");
  // The log line keeps what happened, without the plan; Telegram says it under the issue.
  const line = w.records[0].line;
  assert.deepEqual([line.tasks, line.notes, "sheet" in line], [1, 1, false]);
  assert.deepEqual(line.items[0].task, { id: 500, added: true, title: "Fix the WhatsApp confirmation" });
  assert.deepEqual(line.items[0].note, { name: "note-automation-check-13.md", added: true });
  assert.equal("plan" in line.items[0], false);
  assert.equal(line.items[0].todo, "Fix the WhatsApp confirmation");
  assert.equal(w.pings[0], [
    "*Elif · Automation Check*: Onay WhatsApp'tan gitmemiş, e-posta gitmiş",
    "+ Task: Fix the WhatsApp confirmation",
    "+ Note: WhatsApp onayı gitmiyor",
  ].join("\n"));
  assert.deepEqual(w.buttons[0], [[
    { text: "Sheet", url: `https://docs.google.com/spreadsheets/d/${SHEET.id}/edit#gid=${SHEET.gid}&range=B4:K4` },
    { text: "Task", url: "https://app.example.com/#/app/goals" },
    { text: "Note", url: "https://app.example.com/#/notes/note-automation-check-13" },
  ]]);
  assert.match(w.logs.find((l) => l.startsWith("triage Automation Check: 3 messages")), /1 row\(s\) \(No 13\) at Issues!B4:K4, 1 task\(s\) added, 1 note\(s\) written, 1 skip\(s\)/);
});

test("an update: its note gets a dated section, and no second task", async () => {
  const goesOn = (problem) => ({ items: [{ kind: "issue", row: "update No 12", problem, who: "Murat", link: "", steps: "1. Form loglarına bak", task: "Check the form webhook", plan: { ...PLAN, title: "Form", prompt: "" } }] });
  const w = world({ answer: goesOn("Form bugün de gönderilmiyor") });
  read(w, [["m1", 2]]);
  await triageReady([ALL_ON], w.ctx);
  w.now += 60 * MIN;
  w.ctx.runTriage = async (opts) => { w.calls.push(opts); return { answer: JSON.stringify(goesOn("Yarın da olmadı")), costUsd: 0.02 }; };
  read(w, [["m2", 70]]);
  w.now = T0 + 100 * MIN;
  await triageReady([ALL_ON], w.ctx);
  const notes = w.cockpitCalls.filter((c) => c.kind === "note").map((c) => c.body);
  assert.deepEqual(notes.map((n) => n.key), ["Automation Check#12", "Automation Check#12"]);
  assert.match(notes[1].section, /^## Update, 07\.12\.2026 11:10\n\nMurat: Yarın da olmadı\n\n### Likely cause\nŞablon onaysız\.\n\n### Plan\n/);
  assert.doesNotMatch(notes[1].section, /Prompt for a coding session/, "an empty part is left out");
  const second = w.records.filter((r) => r.kind === "triage")[1].line;
  assert.deepEqual(second.items[0].task, { id: 500 }, "the issue's task, not a new one");
  assert.deepEqual(second.items[0].note, { name: "note-automation-check-12.md", appended: true });
  assert.deepEqual([second.tasks, second.notes], [0, 1]);
  assert.equal(w.pings[1], "*Murat · Automation Check*, more on #12: Yarın da olmadı\n+ Note: Form");
  assert.deepEqual(w.buttons[1][0].map((b) => b.text), ["Sheet", "Note"], "no second task: no Task button");
});

test("the sheet off, tasks on: Mana numbers the issues, Claude sees them, and nothing goes near a sheet", async () => {
  const chat = { name: "Ops", sheetEnabled: false, tasksEnabled: true, context: "Ops for the bakery.\nLanguage: English" };
  const answer = { items: [{ kind: "issue", row: "new", problem: "The oven app logs out", who: "Ayşe", link: "", task: "Fix the oven app login" }] };
  const w = world({ answer });
  mergeRead(w.ctx.state, "Ops", [{ id: "o1", ts: T0 + 2 * MIN, sender: "Ayşe", text: "logged out again", links: [], out: false }], T0 + 2 * MIN, { baseline: false });
  const r = (await triageReady([chat], w.ctx))[0];
  assert.equal(r.status, "done");
  assert.deepEqual([w.reads.length, w.appends.length, w.updates.length], [0, 0, 0]);
  const call = w.calls[0];
  assert.equal(call.capUsd, 0.6, "notes off: the usual cap");
  assert.doesNotMatch(call.prompt, /- business:|- steps:|"business"|Rules for the sheet/, "no sheet fields");
  assert.doesNotMatch(call.prompt, /- plan:/, "notes are off");
  assert.match(call.prompt, /"task":""/);
  assert.deepEqual(r.issues.map((it) => [it.no, it.task]), [[1, { id: 500, added: true, title: "Fix the oven app login" }]]);
  assert.deepEqual(w.cockpitCalls.map((c) => [c.kind, c.body.key, c.body.links.map((l) => l.label)]), [["task", "Ops#m1", ["Ops"]]]);
  const line = w.records[0].line;
  assert.deepEqual([line.sheet, line.range, line.tasks, line.notes], [false, "", 1, 0]);
  assert.equal(w.pings[0], "*Ayşe · Ops*: The oven app logs out\n+ Task: Fix the oven app login");
  assert.deepEqual(w.buttons[0], [[{ text: "Task", url: "https://app.example.com/#/app/goals" }]], "no sheet: no Sheet button");
  // The next thread: Claude sees issue 1 and says it goes on.
  w.ctx.runTriage = async (opts) => { w.calls.push(opts); return { answer: JSON.stringify({ items: [{ kind: "issue", row: "update No 1", problem: "Still logging out", who: "Ayşe", task: "Fix the oven app login" }] }), costUsd: 0.02 }; };
  mergeRead(w.ctx.state, "Ops", [{ id: "o2", ts: T0 + 40 * MIN, sender: "Ayşe", text: "again", links: [], out: false }], T0 + 40 * MIN, { baseline: false });
  w.now = T0 + 60 * MIN;
  const r2 = (await triageReady([chat], w.ctx))[0];
  assert.match(w.calls[1].prompt, /Mana already noted these issues from this chat in the last 14 days \(No · date · who: problem\):\nNo 1 · 2026-12-07 · Ayşe: The oven app logs out\n/);
  assert.match(w.calls[1].prompt, /- row: "update No N" when the issue goes on with issue No N above, else "new"/);
  assert.deepEqual(r2.issues.map((it) => [it.no, it.updated, it.task]), [[1, true, { id: 500 }]]);
  assert.equal(w.pings[1], "*Ayşe · Ops*, more on #1: Still logging out");
});

test("the cockpit restarting: tried again; down for good: the row stays filed, Telegram and the log say what's missing", async () => {
  const w = world({ answer: WITH_ACTIONS });
  w.cockpitFail = 2;
  read(w, [["m1", 2]]);
  await triageReady([ALL_ON], w.ctx);
  assert.deepEqual(w.waits, [1000, 3000], "two waits, then the note went in");
  assert.deepEqual(w.records[0].line.items[0].note, { name: "note-automation-check-13.md", added: true });

  const down = world({ answer: WITH_ACTIONS });
  down.cockpitFail = "always";
  read(down, [["m1", 2]]);
  const r = (await triageReady([ALL_ON], down.ctx))[0];
  assert.equal(r.status, "done");
  assert.deepEqual(waiting(down), [], "the thread is done: a retry would file the row twice");
  assert.deepEqual(down.waits, [], "a refusal isn't tried again");
  assert.deepEqual(down.records[0].line.items[0].task, { error: "the cockpit said 403: only the WhatsApp watcher" });
  assert.match(down.pings[0], /\nCouldn't add the task: only the WhatsApp watcher\.\nCouldn't write the note: only the WhatsApp watcher/);
  assert.ok(down.logs.includes("error triage Automation Check (actions): task for No 13: the cockpit said 403: only the WhatsApp watcher"));

  const none = world({ answer: WITH_ACTIONS, cockpit: false });
  read(none, [["m1", 2]]);
  await triageReady([ALL_ON], none.ctx);
  assert.deepEqual(none.records[0].line.items[0].task, { error: "no WA_COCKPIT_SECRET" });
});

test("a task or plan Claude gives for a chat with them off is left alone", async () => {
  const w = world({ answer: WITH_ACTIONS });
  read(w, [["m1", 2]]);
  await triageReady([GROUP], w.ctx);
  assert.deepEqual(w.cockpitCalls, []);
  assert.equal(w.calls[0].systemPrompt, undefined, "the sheet alone: the usual role");
  assert.equal(w.calls[0].capUsd, 0.6);
  const line = w.records[0].line;
  assert.deepEqual(["tasks" in line, "notes" in line, "task" in line.items[0]], [false, false, false]);
  assert.equal(w.pings[0], "*Elif · Automation Check*: Onay WhatsApp'tan gitmemiş, e-posta gitmiş");
  assert.deepEqual(w.buttons[0][0].map((b) => b.text), ["Sheet"], "nothing made: the row alone");
});

test("dry run with tasks and notes on: what would be added is logged, the cockpit isn't asked", async () => {
  const w = world({ answer: WITH_ACTIONS, sheets: false, dry: true });
  read(w, [["m1", 2]]);
  await triageReady([ALL_ON], w.ctx);
  assert.deepEqual(w.cockpitCalls, []);
  const text = w.logs.join("\n");
  assert.match(text, /would add a task to Alex's week: "Fix the WhatsApp confirmation"/);
  assert.match(text, /would write a note: "WhatsApp onayı gitmiyor"/);
});
