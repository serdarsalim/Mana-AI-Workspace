// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import vm from "node:vm";
import {
  PAIR_PAGE, PROXY_TIMEOUT_MS, WATCHER_PORT_DEFAULT, chatMemory, cockpitSecret, envModel, parseEnvFile, readTail, routeWhatsapp, signedInOwner,
  timeoutFor, watcherHome, watcherPort,
} from "./whatsapp";
import {
  WA_RETIRED, SHEET_EXAMPLE, WA_EFFORTS, buildActivity, chatClaude, chatProblems, chatType, cleanChat, cleanJid, cleanPhone, dayKey, editKnowledge, foldChat, foldLanguage, foldVoice,
  kbStarter, phoneOf, rowLink, sendToList, sheetBlockText, sheetLink, sheetOf, switchSheet, takesEffort, transcribeOf, validateChats, waTitle, writtenRange,
  type WatchedChat,
} from "./whatsapp-model";
import { CLAUDE_MODELS, COMPANION_EFFORTS, modelName, normalizeModelId } from "./models";

const SIGNED_IN = { "tailscale-user-login": "alex@example.com" };
const FRIEND = { "tailscale-user-login": "friend@example.com" };
const HOME = mkdtempSync(join(tmpdir(), "wa-cockpit-"));
process.on("exit", () => rmSync(HOME, { recursive: true, force: true }));

// ── the gate: the owner through a door (Tailscale serve, or the Cloudflare door, which sets the same header)
assert.equal(signedInOwner("owner", SIGNED_IN), true, "the owner, signed in");
assert.equal(signedInOwner("owner", {}), false, "the loopback owner fallback has no login");
assert.equal(signedInOwner("owner", { "tailscale-user-login": "  " }), false, "a blank login is no login");
assert.equal(signedInOwner("member", FRIEND), false, "a member, signed in");
assert.equal(signedInOwner("owner", {}, true), true, "dev mode on this Mac has no doors");
assert.equal(signedInOwner("member", FRIEND, true), false, "dev doesn't make a member the owner");

// ── the port and the folder: MANA_WHATSAPP_PORT, else 8846; WA_HOME, else ~/.mana/whatsapp
assert.equal(watcherPort({}), 8846);
assert.equal(watcherPort({ MANA_WHATSAPP_PORT: "9001" }), 9001);
for (const bad of ["", "0", "-1", "70000", "88.5", "abc"]) assert.equal(watcherPort({ MANA_WHATSAPP_PORT: bad }), WATCHER_PORT_DEFAULT, bad);
assert.equal(watcherHome({ WA_HOME: "/tmp/wa" }), "/tmp/wa");
assert.match(watcherHome({}), /\/\.mana\/whatsapp$/);

// ── the routes, against a fake watcher
type Asked = { url: string; method: string; headers: Record<string, string>; body: string };
let asked: Asked[] = [];
const watcher = (reply: (path: string, method: string) => Response) => (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input), method = init?.method ?? "GET";
  const body = init?.body == null ? "" : Buffer.from(init.body as Uint8Array).toString("utf8");
  asked.push({ url, method, headers: { ...(init?.headers as Record<string, string> | undefined) }, body });
  assert.ok(init?.signal, "every call to the watcher has a timeout");
  return reply(new URL(url).pathname, method);
}) as typeof fetch;
const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
const stuck = (async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }) as typeof fetch;
const jsonReply = (status: number, obj: unknown) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const STATUS = { state: "linked", groups: { Ops: { messages: 12, waiting: 1 } } };
const DRAFTS = [{ id: "d2", chat: "Ops", text: "On my way", status: "pending" }, { id: "d1", chat: "Ops", text: "Done", status: "sent" }];
const APPROVE_PAGE = "<!doctype html><p>Approved</p>";
const WATCHER_CSP = "default-src 'none'; script-src 'sha256-abc'";
const happy = watcher((path, method) => {
  if (path === "/status") return jsonReply(200, STATUS);
  if (path === "/qr.png" || path === "/shot.png") return new Response(PNG, { status: 200, headers: { "content-type": "image/png" } });
  if (path === "/poll" && method === "POST") return jsonReply(200, { ok: true });
  if (path === "/drafts" && method === "GET") return jsonReply(200, DRAFTS);
  if (path === "/drafts" && method === "POST") return jsonReply(201, { ok: true, draft: { id: "d3", status: "pending" } });
  if (/^\/drafts\/[^/]+\/(approve|reject)$/.test(path)) return jsonReply(200, { ok: true });
  if (path === "/approve") return new Response(APPROVE_PAGE, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": WATCHER_CSP } });
  return jsonReply(404, { error: "not found" });
});

interface CallOptions {
  role?: string; headers?: Record<string, string>; dev?: boolean; fetch?: typeof fetch; port?: number; body?: string; login?: string;
  restart?: () => Promise<{ ok: boolean; error?: string }>; now?: number; logFile?: string; env?: NodeJS.ProcessEnv;
}
async function call(method: string, path: string, o: CallOptions = {}) {
  let status = 0, json: any = undefined, body: unknown = undefined;
  const head: Record<string, unknown> = {};
  const res = {
    setHeader: (k: string, v: unknown) => { head[k.toLowerCase()] = v; },
    writeHead: (c: number, h: Record<string, unknown> = {}) => { status = c; for (const [k, v] of Object.entries(h)) head[k.toLowerCase()] = v; },
    end: (b?: unknown) => { body = b; },
  };
  const req = Object.assign(Readable.from(o.body === undefined ? [] : [Buffer.from(o.body)]), { method, headers: o.headers ?? SIGNED_IN });
  await routeWhatsapp(req as never, res as never, new URL(`http://x${path}`), {
    role: o.role ?? "owner", login: o.login ?? "alex@example.com", dev: o.dev ?? false, port: o.port ?? 8846, fetch: o.fetch ?? happy,
    home: HOME, logFile: o.logFile ?? join(HOME, "watcher.log"), restart: o.restart, now: o.now ? () => o.now! : undefined, env: o.env ?? {},
    sendJson: (_r, c, obj) => { status = c; json = obj; },
  });
  // A passed-through answer is bytes: read it the way the panel does.
  if (json === undefined && Buffer.isBuffer(body) && /json/.test(String(head["content-type"]))) json = JSON.parse(body.toString("utf8"));
  return { status, json, body, head };
}
const PROXIED: Array<[string, string]> = [["GET", "/api/whatsapp/status"], ["GET", "/api/whatsapp/qr.png"], ["GET", "/api/whatsapp/shot.png"], ["POST", "/api/whatsapp/poll"]];
const ALL: Array<[string, string]> = [
  ...PROXIED, ["GET", "/api/whatsapp/pair"], ["GET", "/api/whatsapp/nope"], ["GET", "/api/whatsapp/approve?id=d1&k=x&do=approve"],
  ["GET", "/api/whatsapp/w/drafts"], ["POST", "/api/whatsapp/w/drafts"], ["GET", "/api/whatsapp/groups"], ["PUT", "/api/whatsapp/groups"],
  ["GET", "/api/whatsapp/activity"], ["GET", "/api/whatsapp/log"], ["POST", "/api/whatsapp/restart"],
  ["GET", "/api/whatsapp/claude"], ["PATCH", "/api/whatsapp/claude"],
];

// Nobody but the signed-in owner gets anything, and the watcher isn't even asked.
let restarted = 0;
const restart = async () => { restarted++; return { ok: true }; };
for (const [m, p] of ALL) {
  assert.equal((await call(m, p, { role: "member", headers: FRIEND, restart })).status, 403, `member: ${p}`);
  assert.equal((await call(m, p, { headers: {}, restart })).status, 403, `loopback owner fallback: ${p}`);
}
assert.equal(asked.length, 0);
assert.equal(restarted, 0);
assert.equal(existsSync(join(HOME, "groups.json")), false, "a refused PUT writes nothing");
assert.equal(existsSync(join(HOME, "claude.json")), false, "nor a refused PATCH");

// The status passes through from the watcher's loopback port, never cached.
const st = await call("GET", "/api/whatsapp/status");
assert.equal(st.status, 200);
assert.deepEqual(st.json, STATUS);
assert.equal(st.head["cache-control"], "no-store");
assert.deepEqual(asked.map((a) => [a.url, a.method]), [["http://127.0.0.1:8846/status", "GET"]]);
asked = [];
await call("GET", "/api/whatsapp/status", { port: 9001 });
assert.equal(asked[0]?.url, "http://127.0.0.1:9001/status", "MANA_WHATSAPP_PORT moves it");
asked = [];
await call("GET", "/api/whatsapp/qr.png?t=123");
assert.equal(asked[0]?.url, "http://127.0.0.1:8846/qr.png", "the page's cache-buster stays here");

// The QR and the screenshot come back as PNG bytes, never cached.
for (const p of ["/api/whatsapp/qr.png", "/api/whatsapp/shot.png"]) {
  const r = await call("GET", p);
  assert.equal(r.status, 200, p);
  assert.equal(r.head["content-type"], "image/png");
  assert.equal(r.head["cache-control"], "no-store");
  assert.equal(r.head["content-length"], PNG.length);
  assert.ok(Buffer.from(PNG).equals(r.body as Buffer), "the same bytes");
}
// qr.png outside the QR state: the watcher's 404 JSON passes through.
const noQr = await call("GET", "/api/whatsapp/qr.png", { fetch: watcher(() => jsonReply(404, { error: "no QR showing", state: "linked" })) });
assert.equal(noQr.status, 404);
assert.deepEqual(noQr.json, { error: "no QR showing", state: "linked" });
// the watcher's own content type, whatever the route: a JSON 200 on a PNG route stays JSON
const jsonOk = await call("GET", "/api/whatsapp/shot.png", { fetch: watcher(() => jsonReply(200, { error: "no page yet" })) });
assert.deepEqual([jsonOk.status, jsonOk.json, jsonOk.head["content-type"]], [200, { error: "no page yet" }, "application/json"]);

// The watcher down: 503 on every proxied route. Stuck: 504.
for (const [m, p] of [...PROXIED, ["GET", "/api/whatsapp/w/drafts"] as [string, string]]) {
  const r = await call(m, p, { fetch: down });
  assert.deepEqual([r.status, r.json], [503, { error: "watcher not running" }], p);
  const s = await call(m, p, { fetch: stuck });
  assert.deepEqual([s.status, s.json], [504, { error: "watcher not answering" }], p);
  // Marked, or the client's api-cache takes them for Mana being unreachable and goes offline.
  assert.deepEqual([r.head["x-mana-upstream"], s.head["x-mana-upstream"]], ["whatsapp", "whatsapp"], p);
}
// the same with the real fetch and a port nothing listens on
const closed = await new Promise<number>((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); });
});
const real = await call("GET", "/api/whatsapp/status", { fetch: globalThis.fetch, port: closed });
assert.deepEqual([real.status, real.json], [503, { error: "watcher not running" }]);
// a status and a type the panel doesn't expect still come back as the watcher sent them
const garbled = await call("GET", "/api/whatsapp/status", { fetch: watcher(() => new Response("<html>oops</html>", { status: 500, headers: { "content-type": "text/html" } })) });
assert.deepEqual([garbled.status, garbled.head["content-type"], String(garbled.body)], [500, "text/html", "<html>oops</html>"]);
assert.match(String(garbled.head["content-security-policy"]), /default-src 'none'/, "a watcher page gets the cockpit's lock-down");
assert.equal(garbled.head["x-mana-upstream"], "whatsapp", "the client doesn't take the watcher's errors for Mana's");

