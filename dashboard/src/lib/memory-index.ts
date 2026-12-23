// The recall index: a Qdrant collection fully derived from the curated vault
// files and the captured facts (memory-facts.ts). Nothing in it is canonical,
// so it can be dropped and rebuilt at any time (rebuildIndex).
//
// - Point ids are deterministic: a chunk's id hashes its file and text, a
//   fact's id is the fact id. Re-indexing an unchanged file is a no-op, and
//   an edited file only embeds its changed sections.
// - Readers query an alias. A rebuild fills a fresh collection and swaps the
//   alias in one call, so recall never sees a half-built index and swapping
//   the embedding model is just a rebuild.
// - Each point has two vectors: "dense" (multilingual e5, meaning) and
//   "bm25" (sparse, exact words; memory-lexical.ts). hybridSearch asks both
//   in one Query API call and fuses the rankings with RRF.
// - A manifest in .memory/index/ records each source's mtime and the payload
//   hash of every point, so the 10-minute reconcile only reads files whose
//   mtime moved, and the nightly full reconcile also removes orphans.
import { promises as fs } from "node:fs";
import { appForFormerName } from "./directory-aliases";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { QdrantClient } from "@qdrant/js-client-rest";
import { chunkDocument, chunkText } from "./memory-chunks";
import { factsDir, parseFact, readOverrides, type ChunkOverride } from "./memory-facts";
import { documentVector, termStats, type SparseVector, type TermStats } from "./memory-lexical";
import { resolveScope, type MemoryDomain, type ProjectAlias } from "./sentinel-policy";
import { DEV } from "./dev-mode";
import { manaPaths } from "./paths";

const ROOT = manaPaths().vault;
// multilingual-e5-large: Turkish questions reach English memories. e5 was
// trained with "query: " / "passage: " prefixes and scores worse without them.
export const EMBEDDING = { name: "fast-multilingual-e5-large", dim: 1024, query: "query: ", passage: "passage: " };
// Bump when the collection layout changes; a manifest from another version
// forces a rebuild, like a model change does.
const INDEX_VERSION = 2;

// What gets indexed. Raw observations and the inbox stay out: they are
// unreviewed and would drown curated facts.
const CURATED_FILES = ["00_Core/profile.md", "10_Now/current-state.md", "60_Agent-System/coding-skills.md"];
const CURATED_DIRS = ["20_Projects", "30_Decisions", "40_Patterns", "50_Knowledge"];
const FACT_PREFIX = ".memory/facts/";

export interface Payload {
  text: string;
  /** Provenance shown to agents: "file:line" for chunks, the capture source for facts. */
  source: string;
  /** The file this point is derived from, relative to the vault. */
  source_file: string;
  /** Top-level vault folder ("00_Core", "20_Projects", ...), or "facts". */
  folder: string;
  ref: "chunk" | "fact";
  domain: MemoryDomain;
  project: string | null;
  kind: string;
  status: string;
  observed_at: string | null;
  recorded_at: string | null;
  /** Only on a memory in doubt (status needs_check): what is in doubt. */
  doubt?: string;
}
export interface IndexedPoint { id: string; payload: Payload }

interface Manifest {
  version: number;
  model: string;
  collection: string;
  sources: Record<string, { mtimeMs: number; size: number; points: Record<string, string> }>;
  rebuiltAt?: string;
  reconciledAt?: string;
  fullReconciledAt?: string;
}
interface IndexState {
  vault: string;
  alias: string;
  manifest: Manifest | null;
  /** Every indexed point by source, for inspect, revise and forget. */
  catalog: Map<string, IndexedPoint[]>;
  catalogVersion: number;
  vocabulary: { version: number; stats: TermStats } | null;
  queue: Promise<unknown>;
  building: boolean;
  ready: boolean;
  error: string | null;
}

const qdrant = new QdrantClient({ url: process.env.MANA_QDRANT_URL || "http://127.0.0.1:6333", checkCompatibility: false });
// Qdrant sits behind colima's port forward, which can close a kept-alive
// socket just as the client reuses it ("other side closed"). Every call here
// is idempotent (fixed ids, upserts, deletes), so a dropped socket is retried.
const client = new Proxy(qdrant, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver);
    if (typeof value !== "function") return value;
    return async (...args: unknown[]) => {
      for (let attempt = 0; ; attempt++) {
        try { return await value.apply(target, args); }
        catch (error) {
          if (attempt >= 2 || !(error instanceof TypeError && /fetch failed/.test(error.message))) throw error;
          await new Promise(r => setTimeout(r, 100 * (attempt + 1)));
        }
      }
    };
  },
});
const states = new Map<string, IndexState>();

