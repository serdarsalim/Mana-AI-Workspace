// Cloudflare Access: the second way in, for the M3 in Malaysia.
//
// Why it exists: the direct path from Malaysia to the Pro rides the home ISP's
// international transit, which dropped 40-57% of packets on 2026-11-24 evening.
// A 179-byte /api/me took 1s to 35s over Tailscale. Through the Cloudflare
// tunnel (Singapore edge, Cloudflare's backbone, cloudflared's outbound link
// from the Pro) the same server answered in 0.3-0.7s every time.
//
// How it stays private: cloudflared forwards the hostname to a listener of its
// own (MANA_TUNNEL_PORT), never to the Tailscale one. Cloudflare Access sits in
// front and signs every request it lets through (Cf-Access-Jwt-Assertion,
// RS256). This module checks that signature against the team's published keys,
// the audience tag of Mana's Access app and the expiry, and returns the email.
// Anything else, a missing, forged, expired or foreign token, gets nothing.

import { createPublicKey, verify as verifySig, type JsonWebKey, type KeyObject } from "node:crypto";

export interface AccessConfig {
  team: string; // https://<team>.cloudflareaccess.com
  aud: string;  // the Access application's audience tag
}

export interface AccessIdentity { email: string }

interface AccessClaims {
  aud?: string | string[];
  iss?: string;
  exp?: number;
  nbf?: number;
  email?: string;
  type?: string;
  common_name?: string;
  sub?: string;
}

type Jwk = JsonWebKey & { kid?: string };
type FetchCerts = (url: string) => Promise<{ keys: Jwk[] }>;

const KEYS_TTL_MS = 60 * 60_000;
const REFETCH_GAP_MS = 30_000; // an unknown kid refetches at most this often
const SKEW_S = 60;

function b64url(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

export function teamUrl(team: string): string {
  const t = team.trim().replace(/\/+$/, "");
  return /^https:\/\//.test(t) ? t : `https://${t}.cloudflareaccess.com`;
}

export class AccessVerifier {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private fetching: Promise<void> | null = null;
  private readonly issuer: string;

  constructor(
    private config: AccessConfig,
    private fetchCerts: FetchCerts = defaultFetchCerts,
    private now: () => number = Date.now,
  ) {
    this.issuer = teamUrl(config.team);
  }

  async verify(token: string | undefined | null): Promise<AccessIdentity | null> {
    const claims = await this.claims(token);
    const email = String(claims?.email || "").toLowerCase().trim();
    return email.includes("@") ? { email } : null;
  }

  async verifyService(token: string | undefined, clientId: string): Promise<boolean> {
    const claims = await this.claims(token);
    return claims?.type === "app" && claims.sub === "" && !claims.email && claims.common_name === clientId;
  }

  private async claims(token: string | undefined | null): Promise<AccessClaims | null> {
    try {
      if (!token) return null;
      const parts = token.split(".");
      if (parts.length !== 3) return null;
      const [h, p, s] = parts as [string, string, string];
      const header = JSON.parse(b64url(h).toString("utf8")) as { alg?: string; kid?: string };
      if (header.alg !== "RS256" || !header.kid) return null;
      const key = await this.key(header.kid);
      if (!key) return null;
      const ok = verifySig("RSA-SHA256", Buffer.from(`${h}.${p}`), key, b64url(s));
      if (!ok) return null;
      const claims = JSON.parse(b64url(p).toString("utf8")) as AccessClaims;
      const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!auds.includes(this.config.aud)) return null;
      if (claims.iss !== this.issuer) return null;
      const nowS = this.now() / 1000;
      if (typeof claims.exp !== "number" || claims.exp + SKEW_S < nowS) return null;
      if (typeof claims.nbf === "number" && claims.nbf - SKEW_S > nowS) return null;
      return claims;
    } catch {
      return null;
    }
  }

  private async key(kid: string): Promise<KeyObject | null> {
    const stale = this.now() - this.fetchedAt > KEYS_TTL_MS;
    const unknown = !this.keys.has(kid) && this.now() - this.fetchedAt > REFETCH_GAP_MS;
    if (stale || unknown) await this.refresh();
    return this.keys.get(kid) ?? null;
  }

  private refresh(): Promise<void> {
    this.fetching ??= (async () => {
      try {
        const { keys } = await this.fetchCerts(`${this.issuer}/cdn-cgi/access/certs`);
        const next = new Map<string, KeyObject>();
        for (const jwk of keys) {
          if (jwk.kid && jwk.kty === "RSA") next.set(jwk.kid, createPublicKey({ key: jwk, format: "jwk" }));
        }
        if (next.size) { this.keys = next; this.fetchedAt = this.now(); }
      } catch {
        // Keep the keys we had; a Cloudflare hiccup shouldn't lock the owner out.
      } finally {
        this.fetching = null;
      }
    })();
    return this.fetching;
  }
}

async function defaultFetchCerts(url: string): Promise<{ keys: Jwk[] }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`certs ${res.status}`);
  return (await res.json()) as { keys: Jwk[] };
}

// The token Access sends: the header on every proxied request, else the cookie.
export function accessToken(headers: Record<string, string | string[] | undefined>): string | null {
  const h = headers["cf-access-jwt-assertion"];
  if (typeof h === "string" && h) return h;
  const cookie = String(headers.cookie || "");
  const m = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return m?.[1] ?? null;
}

// Read once at boot. Null unless every piece is set, so a half-configured
// server never opens the tunnel door.
export function accessConfigFromEnv(env: NodeJS.ProcessEnv = process.env): (AccessConfig & { port: number }) | null {
  const team = (env.MANA_CF_ACCESS_TEAM || "").trim();
  const aud = (env.MANA_CF_ACCESS_AUD || "").trim();
  const port = Number(env.MANA_TUNNEL_PORT || 0);
  return team && aud && port > 0 ? { team, aud, port } : null;
}
