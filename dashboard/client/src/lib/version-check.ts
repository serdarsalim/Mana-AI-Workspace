// The page opens from the service worker's saved shell (public/sw.js), so right
// after a deploy this tab runs the previous build. Ask the server for "/" now
// and then; when it names a different main script, a new build is out and the
// status pill offers a reload. The service worker saves that fresh "/" as it
// passes, so the reload opens straight onto the new build.

const FIRST_CHECK_MS = 4_000;
const EVERY_MS = 30 * 60_000;
const ON_FOCUS_MIN_GAP_MS = 2 * 60_000;

export function mainScript(doc: Document): string | null {
  return doc.querySelector<HTMLScriptElement>('script[type="module"][src*="/dist/assets/"]')?.getAttribute("src") ?? null;
}

export function startVersionCheck(): void {
  const running = mainScript(document);
  if (!running) return; // dev server (Vite) or an unexpected page: nothing to compare
  let lastCheck = 0;
  let found = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const check = async () => {
    if (found) return;
    lastCheck = Date.now();
    try {
      const res = await fetch("/", { cache: "no-cache", headers: { accept: "text/html" } });
      if (!res.ok) return;
      const latest = mainScript(new DOMParser().parseFromString(await res.text(), "text/html"));
      if (!latest || latest === running) return;
      found = true;
      clearInterval(timer);
      window.dispatchEvent(new CustomEvent("mana-new-version"));
    } catch { /* offline: try again later */ }
  };

  setTimeout(() => void check(), FIRST_CHECK_MS);
  timer = setInterval(() => void check(), EVERY_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - lastCheck > ON_FOCUS_MIN_GAP_MS) void check();
  });
}
