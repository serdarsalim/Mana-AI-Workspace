import "./styles/main.css";
import { registerLucideIcons } from "./components/lucide-icons";
// Start-up pieces ship inside this file, not as separate downloads: on a lossy
// line one failed download of a 1KB file (version-check, 2026-11-25) threw out
// of boot() and left the page without its service worker, offline pill and
// update check.
import { installRestartRetry, installStaleChunkReload } from "./lib/restart-retry";
import { installApiCache } from "./lib/api-cache";
import { installOpenListKeys } from "./lib/open-list-keys";
import { startStatusPill } from "./lib/status-pill";
import { startVersionCheck } from "./lib/version-check";

// Register Lucide icons globally so <sc-icon name="lucide-*"> works
// anywhere (goal modal pickers, future surfaces). Used to be wired via
// north-stars-section, which is no longer mounted.
registerLucideIcons();
installOpenListKeys();

async function boot() {
  if (import.meta.env.VITE_DEMO) {
    // The public website: no server, no LLM, no DB. Its extension starts the mock API and mounts the app
    // (lib/site.ts); without one, the app mounts on its own and finds no server.
    const { SITE } = await import("./lib/site");
    if (SITE) await SITE.boot();
    else await import("./mana-app");
    return;
  }

  // Ride out cockpit restarts instead of surfacing 502s (see restart-retry.ts),
  // then let panes open on their last-seen data (see api-cache.ts).
  installRestartRetry();
  installStaleChunkReload();
  await installApiCache();

  // Service worker: the page opens from this device (see public/sw.js). First,
  // so nothing later can keep it from starting. Built cockpit only; under the
  // Vite dev server it would cache hot-reload modules.
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Fails silently if SW can't register (e.g. non-HTTPS in dev)
    });
  }

  // Offline and new-version pills, and the check that feeds the second.
  startStatusPill();
  if (import.meta.env.PROD) startVersionCheck();

  await import("./mana-app");
}

void boot();