// POST /poll reaches the watcher as a POST; wrong methods and other sites stop here.
asked = [];
const poll = await call("POST", "/api/whatsapp/poll");
assert.deepEqual([poll.status, poll.json], [200, { ok: true }]);
assert.deepEqual([asked[0]?.url, asked[0]?.method], ["http://127.0.0.1:8846/poll", "POST"]);
asked = [];
assert.equal((await call("GET", "/api/whatsapp/poll")).status, 405);
assert.equal((await call("POST", "/api/whatsapp/status")).status, 405);
assert.equal((await call("POST", "/api/whatsapp/pair")).status, 405);
assert.equal((await call("POST", "/api/whatsapp/approve")).status, 405);
assert.equal((await call("GET", "/api/whatsapp/nope")).status, 404);
for (const site of ["cross-site", "same-site"]) {
  for (const p of ["/api/whatsapp/poll", "/api/whatsapp/w/drafts"]) {
    assert.equal((await call("POST", p, { headers: { ...SIGNED_IN, "sec-fetch-site": site } })).status, 403, `${site} ${p}`);
  }
}
assert.equal(asked.length, 0);
assert.equal((await call("POST", "/api/whatsapp/poll", { headers: { ...SIGNED_IN, "sec-fetch-site": "same-origin" } })).status, 200);

// Dev mode on this Mac: the owner without a door gets in, and the proxy still only asks loopback.
asked = [];
assert.equal((await call("GET", "/api/whatsapp/status", { headers: {}, dev: true })).status, 200);
assert.equal(asked[0]?.url, "http://127.0.0.1:8846/status");

// ── the generic proxy, /api/whatsapp/w/<path> → the watcher's /<path>
assert.equal(timeoutFor("/drafts"), PROXY_TIMEOUT_MS);
assert.equal(PROXY_TIMEOUT_MS, 5_000);
assert.equal(timeoutFor("/poll"), 90_000, "a poll opens every chat before it answers");
assert.equal(timeoutFor("/search"), 45_000, "a search waits for WhatsApp's results");
assert.equal(timeoutFor("/resolve"), 75_000, "resolving opens the chat a search found");
asked = [];
const list = await call("GET", "/api/whatsapp/w/drafts?status=pending&n=20");
assert.deepEqual([list.status, list.json], [200, DRAFTS]);
assert.deepEqual(asked[0], { url: "http://127.0.0.1:8846/drafts?status=pending&n=20", method: "GET", headers: {}, body: "" }, "a GET carries no headers of the browser's, and no secret");

// A POST: the JSON body, the signed-in login and the secret from the watcher's env file; never Origin or Host.
writeFileSync(join(HOME, "env"), "# the watcher's settings\nTELEGRAM_CHAT_ID=1\nexport WA_COCKPIT_SECRET=\"s3cret value\"\n");
asked = [];
await call("GET", "/api/whatsapp/w/search?q=");
assert.deepEqual(asked[0], {
  url: "http://127.0.0.1:8846/search?q=", method: "GET", body: "",
  headers: { "x-mana-user": "alex@example.com", "x-mana-secret": "s3cret value" },
}, "recent-chat browse uses the watcher's signed-in owner door");
asked = [];
await call("GET", "/api/whatsapp/w/search?q=Ops");
assert.deepEqual(asked[0]?.headers, {}, "named search keeps its existing proxy request");
asked = [];
const made = await call("POST", "/api/whatsapp/w/drafts", {
  body: JSON.stringify({ chat: "Ops", text: "Hi" }),
  headers: { ...SIGNED_IN, origin: "https://app.example.com", host: "app.example.com", cookie: "x=1", "sec-fetch-site": "same-origin" },
});
assert.deepEqual([made.status, made.json], [201, { ok: true, draft: { id: "d3", status: "pending" } }], "the watcher's 201 comes back as it is");
assert.deepEqual(asked[0], {
  url: "http://127.0.0.1:8846/drafts", method: "POST", body: JSON.stringify({ chat: "Ops", text: "Hi" }),
  headers: { "content-type": "application/json", "x-mana-user": "alex@example.com", "x-mana-secret": "s3cret value" },
});
asked = [];
await call("POST", "/api/whatsapp/w/drafts/d2/approve", { body: JSON.stringify({ by: "alex@example.com" }) });
assert.deepEqual([asked[0]?.url, asked[0]?.body], ["http://127.0.0.1:8846/drafts/d2/approve", '{"by":"alex@example.com"}']);
// A POST with no body sends none; the poll alias carries the login and secret too.
asked = [];
await call("POST", "/api/whatsapp/poll");
assert.deepEqual(asked[0]?.headers, { "x-mana-user": "alex@example.com", "x-mana-secret": "s3cret value" });
// Not JSON, too big, a strange path, another method: refused here.
asked = [];
assert.equal((await call("POST", "/api/whatsapp/w/drafts", { body: "chat=Ops" })).status, 400);
assert.equal((await call("POST", "/api/whatsapp/w/drafts", { body: JSON.stringify({ text: "x".repeat(70_000) }) })).status, 413);
for (const p of ["/api/whatsapp/w/", "/api/whatsapp/w/a%2Fb", "/api/whatsapp/w/.hidden", "/api/whatsapp/w/drafts//x"]) {
  assert.equal((await call("GET", p)).status, 404, p);
}
assert.equal((await call("PUT", "/api/whatsapp/w/drafts")).status, 405);
assert.equal(asked.length, 0);

// The secret: the watcher's env file first, then the cockpit's environment, else none at all.
assert.deepEqual(parseEnvFile("A=1\n# B=2\n\n  export C = 'three'  \nlower=no\nD=\"4\"\n"), { A: "1", C: "three", D: "4" });
assert.equal(cockpitSecret(HOME, { WA_COCKPIT_SECRET: "from-env" }), "s3cret value");
writeFileSync(join(HOME, "env"), "TELEGRAM_CHAT_ID=1\n");
assert.equal(cockpitSecret(HOME, { WA_COCKPIT_SECRET: " from-env " }), "from-env");
assert.equal(cockpitSecret(HOME, {}), "");
asked = [];
await call("POST", "/api/whatsapp/w/drafts/d2/reject", { body: "{}" });
assert.deepEqual(asked[0]?.headers, { "content-type": "application/json", "x-mana-user": "alex@example.com" }, "no secret: no header");

// Telegram's approval link: owner only, the query goes through, the watcher's page comes back as a page.
asked = [];
const approve = await call("GET", "/api/whatsapp/approve?id=d2&k=abc123&do=approve");
assert.equal(asked[0]?.url, "http://127.0.0.1:8846/approve?id=d2&k=abc123&do=approve");
assert.deepEqual([approve.status, approve.head["content-type"], String(approve.body)], [200, "text/html; charset=utf-8", APPROVE_PAGE]);
assert.equal(approve.head["referrer-policy"], "no-referrer", "the link's key never leaves as a referrer");
const csp = approve.head["content-security-policy"];
assert.ok(Array.isArray(csp) && csp.length === 2, "both policies go out, so the page is held to the stricter of each");
assert.match(String(csp[0]), /frame-ancestors 'none'/);
assert.equal(csp[1], WATCHER_CSP, "the page's own hash-based policy is kept");

// The WhatsApp page's routes go through the same way: the chat list, one chat's messages (its name in the query, as
// the page encoded it), and Alex's own message, which carries his login and the secret like any POST.
writeFileSync(join(HOME, "env"), "WA_COCKPIT_SECRET=s3cret value\n");
const pageWatcher = watcher((path, method) => {
  if (path === "/chats" && method === "GET") return jsonReply(200, { chats: [{ name: "Ops", kind: "watched" }], sendOnly: [] });
  if (path === "/messages" && method === "GET") return jsonReply(200, { chat: { name: "Ops", kind: "watched" }, messages: [], batches: {}, drafts: [], more: false });
  if (path === "/send" && method === "POST") return jsonReply(201, { ok: true, draft: { id: "d9", status: "approved" } });
  return jsonReply(404, { error: "not found" });
});
asked = [];
const chatList = await call("GET", "/api/whatsapp/w/chats", { fetch: pageWatcher });
assert.deepEqual([chatList.status, chatList.json.chats[0].name], [200, "Ops"]);
const chatPage = await call("GET", `/api/whatsapp/w/messages?chat=${encodeURIComponent("Automation Check")}&n=60&before=m1`, { fetch: pageWatcher });
assert.equal(chatPage.status, 200);
assert.equal(asked[1]?.url, "http://127.0.0.1:8846/messages?chat=Automation%20Check&n=60&before=m1");
assert.deepEqual([asked[0]?.headers, asked[1]?.headers], [{}, {}], "a GET carries no secret");
asked = [];
const ownSend = await call("POST", "/api/whatsapp/w/send", { fetch: pageWatcher, body: JSON.stringify({ chat: "Ops", text: "On my way" }) });
assert.deepEqual([ownSend.status, ownSend.json.draft.status], [201, "approved"], "the watcher's 201 comes back as it is");
assert.deepEqual(asked[0], {
  url: "http://127.0.0.1:8846/send", method: "POST", body: JSON.stringify({ chat: "Ops", text: "On my way" }),
  headers: { "content-type": "application/json", "x-mana-user": "alex@example.com", "x-mana-secret": "s3cret value" },
});
// Another site can't make his browser send, nobody else gets anything, and the watcher isn't asked.
asked = [];
assert.equal((await call("POST", "/api/whatsapp/w/send", { fetch: pageWatcher, body: "{}", headers: { ...SIGNED_IN, "sec-fetch-site": "cross-site" } })).status, 403);
for (const [m, p] of [["GET", "/api/whatsapp/w/chats"], ["GET", "/api/whatsapp/w/messages?chat=Ops"], ["POST", "/api/whatsapp/w/send"]] as const) {
  assert.equal((await call(m, p, { fetch: pageWatcher, role: "member", headers: FRIEND, body: "{}" })).status, 403, `member: ${p}`);
  assert.equal((await call(m, p, { fetch: pageWatcher, headers: {}, body: "{}" })).status, 403, `loopback owner fallback: ${p}`);
}
assert.equal(asked.length, 0);
const ownDown = await call("POST", "/api/whatsapp/w/send", { fetch: down, body: JSON.stringify({ chat: "Ops", text: "x" }) });
assert.deepEqual([ownDown.status, ownDown.json], [503, { error: "watcher not running" }], "the page says the watcher is down");


