// A small key-value store on IndexedDB, for the copies the cockpit opens from.
//
// localStorage (what the cache used until 2026-11-25) holds ~5MB for the whole
// origin, synchronously, as UTF-16, so the cache was capped at 1.5MB and any
// answer over 200KB was never kept. IndexedDB holds hundreds of MB and doesn't
// block the page. It is asynchronous, so a store is read whole into memory once
// at boot (a few ms for a few MB) and then answers synchronously from memory,
// writing through to the database in the background.

import type { KeyValueStore } from "./api-cache";

const DB = "mana";
const STORE = "kv";

let dbPromise: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("indexedDB blocked"));
  });
  return dbPromise;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

// Every entry whose key starts with `prefix`.
export async function loadPrefix(prefix: string): Promise<Map<string, string>> {
  const db = await open();
  const tx = db.transaction(STORE, "readonly");
  const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
  const out = new Map<string, string>();
  await new Promise<void>((resolve, reject) => {
    const req = tx.objectStore(STORE).openCursor(range);
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return resolve();
      if (typeof c.value === "string") out.set(String(c.key), c.value);
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
  return out;
}

// Writes are coalesced per key and flushed in one transaction a moment later.
const pending = new Map<string, string | null>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
function queue(key: string, value: string | null): void {
  pending.set(key, value);
  flushTimer ??= setTimeout(() => void flush(), 50);
}
export async function flush(): Promise<void> {
  flushTimer = null;
  if (!pending.size) return;
  const batch = [...pending];
  pending.clear();
  try {
    const db = await open();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    for (const [k, v] of batch) { if (v == null) store.delete(k); else store.put(v, k); }
    await done(tx);
  } catch { /* the memory copy still serves this session */ }
}

export function idbSet(key: string, value: string): void { queue(key, value); }
export function idbDelete(key: string): void { queue(key, null); }

// A synchronous store over a memory map, persisted to IndexedDB under `prefix`.
// Keys handed to it already carry the caller's prefix.
export class MirroredStore implements KeyValueStore {
  constructor(private map: Map<string, string>) {}
  get length(): number { return this.map.size; }
  key(i: number): string | null {
    let n = 0;
    for (const k of this.map.keys()) if (n++ === i) return k;
    return null;
  }
  getItem(k: string): string | null { return this.map.get(k) ?? null; }
  setItem(k: string, v: string): void { this.map.set(k, v); queue(k, v); }
  removeItem(k: string): void { if (this.map.delete(k)) queue(k, null); }
}

// Opens the mirror for `prefix`, first moving over any entries an older build
// left in localStorage (freeing that space for everything else). Null when
// IndexedDB is unavailable (private mode, blocked site data).
export async function openMirror(prefix: string, legacyKeys: string[] = []): Promise<MirroredStore | null> {
  try {
    if (typeof indexedDB === "undefined") return null;
    const map = await loadPrefix(prefix);
    try {
      const moved: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith(prefix) || legacyKeys.includes(k))) moved.push(k);
      }
      for (const k of moved) {
        const v = localStorage.getItem(k);
        if (v != null && !map.has(k)) { map.set(k, v); queue(k, v); }
        localStorage.removeItem(k);
      }
    } catch { /* localStorage blocked: nothing to move */ }
    return new MirroredStore(map);
  } catch {
    return null;
  }
}
