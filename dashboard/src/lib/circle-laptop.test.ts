// Run with pnpm exec unrun src/lib/circle-laptop.test.ts. Circles from the WhatsApp app on the owner's Mac, end to end:
// the laptop's script reads made-up copies of the app's databases and sends the days to a stand-in for Mana, which
// saves them with the real code. Then the same from a message to Claude, installed in a home folder of its own.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const dir = mkdtempSync(path.join(tmpdir(), "mana-circle-laptop-"));
process.env.MANA_DASHBOARD_ROOT = process.cwd();
process.env.MANA_DB_PATH = path.join(dir, "test.db");
const LOGIN = "circle-test@example.com";
process.env.MANA_OWNER_LOGIN = LOGIN;

const { db, runAsUser } = await import("./db");
db.exec(readFileSync(path.join(process.cwd(), "..", "tools", "circle", "schema.sql"), "utf8"));
const { createPerson, getPerson, listPeople, patchPerson, saveTouches } = await import("./circle");
const { createCircleSync, readLaptopDays, saveLaptopDays } = await import("./circle-sync");
const { JOBS } = await import("./jobs");
const as = <T>(fn: () => T): T => runAsUser(LOGIN, fn);
const ZONE = "Asia/Shanghai";
const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;
const ago = (days: number): number => NOW - days * DAY;

// ── The app's databases ──
const data = path.join(dir, "app");
mkdirSync(data);
const app = (file: string, sql: string) => { const d = new Database(path.join(data, file)); d.exec(sql); return d; };
const chat = app("ChatStorage.sqlite", `CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZPARTNERNAME, ZCONTACTJID, ZSESSIONTYPE INTEGER);
  CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZMESSAGEDATE REAL, ZMESSAGETYPE INTEGER, ZTEXT);
  INSERT INTO ZWACHATSESSION VALUES (1, 'Sam Rivera', '6590000001@s.whatsapp.net', 0), (2, 'sam rivera', '6590000002@s.whatsapp.net', 0), (3, 'Kim Park', '6590000003@s.whatsapp.net', 0),
    (4, 'Site crew', '1@g.us', 1), (5, 'A Stranger', '6590000005@s.whatsapp.net', 0), (6, 'Aunt Öykü', '6590000006@s.whatsapp.net', 0), (7, 'Lee Wong', '6590000007@s.whatsapp.net', 0);`);
const calls = app("CallHistory.sqlite", `CREATE TABLE ZWACDCALLEVENT (Z_PK INTEGER PRIMARY KEY, ZDATE REAL, ZDURATION REAL, ZGROUPJIDSTRING);
  CREATE TABLE ZWACDCALLEVENTPARTICIPANT (Z_PK INTEGER PRIMARY KEY, Z1PARTICIPANTS INTEGER, ZJIDSTRING);`);
const contacts = app("ContactsV2.sqlite", `CREATE TABLE ZWAADDRESSBOOKCONTACT (Z_PK INTEGER PRIMARY KEY, ZWHATSAPPID, ZLID);
  INSERT INTO ZWAADDRESSBOOKCONTACT (ZWHATSAPPID, ZLID) VALUES ('6590000003@s.whatsapp.net', '77@lid');`);
const say = (c: number, at: number, o: { me?: boolean; type?: number; text?: string } = {}) =>
  chat.prepare(`INSERT INTO ZWAMESSAGE (ZCHATSESSION, ZISFROMME, ZMESSAGEDATE, ZMESSAGETYPE, ZTEXT) VALUES (?, ?, ?, ?, ?)`).run(c, o.me ? 1 : 0, at - 978307200, o.type ?? 0, o.text ?? "a private line");
