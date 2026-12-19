// lib/actions.mjs and lib/cockpit.mjs: what Claude may do for a chat besides its sheet, a task in Alex's week and a
// note with a plan, asked of the cockpit. test/pipeline.test.mjs drives them through a triage with a fake cockpit;
// dashboard/src/lib/whatsapp-actions.test.ts covers the cockpit's side.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatLink, issueKey, mdText, noteLink, noteMarkdown, noteTitle, rowLink, runActions, updateSection, whenText, RETRY_WAIT_MS } from "../lib/actions.mjs";
import { cockpitApi, cockpitClient, COCKPIT_API } from "../lib/cockpit.mjs";

const URL_ = "https://app.example.com";
const SHEET = { id: "sheet1", gid: "77", url: "https://docs.google.com/spreadsheets/d/sheet1/edit" };

test("links: the chat, a note, a sheet row", () => {
  assert.equal(chatLink(URL_, "Ops (team)"), "https://app.example.com/#/app/whatsapp?chat=Ops%20%28team%29", "no bracket to end a markdown link early");
  assert.equal(noteLink(URL_, "whatsapp-fix-it.md"), "https://app.example.com/#/notes/whatsapp-fix-it");
  assert.equal(rowLink(SHEET, 14, "B", "K"), "https://docs.google.com/spreadsheets/d/sheet1/edit#gid=77&range=B14:K14");
  assert.equal(rowLink({ ...SHEET, gid: "" }, 14, "B", "K"), SHEET.url, "no tab id: the sheet");
  assert.equal(rowLink({ id: "x" }, 14, "B", "K"), "");
});

test("an issue's key is the same on every run", () => {
  assert.equal(issueKey("Ops", { no: 14 }, { sheet: true, at: "t", index: 0 }), "Ops#14");
  assert.equal(issueKey("Ops", { no: 3 }, { sheet: false, at: "t", index: 0 }), "Ops#m3", "Mana's own number, apart from a sheet's");
  assert.equal(issueKey("Ops", { row: 9 }, { sheet: true, at: "t", index: 0 }), "Ops@9", "a sheet without a No column");
  assert.equal(issueKey("Ops", {}, { sheet: true, at: "2026-12-09T02:00:00.000Z", index: 2 }), "Ops@2026-12-09T02:00:00.000Z.2");
});

