import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiCacheCore, cacheKeyFor, mayBeRestart, reachableBy, type KeyValueStore } from "./api-cache";

class MemoryStore implements KeyValueStore {
  map = new Map<string, string>();
  quota = Infinity;
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) {
    const used = [...this.map].reduce((n, [key, val]) => n + (key === k ? 0 : key.length + val.length), 0);
    if (used + k.length + v.length > this.quota) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
    this.map.set(k, v);
  }
  removeItem(k: string) { this.map.delete(k); }
}

const BLOCKED: KeyValueStore = {
  get length(): number { throw new Error("blocked"); },
  key() { throw new Error("blocked"); },
  getItem() { throw new Error("blocked"); },
  setItem() { throw new Error("blocked"); },
  removeItem() { throw new Error("blocked"); },
};

function clock(start = 1_000) {
  const c = { t: start, now: () => c.t };
  return c;
}

test("a 502-504 means Mana can't be reached, unless Mana sent it about the watcher behind it", () => {
  assert.equal(reachableBy(200, new Headers()), true);
  assert.equal(reachableBy(500, new Headers()), true);
  for (const status of [502, 503, 504]) assert.equal(reachableBy(status, new Headers()), false);
  assert.equal(reachableBy(503, new Headers({ "x-mana-upstream": "whatsapp" })), true);
  assert.equal(reachableBy(504, new Headers({ "x-mana-upstream": "whatsapp" })), true);
});

test("a 502-504 is asked again, unless Mana says it's something behind it that is down", () => {
  assert.equal(mayBeRestart(200, new Headers()), false);
  assert.equal(mayBeRestart(500, new Headers()), false);
  for (const status of [502, 503, 504]) {
    assert.equal(mayBeRestart(status, new Headers()), true);
    assert.equal(mayBeRestart(status, new Headers({ "x-mana-upstream": "whatsapp" })), true);
    assert.equal(mayBeRestart(status, new Headers({ "x-mana-upstream": "mana" })), false);
    assert.equal(reachableBy(status, new Headers({ "x-mana-upstream": "mana" })), true);
  }
});

test("only listed, safe reads get a cache key", () => {
  assert.equal(cacheKeyFor("/api/grocery?list=buy"), "/api/grocery?list=buy");
  assert.equal(cacheKeyFor("/api/notes/files"), "/api/notes/files");
  assert.equal(cacheKeyFor("/api/circle/person/4"), "/api/circle/person/4");
  for (const path of ["/api/live", "/api/uploads/a.png", "/api/notes/files/today.md", "/api/newsroom/status",
    "/api/publisher", "/api/chat", "/api/calendar?week=2026-W48", "/api/calendar/upcoming", "/api/threads/4/messages", "/static/app.js"]) {
    assert.equal(cacheKeyFor(path), null, path);
  }
});

test("removes calendar copies stored by an older client", () => {
  const store = new MemoryStore();
  const key = "mana.api:/api/calendar?week=2026-W48";
  store.setItem(key, "1000\napplication/json\n{}");
  new ApiCacheCore(store);
  assert.equal(store.getItem(key), null);
});

test("a copy is served only while its own pane is opening", () => {
  const c = clock();
  const cache = new ApiCacheCore(null, c.now);
  assert.equal(cache.mayServe("/api/grocery?list=grocery"), false, "nothing opening yet");
  cache.openPane("grocery");
  assert.equal(cache.mayServe("/api/grocery?list=grocery"), true);
  assert.equal(cache.mayServe("/api/me"), true, "shared reads go to any pane");
  assert.equal(cache.mayServe("/api/finance/settings"), false, "another pane's read");
  c.t += 6_500;
  assert.equal(cache.mayServe("/api/grocery?list=grocery"), false, "the window has passed");
  cache.openPane("inbox");
  assert.equal(cache.mayServe("/api/office?lean=1"), true, "the inbox route is the Projects pane");
  cache.closeWindow();
  assert.equal(cache.mayServe("/api/office?lean=1"), false, "a click or a write ends it early");
});

