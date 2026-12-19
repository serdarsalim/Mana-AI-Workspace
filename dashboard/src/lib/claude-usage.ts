// Per-turn context accounting for `claude -p --output-format stream-json`.
//
// Why this exists: one user turn can be several API calls (every tool use is
// another round trip), and the `result` event's `usage` is the SUM of those
// calls. Summing re-counts the same cached prefix once per call, so a 22k
// prompt with two tool calls reported ~64k, and a Mana turn with a handful of
// tool calls reported 400-600k. `modelUsage` is worse: it accumulates across
// every turn of the warm session.
//
// What fills the context window is the prompt of the LAST call in the turn:
// input + cache read + cache creation from that call's own usage. Each
// top-level `assistant` event carries exactly that. The first call of the turn
// is the "loaded at start" size (system prompt + history + this message).

export interface UsageBlock {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

export interface TurnContext {
  // Prompt size of the final model call this turn: what the window holds now.
  contextTokens: number | null;
  // Prompt size of the first model call this turn.
  startTokens: number | null;
  // Context window of the model that answered, as the CLI reports it.
  contextWindow: number | null;
}

export function promptSize(u: UsageBlock | null | undefined): number | null {
  if (!u) return null;
  const n = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  return n > 0 ? n : null;
}

interface ModelUsageEntry { contextWindow?: number | null }

// Pick the answering model's window out of result.modelUsage. Keys are model
// ids; the CLI can also list helper models (e.g. a Haiku used for titles), so
// prefer the exact id we asked for, then the one whose id starts with it, then
// the largest window.
export function contextWindowFromModelUsage(
  modelUsage: Record<string, ModelUsageEntry> | null | undefined,
  model: string | undefined,
): number | null {
  if (!modelUsage) return null;
  const entries = Object.entries(modelUsage).filter(([, v]) => typeof v?.contextWindow === "number" && v.contextWindow > 0);
  if (!entries.length) return null;
  if (model) {
    const exact = entries.find(([k]) => k === model);
    if (exact) return exact[1].contextWindow as number;
    const prefix = entries.find(([k]) => k.startsWith(model) || model.startsWith(k));
    if (prefix) return prefix[1].contextWindow as number;
  }
  return Math.max(...entries.map(([, v]) => v.contextWindow as number));
}

// Feed it every stream-json event of one turn; read the result at `result`.
export class TurnUsageTracker {
  private first: number | null = null;
  private last: number | null = null;

  constructor(private readonly model?: string) {}

  reset(): void {
    this.first = null;
    this.last = null;
  }

  // Returns the TurnContext when the event is the turn's `result`, else null.
  observe(event: unknown): TurnContext | null {
    const e = event as {
      type?: string;
      parent_tool_use_id?: string | null;
      message?: { usage?: UsageBlock };
      usage?: UsageBlock & { iterations?: UsageBlock[] };
      modelUsage?: Record<string, ModelUsageEntry>;
    };
    // Subagent (Task tool) calls have their own context; only the main
    // conversation's calls count toward this chat's window.
    if (e.type === "assistant" && !e.parent_tool_use_id) {
      const n = promptSize(e.message?.usage);
      if (n != null) {
        if (this.first == null) this.first = n;
        this.last = n;
      }
      return null;
    }
    if (e.type !== "result") return null;

    // Fallbacks when no assistant event carried usage: the last iteration
    // (the final call), then the summed usage as a last resort.
    const iters = e.usage?.iterations;
    const lastIter = iters && iters.length ? promptSize(iters[iters.length - 1]) : null;
    const contextTokens = this.last ?? lastIter ?? promptSize(e.usage);
    const out: TurnContext = {
      contextTokens,
      startTokens: this.first ?? contextTokens,
      contextWindow: contextWindowFromModelUsage(e.modelUsage, this.model),
    };
    this.reset();
    return out;
  }
}
