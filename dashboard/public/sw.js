// Mana cockpit service worker.
//
// The server is ~250ms away and a cold connection costs ~2.5s before the first
// byte, so the page itself opens from this Mac instead of waiting on it:
//
// - "/" (the app shell) is served from the cache at once, and refreshed from
//   the network in the background on every open. A deploy therefore lands one
//   open later; the page's own version check (lib/version-check.ts) fetches "/"
//   too, sees the new build and offers a Reload pill.
// - /dist/assets/* are content-hashed and never change: cache-first, kept here
//   so the shell still runs with the server down.
// - The office's files (/office/*: 3D models, portraits, sprites, decoders) and
//   uploaded pictures (/api/uploads/<uuid>.<ext>) are kept here too. Without
//   them the office couldn't draw on a bad line ("Failed to fetch" on any one
//   of ~40 model files). A file with a ?v= version, a content-hashed name or an
//   upload id never changes: cache-first. The rest (unversioned models,
//   decoders): the saved copy at once, refreshed in the background.
// - The app's own pictures outside the hashed build (/dist/tool-icons/*,
//   /dist/office-avatars/*: sidebar art, the Mana owl): the saved copy at once,
//   refreshed in the background. A picture gets one try and is never asked for
//   again, so without this a page that opened before the line was up (the Mac
//   app reloading right after waking) showed broken icons until a reload.
// - Every other /api/* is never touched here. Data has its own cache
//   (lib/api-cache.ts), which knows about logins, writes and freshness.

const SHELL = 'mana-shell-v2';
const ASSETS = 'mana-assets-v1';
const MEDIA = 'mana-media-v1';
const MAX_MEDIA = 800;
const MAX_ASSETS = 400; // old builds' chunks age out, oldest first

self.addEventListener('install', (e) => {
  e.waitUntil(refreshShell().catch(() => undefined).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== ASSETS && k !== MEDIA).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (UPLOAD.test(url.pathname)) { e.respondWith(mediaFirst(e, req, true)); return; }
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/office/')) {
    const fixed = /^[a-f0-9]{8,}$/.test(url.searchParams.get('v') || '') || /-[a-f0-9]{12}\.[a-z0-9]+$/.test(url.pathname);
    e.respondWith(mediaFirst(e, req, fixed));
    return;
  }

  if (url.pathname === '/') {
    // Opening Mana: the saved shell now, a fresh one for next time.
    if (req.mode === 'navigate') {
      e.respondWith(shellFirst(e));
      return;
    }
    // The page's version check: always the network, and it refreshes the cache.
    e.respondWith(refreshShell().catch(() => cachedShell().then((hit) => hit || Response.error())));
    return;
  }

  if (url.pathname.startsWith('/dist/assets/')) { e.respondWith(assetFirst(req)); return; }
  if (APP_PICTURE.test(url.pathname)) e.respondWith(mediaFirst(e, req, false));
});

const APP_PICTURE = /^\/dist\/(?!assets\/)[\w./-]+\.(?:webp|png|svg|jpe?g|gif)$/i;

async function cachedShell() {
  const cache = await caches.open(SHELL);
  return cache.match('/', { ignoreSearch: true, ignoreVary: true });
}

async function refreshShell() {
  const res = await fetch(new Request('/', { cache: 'no-cache', credentials: 'same-origin' }));
  const type = res.headers.get('content-type') || '';
  if (res.status === 200 && type.includes('text/html')) {
    const cache = await caches.open(SHELL);
    await cache.put('/', res.clone());
  }
  return res;
}

async function shellFirst(e) {
  const hit = await cachedShell();
  const fresh = refreshShell();
  if (hit) {
    e.waitUntil(fresh.catch(() => undefined));
    return hit;
  }
  return fresh;
}

async function assetFirst(req) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(req, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.status === 200) {
    await cache.put(req, res.clone());
    trim(cache);
  }
  return res;
}

const UPLOAD = /^\/api\/uploads\/[a-f0-9-]{36}\.(?:webp|png|jpe?g|gif)$/i;

// The saved copy at once; a file that can change is refreshed for next time.
// Nothing saved yet: the network, and the answer is kept.
async function mediaFirst(e, req, fixed) {
  const cache = await caches.open(MEDIA);
  const hit = await cache.match(req, { ignoreVary: true });
  const refresh = () => fetch(req).then((res) => {
    if (res.status === 200) {
      const copy = res.clone();
      e.waitUntil(cache.put(req, copy).then(() => trim(cache, MAX_MEDIA)));
    }
    return res;
  });
  if (hit) {
    if (!fixed) e.waitUntil(refresh().catch(() => undefined));
    return hit;
  }
  return refresh();
}

async function trim(cache, max = MAX_ASSETS) {
  try {
    const keys = await cache.keys();
    for (const key of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(key);
  } catch { /* trimming is best-effort */ }
}