export const ownerKey = (vault: string) => createHash("sha256").update(path.resolve(vault)).digest("hex").slice(0, 20);
const manifestFile = (vault: string) => path.join(vault, ".memory", "index", "manifest.json");
const hashId = (input: string) => { const h = createHash("sha256").update(input).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`; };
const payloadHash = (p: Payload) => createHash("sha256").update(JSON.stringify(p)).digest("hex").slice(0, 16);

function stateFor(vault: string): IndexState {
  const key = path.resolve(vault);
  let state = states.get(key);
  if (!state) {
    state = { vault: key, alias: `mana_mem_${ownerKey(key)}`, manifest: null, catalog: new Map(), catalogVersion: 0, vocabulary: null, queue: Promise.resolve(), building: false, ready: false, error: null };
    states.set(key, state);
  }
  return state;
}

function serial<T>(state: IndexState, action: () => Promise<T>): Promise<T> {
  const next = state.queue.catch(() => {}).then(action);
  state.queue = next.catch(() => {});
  return next;
}

// ── embeddings ───────────────────────────────────────────────────────────────
// The model runs in a worker thread. onnxruntime-node runs inference
// synchronously on the calling thread, and e5-large takes ~0.2-0.7 s per
// chunk, so on the main thread a rebuild starved the cockpit's HTTP server
// for its whole length. The worker owns the only ONNX session and handles
// one request at a time, which also keeps the session from running
// concurrently (it isn't safe to).
//
// fastembed pads every input to 512 tokens, so a 10-word query cost as much
// as a full page. With padding off and one text per run, cost follows the
// real length; pooling ignores padding, so vectors are unchanged. On the Pro
// (i7, e5-large): ~45 ms per query, ~1.7 GB resident once loaded.
//
// Single texts (a query, or a passage a reply is waiting on) go ahead of
// batches (capture and reindexing, 32 chunks a job): the worker embeds one
// text at a time and takes the next from the urgent queue first, so a reply
// never waits for a whole batch.
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { FlagEmbedding, EmbeddingModel } = require(workerData.fastembedPath);
let model;
function load() {
  if (!model) model = FlagEmbedding.init({ model: EmbeddingModel.MLE5Large, cacheDir: workerData.cacheDir, showDownloadProgress: false })
    .then(m => { m.tokenizer.disablePadding(); return m; })
    .catch(error => { model = undefined; throw error; });
  return model;
}
const urgent = [], batches = [];
let running = false;
async function pump() {
  if (running) return;
  running = true;
  try {
    for (let job; (job = urgent[0] || batches[0]); ) {
      const queue = job.urgent ? urgent : batches;
      try {
        if (job.vectors.length < job.texts.length) {
          const m = await load();
          for await (const batch of m.embed([job.texts[job.vectors.length]], 1)) for (const v of batch) job.vectors.push(Array.from(v));
        }
        if (job.vectors.length >= job.texts.length) { queue.shift(); parentPort.postMessage({ id: job.id, vectors: job.vectors }); }
      } catch (error) {
        queue.shift();
        parentPort.postMessage({ id: job.id, error: String((error && error.message) || error) });
      }
    }
  } finally { running = false; }
}
parentPort.on("message", job => {
  if (job.warm) { load().catch(() => {}); return; }
  (job.urgent ? urgent : batches).push({ id: job.id, texts: job.texts, urgent: !!job.urgent, vectors: [] });
  void pump();
});
`;
let worker: Worker | null = null;
let nextJob = 0;
const waiting = new Map<number, { resolve(vectors: number[][]): void; reject(error: Error): void }>();

function embedWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(WORKER_SOURCE, { eval: true, workerData: { fastembedPath: createRequire(import.meta.url).resolve("fastembed"), cacheDir: path.join(ROOT, ".memory", "models") } });
  w.on("message", (m: { id: number; vectors?: number[][]; error?: string }) => {
    const job = waiting.get(m.id);
    if (!job) return;
    waiting.delete(m.id);
    if (m.error) job.reject(new Error(m.error)); else job.resolve(m.vectors!);
    // An idle worker must not keep a one-off script alive.
    if (!waiting.size) w.unref();
  });
  const fail = (error: Error) => {
    if (worker === w) worker = null;
    for (const job of waiting.values()) job.reject(error);
    waiting.clear();
  };
  w.on("error", fail);
  w.on("exit", code => fail(new Error(`embedding worker exited with code ${code}`)));
  w.unref();
  worker = w;
  return w;
}

