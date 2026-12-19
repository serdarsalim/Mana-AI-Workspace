// Embeddings for relevance. In Mana, use the e5 model the recall index
// already loads (memory-index.ts embedQuery/embedPassage) through
// manaEmbedder(). HashEmbedder is a dependency-free fallback that the tests
// and the simulation use: deterministic, fast, and good enough to tell
// "pricing" from "sourdough".
//
// Cosine scales differ by model (e5 bunches related and unrelated text into
// 0.75-0.9; see memory-rank.ts), so each embedder carries a calibration that
// maps its cosines onto 0-1 relevance.
import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

export interface Embedder {
  /** Changes when vectors stop being comparable (model or layout change). */
  id: string;
  /** Cosine at or below `floor` is relevance 0; at or above `ceil` it's 1. */
  calibration: { floor: number; ceil: number };
  query(text: string): Promise<number[]>;
  passage(text: string): Promise<number[]>;
}

const STOP = new Set("a an and are as at be been but by can could did do does doing for from had has have he her him his how i if in into is it its just me my not of on or our out over so some than that the their them then there these they this to too up us was we were what when where which while who why will with would you your yeah yes no ok okay really still about again also only very much more most".split(" "));

/** Content words, lowercased, with a light suffix strip so "pricing" meets "price". */
export function contentTerms(text: string): string[] {
  return (text.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").match(/[a-z0-9]+(?:'[a-z]+)?/g) || [])
    .map(w => w.replace(/'[a-z]+$/, ""))
    .filter(w => w.length > 2 && !STOP.has(w))
    .map(stem);
}

function stem(w: string): string {
  if (w.length <= 4) return w;
  for (const [suffix, repl] of [["ies", "y"], ["ing", ""], ["ed", ""], ["ly", ""], ["es", ""], ["s", ""], ["e", ""]] as const) {
    if (w.endsWith(suffix) && w.length - suffix.length >= 3) return w.slice(0, w.length - suffix.length) + repl;
  }
  return w;
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

function normalize(v: number[]): number[] {
  const n = Math.hypot(...v);
  return n ? v.map(x => x / n) : v;
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) dot += a[i]! * b[i]!;
  return dot;
}

/** Feature hashing over content words (weight 1) and their character trigrams (0.35). */
export class HashEmbedder implements Embedder {
  readonly id: string;
  readonly calibration = { floor: 0.08, ceil: 0.5 };
  constructor(private dim = 512) { this.id = `hash-v1-${dim}`; }
  private embed(text: string): number[] {
    const v = new Array<number>(this.dim).fill(0);
    const add = (feature: string, weight: number) => {
      const h = fnv1a(feature);
      v[h % this.dim]! += (h & 0x80000000 ? -1 : 1) * weight;
    };
    for (const w of contentTerms(text)) {
      add(`w:${w}`, 1);
      const padded = `^${w}$`;
      for (let i = 0; i + 3 <= padded.length; i++) add(`t:${padded.slice(i, i + 3)}`, 0.35);
    }
    return normalize(v);
  }
  async query(text: string) { return this.embed(text); }
  async passage(text: string) { return this.embed(text); }
}

/** Mana's e5 embeddings (dashboard/src/lib/memory-index.ts). The calibration
 * follows RECALL_TUNING: below 0.74 nothing is related, 0.9 is a strong match. */
export function manaEmbedder(embedQuery: (t: string) => Promise<number[]>, embedPassage: (t: string) => Promise<number[]>, modelName = "fast-multilingual-e5-large"): Embedder {
  return { id: `mana-${modelName}`, calibration: { floor: 0.74, ceil: 0.9 }, query: embedQuery, passage: embedPassage };
}

/** Passage vectors keyed by text, kept on disk as base64 Float32 so a restart
 * doesn't re-embed every memory. Derived data: deleting the file is safe. */
export class EmbeddingCache {
  private vectors = new Map<string, number[]>();
  private dirty = false;
  private loaded = false;
  constructor(private embedder: Embedder, private file: string | null) {}

  private key(text: string): string {
    return createHash("sha1").update(text).digest("base64url");
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.file) return;
    try {
      const raw = JSON.parse(await fs.readFile(this.file, "utf8")) as { embedder: string; vectors: Record<string, string> };
      if (raw.embedder !== this.embedder.id) return;
      for (const [k, b64] of Object.entries(raw.vectors)) {
        const buf = Buffer.from(b64, "base64");
        this.vectors.set(k, Array.from(new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)));
      }
    } catch {}
  }

  async passage(text: string): Promise<number[]> {
    await this.load();
    const k = this.key(text);
    let v = this.vectors.get(k);
    if (!v) { v = await this.embedder.passage(text); this.vectors.set(k, v); this.dirty = true; }
    return v;
  }

  async query(text: string): Promise<number[]> {
    return this.embedder.query(text);
  }

  async persist(): Promise<void> {
    if (!this.dirty || !this.file) return;
    this.dirty = false;
    const vectors: Record<string, string> = {};
    for (const [k, v] of this.vectors) vectors[k] = Buffer.from(new Float32Array(v).buffer).toString("base64");
    await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ embedder: this.embedder.id, vectors }), { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }

  get calibration() { return this.embedder.calibration; }
}
