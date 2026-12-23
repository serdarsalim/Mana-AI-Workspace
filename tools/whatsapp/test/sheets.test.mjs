import "./owner-env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DRIVE_SCOPE, SHEETS_SCOPE, a1Tab, colIndex, colLetter, signJwt, sheetsClient } from "../lib/sheets.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const SA = { type: "service_account", client_email: "claude@example.iam.gserviceaccount.com", private_key: privateKey, token_uri: "https://oauth2.googleapis.com/token" };
const part = (s) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("signJwt: RS256, the right claims, a signature the public key accepts", () => {
  const jwt = signJwt(SA, SHEETS_SCOPE, 1_000_000);
  const [h, c, sig] = jwt.split(".");
  assert.deepEqual(part(h), { alg: "RS256", typ: "JWT" });
  assert.deepEqual(part(c), { iss: SA.client_email, scope: "https://www.googleapis.com/auth/spreadsheets", aud: SA.token_uri, iat: 1_000_000, exp: 1_003_600 });
  const v = createVerify("RSA-SHA256");
  v.update(`${h}.${c}`);
  assert.equal(v.verify(publicKey, Buffer.from(sig, "base64url")), true);
  const v2 = createVerify("RSA-SHA256");
  v2.update(`${h}.${c}x`);
  assert.equal(v2.verify(publicKey, Buffer.from(sig, "base64url")), false, "a changed claim doesn't verify");
  assert.equal(part(signJwt({ ...SA, token_uri: undefined }, SHEETS_SCOPE, 1).split(".")[1]).aud, "https://oauth2.googleapis.com/token");
});

