// The approve page's HTML and its script, run in a sandbox with a fake DOM and a fake watcher.
import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import vm from "node:vm";
import { APPROVE_PAGE, APPROVE_CSP, APPROVE_HEADERS } from "../lib/approve-page.mjs";

const ID = "Ab3_x-9Z";
const KEY = "0123456789abcdef0123456789abcdef";
const SCRIPT = APPROVE_PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
const STYLE = APPROVE_PAGE.match(/<style>([\s\S]*)<\/style>/)[1];
const NOW = Date.UTC(2026, 11, 7, 6, 5);
const draft = (o = {}) => ({ id: ID, chat: "Begüm", from: "cli", text: 'Akşam <img src=x onerror="alert(1)"> 8\'de?', createdAt: NOW, expiresAt: NOW + 86_400_000, status: "pending", by: null, decidedAt: null, sentAt: null, waId: null, error: null, auto: false, telegram: { messageId: 7 }, ...o });

test("the page: under 4 KB, nothing external, text never as HTML, a CSP that allows only its own script and style", () => {
  const bytes = Buffer.byteLength(APPROVE_PAGE);
  assert.ok(bytes < 4096, `${bytes} bytes`);
  assert.doesNotMatch(APPROVE_PAGE, /https?:\/\//);
  assert.doesNotMatch(APPROVE_PAGE, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(APPROVE_PAGE, /<meta name="referrer" content="no-referrer">/);
  const sha = (s) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;
  assert.match(APPROVE_CSP, new RegExp(`script-src ${sha(SCRIPT).replace(/[+/]/g, "\\$&")};`));
  assert.match(APPROVE_CSP, new RegExp(`style-src ${sha(STYLE).replace(/[+/]/g, "\\$&")};`));
  assert.doesNotMatch(APPROVE_CSP, /unsafe/);
  assert.match(APPROVE_CSP, /default-src 'none'.*connect-src 'self'.*frame-ancestors 'none'/);
  assert.deepEqual(Object.keys(APPROVE_HEADERS).sort(), ["content-security-policy", "content-type", "referrer-policy", "x-frame-options"]);
});

// Opens the page at path?search with the watcher's answers in order; returns its elements and the requests.
async function open(search, answers, pathname = "/approve") {
  const els = {};
  for (const id of ["h", "m", "t", "s", "b", "a", "r"]) els[id] = { textContent: "", hidden: id === "t" || id === "b", className: id === "a" ? "hi" : "", onclick: null };
  const asked = [];
  const fetch = async (url, init = {}) => {
    asked.push({ url, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : undefined });
    const a = answers.shift();
    if (!a) throw new TypeError("Failed to fetch");
    return { ok: a.status < 400, status: a.status, json: async () => a.body };
  };
  vm.runInNewContext(SCRIPT, { document: { getElementById: (id) => els[id] }, location: { pathname, search }, URLSearchParams, fetch, setTimeout: (f) => setImmediate(f) });
  await settle();
  return { els, asked };
}
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

test("it shows the draft, read with the key, and decides only on a tap", async () => {
  const answers = [{ status: 200, body: draft() }];
  const { els, asked } = await open(`?id=${ID}&k=${KEY}`, answers);
  assert.deepEqual(asked, [{ url: `drafts/${ID}?k=${KEY}`, method: "GET", body: undefined }]);
  assert.equal(els.h.textContent, "WhatsApp → Begüm");
  assert.equal(els.t.textContent, draft().text, "the text as text, markup and all");
  assert.equal(els.t.hidden, false);
  assert.match(els.m.textContent, /^From cli, /);
  assert.equal(els.s.textContent, "Waiting for your answer.");
  assert.equal(els.b.hidden, false);
  assert.deepEqual([els.a.className, els.r.className], ["hi", ""]);

  answers.push({ status: 200, body: { ok: true, draft: draft({ status: "approved", by: "approve page" }) } }, { status: 200, body: draft({ status: "approved" }) }, { status: 200, body: draft({ status: "sent", sentAt: NOW + 9000 }) });
  els.a.onclick();
  await settle();
  assert.deepEqual(asked[1], { url: `drafts/${ID}/approve`, method: "POST", body: { key: KEY, by: "approve page" } });
  assert.deepEqual(asked.slice(2).map((a) => [a.method, a.url]), [["GET", `drafts/${ID}?k=${KEY}`], ["GET", `drafts/${ID}?k=${KEY}`]], "it follows the send until it's done");
  assert.match(els.s.textContent, /^Sent at /);
  assert.equal(els.b.hidden, true);
});

test("behind the cockpit it reads and decides through the proxy's /api/whatsapp/w/", async () => {
  const answers = [{ status: 200, body: draft() }];
  const { els, asked } = await open(`?id=${ID}&k=${KEY}`, answers, "/api/whatsapp/approve");
  assert.deepEqual(asked.map((a) => a.url), [`w/drafts/${ID}?k=${KEY}`], "relative to /api/whatsapp/: /api/whatsapp/w/drafts/...");
  answers.push({ status: 200, body: { ok: true, draft: draft({ status: "rejected" }) } });
  els.r.onclick();
  await settle();
  assert.deepEqual(asked[1], { url: `w/drafts/${ID}/reject`, method: "POST", body: { key: KEY, by: "approve page" } });
  assert.equal(els.s.textContent, "Skipped: it won't be sent.");
  assert.equal(new URL(`w/drafts/${ID}`, "https://mana.example.com/api/whatsapp/approve?id=x").pathname, `/api/whatsapp/w/drafts/${ID}`);
  assert.equal(new URL(`drafts/${ID}`, "http://127.0.0.1:8846/approve?id=x").pathname, `/drafts/${ID}`);
});

test("do=reject highlights Reject but still waits for the tap; a refusal says why", async () => {
  const answers = [{ status: 200, body: draft() }];
  const { els, asked } = await open(`?id=${ID}&k=${KEY}&do=reject`, answers);
  assert.deepEqual([els.a.className, els.r.className], ["", "hi"]);
  assert.equal(asked.length, 1, "nothing posted by opening it");
  answers.push({ status: 409, body: { error: "already sent" } });
  els.r.onclick();
  await settle();
  assert.deepEqual(asked[1], { url: `drafts/${ID}/reject`, method: "POST", body: { key: KEY, by: "approve page" } });
  assert.equal(els.s.textContent, "That didn't work: already sent.");
});

test("a broken link asks nothing; a gone draft and a decided one say so", async () => {
  for (const search of ["", `?id=${ID}`, `?id=${ID}&k=${KEY.toUpperCase()}`, `?id=../../x&k=${KEY}`]) {
    const { els, asked } = await open(search, []);
    assert.equal(els.s.textContent, "This link has no draft in it.", search);
    assert.deepEqual(asked, []);
  }
  const gone = await open(`?id=${ID}&k=${KEY}`, [{ status: 404, body: { error: "not found" } }]);
  assert.equal(gone.els.s.textContent, "This draft is gone, or the link is wrong.");
  assert.equal(gone.els.b.hidden, true);
  const failed = await open(`?id=${ID}&k=${KEY}`, [{ status: 200, body: draft({ status: "failed", error: "chat not found" }) }]);
  assert.equal(failed.els.s.textContent, "Not sent: chat not found");
  assert.equal(failed.els.b.hidden, true, "no buttons once it's decided");
  const expired = await open(`?id=${ID}&k=${KEY}`, [{ status: 200, body: draft({ status: "expired" }) }]);
  assert.equal(expired.els.s.textContent, "Expired: nothing was sent.");
});
