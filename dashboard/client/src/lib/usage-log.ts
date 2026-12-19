// The usage log, client side: meaningful actions only (a surah listened to,
// an app or note opened), batched and sent to /api/usage/events. The server
// stamps who; guests are dropped there. Nothing is sent from the public demo.
//
// Read on demand by Mana chat (usage_get) and the weekly usage report; never
// summarised into memory (2026-12-03).

export interface UsageEvent { app: string; action: string; item?: string | number | null; value?: number | null; meta?: Record<string, unknown> }

const ENDPOINT = "/api/usage/events";
const FLUSH_MS = 15_000;
const queue: (UsageEvent & { at: number })[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let hooked = false;

const off = (): boolean => !!import.meta.env.VITE_DEMO || typeof window === "undefined";

/** Record one action. Cheap: it only queues; a flush follows within 15 s, or when the tab is hidden. */
export function logUsage(e: UsageEvent): void {
  if (off()) return;
  queue.push({ ...e, item: e.item == null ? null : String(e.item), at: Math.floor(Date.now() / 1000) });
  if (queue.length >= 40) { flushUsage(); return; }
  if (!timer) timer = setTimeout(flushUsage, FLUSH_MS);
  if (!hooked) {
    hooked = true;
    // A closing or backgrounded tab (a phone locking) still delivers the batch.
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushUsage(true); });
    window.addEventListener("pagehide", () => flushUsage(true));
  }
}

/** Send what's queued. beacon: survive the page going away (no response). */
export function flushUsage(beacon = false): void {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!queue.length) return;
  const body = JSON.stringify({ events: queue.splice(0, queue.length) });
  if (beacon && typeof navigator.sendBeacon === "function" && navigator.sendBeacon(ENDPOINT, body)) return;
  void fetch(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => { /* usage is best effort */ });
}
