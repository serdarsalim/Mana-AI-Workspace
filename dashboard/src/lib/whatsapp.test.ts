// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
  MAX_CHATS, MAX_INSTRUCTIONS, WA_EFFORTS, WA_RETIRED, buildActivity, chatProblems, chatType, cleanChat, cleanJid, cleanPhone, dayKey, doesLines, doesText, foldChat, foldEntry,
  logOf, phoneOf, readChatSheets, repliesOfAccess, sendToList, sheetIdOf, sheetLink, takesEffort, validateChats, waTitle, writtenRange,
  type ChatDoes, type WatchedChat,
} from "./whatsapp-model";
import { AiProviderOffError } from "./ai";
import type { Understood } from "./whatsapp-understand";
import { CLAUDE_MODELS, COMPANION_EFFORTS, modelName, normalizeModelId } from "./models";

const SIGNED_IN = { "tailscale-user-login": "alex@example.com" };
const FRIEND = { "tailscale-user-login": "friend@example.com" };
const HOME = mkdtempSync(join(tmpdir(), "wa-cockpit-"));
process.on("exit", () => rmSync(HOME, { recursive: true, force: true }));
process.env.MANA_DIRECTORY_ALIASES = join(HOME, "aliases.json"); // no such file: what the owner calls his projects doesn't decide a test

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
  understand?: (o: { chat: string; instructions: string; claude: { model: string; effort: string } }) => Promise<Understood>; mana?: boolean; watcher?: boolean; home?: string; ownerHome?: string;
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
    home: o.home ?? HOME, ownerHome: o.ownerHome, mana: o.mana, watcher: o.watcher, understand: o.understand ?? (async () => { throw new Error("no Claude in this test"); }),
    apps: () => [{ id: 1, name: "Quote portal", status: "active", path: null, repo: null }, { id: 2, name: "Harbor (booking app)", status: "active", path: null, repo: null }],
    logFile: o.logFile ?? join(HOME, "watcher.log"), restart: o.restart, now: o.now ? () => o.now! : undefined, env: o.env ?? {},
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
  ["GET", "/api/whatsapp/claude"], ["PATCH", "/api/whatsapp/claude"], ["PATCH", "/api/whatsapp/chat"], ["GET", "/api/whatsapp/w/sheets?account=owner&chat=Ops"],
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
// A chat's sheets are named by their links: that read carries the secret too, as saying whether a sheet belongs there does.
asked = [];
const sheetWatcher = watcher(() => jsonReply(200, { chat: "Ops", sheets: [], maybe: [], changes: [] }));
await call("GET", "/api/whatsapp/w/sheets?account=mana&chat=Ops", { fetch: sheetWatcher });
await call("POST", "/api/whatsapp/w/sheets/decide", { fetch: sheetWatcher, body: JSON.stringify({ account: "owner", chat: "Ops", id: "s1", use: false }) });
assert.deepEqual(asked.map((a) => [a.method, a.url, a.headers["x-mana-secret"]]), [
  ["GET", "http://127.0.0.1:8846/sheets?account=mana&chat=Ops", "s3cret value"], ["POST", "http://127.0.0.1:8846/sheets/decide", "s3cret value"],
]);
// Where an issue can go names his projects: the watcher gives that list only to the signed-in owner, so it carries both.
asked = [];
await call("GET", "/api/whatsapp/w/places", { fetch: watcher(() => jsonReply(200, { projects: [], sheets: [] })) });
assert.deepEqual(asked[0], { url: "http://127.0.0.1:8846/places", method: "GET", body: "", headers: { "x-mana-user": "alex@example.com", "x-mana-secret": "s3cret value" } });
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