function embed(texts: string[], prefix: string, urgent = false): Promise<number[][]> {
  // Dev mode has no model on disk, and fastembed would download 2 GB to get one.
  if (DEV) return Promise.reject(new Error("dev mode: the embedding model is off (MANA_ENV=dev)"));
  const w = embedWorker();
  const id = nextJob++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    w.ref();
    w.postMessage({ id, texts: texts.map(t => prefix + t.replace(/\s+/g, " ")), urgent });
  });
}

// A companion turn embeds its message twice, often at the same moment (its
// own memory, then Mana's memory of him): the second call shares the first.
const recentQueries = new Map<string, Promise<number[]>>();
const RECENT_QUERIES = 64;

export function embedQuery(text: string): Promise<number[]> {
  const key = text.replace(/\s+/g, " ");
  const hit = recentQueries.get(key);
  if (hit) { recentQueries.delete(key); recentQueries.set(key, hit); return hit; }
  const vector = embed([text], EMBEDDING.query, true).then(v => v[0]!);
  recentQueries.set(key, vector);
  vector.catch(() => { if (recentQueries.get(key) === vector) recentQueries.delete(key); });
  if (recentQueries.size > RECENT_QUERIES) recentQueries.delete(recentQueries.keys().next().value!);
  return vector;
}

/** A statement embedded the way stored points are, for memory-to-memory similarity. */
export async function embedPassage(text: string): Promise<number[]> {
  return (await embed([text], EMBEDDING.passage, true))[0]!;
}

/** Loads the model now (about 1.7 GB, a few seconds), so the first message
 * after a restart doesn't wait for it. */
export function warmEmbeddings(): void {
  if (DEV) return;
  embedWorker().postMessage({ warm: true });
}

// ── sources ──────────────────────────────────────────────────────────────────
export async function projectAliases(vault: string): Promise<ProjectAlias[]> {
  const names = await fs.readdir(path.join(vault, "20_Projects")).catch(() => [] as string[]);
  return names.filter(n => n.endsWith(".md")).map(n => {
    const name = n.slice(0, -3).toLowerCase();
    // A note still under an app's former name also answers to the app's name.
    const app = appForFormerName(name)?.toLowerCase();
    return { name, aliases: [name, name.replace(/-/g, " "), ...(app ? [app] : [])] };
  });
}

export async function listSources(vault: string): Promise<string[]> {
  const out: string[] = [];
  for (const f of CURATED_FILES) if (await fs.stat(path.join(vault, f)).then(s => s.isFile(), () => false)) out.push(f);
  for (const dir of CURATED_DIRS) {
    const names = await fs.readdir(path.join(vault, dir)).catch(() => [] as string[]);
    out.push(...names.filter(n => n.endsWith(".md") && !n.startsWith("_")).sort().map(n => `${dir}/${n}`));
  }
  const facts = await fs.readdir(factsDir(vault)).catch(() => [] as string[]);
  out.push(...facts.filter(n => /^[a-f0-9-]{36}\.md$/.test(n)).sort().map(n => FACT_PREFIX + n));
  return out;
}

/** Only curated paths may be indexed; anything else is ignored. */
export function isIndexable(rel: string): boolean {
  if (rel.includes("..") || path.isAbsolute(rel)) return false;
  if (rel.startsWith(FACT_PREFIX)) return /^[a-f0-9-]{36}\.md$/.test(rel.slice(FACT_PREFIX.length));
  if (CURATED_FILES.includes(rel)) return true;
  const dir = path.dirname(rel);
  return CURATED_DIRS.includes(dir) && rel.endsWith(".md") && !path.basename(rel).startsWith("_");
}

