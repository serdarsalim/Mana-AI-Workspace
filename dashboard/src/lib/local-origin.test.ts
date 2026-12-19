// Run: pnpm test (from dashboard/)
import assert from "node:assert/strict";
import { isFromThisMachine, normalizeAddress, dropForgedTailscaleHeaders } from "./local-origin";

const pro = new Set(["127.0.0.1", "::1", "192.168.178.69", "100.105.158.71", "fd7a:115c:a1e0::1"]);

// The Pro itself: loopback, its LAN address, its Tailscale address (its jobs call it by name).
assert.ok(isFromThisMachine("127.0.0.1", pro));
assert.ok(isFromThisMachine("::1", pro));
assert.ok(isFromThisMachine("::ffff:127.0.0.1", pro));
assert.ok(isFromThisMachine("127.0.0.53", pro));
assert.ok(isFromThisMachine("100.105.158.71", pro));
assert.ok(isFromThisMachine("::ffff:100.105.158.71", pro));
assert.ok(isFromThisMachine("192.168.178.69", pro));

// Anyone else: another device on the home network, another tailnet device, nothing.
assert.equal(isFromThisMachine("192.168.178.23", pro), false);
assert.equal(isFromThisMachine("100.64.147.72", pro), false);
assert.equal(isFromThisMachine("::ffff:100.94.75.124", pro), false);
assert.equal(isFromThisMachine("", pro), false);
assert.equal(isFromThisMachine(undefined, pro), false);

assert.equal(normalizeAddress("::FFFF:10.0.0.1"), "10.0.0.1");

const h: Record<string, unknown> = { "tailscale-user-login": "alex@example.com", "tailscale-user-name": "x", host: "h", cookie: "c" };
assert.equal(dropForgedTailscaleHeaders(h), 2);
assert.deepEqual(Object.keys(h).sort(), ["cookie", "host"]);

// The real lookup includes loopback whatever the interfaces are.
assert.ok(isFromThisMachine("127.0.0.1"));

console.log("local-origin tests passed");