// ── the rules for a watched chat (lib/whatsapp-model.ts)
const SHEET_URL = "https://docs.google.com/spreadsheets/d/1lLF/edit?gid=1328#gid=1328";
const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);
const does = (context: string, more: Partial<ChatDoes> = {}): ChatDoes => ({ of: hashOf(context), file: "auto", tasks: "auto", briefs: "auto", notes: [], ...more });
const WORDS = "Acme books consultants.\n\nMaya runs the office.";
const CHAT: WatchedChat = { name: "Automation Check", project: "Quote portal", replies: "off", voice: "me", context: WORDS };
// An older entry: a switch for each habit, and its sheet in a json block in its words.
const BLOCK = "```json\n" + JSON.stringify({ sheet: { url: SHEET_URL, tab: "Acme", rules: ["Dana's requests go first."] } }, null, 2) + "\n```";
const LEGACY = {
  name: "Automation Check", project: "Quote portal", timeZone: "Asia/Singapore", context: `${WORDS}\n\n${BLOCK}`, businesses: { AC: "Acme" }, sheetEnabled: true, tasksEnabled: true, notesEnabled: false,
  draftAnswers: true, transcribe: { enabled: true, transcript: true, summary: true, postBack: "auto", content: "transcript" }, model: "claude-sonnet-5-6", effort: "high",
};
const FOLDED = { name: "Automation Check", project: "Quote portal", timeZone: "Asia/Singapore", context: `${WORDS}\n\nBusiness codes: AC = Acme\n\nDana's requests go first.`, replies: "suggest", voice: "everyone" };
{
  // The watcher folds an entry with its own code (tools/whatsapp/lib/chat-entry.mjs): both read every one of these cases.
  const cases = JSON.parse(readFileSync(new URL("../../../tools/whatsapp/test/fold-cases.json", import.meta.url), "utf8")) as Array<{ name: string; old: unknown; new: unknown; sheet: unknown }>;
  assert.ok(cases.length > 20, "the shared cases are there");
  for (const c of cases) {
    const given = JSON.stringify(c.old);
    const got = foldEntry(c.old);
    assert.deepEqual(got, { entry: c.new, sheet: c.sheet }, c.name);
    assert.deepEqual(foldEntry(got.entry).entry, c.new, `${c.name}: folded twice is folded once`);
    assert.equal(JSON.stringify(c.old), given, `${c.name}: the entry it was given is left as it was`);
  }
}
assert.deepEqual(foldChat(LEGACY), FOLDED);
assert.deepEqual(foldEntry(LEGACY).sheet, { url: SHEET_URL, gid: "1328" });
assert.deepEqual(chatProblems(CHAT), []);
assert.deepEqual(chatProblems(LEGACY), [], "an older entry reads until it's saved");
assert.deepEqual(chatProblems({ name: "Ops" }), [], "a name is all a chat needs");
assert.deepEqual(chatProblems({ ...CHAT, replies: "loud", voice: "all", paused: "yes", timeZone: "Mars/Olympus", project: 7 }), [
  "project must be text", "timeZone is not a time zone: Mars/Olympus", "replies must be off, suggest, live", "voice must be me or everyone", "paused must be true or false",
]);
assert.deepEqual(chatProblems({ ...CHAT, context: "x".repeat(MAX_INSTRUCTIONS + 1) }), [`the instructions are longer than ${MAX_INSTRUCTIONS} characters`]);
assert.deepEqual(chatProblems("Ops"), ["not an object"]);
// A save keeps what it doesn't know and a does that reads, drops empty text and a does that doesn't, and writes today's shape.
assert.deepEqual(cleanChat({ ...CHAT, project: "  ", later: { a: 1 }, does: does(WORDS, { notes: ["Answers in Turkish"] }) }), { name: "Automation Check", replies: "off", voice: "me", context: WORDS, later: { a: 1 }, does: does(WORDS, { notes: ["Answers in Turkish"] }) });
for (const broken of [3, {}, { ...does(WORDS), file: "maybe" }, { ...does(WORDS), notes: "x" }, { ...does(WORDS), of: 1 }]) assert.equal("does" in (cleanChat({ ...CHAT, does: broken }) as object), false, JSON.stringify(broken));
assert.deepEqual(validateChats([LEGACY]).chats, [FOLDED]);

// Mana's own account keeps Replies as the chat's access.
assert.deepEqual(["open", "ignored", undefined, "held", "owner"].map(repliesOfAccess), ["live", "off", "suggest", "suggest", "live"]);

// A chat's sheets, as the watcher tells them: only what reads, and a link only to Google.
const SHEETS = readChatSheets({
  chat: "Automation Check",
  sheets: [
    { id: "1lLF", name: "Quote portal backlog", url: SHEET_URL, gid: 1328, job: "log", canEdit: true, how: "project", why: "It's named like the project." },
    { id: "2abc", name: "Price list 2027", url: "javascript:alert(1)", gid: null, job: "reference", canEdit: false, how: "linked", why: "Dana linked it." },
    { id: "bad id", name: "x" }, { id: "3", name: "" }, "nope",
  ],
  maybe: [{ id: "4def", name: "Holiday plan", why: "Ben is in it." }, { name: "no id" }],
  changes: [{ at: 5, op: "change", tab: "Acme", no: 7, by: "Dana", changed: [{ column: "Status", from: "Open", to: "Done" }] }, { op: "add" }],
});
assert.deepEqual(SHEETS.sheets.map((x) => [x.id, x.url, x.gid, x.job, x.canEdit]), [
  ["1lLF", SHEET_URL, "1328", "log", true], ["2abc", "https://docs.google.com/spreadsheets/d/2abc/edit", null, "reference", false],
]);
assert.deepEqual([SHEETS.maybe.length, SHEETS.changes.length, SHEETS.changes[0]?.changed[0]?.to], [1, 1, "Done"]);
assert.deepEqual(readChatSheets(null), { chat: "", sheets: [], maybe: [], changes: [] });
assert.deepEqual([sheetIdOf(SHEET_URL), sheetIdOf("https://example.com/d/1"), sheetIdOf(3)], ["1lLF", null, null]);
assert.equal(sheetLink(logOf(SHEETS)!, 25), "https://docs.google.com/spreadsheets/d/1lLF/edit#gid=1328&range=25:25");
assert.equal(sheetLink(logOf(SHEETS)!), "https://docs.google.com/spreadsheets/d/1lLF/edit#gid=1328");
assert.equal(sheetLink(SHEETS.sheets[1]!, 25), "https://docs.google.com/spreadsheets/d/2abc/edit", "no tab known: the sheet, not a guess at the tab");