// One source file → the points it should have. Pure apart from its inputs.
export function pointsFor(rel: string, content: string, projects: ProjectAlias[], overrides: Record<string, ChunkOverride>): IndexedPoint[] {
  if (rel.startsWith(FACT_PREFIX)) {
    const fact = parseFact(content);
    // Forgotten and pending facts are never searchable.
    if (fact.status === "forgotten" || fact.status === "pending_consent" || !fact.text) return [];
    return [{ id: fact.id, payload: { text: fact.text, source: fact.source, source_file: rel, folder: "facts", ref: "fact", domain: fact.domain, project: fact.project, kind: fact.kind, status: fact.status, observed_at: fact.observed_at, recorded_at: fact.recorded_at, ...(fact.status === "needs_check" ? { doubt: fact.doubt || "flagged by the weekly tidy-up" } : {}) } }];
  }
  const base = path.basename(rel, ".md");
  // A project file is scoped by where it lives, never by which other
  // project its text happens to mention first.
  const project = rel.startsWith("20_Projects/") ? base.toLowerCase() : null;
  const kind = rel.startsWith("40_Patterns/") ? "pattern" : rel.startsWith("30_Decisions/") ? "decision" : "fact";
  const seen = new Map<string, number>();
  const points: IndexedPoint[] = [];
  for (const chunk of chunkDocument(content, base.replace(/[-_]/g, " "))) {
    const text = chunkText(chunk);
    const n = seen.get(text) || 0;
    seen.set(text, n + 1);
    const id = hashId(`${rel}\n${text}${n ? `\n#${n}` : ""}`);
    const override = overrides[id];
    if (override?.status === "forgotten") continue;
    const domain = project ? "work" : resolveScope(text, projects).domain;
    points.push({ id, payload: { text, source: `${rel}:${chunk.line}`, source_file: rel, folder: rel.split("/")[0]!, ref: "chunk", domain, project, kind, status: override?.status || "active", observed_at: chunk.date || null, recorded_at: null } });
  }
  return points;
}

// ── collection management ────────────────────────────────────────────────────
async function aliasTarget(alias: string): Promise<string | null> {
  const { aliases } = await client.getAliases();
  return aliases.find(a => a.alias_name === alias)?.collection_name ?? null;
}

async function loadManifest(state: IndexState): Promise<Manifest | null> {
  if (state.manifest) return state.manifest;
  const m = await fs.readFile(manifestFile(state.vault), "utf8").then(x => JSON.parse(x) as Manifest).catch(() => null);
  state.manifest = m;
  return m;
}

async function saveManifest(state: IndexState): Promise<void> {
  if (!state.manifest) return;
  const file = manifestFile(state.vault);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(state.manifest) + "\n", { mode: 0o600 });
  await fs.rename(tmp, file);
}

async function createCollection(name: string): Promise<void> {
  await client.createCollection(name, {
    vectors: { dense: { size: EMBEDDING.dim, distance: "Cosine" } },
    // "idf" makes Qdrant weigh each query term by how rare it is in the
    // collection, which turns the stored term frequencies into BM25.
    sparse_vectors: { bm25: { modifier: "idf" } },
  });
  for (const field of ["status", "domain", "project", "source_file", "folder", "ref"]) {
    await client.createPayloadIndex(name, { field_name: field, field_schema: "keyword", wait: true });
  }
}

