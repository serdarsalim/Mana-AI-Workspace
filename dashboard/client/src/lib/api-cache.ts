// A tab should open on what it showed last time, not on a spinner. The link to
// the server is slow (~260ms round trip, ~170KB/s), so a pane that waits on the
// network feels broken even though the server answers in 2ms. This keeps the
// cockpit's own JSON GETs, in memory and in localStorage, under rules that keep
// edits, refreshes and polling exactly as they were:
//
// - A cached copy is served only while a pane is opening, and only to the pane
//   that reads that URL: for about 6s from the pane's first read, ended early by
//   any click, key or scroll, or a write to its data. Every other GET goes to
//   the network and refreshes the cache, but gets the copy if the server
//   hasn't answered in 3s (the answer still lands in the cache).
// - A served copy is always revalidated. If the server's answer differs, a
//   `mana-cache-stale` event asks the shell to re-mount the pane, unless the
//   user has touched the page since it opened.
// - On the desktop (lib/desktop.ts) several panes are open side by side, each
//   in a window: every one has its own opening, and a click or a key counts
//   for the window it landed in.
// - A write to /api/<segment> drops what that segment's pane has cached.
// - Stored copies belong to one login. They aren't served until /api/me
//   belong to the last person /api/me confirmed on this browser, and are
//   served at once on the next open; a different login wipes them and reloads.
// - With the server unreachable, every cached read is served from the copy
//   (not just a pane's opening reads), writes are refused with a clear answer,
//   and a `mana-connection` event lets the status pill say "Offline · synced".

import { openMirror } from "./idb-kv";

// Cache bookkeeping counts string length. The copies live in IndexedDB
// (lib/idb-kv.ts), which holds hundreds of MB; only if it's unavailable do
// they fall back to localStorage, ~5MB for all of Mana as UTF-16.
const MAX_BODY = 4_000_000;
const MAX_TOTAL = 60_000_000;
const LS_MAX_BODY = 200_000;
const LS_MAX_TOTAL = 1_500_000;
// A pane's mount reads come from the copy for this long after its first read
// (a chain like the notes list, then the editor's code, then a note, takes a
// few seconds on a slow line), or until the first click, key or scroll.
const WINDOW_MS = 6_000;
// A read that isn't served from the copy (a poll, a click's follow-up) waits
// this long for the server, then gets the copy while the answer still lands.
const FALLBACK_MS = 3_000;
// A pane can mount well after the route changes (an owner-only pane waits on
// /api/me, a lazy chunk downloads on a cold link), so the window's clock starts
// at its first read. It waits this long for one.
const ARM_MS = 30_000;
const FRESH_MS = 5_000;       // younger than this: served without asking again
const WARM_FRESH_MS = 300_000; // the warm-up skips what this session already has
const PREFIX = "mana.api:";
const LOGIN_KEY = "mana.api.login";

// First path segment → the pane that reads it on mount. "*" marks small
// shared reads (who am I, settings) that any opening pane may take from cache.
// Anything not listed here is never cached. Publisher isn't: its drafts arrive
// in the list and are saved whole, so a stale one typed into would overwrite
// newer text.
const SEGMENT_OWNER = new Map(Object.entries({
  goals: "goals", week: "goals", ideas: "goals", "north-stars": "goals",
  grocery: "grocery", finance: "finance", circle: "circle", learn: "learn", "been-to": "been-to",
  office: "office", projects: "office", clients: "office", inbox: "office", bus: "office", members: "members",
  newsroom: "newsroom", notes: "canvas",
  // Small shared reads the shell makes on every open, whatever pane shows.
  me: "*", settings: "*", "nav-order": "*", tools: "*", threads: "*", notifications: "*",
}));
// The planner's writes go to segments it never reads.
const WRITE_OWNER = new Map(Object.entries({ "key-results": "goals", commitments: "goals", planner: "goals" }));
// Each shows the other's: a client the names and roles people have in Circles, somebody's profile the clients they're at.
const ALSO_SHOWN = new Map(Object.entries({ circle: "clients", clients: "circle" }));
// The inbox route renders the Projects pane.
const PANE_ALIAS: Record<string, string> = { inbox: "office" };
const NEVER: RegExp[] = [
  // Saved whole on every edit, like Publisher's drafts.
  // Note bodies keep their own copy, read-only until the fresh one lands (notes/companion-notes.ts).
  /^\/api\/notes\/(files\/|search|trash)/,
  // A chat's messages: big, and a live conversation must never show stale.
  /^\/api\/threads\/\d+/,
  // The office's live shift.
  /^\/api\/newsroom\/(status|rows|entries|desks)/,
];
// Writes that only report what's on screen.
const QUIET_WRITES: RegExp[] = [/^\/api\/circle\/focus$/];