// What Mana does in a chat, in lines.
{
  const lines = (chat: Partial<WatchedChat>, o: { sheets?: typeof SHEETS | null; app?: string | null; mana?: boolean } = {}) => doesLines({ chat, sheets: o.sheets ?? null, app: o.app ?? null, mana: o.mana }).map(doesText);
  const TASKS = "Adds a task to your week when something needs you";
  const FILES = "Files what's reported here in that project's sheet, and looks into it for you";
  const ANY = "Sends real pieces of work to the project they're about as a brief";
  const BRIEFS = "Sends real pieces of work to Quote portal as a brief";
  assert.deepEqual(lines({}), [FILES, TASKS, ANY], "no sheet, no project, no instructions: the project is the message's");
  assert.deepEqual(lines({ context: WORDS }), [FILES, TASKS, ANY]);
  assert.deepEqual(lines({ project: "Quote portal" }, { app: "Quote portal" }), [FILES, TASKS, BRIEFS]);
  assert.deepEqual(lines({}, { sheets: SHEETS }), ["Files problems and requests in Quote portal backlog", "Looks things up in Price list 2027", TASKS, ANY]);
  assert.deepEqual(lines({ context: WORDS, does: does(WORDS, { file: "off", tasks: "off", notes: ["Answers in Turkish"] }) }, { sheets: SHEETS, app: "Quote portal" }),
    ["Looks things up in Quote portal backlog", "Looks things up in Price list 2027", BRIEFS, "Answers in Turkish"], "a sheet it doesn't file into is still looked up");
  assert.deepEqual(lines({ does: does("", { tasks: "off" }) }), [FILES, TASKS, ANY], "without instructions nothing was read from them");
  assert.deepEqual(lines({ context: WORDS }, { sheets: SHEETS, mana: true }), ["Looks things up in Quote portal backlog", "Looks things up in Price list 2027", TASKS], "Mana's own account files nothing by itself");
}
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
  const A = { name: "Ahmet SG", title: "Ahmet", jid: "6591234567@c.us" };
  const B = { name: "Ahmet TR", title: "Ahmet", jid: "905321234567@c.us" };
  assert.deepEqual(validateChats([A, B]).problems, []);
  assert.deepEqual(validateChats([A, { ...B, jid: undefined }]).problems[0]?.problems, ["has the same WhatsApp title as Ahmet SG; pick each in Add chat so Mana can tell them apart"]);
  assert.deepEqual(validateChats([A, { ...B, jid: " 6591234567@s.whatsapp.net " }]).problems[0]?.problems, ["is the same WhatsApp chat as Ahmet SG"]);
  const v = validateChats([{ name: "Ahmet", title: "Ahmet", jid: "6591234567@S.WHATSAPP.NET", phone: "+65 9123 4567" }]);
  assert.deepEqual(v.chats, [{ name: "Ahmet", jid: "6591234567@c.us", phone: "+6591234567", replies: "off", voice: "me", context: "" }], "a title that is the name is dropped; id and number tidied");
}
{
  const s = sendToList(["Ops", { name: " Ahmet ", jid: "6591234567@c.us", phone: "+65 9123 4567" }, { name: "Ops" }, { name: "Twin", jid: "6591234567@c.us" }, { name: "Bad", jid: "x" }, 7]);
  assert.deepEqual(s.chats, [{ name: "Ops" }, { name: "Ahmet", jid: "6591234567@c.us", phone: "+6591234567" }]);
  assert.deepEqual(s.problems, ["Twin is the same WhatsApp chat as Ahmet", "Bad: jid is not a WhatsApp id: x", "7 is not a chat name"]);
  assert.deepEqual(sendToList("Ops").problems, ["sendTo must be a list"]);
}
{
  const v = validateChats([{ ...CHAT, name: " Automation Check " }, { ...CHAT }, { ...CHAT, name: "" }]);
  assert.deepEqual(v.problems, [{ index: 1, name: "Automation Check", problems: ["listed twice"] }, { index: 2, name: "", problems: ["name is missing"] }]);
  assert.deepEqual(v.chats, [CHAT], "trimmed");
  assert.equal(validateChats("x").problems[0]?.problems[0], "groups must be a list");
  // Mana's own account: whether it talks in a chat, kept on a save.
  const NEW = { replies: "off", voice: "me", context: "" } as const;
  assert.deepEqual(validateChats([{ name: "Maya", access: "open" }]).chats, [{ name: "Maya", access: "open", ...NEW }]);
  assert.deepEqual(chatProblems({ name: "Maya", access: "owner" }), ["access must be open or ignored"]);
  // And the owner's own chat there: a contact with a number, in the watcher's words (own-chat.test.mjs), kept on a save.
  const mine = { name: "Alex Ireland", phone: "+447700900123", owner: true, ...NEW };
  assert.deepEqual(validateChats([mine]), { chats: [mine], problems: [] });
  assert.deepEqual(chatProblems({ ...mine, owner: false }), ["owner must be true or left out"]);
  for (const who of [{ phone: undefined }, { phone: undefined, jid: "120363041234567890@g.us" }, { phone: undefined, jid: "201234567890123@lid" }]) {
    assert.deepEqual(chatProblems({ ...mine, ...who }), ["owner needs a contact chat with a number"]);
  }
  assert.equal(validateChats(Array.from({ length: MAX_CHATS + 1 }, () => CHAT)).problems[0]?.problems[0], `at most ${MAX_CHATS} chats`);
}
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