// Bring one source's points in line with its file. Only new text is embedded;
// moved lines and status changes rewrite the payload in place.
async function syncSource(state: IndexState, rel: string, ctx: { projects: ProjectAlias[]; overrides: Record<string, ChunkOverride> }): Promise<{ added: number; removed: number; updated: number }> {
  const manifest = state.manifest!;
  const collection = manifest.collection;
  const abs = path.join(state.vault, rel);
  const stat = await fs.stat(abs).catch(() => null);
  const before = manifest.sources[rel]?.points || {};
  let desired: IndexedPoint[] = [];
  if (stat?.isFile()) {
    try { desired = pointsFor(rel, await fs.readFile(abs, "utf8"), ctx.projects, ctx.overrides); }
    catch (error) { console.error(`[memory] could not index ${rel}: ${error instanceof Error ? error.message : error}`); desired = []; }
  }
  const want = new Map(desired.map(p => [p.id, p]));
  const remove = Object.keys(before).filter(id => !want.has(id));
  const add = desired.filter(p => !(p.id in before));
  const update = desired.filter(p => p.id in before && before[p.id] !== payloadHash(p.payload));
  for (let i = 0; i < add.length; i += 32) {
    const batch = add.slice(i, i + 32);
    const vectors = await embed(batch.map(p => p.payload.text), EMBEDDING.passage);
    await client.upsert(collection, { wait: true, points: batch.map((p, j) => ({ id: p.id, vector: { dense: vectors[j]!, bm25: documentVector(p.payload.text) }, payload: { ...p.payload } })) });
  }
  for (const p of update) await client.overwritePayload(collection, { wait: true, points: [p.id], payload: { ...p.payload } });
  if (remove.length) await client.delete(collection, { wait: true, points: remove });
  if (stat?.isFile()) manifest.sources[rel] = { mtimeMs: stat.mtimeMs, size: stat.size, points: Object.fromEntries(desired.map(p => [p.id, payloadHash(p.payload)])) };
  else delete manifest.sources[rel];
  if (desired.length) state.catalog.set(rel, desired); else state.catalog.delete(rel);
  state.catalogVersion++;
  return { added: add.length, removed: remove.length, updated: update.length };
}

async function context(vault: string) {
  return { projects: await projectAliases(vault), overrides: await readOverrides(vault) };
}

// Build a complete new collection, then point the alias at it.
async function rebuildLocked(state: IndexState): Promise<{ points: number; sources: number }> {
  state.building = true;
  const previous = await aliasTarget(state.alias).catch(() => null);
  const collection = `${state.alias}_${Date.now().toString(36)}`;
  try {
    await createCollection(collection);
    state.manifest = { version: INDEX_VERSION, model: EMBEDDING.name, collection, sources: {} };
    state.catalog = new Map();
    const ctx = await context(state.vault);
    for (const rel of await listSources(state.vault)) await syncSource(state, rel, ctx);
    await client.updateCollectionAliases({ actions: [...(previous ? [{ delete_alias: { alias_name: state.alias } }] : []), { create_alias: { collection_name: collection, alias_name: state.alias } }] });
    const now = new Date().toISOString();
    Object.assign(state.manifest, { rebuiltAt: now, reconciledAt: now, fullReconciledAt: now });
    await saveManifest(state);
    if (previous && previous !== collection) await client.deleteCollection(previous).catch(() => {});
    state.ready = true;
    state.error = null;
    const points = Object.values(state.manifest.sources).reduce((n, s) => n + Object.keys(s.points).length, 0);
    return { points, sources: Object.keys(state.manifest.sources).length };
  } catch (error) {
    // Recall keeps using the previous collection; drop the half-built one.
    state.manifest = null;
    await client.deleteCollection(collection).catch(() => {});
    throw error;
  } finally { state.building = false; }
}

// The manifest and alias must agree on the same collection built with the
// current model and layout; anything else means rebuild.
async function ensureLocked(state: IndexState): Promise<boolean> {
  const manifest = await loadManifest(state);
  const target = await aliasTarget(state.alias);
  if (manifest && target === manifest.collection && manifest.model === EMBEDDING.name && manifest.version === INDEX_VERSION) return false;
  await rebuildLocked(state);
  return true;
}

export interface ReconcileResult { added: number; removed: number; updated: number; sources: number; orphans: number; rebuilt: boolean }