test("a note: what was reported, the plan, the prompt; other people's words stay text", () => {
  const it = {
    no: 14, who: "Elif", problem: "Emails go <b>twice</b> [see](javascript:alert(1))", link: "https://app.hubspot.com/x not-a-link",
    plan: { title: "Duplicate booking emails", cause: "The retry resends.", steps: "1. Find the retry\n2. Make it once", questions: "Since when?", prompt: "Fix it ``` now" },
  };
  const when = whenText(Date.UTC(2026, 11, 7, 2, 4), "Europe/Istanbul", "dd.mm.yyyy");
  assert.equal(when, "07.12.2026 05:04");
  const md = noteMarkdown(it, { chat: "Ops [x]", chatUrl: `${URL_}/#/app/whatsapp?chat=Ops`, rowUrl: "https://docs.google.com/r", when });
  assert.equal(md.split("\n")[0], "# WhatsApp: Duplicate booking emails (Ops [x], No 14)");
  assert.equal(noteTitle("Ops", it), "WhatsApp: Duplicate booking emails (Ops, No 14)");
  assert.match(md, /^From \[Ops x\]\(https:\/\/app\.example\.com\/#\/app\/whatsapp\?chat=Ops\) on WhatsApp, \[No 14\]\(https:\/\/docs\.google\.com\/r\) in the sheet\. /m);
  assert.match(md, /## Reported\nElif, 07\.12\.2026 05:04: Emails go &lt;b&gt;twice&lt;\/b&gt; \[see\] \(javascript:alert\(1\)\)\nLinks: https:\/\/app\.hubspot\.com\/x\n/);
  assert.match(md, /## Likely cause\nThe retry resends\.\n\n## Plan\n1\. Find the retry\n2\. Make it once\n\n## Open questions\nSince when\?/);
  assert.match(md, /## Prompt for a coding session\n```text\nFix it ''' now\n```$/, "a fence inside the prompt can't end its block");
  const upd = updateSection({ ...it, plan: { steps: "3. Check the logs" } }, { when: "08.12.2026 09:00" });
  assert.equal(upd, "## Update, 08.12.2026 09:00\n\nElif: Emails go &lt;b&gt;twice&lt;/b&gt; [see] (javascript:alert(1))\nLinks: https://app.hubspot.com/x\n\n### Plan\n3. Check the logs");
  assert.equal(mdText("[ok](https://a.example) [no](file:///etc)"), "[ok](https://a.example) [no] (file:///etc)");
  assert.equal(noteTitle("Ops", { problem: "x".repeat(300) }).length <= 190, true);
});

const quiet = { cfg: { cockpitUrl: URL_ }, stopping: () => false };

test("runActions: only what the chat has on, the note before the task that links it", async () => {
  const calls = [];
  const cockpit = {
    note: async (b) => { calls.push(["note", b]); return { ok: true, name: "whatsapp-fix.md", added: true, appended: false }; },
    task: async (b) => { calls.push(["task", b]); return { ok: true, id: 9, added: true }; },
  };
  const issues = [
    { kind: "issue", no: 14, row: 15, who: "Elif", problem: "Emails twice", todo: "Fix the emails", plan: { title: "Fix", steps: "1. x" } },
    { kind: "issue", no: 15, row: 16, who: "Murat", problem: "Thanks", todo: "" },
  ];
  const o = { on: { tasks: true, notes: true }, sheet: SHEET, first: "B", last: "K", at: "t", when: Date.UTC(2026, 11, 7, 2, 4), zone: "UTC", dateFormat: "yyyy-mm-dd" };
  const out = await runActions({ ...quiet, cockpit }, { name: "Ops" }, issues, o);
  assert.deepEqual(calls.map(([k, b]) => [k, b.key]), [["note", "Ops#14"], ["task", "Ops#14"]], "no todo, no plan: nothing asked");
  assert.deepEqual(calls[1][1].links, [
    { label: "Ops", url: `${URL_}/#/app/whatsapp?chat=Ops` },
    { label: "No 14", url: "https://docs.google.com/spreadsheets/d/sheet1/edit#gid=77&range=B15:K15" },
    { label: "plan", url: `${URL_}/#/notes/whatsapp-fix` },
  ]);
  assert.equal(calls[0][1].section, "", "a new issue: no update section");
  assert.deepEqual([out[0].task, out[0].note], [{ id: 9, added: true, title: "Fix the emails" }, { name: "whatsapp-fix.md", added: true }]);
  assert.equal(out[1].task, undefined);
  assert.equal(issues[0].task, undefined, "the issues given aren't changed");
  // Tasks only: no note asked, the task's links without a plan.
  calls.length = 0;
  await runActions({ ...quiet, cockpit }, { name: "Ops" }, issues.slice(0, 1), { ...o, on: { tasks: true, notes: false } });
  assert.deepEqual(calls.map(([k, b]) => [k, b.links?.length]), [["task", 2]]);
});

test("runActions: a cockpit that's away is tried again, then the issue says why; a refusal isn't", async () => {
  const waits = [];
  let tries = 0;
  const away = { note: async () => { tries++; throw Object.assign(new Error("the cockpit didn't answer (ECONNREFUSED)"), { retry: true }); }, task: async () => { throw new Error("the cockpit said 403: forbidden"); } };
  const it = { kind: "issue", no: 1, problem: "p", todo: "Do it", plan: { title: "t" } };
  const o = { on: { tasks: true, notes: true }, sheet: null, at: "t", when: 0, zone: "UTC", dateFormat: "yyyy-mm-dd" };
  const [r] = await runActions({ ...quiet, cockpit: away, sleep: async (ms) => { waits.push(ms); } }, { name: "Ops" }, [it], o);
  assert.equal(tries, 1 + RETRY_WAIT_MS.length);
  assert.deepEqual(waits, RETRY_WAIT_MS);
  assert.deepEqual(r.note, { error: "the cockpit didn't answer (ECONNREFUSED)" });
  assert.deepEqual(r.task, { error: "the cockpit said 403: forbidden" });
  const [n] = await runActions({ ...quiet, cockpit: null, noCockpit: "no WA_COCKPIT_SECRET" }, { name: "Ops" }, [it], o);
  assert.deepEqual([n.task, n.note], [{ error: "no WA_COCKPIT_SECRET" }, { error: "no WA_COCKPIT_SECRET" }]);
});

test("the cockpit client: the secret on loopback only, and which failures are worth a retry", async () => {
  assert.equal(cockpitApi(""), COCKPIT_API);
  assert.equal(cockpitApi("http://[::1]:7417"), "http://[::1]:7417");
  assert.equal(cockpitApi("http://example.com"), COCKPIT_API);
  const seen = [];
  let answer = () => ({ ok: true, status: 200, json: async () => ({ ok: true, id: 3, added: true }) });
  const fetch = async (url, init) => { seen.push({ url, init }); return answer(); };
  const c = cockpitClient({ api: "http://127.0.0.1:7317", secret: "s".repeat(24), fetch });
  assert.deepEqual(await c.task({ key: "Ops#1", title: "x" }), { ok: true, id: 3, added: true });
  assert.equal(seen[0].url, "http://127.0.0.1:7317/api/whatsapp/actions/task");
  assert.equal(seen[0].init.method, "POST");
  assert.equal(seen[0].init.headers["x-mana-secret"], "s".repeat(24));
  assert.deepEqual(JSON.parse(seen[0].init.body), { key: "Ops#1", title: "x" });
  await c.note({ key: "Ops#1" });
  assert.equal(seen[1].url, "http://127.0.0.1:7317/api/whatsapp/actions/note");
  answer = () => ({ ok: false, status: 403, json: async () => ({ error: "forbidden" }) });
  await assert.rejects(c.task({}), (e) => e.message === "the cockpit said 403: forbidden" && e.retry === false);
  answer = () => ({ ok: false, status: 502, json: async () => { throw new Error("html"); } });
  await assert.rejects(c.task({}), (e) => e.message === "the cockpit said 502" && e.retry === true);
  answer = () => ({ ok: true, status: 200, json: async () => ({ ok: false }) });
  await assert.rejects(c.task({}), (e) => e.retry === false, "an answer without ok isn't a task");
  answer = () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); };
  await assert.rejects(c.task({}), (e) => e.message === "the cockpit didn't answer (ECONNREFUSED)" && e.retry === true);
  answer = () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); };
  await assert.rejects(c.task({}), (e) => e.message === "the cockpit didn't answer (no answer in 8s)" && e.retry === true);
});