export function segmentOf(path: string): string {
  return path.split(/[/?#]/)[2] ?? "";
}

// The cache key for a same-origin path, or null when it must never be cached.
export function cacheKeyFor(path: string): string | null {
  const url = new URL(path, "http://cockpit");
  const key = url.pathname + url.search;
  if (!url.pathname.startsWith("/api/") || !SEGMENT_OWNER.has(segmentOf(key))) return null;
  return NEVER.some((re) => re.test(key)) ? null : key;
}

export function ownerOf(key: string): string | null {
  return SEGMENT_OWNER.get(segmentOf(key)) ?? null;
}

export interface KeyValueStore {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface Entry { body: string; type: string; at: number }
/** One pane's opening: the short time its reads may come from the copy. */
interface OpeningWindow { id: number; openedAt: number; firstReadAt: number | null; closed: boolean }
interface Limits { maxBody: number; maxTotal: number; windowMs: number; armMs: number }

const encode = (e: Entry) => `${e.at}\n${e.type}\n${e.body}`;
function decode(raw: string): Entry | null {
  const a = raw.indexOf("\n"), b = raw.indexOf("\n", a + 1);
  const at = Number(raw.slice(0, a));
  return a > 0 && b > a && Number.isFinite(at) ? { at, type: raw.slice(a + 1, b), body: raw.slice(b + 1) } : null;
}

// The pure half: entries, caps, the opening window and the login check. No
// fetch, no DOM, so it runs under node in api-cache.test.ts.
export class ApiCacheCore {
  private mem = new Map<string, Entry>();
  private sizes = new Map<string, number>(); // oldest first
  private total = 0;
  private session = new Set<string>(); // fetched by this page, so this person's
  private storedLogin: string | null = null;
  private confirmed: string | null = null;
  /** By pane, "" while no pane is known (the shell's first paint). The last one opened is last. */
  private openings = new Map<string, OpeningWindow>();
  private limits: Limits;
  openId = 0;

  constructor(
    private store: KeyValueStore | null,
    private now: () => number = Date.now,
    limits: Partial<Limits> = {},
  ) {
    this.limits = { maxBody: MAX_BODY, maxTotal: MAX_TOTAL, windowMs: WINDOW_MS, armMs: ARM_MS, ...limits };
    this.storedLogin = this.read(LOGIN_KEY);
    const found: Array<[string, number, number]> = [];
    for (const key of this.storedKeys()) {
      if (!cacheKeyFor(key)) {
        this.remove(PREFIX + key);
        continue;
      }
      const entry = decode(this.read(PREFIX + key) ?? "");
      if (entry) found.push([key, entry.at, entry.body.length]);
      else this.remove(PREFIX + key);
    }
    for (const [key, , size] of found.sort((x, y) => x[1] - y[1])) { this.sizes.set(key, size); this.total += size; }
    this.trim(null);
  }

  get size(): number { return this.total; }

  // A pane is opening: for a moment its reads may come from the cache. It takes the place of whatever was open, or on the
  // desktop opens alongside it.
  openPane(pane: string | null, alongside = false): number {
    const name = pane ? PANE_ALIAS[pane] ?? pane : "";
    if (alongside) this.openings.delete(name); else this.openings.clear();
    this.openings.set(name, { id: ++this.openId, openedAt: this.now(), firstReadAt: null, closed: false });
    return this.openId;
  }
  /** The person touched the page (or, with several open, this one). */
  closeWindow(pane?: string): void {
    for (const [name, o] of this.openings) if (pane === undefined || name === (PANE_ALIAS[pane] ?? pane)) o.closed = true;
  }
  /** The opening a read belongs to: its pane's own, or for a shared read the last one opened. */
  private openingOf(key: string): OpeningWindow | undefined {
    const owner = ownerOf(key);
    // Shared reads may be served before any pane is known (the shell's first paint).
    return owner === "*" ? [...this.openings.values()].at(-1) : owner == null ? undefined : this.openings.get(owner);
  }
  openIdOf(key: string): number { return this.openingOf(key)?.id ?? this.openId; }
  // Asked once per GET, so the pane's first read starts the clock.
  mayServe(key: string): boolean {
    const o = this.openingOf(key);
    if (!o || o.closed) return false;
    const now = this.now();
    if (o.firstReadAt == null) {
      if (now - o.openedAt > this.limits.armMs) return false;
      o.firstReadAt = now;
    }
    return now - o.firstReadAt < this.limits.windowMs;
  }

  get(key: string): Entry | null {
    const hit = this.mem.get(key);
    if (hit) return hit;
    const raw = this.read(PREFIX + key);
    const entry = raw == null ? null : decode(raw);
    if (!entry) return null;
    this.mem.set(key, entry);
    if (!this.sizes.has(key)) { this.sizes.set(key, entry.body.length); this.total += entry.body.length; } // another tab wrote it
    return entry;
  }
  // Fetched this session, or stored by the last person /api/me confirmed here
  // (unless /api/me has since named someone else).
  trusted(key: string): boolean {
    return this.session.has(key) || (this.storedLogin != null && (this.confirmed ?? this.storedLogin) === this.storedLogin);
  }

  set(key: string, body: string, type: string): void {
    this.drop(key);
    if (body.length > this.limits.maxBody) return;
    const entry = { body, type, at: this.now() };
    this.mem.set(key, entry);
    this.sizes.set(key, body.length);
    this.total += body.length;
    this.session.add(key);
    this.trim(key);
    // The quota is shared with the rest of Mana: make a little room, then give up on persisting.
    for (let tries = 0; this.store && tries < 4; tries++) {
      try { this.store.setItem(PREFIX + key, encode(entry)); return; } catch (e) {
        if (!isQuotaError(e)) { this.store = null; return; }
        const oldest = this.oldest(key);
        if (oldest == null) return;
        this.drop(oldest);
      }
    }
  }
  drop(key: string): void {
    this.mem.delete(key);
    this.session.delete(key);
    const size = this.sizes.get(key);
    if (size != null) { this.total -= size; this.sizes.delete(key); }
    this.remove(PREFIX + key);
  }

  // A non-GET to `path` went out: its pane's cached reads are no longer
  // trustworthy, and if that pane is opening, its window ends. A write
  // elsewhere (the owl, settings) leaves the opening pane alone.
  invalidate(path: string): void {
    const seg = segmentOf(path);
    const owner = WRITE_OWNER.get(seg) ?? SEGMENT_OWNER.get(seg);
    this.clear((key) => {
      const s = segmentOf(key);
      return s === seg || s === ALSO_SHOWN.get(seg) || (owner != null && owner !== "*" && SEGMENT_OWNER.get(s) === owner);
    });
    const o = owner != null && owner !== "*" ? this.openings.get(owner) : undefined;
    if (o) o.closed = true;
  }

  // /api/me answered with `login`. True when it isn't who stored the copies,
  // so anything already served from them was someone else's.
  confirm(login: string): boolean {
    const someoneElse = this.storedLogin != null && this.storedLogin !== login;
    if (this.confirmed != null && this.confirmed !== login) this.clear(() => true); // someone else, mid-session
    else if (this.storedLogin !== login) this.clear((key) => !this.session.has(key)); // stored by someone else
    this.confirmed = login;
    if (this.storedLogin !== login) {
      this.storedLogin = login;
      try { this.store?.setItem(LOGIN_KEY, login); } catch { /* memory still knows */ }
    }
    return someoneElse;
  }

  private clear(match: (key: string) => boolean): void {
    for (const key of new Set([...this.sizes.keys(), ...this.mem.keys(), ...this.storedKeys()])) if (match(key)) this.drop(key);
  }
  private trim(keep: string | null): void {
    while (this.total > this.limits.maxTotal) {
      const oldest = this.oldest(keep);
      if (oldest == null) return;
      this.drop(oldest);
    }
  }
  private oldest(except: string | null): string | null {
    for (const key of this.sizes.keys()) if (key !== except) return key;
    return null;
  }

  // Storage can be missing or throw (private mode, blocked site data): fall back to memory.
  private read(key: string): string | null {
    try { return this.store?.getItem(key) ?? null; } catch { this.store = null; return null; }
  }
  private remove(key: string): void {
    try { this.store?.removeItem(key); } catch { this.store = null; }
  }
  private storedKeys(): string[] {
    const keys: string[] = [];
    try {
      for (let i = 0; this.store && i < this.store.length; i++) {
        const k = this.store.key(i);
        if (k?.startsWith(PREFIX)) keys.push(k.slice(PREFIX.length));
      }
    } catch { this.store = null; }
    return keys;
  }
}

function isQuotaError(e: unknown): boolean {
  const name = (e as { name?: unknown } | null)?.name;
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED";
}

// ── The fetch wrapper (browser only) ─────────────────────────────────────────


interface Fetched { status: number; type: string; body: string }
interface Watch { pending: number; differed: boolean; timer?: ReturnType<typeof setTimeout> }

let core: ApiCacheCore | null = null;
let original: typeof fetch = (...args) => fetch(...args);
let generation = 0; // bumped by every write; a read that spans one isn't stored
let busy = 0;
let lastSettled = 0;
// The openings still on screen, and whether the person has touched each since: only an untouched one is mounted again.
const onScreen = new Map<number, { pane: string | null; touched: boolean }>();
let identityKnown: (ok: boolean) => void = () => undefined;
let identity: Promise<boolean> = Promise.resolve(false);
const inflight = new Map<string, Promise<Fetched | null>>();
const watches = new Map<number, Watch>();

// Reachability. Offline only after a request actually failed (restart-retry
// has already ridden out a deploy's restart by then); any answer under 500
// brings it back. While offline a probe asks every PROBE_MS.
const LAST_SYNC_KEY = "mana.sync.last";
const PROBE_MS = 15_000;
let offline = false;
let lastSync: number | null = null;
let lastSyncSaved = 0;
let probeTimer: ReturnType<typeof setInterval> | undefined;
let probing = false;
let meConfirmed = false;
let servedBeforeMe = false;

export function connectionState(): { offline: boolean; lastSync: number | null } {
  return { offline, lastSync };
}

function setReachable(ok: boolean): void {
  if (ok) {
    lastSync = Date.now();
    if (lastSync - lastSyncSaved > 10_000) {
      lastSyncSaved = lastSync;
      try { localStorage.setItem(LAST_SYNC_KEY, String(lastSync)); } catch { /* memory still knows */ }
    }
  }
  if (ok) setSignedOut(false);
  if (offline === !ok) return;
  offline = !ok;
  clearInterval(probeTimer);
  if (offline) {
    void checkSignedOut();
    probeTimer = setInterval(() => {
      if (probing) return; // restart-retry can hold one for ~15s
      probing = true;
      void original("/api/me", { cache: "no-store" }).catch(() => checkSignedOut()).finally(() => { probing = false; });
    }, PROBE_MS);
  }
  window.dispatchEvent(new CustomEvent("mana-connection", { detail: { offline, lastSync } }));
}

// Behind Cloudflare Access an expired sign-in doesn't look like an error: every
// /api request is redirected to Cloudflare's login page, which fetch can't
// follow, so it fails like a dead server. Asked without following redirects,
// the answer tells the two apart, and the pill offers "Sign in" instead of
// "Offline" (the saved shell never reaches the login page on its own).
let signedOut = false;
export function isSignedOut(): boolean { return signedOut; }
function setSignedOut(v: boolean): void {
  if (signedOut === v) return;
  signedOut = v;
  window.dispatchEvent(new CustomEvent("mana-signin", { detail: { signedOut } }));
}
async function checkSignedOut(): Promise<void> {
  try {
    const res = await fetch("/api/me", { cache: "no-store", redirect: "manual" });
    setSignedOut(res.type === "opaqueredirect" || res.status === 401);
  } catch { /* plainly unreachable */ }
}

// Slow-request log: any /api request still waiting after SLOW_MS, or failing,
// leaves a line in localStorage (last NET_LOG_MAX). Any tab on this origin can
// read it, so a hang in the installed app can be traced from a normal tab.
const NET_LOG_KEY = "mana.netlog";
const NET_LOG_MAX = 60;
const SLOW_MS = 8_000;
function netLog(line: Record<string, unknown>): void {
  try {
    const log = JSON.parse(localStorage.getItem(NET_LOG_KEY) || "[]") as unknown[];
    log.push({ at: new Date().toISOString(), app: matchMedia("(display-mode: standalone)").matches, seen: document.visibilityState, ...line });
    localStorage.setItem(NET_LOG_KEY, JSON.stringify(log.slice(-NET_LOG_MAX)));
  } catch { /* diagnostics only */ }
}

/** Set by Mana on an answer about a service behind it (the WhatsApp watcher, dashboard/src/lib/whatsapp.ts). */
export const UPSTREAM_HEADER = "x-mana-upstream";

/** An answer shows Mana can be reached, except a 502-504 from the road (Cloudflare, Tailscale) or a dead server. A
 * 502-504 Mana sent itself, saying the WhatsApp watcher is down or stuck, shows Mana is there: without this the
 * cockpit went offline (writes refused) whenever the watcher was down. */
export function reachableBy(status: number, headers: Pick<Headers, "has">): boolean {
  return status < 502 || status > 504 || headers.has(UPSTREAM_HEADER);
}
/** Could this answer be a restart, worth asking again (restart-retry)? A 502-504 Mana sent itself won't change by asking:
 * the page says what's wrong at once. The WhatsApp watcher restarts with a deploy, so its own is asked again. */
export function mayBeRestart(status: number, headers: Pick<Headers, "get">): boolean {
  return status >= 502 && status <= 504 && headers.get(UPSTREAM_HEADER) !== "mana";
}

// Every /api request goes through here, so every answer (or failure) updates reachability.
function watched(raw: typeof fetch): typeof fetch {
  return (input, init) => {
    let path = "";
    try { path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname; } catch { /* not a URL we know */ }
    const p = raw(input, init);
    if (!path.startsWith("/api/") || path === "/api/live") return p;
    const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    const started = Date.now();
    let slow = false;
    const timer = setTimeout(() => { slow = true; netLog({ path, method, still_waiting_ms: SLOW_MS }); }, SLOW_MS);
    return p.then(
      (res) => {
        clearTimeout(timer);
        if (slow || (res.status >= 500 && !res.headers.has(UPSTREAM_HEADER))) netLog({ path, method, ms: Date.now() - started, status: res.status });
        setReachable(reachableBy(res.status, res.headers));
        return res;
      },
      (e) => {
        clearTimeout(timer);
        if (!init?.signal?.aborted) netLog({ path, method, ms: Date.now() - started, error: String(e) });
        if (e instanceof TypeError && !init?.signal?.aborted) setReachable(false);
        throw e;
      },
    );
  };
}

// What a write gets while the server is unreachable: an error the panes
// already know how to show, sent without touching the network.
function refusedWrite(): Response {
  window.dispatchEvent(new CustomEvent("mana-write-refused"));
  return new Response(JSON.stringify({ error: "Mana's server can't be reached, so this wasn't saved." }), {
    status: 503,
    headers: { "content-type": "application/json" },
  });
}

/** What's behind this path changed without a write of its own (a chat turn made a chat): the next read asks the server. */
export function forgetCopies(path: string): void {
  core?.invalidate(path);
  generation++;
}

export async function installApiCache(): Promise<void> {
  if (core) return;
  let store: KeyValueStore | null = await openMirror("mana.api");
  let limits: Partial<Limits> = {};
  if (!store) {
    try { store = window.localStorage; void store.length; limits = { maxBody: LS_MAX_BODY, maxTotal: LS_MAX_TOTAL }; } catch { store = null; }
  }
  core = new ApiCacheCore(store, Date.now, limits);
  try { lastSync = Number(localStorage.getItem(LAST_SYNC_KEY)) || null; } catch { lastSync = null; }
  original = watched(window.fetch.bind(window));
  identity = new Promise((resolve) => { identityKnown = resolve; });
  lastSettled = Date.now();
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
    window.addEventListener(type, onInteract, { capture: true, passive: true });
  }
  window.fetch = cachedFetch;
  core.openPane(null);
  // Asked first, so stored copies can be trusted by the time panes mount.
  void background("/api/me", "/api/me").finally(() => identityKnown(false));
}

// The shell calls this whenever the visible pane changes, or on the desktop when a window mounts its page (alongside:
// the others stay open). Returns the id the matching `mana-cache-stale` event will carry.
export function paneOpening(pane: string | null, alongside = false): number {
  if (!core) return 0;
  for (const [id, o] of onScreen) if (!alongside || o.pane === pane) onScreen.delete(id);
  const id = core.openPane(pane, alongside);
  onScreen.set(id, { pane, touched: false });
  return id;
}

// Resolves once no /api request has been waiting for `quietMs`.
export async function whenApiQuiet(quietMs: number): Promise<void> {
  for (;;) {
    const left = quietMs - (Date.now() - lastSettled);
    if (busy === 0 && left <= 0) return;
    await new Promise((r) => setTimeout(r, Math.max(100, left)));
  }
}

// Fetch `path` into the cache at low priority unless this session already has
// it. Returns the body, for a warm-up step that needs to read it.
export async function warmApi(path: string): Promise<string | null> {
  const key = core ? cacheKeyFor(path) : null;
  if (!core || !key) return null;
  const have = core.get(key);
  if (have && core.trusted(key) && Date.now() - have.at < WARM_FRESH_MS) return have.body;
  const got = await background(key, key, undefined, "low");
  return got?.status === 200 ? got.body : null;
}

// A click, a key or a scroll. With one pane it means that pane. On the desktop it means the window it landed in; a key
// pressed with nothing focused goes to the page in front, and the Dock, the bars and the chat are nobody's page.
function onInteract(e: Event): void {
  let pane: string | undefined;
  if (document.documentElement.hasAttribute("data-desktop")) {
    const at = e.target instanceof Element && e.target !== document.body ? e.target.closest("[data-pane]") : e.type === "keydown" ? document.querySelector("[data-pane][data-front]") : null;
    pane = at?.getAttribute("data-pane") ?? "";
  }
  for (const o of onScreen.values()) if (pane === undefined || o.pane === pane) o.touched = true;
  core?.closeWindow(pane);
}

function track<T>(p: Promise<T>): Promise<T> {
  busy++;
  const done = () => { busy--; lastSettled = Date.now(); };
  p.then(done, done);
  return p;
}

async function cachedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const c = core!;
  let url: URL;
  try { url = new URL(input instanceof Request ? input.url : String(input), location.href); } catch { return original(input, init); }
  if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return original(input, init);
  const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method !== "GET" && method !== "HEAD") return write(url.pathname, () => original(input, init));
  const plain = method === "GET" && !(input instanceof Request) && init?.body == null
    && init?.cache !== "no-store" && init?.cache !== "reload" && init?.cache !== "no-cache";
  const key = plain ? cacheKeyFor(url.pathname + url.search) : null;
  if (!key) return track(original(input, init));
  // Offline, every cached read is served from the copy, not only a pane's opening reads.
  const entry = c.mayServe(key) || offline ? c.get(key) : null;
  if (!entry) return foreground(key, input, init);
  const openId = c.openIdOf(key);
  if (c.trusted(key) && !meConfirmed) servedBeforeMe = true;
  if (c.trusted(key) && Date.now() - entry.at < FRESH_MS) return respond(entry.body, entry.type);
  const fresh = background(key, key, init);
  if (c.trusted(key)) { watch(openId, fresh, entry.body); return respond(entry.body, entry.type); }
  // Stored on an earlier visit: wait for /api/me to vouch for it, or for the
  // network, whichever answers first.
  const netFirst = await Promise.race([identity.then(() => false), fresh.then((r) => r != null)]);
  if (!netFirst) {
    await identity;
    const still = c.trusted(key) ? c.get(key) : null;
    if (still) {
      if (still.body === entry.body) watch(openId, fresh, still.body);
      return respond(still.body, still.type);
    }
  }
  const got = await fresh;
  if (got) return respond(got.body, got.type, got.status, false);
  throw new TypeError("Failed to fetch");
}