async function reconcileLocked(state: IndexState, full: boolean): Promise<ReconcileResult> {
  const rebuilt = await ensureLocked(state);
  const result: ReconcileResult = { added: 0, removed: 0, updated: 0, sources: 0, orphans: 0, rebuilt };
  if (rebuilt) { result.sources = Object.keys(state.manifest!.sources).length; return result; }
  const manifest = state.manifest!;
  const ctx = await context(state.vault);
  const sources = await listSources(state.vault);
  const wanted = new Set(sources);
  const touched: string[] = Object.keys(manifest.sources).filter(rel => !wanted.has(rel));
  for (const rel of sources) {
    if (!full && state.catalog.has(rel)) {
      const entry = manifest.sources[rel];
      const stat = await fs.stat(path.join(state.vault, rel)).catch(() => null);
      if (entry && stat && entry.mtimeMs === stat.mtimeMs && entry.size === stat.size) continue;
    }
    touched.push(rel);
  }
  if (full) {
    // Points Qdrant has that no source claims are orphans; points a source
    // claims that Qdrant lost get re-embedded.
    const owner = new Map<string, string>();
    for (const [rel, s] of Object.entries(manifest.sources)) for (const id of Object.keys(s.points)) owner.set(id, rel);
    const live = new Set<string>();
    let offset: string | number | undefined | null = undefined;
    do {
      const page: { points: Array<{ id: string | number }>; next_page_offset?: unknown } = await client.scroll(manifest.collection, { limit: 1000, with_payload: false, with_vector: false, ...(offset !== undefined ? { offset } : {}) });
      for (const p of page.points) live.add(String(p.id));
      offset = page.next_page_offset as string | number | null | undefined;
    } while (offset !== null && offset !== undefined);
    const orphans = [...live].filter(id => !owner.has(id));
    if (orphans.length) await client.delete(manifest.collection, { wait: true, points: orphans });
    result.orphans = orphans.length;
    for (const [id, rel] of owner) if (!live.has(id) && manifest.sources[rel]) delete manifest.sources[rel]!.points[id];
  }
  for (const rel of new Set(touched)) {
    const r = await syncSource(state, rel, ctx);
    result.added += r.added; result.removed += r.removed; result.updated += r.updated;
  }
  result.sources = Object.keys(manifest.sources).length;
  const now = new Date().toISOString();
  manifest.reconciledAt = now;
  if (full) manifest.fullReconciledAt = now;
  await saveManifest(state);
  state.ready = true;
  state.error = null;
  return result;
}

// ── public API ───────────────────────────────────────────────────────────────
/** Mtime reconcile (cheap, every 10 minutes) or full reconcile (nightly). */
export function reconcileIndex(vault: string, { full = false } = {}): Promise<ReconcileResult> {
  const state = stateFor(vault);
  return serial(state, () => reconcileLocked(state, full)).catch(error => { state.error = "Index reconcile failed; recall uses the last good index."; throw error; });
}

/** Drop and rebuild the whole index from the vault and facts. */
export function rebuildIndex(vault: string): Promise<{ points: number; sources: number }> {
  const state = stateFor(vault);
  return serial(state, () => rebuildLocked(state)).catch(error => { state.error = "Index rebuild failed; recall uses the last good index."; throw error; });
}

/** Reindex specific files right after a write. Non-curated paths are ignored. */
export function reindexFiles(vault: string, rels: string[]): Promise<{ added: number; removed: number; updated: number }> {
  const state = stateFor(vault);
  return serial(state, async () => {
    const total = { added: 0, removed: 0, updated: 0 };
    if (await ensureLocked(state)) return total;
    const ctx = await context(vault);
    for (const rel of new Set(rels.filter(isIndexable))) {
      const r = await syncSource(state, rel, ctx);
      total.added += r.added; total.removed += r.removed; total.updated += r.updated;
    }
    await saveManifest(state);
    return total;
  });
}

export interface Hit { id: string; payload: Payload; /** RRF score: orders the list. */ fused: number; /** Cosine to the query: says how relevant. */ dense: number }

/**
 * Hybrid recall in one Query API call: the dense and the BM25 candidates
 * (both pre-filtered) fused by reciprocal rank. Each hit also carries its
 * dense cosine to the query, the signal recall calibrates its threshold on:
 * an RRF score only orders a list, it can't say whether the top item is
 * relevant at all.
 */
export async function hybridSearch(vault: string, query: { dense: number[]; sparse: SparseVector }, filter: Record<string, unknown>, limit: number, candidates = 40): Promise<Hit[]> {
  const state = stateFor(vault);
  const prefetch: Array<Record<string, unknown>> = [{ query: query.dense, using: "dense", filter, limit: candidates }];
  if (query.sparse.indices.length) prefetch.push({ query: query.sparse, using: "bm25", filter, limit: candidates });
  const result = await client.query(state.alias, { prefetch, query: { rrf: { k: 60 } }, limit, with_payload: true, with_vector: ["dense"] } as Parameters<typeof qdrant.query>[1]);
  return result.points.map(p => {
    const v = (p.vector as { dense?: number[] } | undefined)?.dense ?? [];
    // Stored and query vectors are unit length, so the dot product is the cosine.
    let dot = 0;
    for (let i = 0; i < v.length; i++) dot += v[i]! * query.dense[i]!;
    return { id: String(p.id), payload: p.payload as unknown as Payload, fused: p.score, dense: dot };
  });
}

