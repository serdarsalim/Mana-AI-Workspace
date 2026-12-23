// Google Sheets and the list of what's shared, through the "claude" service account, with no Google libraries: sign the
// JWT with node's crypto, trade it for a token, call the REST APIs. A sheet shared with the account's client_email shows
// up in listShared; /status says which email that is (sheetsEmail).
//
// What a sheet means (its header, columns, rows) is lib/sheet-live.mjs's. Here a tab's title is only turned into a range,
// and nothing is read but what the caller names: which tabs are hidden comes from meta, which reads no cell.
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

const b64 = (b) => Buffer.from(b).toString("base64url");
export const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.metadata.readonly";
const TOKEN_URI = "https://oauth2.googleapis.com/token";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets/";
const DRIVE = "https://www.googleapis.com/drive/v3/files";
/** The rows of a tab whose cell rules (dropdowns, checkboxes) are read: a rule is set on a whole column, so the first ones
 *  have it. */
export const RULE_ROWS = 25;
const MAX_PAGES = 20;

export function signJwt(sa, scope = SHEETS_SCOPE, now = Math.floor(Date.now() / 1000)) {
  const hdr = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64(JSON.stringify({ iss: sa.client_email, scope, aud: sa.token_uri || TOKEN_URI, iat: now, exp: now + 3600 }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${hdr}.${claims}`);
  return `${hdr}.${claims}.${b64(signer.sign(sa.private_key))}`;
}

/** A tab's name in A1 notation, always quoted: unquoted, a named range of the same name would be read instead. */
export const a1Tab = (tab) => `'${String(tab ?? "").replace(/'/g, "''")}'`;

/** "A" → 0, "Z" → 25, "AA" → 26. */
export function colIndex(letters) {
  const s = String(letters || "").trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(s)) throw new Error(`not a column: ${letters}`);
  let n = 0;
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function colLetter(index) {
  let n = index + 1;
  let s = "";
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

// Google answers so many reads a minute and refuses the rest with a 429, having done nothing. The wait until it answers
// again is short, and shorter than what a refused read would cost: a thread that fails, or a person told it didn't work.
const BUSY_MS = [5_000, 15_000, 40_000];

export function sheetsClient(keyFile, fetchFn = fetch, { sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) } = {}) {
  const sa = JSON.parse(readFileSync(keyFile, "utf8"));
  if (!sa.client_email || !sa.private_key) throw new Error(`${keyFile} is not a service account key`);
  // A token per scope: Drive refusing to list (its API not switched on) never stops a sheet from being written.
  const tokens = new Map();
  const token = async (scope) => {
    const had = tokens.get(scope);
    if (had && had.exp > Date.now() + 60_000) return had.token;
    const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signJwt(sa, scope) });
    const r = await fetchFn(sa.token_uri || TOKEN_URI, { method: "POST", body, signal: AbortSignal.timeout(30_000) });
    const data = await r.json().catch(() => ({}));
    if (!data.access_token) throw new Error(`google token: HTTP ${r.status} ${JSON.stringify(data).slice(0, 200)}`);
    tokens.set(scope, { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 });
    return data.access_token;
  };
  // params: pairs, so ranges can come more than once.
  const ask = async (scope, method, url, what, payload, params) => {
    const send = async () => fetchFn(`${url}${params ? `?${new URLSearchParams(params)}` : ""}`, {
      method, headers: { authorization: `Bearer ${await token(scope)}`, "content-type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000),
    });
    let r = await send();
    for (const ms of BUSY_MS) { if (r.status !== 429) break; await sleep(ms); r = await send(); }
    if (!r.ok) throw Object.assign(new Error(`${what}: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`), { status: r.status });
    return r.json();
  };
  const call = (method, path, payload, params) => ask(SHEETS_SCOPE, method, `${SHEETS}${path}`, `sheets ${method} ${path}`, payload, params);

  return {
    email: sa.client_email,

    /** The spreadsheets shared with the account → [{ id, name, canEdit, sharedBy, sharedAt, modifiedAt }]. */
    async listShared() {
      const out = [];
      let page = "";
      for (let i = 0; i < MAX_PAGES; i++) {
        const r = await ask(DRIVE_SCOPE, "GET", DRIVE, "drive list", undefined, [
          ["q", "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false"],
          ["fields", "nextPageToken,files(id,name,sharedWithMeTime,modifiedTime,capabilities(canEdit),sharingUser(displayName),owners(displayName))"],
          ["pageSize", "200"], ["supportsAllDrives", "true"], ["includeItemsFromAllDrives", "true"],
          ...(page ? [["pageToken", page]] : []),
        ]);
        for (const f of r.files || []) {
          if (typeof f?.id !== "string" || !f.id) continue;
          out.push({
            id: f.id, name: String(f.name ?? "").trim(), canEdit: f.capabilities?.canEdit === true,
            sharedBy: String(f.sharingUser?.displayName ?? f.owners?.[0]?.displayName ?? "").trim(),
            sharedAt: Date.parse(f.sharedWithMeTime) || 0, modifiedAt: Date.parse(f.modifiedTime) || 0,
          });
        }
        page = String(r.nextPageToken ?? "");
        if (!page) return out;
      }
      return out;
    },

    /** What a spreadsheet is, with no cell read → { id, name, locale, tabs: [{ gid, title, hidden, grid, rows, cols }] }.
     *  grid: false for a tab that's a chart. */
    async meta(id) {
      const r = await call("GET", encodeURIComponent(id), undefined, [["fields", "properties(title,locale),sheets.properties(sheetId,title,hidden,sheetType,gridProperties(rowCount,columnCount))"]]);
      return {
        id, name: String(r.properties?.title ?? "").trim(), locale: String(r.properties?.locale ?? ""),
        tabs: (r.sheets || []).map(({ properties: p = {} }) => ({
          gid: String(p.sheetId ?? 0), title: String(p.title ?? ""), hidden: p.hidden === true, grid: (p.sheetType ?? "GRID") === "GRID",
          rows: Number(p.gridProperties?.rowCount) || 0, cols: Number(p.gridProperties?.columnCount) || 0,
        })),
      };
    },

    /** Of the named tabs: what's hidden in them, and the rules their first rows' cells have → a Map by gid of
     *  { hiddenRows (numbers), hiddenCols (letters), rules: { letter: { type, values } } }. */
    async grid(id, titles) {
      const path = encodeURIComponent(id);
      const [shown, rules] = await Promise.all([
        call("GET", path, undefined, [...titles.map((t) => ["ranges", a1Tab(t)]), ["fields", "sheets(properties.sheetId,data(startRow,startColumn,rowMetadata.hiddenByUser,columnMetadata.hiddenByUser))"]]),
        call("GET", path, undefined, [...titles.map((t) => ["ranges", `${a1Tab(t)}!1:${RULE_ROWS}`]), ["fields", "sheets(properties.sheetId,data(startColumn,rowData.values.dataValidation.condition))"]]),
      ]);
      const out = new Map();
      const of = (s) => {
        const gid = String(s.properties?.sheetId ?? 0);
        if (!out.has(gid)) out.set(gid, { hiddenRows: [], hiddenCols: [], rules: {} });
        return out.get(gid);
      };
      for (const s of shown.sheets || []) for (const d of s.data || []) {
        const t = of(s);
        (d.rowMetadata || []).forEach((m, i) => { if (m?.hiddenByUser) t.hiddenRows.push((d.startRow || 0) + i + 1); });
        (d.columnMetadata || []).forEach((m, i) => { if (m?.hiddenByUser) t.hiddenCols.push(colLetter((d.startColumn || 0) + i)); });
      }
      for (const s of rules.sheets || []) for (const d of s.data || []) for (const row of d.rowData || []) {
        const t = of(s);
        (row.values || []).forEach((v, i) => {
          const c = v?.dataValidation?.condition;
          const letter = colLetter((d.startColumn || 0) + i);
          if (c?.type && !t.rules[letter]) t.rules[letter] = { type: c.type, values: (c.values || []).map((x) => String(x?.userEnteredValue ?? "")) };
        });
      }
      return out;
    },

    /** The cells of each range, as shown, or with formulas: true as typed in ("=B2*2") → a list of rows per range. */
    async values(id, ranges, { formulas = false } = {}) {
      if (!ranges.length) return [];
      const r = await call("GET", `${encodeURIComponent(id)}/values:batchGet`, undefined, [...ranges.map((x) => ["ranges", x]), ["valueRenderOption", formulas ? "FORMULA" : "FORMATTED_VALUE"]]);
      return ranges.map((_, i) => r.valueRanges?.[i]?.values || []);
    },

    /** Cells typed in as a person would type them, all in one call: [{ range, values: [[...]] }]. */
    async write(id, data) {
      if (data.length) await call("POST", `${encodeURIComponent(id)}/values:batchUpdate`, { valueInputOption: "USER_ENTERED", data });
    },

    /** Empties cells; their format, and the row, stay. */
    async clear(id, ranges) {
      if (ranges.length) await call("POST", `${encodeURIComponent(id)}/values:batchClear`, { ranges });
    },

    /** Empty rows at a tab's end, for a tab that's full. */
    async addRows(id, gid, count) {
      await call("POST", `${encodeURIComponent(id)}:batchUpdate`, { requests: [{ appendDimension: { sheetId: Number(gid), dimension: "ROWS", length: count } }] });
    },
  };
}
