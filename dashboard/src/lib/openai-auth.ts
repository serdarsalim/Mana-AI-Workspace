// OpenAI ChatGPT-OAuth credential pipe for the cockpit.
//
// Reads ~/.codex/auth.json-shaped credentials, refreshes when the access_token
// is near expiry, returns a valid access_token. Refresh uses the public Codex
// OAuth client (app_EMoamEEZ73f0CkXaXp7hrann) against auth.openai.com/oauth/token.
//
// The cockpit keeps its OWN copy at dashboard/.openai-auth.json so refresh
// (single-use refresh_token rotation) doesn't fight Codex CLI or OpenClaw,
// which read/write their own copies of the same auth shape.
//
// Seed: on first boot, if our copy is missing, we look for a fresh source in
// known OpenClaw / Codex locations and copy it. After that, we own the file.
//
// File shape (matches Codex CLI):
//   { auth_mode: "chatgpt",
//     OPENAI_API_KEY: null,
//     tokens: { id_token, access_token, refresh_token, account_id },
//     last_refresh: ISO timestamp }

import { promises as fs, existsSync, statSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { DEV } from "./dev-mode";
import { manaPaths } from "./paths";

type AuthTokens = {
  id_token: string;
  access_token: string;
  refresh_token: string;
  account_id?: string;
};

type AuthFile = {
  auth_mode: string;
  OPENAI_API_KEY: string | null;
  tokens: AuthTokens;
  last_refresh?: string;
};

type RefreshResponse = {
  id_token?: string;
  access_token?: string;
  refresh_token?: string;
  error?: string | { code?: string; message?: string };
};

type JwtPayload = {
  exp?: number;
};

const AUTH_PATH = manaPaths().openaiAuth;

// Public OAuth client id for the OpenAI Codex CLI — used by all clients that
// piggyback on ChatGPT-OAuth (Codex CLI, OpenClaw, us).
const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const TOKEN_URL = "https://auth.openai.com/oauth/token";

// Refresh when the access_token has under this many seconds of life left.
const REFRESH_SKEW_SECONDS = 300;

// Sources we'll seed from on first boot if our own copy is missing.
function seedCandidates(): string[] {
  const home = os.homedir();
  const out: string[] = [];
  // Codex CLI's own auth.
  out.push(path.join(home, ".codex", "auth.json"));
  // OpenClaw stores per-agent codex-home auth files; pick the newest non-empty.
  const agentsDir = path.join(home, ".openclaw", "agents");
  try {
    for (const a of readdirSync(agentsDir)) {
      const p = path.join(agentsDir, a, "agent", "codex-home", "auth.json");
      if (existsSync(p)) out.push(p);
    }
  } catch {}
  // Filter to ones that actually have tokens populated, sort newest-first.
  return out
    .filter((p) => {
      try {
        const st = statSync(p);
        if (st.size < 200) return false; // tiny stubs like {"auth_mode":"chatgpt"}
        const j = JSON.parse(readFileSync(p, "utf8")) as Partial<AuthFile>;
        return !!j?.tokens?.refresh_token;
      } catch { return false; }
    })
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
}

async function ensureAuthFile(): Promise<void> {
  if (existsSync(AUTH_PATH)) return;
  const seeds = seedCandidates();
  const first = seeds[0];
  if (!first) {
    throw new Error(`OpenAI OAuth credentials not found. Expected ${AUTH_PATH} or a seed at ~/.codex/auth.json or ~/.openclaw/agents/*/agent/codex-home/auth.json. Run \`codex login\` (or sign into OpenClaw) once and retry.`);
  }
  await fs.copyFile(first, AUTH_PATH);
  await fs.chmod(AUTH_PATH, 0o600);
}

async function readAuth(): Promise<AuthFile> {
  // Dev mode: no ChatGPT connection, and no copying ~/.codex/auth.json around.
  if (DEV) throw new Error("dev mode: the ChatGPT connection is off (MANA_ENV=dev)");
  await ensureAuthFile();
  const raw = await fs.readFile(AUTH_PATH, "utf8");
  return JSON.parse(raw) as AuthFile;
}

async function writeAuth(auth: AuthFile): Promise<void> {
  const tmp = AUTH_PATH + ".tmp";
  await fs.writeFile(tmp, JSON.stringify(auth, null, 2), { mode: 0o600 });
  await fs.rename(tmp, AUTH_PATH);
}

// Decode a JWT payload without verifying (we only need the exp claim).
function jwtExp(token: string): number | null {
  try {
    const parts = token.split(".");
    const payload = parts[1];
    if (!payload) return null;
    const json = Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const parsed = JSON.parse(json) as JwtPayload;
    return parsed.exp ?? null;
  } catch { return null; }
}

async function refresh(auth: AuthFile): Promise<AuthFile> {
  const refreshToken = auth?.tokens?.refresh_token;
  if (!refreshToken) throw new Error("no refresh_token in auth file");

  const body = {
    client_id: CODEX_CLIENT_ID,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    scope: "openid profile email offline_access"
  };
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = (await res.json().catch(() => ({}))) as RefreshResponse;
  if (!res.ok) {
    const errObj = data?.error;
    const code = (typeof errObj === "object" && errObj?.code) || (typeof errObj === "string" ? errObj : undefined) || res.status;
    const message = (typeof errObj === "object" && errObj?.message) || JSON.stringify(data);
    throw new Error(`OpenAI token refresh failed (${code}): ${message}`);
  }
  if (!data.access_token) {
    throw new Error("OpenAI token refresh returned no access_token");
  }
  // OpenAI rotates refresh_token on each successful refresh; persist the new one.
  const next: AuthFile = {
    ...auth,
    OPENAI_API_KEY: null,
    tokens: {
      ...auth.tokens,
      id_token: data.id_token ?? auth.tokens.id_token,
      access_token: data.access_token,
      refresh_token: data.refresh_token ?? auth.tokens.refresh_token
    },
    last_refresh: new Date().toISOString()
  };
  await writeAuth(next);
  return next;
}

// Public: return a valid OpenAI access token, refreshing on disk if needed.
export async function getAccessToken(): Promise<string> {
  let auth = await readAuth();
  const token = auth?.tokens?.access_token;
  if (!token) throw new Error("auth file is missing tokens.access_token");

  const exp = jwtExp(token);
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresSoon = exp ? (exp - nowSec) < REFRESH_SKEW_SECONDS : true;
  if (!expiresSoon) return token;

  auth = await refresh(auth);
  return auth.tokens.access_token;
}

// Public: account id (UUID) — handy when constructing requests that benefit
// from chatgpt-account-id headers (not currently required for realtime).
export async function getAccountId(): Promise<string | null> {
  const auth = await readAuth();
  return auth?.tokens?.account_id || null;
}

// Public: where the auth file lives. For diagnostics / debug.
export function authFilePath(): string {
  return AUTH_PATH;
}
