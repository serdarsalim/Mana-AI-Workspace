// Google in memory for a watcher started by a test: loaded before it (NODE_OPTIONS=--import), it answers the calls of
// lib/sheets.mjs from the spreadsheets in the file FAKE_GOOGLE names (fake-sheet.mjs's shape), and writes them back after
// every change. Every other address but this machine's is refused, so a test never reaches the network.
import { readFileSync, writeFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { fakeSheets } from "./fake-sheet.mjs";

/** A key file as Google gives one, for an account that exists nowhere. */
export function fakeKey(path) {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  writeFileSync(path, JSON.stringify({ client_email: "claude@example.iam.gserviceaccount.com", private_key: privateKey }));
  return path;
}

const FILE = process.env.FAKE_GOOGLE;
if (FILE) {
  const own = globalThis.fetch;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const answer = async (url, o) => {
    if (url.hostname === "oauth2.googleapis.com") return { access_token: "a-token", expires_in: 3600 };
    const books = JSON.parse(readFileSync(FILE, "utf8"));
    const w = fakeSheets(books);
    if (url.hostname === "www.googleapis.com") {
      return { files: (await w.listShared()).map((f) => ({ id: f.id, name: f.name, capabilities: { canEdit: f.canEdit }, sharingUser: { displayName: f.sharedBy }, sharedWithMeTime: new Date(f.sharedAt).toISOString(), modifiedTime: new Date(f.modifiedAt).toISOString() })) };
    }
    const [, id, what = ""] = /^\/v4\/spreadsheets\/([^/:]+)(?:[/:](.*))?$/.exec(decodeURIComponent(url.pathname));
    const ranges = url.searchParams.getAll("ranges");
    const fields = url.searchParams.get("fields") ?? "";
    if (o.method === "GET" && what === "values:batchGet") {
      return { valueRanges: (await w.values(id, ranges, { formulas: url.searchParams.get("valueRenderOption") === "FORMULA" })).map((values) => ({ values })) };
    }
    if (o.method === "GET" && !ranges.length) {
      const m = await w.meta(id);
      return { properties: { title: m.name, locale: m.locale }, sheets: m.tabs.map((t) => ({ properties: { sheetId: Number(t.gid), title: t.title, hidden: t.hidden, gridProperties: { rowCount: t.rows, columnCount: t.cols } } })) };
    }
    if (o.method === "GET") {
      const grid = await w.grid(id, ranges.map((r) => /^'((?:[^']|'')+)'/.exec(r)[1].replace(/''/g, "'")));
      const column = (letter) => letter.charCodeAt(0) - 65;
      return { sheets: [...grid].map(([gid, t]) => {
        const values = [];
        for (const [letter, rule] of Object.entries(t.rules)) values[column(letter)] = { dataValidation: { condition: { type: rule.type, values: (rule.values ?? []).map((v) => ({ userEnteredValue: v })) } } };
        const at = (list) => Array.from({ length: Math.max(0, ...list) + 1 }, (_, i) => ({ hiddenByUser: list.includes(i) }));
        const data = fields.includes("dataValidation") ? { rowData: [{}, { values: Array.from(values, (v) => v ?? {}) }] } : { rowMetadata: at(t.hiddenRows.map((n) => n - 1)), columnMetadata: at(t.hiddenCols.map(column)) };
        return { properties: { sheetId: Number(gid) }, data: [data] };
      }) };
    }
    const body = JSON.parse(o.body);
    if (what === "values:batchUpdate") await w.write(id, body.data);
    else if (what === "values:batchClear") await w.clear(id, body.ranges);
    else for (const { appendDimension: a } of body.requests) await w.addRows(id, String(a.sheetId), a.length);
    writeFileSync(FILE, JSON.stringify(books));
    return {};
  };
  globalThis.fetch = async (input, o = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input);
    if (["127.0.0.1", "localhost"].includes(url.hostname)) return own(input, o);
    if (!url.hostname.endsWith("googleapis.com")) throw new Error(`a test reached for ${url.hostname}`);
    try { return json(await answer(url, o)); } catch (e) { return json({ error: { message: e.message } }, e.status ?? 500); }
  };
}