function respond(body: string, type: string, status = 200, copy = true): Response {
  const empty = status === 204 || status === 205 || status === 304;
  const headers: Record<string, string> = type ? { "content-type": type } : {};
  if (copy) headers["x-mana-copy"] = "1"; // served from this Mac's copy, not the server
  return new Response(empty ? null : body, { status, headers });
}

// The caller's own request, untouched; a clone of the answer fills the cache.
function foreground(key: string, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const gen = generation;
  let copied: (r: Fetched | null) => void = () => undefined;
  const copy = new Promise<Fetched | null>((resolve) => { copied = resolve; });
  if (!inflight.has(key)) join(key, copy);
  // The server can't answer: the last copy beats an error.
  const fallback = (): Response | null => {
    const have = core!.get(key);
    return have && core!.trusted(key) ? respond(have.body, have.type) : null;
  };
  const net = track(original(input, init)).then(
    (res) => {
      if (res.status >= 502 && res.status <= 504) { const f = fallback(); if (f) { copied(null); return f; } }
      capture(key, res.clone(), gen).then(copied, () => copied(null));
      return res;
    },
    (e) => {
      copied(null);
      const f = init?.signal?.aborted ? null : fallback();
      if (f) return f;
      throw e;
    },
  );
  // A slow line: after FALLBACK_MS the copy beats waiting. The request keeps
  // going and refreshes the copy for the next read.
  if (!core!.get(key) || !core!.trusted(key)) return net;
  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      const f = fallback();
      if (f && !settled) { settled = true; resolve(f); }
    }, FALLBACK_MS);
    net.then(
      (res) => { clearTimeout(timer); if (!settled) { settled = true; resolve(res); } },
      (e) => { clearTimeout(timer); if (!settled) { settled = true; reject(e); } },
    );
  });
}