test("the window runs from the pane's first read, not from the route change", () => {
  const c = clock();
  const cache = new ApiCacheCore(null, c.now);
  cache.openPane("office"); // an owner-only pane: it mounts once /api/me answers
  c.t += 8_000;
  assert.equal(cache.mayServe("/api/goals"), false, "another pane's read neither serves nor starts the clock");
  c.t += 2_000;
  assert.equal(cache.mayServe("/api/office?lean=1"), true, "its first read, 10s after the route changed");
  c.t += 1_500;
  assert.equal(cache.mayServe("/api/inbox?lean=1"), true, "the rest of its mount reads");
  c.t += 5_000;
  assert.equal(cache.mayServe("/api/bus/activity"), false, "6s after that first read it's over");

  cache.openPane("been-to");
  c.t += 31_000;
  assert.equal(cache.mayServe("/api/been-to"), false, "a pane that never reads in 30s gets nothing later");
  cache.openPane("been-to");
  c.t += 4_000; // its lazy chunk downloading
  assert.equal(cache.mayServe("/api/me"), true, "a shared read at mount starts the clock too");
  assert.equal(cache.mayServe("/api/been-to"), true);
});

test("on the desktop panes open alongside each other, each with its own window", () => {
  const c = clock();
  const cache = new ApiCacheCore(null, c.now);
  const goals = cache.openPane("goals");
  c.t += 300;
  const notes = cache.openPane("canvas", true);
  assert.equal(cache.mayServe("/api/goals"), true, "the first one is still opening");
  assert.equal(cache.mayServe("/api/notes"), true);
  assert.equal(cache.openIdOf("/api/goals"), goals, "and an answer is told to the pane that asked");
  assert.equal(cache.openIdOf("/api/notes"), notes);
  assert.equal(cache.openIdOf("/api/settings"), notes, "a shared read goes to the last one opened");
  cache.closeWindow("goals");
  assert.equal(cache.mayServe("/api/goals"), false, "touching one window ends only its own");
  assert.equal(cache.mayServe("/api/notes"), true);
  cache.openPane("finance");
  assert.equal(cache.mayServe("/api/notes"), false, "a pane that isn't alongside takes the place of them all");
});

test("only a write to the opening pane's data ends its window", () => {
  const c = clock();
  const cache = new ApiCacheCore(null, c.now);
  cache.openPane("office");
  assert.equal(cache.mayServe("/api/office?lean=1"), true);
  cache.invalidate("/api/companion/turn");
  cache.invalidate("/api/settings");
  assert.equal(cache.mayServe("/api/inbox?lean=1"), true, "the owl or a settings save elsewhere leaves it open");
  cache.invalidate("/api/inbox/3/read");
  assert.equal(cache.mayServe("/api/inbox?lean=1"), false);
});

test("a write drops its pane's reads and nothing else", () => {
  const cache = new ApiCacheCore(new MemoryStore());
  for (const key of ["/api/grocery?list=grocery", "/api/grocery?list=buy", "/api/finance/settings", "/api/goals", "/api/week", "/api/settings"]) {
    cache.set(key, "{}", "application/json");
  }
  cache.invalidate("/api/grocery/12");
  assert.equal(cache.get("/api/grocery?list=grocery"), null);
  assert.equal(cache.get("/api/grocery?list=buy"), null);
  assert.ok(cache.get("/api/finance/settings"));
  cache.invalidate("/api/key-results/5");
  assert.equal(cache.get("/api/goals"), null, "a key result lives inside the goals list");
  assert.equal(cache.get("/api/week"), null);
  assert.ok(cache.get("/api/settings"));
  cache.invalidate("/api/settings");
  assert.equal(cache.get("/api/settings"), null);
  assert.ok(cache.get("/api/finance/settings"), "a shared write leaves pane data alone");
});

test("clients and Circles show each other's data, so a write to one drops both", () => {
  const cache = new ApiCacheCore(new MemoryStore());
  const read = () => { for (const key of ["/api/clients", "/api/circle", "/api/circle/person/4", "/api/goals"]) cache.set(key, "{}", "application/json"); };
  const kept = () => ["/api/clients", "/api/circle", "/api/circle/person/4", "/api/goals"].filter((key) => cache.get(key));
  read();
  cache.invalidate("/api/circle/person/4"); // a role changed in Circles
  assert.deepEqual(kept(), ["/api/goals"]);
  read();
  cache.invalidate("/api/clients/2/people/4"); // what goes to somebody at a client
  assert.deepEqual(kept(), ["/api/goals"]);
});

