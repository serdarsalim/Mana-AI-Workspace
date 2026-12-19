// Writing episodes. Two ways in:
//
//   recordEpisodes       structured episodes from the extractor, or from an
//                        MCP client that already knows what happened
//   extractConversation  a finished (or paused) conversation: a model writes
//                        the episodes in the character's own words, then
//                        recordEpisodes stores them
//
// Extraction runs after the conversation, not during it. Asking the
// character to call a "remember this" tool mid-chat would pull it back into
// work mode (the brief's workshop drift) and it would forget to anyway.
//
// Both are idempotent: an episode's id comes from its conversation, kind and
// text, and extraction remembers how many turns of each conversation it has
// already read, so re-running on the same transcript changes nothing.
import { contentId } from "./store";
import { initialStability } from "./memory";
import { guidance, matchPoint, pointStatus } from "./points";
import { EXTRACT_CONTRACT, extractPrompt } from "./prompts";
import { EPISODE_KINDS, LANDED, type EpisodeInput, type MemoryRecord, type Point, type PointStatus, type Turn } from "./types";
import type { Ctx } from "./ctx";

export interface RecordInput {
  conversation?: string | null;
  /** When it happened (ISO). Defaults to now. */
  at?: string;
  episodes: EpisodeInput[];
}

export interface PointChange { id: string; text: string; from: PointStatus | null; to: PointStatus; guidance: string }

export interface RecordResult {
  created: string[];
  duplicates: string[];
  points: PointChange[];
}

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export async function recordEpisodes(ctx: Ctx, input: RecordInput): Promise<RecordResult> {
  const { store, t } = ctx;
  const at = input.at ?? new Date(ctx.now()).toISOString();
  if (!Number.isFinite(Date.parse(at))) throw new Error("at must be an ISO date");
  const conversation = input.conversation ? String(input.conversation).slice(0, 200) : null;
  const result: RecordResult = { created: [], duplicates: [], points: [] };

  for (const e of input.episodes) {
    if (!EPISODE_KINDS.includes(e.kind)) throw new Error(`unknown episode kind ${String(e.kind)}`);
    const text = String(e.text || "").trim();
    if (text.length < 8) throw new Error("episode text is too short to remember");
    if (e.landed != null && !LANDED.includes(e.landed)) throw new Error(`unknown landed value ${String(e.landed)}`);
    const importance = Math.min(10, Math.max(1, Math.round(Number(e.importance) || 5)));
    // Without a conversation id the day stands in for it, so the same words
    // on another day are another memory.
    const id = contentId("episode", conversation ?? at.slice(0, 10), e.kind, squash(text));
    if (store.memories.has(id)) { result.duplicates.push(id); continue; }

    const memory: MemoryRecord = {
      id, type: "episode", kind: e.kind, text, detail: e.detail?.trim() || null, importance,
      created_at: at, conversation, last_recalled_at: null, recall_count: 0,
      stability: initialStability("episode", importance, t), status: "active",
      point: null, landed: e.kind === "said" ? e.landed ?? "unknown" : e.landed ?? null,
      cites: [], supersedes: null, superseded_by: null, version: 1, consolidated: false,
    };

    const point = await pointFor(ctx, e, text, at);
    if (point) {
      const from = store.points.has(point.id) ? point.status : null;
      if (e.kind === "said") {
        point.raised.push({ at, conversation, landed: e.landed ?? "unknown", episode: id });
      } else if (e.kind === "shift") {
        point.withdrawn_at = at;
      } else {
        // He brought it up himself: whatever happened before, it's live again.
        if (point.status === "dropped" || point.status === "held") point.reopened_at = at;
        if (e.landed === "landed") point.raised.push({ at, conversation, landed: "landed", episode: id, by: "him" });
      }
      point.status = pointStatus(point, t);
      point.updated_at = at;
      await store.savePoint(point);
      await store.log({ at, op: "point", id: point.id, episode: id, from, to: point.status });
      result.points.push({ id: point.id, text: point.text, from, to: point.status, guidance: guidance(point) });
      memory.point = point.id;
    }

    await store.saveMemory(memory);
    await store.log({ at, op: "create", id, type: "episode", kind: e.kind, importance });
    result.created.push(id);
  }
  await ctx.cache.persist();
  return result;
}

/** The ledger point an episode belongs to: by id, by meaning, or (for a new
 * point it made) a fresh one. Only a said episode creates a point. */
async function pointFor(ctx: Ctx, e: EpisodeInput, text: string, at: string): Promise<Point | null> {
  const { store, t } = ctx;
  if (e.kind !== "said" && e.kind !== "exchange" && e.kind !== "shift") return null;
  if (e.kind !== "said" && !e.pointId && !e.point) return null;
  const byId = e.pointId ? store.points.get(e.pointId) : undefined;
  if (byId) return byId;
  const statement = (e.point || (e.kind === "said" ? text : "")).trim();
  if (!statement) return null;
  const matched = await matchPoint(statement, store.points.values(), ctx.cache, t);
  if (matched) return matched;
  if (e.kind !== "said") return null;
  return { id: contentId("point", squash(statement), at), text: statement, status: "open", raised: [], reopened_at: null, withdrawn_at: null, created_at: at, updated_at: at };
}

export interface ExtractInput {
  conversation: string;
  turns: Turn[];
  at?: string;
  /** Where it happened, when it wasn't the bubble; the episodes say so. */
  where?: string;
}

export async function extractConversation(ctx: Ctx, input: ExtractInput): Promise<RecordResult & { skipped: boolean; extracted: number }> {
  if (!ctx.llm) throw new Error("extraction needs a model; pass episodes instead");
  const conversation = String(input.conversation || "").trim();
  if (!conversation) throw new Error("conversation id is required");
  const turns = (input.turns || []).filter(t => t && (t.role === "user" || t.role === "assistant") && String(t.text || "").trim());
  const from = ctx.store.state.extracted[conversation] ?? 0;
  if (turns.length <= from) return { created: [], duplicates: [], points: [], skipped: true, extracted: 0 };

  const at = input.at ?? new Date(ctx.now()).toISOString();
  const points = [...ctx.store.points.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 30);
  // App changes are already factual memories. Re-extracting their commands
  // as advice can falsely record that he took up an earlier suggestion.
  // Redact both sides while retaining indices for the extraction cursor.
  const appOnly = new Set<number>();
  turns.forEach((turn, index) => {
    if (turn.role === "assistant" && turn.text.trim().split(/\n+/).every(line => /^\[(?:did|app)\]/.test(line.trim()))) {
      appOnly.add(index);
      if (turns[index - 1]?.role === "user") appOnly.add(index - 1);
    }
  });
  if (!turns.some((_, index) => index >= from && !appOnly.has(index))) {
    ctx.store.state.extracted[conversation] = turns.length;
    await ctx.store.saveState();
    return { created: [], duplicates: [], points: [], skipped: false, extracted: 0 };
  }
  const spoken = turns.map((turn, index) => appOnly.has(index) ? { ...turn, text: "[App action already recorded separately. No spoken advice.]" } : turn);
  const episodes = await ctx.llm.json(
    extractPrompt({ date: at.slice(0, 10), turns: spoken, from, points: points.map(p => ({ id: p.id, text: p.text, status: p.status })), where: input.where ?? null }),
    EXTRACT_CONTRACT,
  );
  const result = await recordEpisodes(ctx, { conversation, at, episodes });
  ctx.store.state.extracted[conversation] = turns.length;
  await ctx.store.saveState();
  return { ...result, skipped: false, extracted: episodes.length };
}