// A request of our own (revalidation, warm-up), shared with any identical one in flight.
function background(key: string, path: string, init?: RequestInit, priority?: "low"): Promise<Fetched | null> {
  const running = inflight.get(key);
  if (running) return running;
  const gen = generation;
  const req = { headers: init?.headers, credentials: init?.credentials, ...(priority ? { priority } : {}) } as RequestInit;
  const p = track(original(path, req)).then((res) => capture(key, res, gen), () => null);
  join(key, p);
  return p;
}

function join(key: string, p: Promise<Fetched | null>): void {
  inflight.set(key, p);
  void p.then(() => { if (inflight.get(key) === p) inflight.delete(key); });
}

async function capture(key: string, res: Response, gen: number): Promise<Fetched> {
  const type = res.headers.get("content-type") || "";
  const body = await res.text();
  const c = core!;
  if (res.status === 200 && type.includes("json") && gen === generation) c.set(key, body, type);
  else if (res.status >= 400 && res.status < 500) c.drop(key); // gone or no longer allowed
  if (key === "/api/me" && res.status === 200) {
    try {
      const login = (JSON.parse(body) as { login?: unknown }).login;
      if (typeof login === "string" && login) {
        const someoneElse = c.confirm(login);
        meConfirmed = true;
        identityKnown(true);
        // The page painted from another person's copy: start over on this one's.
        if (someoneElse && servedBeforeMe) location.reload();
      }
    } catch { /* not a user */ }
  }
  return { status: res.status, type, body };
}

