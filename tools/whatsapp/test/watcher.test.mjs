// watcher.mjs end to end, without WhatsApp: --no-chrome reads the example fixture and a fake claude answers.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, copyFileSync, readFileSync, writeFileSync, existsSync, rmSync, mkdirSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeClaude } from "./fake-claude.mjs";
import { fakeWhisper, TRANSCRIPT } from "./fake-whisper.mjs";
import { encodeWav } from "../lib/voice.mjs";
import { VOICE_LINE } from "../lib/triage.mjs";

const HERE = fileURLToPath(new URL("..", import.meta.url));
const WATCHER = join(HERE, "watcher.mjs");

function home({ groups = true, fixture = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wa-home-"));
  if (groups) copyFileSync(join(HERE, "groups.example.json"), join(dir, "groups.json"));
  if (fixture) copyFileSync(join(HERE, "fixture.example.json"), join(dir, "fixture.json"));
  return dir;
}

function envFor(dir, extra = {}) {
  const env = { ...process.env, WA_HOME: dir, WA_CLAUDE_BIN: fakeClaude(dir), FAKE_CLAUDE_MODE: "ok", FAKE_CLAUDE_DUMP: join(dir, "claude-call.json"), ...extra };
  for (const k of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "WA_GOOGLE_KEY", "WA_MCP_CONFIG", "WA_MODEL", "WA_PORT", "WA_QUIET_MINUTES", "WA_POLL_SECONDS", "WA_APPROVAL_BOT_TOKEN", "WA_COCKPIT_URL", "WA_DRAFT_TTL_HOURS", "WA_COCKPIT_SECRET",
    "WA_VOICE", "WA_WHISPER_BIN", "WA_WHISPER_MODEL", "WA_VOICE_LANGUAGE", "WA_VOICE_TIMEOUT_MINUTES", "WA_VOICE_WAIT_MINUTES", "WA_LISTEN"]) if (!(k in extra)) delete env[k];
  // No whisper unless a test brings its fake: this Mac's own whisper-cli must not decide a test.
  if (!("WA_WHISPER_BIN" in extra)) env.WA_WHISPER_BIN = join(dir, "no-whisper-cli");
  return env;
}

// The example home plus a voice note with a WAV (two seconds of silence, which the fake whisper "hears"
// as its transcript) in a chat whose voice notes everyone may read.
function voiceHome() {
  const dir = home();
  const groups = JSON.parse(readFileSync(join(dir, "groups.json"), "utf8"));
  groups.groups[0].voice = "everyone";
  writeFileSync(join(dir, "groups.json"), JSON.stringify(groups));
  const fixture = JSON.parse(readFileSync(join(dir, "fixture.json"), "utf8"));
  fixture["Quote portal"].push({ id: "fixture-audio", ts: 1796609520000, sender: "Maya", text: "[voice note]", links: [], out: false, voice: true, audio: "note.wav" });
  writeFileSync(join(dir, "fixture.json"), JSON.stringify(fixture));
  writeFileSync(join(dir, "note.wav"), Buffer.from(encodeWav(new Float32Array(32_000), 16000)));
  writeFileSync(join(dir, "model.bin"), "");
  return dir;
}

function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [WATCHER, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("close", (code) => resolve({ code, out }));
  });
}

test("an unknown option stops it at once", async () => {
  const r = await run(["--onse"], { ...process.env });
  assert.equal(r.code, 2);
  assert.match(r.out, /unknown option --onse/);
});

