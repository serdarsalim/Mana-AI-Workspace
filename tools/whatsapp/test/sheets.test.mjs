import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signJwt, sheetsClient } from "../lib/sheets.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const SA = { type: "service_account", client_email: "claude@example.iam.gserviceaccount.com", private_key: privateKey, token_uri: "https://oauth2.googleapis.com/token" };
const part = (s) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("signJwt: RS256, the right claims, a signature the public key accepts", () => {
  const jwt = signJwt(SA, 1_000_000);
  const [h, c, sig] = jwt.split(".");
  assert.deepEqual(part(h), { alg: "RS256", typ: "JWT" });
  assert.deepEqual(part(c), { iss: SA.client_email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: SA.token_uri, iat: 1_000_000, exp: 1_003_600 });
  const v = createVerify("RSA-SHA256");
  v.update(`${h}.${c}`);
  assert.equal(v.verify(publicKey, Buffer.from(sig, "base64url")), true);
  const v2 = createVerify("RSA-SHA256");
  v2.update(`${h}.${c}x`);
  assert.equal(v2.verify(publicKey, Buffer.from(sig, "base64url")), false, "a changed claim doesn't verify");
  assert.equal(part(signJwt({ ...SA, token_uri: undefined }, 1).split(".")[1]).aud, "https://oauth2.googleapis.com/token");
});

function withKey(fn) {
  const dir = mkdtempSync(join(tmpdir(), "wa-sheets-"));
  const file = join(dir, "key.json");
  writeFileSync(file, JSON.stringify(SA));
  return Promise.resolve(fn(file, dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("append: one token, then the values API with USER_ENTERED and INSERT_ROWS", () => withKey(async (file) => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url) === SA.token_uri) return json({ access_token: "tok-1", expires_in: 3600 });
    if (String(url).includes(":append")) return json({ updates: { updatedRange: "Issues!B14:K14" } });
    return json({ values: [["No"], ["13"]] });
  };
  const sheets = sheetsClient(file, fakeFetch);
  assert.equal(sheets.email, SA.client_email);
  const rows = [["07.12.2026", "ES", "Elif"]];
  assert.equal(await sheets.append("SHEET", "Issues!B:K", rows), "Issues!B14:K14");
  assert.deepEqual(await sheets.read("SHEET", "Issues!I:I"), [["No"], ["13"]]);
  assert.equal(await sheets.append("SHEET", "Issues!B:K", rows), "Issues!B14:K14");

  const token = calls.filter((c) => c.url === SA.token_uri);
  assert.equal(token.length, 1, "the token is kept for its hour");
  const form = new URLSearchParams(token[0].init.body);
  assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  assert.equal(form.get("assertion").split(".").length, 3);

  const append = calls.find((c) => c.url.includes(":append"));
  const url = new URL(append.url);
  assert.equal(url.origin + url.pathname, "https://sheets.googleapis.com/v4/spreadsheets/SHEET/values/Issues!B%3AK:append");
  assert.equal(url.searchParams.get("valueInputOption"), "USER_ENTERED");
  assert.equal(url.searchParams.get("insertDataOption"), "INSERT_ROWS");
  assert.equal(append.init.method, "POST");
  assert.equal(append.init.headers.authorization, "Bearer tok-1");
  assert.deepEqual(JSON.parse(append.init.body), { values: rows });
  const read = calls.find((c) => c.url.includes("/values/Issues!I%3AI"));
  assert.equal(read.init.method, "GET");
  assert.equal(read.init.body, undefined);
}));

test("errors say what failed", () => withKey(async (file, dir) => {
  const denied = sheetsClient(file, async (url) => (String(url) === SA.token_uri ? json({ access_token: "t" }) : new Response("The caller does not have permission", { status: 403 })));
  await assert.rejects(denied.append("SHEET", "Issues!B:K", [["x"]]), /sheets POST SHEET\/values\/Issues!B:K:append: HTTP 403 The caller does not have permission/);
  const noToken = sheetsClient(file, async () => json({ error: "invalid_grant" }, 400));
  await assert.rejects(noToken.read("SHEET", "A:A"), /google token: HTTP 400 .*invalid_grant/);
  const bad = join(dir, "bad.json");
  writeFileSync(bad, JSON.stringify({ type: "authorized_user" }));
  assert.throws(() => sheetsClient(bad), /not a service account key/);
  assert.throws(() => sheetsClient(join(dir, "missing.json")), /ENOENT/);
}));

test("batchUpdate: single cells in one call, typed in as the append types them; nothing to change, no call", () => withKey(async (file) => {
  const calls = [];
  const sheets = sheetsClient(file, async (url, init) => {
    calls.push({ url: String(url), init });
    return String(url) === SA.token_uri ? json({ access_token: "tok" }) : json({ totalUpdatedCells: 2 });
  });
  const data = [{ range: "Issues!E3", values: [["Form gönderilmiyor\n07.12.2026: hâlâ"]] }, { range: "Issues!J3", values: [["1. Bak"]] }];
  assert.equal(await sheets.batchUpdate("SHEET", data), 2);
  const call = calls.find((c) => c.url !== SA.token_uri);
  assert.equal(call.url, "https://sheets.googleapis.com/v4/spreadsheets/SHEET/values:batchUpdate");
  assert.equal(call.init.method, "POST");
  assert.deepEqual(JSON.parse(call.init.body), { valueInputOption: "USER_ENTERED", data });
  const before = calls.length;
  assert.equal(await sheets.batchUpdate("SHEET", []), 0);
  assert.equal(calls.length, before);
}));
