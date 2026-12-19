#!/usr/bin/env node
// Queue a WhatsApp message for the owner's approval, from a shell (README: "Sending, with the owner's approval").
//
//   node tools/whatsapp/draft.mjs "<chat>" "<text>" [--from <label>] [--port <n>]
//   node tools/whatsapp/draft.mjs "<chat>" --text - [--from <label>]    the text from stdin
//   node tools/whatsapp/draft.mjs --list [--port <n>]                   the queue, newest first
// A text that starts with "--" goes after a "--".
//
// It only talks to the watcher on this machine's loopback port (WA_PORT, 8846 unless set). The watcher
// sends nothing until the owner approves the message, and only to a chat in groups.json's sendTo or a
// watched group. Exit 0 queued or listed, 1 not queued (refused, bad text, watcher down), 2 usage.
import http from "node:http";
import { settings } from "./lib/env.mjs";

const USAGE = `usage: node tools/whatsapp/draft.mjs "<chat>" "<text>" [--from <label>] [--port <n>]
       node tools/whatsapp/draft.mjs "<chat>" --text - [--from <label>] [--port <n>]   (text from stdin)
       node tools/whatsapp/draft.mjs --list [--port <n>]`;

function usage(problem) {
  console.error(`draft.mjs: ${problem}\n${USAGE}`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { from: "cli", port: null, list: false, text: null, chat: null };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) usage(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--") { rest.push(...argv.slice(i + 1)); break; }
    if (a === "--help" || a === "-h") { console.log(USAGE); process.exit(0); }
    else if (a === "--list") opts.list = true;
    else if (a === "--from") opts.from = value();
    else if (a === "--port") opts.port = value();
    else if (a === "--text") opts.text = value();
    else if (a.startsWith("--") && a.length > 2) usage(`unknown option ${a}`);
    else rest.push(a);
  }
  if (opts.port != null) {
    const n = Number(opts.port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) usage(`--port ${opts.port} is not a port`);
    opts.port = n;
  }
  if (opts.list) {
    if (rest.length || opts.text != null) usage("--list takes no chat or text");
    return opts;
  }
  if (opts.text == null) {
    if (rest.length !== 2) usage(rest.length ? "give the chat and the text" : "nothing to queue");
    [opts.chat, opts.text] = rest;
  } else {
    if (rest.length !== 1) usage("give the chat once, and the text either as an argument or with --text");
    opts.chat = rest[0];
  }
  if (!opts.chat.trim()) usage("the chat name is empty");
  return opts;
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

// One request to the watcher. Node sends Host 127.0.0.1:<port>, the name the watcher answers to, and no
// Origin, which it refuses. The queue answers within ~8 s (it waits that long for Telegram).
function call(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: "127.0.0.1", port, path, method, timeout: 20_000, headers: data ? { "content-type": "application/json", "content-length": data.length } : {} }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { raw += c; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(raw); } catch {}
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("the watcher didn't answer in 20 s"), { code: "TIMEOUT" })));
    req.on("error", reject);
    req.end(data ?? undefined);
  });
}

function down(port, e) {
  if (["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH"].includes(e.code)) return `the WhatsApp watcher is not running on this machine (nothing answers on 127.0.0.1:${port})`;
  return `couldn't reach the watcher on 127.0.0.1:${port}: ${e.message}`;
}

const age = (ms) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m}m`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
};

function table(drafts, now = Date.now()) {
  if (!drafts.length) return "no drafts";
  const rows = [["id", "status", "chat", "from", "age"], ...drafts.map((d) => [d.id, d.status, d.chat, d.from, age(now - d.createdAt)])];
  const width = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i] ?? "").length)));
  return rows.map((r) => r.map((c, i) => String(c ?? "").padEnd(i === r.length - 1 ? 0 : width[i])).join("  ")).join("\n");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const port = opts.port ?? settings().port;
  if (opts.list) {
    let r;
    try { r = await call(port, "GET", "/drafts"); } catch (e) { console.error(down(port, e)); return 1; }
    if (r.status !== 200 || !Array.isArray(r.json)) { console.error(`the watcher said ${r.status}: ${r.json?.error ?? r.raw.slice(0, 200)}`); return 1; }
    console.log(table(r.json));
    return 0;
  }
  const text = opts.text === "-" ? await readStdin() : opts.text;
  if (!text.trim()) usage("the text is empty");
  let r;
  try { r = await call(port, "POST", "/drafts", { chat: opts.chat, text, from: opts.from }); } catch (e) { console.error(down(port, e)); return 1; }
  const d = r.json?.draft;
  if (r.status === 201 && d) {
    const where = r.json.telegram === "skipped" ? "waiting for approval in the cockpit (Telegram isn't set up, so the watcher's log has the message)"
      : String(r.json.telegram ?? "").startsWith("failed") ? `waiting for approval in the cockpit (Telegram didn't take the message: ${r.json.telegram.slice(8)})`
      : "waiting for approval in the cockpit; Telegram says so";
    console.log(d.status === "approved" ? `queued ${d.id} → "${d.chat}"; approved, sending it now` : `queued ${d.id} → "${d.chat}"; ${where}`);
    return 0;
  }
  if (r.status === 403) { console.error(`refused: ${r.json?.error ?? "the watcher refused it"}`); return 1; }
  console.error(`not queued: ${r.json?.error ?? `the watcher said ${r.status}`}`);
  return 1;
}

main().then((code) => { process.exitCode = code; }, (e) => { console.error(`draft.mjs: ${e.message}`); process.exitCode = 1; });
