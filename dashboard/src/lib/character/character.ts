// The character's memory as one object: open a folder, then record, build
// context, sleep and read. Every write goes through the folder's queue, so
// the cockpit, the sleep job and MCP calls can't interleave.
import path from "node:path";
import { buildContext, type ContextOptions, type ContextResult } from "./context";
import { sleep, type SleepOptions, type SleepReport } from "./consolidate";
import { EmbeddingCache, HashEmbedder, type Embedder } from "./embed";
import { guidance } from "./points";
import { extractConversation, recordEpisodes, type ExtractInput, type RecordInput, type RecordResult } from "./record";
import { retention } from "./memory";
import { Relevance } from "./retrieve";
import { SelfStore } from "./store";
import { DEFAULT_TUNING, type CharacterTuning, type MemoryRecord, type PointStatus, type SelfDescription } from "./types";
import type { Ctx } from "./ctx";
import type { Llm } from "./llm";

export interface CharacterOptions {
  /** The character's own folder, e.g. <vault>/70_Self. */
  root: string;
  embedder?: Embedder;
  llm?: Llm | null;
  tuning?: Partial<CharacterTuning>;
  now?: () => number;
  /** Mana's recall about him for a message (memoryContext in memory-service.ts). */
  about?: (message: string) => Promise<string>;
}

export interface SelfSnapshot {
  self: SelfDescription;
  values: string;
  stats: { episodes: number; reflections: number; faded: number; points: Record<PointStatus, number>; sleeps: number; lastSleep: string | null };
  history?: SelfDescription[];
  points?: Array<{ id: string; text: string; status: PointStatus; raised: number; guidance: string }>;
  reflections?: Array<{ id: string; kind: string; text: string; created_at: string; retention: number }>;
  problems: string[];
}

export class Character {
  private constructor(private ctx: Ctx, private about?: (message: string) => Promise<string>) {}

  static async open(opts: CharacterOptions): Promise<Character> {
    const store = await new SelfStore(opts.root).load();
    const embedder = opts.embedder ?? new HashEmbedder();
    const cache = new EmbeddingCache(embedder, path.join(store.root, ".cache", `embeddings-${embedder.id}.json`));
    const t = { ...DEFAULT_TUNING, ...opts.tuning, weights: { ...DEFAULT_TUNING.weights, ...opts.tuning?.weights } };
    return new Character({ store, cache, llm: opts.llm ?? null, t, now: opts.now ?? Date.now }, opts.about);
  }

  get root(): string { return this.ctx.store.root; }
  get store(): SelfStore { return this.ctx.store; }

  record(input: RecordInput): Promise<RecordResult> {
    return this.ctx.store.serial(() => recordEpisodes(this.ctx, input));
  }

  /** Extracts episodes from a conversation transcript (needs a model). */
  recordConversation(input: ExtractInput): ReturnType<typeof extractConversation> {
    return this.ctx.store.serial(() => extractConversation(this.ctx, input));
  }

  context(opts: ContextOptions): Promise<ContextResult> {
    return this.ctx.store.serial(() => buildContext(this.ctx, { about: this.about, ...opts }));
  }

  /** context() for a live turn. It reads at once instead of queueing behind
   * the writes, so an extraction or a sleep in progress (a model call that
   * can take minutes) can't hold up his reply. Reinforcing what came back
   * queues behind them instead. */
  async turnContext(opts: ContextOptions): Promise<ContextResult> {
    const { writes, ...result } = await buildContext(this.ctx, { about: this.about, ...opts, deferWrites: true });
    if (writes) void this.ctx.store.serial(writes).catch(e => console.error(`[character] reinforcing after a turn failed: ${e instanceof Error ? e.message : e}`));
    return result;
  }

  sleep(opts: SleepOptions = {}): Promise<SleepReport> {
    return this.ctx.store.serial(() => sleep(this.ctx, opts));
  }

  /** Mana's memory of him for a message, on its own (the companion places it after the screen block). */
  async aboutHim(message: string): Promise<string> {
    if (!this.about || !message.trim()) return "";
    return String(await this.about(message).catch(() => "") || "").trim();
  }

  /** Ledger points that bear on any of these texts (row titles in a review), best first. */
  async pointsAbout(texts: string[], statuses: PointStatus[]): Promise<Array<{ id: string; text: string; status: PointStatus; guidance: string; relevance: number }>> {
    const { store, cache, t } = this.ctx;
    const candidates = [...store.points.values()].filter(p => statuses.includes(p.status));
    if (!candidates.length || !texts.length) return [];
    const rels = texts.filter(x => x.trim()).map(x => new Relevance(cache, t, x));
    const out = [];
    for (const p of candidates) {
      let best = 0;
      for (const r of rels) best = Math.max(best, await r.of(p.text));
      if (best >= t.minRelevance) out.push({ id: p.id, text: p.text, status: p.status, guidance: guidance(p), relevance: best });
    }
    await cache.persist();
    return out.sort((a, b) => b.relevance - a.relevance);
  }

  /** Points it let go (dropped, held, withdrawn) that a reply raises again,
   * when his message didn't bring them up. Used by the turn log's audit. */
  async raisedAgain(reply: string, message: string): Promise<string[]> {
    const { store, cache, t } = this.ctx;
    const letGo = [...store.points.values()].filter(p => p.status === "dropped" || p.status === "held" || p.status === "withdrawn");
    if (!letGo.length || !reply.trim()) return [];
    const parts = reply.split(/(?<=[.!?])\s+/).filter(s => s.trim().length > 12);
    const his = new Relevance(cache, t, message);
    const out: string[] = [];
    for (const p of letGo) {
      if (await his.of(p.text) >= t.minRelevance) continue;
      for (const s of parts) {
        if (await new Relevance(cache, t, s).of(p.text) >= t.pointMatch) { out.push(p.id); break; }
      }
    }
    await cache.persist();
    return out;
  }

  /** Read-only: what it wrote about itself, and the record behind it. There is
   * deliberately no way to write the self-description from outside. */
  async snapshot(include: { history?: boolean; points?: boolean; reflections?: boolean } = {}): Promise<SelfSnapshot> {
    const { store } = this.ctx;
    const now = this.ctx.now();
    const all = [...store.memories.values()];
    const points: Record<PointStatus, number> = { open: 0, landed: 0, dropped: 0, held: 0, withdrawn: 0 };
    for (const p of store.points.values()) points[p.status]++;
    const snap: SelfSnapshot = {
      self: store.self,
      values: store.values,
      stats: {
        episodes: all.filter(m => m.type === "episode" && m.status === "active").length,
        reflections: all.filter(m => m.type === "reflection" && m.status === "active").length,
        faded: all.filter(m => m.status === "faded").length,
        points, sleeps: store.state.sleeps, lastSleep: store.state.lastSleep,
      },
      problems: store.problems,
    };
    if (include.history) snap.history = await store.selfHistory();
    if (include.points) snap.points = [...store.points.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map(p => ({ id: p.id, text: p.text, status: p.status, raised: p.raised.filter(r => r.by !== "him").length, guidance: guidance(p) }));
    if (include.reflections) snap.reflections = all.filter((m): m is MemoryRecord => m.type === "reflection" && m.status === "active").sort((a, b) => b.created_at.localeCompare(a.created_at)).map(m => ({ id: m.id, kind: m.kind, text: m.text, created_at: m.created_at, retention: Number(retention(m, now).toFixed(3)) }));
    return snap;
  }
}
