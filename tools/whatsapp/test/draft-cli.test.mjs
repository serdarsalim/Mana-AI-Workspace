// draft.mjs, the CLI that queues a draft, against a fake watcher on a free loopback port.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeClaude } from "./fake-claude.mjs";

const TOOL = join(dirname(fileURLToPath(import.meta.url)), "..");
const DRAFT = join(TOOL, "draft.mjs");

// A watcher stand-in: records each request and answers with answer(req, body).
async function fakeWatcher(answer) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : undefined;
      seen.push({ method: req.method, url: req.url, host: req.headers.host, origin: req.headers.origin, type: req.headers["content-type"], body });
      const [code, json] = answer(req, body);
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(json));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { port: server.address().port, seen, close: () => new Promise((r) => server.close(r)) };
}

function run(args, { input, env: extra = {}, home } = {}) {
  const env = { ...process.env, WA_HOME: home ?? mkdtempSync(join(tmpdir(), "wa-cli-")), ...extra };
  if (!("WA_PORT" in extra)) delete env.WA_PORT;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [DRAFT, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(input ?? "");
  });
}

const queued = (body, extra = {}) => [201, { ok: true, draft: { id: "Ab3_x-9z", chat: body.chat, text: body.text, from: body.from, status: "pending", ...extra }, telegram: "sent" }];

test("draft.mjs queues a draft: chat and text, from cli, on the loopback under the watcher's own Host", async () => {
  const w = await fakeWatcher((req, body) => queued(body));
  try {
    const r = await run(["Automation Check", "Yarın 10'da bakalım.", "--port", String(w.port)]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, `queued Ab3_x-9z → "Automation Check"; waiting for approval in the cockpit; Telegram says so\n`);
    assert.deepEqual(w.seen, [{ method: "POST", url: "/drafts", host: `127.0.0.1:${w.port}`, origin: undefined, type: "application/json", body: { chat: "Automation Check", text: "Yarın 10'da bakalım.", from: "cli" } }]);
  } finally {
    await w.close();
  }
});