export interface Neighbour { id: string; payload: Payload; /** Cosine to the query. */ score: number }

/**
 * Nearest points by meaning alone, for judging memories against each other
 * (the write-path decision and the weekly consolidation, memory-judge.ts).
 * `query` is a vector, or the id of an indexed point to reuse its stored
 * vector. The query point itself is never returned.
 */
export async function neighbours(vault: string, query: number[] | string, filter: Record<string, unknown>, limit: number): Promise<Neighbour[]> {
  const state = stateFor(vault);
  const result = await client.query(state.alias, { query, using: "dense", filter, limit: limit + (typeof query === "string" ? 1 : 0), with_payload: true } as Parameters<typeof qdrant.query>[1]);
  return result.points.filter(p => String(p.id) !== query).slice(0, limit).map(p => ({ id: String(p.id), payload: p.payload as unknown as Payload, score: p.score }));
}

/** Every indexed point, from the in-memory catalog. */
export function indexedPoints(vault: string): IndexedPoint[] {
  return [...stateFor(vault).catalog.values()].flat();
}

/** Word statistics over every indexed point, recomputed when the catalog changes. */
export function vocabulary(vault: string): TermStats {
  const state = stateFor(vault);
  if (state.vocabulary?.version !== state.catalogVersion) {
    const texts = [...state.catalog.values()].flatMap(points => points.map(p => p.payload.text));
    state.vocabulary = { version: state.catalogVersion, stats: termStats(texts) };
  }
  return state.vocabulary.stats;
}

export function findPoint(vault: string, id: string): IndexedPoint | null {
  for (const points of stateFor(vault).catalog.values()) for (const p of points) if (p.id === id) return p;
  return null;
}

export function indexStatus(vault: string) {
  const s = stateFor(vault);
  const m = s.manifest;
  return {
    alias: s.alias, collection: m?.collection ?? null, model: m?.model ?? EMBEDDING.name, ready: s.ready, building: s.building, error: s.error,
    sources: m ? Object.keys(m.sources).length : 0,
    points: m ? Object.values(m.sources).reduce((n, x) => n + Object.keys(x.points).length, 0) : 0,
    rebuiltAt: m?.rebuiltAt ?? null, reconciledAt: m?.reconciledAt ?? null, fullReconciledAt: m?.fullReconciledAt ?? null,
  };
}

export function isIndexReady(vault: string): boolean { return stateFor(vault).ready; }
/** True while a full rebuild runs; recall should not queue behind it. */
export function isIndexBuilding(vault: string): boolean { return stateFor(vault).building; }

let timer: NodeJS.Timeout | null = null;
/** Full reconcile now, then an mtime reconcile of every open vault every 10 minutes. */
export function startIndexMaintenance(vault: string): void {
  if (DEV) return;
  void reconcileIndex(vault, { full: true }).catch(error => console.error(`[memory] startup reconcile failed: ${error instanceof Error ? error.message : error}`));
  if (timer) return;
  timer = setInterval(() => {
    for (const s of states.values()) {
      void reconcileIndex(s.vault).catch(error => console.error(`[memory] reconcile failed: ${error instanceof Error ? error.message : error}`));
    }
  }, 10 * 60_000);
  timer.unref();
}

/** Remove an index entirely (tests and isolated check vaults). */
export async function dropIndex(vault: string): Promise<void> {
  const state = stateFor(vault);
  await serial(state, async () => {
    const target = await aliasTarget(state.alias).catch(() => null);
    if (target) {
      await client.updateCollectionAliases({ actions: [{ delete_alias: { alias_name: state.alias } }] }).catch(() => {});
      await client.deleteCollection(target).catch(() => {});
    }
    states.delete(state.vault);
  });
}
