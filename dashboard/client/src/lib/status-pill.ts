// The small pills in the bottom-right corner:
//
// - "Offline · synced 10:42" while the server can't be reached. The cockpit is
//   showing its saved copy (lib/api-cache.ts); edits are refused until it's back.
// - "Not saved: server unreachable" for a few seconds after a refused edit.
// - "New version · Reload" when a deploy has landed (lib/version-check.ts).
//
// Plain DOM on purpose: it must work whatever pane is open, and with the
// server gone.

import { connectionState, isSignedOut } from "./api-cache";

const FLASH_MS = 4_000;

let root: HTMLDivElement | null = null;
let offlinePill: HTMLDivElement | null = null;
let newVersionPill: HTMLButtonElement | null = null;
let flashTimer: ReturnType<typeof setTimeout> | undefined;
let flashing = false;

const BASE = [
  "font: 500 12px/1 system-ui, -apple-system, sans-serif",
  "padding: 7px 12px",
  "border-radius: 999px",
  "border: 1px solid var(--card-border, rgba(0,0,0,.12))",
  "background: var(--popover, var(--surface, #fff))",
  "color: var(--ink-2, #444)",
  "box-shadow: 0 2px 8px rgba(0,0,0,.08)",
  "white-space: nowrap",
].join(";");

function syncedLabel(at: number | null): string {
  if (!at) return "Offline";
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameDay = d.toDateString() === new Date().toDateString();
  return `Offline · synced ${sameDay ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`}`;
}

function ensureRoot(): HTMLDivElement {
  if (root) return root;
  root = document.createElement("div");
  root.setAttribute("role", "status");
  root.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483000;display:flex;flex-direction:column;align-items:flex-end;gap:8px;pointer-events:none";
  document.body.appendChild(root);
  return root;
}

function renderOffline(): void {
  const { offline, lastSync } = connectionState();
  if (!offline && !flashing) { offlinePill?.remove(); offlinePill = null; return; }
  if (!offlinePill) {
    offlinePill = document.createElement("div");
    offlinePill.style.cssText = BASE;
    ensureRoot().appendChild(offlinePill);
  }
  offlinePill.textContent = flashing ? "Not saved: server unreachable" : syncedLabel(lastSync);
  offlinePill.style.color = "var(--warn, #b45309)";
}

// Cloudflare's sign-in ran out. /signin isn't served by the service worker, so
// the browser goes to the network, Cloudflare asks for the login, and the
// server sends it back to "/".
let signInPill: HTMLAnchorElement | null = null;
function renderSignIn(): void {
  if (!isSignedOut()) { signInPill?.remove(); signInPill = null; return; }
  if (signInPill) return;
  signInPill = document.createElement("a");
  signInPill.href = "/signin";
  signInPill.textContent = "Signed out · Sign in";
  signInPill.style.cssText = `${BASE};pointer-events:auto;cursor:pointer;text-decoration:none;color:var(--accent, #2563eb)`;
  ensureRoot().prepend(signInPill);
}

function showNewVersion(): void {
  if (newVersionPill) return;
  newVersionPill = document.createElement("button");
  newVersionPill.type = "button";
  newVersionPill.textContent = "New version · Reload";
  newVersionPill.style.cssText = `${BASE};pointer-events:auto;cursor:pointer;color:var(--accent, #2563eb)`;
  newVersionPill.addEventListener("click", () => location.reload());
  ensureRoot().prepend(newVersionPill);
}

export function startStatusPill(): void {
  window.addEventListener("mana-connection", renderOffline);
  window.addEventListener("mana-write-refused", () => {
    flashing = true;
    renderOffline();
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { flashing = false; renderOffline(); }, FLASH_MS);
  });
  window.addEventListener("mana-new-version", showNewVersion);
  window.addEventListener("mana-signin", renderSignIn);
  // Keep "synced 10:42" honest across midnight and long outages.
  setInterval(() => { if (offlinePill) renderOffline(); }, 60_000);
  renderOffline();
}
