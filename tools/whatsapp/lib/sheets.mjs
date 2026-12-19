// Google Sheets through the shared "claude" service account, with no Google libraries:
// sign the JWT with node's crypto, trade it for a token, call the REST API. Same flow as
// ~/.config/claude-sa/gsheets.py on the laptop. Each group's sheet is shared with the
// service account's client_email as an editor; /status says which email that is (sheetsEmail), and the
// cockpit's chat settings say it by Fill a Google Sheet.
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

const b64 = (b) => Buffer.from(b).toString("base64url");
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const TOKEN_URI = "https://oauth2.googleapis.com/token";

export function signJwt(sa, now = Math.floor(Date.now() / 1000)) {
  const hdr = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: sa.token_uri || TOKEN_URI, iat: now, exp: now + 3600 }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${hdr}.${claims}`);
  return `${hdr}.${claims}.${b64(signer.sign(sa.private_key))}`;
}

export function sheetsClient(keyFile, fetchFn = fetch) {
  const sa = JSON.parse(readFileSync(keyFile, "utf8"));
  if (!sa.client_email || !sa.private_key) throw new Error(`${keyFile} is not a service account key`);
  let cached = { token: "", exp: 0 };
  const token = async () => {
    if (cached.exp > Date.now() + 60_000) return cached.token;
    const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signJwt(sa) });
    const r = await fetchFn(sa.token_uri || TOKEN_URI, { method: "POST", body, signal: AbortSignal.timeout(30_000) });
    const data = await r.json().catch(() => ({}));
    if (!data.access_token) throw new Error(`google token: HTTP ${r.status} ${JSON.stringify(data).slice(0, 200)}`);
    cached = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
    return cached.token;
  };
  const call = async (method, path, payload, params) => {
    const q = params ? "?" + new URLSearchParams(params) : "";
    const r = await fetchFn(`https://sheets.googleapis.com/v4/spreadsheets/${path}${q}`, {
      method, headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok) throw new Error(`sheets ${method} ${decodeURIComponent(path)}: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
    return r.json();
  };
  return {
    email: sa.client_email,
    read: async (id, range) => (await call("GET", `${id}/values/${encodeURIComponent(range)}`)).values || [],
    // Rows go after the table the API finds in the range, starting at the table's first column. So the
    // range must start at the first column the rows fill (see appendRange in triage.mjs).
    append: async (id, range, rows) => {
      const r = await call("POST", `${id}/values/${encodeURIComponent(range)}:append`, { values: rows }, { valueInputOption: "USER_ENTERED", insertDataOption: "INSERT_ROWS" });
      return r.updates?.updatedRange || "";
    },
    // Single cells by range, typed in as the append types them (an updated row's problem, link and steps): one call
    // for them all. → how many cells changed.
    batchUpdate: async (id, data) => {
      if (!data?.length) return 0;
      const r = await call("POST", `${id}/values:batchUpdate`, { valueInputOption: "USER_ENTERED", data });
      return Number(r.totalUpdatedCells) || 0;
    },
  };
}
