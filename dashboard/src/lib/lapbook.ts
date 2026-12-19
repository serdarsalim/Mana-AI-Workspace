// Lap Book (tools/lapbook): picture books for a baby on a parent's lap. One
// picture and one word a page, in the family's language, the word spoken from
// a recorded MP3. The books are plain files, written by the lap-book repo's
// tools/export-mana.mjs: data/lapbook/books.json, and for each book
// <id>/cards/<key>.webp and <id>/audio/<key>.mp3. Nothing is kept per member.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { LapBook, LapCard } from "../types";

/** A card as books.json has it; the URLs are added when the books are served. */
type StoredCard = Omit<LapCard, "img" | "audio">;

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KEY = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;
const VERSION = /^[\w-]{1,64}$/;
const COLOUR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FILES = {
  cards: { ext: "webp", type: "image/webp" },
  audio: { ext: "mp3", type: "audio/mpeg" },
} as const;

export interface LapFile { path: string; type: string; version: string }

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/**
 * The books as the exporter left them. Read on first use and again whenever
 * books.json changes, so a new export shows up without a restart. Only what
 * books.json names can be fetched: an id or key that isn't in it never
 * reaches the disk.
 */
export class LapShelf {
  private stamp = "";
  private books: LapBook[] = [];
  private cards = new Map<string, Map<string, StoredCard>>();

  constructor(private dir: string) {}

  private fresh(): void {
    const list = path.join(this.dir, "books.json");
    let stamp: string;
    try { const s = statSync(list); stamp = `${s.mtimeMs}:${s.size}`; } catch { stamp = "none"; }
    if (stamp === this.stamp) return;
    this.stamp = stamp;
    this.books = [];
    this.cards.clear();
    let raw: { books?: unknown };
    try { raw = JSON.parse(readFileSync(list, "utf8")) as { books?: unknown }; } catch { return; }
    for (const b of Array.isArray(raw.books) ? raw.books as Array<Record<string, unknown>> : []) {
      const id = text(b.id);
      if (!ID.test(id) || this.cards.has(id)) continue;
      const kept = new Map<string, StoredCard>();
      for (const c of Array.isArray(b.cards) ? b.cards as Array<Record<string, unknown>> : []) {
        const k = text(c.k), w = text(c.w);
        if (!KEY.test(k) || !w || kept.has(k)) continue;
        // A card shows only with both its files: a picture without its word (or the other way round) waits.
        if (!existsSync(path.join(this.dir, id, "cards", `${k}.webp`)) || !existsSync(path.join(this.dir, id, "audio", `${k}.mp3`))) continue;
        const fg = text(c.fg);
        kept.set(k, {
          k, w,
          bg: COLOUR.test(text(c.bg)) ? text(c.bg) : "#fff4e0",
          ...(COLOUR.test(fg) ? { fg } : {}),
          snd: text(c.snd),
          v: VERSION.test(text(c.v)) ? text(c.v) : "",
        });
      }
      if (!kept.size) continue;
      this.cards.set(id, kept);
      this.books.push({
        id,
        name: text(b.name) || id,
        lang: text(b.lang),
        cards: [...kept.values()].map(c => ({
          ...c,
          img: `/api/lapbook/${id}/cards/${c.k}.webp?v=${c.v}`,
          audio: `/api/lapbook/${id}/audio/${c.k}.mp3?v=${c.v}`,
        })),
        todo: Array.isArray(b.todo) ? (b.todo as unknown[]).map(text).filter(Boolean) : [],
      });
    }
  }

  /** Every book, each card with its picture's and word's URL. */
  list(): LapBook[] {
    this.fresh();
    return this.books;
  }

  /** The file behind a card's picture (cards, .webp) or word (audio, .mp3), or null. */
  file(id: string, kind: string, key: string, ext: string): LapFile | null {
    this.fresh();
    if (kind !== "cards" && kind !== "audio") return null;
    const spec = FILES[kind];
    const card = ID.test(id) && KEY.test(key) && ext === spec.ext ? this.cards.get(id)?.get(key) : undefined;
    if (!card) return null;
    return { path: path.join(this.dir, id, kind, `${key}.${spec.ext}`), type: spec.type, version: card.v };
  }
}