const NUMBER: WatchedChat = { ...CHAT, name: "+65 9466 5648", replies: "live", voice: "everyone", does: does(WORDS, { tasks: "off" }) };
const put = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [{ ...CHAT, later: { enabled: false } }, NUMBER], version: g1.json.version }) });
assert.equal(put.status, 200, JSON.stringify(put.json));
assert.notEqual(put.json.version, g1.json.version);
const written = JSON.parse(readFileSync(join(HOME, "groups.json"), "utf8"));
assert.equal(written.note, "kept", "the file's other keys stay");
assert.deepEqual(written.groups, [{ ...CHAT, later: { enabled: false } }, NUMBER], "keys the panel doesn't know stay too");
assert.equal(readFileSync(join(HOME, "groups.json.bak"), "utf8"), HAND, "the old file is kept");
assert.equal((await call("GET", "/api/whatsapp/groups")).json.version, put.json.version);
// Saved over a version that's gone: refused, nothing written.
const before = readFileSync(join(HOME, "groups.json"), "utf8");
const stale = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [CHAT], version: g1.json.version }) });
assert.equal(stale.status, 409);
assert.equal(stale.json.version, put.json.version);
const bad = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups: [CHAT, { ...CHAT }, { ...NUMBER, timeZone: "Mars/Olympus" }] }) });
assert.equal(bad.status, 400);
assert.equal(bad.json.error, "Automation Check: listed twice | +65 9466 5648: timeZone is not a time zone: Mars/Olympus");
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
  // An older file: the page reads it in today's shape, and its next save writes it so. The sheet it had settled stays on
  // the entry as its link until the watcher has it in sheets.json.
  const kept = readFileSync(join(HOME, "groups.json"), "utf8");
  const OLD = `${JSON.stringify({ groups: [LEGACY, { ...LEGACY, name: "Ops", sheetEnabled: false }] }, null, 2)}\n`;
  writeFileSync(join(HOME, "groups.json"), OLD);
  const read = await call("GET", "/api/whatsapp/groups");
  const OPS = { ...FOLDED, name: "Ops" };
  assert.deepEqual(read.json.groups, [FOLDED, OPS]);
  assert.deepEqual(read.json.apps, { "Quote portal": "Quote portal" }, "each project's name in the directory");
  assert.equal("shared" in read.json, false, "only Mana's own account says which groups are the owner's too");
  assert.equal(readFileSync(join(HOME, "groups.json"), "utf8"), OLD, "a read writes nothing");
  const onDisk = () => JSON.parse(readFileSync(join(HOME, "groups.json"), "utf8")).groups as unknown[];
  const save = async (groups: unknown[], version: string) => {
    const r = await call("PUT", "/api/whatsapp/groups", { body: JSON.stringify({ groups, version }) });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r;
  };
  const saved = await save(read.json.groups, read.json.version);
  assert.deepEqual(onDisk(), [{ ...FOLDED, sheetUrl: SHEET_URL }, OPS], "the save writes it folded, a sheet that was switched off left out");
  assert.deepEqual(saved.json.groups, [FOLDED, OPS], "the page never sees the link");
  // A page from before this one still sends the old shape: it is folded the same way.
  const resent = await save([LEGACY, OPS], saved.json.version);
  assert.deepEqual(onDisk(), [{ ...FOLDED, sheetUrl: SHEET_URL }, OPS]);
  writeFileSync(join(HOME, "sheets.json"), JSON.stringify({ version: 1, sheets: { "1lLF": { chats: [{ chat: "Automation Check", gid: "1328" }] } } }));
  const settled = await save(resent.json.groups, resent.json.version);
  assert.deepEqual(onDisk(), [FOLDED, OPS], "settled: today's shape and nothing more");
  writeFileSync(join(HOME, "groups.json"), OLD);
  writeFileSync(join(HOME, "sheets.json"), JSON.stringify({ version: 1, sheets: { "1lLF": { chats: [], no: ["Automation Check"] } } }));
  await save(settled.json.groups, (await call("GET", "/api/whatsapp/groups")).json.version);
  assert.deepEqual(onDisk(), [FOLDED, OPS], "a sheet he took away doesn't come back");
  rmSync(join(HOME, "sheets.json"));

  // What Mana understood counts only for the words it was read from.
  const READ = { ...CHAT, does: does(WORDS, { file: "off" }) };
  writeFileSync(join(HOME, "groups.json"), JSON.stringify({ groups: [READ, { ...READ, name: "Ops", context: "Other words." }] }));
  const known = await call("GET", "/api/whatsapp/groups");
  assert.deepEqual(known.json.groups, [READ, { ...CHAT, name: "Ops", context: "Other words." }]);
  await save([{ ...READ, context: "New words." }, known.json.groups[1]], known.json.version);
  assert.equal("does" in (onDisk()[0] as object), false, "new words: read again");
  writeFileSync(join(HOME, "groups.json"), kept);
}

