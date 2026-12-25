// The cockpit restarts on every deploy, and for those few seconds the proxy in
// front of it answers 502/503/504 or drops the connection. Without this, a page
// left open (the notes list polls every 4s) catches one of those and shows
// "Request failed (502)" until the next reload. Same-origin requests that are
// safe to send twice (GET, HEAD, PUT) are retried through the restart window;
// a POST, PATCH or DELETE is never resent, since the first one may have landed.

import { mayBeRestart } from "./api-cache";
import { mainScript } from "./version-check";
import { desktopOn, desktopStore } from "@/lib/desktop";

const SAFE_METHODS = new Set(["GET", "HEAD", "PUT"]);
const DELAYS_MS = [500, 1000, 2000, 3000, 4000, 5000]; // ~15s, longer than a restart

const wait = (ms: number, signal?: AbortSignal | null) => new Promise<void>((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});

export function installRestartRetry(): void {
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    // A Request object's body can only be read once; only plain bodies are resent.
    const resendable = url.origin === location.origin && SAFE_METHODS.has(method)
      && !(input instanceof Request && input.body) && (init?.body == null || typeof init.body === "string");
    if (!resendable) return original(input, init);
    for (let attempt = 0; ; attempt++) {
      const last = attempt >= DELAYS_MS.length;
      try {
        const res = await original(input, init);
        if (last || !mayBeRestart(res.status, res.headers)) return res;
      } catch (e) {
        // A TypeError is a dropped connection; an abort is the caller's choice.
        if (last || !(e instanceof TypeError) || init?.signal?.aborted) throw e;
      }
      await wait(DELAYS_MS[attempt]!, init?.signal);
    }
  };
}

// Every build empties /dist, so a tab opened before a deploy still points its
// lazy panes (office settings, notes editor, charts) at chunk files that are
// gone. The import fails and the click does nothing. Reload onto the new build
// instead, at most once a minute so a real outage can't loop. The page opens
// from the service worker's saved shell, so refresh that first, or the reload
// would land on the same old build. A download that failed on a bad line while
// the build is unchanged is not a reason to reload under the user: the next
// click fetches it again.
export function installStaleChunkReload(): void {
  window.addEventListener("vite:preloadError", (e) => {
    try {
      const last = Number(sessionStorage.getItem("stale-chunk-reload") || 0);
      if (Date.now() - last < 60_000) return;
    } catch { /* storage blocked: still reload once */ }
    e.preventDefault();
    void (async () => {
      const running = mainScript(document);
      let latest: string | null = null;
      try {
        const res = await fetch("/", { cache: "no-cache", headers: { accept: "text/html" } });
        if (res.ok) latest = mainScript(new DOMParser().parseFromString(await res.text(), "text/html"));
      } catch { return; /* offline: nothing newer to reload onto */ }
      if (running && latest === running) return;   // same build: the line dropped a download
      try { sessionStorage.setItem("stale-chunk-reload", String(Date.now())); } catch { /* ignore */ }
      // With other windows open a reload would take whatever he's typing in them, so he's told and picks the moment.
      if (desktopOn() && desktopStore.getState().desk.wins.length > 1) { window.dispatchEvent(new CustomEvent("mana-new-version")); return; }
      location.reload();
    })();
  });
}
