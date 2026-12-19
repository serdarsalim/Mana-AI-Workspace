// Publisher → LinkedIn, direct: OAuth with the owner's own self-serve app
// ("Share on LinkedIn" + "Sign In with LinkedIn using OpenID Connect", scope
// w_member_social), then the Posts API with one image.
//
// Ported from Cogsend's LinkedIn provider (github.com/deepakness/cogsend,
// src/lib/server/providers/linkedin.ts), MIT License, Copyright (c) 2026
// DeepakNess: the little-text escaping, the Images API upload and the post
// body. Video, multi-image, article cards and refresh are left out.
//
// Self-serve apps get a 60-day access token and no refresh token, so the
// connection simply expires; the scheduler warns five days ahead.
//
// Credentials live in the settings KV: publisher.li_client_id,
// publisher.li_client_secret, publisher.li_access_token,
// publisher.li_expires_at (ms), publisher.li_person_urn, publisher.li_name.

import { getSetting, setSetting } from "./db";
import { OWNER } from "./owner";

// YYYYMM; each version is supported for at least a year from release.
// 202609 is good until at least September 2027. Bump it before then.
const LINKEDIN_VERSION = "202609";
const SCOPES = ["openid", "profile", "w_member_social"];

/** The cockpit's own address (owner file publicUrl, MANA_PUBLIC_URL); LinkedIn's app must list its callback. */
export const PUBLIC_URL = OWNER.publicUrl ?? `http://127.0.0.1:${process.env.MANA_DASHBOARD_PORT || process.env.PORT || 7317}`;
export const REDIRECT_URL = `${PUBLIC_URL}/api/publisher/linkedin/callback`;

const get = (k: string) => (getSetting(`publisher.${k}`) || "").trim();

// Every call gives up after 30 seconds, so a hung request can't hold a post in
// 'posting' (or the scheduler's lock) for good.
const TIMEOUT_MS = 30_000;
const isTimeout = (e: unknown) => e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");

async function liFetch(url: string, init: RequestInit, what: string): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    if (isTimeout(e)) throw new Error(`LinkedIn didn't answer within 30 seconds (${what}).`);
    throw e;
  }
}

export interface LinkedInStatus {
  hasApp: boolean; // client id + secret saved
  connected: boolean; // a token that hasn't expired
  name: string | null;
  expiresAt: number | null; // ms
  redirectUrl: string;
}

export function linkedInStatus(): LinkedInStatus {
  const expiresAt = Number(get("li_expires_at")) || null;
  const token = get("li_access_token");
  return {
    hasApp: !!(get("li_client_id") && get("li_client_secret")),
    connected: !!token && (!expiresAt || expiresAt > Date.now()),
    name: get("li_name") || null,
    expiresAt,
    redirectUrl: REDIRECT_URL,
  };
}

export function saveLinkedInApp(clientId: string, clientSecret?: string): void {
  setSetting("publisher.li_client_id", clientId.trim());
  if (clientSecret?.trim()) setSetting("publisher.li_client_secret", clientSecret.trim());
}

export function disconnectLinkedIn(): void {
  for (const k of ["li_access_token", "li_expires_at", "li_person_urn", "li_name"]) setSetting(`publisher.${k}`, "");
}

/** The LinkedIn consent URL. The state nonce is checked on the way back. */
export function authorizeUrl(): string {
  const clientId = get("li_client_id");
  if (!clientId) throw new Error("Save the LinkedIn app's Client ID first.");
  const state = crypto.randomUUID();
  setSetting("publisher.li_state", state);
  const params = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT_URL, scope: SCOPES.join(" "), state });
  return `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`;
}

/** Finishes the OAuth round trip: code → token → who it belongs to. */
export async function completeConnect(code: string, state: string): Promise<{ name: string }> {
  const expected = get("li_state");
  setSetting("publisher.li_state", "");
  if (!expected || state !== expected) throw new Error("The sign-in link expired or didn't come from this cockpit. Start Connect again.");
  const tokRes = await liFetch("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: get("li_client_id"), client_secret: get("li_client_secret"), redirect_uri: REDIRECT_URL }),
  }, "token exchange");
  if (!tokRes.ok) throw new Error(`LinkedIn token exchange failed (${tokRes.status}): ${(await tokRes.text()).slice(0, 300)}`);
  const tok = (await tokRes.json()) as { access_token: string; expires_in?: number };
  const meRes = await liFetch("https://api.linkedin.com/v2/userinfo", { headers: { Authorization: `Bearer ${tok.access_token}` } }, "who signed in");
  if (!meRes.ok) throw new Error(`LinkedIn userinfo failed (${meRes.status}): ${(await meRes.text()).slice(0, 300)}`);
  const me = (await meRes.json()) as { sub?: string; name?: string };
  if (!me.sub) throw new Error("LinkedIn didn't say who signed in.");
  setSetting("publisher.li_access_token", tok.access_token);
  setSetting("publisher.li_expires_at", String(Date.now() + (tok.expires_in ?? 60 * 86400) * 1000));
  setSetting("publisher.li_person_urn", `urn:li:person:${me.sub}`);
  setSetting("publisher.li_name", me.name || "LinkedIn");
  return { name: me.name || "LinkedIn" };
}