// ── the rules for a watched chat (lib/whatsapp-model.ts), as the watcher's own check plus the panel's keys
// A chat's sheet settings live in its knowledge base, a json block below its words (tools/whatsapp/lib/sheet-config.mjs).
const SHEET_URL = "https://docs.google.com/spreadsheets/d/1lLF/edit?gid=1328124966#gid=1328124966";
const COLUMNS = { date: "B", business: "C", who: "D", problem: "E", link: "F", status: "G", sonuc: "H", no: "I", claude: "J", decision: "K" };
const SHEET = { url: SHEET_URL, tab: "Acme", dateFormat: "dd.mm.yyyy", newStatus: "Bekliyor", columns: COLUMNS };
const kb = (sheet: Record<string, unknown>, words = "Acme books consultants.") => `${words}\n\n${sheetBlockText(sheet)}`;
const CHAT: WatchedChat = { name: "Automation Check", project: "Acme", context: kb(SHEET) };
// An entry from before the sheet moved into the knowledge base: its sheet in keys of its own, until a save folds them in.
const LEGACY: WatchedChat = {
  name: "Automation Check", project: "Acme", timeZone: "Asia/Singapore", spreadsheetId: "1lLF", sheetUrl: SHEET_URL, range: "Acme!A:K",
  columns: COLUMNS, dateFormat: "dd.mm.yyyy", status: "Bekliyor", businesses: { EI: "Globex Ireland" }, context: "Acme books consultants.",
};
assert.deepEqual(chatProblems(CHAT), []);
assert.deepEqual(chatProblems(LEGACY), [], "an older entry reads until it's saved");
assert.deepEqual(chatProblems({ ...CHAT, name: "+65 9466 5648", sheetEnabled: false, transcribe: { enabled: true, postBack: "summary" } }), [], "a number, sheet off, transcribed with a summary");
// The block: each broken setting named as the watcher names it, and on a save a key that isn't a setting.
assert.deepEqual(chatProblems({ ...CHAT, project: " ", context: kb({ ...SHEET, tab: "", columns: { date: "B", problem: "b", no: "1" } }) }), [
  "sheet.tab is missing", "sheet.columns.date and sheet.columns.problem both use B", "sheet.columns.no is not a column letter: 1",
]);
assert.deepEqual(chatProblems({ ...CHAT, timeZone: "Mars/Olympus", context: kb({ url: "http://x", tab: "Acme", dateFormat: "ymd", columns: { date: "B" } }) }), [
  "sheet.url is not a Google Sheet link: http://x", "sheet.dateFormat has none of yyyy, mm, dd: ymd", "sheet.columns.problem is missing", "timeZone is not a time zone: Mars/Olympus",
]);
assert.deepEqual(chatProblems({ ...CHAT, context: kb({ ...SHEET, newstatus: "Open" }) }), ["sheet.newstatus isn't a sheet setting (url, tab, dateFormat, newStatus, columns, rules)"]);
assert.match(chatProblems({ ...CHAT, context: 'Acme.\n\n```json\n{ "sheet": { "url": } }\n```' })[0] ?? "", /^the sheet block isn't valid JSON: /);
assert.deepEqual(chatProblems({ ...CHAT, context: `${kb(SHEET)}\n\n${sheetBlockText(SHEET)}` }), ["the knowledge base has more than one sheet block"]);
assert.deepEqual(chatProblems({ ...CHAT, context: "Acme books consultants." }), ["the knowledge base has no sheet block"]);
assert.deepEqual(chatProblems({ ...CHAT, context: kb({ url: SHEET_URL, tab: "Acme" }) }), [], "a link and a tab are all a sheet needs: its header row names the columns");
assert.deepEqual(chatProblems({ ...LEGACY, range: "A:K", columns: { date: "B", problem: "b", no: "1" } }), [
  "sheet.tab is missing", "sheet.columns.date and sheet.columns.problem both use B", "sheet.columns.no is not a column letter: 1",
], "an older entry's keys, read as the block they fold into");
assert.deepEqual(chatProblems({ ...CHAT, sheetEnabled: "yes", transcribe: { enabled: 1, postBack: "voice" }, businesses: { EI: 3 } }), [
  "businesses must map codes to names", "sheetEnabled must be true or false", "transcribe.enabled must be true or false", 'transcribe.postBack must be "off" or "auto"',
]);
assert.deepEqual(chatProblems("Ops"), ["not an object"]);
// As the watcher checks it: a chat whose sheet is off needs no sheet block, and a broken one waits until it's on.
assert.deepEqual(chatProblems({ name: "+65 9466 5648", project: "Harbor", sheetEnabled: false }), []);
assert.deepEqual(chatProblems({ name: "+65 9466 5648", project: "Harbor", sheetEnabled: false, context: '```json\n{ "sheet": 3 }\n```' }), [], "nor checks it");
assert.deepEqual(chatProblems({ name: "+65 9466 5648", project: "Harbor" }), ["the knowledge base has no sheet block"]);
const NO_SHEET_CHAT = (): WatchedChat => ({ name: "Ops", sheetEnabled: false });
// The knowledge base as typed in the chat's settings (editKnowledge). Taking the sheet block out with the sheet on turns
// the sheet off, and the chat saves; so does an emptied box, which saves as empty (the starter is only its hint).
const noBlock = editKnowledge(CHAT, "Acme books consultants. No sheet here.");
assert.equal(noBlock.sheetOff, true);
assert.deepEqual(noBlock.chat, { ...CHAT, context: "Acme books consultants. No sheet here.", sheetEnabled: false });
assert.deepEqual(chatProblems(cleanChat(noBlock.chat)), [], "it saves");
const emptied = editKnowledge(CHAT, "");
assert.equal(emptied.sheetOff, true);
assert.deepEqual(cleanChat(emptied.chat), { name: "Automation Check", project: "Acme", sheetEnabled: false }, "an emptied box saves as empty");
// A block that's there but doesn't read keeps the sheet on: the save refuses and says why, and the text is his as typed.
const BROKEN_KB = 'Acme books consultants.\n\n```json\n{ "sheet": { "url": } }\n```';
const broken = editKnowledge(CHAT, BROKEN_KB);
assert.equal(broken.sheetOff, false);
assert.deepEqual(broken.chat, { ...CHAT, context: BROKEN_KB });
assert.match(chatProblems(cleanChat(broken.chat))[0] ?? "", /^the sheet block isn't valid JSON: /);
assert.deepEqual(editKnowledge({ ...CHAT, context: kb(SHEET, "Old words.") }, CHAT.context!), { chat: CHAT, sheetOff: false }, "words changed, block kept: nothing else changes");
assert.deepEqual(editKnowledge({ ...NO_SHEET_CHAT(), context: "Old." }, "New."), { chat: { ...NO_SHEET_CHAT(), context: "New." }, sheetOff: false }, "sheet off already: only the words");
// The switch (switchSheet): off saves the chat as it is, a block in its knowledge base or not, a broken one too.
assert.deepEqual(switchSheet(CHAT, false), { ...CHAT, sheetEnabled: false }, "the block stays as written");
assert.deepEqual(chatProblems(cleanChat(switchSheet(CHAT, false))), []);
assert.deepEqual(chatProblems(cleanChat(switchSheet({ ...CHAT, context: BROKEN_KB }, false))), [], "a broken block waits until the sheet is on");
// On without a block: the example to fill in, with the starter when there's nothing else; off again before it's filled
// in, the knowledge base is as it was.
const on = switchSheet(NO_SHEET_CHAT(), true);
assert.equal(on.context, `${kbStarter({ sheet: true })}\n\n${SHEET_EXAMPLE}`);
assert.equal(switchSheet(on, false).context, "");
assert.equal(switchSheet(switchSheet({ ...NO_SHEET_CHAT(), context: "Ops chat." }, true), false).context, "Ops chat.");
assert.equal(switchSheet(CHAT, true).context, CHAT.context, "a block already there stays");
// Voice notes: today's keys, and an older entry's that read.
assert.deepEqual(chatProblems({ ...CHAT, transcribe: { enabled: true, summary: true, telegram: false, postBack: "auto", content: "summary" } }), []);
assert.deepEqual(chatProblems({ ...CHAT, transcribe: { enabled: true, postBack: "summary", approval: "ask" } }), []);
assert.deepEqual(chatProblems({ ...CHAT, transcribe: { enabled: true, approval: "later" } } as never), ['transcribe.approval must be "auto" or "ask"']);
assert.deepEqual(chatProblems({ ...CHAT, transcribe: { summary: "yes", content: "both" } } as never), ["transcribe.summary must be true or false", 'transcribe.content must be "transcript" or "summary"']);
assert.deepEqual(chatProblems({ ...CHAT, transcribe: { telegram: { transcript: 1, summary: false } } } as never), ["transcribe.telegram.transcript must be true or false"]);
assert.deepEqual(chatProblems({ ...CHAT, transcribe: { telegram: "yes" } } as never), ["transcribe.telegram must be true or false"]);
const OFF = { enabled: false, transcript: false, summary: false, postBack: "off", content: "transcript" };
assert.deepEqual(transcribeOf({}), OFF, "a new chat: processing and both displays off, nothing posted back");
assert.deepEqual(transcribeOf({ transcribe: { enabled: true, summary: true, telegram: false, postBack: "auto", content: "summary" } }),
  { enabled: true, transcript: true, summary: true, postBack: "auto", content: "summary" });
assert.equal(transcribeOf({ transcribe: { summary: false, postBack: "auto", content: "summary" } }).postBack, "off", "legacy post-back stays off when transcription was off");
assert.deepEqual(transcribeOf({ transcribe: { enabled: "yes", summary: 1, telegram: "no", postBack: "loud", content: "x" } } as never), OFF);
// An older entry reads as it worked, as the watcher reads it (tools/whatsapp/test/voice.test.mjs has the same cases).
const olderReads = (t: Record<string, unknown>) => transcribeOf({ transcribe: { enabled: true, ...t } } as never);
assert.deepEqual(olderReads({ postBack: "transcript" }), { ...OFF, enabled: true, transcript: true, postBack: "auto" }, "a transcript that went out on its own still does");
assert.deepEqual(olderReads({ postBack: "transcript", approval: "ask" }), { ...OFF, enabled: true, transcript: true }, "one that waited for a yes: off");
assert.deepEqual(olderReads({ postBack: "summary", approval: "auto" }), { ...OFF, enabled: true, transcript: true, summary: true, postBack: "auto", content: "summary" });
assert.deepEqual(olderReads({ postBack: "summary" }), { ...OFF, enabled: true, transcript: true, summary: true, content: "summary" }, "a summary that waited: off, still made for Send to chat");
assert.deepEqual(olderReads({ postBack: "none", telegram: { transcript: false, summary: true } }), { ...OFF, enabled: true, transcript: true, summary: true });
assert.deepEqual(olderReads({ telegram: { transcript: false, summary: false } }), { ...OFF, enabled: true, transcript: true });
assert.deepEqual(olderReads({ telegram: { summary: "yes" } }), { ...OFF, enabled: true, transcript: true }, "anything but true is no summary");
// The fold writes that down, once; today's shape and keys it doesn't know stay.
{
  const older = { ...CHAT, transcribe: { enabled: true, postBack: "summary" as const, approval: "auto" as const, telegram: { transcript: true, summary: false }, extra: 1 } };
  const folded = foldVoice(older);
  assert.deepEqual(folded.transcribe, { enabled: true, extra: 1, transcript: true, summary: true, postBack: "auto", content: "summary" });
  assert.equal(foldVoice(folded), folded, "folded once is folded");
  assert.deepEqual(foldChat(older).transcribe, folded.transcribe, "foldChat folds it too");
  assert.equal(foldChat(folded), folded);
  const asked = foldVoice({ ...CHAT, transcribe: { enabled: true, postBack: "transcript" as const, approval: "ask" as const } });
  assert.deepEqual(asked.transcribe, { enabled: true, transcript: true, summary: false, postBack: "off", content: "transcript" });
  const none = foldVoice({ ...CHAT, transcribe: { enabled: false, postBack: "none" as const } });
  assert.deepEqual(none.transcribe, { enabled: false, transcript: false, summary: false, postBack: "off", content: "transcript" });
  const today = { ...CHAT, transcribe: { transcript: true, postBack: "off" as const } };
  assert.equal(foldVoice(today), today, "today's shape: the same object");
  assert.equal(foldVoice(CHAT), CHAT, "no voice settings: the same object");
  const broken = { ...CHAT, transcribe: { postBack: "transcript", approval: "later" } };
  assert.equal(foldVoice(broken as never), broken, "an older entry that doesn't read is left for chatProblems");
  const saved = validateChats([older]).chats[0]!;
  assert.deepEqual(saved.transcribe, folded.transcribe, "a save writes today's shape");
}
// What Claude can do: the task and note switches need nothing else, and are true or false.
assert.deepEqual(chatProblems({ name: "Ops", sheetEnabled: false, tasksEnabled: true, notesEnabled: false }), []);
assert.deepEqual(chatProblems({ name: "Ops", sheetEnabled: false, tasksEnabled: "yes", notesEnabled: 1 } as never), ["tasksEnabled must be true or false", "notesEnabled must be true or false"]);
// Replies and Pause are switches too.
assert.deepEqual(chatProblems({ name: "Ops", sheetEnabled: false, draftAnswers: true, manaAnswers: false, paused: true }), []);
assert.deepEqual(chatProblems({ name: "Ops", sheetEnabled: false, draftAnswers: "on", manaAnswers: 1, paused: "yes" } as never), ["draftAnswers must be true or false", "manaAnswers must be true or false", "paused must be true or false"]);
assert.deepEqual(validateChats([{ name: "Ops", sheetEnabled: false, tasksEnabled: true, notesEnabled: true }]).chats, [{ name: "Ops", sheetEnabled: false, tasksEnabled: true, notesEnabled: true }], "kept as they are");
// No chat needs a project: without one it validates, and an empty one is dropped.
assert.deepEqual(chatProblems({ name: "Ops", sheetEnabled: false }), []);
assert.deepEqual(chatProblems({ ...CHAT, project: 7 } as never), ["project must be text"]);
assert.equal("project" in (validateChats([{ ...CHAT, project: "  " }]).chats[0] ?? {}), false, "an empty project is dropped");
// WhatsApp ids and numbers
assert.equal(cleanJid(" 6591234567@S.WhatsApp.net "), "6591234567@c.us");
assert.equal(cleanJid("120363041234567890@g.us"), "120363041234567890@g.us");
assert.equal(cleanJid("6591234567-1601234567@g.us"), "6591234567-1601234567@g.us", "a group made before 2020");
assert.equal(cleanJid("201234567890123@lid"), "201234567890123@lid");
for (const bad of ["", "ahmet@c.us", "6591234567", "6591234567@broadcast", "status@broadcast", "1@c.us"]) assert.equal(cleanJid(bad), null, bad);
assert.equal(cleanPhone("+65 9123 4567"), "+6591234567");
assert.equal(cleanPhone("(0) 7700-900.412"), "+07700900412");
assert.equal(cleanPhone("Ahmet"), null);
assert.equal(cleanPhone("+12"), null);
assert.deepEqual([chatType({ jid: "1203630412345@g.us" }), chatType({ jid: "6591234567@c.us" }), chatType({ jid: "2012345678@lid" }), chatType({})], ["group", "contact", "contact", null]);
assert.equal(chatType({ phone: "+65 9123 4567" }), "contact", "a number and no id: a contact");
assert.equal(phoneOf({ jid: "6591234567@c.us" }), "+6591234567", "a c.us id is the number");
assert.equal(phoneOf({ jid: "2012345678@lid" }), null, "a lid id hides it");
assert.equal(phoneOf({ jid: "2012345678@lid", phone: "+65 9123 4567" }), "+6591234567");
assert.equal(waTitle({ name: "Ahmet SG", title: "Ahmet" }), "Ahmet");
assert.equal(waTitle({ name: " Ops ", title: " " }), "Ops");
assert.deepEqual(chatProblems({ ...CHAT, jid: "ahmet", phone: "call me", title: 3 } as never), ["title must be text of at most 200 characters", "jid is not a WhatsApp id: ahmet", "phone is not a number: call me"]);
{
  // Two contacts called Ahmet: two entries (their own names in Mana) with one title, told apart by their ids.
  const A = { name: "Ahmet SG", title: "Ahmet", jid: "6591234567@c.us", sheetEnabled: false };
  const B = { name: "Ahmet TR", title: "Ahmet", jid: "905321234567@c.us", sheetEnabled: false };
  assert.deepEqual(validateChats([A, B]).problems, []);
  assert.deepEqual(validateChats([A, { ...B, jid: undefined }]).problems[0]?.problems, ["has the same WhatsApp title as Ahmet SG; pick each in Add chat so Mana can tell them apart"]);
  assert.deepEqual(validateChats([A, { ...B, jid: " 6591234567@s.whatsapp.net " }]).problems[0]?.problems, ["is the same WhatsApp chat as Ahmet SG"]);
  const v = validateChats([{ name: "Ahmet", title: "Ahmet", jid: "6591234567@S.WHATSAPP.NET", phone: "+65 9123 4567", sheetEnabled: false }]);
  assert.deepEqual(v.chats, [{ name: "Ahmet", jid: "6591234567@c.us", phone: "+6591234567", sheetEnabled: false }], "a title that is the name is dropped; id and number tidied");
}
{
  const s = sendToList(["Ops", { name: " Ahmet ", jid: "6591234567@c.us", phone: "+65 9123 4567" }, { name: "Ops" }, { name: "Twin", jid: "6591234567@c.us" }, { name: "Bad", jid: "x" }, 7]);
  assert.deepEqual(s.chats, [{ name: "Ops" }, { name: "Ahmet", jid: "6591234567@c.us", phone: "+6591234567" }]);
  assert.deepEqual(s.problems, ["Twin is the same WhatsApp chat as Ahmet", "Bad: jid is not a WhatsApp id: x", "7 is not a chat name"]);
  assert.deepEqual(sendToList("Ops").problems, ["sendTo must be a list"]);
}
{
  const v = validateChats([{ ...LEGACY, name: " Automation Check ", businesses: { " EI ": " Globex Ireland ", "": "x" }, columns: { problem: "e" }, replies: { enabled: false } }, { ...CHAT }, { ...CHAT, name: "" }]);
  assert.deepEqual(v.problems, [{ index: 1, name: "Automation Check", problems: ["listed twice"] }, { index: 2, name: "", problems: ["name is missing"] }]);
  assert.equal(v.chats.length, 1);
  const c = v.chats[0]!;
  assert.deepEqual([c.name, c.replies, "businesses" in c, "columns" in c, "spreadsheetId" in c], ["Automation Check", { enabled: false }, false, false, false],
    "trimmed, the sheet's keys and the codes folded into the knowledge base, an unknown key kept");
  assert.equal(c.context, `Acme books consultants.\n\nBusiness codes: EI = Globex Ireland\n\n${sheetBlockText({ url: SHEET_URL, tab: "Acme", dateFormat: "dd.mm.yyyy", newStatus: "Bekliyor", columns: { problem: "E" } })}`,
    "codes tidied, letters upper case, the block last");
  assert.equal("context" in (validateChats([{ ...CHAT, context: "  ", sheetEnabled: false }]).chats[0] ?? {}), false, "an empty knowledge base is dropped");
  assert.equal(validateChats("x").problems[0]?.problems[0], "groups must be a list");
  assert.equal(validateChats(Array.from({ length: 51 }, () => CHAT)).problems[0]?.problems[0], "at most 50 chats");
}
// A chat's language left its settings: an older entry's becomes a line after its knowledge base's words, before its
// sheet block (which stays last), once.
{
  const KB = `Acme books consultants.\n\nLanguage: Turkish\n\n${sheetBlockText(SHEET)}`;
  const old = { ...CHAT, language: " Turkish " };
  const folded = foldLanguage(old);
  assert.deepEqual(folded, { ...CHAT, context: KB }, "the line added before the block, the field gone");
  assert.deepEqual(old.language, " Turkish ", "the chat it was given is left as it was");
  assert.equal(foldLanguage(folded), folded, "a chat with no language comes back as it was: twice is once");
  assert.deepEqual(foldLanguage({ ...folded, language: "turkish" }), folded, "a knowledge base that says it already gets no second line");
  assert.deepEqual(foldLanguage({ ...CHAT, context: "Acme.\n", language: "Turkish" }).context, "Acme.\n\nLanguage: Turkish");
  assert.deepEqual(foldLanguage({ name: "Ops", language: "English" }), { name: "Ops", context: "Language: English" }, "no knowledge base yet: the line is all of it");
  assert.deepEqual(foldLanguage({ name: "Ops", context: "  ", language: "English" }), { name: "Ops", context: "Language: English" });
  assert.deepEqual(foldLanguage({ name: "Ops", language: "  " }), { name: "Ops" }, "an empty one is only dropped");
  assert.deepEqual(foldLanguage({ name: "Ops", language: null }), { name: "Ops" });
  assert.deepEqual(foldLanguage({ name: "Ops", language: 3 }), { name: "Ops", language: 3 }, "not text: left for the check to name");
  assert.deepEqual(foldLanguage({ name: "Ops", language: "English", context: 3 }), { name: "Ops", language: "English", context: 3 });
  assert.deepEqual(chatProblems(foldLanguage({ name: "Ops", sheetEnabled: false, language: 3 })), ["language must be text"]);
  assert.deepEqual(validateChats([old]).chats, [{ ...CHAT, context: KB }], "a save folds it");
  assert.deepEqual(validateChats([{ ...CHAT, sheetEnabled: false, context: undefined, language: "Turkish" }]).chats[0]?.context,
    "What this chat is: …\nWho's who and where they're based: …\nLanguage: Turkish", "a knowledge base with no words: under the starter");
  assert.equal(foldLanguage("Ops"), "Ops");
}
// An older entry's sheet left its settings: a save folds its keys into a block at the end of its knowledge base, and
// its business codes into a line before the block (the page reads it folded too: GET, below).
{
  const BLOCK = sheetBlockText(SHEET);
  const FOLDED = { name: "Automation Check", project: "Acme", timeZone: "Asia/Singapore", context: `Acme books consultants.\n\nBusiness codes: EI = Globex Ireland\n\n${BLOCK}` };
  assert.deepEqual(foldChat(LEGACY), FOLDED, "an older entry's time zone stays: its dates keep their clock");
  assert.equal(foldChat(FOLDED), FOLDED, "folded once is folded");
  assert.equal(foldChat(CHAT), CHAT, "nothing to fold");
  assert.deepEqual(sheetOf(FOLDED), sheetOf(LEGACY), "the same sheet, read either way");
  assert.equal(foldChat({ ...LEGACY, language: "Turkish" }).context, `Acme books consultants.\n\nLanguage: Turkish\n\nBusiness codes: EI = Globex Ireland\n\n${BLOCK}`);
  // No words of its own: a starter for Alex to fill in above the folded lines; the sheet's line only with the sheet on.
  assert.equal(foldChat({ ...LEGACY, context: undefined, language: "Turkish" }).context, [
    "What this chat is: …", "Who's who and where they're based: …",
    "What Claude should do with messages here: file each reported problem as a row in the sheet below; skip chit-chat.",
    "Language: Turkish", "Business codes: EI = Globex Ireland", "", BLOCK,
  ].join("\n"));
  assert.equal(kbStarter({ sheet: false }), "What this chat is: …\nWho's who and where they're based: …\nLanguage: …");
  // A block already there wins: the keys are only dropped. A broken one keeps them, for the check to name.
  const both = foldChat({ ...LEGACY, context: kb({ url: SHEET_URL, tab: "Other" }) });
  assert.deepEqual([both.context, "spreadsheetId" in both], [`Acme books consultants.\n\nBusiness codes: EI = Globex Ireland\n\n${sheetBlockText({ url: SHEET_URL, tab: "Other" })}`, false]);
  const broken = { ...LEGACY, context: 'Acme.\n\n```json\n{ "sheet": [ }\n```' };
  assert.equal(foldChat(broken), broken);
  assert.match(chatProblems(broken)[0] ?? "", /^the sheet block isn't valid JSON: /);
  assert.deepEqual(validateChats([LEGACY]).chats, [FOLDED], "a save writes it folded");
}
// links into the sheet: the block's link (it carries the tab), a row by the tab's gid
assert.equal(sheetLink(CHAT), SHEET_URL);
assert.equal(sheetLink(LEGACY), SHEET_URL, "an older entry: its own link, for the same spreadsheet");
assert.equal(sheetLink({ ...LEGACY, spreadsheetId: "other" }), "https://docs.google.com/spreadsheets/d/other/edit#gid=1328124966");
assert.equal(sheetLink({ spreadsheetId: "" }), null);
assert.equal(sheetLink({ context: kb({ url: "https://example.com/sheet", tab: "T" }) }), null, "not a Google Sheet");
assert.equal(rowLink(CHAT, 25, "B", "K"), "https://docs.google.com/spreadsheets/d/1lLF/edit#gid=1328124966&range=B25:K25");
assert.equal(rowLink({ context: kb({ url: "https://docs.google.com/spreadsheets/d/1lLF/edit", tab: "Acme" }) }, 25, "B", "K"), "https://docs.google.com/spreadsheets/d/1lLF/edit", "no gid: the sheet, not a guess at the tab");
assert.equal(rowLink({ spreadsheetId: "1lLF" }, 25, "B", "K"), "https://docs.google.com/spreadsheets/d/1lLF/edit");
assert.deepEqual(writtenRange("Acme!B25:K26"), { firstCol: "B", lastCol: "K", firstRow: 25 });
assert.deepEqual(writtenRange("'Tab 2'!$B$7"), { firstCol: "B", lastCol: "B", firstRow: 7 });
assert.equal(writtenRange(""), null);
assert.equal(dayKey(Date.parse("2026-12-06T16:30:00Z"), "Asia/Singapore"), "2026-12-07", "half past midnight in Singapore");

// ── GET and PUT /api/whatsapp/groups: groups.json on disk
const g0 = await call("GET", "/api/whatsapp/groups");
assert.deepEqual([g0.status, g0.json.groups, g0.json.missing, g0.json.version], [200, [], true, null], "no file yet");
const HAND = `${JSON.stringify({ note: "kept", sendTo: ["Ops", " Ops ", 7, "", "Family\u0007"], groups: [CHAT] }, null, 2)}\n`;
writeFileSync(join(HOME, "groups.json"), HAND);
writeFileSync(join(HOME, "state.json"), JSON.stringify({
  ids: { "Automation Check": ["a", "b", "c"] }, lastRead: { "Automation Check": 1765100000000 },
  messages: [{ id: "c", group: "Automation Check", text: "never sent to the panel", triagedAt: null }, { id: "b", group: "Automation Check", triagedAt: 1 }],
}));
const g1 = await call("GET", "/api/whatsapp/groups");
assert.deepEqual(g1.json.groups, [CHAT]);
assert.deepEqual(g1.json.sendTo, [{ name: "Ops" }, { name: "Family" }], "sendTo the way the watcher reads it: trimmed, once each, as entries");
assert.equal(g1.json.missing, false);
assert.match(g1.json.version, /^[0-9a-f]{16}$/);
assert.deepEqual(g1.json.memory, { "Automation Check": { seen: 3, lastRead: new Date(1765100000000).toISOString(), messages: 2, waiting: 1 } });
assert.doesNotMatch(JSON.stringify(g1.json), /never sent/, "counts, never message text");
assert.deepEqual(chatMemory(join(HOME, "nowhere")), {});

const NUMBER: WatchedChat = { ...CHAT, name: "+65 9466 5648", sheetEnabled: false, transcribe: { enabled: true, summary: true, transcript: true, postBack: "off", content: "summary" } };
const put = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [{ ...CHAT, replies: { enabled: false } }, NUMBER], version: g1.json.version }) });
assert.equal(put.status, 200, JSON.stringify(put.json));
assert.notEqual(put.json.version, g1.json.version);
const written = JSON.parse(readFileSync(join(HOME, "groups.json"), "utf8"));
assert.equal(written.note, "kept", "the file's other keys stay");
assert.deepEqual(written.groups, [{ ...CHAT, replies: { enabled: false } }, NUMBER], "keys the panel doesn't know stay too");
assert.equal(readFileSync(join(HOME, "groups.json.bak"), "utf8"), HAND, "the old file is kept");
assert.equal((await call("GET", "/api/whatsapp/groups")).json.version, put.json.version);
// Saved over a version that's gone: refused, nothing written.
const before = readFileSync(join(HOME, "groups.json"), "utf8");
const stale = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [CHAT], version: g1.json.version }) });
assert.equal(stale.status, 409);
assert.equal(stale.json.version, put.json.version);
const bad = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [CHAT, { ...CHAT }, { ...NUMBER, project: "", transcribe: { postBack: "loud" } }] }) });
assert.equal(bad.status, 400);
assert.equal(bad.json.error, 'Automation Check: listed twice | +65 9466 5648: transcribe.postBack must be "off" or "auto"');
assert.deepEqual(bad.json.problems.map((p: { index: number }) => p.index), [1, 2]);
assert.equal((await call("PUT", "/api/whatsapp/groups", { body: "groups=1" })).status, 400);
assert.equal((await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [CHAT] }), headers: { ...SIGNED_IN, "sec-fetch-site": "cross-site" } })).status, 403);
assert.equal((await call("POST", "/api/whatsapp/groups", { body: "{}" })).status, 405);
const badTo = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [CHAT], sendTo: [{ name: "Ahmet", jid: "nope" }] }) });
assert.deepEqual([badTo.status, badTo.json.error], [400, "Send-only chats: Ahmet: jid is not a WhatsApp id: nope"]);
assert.equal(readFileSync(join(HOME, "groups.json"), "utf8"), before, "no refused save touched the file");
// The page's sendTo: written when the body has one (a bare name when that's all an entry has), kept when it hasn't.
const v2 = (await call("GET", "/api/whatsapp/groups")).json.version;
const withTo = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [CHAT], sendTo: ["Ops", { name: "Ahmet", jid: "6591234567@c.us" }], version: v2 }) });
assert.equal(withTo.status, 200, JSON.stringify(withTo.json));
assert.deepEqual(JSON.parse(readFileSync(join(HOME, "groups.json"), "utf8")).sendTo, ["Ops", { name: "Ahmet", jid: "6591234567@c.us" }]);
assert.deepEqual(withTo.json.sendTo, [{ name: "Ops" }, { name: "Ahmet", jid: "6591234567@c.us" }]);
const keepTo = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [CHAT, NUMBER], version: withTo.json.version }) });
assert.equal(keepTo.status, 200);
assert.deepEqual(JSON.parse(readFileSync(join(HOME, "groups.json"), "utf8")).sendTo, ["Ops", { name: "Ahmet", jid: "6591234567@c.us" }], "a save without sendTo keeps the file's");
{
  // An older file, a chat with its language and its sheet in keys of its own, and one with the older voice settings:
  // the page reads them folded (the knowledge base, today's voice settings), and its next save writes them so.
  const kept = readFileSync(join(HOME, "groups.json"), "utf8");
  const OLD = `${JSON.stringify({ groups: [{ ...LEGACY, language: "Turkish" }, { ...NUMBER, transcribe: { enabled: true, postBack: "summary" } }] }, null, 2)}\n`;
  writeFileSync(join(HOME, "groups.json"), OLD);
  const FOLDED = { name: "Automation Check", project: "Acme", timeZone: "Asia/Singapore", context: `Acme books consultants.\n\nLanguage: Turkish\n\nBusiness codes: EI = Globex Ireland\n\n${sheetBlockText(SHEET)}` };
  const read = await call("GET", "/api/whatsapp/groups");
  assert.deepEqual(read.json.groups, [FOLDED, NUMBER]);
  assert.equal(readFileSync(join(HOME, "groups.json"), "utf8"), OLD, "a read writes nothing");
  const saved = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: read.json.groups, version: read.json.version }) });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.deepEqual(JSON.parse(readFileSync(join(HOME, "groups.json"), "utf8")).groups, [FOLDED, NUMBER], "the save writes it folded");
  // A page that still sends the fields: the save folds them the same way, and nothing is added twice.
  const resent = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [{ ...FOLDED, language: "Turkish", status: "Bekliyor", businesses: { EI: "Globex Ireland" } }, NUMBER], version: saved.json.version }) });
  assert.equal(resent.status, 200, JSON.stringify(resent.json));
  assert.deepEqual(resent.json.groups, [FOLDED, NUMBER]);
  writeFileSync(join(HOME, "groups.json"), kept);
}
{
  // Alex Singapore's knowledge base edited in its settings (2026-12-09): a line deleted, words edited, then the box
  // emptied, each saved over the version the last save returned, as the page does. Each reaches the file, and the
  // list read again (the page's refresh) shows it as saved: nothing folds the old text back.
  const kept = readFileSync(join(HOME, "groups.json"), "utf8");
  const KB = "Test chat (contact Alex Morgan is Alex himself). Links are HubSpot contact records.\n\n"
    + "Language: Turkish or English, answer in the language of the message\n\n"
    + "Business codes: EI = Globex Ireland (Turkish students to Ireland); ES = Initech (international students); AD = Accommodation Dublin";
  const SG: WatchedChat = {
    name: "Alex Singapore", project: "Private", timeZone: "Asia/Singapore", phone: "+6594665648",
    transcribe: { enabled: true, postBack: "off", transcript: true, summary: true, content: "transcript" },
    sheetEnabled: false, tasksEnabled: true, notesEnabled: true, manaAnswers: true, context: KB,
  };
  writeFileSync(join(HOME, "groups.json"), `${JSON.stringify({ groups: [SG] }, null, 2)}\n`);
  let read = await call("GET", "/api/whatsapp/groups");
  assert.deepEqual(read.json.groups, [SG], "read as stored");
  const noKb: WatchedChat = { ...SG };
  delete noKb.context;
  const lineOut = KB.slice(0, KB.lastIndexOf("\n\n"));
  for (const [what, text] of [
    ["a line deleted", lineOut],
    ["words edited", lineOut.replace("Turkish or English", "English")],
    ["everything deleted", ""],
  ] as const) {
    const put = await call("PUT", "/api/whatsapp/groups", {
      body: JSON.stringify({ groups: [editKnowledge(read.json.groups[0], text).chat], version: read.json.version }),
    });
    assert.equal(put.status, 200, `${what}: ${JSON.stringify(put.json)}`);
    const want = text ? { ...SG, context: text } : noKb;
    assert.deepEqual(JSON.parse(readFileSync(join(HOME, "groups.json"), "utf8")).groups, [want], `${what}: written`);
    read = await call("GET", "/api/whatsapp/groups");
    assert.equal(read.json.version, put.json.version, `${what}: the refresh reads the version the save returned`);
    assert.deepEqual(read.json.groups, [want], `${what}: the refresh shows it as saved`);
  }
  writeFileSync(join(HOME, "groups.json"), kept);
}