test("big bodies are skipped and the oldest entries make room", () => {
  const c = clock();
  const store = new MemoryStore();
  const cache = new ApiCacheCore(store, c.now, { maxBody: 10, maxTotal: 25, windowMs: 2_000 });
  cache.set("/api/learn", "x".repeat(11), "application/json");
  assert.equal(cache.get("/api/learn"), null);
  cache.set("/api/goals", "a".repeat(10), "application/json"); c.t++;
  cache.set("/api/week", "b".repeat(10), "application/json"); c.t++;
  cache.set("/api/goals", "c".repeat(10), "application/json"); c.t++; // refreshed: now the newest
  cache.set("/api/ideas", "d".repeat(10), "application/json");
  assert.equal(cache.get("/api/week"), null, "the oldest went first");
  assert.equal(cache.get("/api/goals")?.body, "c".repeat(10));
  assert.equal(cache.size, 20);
  cache.set("/api/goals", "e".repeat(11), "application/json");
  assert.equal(cache.get("/api/goals"), null, "a body that grew too big replaces nothing");
  assert.equal(store.getItem("mana.api:/api/goals"), null);
});

test("a full browser quota evicts old entries instead of failing", () => {
  const store = new MemoryStore();
  store.quota = 80;
  const cache = new ApiCacheCore(store);
  cache.set("/api/goals", "a".repeat(30), "application/json");
  cache.set("/api/week", "b".repeat(30), "application/json");
  assert.equal(store.getItem("mana.api:/api/goals"), null);
  assert.ok(store.getItem("mana.api:/api/week"));
});

test("stored copies are trusted at once for the last login, and a new login wipes them", () => {
  const store = new MemoryStore();
  const fresh = new ApiCacheCore(store);
  fresh.set("/api/circle", "{}", "application/json");
  const stranger = new ApiCacheCore(store);
  assert.equal(stranger.trusted("/api/circle"), false, "nobody confirmed on this browser yet");
  store.map.clear();

  const first = new ApiCacheCore(store);
  first.confirm("alex");
  first.set("/api/circle", '{"people":[]}', "application/json");

  const reopened = new ApiCacheCore(store);
  assert.ok(reopened.get("/api/circle"), "survives a reload");
  assert.equal(reopened.trusted("/api/circle"), true, "before /api/me answers: the last person here");
  assert.equal(reopened.confirm("alex"), false, "same person");
  assert.equal(reopened.trusted("/api/circle"), true);

  const guest = new ApiCacheCore(store);
  guest.set("/api/learn", '{"quests":[]}', "application/json"); // fetched by this visitor before /api/me answered
  assert.equal(guest.confirm("guest"), true, "someone else stored the copies");
  assert.equal(guest.get("/api/circle"), null);
  assert.equal(store.getItem("mana.api:/api/circle"), null, "wiped from storage too");
  assert.ok(guest.get("/api/learn"), "the visitor's own reads stay");
  assert.equal(store.getItem("mana.api.login"), "guest");

  guest.confirm("someone-else");
  assert.equal(guest.get("/api/learn"), null, "a change mid-session trusts nothing");
});

test("works in memory when storage is blocked", () => {
  const c = clock();
  const cache = new ApiCacheCore(BLOCKED, c.now);
  cache.confirm("alex");
  cache.set("/api/learn", "{}", "application/json");
  cache.openPane("learn");
  assert.equal(cache.mayServe("/api/learn"), true);
  assert.equal(cache.get("/api/learn")?.body, "{}");
  cache.invalidate("/api/learn/steps/3");
  assert.equal(cache.get("/api/learn"), null);
});

test("shared reads are served before any pane is known; pane reads are not", () => {
  const c = clock();
  const cache = new ApiCacheCore(new MemoryStore(), c.now);
  cache.confirm("alex");
  cache.set("/api/notifications", "{}", "application/json");
  cache.set("/api/goals", "[]", "application/json");
  cache.openPane(null);
  assert.equal(cache.mayServe("/api/notifications"), true);
  assert.equal(cache.mayServe("/api/goals"), false);
  assert.equal(cacheKeyFor("/api/threads"), "/api/threads");
  assert.equal(cacheKeyFor("/api/threads/12/messages"), null, "a chat's messages are never cached");
});
