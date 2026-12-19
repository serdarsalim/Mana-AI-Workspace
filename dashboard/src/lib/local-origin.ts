// Who is allowed to skip the login, and whose Tailscale-* headers count.
//
// The cockpit listens on every interface of the Pro (MANA_DASHBOARD_HOST=0.0.0.0)
// because its own jobs call it by the Pro's Tailscale name. Until 2026-11-24 any
// request without a Tailscale identity fell back to the owner, and Tailscale-*
// headers were believed whoever sent them: a device on the Pro's home network
// or anywhere on the tailnet could reach port 7317 directly and be the owner.
//
// Now: only a connection from this machine itself (loopback, or one of the
// Pro's own addresses, which is how its jobs and `tailscale serve` arrive) may
// carry Tailscale-* headers or skip identity. Everyone else is a stranger
// unless they hold a guest cookie.

import { networkInterfaces } from "node:os";

const REFRESH_MS = 60_000;
let own = new Set<string>();
let ownAt = 0;

export function normalizeAddress(addr: string | undefined | null): string {
  const a = String(addr || "").trim().toLowerCase();
  return a.startsWith("::ffff:") ? a.slice(7) : a;
}

function ownAddresses(): Set<string> {
  if (Date.now() - ownAt > REFRESH_MS) {
    const next = new Set<string>(["127.0.0.1", "::1"]);
    for (const list of Object.values(networkInterfaces())) {
      for (const i of list ?? []) next.add(normalizeAddress(i.address));
    }
    own = next;
    ownAt = Date.now();
  }
  return own;
}

// True when the socket's far end is this machine.
export function isFromThisMachine(remoteAddress: string | undefined | null, addresses: Set<string> = ownAddresses()): boolean {
  const a = normalizeAddress(remoteAddress);
  return a !== "" && (a.startsWith("127.") || addresses.has(a));
}

// Drops Tailscale-* headers a client set itself. Returns how many it dropped.
export function dropForgedTailscaleHeaders(headers: Record<string, unknown>): number {
  let n = 0;
  for (const k of Object.keys(headers)) if (k.startsWith("tailscale-")) { delete headers[k]; n++; }
  return n;
}