// ── which Claude: a chat's own model and effort, else the default for every chat (claude.json, GET and PATCH
// /api/whatsapp/claude), else WA_MODEL from the watcher's env file at normal effort
{
  const envBefore = readFileSync(join(HOME, "env"), "utf8");
  const CLAUDE = join(HOME, "claude.json");
  // Nothing set anywhere: Opus 5.6, as the watcher's own WA_MODEL default.
  writeFileSync(join(HOME, "env"), "TELEGRAM_CHAT_ID=1\n");
  assert.equal(envModel(HOME), "claude-opus-5-6");
  assert.equal(envModel(join(HOME, "nowhere")), "claude-opus-5-6", "no env file");
  const none = await call("GET", "/api/whatsapp/claude");
  assert.deepEqual([none.status, none.json], [200, { model: "claude-opus-5-6", effort: "normal", problem: null }]);
  // WA_MODEL in the watcher's env file, as the watcher reads it.
  writeFileSync(join(HOME, "env"), "WA_MODEL='claude-sonnet-5-6'\n");
  assert.deepEqual((await call("GET", "/api/whatsapp/claude")).json, { model: "claude-sonnet-5-6", effort: "normal", problem: null });
  assert.deepEqual((await call("GET", "/api/whatsapp/groups")).json.claude, { model: "claude-sonnet-5-6", effort: "normal" }, "the chats' page gets it too");

  // Saved from Account settings › WhatsApp: over WA_MODEL; each of the two on its own.
  const NOW = Date.parse("2026-12-09T10:00:00Z");
  const fable = await call("PATCH", "/api/whatsapp/claude", { body: JSON.stringify({ model: "claude-fable-5-2" }), now: NOW });
  assert.deepEqual([fable.status, fable.json], [200, { ok: true, model: "claude-fable-5-2", effort: "normal", problem: null }]);
  assert.deepEqual(JSON.parse(readFileSync(CLAUDE, "utf8")), { model: "claude-fable-5-2", updatedAt: "2026-12-09T10:00:00.000Z" });
  const high = await call("PATCH", "/api/whatsapp/claude", { body: JSON.stringify({ effort: "high" }), now: NOW + 1000 });
  assert.deepEqual(high.json, { ok: true, model: "claude-fable-5-2", effort: "high", problem: null }, "the model stays");
  assert.deepEqual((await call("GET", "/api/whatsapp/groups")).json.claude, { model: "claude-fable-5-2", effort: "high" });

  // Refused, and nothing written: a model the claude CLI can't run, an effort the chat panel doesn't offer, nothing to
  // change, another site, another method.
  const kept = readFileSync(CLAUDE, "utf8");
  for (const [body, error] of [
    [{ model: "gpt-6-luna" }, "the model must be a Claude model id, like claude-opus-5-6"],
    [{ model: "claude-opus-5-6; rm -rf" }, "the model must be a Claude model id, like claude-opus-5-6"],
    [{ effort: "max" }, "the effort must be one of normal, low, medium, high"],
    [{ model: "claude-opus-5-6", effort: "loud" }, "the effort must be one of normal, low, medium, high"],
    [{}, "send a model or an effort"],
    [["claude-opus-5-6"], "send the model and effort as JSON"],
  ] as const) {
    const r = await call("PATCH", "/api/whatsapp/claude", { body: JSON.stringify(body) });
    assert.deepEqual([r.status, r.json.error], [400, error], JSON.stringify(body));
  }
  assert.equal((await call("PATCH", "/api/whatsapp/claude", { body: "model=x" })).status, 400);
  assert.equal((await call("PATCH", "/api/whatsapp/claude", { body: JSON.stringify({ effort: "low" }), headers: { ...SIGNED_IN, "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await call("POST", "/api/whatsapp/claude", { body: JSON.stringify({ effort: "low" }) })).status, 405);
  assert.equal(readFileSync(CLAUDE, "utf8"), kept, "no refused change touched the file");

  // A file edited by hand: its other keys stay; a part that doesn't read is left out and said, as the watcher does; a
  // file that doesn't parse reads as no default, and the next save replaces it.
  writeFileSync(CLAUDE, JSON.stringify({ model: "gpt-6-luna", effort: "low", note: "by hand" }));
  const half = await call("GET", "/api/whatsapp/claude");
  assert.deepEqual([half.json.model, half.json.effort], ["claude-sonnet-5-6", "low"]);
  assert.match(half.json.problem, /its model "gpt-6-luna" isn't a Claude model id/);
  const fixed = await call("PATCH", "/api/whatsapp/claude", { body: JSON.stringify({ model: " claude-haiku-5-5 " }), now: NOW });
  assert.deepEqual(fixed.json, { ok: true, model: "claude-haiku-5-5", effort: "low", problem: null });
  assert.equal(JSON.parse(readFileSync(CLAUDE, "utf8")).note, "by hand");
  writeFileSync(CLAUDE, "{ nope");
  const torn = await call("GET", "/api/whatsapp/claude");
  assert.deepEqual([torn.json.model, torn.json.effort], ["claude-sonnet-5-6", "normal"]);
  assert.match(torn.json.problem, /claude\.json doesn't parse/);
  assert.equal((await call("PATCH", "/api/whatsapp/claude", { body: JSON.stringify({ effort: "medium" }), now: NOW })).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(CLAUDE, "utf8")), { effort: "medium", updatedAt: "2026-12-09T10:00:00.000Z" });

  // A chat's own pick wins over the default, each of the two on its own (claudeFor in tools/whatsapp/lib/claude.mjs).
  const dflt = { model: "claude-sonnet-5-6", effort: "high" } as const;
  assert.deepEqual(chatClaude({}, dflt), dflt);
  assert.deepEqual(chatClaude({ model: "claude-fable-5-2", effort: "low" }, dflt), { model: "claude-fable-5-2", effort: "low" });
  assert.deepEqual(chatClaude({ effort: "normal" }, dflt), { model: "claude-sonnet-5-6", effort: "normal" }, "only its effort");
  assert.deepEqual(chatClaude({ model: "gpt-6-luna", effort: "max" }, dflt), dflt, "a pick the CLI can't run falls through");
  // Saved in groups.json: checked as the watcher checks it; an empty pick is the default's, so it's dropped.
  assert.deepEqual(chatProblems({ name: "Ops", sheetEnabled: false, model: "claude-sonnet-5-6", effort: "high" }), []);
  assert.deepEqual(chatProblems({ name: "Ops", sheetEnabled: false, model: "gpt-6-luna", effort: "max" }), [
    "model must be a Claude model id, like claude-opus-5-6", "effort must be one of normal, low, medium, high",
  ]);
  assert.deepEqual(cleanChat({ name: "Ops", sheetEnabled: false, model: " ", effort: "" }), { name: "Ops", sheetEnabled: false });
  assert.deepEqual(cleanChat({ name: "Ops", sheetEnabled: false, model: " claude-fable-5-2 " }), { name: "Ops", sheetEnabled: false, model: "claude-fable-5-2" });
  const picked = await call("PUT", "/api/whatsapp/groups", {
    body: JSON.stringify({ groups: [CHAT, { ...NUMBER, model: "claude-sonnet-5-6", effort: "low" }], version: (await call("GET", "/api/whatsapp/groups")).json.version }),
  });
  assert.equal(picked.status, 200, JSON.stringify(picked.json));
  assert.deepEqual(JSON.parse(readFileSync(join(HOME, "groups.json"), "utf8")).groups[1], { ...NUMBER, model: "claude-sonnet-5-6", effort: "low" });
  const wrong = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [{ ...CHAT, model: "gpt-6-luna" }] }) });
  assert.deepEqual([wrong.status, wrong.json.error], [400, "Automation Check: model must be a Claude model id, like claude-opus-5-6"]);

  // The lists WhatsApp offers: the chat panel's Claude models, no GPT, and its efforts, one list; names for people;
  // Haiku 4 takes no effort; a retired id runs its successor, by the same map as the chat's.
  assert.deepEqual(CLAUDE_MODELS.map((m) => m.id), ["claude-opus-5-6", "claude-fable-5-2", "claude-sonnet-5-6", "claude-haiku-5-5"]);
  assert.deepEqual([...WA_EFFORTS], [...COMPANION_EFFORTS]);
  assert.deepEqual([modelName("claude-fable-5-2"), modelName("claude-opus-5"), modelName("claude-new-6")], ["Fable 5.2", "Opus 5.6", "claude-new-6"]);
  assert.deepEqual([takesEffort("claude-haiku-4-5-20251001"), takesEffort("claude-haiku-5-5"), takesEffort("claude-sonnet-5-6")], [false, true, true]);
  for (const [old, now] of Object.entries(WA_RETIRED)) assert.deepEqual([normalizeModelId(old), CLAUDE_MODELS.some((m) => m.id === now)], [now, true], old);
  assert.deepEqual(chatClaude({ model: "claude-haiku-4-5-20251001" }, dflt), { model: "claude-haiku-5-5", effort: "high" });

  rmSync(CLAUDE);
  writeFileSync(join(HOME, "env"), envBefore);
}

// ── GET /api/whatsapp/activity: the triage's runs and skips, merged, newest first, with cost totals
const NOW = Date.parse("2026-12-07T10:00:00Z"); // 18:00 in Singapore
const long = "Ezgi, yeni lead geldiginde danismanin takviminde randevu gorunmuyor ve WhatsApp onayi da gitmiyor, bugun uc kez oldu";
writeFileSync(join(HOME, "triage.jsonl"), [
  { at: "2026-12-07T09:30:00.000Z", group: "Automation Check", ids: ["m1", "m2", "m3"], range: "Acme!B25:K26", costUsd: 0.041, cached: false,
    items: [{ kind: "issue", no: 22, problem: long, business: "EI", who: "Ezgi" }, { kind: "issue", no: 23, problem: "Takvim iki kez yaziyor", business: "ES", who: "Jordan" }, { kind: "skip", who: "Ezgi", reason: "a thank-you" }] },
  { at: "2026-12-06T15:30:00.000Z", group: "Old group", ids: ["x"], range: "Sheet1!A10:F10", costUsd: 0.02, items: [{ kind: "issue", no: 5, problem: "Eski sorun" }] },
  { at: "2026-11-27T05:00:00.000Z", group: "Automation Check", ids: ["y"], range: "Acme!B20:K20", costUsd: 0.1, cached: true, items: [{ kind: "issue", no: 20, problem: "On gun once" }] },
  { at: "2026-10-28T05:00:00.000Z", group: "Automation Check", ids: ["z"], range: "Acme!B10:K10", costUsd: 1, items: [{ kind: "issue", no: 10, problem: "Kirk gun once" }] },
].map((l) => JSON.stringify(l)).join("\n") + "\n{not json\n" + JSON.stringify({ at: "2026-12-07T08:00:00Z", costUsd: 9 }) + "\n");
writeFileSync(join(HOME, "skipped.jsonl"), [
  { at: "2026-12-07T09:30:00.000Z", group: "Automation Check", who: "Ezgi", reason: "a thank-you" },
  { at: "2026-12-06T16:30:00.000Z", group: "Automation Check", ids: ["s1"], who: "Alex", reason: "only Alex's own messages" },
].map((l) => JSON.stringify(l)).join("\n") + "\n");

const act = await call("GET", "/api/whatsapp/activity?days=30&tz=Asia/Singapore", { now: NOW });
assert.equal(act.status, 200);
assert.deepEqual([act.json.tz, act.json.today, act.json.days], ["Asia/Singapore", "2026-12-07", 30]);
assert.deepEqual(act.json.runs.map((r: { at: string; day: string; group: string }) => [r.at, r.day, r.group]), [
  ["2026-12-07T09:30:00.000Z", "2026-12-07", "Automation Check"],
  ["2026-12-06T16:30:00.000Z", "2026-12-07", "Automation Check"],
  ["2026-12-06T15:30:00.000Z", "2026-12-06", "Old group"],
  ["2026-11-27T05:00:00.000Z", "2026-11-27", "Automation Check"],
], "newest first, days in Singapore, the 40-day-old run and the broken lines left out");
const [first, own, old, tenDays] = act.json.runs;
assert.deepEqual(first.rows, [
  { no: 22, problem: `${long.slice(0, 80).trimEnd()}…`, business: "EI", who: "Ezgi", row: 25, url: "https://docs.google.com/spreadsheets/d/1lLF/edit#gid=1328124966&range=B25:K25", updated: false },
  { no: 23, problem: "Takvim iki kez yaziyor", business: "ES", who: "Jordan", row: 26, url: "https://docs.google.com/spreadsheets/d/1lLF/edit#gid=1328124966&range=B26:K26", updated: false },
]);
assert.deepEqual(first.skips, [{ who: "Ezgi", reason: "a thank-you" }], "the skip line repeats the run's own skip: once");
assert.deepEqual([first.costUsd, first.cached, first.sheet], [0.041, false, SHEET_URL]);
assert.deepEqual([own.rows, own.skips, own.costUsd], [[], [{ who: "Alex", reason: "only Alex's own messages" }], 0], "only his own messages: a run of its own, free");
assert.deepEqual([old.rows[0].row, old.rows[0].url, old.sheet], [10, null, null], "a chat no longer watched has no link");
assert.equal(tenDays.cached, true);
assert.deepEqual(act.json.totals, {
  today: { costUsd: 0.041, runs: 2, rows: 2, updated: 0, tasks: 0, notes: 0 },
  week: { costUsd: 0.061, runs: 3, rows: 3, updated: 0, tasks: 0, notes: 0 },
  month: { costUsd: 0.161, runs: 4, rows: 4, updated: 0, tasks: 0, notes: 0 },
});
const todayOnly = await call("GET", "/api/whatsapp/activity?days=1&tz=Asia/Singapore", { now: NOW });
assert.equal(todayOnly.json.runs.length, 2);
assert.deepEqual(todayOnly.json.totals, act.json.totals, "the totals don't depend on how many days are listed");
const utc = await call("GET", "/api/whatsapp/activity?tz=UTC", { now: NOW });
assert.deepEqual([utc.json.totals.today.runs, utc.json.runs[1].day], [1, "2026-12-06"], "the day turns over in the reader's own zone");
assert.equal((await call("GET", "/api/whatsapp/activity?tz=Nowhere/Land", { now: NOW })).status, 200, "an unknown zone falls back to the server's");
assert.deepEqual(buildActivity([], [], [], { now: NOW, tz: "UTC" }).runs, []);
{
  // An issue that went on with a row already in the sheet: the run names that row, marked updated, and the totals
  // count it apart from the new rows.
  const a = buildActivity([
    { at: "2026-12-07T08:30:00.000Z", group: "Automation Check", ids: ["u1"], range: "Acme!B30:K30", costUsd: 0.01,
      items: [{ kind: "issue", no: 31, row: 30, problem: "Yeni" }, { kind: "issue", no: 12, row: 12, updated: true, problem: "Hâlâ" }] },
  ], [], [CHAT], { now: NOW, tz: "Asia/Singapore" });
  assert.deepEqual(a.runs[0]?.rows.map((r) => [r.no, r.row, r.updated, r.url]), [
    [31, 30, false, "https://docs.google.com/spreadsheets/d/1lLF/edit#gid=1328124966&range=B30:K30"],
    [12, 12, true, "https://docs.google.com/spreadsheets/d/1lLF/edit#gid=1328124966&range=B12:K12"],
  ]);
  assert.deepEqual(a.totals.today, { costUsd: 0.01, runs: 1, rows: 1, updated: 1, tasks: 0, notes: 0 });
}
{
  // What Claude can do: the week tasks added and notes written, per run and in the totals; a chat with its sheet off
  // (Mana's own numbers) files no rows and has no sheet link.
  const a = buildActivity([
    { at: "2026-12-07T08:30:00.000Z", group: "Automation Check", ids: ["t1"], range: "Acme!B30:K30", costUsd: 0.02,
      items: [{ kind: "issue", no: 31, row: 30, task: { id: 5, added: true, title: "Fix" }, note: { name: "a.md", added: true } }, { kind: "issue", no: 12, row: 12, updated: true, task: { id: 4 }, note: { name: "b.md" } }] },
    { at: "2026-12-07T09:30:00.000Z", group: "Automation Check", ids: ["n1"], range: "", sheet: false, costUsd: 0.01,
      items: [{ kind: "issue", no: 1, note: { name: "c.md", appended: true } }] },
  ], [], [CHAT], { now: NOW, tz: "Asia/Singapore" });
  const [noted, filed] = a.runs;
  assert.deepEqual([filed?.tasks, filed?.notes, filed?.rows.length], [1, 1, 2]);
  assert.deepEqual([noted?.tasks, noted?.notes, noted?.rows, noted?.sheet], [undefined, 1, [], null]);
  assert.deepEqual(a.totals.today, { costUsd: 0.03, runs: 2, rows: 1, updated: 1, tasks: 1, notes: 2 });
}
assert.equal((await call("POST", "/api/whatsapp/activity")).status, 405);

// ── GET /api/whatsapp/log: the log's last lines
writeFileSync(join(HOME, "watcher.log"), "one\ntwo\n\nthree\nfour\nfive\n");
assert.deepEqual((await call("GET", "/api/whatsapp/log?lines=2")).json.lines, ["four", "five"]);
assert.deepEqual((await call("GET", "/api/whatsapp/log")).json.lines, ["one", "two", "three", "four", "five"]);
assert.deepEqual((await call("GET", "/api/whatsapp/log", { logFile: join(HOME, "none.log") })).json.lines, []);
assert.equal(readTail(join(HOME, "watcher.log"), 10), "four\nfive\n", "a tail starts at a whole line");
assert.equal((await call("POST", "/api/whatsapp/log")).status, 405);

// ── POST /api/whatsapp/restart: launchctl on the Pro, nothing in dev mode
restarted = 0;
const devRestart = await call("POST", "/api/whatsapp/restart", { dev: true, headers: {}, restart });
assert.deepEqual([devRestart.status, devRestart.json.ok, devRestart.json.dev, restarted], [200, false, true, 0]);
const prodRestart = await call("POST", "/api/whatsapp/restart", { restart });
assert.deepEqual([prodRestart.status, prodRestart.json, restarted], [200, { ok: true }, 1]);
const failed = await call("POST", "/api/whatsapp/restart", { restart: async () => ({ ok: false, error: "Could not find service" }) });
assert.deepEqual([failed.status, failed.json], [500, { ok: false, error: "Could not find service" }]);
assert.equal((await call("GET", "/api/whatsapp/restart", { restart })).status, 405);
assert.equal((await call("POST", "/api/whatsapp/restart", { restart, headers: { ...SIGNED_IN, "sec-fetch-site": "cross-site" } })).status, 403);
assert.equal(restarted, 1);

// ── the pairing page
const page = await call("GET", "/api/whatsapp/pair");
assert.equal(page.status, 200);
assert.match(String(page.head["content-type"]), /^text\/html/);
assert.equal(page.head["cache-control"], "no-store");
assert.match(String(page.head["content-security-policy"]), /default-src 'none'/);
assert.equal(page.body, PAIR_PAGE);
const bytes = Buffer.byteLength(PAIR_PAGE);
assert.ok(bytes < 4096, `the page is ${bytes} bytes`);
assert.doesNotMatch(PAIR_PAGE, /https?:\/\//, "nothing external");
assert.doesNotMatch(PAIR_PAGE, /innerHTML/, "group names go in as text");
assert.match(PAIR_PAGE, /\[hidden\]\{display:none!important\}/, "img{display:block} would otherwise show the hidden QR as a broken image");

// Its script, in a sandbox with a fake DOM and a fake /status.
class El {
  hidden = false; src = ""; onerror: unknown = null; items: string[] = []; text = "";
  get textContent() { return this.text + this.items.join("|"); }
  set textContent(v: string) { this.text = v; this.items = []; }
  append(child: El) { this.items.push(child.textContent); }
}
const script = PAIR_PAGE.match(/<script>([\s\S]*)<\/script>/)?.[1] ?? "";
async function open(answer: () => Promise<unknown>) {
  const els: Record<string, El> = { s: new El(), q: Object.assign(new El(), { hidden: true }), h: Object.assign(new El(), { hidden: true }), g: new El() };
  let every = 0;
  vm.runInNewContext(script, {
    document: { getElementById: (id: string) => els[id], createElement: () => new El() },
    fetch: answer,
    setInterval: (_f: unknown, ms: number) => { every = ms; return 1; },
  });
  await new Promise((r) => setImmediate(r));
  return { ...els, every } as { s: El; q: El; h: El; g: El; every: number };
}
const answer = (status: number, obj: unknown) => async () => ({ ok: status < 400, status, json: async () => obj });

const qr = await open(answer(200, { state: "qr" }));
assert.equal(qr.every, 10_000, "it reads the status every 10 s");
assert.equal(qr.s.textContent, "Waiting for a scan.");
assert.match(qr.q.src, /^\/api\/whatsapp\/qr\.png\?t=\d+$/);
assert.equal(qr.q.hidden, false);
assert.equal(qr.h.hidden, false);
assert.match(PAIR_PAGE, /<p id="h" hidden>Scan from WhatsApp → Linked devices → Link a device<\/p>/);

const linked = await open(answer(200, { state: "linked", groups: [{ name: "Ops", seen: 12, open: 1, lastAt: 1765090000000, note: "x" }, "Family"] }));
assert.equal(linked.s.textContent, "Linked");
assert.deepEqual([linked.q.hidden, linked.h.hidden], [true, true]);
assert.deepEqual(linked.g.items, ["Ops: seen 12, open 1", "Family"], "counts, not timestamps");
const byName = await open(answer(200, { state: "linked", groups: { Ops: 3, Sales: { seen: 5 } } }));
assert.deepEqual(byName.g.items, ["Ops: count 3", "Sales: seen 5"]);

assert.equal((await open(answer(503, { error: "watcher not running" }))).s.textContent, "Watcher not running.");
assert.equal((await open(async () => { throw new TypeError("Failed to fetch"); })).s.textContent, "Failed to fetch.");
assert.equal((await open(answer(200, { state: "loading" }))).s.textContent, "WhatsApp Web is loading.");
assert.equal((await open(answer(200, { state: "unknown" }))).s.textContent, "WhatsApp Web: unknown");

console.log(`WhatsApp: the signed-in owner gate; the watcher through loopback (aliases, the generic proxy with its body, login and secret, Telegram approve links, 503/504 when it is down or stuck); groups.json checked and written atomically with a .bak; the default Claude in claude.json under a chat's own; activity merged with cost totals; the log; restart; and the ${bytes}-byte pairing page.`);

// Mana's own account: the owner's routes over its folder, the port after the owner's, and a job and log of its own.
{
  const { manaHome, manaRequest } = await import("./whatsapp");
  const o = { home: "/x/whatsapp", port: 8846, dev: false };
  assert.equal(manaRequest(new URL("http://x/api/whatsapp/status"), o), null);
  const m = manaRequest(new URL("http://x/api/whatsapp-mana/w/messages?chat=A%20B"), o)!;
  assert.equal(m.url.pathname + m.url.search, "/api/whatsapp/w/messages?chat=A%20B");
  assert.deepEqual([m.home, m.ownerHome, m.port, m.label], ["/x/whatsapp-mana", "/x/whatsapp", 8847, "ai.mana.whatsapp-mana"]);
  assert.match(m.logFile, /mana-whatsapp-mana\.log$/);
  assert.equal(manaRequest(new URL("http://x/api/whatsapp-mana/log"), { ...o, dev: true })!.logFile, "/x/whatsapp-mana/watcher.log");

  // The page hears of the switch only once the account's folder is there; its chats are its own, the secret the owner's.
  const base = mkdtempSync(join(tmpdir(), "wa-accounts-"));
  const home = join(base, "whatsapp");
  mkdirSync(home);
  writeFileSync(join(home, "groups.json"), JSON.stringify({ groups: [{ name: "Ops", sheetEnabled: false }] }));
  writeFileSync(join(home, "env"), `WA_COCKPIT_SECRET=${"s".repeat(32)}\n`);
  let sent: Record<string, string> = {};
  let port = "";
  const watcher = (async (u: string, init: { headers: Record<string, string> }) => { port = new URL(u).port; sent = init.headers; return jsonReply(200, { ok: true }); }) as unknown as typeof fetch;
  const ask = async (method: string, path: string) => {
    let json: any;
    const url = new URL(`http://x${path}`);
    const mana = manaRequest(url, { home, port: 8846, dev: false });
    const { url: as, ...account } = mana ?? { url, home, port: 8846 };
    const res = { setHeader() {}, writeHead() {}, end(b?: unknown) { if (typeof b === "string") json = b; } };
    await routeWhatsapp(Object.assign(Readable.from([]), { method, headers: SIGNED_IN }) as never, res as never, as, {
      role: "owner", login: "alex@example.com", dev: false, owner: "Alex", fetch: watcher, env: {}, sendJson: (_r, _c, obj) => { json = obj; }, ...account,
    });
    return json;
  };
  assert.equal((await ask("GET", "/api/whatsapp/groups")).accounts, null);
  mkdirSync(manaHome(home));
  writeFileSync(join(manaHome(home), "groups.json"), JSON.stringify({ groups: [{ name: "Portal", sheetEnabled: false }] }));
  const owner = await ask("GET", "/api/whatsapp/groups");
  assert.deepEqual([owner.accounts, owner.groups[0].name], [{ owner: "Alex" }, "Ops"]);
  assert.equal((await ask("GET", "/api/whatsapp-mana/groups")).groups[0].name, "Portal");
  const pair = await ask("GET", "/api/whatsapp-mana/pair") as string;
  assert.ok(pair.includes("Mana's own WhatsApp") && pair.includes("/api/whatsapp-mana/qr.png") && !pair.includes("/api/whatsapp/"), "its pairing page shows its own code");
  await ask("POST", "/api/whatsapp-mana/w/send");
  assert.deepEqual([port, sent["x-mana-secret"], sent["x-mana-user"]], ["8847", "s".repeat(32), "alex@example.com"]);
  rmSync(base, { recursive: true, force: true });
}