const call = (jid: string, at: number, seconds: number, group = "") => {
  const { lastInsertRowid } = calls.prepare(`INSERT INTO ZWACDCALLEVENT (ZDATE, ZDURATION, ZGROUPJIDSTRING) VALUES (?, ?, ?)`).run(at - 978307200, seconds, group);
  calls.prepare(`INSERT INTO ZWACDCALLEVENTPARTICIPANT (Z1PARTICIPANTS, ZJIDSTRING) VALUES (?, ?)`).run(lastInsertRowid, jid);
};
say(1, ago(40)); say(2, ago(9), { me: true }); // Sam, on an old number and a new one
say(3, ago(30)); say(3, ago(2), { me: true, text: "Mana: he'll call back" }); say(3, ago(3), { type: 59 }); say(3, ago(4), { type: 10 });
call("77@lid", ago(6), 240); call("77@lid", ago(5), 4); call("77@lid", ago(1), 900, "1@g.us");
say(4, ago(1)); say(5, ago(1)); say(6, ago(12)); say(7, ago(8));

// ── A stand-in for Mana, with its real code behind the routes ──
let asked: string[] = [];
let body = "";
let older = false; // a version of Mana without the route
let gate = Promise.resolve(); // nothing is answered before it opens
const runs: { job: string; status: string; summary: string }[] = [];
const server = http.createServer((req, res) => {
  let got = "";
  req.on("data", (c: Buffer) => { got += c.toString(); }).on("end", async () => {
    asked.push(`${req.method} ${req.url}`);
    await gate;
    let status = 200;
    let answer: unknown = {};
    if (req.url === "/api/circle") answer = { people: as(() => listPeople()) };
    if (req.url === "/api/jobs/runs") runs.push(JSON.parse(got) as (typeof runs)[number]);
    if (req.url === "/api/circle/whatsapp-days") {
      const rows = readLaptopDays((JSON.parse(got) as { people: unknown }).people, NOW);
      if (older) status = 404;
      else if (!rows) status = 400;
      else { body = got; answer = { people: rows.length, changed: as(() => saveLaptopDays(rows, ZONE)) }; }
    }
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(answer));
  });
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const laptop = path.join(process.cwd(), "..", "tools", "circle", "laptop");
const start = (command: string, args: string[], env: Record<string, string>, seconds = 30) => new Promise<{ code: number | null; out: string }>((done) => {
  const c = spawn(command, args, { env: { ...process.env, TZ: ZONE, MANA_WHATSAPP_DATA: data, ...env }, timeout: seconds * 1000 });
  let out = "";
  c.stdout.on("data", (b: Buffer) => { out += b.toString(); });
  c.stderr.on("data", (b: Buffer) => { out += b.toString(); });
  c.on("close", (code) => done({ code, out }));
  c.stdin.on("error", () => { /* it doesn't have to read it */ }).end(JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "good morning" }));
});
const run = (flag = "", to = url) => start(process.execPath, [path.join(laptop, "whatsapp-days.mjs"), ...(flag ? [flag] : [])], { MANA_COCKPIT_URL: to });
const last = (id: number) => as(() => getPerson(id))!.last_talked_at;