function withKey(fn) {
  const dir = mkdtempSync(join(tmpdir(), "wa-sheets-"));
  const file = join(dir, "key.json");
  writeFileSync(file, JSON.stringify(SA));
  return Promise.resolve(fn(file, dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

// Google: a token per scope, then what answer(url, init) says.
function google(answer) {
  const g = { calls: [], scopes: [] };
  g.fetch = async (url, init) => {
    const u = new URL(String(url));
    if (String(url) === SA.token_uri) {
      const { scope } = part(new URLSearchParams(init.body).get("assertion").split(".")[1]);
      g.scopes.push(scope);
      return json({ access_token: `tok:${scope}`, expires_in: 3600 });
    }
    g.calls.push({ u, path: decodeURIComponent(u.pathname), method: init.method, auth: init.headers.authorization, body: init.body ? JSON.parse(init.body) : null });
    return answer(u, init);
  };
  return g;
}

test("a tab's name is always quoted, and columns count past Z", () => {
  assert.deepEqual([a1Tab("Issues"), a1Tab("Alex's list")], ["'Issues'", "'Alex''s list'"]);
  assert.deepEqual([colIndex("A"), colIndex("z"), colIndex("AB"), colLetter(27), colLetter(0)], [0, 25, 27, "AB", "A"]);
  assert.throws(() => colIndex("A1"));
});

test("listShared: every page of the shared spreadsheets, on the scope that reads names alone", () => withKey(async (file) => {
  const g = google((u) => json(u.searchParams.get("pageToken") === "p2"
    ? { files: [{ id: "s2", name: "Price list 2027 ", owners: [{ displayName: "Ben" }], capabilities: { canEdit: false } }] }
    : { nextPageToken: "p2", files: [{ id: "s1", name: "Quote portal backlog", sharedWithMeTime: "2026-12-01T10:00:00Z", modifiedTime: "2026-12-02T10:00:00Z", capabilities: { canEdit: true }, sharingUser: { displayName: "Dana" } }, { name: "no id" }] }));
  const sheets = sheetsClient(file, g.fetch);
  assert.equal(sheets.email, SA.client_email);
  assert.deepEqual(await sheets.listShared(), [
    { id: "s1", name: "Quote portal backlog", canEdit: true, sharedBy: "Dana", sharedAt: Date.UTC(2026, 11, 1, 10), modifiedAt: Date.UTC(2026, 11, 2, 10) },
    { id: "s2", name: "Price list 2027", canEdit: false, sharedBy: "Ben", sharedAt: 0, modifiedAt: 0 },
  ]);
  assert.deepEqual(g.scopes, [DRIVE_SCOPE]);
  assert.match(g.calls[0].u.searchParams.get("q"), /spreadsheet' and trashed=false$/);
}));

test("meta and grid: tabs, what's hidden and the dropdowns, with no cell's words asked for", () => withKey(async (file) => {
  const g = google((u) => {
    const f = u.searchParams.get("fields");
    if (f.startsWith("properties")) return json({ properties: { title: "Backlog", locale: "tr_TR" }, sheets: [{ properties: { sheetId: 1328, title: "Open", gridProperties: { rowCount: 900, columnCount: 12 } } }, { properties: { title: "People", sheetId: 9, hidden: true } }, { properties: { sheetId: 3, title: "Chart", sheetType: "OBJECT" } }] });
    if (f.includes("hiddenByUser")) return json({ sheets: [{ properties: { sheetId: 1328 }, data: [{ rowMetadata: [{}, { hiddenByUser: true }], columnMetadata: [{}, {}, { hiddenByUser: true }] }] }] });
    return json({ sheets: [{ properties: { sheetId: 1328 }, data: [{ rowData: [{ values: [{}] }, { values: [{}, { dataValidation: { condition: { type: "ONE_OF_LIST", values: [{ userEnteredValue: "Pending" }, { userEnteredValue: "Approved" }] } } }] }] }] }] });
  });
  const sheets = sheetsClient(file, g.fetch);
  assert.deepEqual(await sheets.meta("S"), { id: "S", name: "Backlog", locale: "tr_TR", tabs: [
    { gid: "1328", title: "Open", hidden: false, grid: true, rows: 900, cols: 12 }, { gid: "9", title: "People", hidden: true, grid: true, rows: 0, cols: 0 }, { gid: "3", title: "Chart", hidden: false, grid: false, rows: 0, cols: 0 },
  ] });
  assert.deepEqual([...await sheets.grid("S", ["Open"])], [["1328", { hiddenRows: [2], hiddenCols: ["C"], rules: { B: { type: "ONE_OF_LIST", values: ["Pending", "Approved"] } } }]]);
  assert.ok(g.calls.every((c) => !/formattedValue|userEnteredValue\b(?!.*dataValidation)|values\(/.test(c.u.searchParams.get("fields"))));
  assert.deepEqual(g.calls.slice(1).map((c) => c.u.searchParams.getAll("ranges")), [["'Open'"], ["'Open'!1:25"]]);
}));

test("values, write, clear, addRows: one token for the hour, typed in as a person would", () => withKey(async (file) => {
  const g = google((u, init) => json(init.method === "GET" ? { valueRanges: [{ values: [["1"]] }, {}] } : {}));
  const sheets = sheetsClient(file, g.fetch);
  assert.deepEqual(await sheets.values("S", ["'A'!A1:B1", "'A'!A9:B9"]), [[["1"]], []]);
  await sheets.values("S", ["'A'!A1:B1"], { formulas: true });
  assert.deepEqual(await sheets.values("S", []), []);
  await sheets.write("S", [{ range: "'A'!B2", values: [["x"]] }]);
  await sheets.write("S", []);
  await sheets.clear("S", ["'A'!B2"]);
  await sheets.addRows("S", "1328", 20);
  assert.deepEqual(g.scopes, [SHEETS_SCOPE]);
  assert.deepEqual(g.calls.map((c) => [c.method, c.path]), [["GET", "/v4/spreadsheets/S/values:batchGet"], ["GET", "/v4/spreadsheets/S/values:batchGet"], ["POST", "/v4/spreadsheets/S/values:batchUpdate"], ["POST", "/v4/spreadsheets/S/values:batchClear"], ["POST", "/v4/spreadsheets/S:batchUpdate"]]);
  assert.deepEqual([g.calls[0].u.searchParams.getAll("ranges"), g.calls[0].u.searchParams.get("valueRenderOption"), g.calls[1].u.searchParams.get("valueRenderOption")], [["'A'!A1:B1", "'A'!A9:B9"], "FORMATTED_VALUE", "FORMULA"]);
  assert.deepEqual(g.calls[2].body, { valueInputOption: "USER_ENTERED", data: [{ range: "'A'!B2", values: [["x"]] }] });
  assert.deepEqual(g.calls[4].body, { requests: [{ appendDimension: { sheetId: 1328, dimension: "ROWS", length: 20 } }] });
}));

test("an answer that isn't a yes throws with its status and why; a key file that isn't one is refused", () => withKey(async (file, dir) => {
  const sheets = sheetsClient(file, google(() => new Response("The caller does not have permission", { status: 403 })).fetch);
  await assert.rejects(sheets.meta("S"), (e) => e.status === 403 && /^sheets GET S: HTTP 403 The caller does not have permission$/.test(e.message));
  await assert.rejects(sheetsClient(file, async () => json({ error: "invalid_grant" }, 400)).meta("S"), /google token: HTTP 400 .*invalid_grant/);
  writeFileSync(join(dir, "no.json"), "{}");
  assert.throws(() => sheetsClient(join(dir, "no.json")), /is not a service account key/);
}));

test("too many reads for a minute: it waits and asks again, and gives up after the third time", () => withKey(async (file) => {
  const waits = [];
  let refuse = 2;
  const g = google(() => (refuse-- > 0 ? new Response("Quota exceeded", { status: 429 }) : json({ properties: { title: "Log" }, sheets: [] })));
  const sheets = sheetsClient(file, g.fetch, { sleep: async (ms) => { waits.push(ms); } });
  assert.equal((await sheets.meta("S")).name, "Log");
  assert.deepEqual(waits, [5_000, 15_000]);
  refuse = 9;
  await assert.rejects(sheets.meta("S"), (e) => e.status === 429);
  assert.equal(waits.length, 5);
}));
