// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { AccessVerifier, accessToken, accessConfigFromEnv, teamUrl } from "./cf-access";

const ISS = "https://mana-test.cloudflareaccess.com";
const AUD = "aud-tag-123";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(claims: Record<string, unknown>, opts: { kid?: string; alg?: string; key?: KeyObject } = {}): string {
  const head = b64({ alg: opts.alg ?? "RS256", kid: opts.kid ?? "k1", typ: "JWT" });
  const body = b64(claims);
  const sig = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), opts.key ?? privateKey).toString("base64url");
  return `${head}.${body}.${sig}`;
}

let now = 1_800_000_000_000;
let fetches = 0;
const v = new AccessVerifier({ team: "mana-test", aud: AUD }, async (url) => {
  fetches++;
  assert.equal(url, `${ISS}/cdn-cgi/access/certs`);
  return { keys: [jwk] };
}, () => now);
const good = { aud: [AUD], iss: ISS, exp: now / 1000 + 3600, nbf: now / 1000 - 10, email: "Alex@example.com" };

// A valid token gives the lowercased email.
assert.deepEqual(await v.verify(token(good)), { email: "alex@example.com" });
// A string audience works too.
assert.deepEqual(await v.verify(token({ ...good, aud: AUD })), { email: "alex@example.com" });

// Everything else gets nothing.
assert.equal(await v.verify(undefined), null);
assert.equal(await v.verify("garbage"), null);
assert.equal(await v.verify(token({ ...good, aud: ["someone-elses-app"] })), null);
assert.equal(await v.verify(token({ ...good, iss: "https://evil.cloudflareaccess.com" })), null);
assert.equal(await v.verify(token({ ...good, exp: now / 1000 - 3600 })), null);
assert.equal(await v.verify(token({ ...good, nbf: now / 1000 + 3600 })), null);
assert.equal(await v.verify(token({ ...good, email: undefined })), null); // a service token
const service = { ...good, email: undefined, type: "app", sub: "", common_name: "codex.access" };
assert.equal(await v.verifyService(token(service), "codex.access"), true);
assert.equal(await v.verify(token(service)), null);
assert.equal(await v.verifyService(token(good), "codex.access"), false);
assert.equal(await v.verifyService(token(service), "another.access"), false);
assert.equal(await v.verifyService(token({ ...service, aud: ["browser-audience"] }), "codex.access"), false);
assert.equal(await v.verifyService(token({ ...service, type: "org" }), "codex.access"), false);
assert.equal(await v.verifyService(token({ ...service, sub: "human" }), "codex.access"), false);
assert.equal(await v.verifyService(token(service, { key: other.privateKey }), "codex.access"), false);
assert.equal(await v.verify(token(good, { key: other.privateKey })), null); // forged signature
assert.equal(await v.verify(token(good, { alg: "none" })), null);
assert.equal(await v.verify(token(good, { alg: "HS256" })), null);
// Tampered payload: re-encoded claims under the original signature.
const [h, , s] = token(good).split(".");
assert.equal(await v.verify(`${h}.${b64({ ...good, email: "attacker@x.com" })}.${s}`), null);

// Keys are cached; an unknown kid refetches at most every 30s.
const before = fetches;
await v.verify(token(good, { kid: "nope" }));
await v.verify(token(good, { kid: "nope" }));
assert.equal(fetches, before);
now += 31_000;
await v.verify(token(good, { kid: "nope" }));
assert.equal(fetches, before + 1);

// A certs outage keeps the keys it had.
let down = false;
const v2 = new AccessVerifier({ team: ISS, aud: AUD }, async () => { if (down) throw new Error("down"); return { keys: [jwk] }; }, () => now);
assert.ok(await v2.verify(token({ ...good, exp: now / 1000 + 3600 })));
down = true;
now += 2 * 3600_000;
assert.ok(await v2.verify(token({ ...good, exp: now / 1000 + 3600 })));

// Token from header first, then cookie.
assert.equal(accessToken({ "cf-access-jwt-assertion": "a.b.c" }), "a.b.c");
assert.equal(accessToken({ cookie: "x=1; CF_Authorization=d.e.f; y=2" }), "d.e.f");
assert.equal(accessToken({ cookie: "x=1" }), null);

assert.equal(teamUrl("mana-test"), ISS);
assert.equal(teamUrl(`${ISS}/`), ISS);
assert.equal(accessConfigFromEnv({ MANA_CF_ACCESS_TEAM: "t", MANA_CF_ACCESS_AUD: "a" }), null);
assert.deepEqual(accessConfigFromEnv({ MANA_CF_ACCESS_TEAM: "t", MANA_CF_ACCESS_AUD: "a", MANA_TUNNEL_PORT: "7318" }), { team: "t", aud: "a", port: 7318 });

console.log("cf-access tests passed");