try {
  const [sam, kim, oyku, lee, nobody] = as(() => [
    createPerson({ name: "Sam Rivera", circle: "Friends" }), createPerson({ name: "Kim Park", circle: "Work" }), createPerson({ name: "Öykü", circle: "Family" }),
    createPerson({ name: "Lee Wong", circle: "Work" }), createPerson({ name: "Dana Lee", circle: "Work" }),
  ]);
  as(() => patchPerson(oyku, { wa_name: "Aunt Oyku" })); // his pick, in another spelling
  as(() => patchPerson(lee, { wa_name: "" })); // his no

  // ── Whether it can work from here and now ──
  const notNow = async (why: RegExp, to = url) => { const r = await run("--ready", to); assert.equal(r.code, 1); assert.match(r.out, why); };
  const messages = path.join(data, "ChatStorage.sqlite");
  assert.deepEqual(await run("--ready"), { code: 0, out: "" });
  assert.equal(body, "", "asking sends nothing");
  await notNow(/can't be reached/, "http://127.0.0.1:9");
  older = true;
  await notNow(/doesn't take the days yet/);
  older = false;
  chmodSync(messages, 0);
  await notNow(/macOS doesn't let/);
  chmodSync(messages, 0o644);
  renameSync(messages, `${messages}.gone`);
  assert.equal((await run("--ready")).code, 0, "an app that isn't there doesn't clear up by itself");
  assert.equal((await run()).code, 1, "so the send fails on it");
  renameSync(`${messages}.gone`, messages);

  // ── It sends every day there is ──
  const first = await run();
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /sent the days of 3 people, something new for 3/);
  assert.equal(last(sam), ago(9), "two chats of one name are one person");
  assert.equal(last(kim), ago(6), "an answered call counts; a missed one, a group's, a notice and what Mana wrote don't");
  assert.equal(last(oyku), ago(12));
  assert.deepEqual([last(lee), last(nobody)], [null, null]);
  for (const secret of ["private", "Stranger", "Site crew", "Lee", "659000"]) assert.ok(!body.includes(secret) && !first.out.includes(secret), `${secret} stays on the Mac`);
  assert.ok(!first.out.includes("Sam"), "the run's report names nobody");

  assert.match((await run()).out, /something new for 0/, "the same days again are nothing new");
  say(1, NOW - 50);
  assert.match((await run()).out, /something new for 1/);
  assert.equal(last(sam), NOW - 50);
  older = true;
  const failed = await run();
  assert.deepEqual([failed.code, /Mana answered 404/.test(failed.out)], [1, true]);
  older = false;

  // ── Once a day, from a message to Claude ──
  const home = path.join(dir, "home");
  const settings = path.join(home, ".claude", "settings.json");
  mkdirSync(path.dirname(settings), { recursive: true });
  mkdirSync(path.join(home, ".mana"));
  writeFileSync(path.join(home, ".mana", "env"), `MANA_COCKPIT_URL=${url}\n`);
  const his = { model: "his-pick", hooks: { Stop: [{ hooks: [{ type: "command", command: "one" }] }], UserPromptSubmit: [{ hooks: [{ type: "command", command: "two", timeout: 6 }] }] } };
  writeFileSync(settings, JSON.stringify(his));
  for (let i = 0; i < 2; i++) { const r = await start("bash", [path.join(laptop, "install.sh")], { HOME: home }); assert.equal(r.code, 0, r.out); }
  const now = JSON.parse(readFileSync(settings, "utf8")) as typeof his;
  const added = now.hooks.UserPromptSubmit.splice(1);
  assert.deepEqual([added.length, now], [1, his], "installed twice, it adds one hook and changes nothing else");
  const { command, timeout } = added[0]!.hooks[0]!;

  const day = path.join(home, ".cache", "mana-jobs", "circle-whatsapp.day");
  const tried = path.join(home, ".cache", "mana-jobs", "circle-whatsapp.tried");
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: ZONE });
  const message = async (entry = "claude-desktop") => assert.deepEqual(await start("sh", ["-c", command], { HOME: home, CLAUDE_CODE_ENTRYPOINT: entry }, timeout), { code: 0, out: "" }, "the hook is quick, and the chat gets nothing from it");
  const nothing = async (why: string) => { const seen = statSync(tried).mtimeMs; await message(); assert.equal(statSync(tried).mtimeMs, seen, why); };
  const until = async (what: () => boolean, why: string) => { for (let i = 0; !what(); i++) { assert.ok(i < 400, why); await new Promise((r) => setTimeout(r, 50)); } };
  const log = () => readFileSync(path.join(home, "Library", "Logs", "mana-circle-whatsapp.log"), "utf8");
  const stamped = () => existsSync(day) && readFileSync(day, "utf8").trim() === today;
  const hoursAgo = (h: number) => utimesSync(tried, NOW - h * 3600, NOW - h * 3600);

  await message("cli");
  assert.ok(!existsSync(tried), "another app's Claude leaves it alone");
  say(1, NOW - 40);
  let open = () => {};
  gate = new Promise((r) => { open = r; });
  await message(); // comes back while Mana hasn't answered anything yet
  open();
  await until(stamped, "the first message of the day pulls");
  assert.equal(last(sam), NOW - 40, "a later time on the same day comes along");
  assert.deepEqual(runs.map((r) => [r.job, r.status, r.summary]), [["circle-whatsapp", "ok", "circle-whatsapp: sent the days of 3 people, something new for 1"]]);
  assert.ok(JOBS.some((j) => j.name === runs[0]!.job), "Mana knows the job");

  hoursAgo(2);
  await nothing("once a day");

  writeFileSync(day, "2026-01-01\n");
  older = true;
  asked = [];
  await message();
  await until(() => log().includes("not now"), "it says why in its log");
  older = false;
  assert.deepEqual([asked, stamped(), runs.length], [["POST /api/circle/whatsapp-days"], false, 1], "not yet is no failed run");
  await nothing("and it isn't asked again within the hour");
  hoursAgo(2);
  await message();
  await until(stamped, "an hour later it is");

  // An app that stopped getting messages isn't silence: that run fails, and the day isn't done.
  chat.exec(`UPDATE ZWAMESSAGE SET ZMESSAGEDATE = ZMESSAGEDATE - ${20 * DAY}`); calls.exec(`UPDATE ZWACDCALLEVENT SET ZDATE = ZDATE - ${20 * DAY}`);
  writeFileSync(day, "2026-01-01\n");
  hoursAgo(2);
  await message();
  await until(() => runs.length === 3, "a failed run is reported");
  assert.equal(runs[2]!.status, "failed");
  assert.match(runs[2]!.summary, /no message since .* still linked/);
  assert.ok(!stamped());

  // ── In Mana: what it takes, and whose word counts ──
  const rows = (o: object) => readLaptopDays([{ id: sam, chat: "Sam Rivera", at: [NOW], ...o }], NOW);
  assert.ok(rows({}));
  for (const bad of [{ id: "1" }, { chat: "" }, { chat: "…" }, { at: [NOW + 2 * DAY] }, { at: [5] }, { at: ["x"] }, { at: null }]) assert.equal(rows(bad), null, JSON.stringify(bad));
  assert.equal(readLaptopDays({}, NOW), null);
  assert.equal(as(() => saveLaptopDays([{ id: lee, chat: "Lee Wong", at: [NOW] }, { id: 999, chat: "X", at: [NOW] }], ZONE)), 0, "his no, and somebody who's gone");
  assert.equal(as(() => saveLaptopDays([{ id: oyku, chat: "Somebody Else", at: [NOW] }], ZONE)), 0, "he picked another chat");
  assert.equal(as(() => saveLaptopDays([{ id: sam, chat: "Sam Rivera", at: [NOW - 50] }], ZONE)), 0, "an older time on a known day is nothing new");

  // A chat Mana watches keeps its own spelling, with the days and the photo that came with it.
  as(() => saveTouches(nobody, "whatsapp", "DANA LEE", new Map([["2026-01-05", Date.parse("2026-01-05T10:00:00+08:00") / 1000]])));
  as(() => saveLaptopDays([{ id: nobody, chat: "Dana Lee", at: [ago(1)] }], ZONE));
  assert.equal(as(() => getPerson(nobody))!.wa_link, "DANA LEE");
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM circle_touches WHERE person_id = ?`).get(nobody) as { n: number }).n, 2);

  // The watched chats are read next to it, and take nothing the laptop brought away.
  const watched = path.join(dir, "whatsapp");
  mkdirSync(watched);
  writeFileSync(path.join(watched, "groups.json"), JSON.stringify({ groups: [{ name: "Dana Lee", phone: "+6590000009" }] }));
  const heard = (when: number) => writeFileSync(path.join(watched, "state.json"), JSON.stringify({ messages: [{ group: "Dana Lee", sender: "Dana Lee", ts: when * 1000, text: "hi", out: false }] }));
  heard(ago(1));
  let told = 0;
  const sync = createCircleSync({ home: watched, zone: ZONE, file: async () => Buffer.alloc(0), week: async () => [], changed: () => { told++; } });
  await as(() => sync.whatsapp());
  assert.deepEqual([last(sam), last(oyku)], [NOW - 40, ago(12)]);
  const before = told;
  await as(() => sync.whatsapp());
  assert.equal(told, before, "nothing new, nobody told");
  heard(NOW - 10);
  await as(() => sync.whatsapp());
  assert.deepEqual([last(nobody), told], [NOW - 10, before + 1], "a new message reaches Circles, and an open page hears of it");
  console.log("circle-laptop.test.ts passed");
} finally {
  server.close();
  for (const d of [chat, calls, contacts, db]) d.close();
  rmSync(dir, { recursive: true, force: true });
}