test("the brief's dry run: an empty home, nothing to do, exit 0", async () => {
  const dir = home({ groups: false, fixture: false });
  try {
    const r = await run(["--once", "--no-chrome"], envFor(dir));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /groups: no .*groups\.json yet/);
    assert.match(r.out, /fixture: no .*fixture\.json, nothing to read/);
    assert.match(r.out, /triage: nothing to triage/);
    assert.ok(existsSync(join(dir, "state.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a fixture dry run asks Claude and logs the issues and the Telegram message it would have sent", async () => {
  const dir = home();
  try {
    const r = await run(["--once", "--no-chrome"], envFor(dir));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /poll \(fixture\): Quote portal \+5 \(5 in the fixture\)/);
    assert.match(r.out, /voice: notes won't be transcribed: whisper not installed \(no .*no-whisper-cli\)/);
    assert.match(r.out, /dry run Quote portal: 5 messages → 1 issue\(s\), 1 skip\(s\), \$0\.012 on claude-opus-5-6; nothing written, nothing marked/);
    assert.match(r.out, /would file it: "The quote email shows the price without the discount"/);
    assert.match(r.out, /would add a task to Alex's week: "Check which price the quote email takes"/);
    assert.match(r.out, /would tell Alex in Telegram:\n\*Dana · Quote portal\*: The quote email shows the price without the discount/);
    const call = JSON.parse(readFileSync(join(dir, "claude-call.json"), "utf8"));
    const prompt = call.args[1];
    assert.match(prompt, /\[2026-12-07 10:02 UTC\+08:00\] Dana: Hi Alex/);
    assert.match(prompt, /\[2026-12-07 10:09 UTC\+08:00\] Alex \(me\): Looking into it/);
    assert.match(prompt, /\[2026-12-07 10:06 UTC\+08:00\] Ben: \[voice, transcribed\] Alex, it happened to two more this morning/, "a transcribed voice note reaches Claude with its marker");
    assert.ok(prompt.includes(VOICE_LINE), "and the prompt says what the marker means");
    const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    assert.equal(state.messages.filter((m) => !m.triagedAt).length, 5, "a dry run marks nothing");
    assert.ok(!existsSync(join(dir, "triage.jsonl")) && !existsSync(join(dir, "skipped.jsonl")), "and writes no logs");
    const again = await run(["--once", "--no-chrome"], envFor(dir, { FAKE_CLAUDE_MODE: "crash" }));
    assert.equal(again.code, 0, "the second run reuses the kept answer, so a broken claude doesn't matter");
    assert.match(again.out, /\(kept answer\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("which Claude: Alex's default for all chats from claude.json, WA_MODEL under it", async () => {
  const dir = home();
  const after = (args, flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
  const call = () => JSON.parse(readFileSync(join(dir, "claude-call.json"), "utf8")).args;
  try {
    // No claude.json: WA_MODEL, the CLI's own effort.
    const env = envFor(dir, { WA_MODEL: "claude-opus-5-6" });
    let r = await run(["--once", "--no-chrome"], env);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /claude-opus-5-6, capped at \$1\.2/);
    assert.deepEqual([after(call(), "--model"), after(call(), "--effort")], ["claude-opus-5-6", null]);
    // The default for all chats, as the cockpit writes it; a fresh state so Claude is asked again.
    rmSync(join(dir, "state.json"));
    writeFileSync(join(dir, "claude.json"), JSON.stringify({ model: "claude-fable-5-2", effort: "high" }));
    r = await run(["--once", "--no-chrome"], env);
    assert.match(r.out, /claude-fable-5-2 at high effort, capped at/);
    assert.match(r.out, /dry run Quote portal: .*\$0\.012 on claude-fable-5-2 at high effort;/);
    assert.deepEqual([after(call(), "--model"), after(call(), "--effort"), after(call(), "--max-budget-usd")], ["claude-fable-5-2", "high", "3"], "Fable's guard is 2.5 times Opus's");
    // What an older entry says of its own Claude changes nothing.
    rmSync(join(dir, "state.json"));
    const groups = JSON.parse(readFileSync(join(dir, "groups.json"), "utf8"));
    Object.assign(groups.groups[0], { model: "claude-haiku-4-5", effort: "low" });
    writeFileSync(join(dir, "groups.json"), JSON.stringify(groups));
    r = await run(["--once", "--no-chrome"], env);
    assert.deepEqual([after(call(), "--model"), after(call(), "--effort")], ["claude-fable-5-2", "high"]);
    // A claude.json that doesn't read is said in the log and left out.
    rmSync(join(dir, "state.json"));
    writeFileSync(join(dir, "claude.json"), "{ nope");
    r = await run(["--once", "--no-chrome"], env);
    assert.match(r.out, /error claude: .*claude\.json doesn't parse/);
    assert.deepEqual([after(call(), "--model"), after(call(), "--effort")], ["claude-opus-5-6", null]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a voice note end to end: the fixture's WAV, whisper, the transcript in Claude's prompt, the WAV gone", async () => {
  const dir = voiceHome();
  try {
    const r = await run(["--once", "--no-chrome"], envFor(dir, { WA_WHISPER_BIN: fakeWhisper(dir), WA_WHISPER_MODEL: join(dir, "model.bin"), FAKE_WHISPER_MODE: "ok", FAKE_WHISPER_DUMP: join(dir, "whisper-call.json") }));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /voice: transcribing with .*whisper-cli and model\.bin/);
    assert.match(r.out, /poll \(fixture\): Quote portal \+6, 1 voice note fetched \(6 in the fixture\)/);
    assert.match(r.out, /voice Quote portal: 0:02 note transcribed in \d+s/);
    assert.ok(r.out.includes(`voice Quote portal (fixture): ${JSON.stringify(TRANSCRIPT)}`), "a fixture run may show the transcript");
    assert.match(r.out, new RegExp(`voice Quote portal: would post back ${TRANSCRIPT.length} chars \\(fixture run\\)`));
    assert.doesNotMatch(r.out, /Maya · Quote portal.*🎙/, "routine voice notes do not become Telegram alerts");
    assert.match(r.out, /dry run Quote portal: 6 messages → 1 issue\(s\)/);
    const prompt = JSON.parse(readFileSync(join(dir, "claude-call.json"), "utf8")).args[1];
    assert.ok(prompt.includes(`Maya: [voice, transcribed] ${TRANSCRIPT}`), prompt);
    assert.ok(prompt.includes(VOICE_LINE));
    const { args } = JSON.parse(readFileSync(join(dir, "whisper-call.json"), "utf8"));
    assert.deepEqual([args[args.indexOf("-m") + 1], args[args.indexOf("-l") + 1]], [join(dir, "model.bin"), "auto"]);
    assert.deepEqual(readdirSync(join(dir, "work", "voice")), [], "the WAV goes with the transcript");
    const note = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).messages.find((m) => m.id === "fixture-audio");
    assert.deepEqual([note.voice.status, note.voice.seconds, note.text], ["done", 2, `[voice, transcribed] ${TRANSCRIPT}`]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a voice note without whisper: it fails at once with the reason, and its thread goes on", async () => {
  const dir = voiceHome();
  try {
    const r = await run(["--once", "--no-chrome"], envFor(dir, { WA_WHISPER_BIN: join(dir, "nope", "whisper-cli"), WA_WHISPER_MODEL: join(dir, "model.bin") }));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /voice: notes won't be transcribed: whisper not installed \(no .*nope\/whisper-cli\)/);
    assert.match(r.out, /poll \(fixture\): Quote portal \+6 \(6 in the fixture\)/);
    assert.match(r.out, /dry run Quote portal: 6 messages/);
    const prompt = JSON.parse(readFileSync(join(dir, "claude-call.json"), "utf8")).args[1];
    assert.ok(prompt.includes("Maya: [voice note, not transcribed: whisper not installed]"), prompt);
    assert.ok(!existsSync(join(dir, "work", "voice")) || readdirSync(join(dir, "work", "voice")).length === 0, "no audio kept");
    const off = await run(["--once", "--no-chrome"], envFor(dir, { WA_VOICE: "0" }));
    assert.match(off.out, /voice: notes won't be transcribed: WA_VOICE is off/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failing claude makes --once exit 1 and leaves the messages waiting", async () => {
  const dir = home();
  try {
    const r = await run(["--once", "--no-chrome", "--force"], envFor(dir, { FAKE_CLAUDE_MODE: "error" }));
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /error triage Quote portal \(claude\): claude failed: Invalid API key/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pause: a paused chat isn't read or triaged; on Resume what came in meanwhile is kept as read, not acted on", async () => {
  const dir = home();
  const setPaused = (on) => {
    const g = JSON.parse(readFileSync(join(dir, "groups.json"), "utf8"));
    if (on) g.groups[0].paused = true;
    else delete g.groups[0].paused;
    writeFileSync(join(dir, "groups.json"), JSON.stringify(g));
  };
  try {
    setPaused(true);
    const r = await run(["--once", "--no-chrome", "--force"], envFor(dir));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /pause Quote portal: paused, nothing in it is read or acted on until it's resumed/);
    assert.match(r.out, /poll \(fixture\): no groups/);
    assert.match(r.out, /triage: nothing to triage/);
    assert.ok(!existsSync(join(dir, "claude-call.json")), "no Claude for a paused chat");
    let state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    assert.deepEqual([state.messages.length, Object.keys(state.paused)], [0, ["Quote portal"]]);

    setPaused(false);
    const again = await run(["--once", "--no-chrome", "--force"], envFor(dir));
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /pause Quote portal: resumed; what came in while it was paused is kept as read, not acted on/);
    assert.match(again.out, /poll \(fixture\): Quote portal \+0, 5 from the pause, not acted on \(5 in the fixture\)/);
    assert.match(again.out, /triage: nothing to triage/);
    assert.ok(!existsSync(join(dir, "claude-call.json")), "nothing from the pause goes to Claude");
    state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    assert.deepEqual(state.messages.map((m) => [m.history, m.paused, !!m.triagedAt]), Array(5).fill([true, true, true]));
    assert.deepEqual([state.paused, state.rebase], [{}, {}], "the first read after the Resume used it up");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Replies end to end, Live and no cockpit: an @mana gets Mana's answer on its own, a question to Alex a draft that waits for him", async () => {
  const dir = home();
  const T = Date.now();
  const g = JSON.parse(readFileSync(join(dir, "groups.json"), "utf8"));
  g.groups[0].replies = "live";
  writeFileSync(join(dir, "groups.json"), JSON.stringify(g));
  writeFileSync(join(dir, "fixture.json"), JSON.stringify({ "Quote portal": [
    { id: "fixture-mana", ts: T - 3 * 60_000, sender: "Elif", text: "@mana Pro paket ne kadar?", links: [], out: false, seenAt: T - 150_000 },
    { id: "fixture-ask", ts: T - 3 * 60_000, sender: "Murat", text: "Alex, toplantı yarın mı?", links: [], out: false, seenAt: T - 150_000 },
  ] }));
  // Its Replies have been Live for ten minutes, so both messages came after that. No cockpit: Mana answers from the thread.
  writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, replies: { "Quote portal": { mana: T - 600_000, ask: T - 600_000 } } }));
  const port = await freePort();
  const answer = JSON.stringify({ needs: false, language: "tr", answer: "Pro paket ayda 40 EUR.", reply: "Evet, yarın 15:00.", to: "Murat", reason: "asks Alex" });
  const child = spawn(process.execPath, [WATCHER, "--no-chrome"], { env: envFor(dir, { WA_PORT: String(port), FAKE_CLAUDE_ANSWER: answer }), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  try {
    for (let i = 0; i < 100 && !(out.includes("an answer for Alex to approve") && out.includes("send ") && out.includes("failed: no WhatsApp")); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(out, /replies Quote portal: Mana answers, 28 chars, draft \S+, from the thread alone \(\$0\.012\)/);
    assert.match(out, /send \S+ → "Quote portal": Mana's answer, on its own \(28 chars\)/);
    assert.match(out, /draft \S+ → "Quote portal": an answer for Alex to approve \(18 chars\)/);
    assert.doesNotMatch(out, /triage Quote portal/, "neither waited for the triage's quiet window");
    const drafts = (await request(port, "/drafts")).json;
    const mana = drafts.find((d) => d.mana);
    const ask = drafts.find((d) => !d.mana);
    assert.deepEqual([mana.text, mana.from, mana.by, mana.auto, mana.answers, mana.status, mana.error], ["Mana: Pro paket ayda 40 EUR.", "mana", "auto:mana", true, "fixture-mana", "failed", "no WhatsApp in fixture mode"]);
    assert.deepEqual([ask.text, ask.from, ask.by, ask.auto, ask.answers, ask.status], ["Evet, yarın 15:00.", "mana", null, false, "fixture-ask", "pending"], "the draft answer waits for Alex");
    const sent = readFileSync(join(dir, "work", "sent.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(sent.map((l) => [l.mana, l.auto, l.by, l.answers, l.status]), [[true, true, "auto:mana", "fixture-mana", "failed"]], "an @mana answer is logged as automatic");
    // Telegram: the failed send, as any send nobody was asked about; the draft answer, as any draft.
    assert.match(out, /it would have sent:\n\*Quote portal\*: Not sent: /);
    assert.match(out, /it would have sent:\nDraft ready to review in \*Quote portal\*\./);
    const call = JSON.parse(readFileSync(join(dir, "claude-call.json"), "utf8"));
    const flag = (k) => call.args[call.args.indexOf(k) + 1];
    assert.deepEqual([flag("--max-budget-usd"), flag("--tools"), call.args.includes("--mcp-config")], ["0.25", "", false], "no tools, the reply cap");
    const page = (await request(port, `/messages?chat=${encodeURIComponent("Quote portal")}`)).json;
    assert.deepEqual(page.drafts.filter((d) => d.status === "pending").map((d) => [d.answers, d.asker]), [["fixture-ask", "Murat"]]);
    const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    assert.deepEqual(state.messages.map((m) => [m.id, !!m.mana?.draft, !!m.ask?.draft]), [["fixture-mana", true, false], ["fixture-ask", false, true]]);
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    rmSync(dir, { recursive: true, force: true });
  }
});

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

function request(port, path, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers: body === undefined ? headers : { "content-type": "application/json", ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(body); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, type: res.headers["content-type"], body, json });
      });
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
  });
}

test("the loopback server: status without message text, 404s for the QR, guards, poll, SIGTERM", async () => {
  const dir = home();
  const port = await freePort();
  const child = spawn(process.execPath, [WATCHER, "--no-chrome"], { env: envFor(dir, { WA_PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  try {
    for (let i = 0; i < 100 && !out.includes("dry run Quote portal"); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(out, /http: listening on 127\.0\.0\.1:/);

    const s = await request(port, "/status");
    assert.equal(s.status, 200);
    assert.equal(s.json.mode, "fixture");
    assert.equal(s.json.pollSeconds, 90, "a fixture is read on a timer: it has no chat list to listen to");
    assert.equal(s.json.listening, false, "a fixture has no chat list to listen to");
    assert.equal(s.json.listenProblem, null, "and that's no problem");
    assert.equal(s.json.listenProblemSince, null);
    assert.equal(s.json.lastChange, null);
    assert.deepEqual(Object.keys(s.json.groups), ["Quote portal"]);
    assert.equal(s.json.groups["Quote portal"].messages, 5);
    assert.equal(s.json.groups["Quote portal"].waiting, 5);
    assert.equal(s.json.groups["Quote portal"].voicePending, 0);
    assert.equal(s.json.transcribing, false);
    assert.equal(s.json.sheetsEmail, null, "no Google key, so no email to share the sheets with");
    assert.doesNotMatch(s.body, /Looking into it|Hi Alex|Thank you|quotes\.example/, "no message text in the status");
    assert.equal(s.type, "application/json");

    assert.equal((await request(port, "/status", { headers: { host: `evil.example:${port}` } })).status, 421);
    assert.equal((await request(port, "/status", { headers: { origin: "https://evil.example" } })).status, 403);
    const qr = await request(port, "/qr.png");
    assert.equal(qr.status, 404);
    assert.equal(qr.json.state, "starting");
    assert.equal((await request(port, "/shot.png")).status, 404);
    assert.equal((await request(port, "/status", { method: "POST" })).status, 405);
    assert.equal((await request(port, "/nope")).status, 404);

    const poll = await request(port, "/poll", { method: "POST" });
    assert.equal(poll.status, 200);
    assert.equal(poll.json.ok, true);
    assert.equal(poll.json.read, "Quote portal +0 (5 in the fixture)");
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    rmSync(dir, { recursive: true, force: true });
  }
  assert.match(out, /stopping \(SIGTERM\)/);
});

test("a chat renamed in groups.json, the same WhatsApp chat by its id, keeps its messages", async () => {
  const dir = home();
  const file = join(dir, "groups.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  data.groups[0].jid = "120363041234567890@g.us";
  writeFileSync(file, JSON.stringify(data));
  const port = await freePort();
  const child = spawn(process.execPath, [WATCHER, "--no-chrome"], { env: envFor(dir, { WA_PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  try {
    for (let i = 0; i < 100 && !out.includes("dry run Quote portal"); i++) await new Promise((r) => setTimeout(r, 100));
    // The page's "Use WhatsApp's name": the same entry, the same id, a new name.
    data.groups[0].name = "Quote portal 2026";
    writeFileSync(file, JSON.stringify(data));
    const chats = (await request(port, "/chats")).json;
    assert.deepEqual(chats.chats.map((c) => [c.name, c.jid, c.type]), [["Quote portal 2026", "120363041234567890@g.us", "group"]]);
    const page = (await request(port, `/messages?chat=${encodeURIComponent("Quote portal 2026")}`)).json;
    assert.equal(page.messages.length, 5, "the fixture's five messages moved with it");
    const old = (await request(port, `/messages?chat=${encodeURIComponent("Quote portal")}`)).json;
    assert.deepEqual([old.chat.kind, old.messages.length], ["send-only", 0], "the old name is still a send-only chat in the example, with no messages of its own");
    assert.match(out, /groups: "Quote portal" is now "Quote portal 2026", the same WhatsApp chat: 5 message\(s\) and 0 draft\(s\) moved with it/);
    const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    assert.deepEqual([state.chatIds, state.renamed], [{ "Quote portal 2026": "120363041234567890@g.us", "Quote portal": "title:Quote portal" }, { "Quote portal": "Quote portal 2026" }]);
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a chat renamed in groups.json, a group known by its title alone, keeps its messages", async () => {
  const dir = home();
  const file = join(dir, "groups.json");
  const data = JSON.parse(readFileSync(file, "utf8"));
  // As it stands once WhatsApp's new title is in: Mana's own name for it is still the old one.
  data.groups[0].title = "Quote portal 2026";
  data.sendTo = [];
  writeFileSync(file, JSON.stringify(data));
  const port = await freePort();
  const child = spawn(process.execPath, [WATCHER, "--no-chrome"], { env: envFor(dir, { WA_PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  try {
    for (let i = 0; i < 100 && !out.includes("dry run Quote portal"); i++) await new Promise((r) => setTimeout(r, 100));
    data.groups[0].name = "Quote portal 2026";
    delete data.groups[0].title;
    writeFileSync(file, JSON.stringify(data));
    const chats = (await request(port, "/chats")).json;
    assert.deepEqual(chats.chats.map((c) => [c.name, c.jid, c.type]), [["Quote portal 2026", null, null]]);
    const page = (await request(port, `/messages?chat=${encodeURIComponent("Quote portal 2026")}`)).json;
    assert.equal(page.messages.length, 5, "the fixture's five messages moved with it");
    assert.match(out, /groups: "Quote portal" is now "Quote portal 2026", the same WhatsApp chat: 5 message\(s\) and 0 draft\(s\) moved with it/);
    const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    assert.deepEqual([state.chatIds, state.renamed], [{ "Quote portal 2026": "title:Quote portal 2026" }, { "Quote portal": "Quote portal 2026" }]);
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("drafts end to end: refused, queued, decided with the key or the cockpit's secret, sent (and failed, with no WhatsApp), auto, the page", async () => {
  const dir = home({ fixture: false });
  const port = await freePort();
  const SECRET = "e2e-cockpit-secret-0123456789";
  const child = spawn(process.execPath, [WATCHER, "--no-chrome"], { env: envFor(dir, { WA_PORT: String(port), WA_COCKPIT_SECRET: SECRET }), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  const waitFor = async (re) => {
    for (let i = 0; i < 100 && !re.test(out); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, re);
  };
  const post = (path, body, headers = {}) => request(port, path, { method: "POST", body, headers });
  // The key lives in work/drafts.jsonl (and Alex's Telegram), never in an answer.
  const keyOf = (id) => readFileSync(join(dir, "work", "drafts.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((d) => d.id === id).at(-1).key;
  const status = async () => (await request(port, "/status")).json;
  try {
    await waitFor(/drafts: 0 pending; Telegram's buttons open https:\/\/mana\.example\.com; approval bot off; cockpit door open/);
    await waitFor(/groups: sendTo "Quote portal"/);

    // (a) a chat that isn't allowed: 403, kept as refused, logged
    const no = await post("/drafts", { chat: "Someone Else", text: "Merhaba", from: "e2e" });
    assert.equal(no.status, 403);
    assert.equal(no.json.error, 'chat "Someone Else" is not in sendTo or the watched groups');
    assert.equal(no.json.draft.status, "refused");
    assert.ok(!("key" in no.json.draft));
    assert.match(out, /draft refused: "Someone Else" is not in groups\.json sendTo or groups/);

    // (b) an allowed one waits for Alex; with no Telegram settings the log shows the message and its button
    const a = await post("/drafts", { chat: "Quote portal", text: "Yarın 10'da bakalım.\nAlex", from: "e2e" });
    assert.equal(a.status, 201);
    const A = a.json.draft;
    assert.deepEqual([A.status, A.chat, A.from, a.json.telegram, "key" in A], ["pending", "Quote portal", "e2e", "skipped", false]);
    const keyA = keyOf(A.id);
    assert.match(keyA, /^[0-9a-f]{32}$/);
    await waitFor(new RegExp(`draft ${A.id} → "Quote portal": queued by e2e \\(25 chars\\), waiting for approval`));
    assert.ok(out.includes("telegram: no telegram settings; it would have sent:\nDraft ready to review in *Quote portal*."), out);

    // one draft, by the page's read: the right key only, and a wrong id answers like a wrong key
    assert.equal((await request(port, `/drafts/${A.id}?k=${"0".repeat(32)}`)).status, 404);
    assert.equal((await request(port, `/drafts/zzzzzzzz?k=${keyA}`)).status, 404);
    const one = await request(port, `/drafts/${A.id}?k=${keyA}`);
    assert.deepEqual([one.status, one.json.text, "key" in one.json], [200, "Yarın 10'da bakalım.\nAlex", false]);

    // (c) reject: a wrong key is refused, the right one decides, a second answer is too late
    assert.deepEqual([(await post(`/drafts/${A.id}/reject`, { key: "f".repeat(32) })).status, (await post(`/drafts/${A.id}/reject`, {})).status], [403, 403]);
    assert.match(out, new RegExp(`approval refused: draft ${A.id}, wrong key`));
    const rej = await post(`/drafts/${A.id}/reject`, { key: keyA, by: "e2e" });
    assert.deepEqual([rej.status, rej.json.draft.status, rej.json.draft.by], [200, "rejected", "e2e"]);
    assert.deepEqual([(await post(`/drafts/${A.id}/approve`, { key: keyA })).status, (await post(`/drafts/${A.id}/approve`, { key: keyA })).json], [409, { error: "already rejected" }]);
    assert.deepEqual((await status()).drafts, { pending: 0, sent: 0, failed: 0 });

    // (d) approved: the send runs at once, and with no WhatsApp it fails through the same bookkeeping
    const B = (await post("/drafts", { chat: "Quote portal", text: "İkinci mesaj", from: "e2e" })).json.draft;
    assert.deepEqual((await status()).drafts, { pending: 1, sent: 0, failed: 0 });
    const ok = await post(`/drafts/${B.id}/approve`, { key: keyOf(B.id), by: "e2e" });
    assert.deepEqual([ok.status, ok.json.draft.status], [200, "approved"]);
    await waitFor(new RegExp(`send ${B.id} failed: no WhatsApp in fixture mode`));
    const sent = readFileSync(join(dir, "work", "sent.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(sent.length, 1);
    assert.deepEqual({ ...sent[0], at: "" }, { at: "", id: B.id, chat: "Quote portal", from: "e2e", by: "e2e", status: "failed", error: "no WhatsApp in fixture mode", chars: 12, auto: false, text: "İkinci mesaj" });
    assert.equal(statSync(join(dir, "work", "sent.jsonl")).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "work", "drafts.jsonl")).mode & 0o777, 0o600);
    const s = await status();
    assert.deepEqual([s.drafts, s.sendTo, s.approvalBot], [{ pending: 0, sent: 0, failed: 1 }, ["Quote portal"], false]);
    assert.doesNotMatch(JSON.stringify(s), /İkinci|Yarın|[0-9a-f]{32}/, "counts and names only");

    // the cockpit's door: its secret and the signed-in login decide without the key
    const C = (await post("/drafts", { chat: "Quote portal", text: "Üçüncü" }, { "x-mana-secret": SECRET, "x-mana-user": "alex@example.com" })).json.draft;
    assert.equal(C.from, "cockpit", "the cockpit didn't say: its door names it");
    assert.equal((await post(`/drafts/${C.id}/reject`, {}, { "x-mana-secret": "not-the-secret-at-all-xx", "x-mana-user": "alex@example.com" })).status, 403);
    assert.equal((await post(`/drafts/${C.id}/reject`, {}, { "x-mana-secret": SECRET })).status, 403, "the secret alone, with no login, isn't the door");
    const viaCockpit = await post(`/drafts/${C.id}/reject`, { by: "ignored" }, { "x-mana-secret": SECRET, "x-mana-user": "alex@example.com" });
    assert.deepEqual([viaCockpit.status, viaCockpit.json.draft.status, viaCockpit.json.draft.by], [200, "rejected", "cockpit:alex@example.com"]);

    // auto: ignored without the secret (the draft waits), and in a chat that doesn't post voice notes back on its
    // own; honoured with the secret in a chat whose notes everyone may read (sent at once; fails here).
    const waits = await post("/drafts", { chat: "Quote portal", text: "Ses kaydı", from: "transcribe", auto: true });
    assert.deepEqual([waits.status, waits.json.draft.status, waits.json.draft.auto], [201, "pending", false]);
    assert.match(out, /auto ignored: no secret/);
    const asks = await post("/drafts", { chat: "Quote portal", text: "Ses kaydı 2", from: "transcribe", auto: true }, { "x-mana-secret": SECRET });
    assert.deepEqual([asks.status, asks.json.draft.status, asks.json.draft.auto], [201, "pending", false]);
    await waitFor(/auto ignored: "Quote portal" doesn't post voice notes back on its own/);
    const groupsFile = join(dir, "groups.json");
    const groups = JSON.parse(readFileSync(groupsFile, "utf8"));
    groups.groups[0].voice = "everyone";
    writeFileSync(groupsFile, JSON.stringify(groups));
    const auto = await post("/drafts", { chat: "Quote portal", text: "Ses kaydı: yarın 10'da", from: "transcribe", kind: "transcript", auto: true }, { "x-mana-secret": SECRET });
    assert.deepEqual([auto.status, auto.json.draft.status, auto.json.draft.by, auto.json.draft.auto, auto.json.draft.kind], [201, "approved", "auto:transcribe", true, "transcript"]);
    await waitFor(new RegExp(`send ${auto.json.draft.id} → "Quote portal": auto:transcribe`));
    await waitFor(new RegExp(`send ${auto.json.draft.id} failed: no WhatsApp in fixture mode`));
    const autoLine = JSON.parse(readFileSync(join(dir, "work", "sent.jsonl"), "utf8").trim().split("\n").at(-1));
    assert.deepEqual([autoLine.auto, autoLine.kind, autoLine.by], [true, "transcript", "auto:transcribe"]);
    // Nobody was asked about it, so its failure is told; B's, which Alex decided himself, isn't.
    await waitFor(/\*Quote portal\*: Not sent: this run has no WhatsApp/);
    assert.doesNotMatch(out, /İkinci mesaj/);

    // (e) the list: every draft, newest first, no keys
    const list = await request(port, "/drafts");
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.json));
    assert.deepEqual(list.json.map((d) => [d.text, d.status]), [["Ses kaydı: yarın 10'da", "failed"], ["Ses kaydı 2", "pending"], ["Ses kaydı", "pending"], ["Üçüncü", "rejected"], ["İkinci mesaj", "failed"], ["Yarın 10'da bakalım.\nAlex", "rejected"], ["Merhaba", "refused"]]);
    assert.doesNotMatch(list.body, /"key"/);
    assert.deepEqual((await request(port, "/drafts?status=pending")).json.map((d) => d.text), ["Ses kaydı 2", "Ses kaydı"]);

    // the approve page, and the guards
    const page = await request(port, `/approve?id=${A.id}&k=${keyA}`);
    assert.equal(page.status, 200);
    assert.match(page.type, /^text\/html/);
    assert.match(page.body, /<title>WhatsApp draft<\/title>/);
    assert.doesNotMatch(page.body, new RegExp(keyA), "the page is the same for every draft");
    assert.equal((await post("/approve", {})).status, 405);
    assert.equal((await request(port, "/drafts", { headers: { origin: "https://evil.example" } })).status, 403);
    assert.equal((await request(port, "/drafts", { headers: { host: `evil.example:${port}` } })).status, 421);
    assert.equal((await post("/drafts", "not json")).status, 400);
    assert.equal((await post("/drafts", { chat: "Quote portal", text: "   " })).status, 400);
    assert.equal((await request(port, `/drafts/${A.id}/approve`)).status, 405);
    assert.equal((await request(port, `/drafts/${A.id}/send`, { method: "POST", body: {} })).status, 404);
    assert.doesNotMatch(out, /Yarın|İkinci|Üçüncü|Ses kaydı/, "no draft text in the log or notification");
    // A fixture run with the secret posts no card to the Pro's own cockpit: the log says what the card would say.
    assert.match(out, /notifications: off \(a fixture run posts only to the cockpit WA_COCKPIT_API names\)\n/);
    assert.match(out, /notifications: off \(a fixture run posts only to the cockpit WA_COCKPIT_API names\); the card would say: Couldn't send to Quote portal: this run has no WhatsApp\./);
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a restart fails what was still approved, rather than sending it again", async () => {
  const dir = home({ fixture: false });
  const port = await freePort();
  try {
    const now = Date.now();
    const base = { from: "e2e", by: "e2e", sentAt: null, waId: null, error: null, auto: false, telegram: { messageId: null }, expiresAt: now + 3_600_000 };
    mkdirSync(join(dir, "work"), { recursive: true });
    writeFileSync(join(dir, "work", "drafts.jsonl"), [
      { ...base, id: "flying01", key: "a".repeat(32), chat: "Quote portal", text: "half way", createdAt: now - 60_000, status: "approved", decidedAt: now - 30_000 },
      { ...base, id: "waiting1", key: "b".repeat(32), chat: "Quote portal", text: "still pending", createdAt: now - 60_000, status: "pending", by: null, decidedAt: null },
      { ...base, id: "too-late", key: "c".repeat(32), chat: "Quote portal", text: "old", createdAt: now - 90_000_000, expiresAt: now - 3_600_000, status: "pending", by: null, decidedAt: null },
    ].map((d) => JSON.stringify(d)).join("\n") + "\n");
    const child = spawn(process.execPath, [WATCHER, "--no-chrome"], { env: envFor(dir, { WA_PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const exited = new Promise((r) => child.on("close", (code) => r(code)));
    for (let i = 0; i < 100 && !out.includes("drafts: "); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, /send flying01 failed: the watcher restarted before this was confirmed sent; check the chat/);
    assert.match(out, /draft too-late → "Quote portal": expired, nothing sent/);
    assert.match(out, /drafts: 1 pending; .*cockpit door shut \(no WA_COCKPIT_SECRET\)/);
    const list = (await request(port, "/drafts")).json;
    assert.deepEqual(Object.fromEntries(list.map((d) => [d.id, d.status])), { flying01: "failed", waiting1: "pending", "too-late": "expired" });
    assert.equal(JSON.parse(readFileSync(join(dir, "work", "sent.jsonl"), "utf8")).id, "flying01");
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--once never touches the drafts", async () => {
  const dir = home({ fixture: false });
  try {
    mkdirSync(join(dir, "work"), { recursive: true });
    const line = JSON.stringify({ id: "flying02", key: "d".repeat(32), chat: "Quote portal", text: "x", from: "e2e", createdAt: Date.now(), expiresAt: Date.now() + 3_600_000, status: "approved", by: "e2e", decidedAt: Date.now(), sentAt: null, waId: null, error: null, auto: false, telegram: { messageId: null } }) + "\n";
    writeFileSync(join(dir, "work", "drafts.jsonl"), line);
    const r = await run(["--once", "--no-chrome"], envFor(dir));
    assert.equal(r.code, 0, r.out);
    assert.equal(readFileSync(join(dir, "work", "drafts.jsonl"), "utf8"), line, "a --once run beside the service leaves its drafts alone");
    assert.doesNotMatch(r.out, /drafts:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A home with a month of one chat already in it: a baseline, a thread filed as a sheet row, one Claude found no
// issue in, a voice note waiting for its thread, the transcript Mana posted back, a draft waiting for Alex and a
// refusal to a chat nobody allowed.
function pageHome() {
  const dir = home({ fixture: false });
  const now = Date.now();
  const H = 3_600_000;
  const G = "Quote portal";
  const msg = (id, ago, extra = {}) => ({ id, group: G, sender: "Elif", ts: now - ago, text: `text ${id}`, links: [], out: false, seenAt: now - ago, triagedAt: null, ...extra });
  const state = {
    version: 1,
    messages: [
      msg("b1", 30 * H, { triagedAt: now - 29 * H, seenAt: now - 29 * H, history: true, firstRead: true }),
      msg("m1", 5 * H, { text: "Onay WhatsApp'tan gitmemiş", links: ["https://app.hubspot.com/contacts/1"], triagedAt: now - 4 * H }),
      msg("m2", 5 * H - 60_000, { sender: "", out: true, text: "Bakıyorum", triagedAt: now - 4 * H }),
      msg("m3", 3 * H, { sender: "Murat", text: "Teşekkürler", triagedAt: now - 2 * H }),
      msg("v1", 30 * 60_000, { sender: "Murat", text: "[voice, transcribed] Yarın bakalım", voice: { status: "done", since: now - 29 * 60_000, attempts: 1, runs: 1, seconds: 42, reply: { kind: "transcript", draft: "rply0001", at: now - 29 * 60_000 } } }),
      msg("true_out1", 28 * 60_000, { sender: "", out: true, text: "(reply to: Murat 0:42) Yarın bakalım", triagedAt: null }),
    ],
    ids: { [G]: ["b1", "m1", "m2", "m3", "v1", "true_out1"] }, lastRead: { [G]: now - 60_000 }, failures: {}, answers: {},
  };
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  writeFileSync(join(dir, "triage.jsonl"), [
    { at: new Date(now - 4 * H).toISOString(), group: G, ids: ["m1", "m2"], items: [{ kind: "issue", no: 47, problem: "Onay gitmemiş", business: "ES", who: "Elif", link: "", steps: "", reason: "" }], range: "Issues!B48:K48", costUsd: 0.01, cached: false },
    { at: new Date(now - 2 * H).toISOString(), group: G, ids: ["m3"], items: [{ kind: "skip", who: "Murat", reason: "a thank-you, not a problem" }], range: "", costUsd: 0.004, cached: false },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n");
  writeFileSync(join(dir, "skipped.jsonl"), JSON.stringify({ at: new Date(now - 2 * H).toISOString(), group: G, who: "Murat", reason: "a thank-you, not a problem" }) + "\n");
  mkdirSync(join(dir, "work"), { recursive: true });
  const base = { telegram: { messageId: null }, auto: false, error: null, waId: null, sentAt: null, expiresAt: now + 20 * H };
  writeFileSync(join(dir, "work", "drafts.jsonl"), [
    { ...base, id: "rply0001", key: "a".repeat(32), chat: G, text: "Yarın bakalım", from: "transcribe", createdAt: now - 29 * 60_000, status: "sent", by: "auto:transcribe", decidedAt: now - 29 * 60_000, sentAt: now - 28 * 60_000, waId: "true_out1", auto: true, kind: "transcript", replyTo: "v1", replyAt: now - 30 * 60_000, quote: "set" },
    { ...base, id: "pend0001", key: "b".repeat(32), chat: G, text: "Draft bekliyor", from: "mcp:claude", createdAt: now - 10 * 60_000, status: "pending", by: null, decidedAt: null },
    { ...base, id: "refu0001", key: "c".repeat(32), chat: "Someone Else", text: "Merhaba", from: "e2e", createdAt: now - 9 * 60_000, status: "refused", by: null, decidedAt: now - 9 * 60_000, error: 'chat "Someone Else" is not in sendTo or the watched groups' },
  ].map((d) => JSON.stringify(d)).join("\n") + "\n");
  return { dir, now, H };
}

// A home whose chat goes back past state.json's 30 days: four messages from before them (the first of the chat's first read,
// one filed in a sheet, one with a photo, one nothing was done about) and two from today, one with a photo.
const PHOTO = (c) => `${c.repeat(64)}.jpg`;
function oldHome() {
  const dir = home({ fixture: false });
  const now = Date.now();
  const D = 86_400_000;
  const G = "Quote portal";
  const msg = (id, days, extra = {}) => ({ id, group: G, sender: "Elif", ts: now - days * D, text: `text ${id}`, links: [], out: false, seenAt: now - days * D, triagedAt: now - days * D + 60_000, ...extra });
  const messages = [
    msg("old1", 70, { history: true, firstRead: true }),
    msg("old2", 65),
    msg("old3", 40, { attachment: { kind: "image", key: PHOTO("a") } }),
    msg("old4", 31, { triagedAt: null }),
    msg("new1", 2),
    msg("new2", 1, { attachment: { kind: "image", key: PHOTO("b") } }),
  ];
  writeFileSync(join(dir, "state.json"), JSON.stringify({ version: 1, messages, ids: { [G]: messages.map((m) => m.id) }, lastRead: { [G]: now - 60_000 } }));
  writeFileSync(join(dir, "triage.jsonl"), `${JSON.stringify({ at: new Date(now - 65 * D + 60_000).toISOString(), group: G, ids: ["old2"], items: [{ kind: "issue", no: 12 }], range: "Issues!B13:K13" })}\n`);
  mkdirSync(join(dir, "work", "attachments"), { recursive: true });
  for (const c of ["a", "b"]) writeFileSync(join(dir, "work", "attachments", PHOTO(c)), `photo ${c}`);
  const state = () => JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
  // The watcher says it before it saves.
  const saved = async (out, n) => { for (let i = 0; i < 100 && !(out().includes(`state: archived ${n} message(s) seen more than 30 days ago`) && state().messages.length === 2); i++) await new Promise((r) => setTimeout(r, 50)); };
  const archived = () => readdirSync(join(dir, "archive")).filter((f) => f.endsWith(".jsonl")).sort().flatMap((f) => readFileSync(join(dir, "archive", f), "utf8").trim().split("\n").map((l) => JSON.parse(l)));
  return { dir, G, messages, state, saved, archived };
}

test("messages past state.json's 30 days are archived, and the page goes on into them, renamed chat or not", async () => {
  const { dir, G, messages, state, saved, archived } = oldHome();
  const port = await freePort();
  const child = spawn(process.execPath, [WATCHER, "--no-chrome"], { env: envFor(dir, { WA_PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  const page = async (name, query = "") => (await request(port, `/messages?chat=${encodeURIComponent(name)}${query}`)).json;
  try {
    await saved(() => out, 4);
    assert.match(out, /state: archived 4 message\(s\) seen more than 30 days ago/);
    assert.deepEqual(state().messages.map((m) => m.id), ["new1", "new2"]);
    assert.deepEqual(state().ids[G].length, 6, "none of them comes back as news");
    assert.deepEqual(archived().map(({ archivedAt, ...m }) => (assert.ok(archivedAt > 0), m)), messages.slice(0, 4), "each as it stood");
    assert.equal(statSync(join(dir, "archive")).mode & 0o777, 0o700);

    // The page: a first page that fills from the archive, then page by page.
    const all = await page(G);
    assert.deepEqual([all.messages.map((m) => m.id), all.more], [["old1", "old2", "old3", "old4", "new1", "new2"], false]);
    const outcome = (id) => all.batches[all.messages.find((m) => m.id === id).batch]?.kind;
    assert.deepEqual(["old1", "old2", "old3", "old4", "new1"].map(outcome), ["baseline", "filed", "checked", undefined, "checked"]);
    const last = await page(G, "&n=2");
    assert.deepEqual([last.messages.map((m) => m.id), last.more], [["new1", "new2"], true]);
    const older = await page(G, "&n=3&before=new1");
    assert.deepEqual([older.messages.map((m) => m.id), older.more], [["old2", "old3", "old4"], true]);
    const oldest = await page(G, "&n=3&before=old2");
    assert.deepEqual([oldest.messages.map((m) => m.id), oldest.more], [["old1"], false]);

    // Its photo went along, and opens as the other one does.
    assert.deepEqual([readdirSync(join(dir, "archive", "attachments")), readdirSync(join(dir, "work", "attachments"))], [[PHOTO("a")], [PHOTO("b")]]);
    for (const [id, c] of [["old3", "a"], ["new2", "b"]]) {
      const photo = await request(port, `/attachment?key=${all.messages.find((m) => m.id === id).attachment.key}`);
      assert.deepEqual([photo.status, photo.type, photo.body], [200, "image/jpeg", `photo ${c}`]);
    }
    assert.equal((await request(port, `/attachment?key=${PHOTO("c")}`)).status, 404);

    // Renamed in groups.json: found under the new name, and not under the old one.
    const data = JSON.parse(readFileSync(join(dir, "groups.json"), "utf8"));
    Object.assign(data.groups[0], { name: "Quotes", title: G });
    writeFileSync(join(dir, "groups.json"), JSON.stringify(data));
    assert.deepEqual((await request(port, "/chats")).json.chats.map((c) => c.name), ["Quotes"]);
    assert.deepEqual((await page("Quotes")).messages.map((m) => m.id), messages.map((m) => m.id));
    assert.deepEqual((await page(G)).messages, [], "the example may still send to the old name");
    assert.deepEqual(state().renames.map((r) => [r.from, r.to]), [[G, "Quotes"]]);
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an archived message still has its menu: Reply, Send transcript to chat, File as issue", async () => {
  const { dir, G, messages, state, saved } = oldHome();
  const note = { ...messages[1], id: "note", text: "[voice, transcribed] Yarın bakalım", voice: { status: "done", seconds: 42, attempts: 1, runs: 1 } };
  writeFileSync(join(dir, "state.json"), JSON.stringify({ ...state(), messages: [...messages, note] }));
  const port = await freePort();
  const cockpit = await fakeCockpit();
  const DOOR = { "x-mana-secret": "e2e-cockpit-secret-0123456789", "x-mana-user": "alex@example.com" };
  const child = spawn(process.execPath, [WATCHER, "--no-chrome"], { env: envFor(dir, { WA_PORT: String(port), WA_COCKPIT_SECRET: DOOR["x-mana-secret"], WA_COCKPIT_API: cockpit.api }), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  const post = async (path, body) => { const r = await request(port, path, { method: "POST", body: { chat: G, ...body }, headers: DOOR }); return { status: r.status, ...r.json }; };
  try {
    await saved(() => out, 5);
    assert.deepEqual(state().messages.map((m) => m.id), ["new1", "new2"]);

    const reply = await post("/send", { text: "Tamam", replyTo: "old3" });
    assert.deepEqual([reply.status, reply.draft?.replyTo], [201, "old3"], reply.error);
    const back = await post("/send", { kind: "transcript", replyTo: "note" });
    assert.deepEqual([back.status, back.draft?.text], [201, "Yarın bakalım"], back.error);
    const drafts = readFileSync(join(dir, "work", "drafts.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual([reply, back].map((x) => drafts.find((d) => d.id === x.draft.id).replyAt), [messages[2].ts, note.ts], "quoted with their own times");
    assert.match((await post("/send", { kind: "transcript", replyTo: "old3" })).error, /^that voice note isn't in Mana's copy/);
    assert.match((await post("/send", { text: "Tamam", replyTo: "nobody" })).error, /^that message isn't in Mana's copy/);

    assert.equal((await post("/raise", { id: "old4" })).status, 200);
    const page = (await request(port, `/messages?chat=${encodeURIComponent(G)}`)).json;
    const batch = page.batches[page.messages.find((m) => m.id === "old4").batch];
    assert.deepEqual([batch.key, batch.issues.map((i) => [i.problem, i.asked])], ["raised:old4", [["text old4", true]]]);
    assert.deepEqual([(await post("/raise", { id: "nobody" })).status, (await post("/raise", {})).status], [404, 404]);
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    await cockpit.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the archive can't be written: nothing leaves state.json, and the next read does it", async () => {
  const { dir, messages, state, archived } = oldHome();
  const photos = () => [["work", "attachments"], ["archive", "attachments"]].map((d) => readdirSync(join(dir, ...d)));
  try {
    // One month's file can't be opened, after the photo has moved and maybe another month is written.
    const month = join(dir, "archive", `${new Date(messages[2].ts).toISOString().slice(0, 7)}.jsonl`);
    mkdirSync(month, { recursive: true });
    const r = await run(["--once", "--no-chrome"], envFor(dir));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /error archive: 4 message\(s\) stay in state\.json until the next read: EISDIR/);
    assert.doesNotMatch(r.out, /state: archived/);
    assert.deepEqual([state().messages, photos()], [messages, [[PHOTO("b")], [PHOTO("a")]]]);
    rmSync(month, { recursive: true });
    const again = await run(["--once", "--no-chrome"], envFor(dir));
    assert.match(again.out, /state: archived 4 message\(s\)/);
    assert.deepEqual([state().messages.map((m) => m.id), photos()], [["new1", "new2"], [[PHOTO("b")], [PHOTO("a")]]]);
    assert.deepEqual([...new Set(archived().map((m) => m.id))], ["old1", "old2", "old3", "old4"], "all four, if some twice (lib/archive.mjs gives each once)");
    const nothing = await run(["--once", "--no-chrome"], envFor(dir));
    assert.doesNotMatch(nothing.out, /archive/, "nothing to archive, nothing said");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A cockpit that takes the watcher's calls (dashboard/src/lib/whatsapp-actions.ts) and keeps them: { path, secret, body }.
async function fakeCockpit() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      calls.push({ path: req.url, secret: req.headers["x-mana-secret"], body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "null") });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(req.url.endsWith("/clear") ? { ok: true, cleared: 0 } : { ok: true, id: calls.length, added: true }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { calls, api: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test("the page's routes: the chats, one chat's messages with what Mana did, Alex's own send", async () => {
  const { dir, now } = pageHome();
  const port = await freePort();
  const SECRET = "e2e-cockpit-secret-0123456789";
  const cockpit = await fakeCockpit();
  const child = spawn(process.execPath, [WATCHER, "--no-chrome"], { env: envFor(dir, { WA_PORT: String(port), WA_COCKPIT_SECRET: SECRET, WA_COCKPIT_API: cockpit.api }), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  const waitFor = async (re) => {
    for (let i = 0; i < 100 && !re.test(out); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, re);
  };
  const DOOR = { "x-mana-secret": SECRET, "x-mana-user": "alex@example.com" };
  const send = (body, headers = {}) => request(port, "/send", { method: "POST", body, headers });
  try {
    await waitFor(/drafts: 1 pending/);

    const list = await request(port, "/chats");
    assert.equal(list.status, 200);
    const [chat] = list.json.chats;
    assert.deepEqual([list.json.chats.length, chat.name, chat.kind, chat.project, chat.pending], [1, "Quote portal", "watched", "", 1]);
    assert.deepEqual([chat.last.id, chat.last.out, chat.last.text], ["true_out1", true, "Yarın bakalım"], "a quoted reply's preview is its own text");
    assert.equal(chat.recent.length, 3, "incoming news only: not the baseline, not Alex's");
    assert.deepEqual(list.json.sendOnly.map((c) => [c.name, c.allowed, c.last.draft]), [["Someone Else", false, "refused"]]);
    assert.ok(list.body.length < 2000, "previews only");

    const page = await request(port, `/messages?chat=${encodeURIComponent("Quote portal")}`);
    assert.equal(page.status, 200);
    const { messages, batches, drafts, more } = page.json;
    assert.deepEqual(messages.map((m) => m.id), ["b1", "m1", "m2", "m3", "v1", "true_out1"]);
    assert.equal(more, false);
    const outcome = (id) => batches[messages.find((m) => m.id === id).batch];
    assert.deepEqual(outcome("b1"), { kind: "baseline" });
    assert.deepEqual(outcome("m1"), { kind: "filed", range: "Issues!B48:K48", rows: [{ no: 47, row: 48 }] });
    assert.equal(messages.find((m) => m.id === "m2").batch, undefined, "Alex's own messages carry no outcome");
    assert.deepEqual(outcome("m3"), { kind: "not-issue", reasons: ["a thank-you, not a problem"] });
    assert.deepEqual(outcome("v1"), { kind: "waiting", after: now - 28 * 60_000 + 15 * 60_000 }, "the thread's newest message, seen 28 minutes ago, plus the quiet window");
    const v1 = messages.find((m) => m.id === "v1");
    assert.deepEqual([v1.text, v1.voice], ["", { status: "done", seconds: 42, transcript: "Yarın bakalım", reply: { kind: "transcript", status: "sent", draft: "rply0001", quote: "set" } }]);
    const reply = messages.find((m) => m.id === "true_out1");
    assert.deepEqual([reply.quote, reply.text], ["Murat 0:42", "Yarın bakalım"]);
    assert.deepEqual(reply.sent, { by: "mana", draft: "rply0001", from: "transcribe", kind: "transcript", quote: "set" });
    assert.deepEqual(drafts.map((d) => [d.id, d.status]), [["pend0001", "pending"]], "the sent reply is its message now; the refusal belongs to its own chat");
    assert.doesNotMatch(page.body, /"key"/);

    const last2 = (await request(port, `/messages?chat=${encodeURIComponent("Quote portal")}&n=2`)).json;
    assert.deepEqual([last2.messages.map((m) => m.id), last2.more], [["v1", "true_out1"], true]);
    const older = (await request(port, `/messages?chat=${encodeURIComponent("Quote portal")}&n=2&before=v1`)).json;
    assert.deepEqual([older.messages.map((m) => m.id), older.more, older.drafts], [["m2", "m3"], true, []]);
    const refused = (await request(port, `/messages?chat=${encodeURIComponent("Someone Else")}`)).json;
    assert.deepEqual([refused.chat, refused.messages, refused.drafts.map((d) => d.status)], [{ name: "Someone Else", kind: "send-only", title: null, jid: null, phone: null, type: null }, [], ["refused"]]);
    assert.equal((await request(port, "/messages?chat=Nobody")).status, 404);
    assert.equal((await request(port, "/messages")).status, 400);
    assert.equal((await request(port, "/chats", { headers: { origin: "https://evil.example" } })).status, 403);

    // Alex's own message: only through the cockpit's door, only to an allowed chat, and it goes at once
    const none = await send({ chat: "Quote portal", text: "Merhaba" });
    assert.deepEqual([none.status, none.json.error], [403, "only Alex, signed in to the cockpit, sends their own messages"]);
    assert.equal((await send({ chat: "Quote portal", text: "Merhaba" }, { "x-mana-secret": SECRET })).status, 403, "the secret alone isn't the door");
    assert.equal((await send({ chat: "Quote portal", text: "Merhaba" }, { ...DOOR, "x-mana-secret": "not-the-secret-at-all-xx" })).status, 403);
    const elsewhere = await send({ chat: "Someone Else", text: "Merhaba" }, DOOR);
    assert.deepEqual([elsewhere.status, elsewhere.json.error], [403, 'chat "Someone Else" is not in sendTo or the watched groups']);
    assert.equal((await send({ chat: "Quote portal", text: "  " }, DOOR)).status, 400);
    const own = await send({ chat: "Quote portal", text: "Merhaba, bakıyorum", from: "someone", auto: true }, DOOR);
    assert.equal(own.status, 201);
    const D = own.json.draft;
    assert.deepEqual([D.status, D.from, D.by, D.direct, D.auto, "key" in D], ["approved", "owner", "cockpit:alex@example.com", true, false, false]);
    await waitFor(new RegExp(`send ${D.id} → "Quote portal": Alex's own, from the cockpit \\(18 chars\\)`));
    await waitFor(new RegExp(`send ${D.id} failed: no WhatsApp in fixture mode`));
    const line = JSON.parse(readFileSync(join(dir, "work", "sent.jsonl"), "utf8").trim().split("\n").at(-1));
    assert.deepEqual({ ...line, at: "" }, { at: "", id: D.id, chat: "Quote portal", from: "owner", by: "cockpit:alex@example.com", status: "failed", error: "no WhatsApp in fixture mode", chars: 18, auto: false, direct: true, text: "Merhaba, bakıyorum" });
    assert.ok(!out.includes("Merhaba, bakıyorum"), "nobody is asked in Telegram, and the log never gets the text");
    const after = (await request(port, `/messages?chat=${encodeURIComponent("Quote portal")}`)).json;
    assert.deepEqual(after.drafts.map((d) => [d.status, d.direct ?? false]), [["pending", false], ["failed", true]]);
    // The failed send is a card in Mana's Notifications, with the secret, one for this draft, opening its chat.
    await waitFor(new RegExp(`notifications: posted send:${D.id}`));
    assert.deepEqual(cockpit.calls.filter((c) => c.path.endsWith("/notify")), [{
      path: "/api/whatsapp/actions/notify", secret: SECRET,
      body: { key: `send:${D.id}`, title: "Couldn't send to Quote portal: this run has no WhatsApp.", body: "“Merhaba, bakıyorum”", chat: "Quote portal" },
    }]);
    // Send to chat under a voice note: the note's own transcript, quoting it, as Alex's
    const back = await send({ chat: "Quote portal", kind: "transcript", replyTo: "v1" }, DOOR);
    assert.equal(back.status, 201, JSON.stringify(back.json));
    const B = back.json.draft;
    assert.deepEqual([B.text, B.kind, B.replyTo, B.direct, B.by], ["Yarın bakalım", "transcript", "v1", true, "cockpit:alex@example.com"]);
    await waitFor(new RegExp(`send ${B.id} → "Quote portal": Alex's own, the voice note's transcript, from the cockpit \\(13 chars\\)`));
    const noSummary = await send({ chat: "Quote portal", kind: "summary", replyTo: "v1" }, DOOR);
    assert.deepEqual([noSummary.status, noSummary.json.error], [400, "that voice note has no summary"]);
    const notVoice = await send({ chat: "Quote portal", kind: "transcript", replyTo: "m1" }, DOOR);
    assert.deepEqual([notVoice.status, notVoice.json.error], [400, 'that voice note isn\'t in Mana\'s copy of "Quote portal"']);
    assert.equal((await request(port, "/send")).status, 405);
    assert.equal((await request(port, "/chats", { method: "POST", body: {} })).status, 405);
    const s = (await request(port, "/status")).json;
    assert.equal(s.triageTools, "none");
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    await cockpit.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Add chat without WhatsApp: search answers from the chats it knows, two Ahmets told apart; resolve only through the cockpit", async () => {
  const dir = home({ fixture: false });
  const g = JSON.parse(readFileSync(join(dir, "groups.json"), "utf8"));
  g.sendTo = ["Quote portal", { name: "Ahmet", jid: "905321234567@c.us" }, { name: "Ahmet (Dublin)", title: "Ahmet", phone: "+353 87 123 4567" }, { name: "Sam", title: "Sam \u2764\ufe0f", phone: "+60 12-000 0001" }];
  writeFileSync(join(dir, "groups.json"), JSON.stringify(g));
  const port = await freePort();
  const SECRET = "e2e-cockpit-secret-0123456789";
  const child = spawn(process.execPath, [WATCHER, "--no-chrome"], { env: envFor(dir, { WA_PORT: String(port), WA_COCKPIT_SECRET: SECRET }), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  const waitFor = async (re) => {
    for (let i = 0; i < 100 && !re.test(out); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, re);
  };
  const DOOR = { "x-mana-secret": SECRET, "x-mana-user": "alex@example.com" };
  const search = (q, headers = DOOR) => request(port, `/search?q=${encodeURIComponent(q)}`, { headers });
  const resolve = (body, headers = DOOR) => request(port, "/resolve", { method: "POST", body, headers });
  try {
    await waitFor(/groups: sendTo "Quote portal"/);

    // The two chats WhatsApp calls Ahmet come back as two results, each tagged as the entry it is by its id or number.
    const two = await search("  ahmet ");
    assert.equal(two.status, 200);
    assert.equal(two.json.q, "ahmet");
    assert.deepEqual(two.json.results.map((r) => [r.index, r.name, r.type, r.jid, r.phone, r.watched, r.sendOnly]), [
      [0, "Ahmet", "contact", "905321234567@c.us", "+905321234567", null, "Ahmet"],
      [1, "Ahmet", "contact", null, "+353871234567", null, "Ahmet (Dublin)"],
    ]);
    // A title no other result has is tagged by its title; a number finds its contact.
    const auto = (await search("quote")).json.results;
    assert.deepEqual(auto.map((r) => [r.name, r.watched, r.sendOnly]), [["Quote portal", "Quote portal", "Quote portal"]]);
    assert.deepEqual((await search("353 87")).json.results.map((r) => r.sendOnly), ["Ahmet (Dublin)"]);
    assert.deepEqual((await search("nobody")).json.results, []);
    for (const q of ["x".repeat(101)]) {
      const bad = await search(q);
      assert.deepEqual([bad.status, bad.json.error], [400, "Type a name or a number, up to 100 characters."]);
    }

    const recent = await search("");
    assert.equal(recent.status, 200);
    assert.equal(recent.json.q, "");
    const ahmets = recent.json.results.filter((r) => r.name === "Ahmet");
    assert.equal(ahmets.length, 2);
    assert.notEqual(ahmets[0].browseKey, ahmets[1].browseKey);
    assert.equal((await search("", {})).status, 403, "browse requires the signed-in owner door");
    const [a, b] = ahmets;
    assert.equal((await resolve({ q: "", index: b.index, name: b.name })).status, 400, "browse requires a row key");
    assert.equal((await resolve({ q: "", index: a.index, name: a.name, browseKey: b.browseKey })).status, 404, "same name and wrong key never resolves");
    const recentPick = await resolve({ q: "", index: b.index, name: b.name, browseKey: b.browseKey });
    assert.deepEqual([recentPick.status, recentPick.json.phone], [200, b.phone]);

    // Resolve: the cockpit's door only, a result that is still there, under the name it had.
    assert.equal((await resolve({ q: "ahmet", index: 1, name: "Ahmet" }, {})).status, 403);
    assert.equal((await resolve({ q: "ahmet", index: 1, name: "Ahmet" }, { "x-mana-secret": SECRET })).status, 403, "the secret alone isn't the door");
    const picked = await resolve({ q: "ahmet", index: 1, name: "Ahmet" });
    assert.deepEqual([picked.status, picked.json], [200, { name: "Ahmet", type: "contact", jid: null, phone: "+353871234567" }]);
    const first = await resolve({ q: "ahmet", index: 0, name: "Ahmet" });
    assert.deepEqual(first.json, { name: "Ahmet", type: "contact", jid: "905321234567@c.us", phone: "+905321234567" });
    for (const gone of [{ q: "ahmet", index: 5, name: "Ahmet" }, { q: "ahmet", index: 0, name: "Mehmet" }]) {
      const r = await resolve(gone);
      assert.deepEqual([r.status, r.json.error], [404, "That chat isn't in the results any more. Search again."]);
    }
    // A pick that fails says why in the log (it said nothing, so "WhatsApp didn't open that chat" left no trace).
    await waitFor(/resolve: couldn't pick "Ahmet" \(result 6 for "ahmet"\): the search has no such result now/);
    await waitFor(/resolve: couldn't pick "Mehmet" \(result 1 for "ahmet"\): that result is "Ahmet" now/);
    // A name with an emoji: the result's title, however the heart is written, is the chat picked (lib/title.mjs).
    const sam = await search("sam");
    assert.deepEqual(sam.json.results.map((r) => [r.name, r.sendOnly]), [["Sam \u2764\ufe0f", "Sam"]]);
    const heart = await resolve({ q: "sam", index: 0, name: "Sam \u2764" });
    assert.deepEqual([heart.status, heart.json], [200, { name: "Sam \u2764\ufe0f", type: "contact", jid: null, phone: "+60120000001" }]);
    assert.equal((await resolve({ q: "sam", index: 0, name: "Sam" })).status, 404, "Sam isn't Sam ❤️");
    for (const bad of [{}, { q: "ahmet", name: "Ahmet" }, { q: "ahmet", index: -1, name: "Ahmet" }, { q: "ahmet", index: 1.5, name: "Ahmet" }, { q: "ahmet", index: 0, name: " " }]) {
      assert.equal((await resolve(bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await request(port, "/search", { method: "POST", body: {} })).status, 405);
    assert.equal((await request(port, "/resolve")).status, 405);
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a voice post-back draft only alerts Alex which chat to review", async () => {
  const { dir } = pageHome();
  const port = await freePort();
  const child = spawn(process.execPath, [WATCHER, "--no-chrome"], { env: envFor(dir, { WA_PORT: String(port) }), stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  const waitFor = async (re) => {
    for (let i = 0; i < 100 && !re.test(out); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, re);
  };
  try {
    await waitFor(/drafts: 1 pending/);
    const a = (await request(port, "/drafts", { method: "POST", body: { chat: "Quote portal", text: "Murat yarın bakacak.", from: "transcribe", kind: "summary", replyTo: "v1" } })).json.draft;
    await waitFor(new RegExp(`draft ${a.id} → "Quote portal": queued by transcribe`));
    assert.ok(out.includes("it would have sent:\nDraft ready to review in *Quote portal*."), out);
    assert.doesNotMatch(out, /Voice note in|Murat yarın bakacak|Open in Mana|Transcript:|from transcribe|\[Send|\[Skip/, "no note above it, no sender, no Send or Skip");
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dev's copy (WA_SNAPSHOT=1): a send, a decision and Telegram happen only in the copy; nothing outside is called", async () => {
  const { dir, now } = pageHome();
  const PULLED = "2026-12-07T01:30:00.000Z";
  writeFileSync(join(dir, "SNAPSHOT.json"), JSON.stringify({ pulledAt: PULLED }));
  writeFileSync(join(dir, "google-service-account.json"), "{}");
  writeFileSync(join(dir, "model.bin"), "");
  const port = await freePort();
  const SECRET = "dev-throwaway-secret-0123456789";
  const env = envFor(dir, {
    WA_SNAPSHOT: "1", WA_PORT: String(port), WA_COCKPIT_SECRET: SECRET, WA_COCKPIT_URL: "http://127.0.0.1:7417",
    // Production's settings, as a shell might still carry them: the copy uses none of them.
    TELEGRAM_BOT_TOKEN: "123456:not-a-real-token-but-shaped-like-one", TELEGRAM_CHAT_ID: "42", WA_APPROVAL_BOT_TOKEN: "654321:another-token-shape",
    WA_GOOGLE_KEY: join(dir, "google-service-account.json"), WA_MCP_CONFIG: join(dir, "mcp.json"),
    WA_WHISPER_BIN: fakeWhisper(dir), WA_WHISPER_MODEL: join(dir, "model.bin"), FAKE_WHISPER_DUMP: join(dir, "whisper-call.json"),
  });
  const child = spawn(process.execPath, [WATCHER], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise((r) => child.on("close", (code) => r(code)));
  const waitFor = async (re) => {
    for (let i = 0; i < 100 && !re.test(out); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, re);
  };
  const DOOR = { "x-mana-secret": SECRET, "x-mana-user": "alex@example.com" };
  const post = (path, body, headers = DOOR) => request(port, path, { method: "POST", body, headers });
  const drafts = () => {
    const last = new Map();
    for (const l of readFileSync(join(dir, "work", "drafts.jsonl"), "utf8").trim().split("\n")) { const d = JSON.parse(l); last.set(d.id, d); }
    return last;
  };
  try {
    await waitFor(/http: listening on/);
    assert.match(out, new RegExp(`watcher starting: dev's copy of production \\(WA_SNAPSHOT\\), pulled ${PULLED.replace(/\./g, "\\.")}`));
    const st = (await request(port, "/status")).json;
    assert.deepEqual([st.state, st.mode, st.snapshot, st.approvalBot, st.triageTools, st.sheetsEmail], ["snapshot", "snapshot", { pulledAt: PULLED }, false, "none", null]);

    // Alex's own message: sent in the copy only, as his, marked dev, where WhatsApp would have shown it.
    const own = await post("/send", { chat: "Quote portal", text: "Dev'den merhaba" });
    assert.equal(own.status, 201);
    const D = own.json.draft;
    await waitFor(new RegExp(`send ${D.id} → "Quote portal": sent in dev's copy only, nothing reached WhatsApp \\(15 chars\\)`));
    const sentD = drafts().get(D.id);
    assert.deepEqual([sentD.status, sentD.dev, sentD.waId], ["sent", true, `dev_${D.id}`]);
    const msg = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).messages.find((m) => m.id === `dev_${D.id}`);
    assert.deepEqual([msg.group, msg.out, msg.text, msg.dev], ["Quote portal", true, "Dev'den merhaba", true]);
    const line = JSON.parse(readFileSync(join(dir, "work", "sent.jsonl"), "utf8").trim().split("\n").at(-1));
    assert.deepEqual([line.id, line.status, line.dev, line.waId], [D.id, "sent", true, `dev_${D.id}`]);
    const page = (await request(port, `/messages?chat=${encodeURIComponent("Quote portal")}`)).json;
    const shown = page.messages.find((m) => m.id === `dev_${D.id}`);
    assert.deepEqual([shown.out, shown.text, shown.sent.dev, shown.sent.by], [true, "Dev'den merhaba", true, "owner"]);

    // A new draft is told in Telegram: the message goes to the log, its button pointing at the chat in dev's cockpit.
    const q = await post("/drafts", { chat: "Quote portal", text: "Yarın 10'da?", from: "e2e" }, {});
    assert.equal(q.status, 201);
    await waitFor(/telegram \(dev, not sent\): Draft ready to review in \*Quote portal\*\./);

    // An agent's message Alex approved in chat: sent at once, no ask, and nothing in Telegram (it went).
    const ca = await post("/drafts", { chat: "Quote portal", text: "Mesaj eski haline çevrildi", from: "mcp:acme", approval: "yes send it" }, {});
    assert.equal(ca.status, 201);
    assert.deepEqual([ca.json.draft.status, ca.json.draft.by, ca.json.draft.approval], ["approved", "chat:acme", "yes send it"]);
    await waitFor(new RegExp(`send ${ca.json.draft.id} → "Quote portal": sent in dev's copy only`));
    assert.doesNotMatch(out, /telegram \(dev, not sent\):[^\n]*Mesaj eski haline|You said/);
    const caLine = JSON.parse(readFileSync(join(dir, "work", "sent.jsonl"), "utf8").trim().split("\n").at(-1));
    assert.deepEqual([caLine.id, caLine.status, caLine.approval, caLine.by], [ca.json.draft.id, "sent", "yes send it", "chat:acme"]);
    const caShown = (await request(port, `/messages?chat=${encodeURIComponent("Quote portal")}`)).json.messages.find((m) => m.id === `dev_${ca.json.draft.id}`);
    assert.deepEqual([caShown.sent.by, caShown.sent.approval], ["mana", "yes send it"]);
    const noWords = await post("/drafts", { chat: "Quote portal", text: "x", from: "mcp:acme", approval: " " }, {});
    assert.equal(noWords.status, 400, "empty words send nothing");
    const elsewhere = await post("/drafts", { chat: "Someone Else", text: "x", from: "mcp:acme", approval: "send" }, {});
    assert.equal(elsewhere.status, 403, "the same chat allowlist");

    // Send and Skip decide in the copy: the pulled draft is sent there, the new one skipped.
    const ok = await post("/drafts/pend0001/approve", {});
    assert.deepEqual([ok.status, ok.json.draft.status], [200, "approved"]);
    await waitFor(/send pend0001 → "Quote portal": sent in dev's copy only/);
    assert.deepEqual([drafts().get("pend0001").status, drafts().get("pend0001").dev], ["sent", true]);
    const no = await post(`/drafts/${q.json.draft.id}/reject`, {});
    assert.deepEqual([no.status, drafts().get(q.json.draft.id).status], [200, "rejected"]);
    await waitFor(/telegram \(dev, not sent\): message \d+ rewritten: \*Quote portal\*: Skipped$/m);

    // Nothing is read, searched in WhatsApp, triaged or transcribed: the copy answers from what was pulled.
    const poll = await post("/poll", {}, {});
    assert.deepEqual([poll.status, poll.json.read], [200, "dev's copy: nothing is read"]);
    assert.deepEqual((await request(port, "/search?q=quote")).json.results.map((r) => r.name), ["Quote portal"]);
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!existsSync(join(dir, "claude-call.json")), "Claude was never asked");
    assert.ok(!existsSync(join(dir, "whisper-call.json")), "whisper never ran");
    assert.ok(!existsSync(join(dir, "profile")), "no Chrome profile");
    assert.match(out, /approval bot off/, "its token in the environment changes nothing");
    assert.doesNotMatch(out, /error telegram|approval bot:|sheets: writing|not-a-real-token|another-token-shape/);
  } finally {
    child.kill("SIGTERM");
    assert.equal(await exited, 0, out);
    rmSync(dir, { recursive: true, force: true });
  }
  void now;
});

test("dev's copy refuses a --once run", async () => {
  const dir = home();
  try {
    const r = await run(["--once"], envFor(dir, { WA_SNAPSHOT: "1" }));
    assert.equal(r.code, 2);
    assert.match(r.out, /WA_SNAPSHOT runs as a service/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