/**
 * Commentary is LinkedIn "little" text: `\ | { } @ [ ] ( ) < > # * _ ~` are
 * markup and must be backslash-escaped, or a single `(` truncates the rest of
 * the post. A `#` that starts a word is kept: `#word` is little's hashtag.
 */
export function escapeLittleText(text: string): string {
  return text.replace(/[\\|{}@[\]()<>#*_~]/g, (ch, offset: number) => {
    if (ch === "#") {
      const before = offset === 0 ? "" : text[offset - 1]!;
      const after = text[offset + 1] ?? "";
      if ((before === "" || /\s/.test(before)) && /[\p{L}\p{N}]/u.test(after)) return ch;
    }
    return `\\${ch}`;
  });
}

function restHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, "LinkedIn-Version": LINKEDIN_VERSION, "X-Restli-Protocol-Version": "2.0.0", "Content-Type": "application/json" };
}

async function uploadImage(token: string, owner: string, jpeg: Buffer): Promise<string> {
  // The Images API takes only the owner here; fileSizeBytes etc. are rejected.
  const init = await liFetch("https://api.linkedin.com/rest/images?action=initializeUpload", {
    method: "POST", headers: restHeaders(token), body: JSON.stringify({ initializeUploadRequest: { owner } }),
  }, "image upload, nothing was posted");
  if (!init.ok) throw new Error(`LinkedIn image init failed (${init.status}): ${(await init.text()).slice(0, 300)}`);
  const data = (await init.json()) as { value?: { uploadUrl?: string; image?: string } };
  const uploadUrl = data.value?.uploadUrl;
  const imageUrn = data.value?.image;
  if (!uploadUrl || !imageUrn) throw new Error("LinkedIn image init returned no upload URL");
  const put = await liFetch(uploadUrl, { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: new Uint8Array(jpeg) }, "image upload, nothing was posted");
  if (!put.ok) throw new Error(`LinkedIn image upload failed (${put.status}): ${(await put.text()).slice(0, 300)}`);
  return imageUrn;
}

/** Comments on the member's own post as the member: the first comment, where
 * the post's link goes. Same auth and version as posting; w_member_social
 * covers comments. The text gets the same little-text escaping as the post. */
export async function commentOnLinkedIn(postUrn: string, text: string): Promise<void> {
  const s = linkedInStatus();
  if (!s.connected) throw new Error("LinkedIn isn't connected.");
  const token = get("li_access_token");
  const actor = get("li_person_urn");
  const res = await liFetch(`https://api.linkedin.com/rest/socialActions/${encodeURIComponent(postUrn)}/comments`, {
    method: "POST", headers: restHeaders(token),
    body: JSON.stringify({ actor, object: postUrn, message: { text: escapeLittleText(text) } }),
  }, "first comment");
  if (!res.ok) throw new Error(`LinkedIn comment failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
}

export function postUrl(urn: string): string {
  return `https://www.linkedin.com/feed/update/${encodeURIComponent(urn)}/`;
}

/** Posts text (and one image) as the connected member. Resolves to the post's URN and URL. */
export async function postToLinkedIn(text: string, image?: { jpeg: Buffer; alt?: string | null } | null): Promise<{ urn: string | null; url: string | null }> {
  const s = linkedInStatus();
  if (!s.connected) throw new Error(s.expiresAt && s.expiresAt <= Date.now() ? "The LinkedIn connection expired. Reconnect it." : "LinkedIn isn't connected.");
  const token = get("li_access_token");
  const owner = get("li_person_urn");
  const body: Record<string, unknown> = {
    author: owner,
    commentary: escapeLittleText(text),
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
  if (image) {
    const id = await uploadImage(token, owner, image.jpeg);
    const alt = image.alt?.trim();
    body.content = { media: { id, ...(alt ? { altText: alt.slice(0, 4000) } : {}) } };
  }
  let res: Response;
  try {
    res = await fetch("https://api.linkedin.com/rest/posts", { method: "POST", headers: restHeaders(token), body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    // The post may exist even though the answer never came. Say so, so it isn't posted twice by hand.
    if (isTimeout(e)) throw new Error("LinkedIn didn't answer within 30 seconds. The post may still have gone out: check your LinkedIn profile before posting it again.");
    throw e;
  }
  if (!res.ok) throw new Error(`LinkedIn post failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const urn = res.headers.get("x-restli-id") || null;
  return { urn, url: urn ? postUrl(urn) : null };
}
