// The device's copy of each note's text, so a note opens at once even when the
// line to the server is slow or down. Kept in IndexedDB (see idb-kv.ts), read
// into memory once, shared by the notes pane and the boot prefetch.
//
// Each copy carries the server version its text started from. The editor sends
// that version with every save, and the server refuses a save made on an older
// version, so editing straight from a stale copy can never overwrite newer text.

import { openMirror, type MirroredStore } from "./idb-kv";

const PREFIX = "mana.note:";

/** unsaved: typed here and not yet confirmed saved; such a copy is never replaced quietly. */
export type NoteCopy = { content: string; version?: string; unsaved?: boolean };

class NoteCopies {
  private mem = new Map<string, NoteCopy>();
  private store: MirroredStore | null = null;
  private opened = false;
  readonly ready: Promise<void>;

  constructor() {
    this.ready = (typeof indexedDB === "undefined" ? Promise.resolve(null) : openMirror(PREFIX))
      .then((s) => { this.store = s; })
      .catch(() => {})
      .finally(() => { this.opened = true; });
  }

  /** False until the saved copies are read; a miss before then may still be a hit later. */
  get isReady(): boolean { return this.opened; }

  get(name: string): NoteCopy | undefined {
    const hit = this.mem.get(name);
    if (hit) return hit;
    const raw = this.store?.getItem(PREFIX + name);
    if (!raw) return undefined;
    try {
      const c = JSON.parse(raw) as NoteCopy;
      if (typeof c.content !== "string") return undefined;
      this.mem.set(name, c);
      return c;
    } catch { return undefined; }
  }

  set(name: string, content: string, version?: string, unsaved = false): void {
    const c: NoteCopy = { content, ...(version ? { version } : {}), ...(unsaved ? { unsaved } : {}) };
    const prev = this.get(name);
    this.mem.set(name, c);
    if (prev && prev.content === content && prev.version === version && !!prev.unsaved === unsaved) return;
    this.store?.setItem(PREFIX + name, JSON.stringify(c));
  }

  delete(name: string): void {
    this.mem.delete(name);
    this.store?.removeItem(PREFIX + name);
  }

  move(from: string, to: string): void {
    const c = this.get(from);
    this.delete(from);
    if (c) this.set(to, c.content, c.version, c.unsaved);
  }

  /** Drop copies of notes that no longer exist (deleted or renamed elsewhere), except unsaved text. */
  keepOnly(names: Set<string>): void {
    const s = this.store;
    const all = new Set(this.mem.keys());
    if (s) for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k?.startsWith(PREFIX)) all.add(k.slice(PREFIX.length)); }
    for (const n of all) if (!names.has(n) && !this.get(n)?.unsaved) this.delete(n);
  }
}

export const noteCopies = new NoteCopies();