test("draft.mjs: --text - reads stdin, --from labels it, and the port comes from the env file", async () => {
  const w = await fakeWatcher((req, body) => queued(body));
  const home = mkdtempSync(join(tmpdir(), "wa-cli-"));
  try {
    writeFileSync(join(home, "env"), `WA_PORT=${w.port}\n`);
    const r = await run(["Automation Check", "--text", "-", "--from", "nightly-report"], { home, input: "line one\nline two\n" });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(w.seen[0].body, { chat: "Automation Check", text: "line one\nline two\n", from: "nightly-report" });
    const dashed = await run(["--port", String(w.port), "Automation Check", "--", "--not an option"], { home });
    assert.equal(dashed.code, 0, dashed.err);
    assert.equal(w.seen[1].body.text, "--not an option");
  } finally {
    await w.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("draft.mjs: when Telegram isn't set up or didn't take it, it says where the approval is", async () => {
  let telegram = "skipped";
  const w = await fakeWatcher((req, body) => [201, { ...queued(body)[1], telegram }]);
  try {
    const a = await run(["Automation Check", "x", "--port", String(w.port)]);
    assert.equal(a.out, `queued Ab3_x-9z → "Automation Check"; waiting for approval in the cockpit (Telegram isn't set up, so the watcher's log has the message)\n`);
    telegram = "failed: Unauthorized";
    const b = await run(["Automation Check", "x", "--port", String(w.port)]);
    assert.equal(b.out, `queued Ab3_x-9z → "Automation Check"; waiting for approval in the cockpit (Telegram didn't take the message: Unauthorized)\n`);
    assert.deepEqual([a.code, b.code], [0, 0]);
  } finally {
    await w.close();
  }
});

test("draft.mjs: a refusal or a bad draft exits 1 with the watcher's reason", async () => {
  const w = await fakeWatcher((req, body) => body.chat === "Someone Else"
    ? [403, { error: 'chat "Someone Else" is not in sendTo or the watched groups', draft: { id: "zzzzzzzz", status: "refused" } }]
    : [400, { error: "text is 5000 characters; at most 4000" }]);
  try {
    const no = await run(["Someone Else", "Merhaba", "--port", String(w.port)]);
    assert.deepEqual([no.code, no.out, no.err], [1, "", `refused: chat "Someone Else" is not in sendTo or the watched groups\n`]);
    const bad = await run(["Automation Check", "x".repeat(5000), "--port", String(w.port)]);
    assert.deepEqual([bad.code, bad.err], [1, "not queued: text is 5000 characters; at most 4000\n"]);
  } finally {
    await w.close();
  }
});

test("draft.mjs: no watcher on the port exits 1 and says so", async () => {
  const w = await fakeWatcher(() => [500, {}]);
  const port = w.port;
  await w.close(); // a port that was free a moment ago and has nothing on it now
  const r = await run(["Automation Check", "x", "--port", String(port)]);
  assert.equal(r.code, 1);
  assert.equal(r.err, `the WhatsApp watcher is not running on this machine (nothing answers on 127.0.0.1:${port})\n`);
});

test("draft.mjs: usage mistakes exit 2 and ask nothing", async () => {
  const w = await fakeWatcher((req, body) => queued(body));
  try {
    const p = ["--port", String(w.port)];
    for (const [args, why] of [
      [[], /nothing to queue/],
      [["Automation Check"], /give the chat and the text/],
      [["Automation Check", "a", "b"], /give the chat and the text/],
      [["Automation Check", "   "], /the text is empty/],
      [["  ", "x"], /the chat name is empty/],
      [["Automation Check", "x", "--sned"], /unknown option --sned/],
      [["Automation Check", "x", "--from"], /--from needs a value/],
      [["--list", "Automation Check"], /--list takes no chat or text/],
    ]) {
      const r = await run([...args, ...p]);
      assert.equal(r.code, 2, `${args.join(" ")}: ${r.err}`);
      assert.match(r.err, why);
      assert.match(r.err, /usage: node tools\/whatsapp\/draft\.mjs/);
    }
    const port = await run(["Automation Check", "x", "--port", "99999"]);
    assert.deepEqual([port.code, /--port 99999 is not a port/.test(port.err)], [2, true]);
    assert.equal(w.seen.length, 0, "nothing reached the watcher");
    const help = await run(["--help"]);
    assert.deepEqual([help.code, /^usage: /.test(help.out)], [0, true]);
  } finally {
    await w.close();
  }
});

test("draft.mjs --list: the queue as a table, newest first, as the watcher gives it", async () => {
  const now = Date.now();
  const drafts = [
    { id: "Ab3_x-9z", status: "pending", chat: "Automation Check", from: "cli", createdAt: now - 5 * 60_000 },
    { id: "Qq7-Lm2P", status: "sent", chat: "Begüm", from: "mcp:writer", createdAt: now - 3 * 3_600_000 },
    { id: "R0r0R0r0", status: "refused", chat: "Someone Else", from: "cockpit", createdAt: now - 3 * 86_400_000 },
  ];
  let list = drafts;
  const w = await fakeWatcher((req) => (req.method === "GET" && req.url === "/drafts" ? [200, list] : [404, { error: "not found" }]));
  try {
    const r = await run(["--list", "--port", String(w.port)]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, [
      "id        status   chat              from        age",
      "Ab3_x-9z  pending  Automation Check  cli         5m",
      "Qq7-Lm2P  sent     Begüm             mcp:writer  3h",
      "R0r0R0r0  refused  Someone Else      cockpit     3d",
      "",
    ].join("\n"));
    list = [];
    assert.equal((await run(["--list", "--port", String(w.port)])).out, "no drafts\n");
  } finally {
    await w.close();
  }
});

test("draft.mjs against the real watcher (--no-chrome): queued, refused, listed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-home-"));
  copyFileSync(join(TOOL, "groups.example.json"), join(dir, "groups.json"));
  const probe = await fakeWatcher(() => [500, {}]);
  const port = probe.port;
  await probe.close();
  const env = { ...process.env, WA_HOME: dir, WA_PORT: String(port), WA_CLAUDE_BIN: fakeClaude(dir), FAKE_CLAUDE_MODE: "ok" };
  for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "WA_GOOGLE_KEY", "WA_MCP_CONFIG", "WA_QUIET_MINUTES", "WA_POLL_SECONDS", "WA_APPROVAL_BOT_TOKEN", "WA_COCKPIT_URL", "WA_DRAFT_TTL_HOURS", "WA_COCKPIT_SECRET"]) delete env[k];
  const child = spawn(process.execPath, [join(TOOL, "watcher.mjs"), "--no-chrome"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  try {
    for (let i = 0; i < 100 && !log.includes("drafts: "); i++) await new Promise((r) => setTimeout(r, 50));
    const opts = { home: dir, env: { WA_PORT: String(port) } };
    const q = await run(["Automation Check", "Merhaba, yarın 10'da."], opts);
    assert.equal(q.code, 0, q.err + log);
    assert.match(q.out, /^queued [A-Za-z0-9_-]{8} → "Automation Check"; waiting for approval in the cockpit \(Telegram isn't set up, so the watcher's log has the message\)\n$/);
    const no = await run(["Someone Else", "Merhaba"], opts);
    assert.deepEqual([no.code, no.err], [1, `refused: chat "Someone Else" is not in sendTo or the watched groups\n`]);
    const list = await run(["--list"], opts);
    assert.equal(list.code, 0, list.err);
    assert.match(list.out, /^id {8}status {3}chat {14}from {2}age\n[A-Za-z0-9_-]{8} {2}refused  Someone Else {6}cli {3}0m\n[A-Za-z0-9_-]{8} {2}pending  Automation Check  cli {3}0m\n$/);
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, log);
    rmSync(dir, { recursive: true, force: true });
  }
});