// ── PATCH /api/whatsapp/chat: one chat's instructions, replies and voice
{
  const kept = readFileSync(join(HOME, "groups.json"), "utf8");
  const LATER = { name: "Ops", later: 1, draftAnswers: true };
  const reset = (...groups: unknown[]) => writeFileSync(join(HOME, "groups.json"), JSON.stringify({ note: "kept", groups }));
  const disk = () => JSON.parse(readFileSync(join(HOME, "groups.json"), "utf8")) as { note: string; groups: WatchedChat[] };
  const patch = (body: unknown, o: CallOptions = {}) => call("PATCH", "/api/whatsapp/chat", { ...o, body: JSON.stringify(body) });
  const version = async () => (await call("GET", "/api/whatsapp/groups")).json.version as string;
  reset(CHAT, LATER);

  // The three, on their own; the other chat's entry isn't touched, whatever its shape. No Claude for a choice.
  const v0 = await version();
  const live = await patch({ chat: "automation check", replies: "live", voice: "everyone" });
  assert.deepEqual([live.status, live.json.chat, live.json.account, live.json.replies, live.json.voice, live.json.read, live.json.was], [200, "Automation Check", "owner", "live", "everyone", undefined, v0]);
  assert.equal(live.json.version, await version());
  assert.deepEqual(disk(), { note: "kept", groups: [{ ...CHAT, replies: "live", voice: "everyone" }, LATER] });
  assert.deepEqual(live.json.lines, ["Files what's reported here in that project's sheet, and looks into it for you", "Adds a task to your week when something needs you", "Sends real pieces of work to Quote portal as a brief"]);

  // Instructions are saved, then read by the account's Claude; what it says of replies and voice only comes back.
  let seen: unknown;
  const NEW = "Only look things up here.\nPost voice notes back.";
  const reads = async (o: unknown): Promise<Understood> => { seen = o; assert.equal(disk().groups[0]?.context, NEW, "saved before it's read"); return { does: { file: "off", tasks: "off", briefs: "auto", notes: ["Checks the price list first"] }, asks: ["voice"] }; };
  const v1 = await version();
  const told = await patch({ chat: "Automation Check", instructions: `  ${NEW}\n` }, { understand: reads });
  assert.deepEqual(seen, { chat: "Automation Check", instructions: NEW, claude: { model: "claude-opus-5-6", effort: "normal" } });
  assert.deepEqual([told.json.read, told.json.asks, told.json.voice, told.json.was, told.json.version], ["ok", ["voice"], "everyone", v1, await version()]);
  assert.deepEqual(told.json.does, does(NEW, { file: "off", tasks: "off", notes: ["Checks the price list first"] }));
  assert.deepEqual(told.json.lines, ["Sends real pieces of work to Quote portal as a brief", "Checks the price list first"]);
  assert.deepEqual(disk().groups[0], { ...CHAT, replies: "live", voice: "everyone", context: NEW, does: told.json.does });

  // It can't be read: the words are saved, and why comes back. Off is its own answer: trying again won't help.
  const failed = await patch({ chat: "Automation Check", instructions: "Newer words." }, { understand: async () => { throw new Error("claude took longer than 40s and was stopped"); } });
  assert.deepEqual([failed.status, failed.json.read, failed.json.problem, failed.json.does], [200, "failed", "claude took longer than 40s and was stopped", null]);
  assert.deepEqual([disk().groups[0]?.context, disk().groups[0]?.does], ["Newer words.", undefined]);
  const off = await patch({ chat: "Automation Check", instructions: "Newer words." }, { understand: async () => { throw new AiProviderOffError("Claude is off here."); } });
  assert.deepEqual([off.json.read, off.json.problem], ["off", "Claude is off here."]);
  // No words need no Claude (the stand-in throws).
  const empty = await patch({ chat: "Automation Check", instructions: "  " });
  assert.deepEqual([empty.json.read, empty.json.instructions, disk().groups[0]?.context], [undefined, "", ""]);

  // The page saves the words itself and only has them read: nothing it sends can bring old words back.
  const v2 = await version();
  const reread = await patch({ chat: "Automation Check", read: true });
  assert.deepEqual([reread.status, reread.json.read, reread.json.was, await version()], [200, undefined, v2, v2], "no words, nothing to read and nothing written");
  reset({ ...CHAT, context: "Words on the page." }, LATER);
  const again = await patch({ chat: "Automation Check", read: true }, { understand: async (o: unknown) => { seen = o; return { does: { file: "auto", tasks: "off", briefs: "auto", notes: [] }, asks: [] }; } });
  assert.deepEqual([(seen as { instructions: string }).instructions, again.json.read, disk().groups[0]?.context, disk().groups[0]?.does?.tasks], ["Words on the page.", "ok", "Words on the page.", "off"]);

  // Changed while Claude read: the newer words win, nothing understood of the old ones is kept, and the page is told the
  // file moved under it.
  const raced = await patch({ chat: "Automation Check", instructions: "First words." }, { understand: async () => { reset({ ...CHAT, context: "Second words." }, LATER); return { does: { file: "off", tasks: "off", briefs: "off", notes: [] }, asks: [] }; } });
  assert.deepEqual([raced.json.instructions, raced.json.does, raced.json.was, disk().groups[0]], ["Second words.", null, null, { ...CHAT, context: "Second words." }]);

  // From Mana's own tools in the owner's chat with it: the cockpit token, no login. Nothing else opens to them, and the
  // lines name the chat's sheets.
  const withSheets = watcher((path) => (path === "/sheets" ? jsonReply(200, { chat: "Automation Check", sheets: [{ id: "1lLF", name: "Quote portal backlog", gid: "1328", job: "log", canEdit: true }] }) : jsonReply(404, {})));
  const byMana = await patch({ chat: "Automation Check", replies: "suggest" }, { mana: true, headers: {}, fetch: withSheets });
  assert.deepEqual([byMana.status, byMana.json.lines[0]], [200, "Files problems and requests in Quote portal backlog"]);
  assert.equal((await patch({ chat: "Automation Check", replies: "live" }, { mana: true, headers: {}, role: "member" })).status, 403);
  assert.equal((await call("GET", "/api/whatsapp/groups", { mana: true, headers: {} })).status, 403);

  // One more line for the instructions, from Mana's tools or the watcher, which may do nothing else. Said twice, it's there once.
  reset({ ...CHAT, context: "Dana decides." }, LATER);
  const read = async (): Promise<Understood> => ({ does: { file: "auto", tasks: "auto", briefs: "auto", notes: ["Answers in German"] }, asks: [] });
  for (const who of [{ mana: true }, { watcher: true }]) {
    const more = await patch({ chat: "Automation Check", add: " answer in  German\n" }, { ...who, headers: {}, understand: read });
    assert.deepEqual([more.status, more.json.instructions, more.json.read, disk().groups[0]?.context], [200, "Dana decides.\nanswer in German", "ok", "Dana decides.\nanswer in German"], JSON.stringify(more.json));
  }
  for (const body of [{ replies: "live" }, { instructions: "x" }, { add: "x", replies: "live" }, { read: true }]) assert.equal((await patch({ chat: "Automation Check", ...body }, { watcher: true, headers: {} })).status, 403, JSON.stringify(body));
  assert.equal((await patch({ chat: "Automation Check", add: "x" }, { headers: {} })).status, 403);
  for (const add of ["", 3, "x".repeat(2001)]) assert.equal((await patch({ chat: "Automation Check", add })).status, 400);
  assert.equal((await patch({ chat: "Automation Check", add: "x", instructions: "y" })).status, 400);

  // Refused, and nothing written.
  const text = readFileSync(join(HOME, "groups.json"), "utf8");
  for (const [body, status, error] of [
    [{ replies: "live" }, 404, "say which chat"], [{ chat: "Nobody", replies: "live" }, 404, "no watched chat is called Nobody"],
    [{ chat: "Ops" }, 400, "send instructions, replies or voice"], [{ chat: "Ops", replies: "loud" }, 400, "replies must be off, suggest, live"],
    [{ chat: "Ops", voice: true }, 400, "voice must be me or everyone"], [{ chat: "Ops", instructions: 3 }, 400, `instructions must be text of at most ${MAX_INSTRUCTIONS} characters`],
    [{ chat: "Ops", replies: "live", paused: true }, 400, "a chat has instructions, replies and voice to set here, not paused"], [["Ops"], 400, "send the change as JSON"],
  ] as const) {
    const r = await patch(body);
    assert.deepEqual([r.status, r.json.error], [status, error], JSON.stringify(body));
  }
  assert.equal((await patch({ chat: "Ops", replies: "live" }, { headers: { ...SIGNED_IN, "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await call("POST", "/api/whatsapp/chat", { body: "{}" })).status, 405);
  assert.equal(readFileSync(join(HOME, "groups.json"), "utf8"), text);

  // Mana's own account. A group both are in has one set of instructions, the owner's, and Replies is whether Mana's
  // account talks there: its watcher writes that down, and the owner's entry keeps the same word.
  const base = mkdtempSync(join(tmpdir(), "wa-shared-"));
  const [home, hers] = [join(base, "whatsapp"), join(base, "whatsapp-mana")];
  mkdirSync(home);
  mkdirSync(hers);
  writeFileSync(join(home, "env"), "WA_COCKPIT_SECRET=s3cret\n");
  const at = (dir: string) => JSON.parse(readFileSync(join(dir, "groups.json"), "utf8")).groups as WatchedChat[];
  writeFileSync(join(home, "groups.json"), JSON.stringify({ groups: [{ ...CHAT, title: "Portal \u{1F3D7}\ufe0f team" }, { ...CHAT, name: "Maya", phone: "+447700900123" }] }));
  writeFileSync(join(hers, "groups.json"), JSON.stringify({ groups: [{ name: "Portal \u{1F3D7} team" }, { name: "Dana", phone: "+447700900124", access: "ignored" }, { name: "Maya", phone: "+447700900123" }] }));
  const manaSide = { home: hers, ownerHome: home, port: 8847 };
  assert.deepEqual((await call("GET", "/api/whatsapp/groups", manaSide)).json.shared, { "Portal \u{1F3D7} team": "Automation Check" }, "by the group's title, never two chats with one person");
  const gate = watcher((path) => (path === "/access" ? jsonReply(200, { ok: true, gate: { access: "open" } }) : jsonReply(404, {})));
  asked = [];
  const fromHis = await patch({ chat: "Automation Check", replies: "live" }, { home, fetch: gate });
  assert.deepEqual([fromHis.status, fromHis.json.account, fromHis.json.replies, at(home)[0]?.replies], [200, "owner", "live", "live"]);
  assert.deepEqual(asked.map((a) => [a.url, a.body, a.headers["x-mana-secret"], a.headers["x-mana-user"]]), [["http://127.0.0.1:8847/access", JSON.stringify({ chat: "Portal \u{1F3D7} team", decision: "open" }), "s3cret", "alex@example.com"]]);
  asked = [];
  const fromHers = await patch({ chat: "Portal \u{1F3D7} team", replies: "off", instructions: "Be brief." }, { ...manaSide, fetch: gate, understand: async () => ({ does: { file: "auto", tasks: "auto", briefs: "auto", notes: [] }, asks: [] }) });
  assert.deepEqual([fromHers.json.chat, fromHers.json.account, at(home)[0]?.replies, at(home)[0]?.context, at(hers)[0]], ["Automation Check", "owner", "off", "Be brief.", { name: "Portal \u{1F3D7} team" }]);
  assert.deepEqual([JSON.parse(asked[0]!.body).decision, new URL(asked[0]!.url).port], ["ignore", "8847"]);
  // Only on Mana's account, asked from his side too.
  asked = [];
  const dana = await patch({ chat: "Dana", replies: "suggest", instructions: "A supplier." }, { home, fetch: gate });
  assert.deepEqual([dana.json.account, dana.json.replies, "voice" in dana.json, at(hers)[1]?.context, JSON.parse(asked[0]!.body).decision], ["mana", "suggest", false, "A supplier.", "hold"]);
  assert.deepEqual([(await patch({ chat: "Dana", voice: "everyone" }, { home, fetch: gate })).json.error], ["voice notes are only written out in the owner's own chats"]);
  // Its watcher is down: nothing changes on either side.
  const was = readFileSync(join(home, "groups.json"), "utf8");
  const dark = await patch({ chat: "Automation Check", replies: "live", instructions: "x" }, { home, fetch: down });
  assert.deepEqual([dark.status, dark.json.error], [502, "Couldn't change whether Mana's own account replies there: the watcher isn't running. Nothing was changed."]);
  assert.equal(readFileSync(join(home, "groups.json"), "utf8"), was);
  rmSync(base, { recursive: true, force: true });
  writeFileSync(join(HOME, "groups.json"), kept);
}

// ── which Claude: the default for every chat (claude.json, GET and PATCH /api/whatsapp/claude), else WA_MODEL from the
// watcher's env file at normal effort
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

  // Saved from Account settings › WhatsApp: over WA_MODEL; each of the two on its own.
  const NOW = Date.parse("2026-12-09T10:00:00Z");
  const fable = await call("PATCH", "/api/whatsapp/claude", { body: JSON.stringify({ model: "claude-fable-5-2" }), now: NOW });
  assert.deepEqual([fable.status, fable.json], [200, { ok: true, model: "claude-fable-5-2", effort: "normal", problem: null }]);
  assert.deepEqual(JSON.parse(readFileSync(CLAUDE, "utf8")), { model: "claude-fable-5-2", updatedAt: "2026-12-09T10:00:00.000Z" });
  const high = await call("PATCH", "/api/whatsapp/claude", { body: JSON.stringify({ effort: "high" }), now: NOW + 1000 });
  assert.deepEqual(high.json, { ok: true, model: "claude-fable-5-2", effort: "high", problem: null }, "the model stays");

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

  // The lists WhatsApp offers: the chat panel's Claude models, no GPT, and its efforts, one list; names for people;
  // Haiku 4 takes no effort; a retired id runs its successor, by the same map as the chat's.
  assert.deepEqual(CLAUDE_MODELS.map((m) => m.id), ["claude-opus-5-6", "claude-fable-5-2", "claude-sonnet-5-6", "claude-haiku-5-5"]);
  assert.deepEqual([...WA_EFFORTS], [...COMPANION_EFFORTS]);
  assert.deepEqual([modelName("claude-fable-5-2"), modelName("claude-opus-5"), modelName("claude-new-6")], ["Fable 5.2", "Opus 5.6", "claude-new-6"]);
  assert.deepEqual([takesEffort("claude-haiku-4-5-20251001"), takesEffort("claude-haiku-5-5"), takesEffort("claude-sonnet-5-6")], [false, true, true]);
  for (const [old, now] of Object.entries(WA_RETIRED)) assert.deepEqual([normalizeModelId(old), CLAUDE_MODELS.some((m) => m.id === now)], [now, true], old);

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
  { no: 22, problem: `${long.slice(0, 80).trimEnd()}…`, business: "EI", who: "Ezgi", row: 25, updated: false },
  { no: 23, problem: "Takvim iki kez yaziyor", business: "ES", who: "Jordan", row: 26, updated: false },
]);
assert.deepEqual(first.skips, [{ who: "Ezgi", reason: "a thank-you" }], "the skip line repeats the run's own skip: once");
assert.deepEqual([first.costUsd, first.cached], [0.041, false]);
assert.deepEqual([own.rows, own.skips, own.costUsd], [[], [{ who: "Alex", reason: "only Alex's own messages" }], 0], "only his own messages: a run of its own, free");
assert.equal(old.rows[0].row, 10);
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
assert.deepEqual(buildActivity([], [], { now: NOW, tz: "UTC" }).runs, []);
{
  // An issue that went on with a row already in the sheet: the run names that row, marked updated, and the totals
  // count it apart from the new rows.
  const a = buildActivity([
    { at: "2026-12-07T08:30:00.000Z", group: "Automation Check", ids: ["u1"], range: "Acme!B30:K30", costUsd: 0.01,
      items: [{ kind: "issue", no: 31, row: 30, problem: "Yeni" }, { kind: "issue", no: 12, row: 12, updated: true, problem: "Hâlâ" }] },
  ], [], { now: NOW, tz: "Asia/Singapore" });
  assert.deepEqual(a.runs[0]?.rows.map((r) => [r.no, r.row, r.updated]), [[31, 30, false], [12, 12, true]]);
  assert.deepEqual(a.totals.today, { costUsd: 0.01, runs: 1, rows: 1, updated: 1, tasks: 0, notes: 0 });
}
{
  // The week tasks added and notes written, per run and in the totals; a chat with no sheet to file into (Mana's own
  // numbers) files no rows.
  const a = buildActivity([
    { at: "2026-12-07T08:30:00.000Z", group: "Automation Check", ids: ["t1"], range: "Acme!B30:K30", costUsd: 0.02,
      items: [{ kind: "issue", no: 31, row: 30, task: { id: 5, added: true, title: "Fix" }, note: { name: "a.md", added: true } }, { kind: "issue", no: 12, row: 12, updated: true, task: { id: 4 }, note: { name: "b.md" } }] },
    { at: "2026-12-07T09:30:00.000Z", group: "Automation Check", ids: ["n1"], range: "", sheet: false, costUsd: 0.01,
      items: [{ kind: "issue", no: 1, note: { name: "c.md", appended: true } }] },
  ], [], { now: NOW, tz: "Asia/Singapore" });
  const [noted, filed] = a.runs;
  assert.deepEqual([filed?.tasks, filed?.notes, filed?.rows.length], [1, 1, 2]);
  assert.deepEqual([noted?.tasks, noted?.notes, noted?.rows], [undefined, 1, []]);
  // Several projects in one batch: only what was written to a sheet is a row.
  const mixed = buildActivity([{ at: "2026-12-07T08:30:00.000Z", group: "Automation Check", ids: ["x1"], sheets: [{ id: "s1", name: "Backlog", gid: "7" }], costUsd: 0.01, items: [
    { kind: "issue", no: 31, row: 30, sheet: "s1" }, { kind: "issue", no: 9, row: 8, sheet: "s1", updated: true }, { kind: "issue", no: 4, row: 5, sheet: "s1", known: true },
    { kind: "issue", no: 2 }, { kind: "issue", no: null, asked: true },
  ] }], [], { now: NOW, tz: "Asia/Singapore" });
  assert.deepEqual([mixed.runs[0]?.rows.map((r) => r.no), mixed.totals.today.rows, mixed.totals.today.updated], [[31, 9], 1, 1]);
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

console.log(`WhatsApp: the signed-in owner gate; the watcher through loopback (aliases, the generic proxy with its body, login and secret, Telegram approve links, 503/504 when it is down or stuck); groups.json checked and written atomically with a .bak; one chat's instructions, replies and voice, for the page and for Mana; the default Claude in claude.json; activity merged with cost totals; the log; restart; and the ${bytes}-byte pairing page.`);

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
  writeFileSync(join(home, "groups.json"), JSON.stringify({ groups: [{ name: "Ops" }] }));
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
  writeFileSync(join(manaHome(home), "groups.json"), JSON.stringify({ groups: [{ name: "Portal" }] }));
  const owner = await ask("GET", "/api/whatsapp/groups");
  assert.deepEqual([owner.accounts, owner.groups[0].name], [{ owner: "Alex" }, "Ops"]);
  assert.equal((await ask("GET", "/api/whatsapp-mana/groups")).groups[0].name, "Portal");
  const pair = await ask("GET", "/api/whatsapp-mana/pair") as string;
  assert.ok(pair.includes("Mana's own WhatsApp") && pair.includes("/api/whatsapp-mana/qr.png") && !pair.includes("/api/whatsapp/"), "its pairing page shows its own code");
  await ask("POST", "/api/whatsapp-mana/w/send");
  assert.deepEqual([port, sent["x-mana-secret"], sent["x-mana-user"]], ["8847", "s".repeat(32), "alex@example.com"]);
  rmSync(base, { recursive: true, force: true });
}