function write(path: string, send: () => Promise<Response>): Promise<Response> {
  if (QUIET_WRITES.some((re) => re.test(path))) return track(send());
  if (offline) return Promise.resolve(refusedWrite());
  const c = core!;
  const settle = () => { c.invalidate(path); generation++; };
  settle();
  const p = track(send());
  p.then(settle, settle);
  // The server went away mid-write: same answer as a refused one.
  return p.catch((e) => {
    if (e instanceof TypeError && offline) return refusedWrite();
    throw e;
  });
}

// Collect a pane's revalidations and report once, after the last one lands, if
// any of them changed what the pane was shown.
function watch(openId: number, fresh: Promise<Fetched | null>, served: string): void {
  let w = watches.get(openId);
  if (!w) { w = { pending: 0, differed: false }; watches.set(openId, w); }
  const it = w;
  it.pending++;
  clearTimeout(it.timer);
  void fresh.then((got) => {
    // A 5xx is a passing hiccup, not news: re-mounting on it would only serve the same copy again.
    if (got && (got.status === 200 ? got.body !== served : got.status >= 400 && got.status < 500)) it.differed = true;
    if (--it.pending > 0) return;
    if (!it.differed) { watches.delete(openId); return; }
    // A pane's follow-up reads (the list, then the open item) get a moment to join in.
    it.timer = setTimeout(() => {
      if (it.pending > 0) return;
      watches.delete(openId);
      if (onScreen.get(openId)?.touched === false) window.dispatchEvent(new CustomEvent("mana-cache-stale", { detail: { openId } }));
    }, 150);
  });
}
